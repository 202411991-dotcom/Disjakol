import test from 'node:test';
import assert from 'node:assert/strict';
import { requireAdmin } from '../src/middleware/admin-auth.js';
import { parseVideoFileType, videoMetadataSchema } from '../src/lib/validation.js';

test('MP4 validation requires both the MP4 extension and MIME signature', () => {
  assert.equal(parseVideoFileType({ ext: 'mp4', mime: 'video/mp4' }), true);
  assert.equal(parseVideoFileType({ ext: 'mov', mime: 'video/quicktime' }), false);
  assert.equal(parseVideoFileType({ ext: 'mp4', mime: 'application/octet-stream' }), false);
});

test('video metadata rejects empty and oversized titles', () => {
  assert.equal(videoMetadataSchema.safeParse({ title: 'A title', description: '', categoryId: null }).success, true);
  assert.equal(videoMetadataSchema.safeParse({ title: '   ' }).success, false);
  assert.equal(videoMetadataSchema.safeParse({ title: 'x'.repeat(201) }).success, false);
});

test('admin middleware rejects missing bearer tokens', async () => {
  const middleware = requireAdmin({ auth: { getUser: async () => ({ data: {}, error: null }) } });
  let error;
  await middleware({ get: () => '' }, {}, (value) => { error = value; });
  assert.equal(error.status, 401);
  assert.equal(error.code, 'AUTH_REQUIRED');
});

test('admin middleware accepts only a trusted app metadata admin role', async () => {
  const middleware = requireAdmin({ auth: { getUser: async () => ({ data: { user: { id: 'user-1', app_metadata: { role: 'admin' }, user_metadata: {} } }, error: null }) } });
  const req = { get: () => 'Bearer test-token' };
  let nextError;
  await middleware(req, {}, (error) => { nextError = error; });
  assert.equal(nextError, undefined);
  assert.equal(req.user.id, 'user-1');
});

test('user-editable metadata cannot grant administrator access', async () => {
  const middleware = requireAdmin({ auth: { getUser: async () => ({ data: { user: { id: 'user-2', app_metadata: {}, user_metadata: { role: 'admin' } } }, error: null }) } });
  let error;
  await middleware({ get: () => 'Bearer test-token' }, {}, (value) => { error = value; });
  assert.equal(error.status, 403);
  assert.equal(error.code, 'ADMIN_REQUIRED');
});
