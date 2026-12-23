import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DoodStreamProvider } from '../src/providers/doodstream.js';
import { LuluStreamProvider } from '../src/providers/lulustream.js';
import { validateUploadServer, assertApiSuccess } from '../src/providers/provider-utils.js';

async function withTempVideo(callback) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'videohub-test-'));
  const filePath = path.join(directory, 'sample.mp4');
  await writeFile(filePath, Buffer.from('test-video-content'));
  try { await callback(filePath); } finally { await rm(directory, { recursive: true, force: true }); }
}

test('provider upload servers must be HTTPS hosts from provider domains', () => {
  assert.equal(validateUploadServer('https://s1.myvideo.com/upload/01', ['myvideo.com']).hostname, 's1.myvideo.com');
  assert.throws(() => validateUploadServer('http://s1.myvideo.com/upload/01', ['myvideo.com']));
  assert.throws(() => validateUploadServer('https://attacker.example/upload', ['myvideo.com']));
});

test('provider response errors are rejected without exposing provider payloads', () => {
  assert.throws(() => assertApiSuccess({ msg: 'Too Many Requests', status: '429', secret: 'do-not-show' }), /rejected/);
});

test('LuluStream uses its dynamic upload server and documented upload response fields', async () => {
  const calls = [];
  const httpClient = {
    async get(url) {
      calls.push(['get', String(url)]);
      return { data: { msg: 'OK', status: 200, result: 'https://s1.myvideo.com/upload/01' } };
    },
    async post(url) {
      calls.push(['post', String(url)]);
      return { data: { msg: 'OK', status: 200, files: [{ filecode: 'lulu123', status: 'OK' }] } };
    }
  };
  const provider = new LuluStreamProvider({ apiKey: 'test-key', apiBase: 'https://lulustream.com/api', timeout: 1000, httpClient });
  await withTempVideo(async (filePath) => {
    const result = await provider.upload({ filePath, originalName: 'sample.mp4', title: 'Sample', description: '' });
    assert.deepEqual(result, { fileCode: 'lulu123' });
  });
  assert.equal(calls.length, 2);
  assert.match(calls[0][1], /upload\/server/);
  assert.equal(calls[1][1], 'https://s1.myvideo.com/upload/01');
});

test('DoodStream uses the dynamic server, returns the provider embed and checks canplay metadata', async () => {
  const calls = [];
  const httpClient = {
    async get(url) {
      calls.push(['get', String(url)]);
      if (String(url).includes('/upload/server')) return { data: { msg: 'OK', status: 200, result: 'https://upload.cloudatacdn.com/upload/01' } };
      return { data: { msg: 'OK', status: 200, result: [{ filecode: 'dood123', canplay: 1, single_img: 'https://img.doodcdn.io/snaps/dood123.jpg', length: '12', protected_embed: '/e/dood123' }] } };
    },
    async post(url) {
      calls.push(['post', String(url)]);
      return { data: { msg: 'OK', status: 200, result: [{ filecode: 'dood123', protected_embed: 'https://dood.to/e/dood123' }] } };
    }
  };
  const provider = new DoodStreamProvider({ apiKey: 'test-key', apiBase: 'https://doodapi.co/api', timeout: 1000, httpClient });
  await withTempVideo(async (filePath) => {
    const uploaded = await provider.upload({ filePath, originalName: 'sample.mp4', title: 'Sample' });
    assert.deepEqual(uploaded, { fileCode: 'dood123', playerUrl: 'https://dood.to/e/dood123' });
    const info = await provider.getFileInfo(uploaded.fileCode, uploaded.playerUrl);
    assert.equal(info.canPlay, true);
    assert.equal(info.playerUrl, 'https://dood.to/e/dood123');
    assert.equal(info.durationSeconds, 12);
    assert.equal(info.thumbnailUrl, 'https://img.doodcdn.io/snaps/dood123.jpg');
    assert.deepEqual(info.qualityData, []);
  });
  assert.match(calls[1][1], /^https:\/\/upload\.cloudatacdn\.com\/upload\/01\?test-key$/);
});
