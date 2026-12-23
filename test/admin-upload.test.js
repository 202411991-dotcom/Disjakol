import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import multer from 'multer';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { AppError, errorHandler } from '../src/lib/errors.js';
import { createAdminRouter } from '../src/routes/admin.js';

const validMp4Header = Buffer.from('000000186674797069736f6d0000020069736f6d69736f32', 'hex');

async function withUploadServer(options, callback) {
  const app = express();
  app.use('/api/admin', createAdminRouter(options));
  app.use((error, _req, _res, next) => {
    if (error instanceof multer.MulterError) {
      return next(new AppError(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400, error.code, 'Upload rejected.'));
    }
    next(error);
  });
  app.use(errorHandler({ error() {} }));
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  try { await callback(`http://127.0.0.1:${server.address().port}`); }
  finally { await new Promise((resolve) => server.close(resolve)); }
}

function makeOptions(tempDirectory, maxVideoSizeBytes) {
  const queued = new Map();
  let storedJobs;
  let videoRow;
  const service = {
    async rpc(name, args) {
      if (name !== 'create_video_with_upload_jobs') throw new Error(`Unexpected RPC: ${name}`);
      if (!storedJobs) {
        videoRow = { id: args.p_video_id, title: args.p_title, description: args.p_description };
        storedJobs = ['lulustream', 'doodstream'].map((provider) => ({
          id: `${provider}-job`, video_id: args.p_video_id, provider, job_status: 'queued',
          source_path: args.p_source_path, original_filename: args.p_original_filename
        }));
      }
      return { data: storedJobs, error: null };
    },
    from() {
      const query = {
        select() { return this; },
        eq() { return this; },
        async single() { return { data: videoRow, error: null }; }
      };
      return query;
    }
  };
  return {
    service,
    requireAdmin: (req, _res, next) => { req.user = { id: 'admin-user' }; next(); },
    uploadQueue: {
      async getJob(id) { return queued.get(id) || null; },
      async add(name, data, opts) { queued.set(opts.jobId, { name, data }); return queued.get(opts.jobId); }
    },
    tempDirectory,
    maxVideoSizeBytes,
    providers: {}
  };
}

function createForm(fileBytes = validMp4Header, mime = 'video/mp4', fileName = 'source.mp4') {
  const form = new FormData();
  form.append('title', 'Test video');
  form.append('description', 'A test description');
  form.append('categoryId', '');
  form.append('video', new Blob([fileBytes], { type: mime }), fileName);
  return form;
}

test('admin upload rejects invalid file signatures and oversized files', async () => {
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'videohub-upload-test-'));
  const options = makeOptions(tempDirectory, 64);
  try {
    await withUploadServer(options, async (origin) => {
      const invalid = await fetch(`${origin}/api/admin/videos`, {
        method: 'POST', headers: { 'idempotency-key': '16f42c02-4aa2-45f1-9cd5-fba46d768d2b' }, body: createForm(Buffer.from('not a video'))
      });
      assert.equal(invalid.status, 415);

      const oversized = await fetch(`${origin}/api/admin/videos`, {
        method: 'POST', headers: { 'idempotency-key': 'a3908fa6-b811-4c5c-ae70-7b4e38b93d93' }, body: createForm(Buffer.alloc(200, 0))
      });
      assert.equal(oversized.status, 413);
    });
  } finally { await rm(tempDirectory, { recursive: true, force: true }); }
});

test('admin upload queues one independent job per provider and idempotent replay reuses the same jobs', async () => {
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'videohub-upload-test-'));
  const options = makeOptions(tempDirectory, 1024);
  const key = '90fe59c5-b222-4cd4-a223-9294d92c67fc';
  try {
    await withUploadServer(options, async (origin) => {
      const send = () => fetch(`${origin}/api/admin/videos`, {
        method: 'POST', headers: { 'idempotency-key': key }, body: createForm()
      });
      const first = await send();
      const firstPayload = await first.json();
      assert.equal(first.status, 202);
      assert.equal(firstPayload.data.jobs.length, 2);
      assert.deepEqual(firstPayload.data.jobs.map((job) => job.provider).sort(), ['doodstream', 'lulustream']);

      const replay = await send();
      const replayPayload = await replay.json();
      assert.equal(replay.status, 202);
      assert.equal(replayPayload.data.videoId, firstPayload.data.videoId);
      assert.deepEqual(replayPayload.data.jobs.map((job) => job.id).sort(), firstPayload.data.jobs.map((job) => job.id).sort());
    });
  } finally { await rm(tempDirectory, { recursive: true, force: true }); }
});
