import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createPublicRouter } from '../src/routes/public.js';
import { errorHandler } from '../src/lib/errors.js';

class Query {
  constructor(table, rows) { this.table = table; this.rows = rows; this.filters = []; this.max = Infinity; }
  select() { return this; }
  eq(field, value) { this.filters.push((row) => row[field] === value); return this; }
  order() { return this; }
  limit(value) { this.max = value; return this; }
  ilike(field, pattern) {
    const needle = pattern.replaceAll('%', '').toLowerCase();
    this.filters.push((row) => String(row[field] || '').toLowerCase().includes(needle));
    return this;
  }
  filtered() { return this.rows.filter((row) => this.filters.every((filter) => filter(row))).slice(0, this.max); }
  async maybeSingle() { return { data: this.filtered()[0] || null, error: null }; }
  then(resolve, reject) { return Promise.resolve({ data: this.filtered(), error: null }).then(resolve, reject); }
}

async function withApp(service, callback) {
  const app = express();
  app.use('/api/public', createPublicRouter({ service }));
  app.use(errorHandler({ error() {} }));
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  try { await callback(`http://127.0.0.1:${server.address().port}`); }
  finally { await new Promise((resolve) => server.close(resolve)); }
}

function fakeService() {
  let viewIncrements = 0;
  const videos = [
    { id: 'published-id', status: 'published', title: 'Public title', description: '', category_id: null, thumbnail_url: null, duration_seconds: 15, views: 2, created_at: new Date().toISOString(), categories: null, video_provider_assets: [
      { provider: 'doodstream', player_url: 'https://dood.to/e/file', thumbnail_url: null, is_playable: true, quality_data: [] },
      { provider: 'lulustream', player_url: null, thumbnail_url: null, is_playable: false, quality_data: [] }
    ] },
    { id: 'draft-id', status: 'draft', title: 'Secret draft', video_provider_assets: [] }
  ];
  return {
    from: (table) => new Query(table, table === 'videos' ? videos : [{ id: 'cat', name: 'Pinay', slug: 'pinay' }]),
    rpc: async (name) => { if (name === 'increment_video_view') viewIncrements += 1; return { error: null }; },
    getViewIncrements: () => viewIncrements
  };
}

test('public list returns only published rows and only provider assets verified playable', async () => {
  const service = fakeService();
  await withApp(service, async (origin) => {
    const response = await fetch(`${origin}/api/public/videos`);
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(payload.data.map((video) => video.id), ['published-id']);
    assert.deepEqual(payload.data[0].providerAssets.map((asset) => asset.provider), ['doodstream']);
  });
});

test('public detail rejects drafts without incrementing view counts', async () => {
  const service = fakeService();
  await withApp(service, async (origin) => {
    const response = await fetch(`${origin}/api/public/videos/draft-id`);
    const payload = await response.json();
    assert.equal(response.status, 404);
    assert.equal(payload.error.code, 'VIDEO_NOT_FOUND');
    assert.equal(service.getViewIncrements(), 0);
  });
});

test('public detail increments views only for published video', async () => {
  const service = fakeService();
  await withApp(service, async (origin) => {
    const response = await fetch(`${origin}/api/public/videos/published-id`);
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(payload.data.views, 3);
    assert.equal(service.getViewIncrements(), 1);
  });
});
