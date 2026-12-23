# VideoHub dual video hosting backend

This project keeps the existing HTML/CSS interface and adds a Node/Express API, Supabase persistence and a BullMQ worker. The browser no longer stores video files or treats seeded demo entries as published content.

## Requirements

- Node.js 20.11 or newer
- Redis 6.2 or newer
- A Supabase project
- LuluStream and DoodStream API keys for uploads to both providers
- A persistent shared disk volume mounted at `TEMP_UPLOAD_DIRECTORY` for both the API and worker processes

## Install and configure

1. Copy `.env.example` to `.env` and fill in the Supabase URL, publishable key, secret key, Redis URL and provider API keys. Keep `.env` private and never put the secret key or provider keys in browser code.
2. Run `npm install`.
3. Apply [`supabase/migrations/001_video_hub.sql`](supabase/migrations/001_video_hub.sql) to the Supabase project using the Supabase CLI or SQL editor.
4. Create an administrator with Supabase Auth. Set `app_metadata.role` to `admin` through a trusted server-side Supabase Admin API call (never `user_metadata`). The backend checks the signed-in user with Supabase Auth and independently checks this trusted claim on every admin API request.
5. Start Redis and mount the same persistent upload directory into the API and worker processes.

Example local Redis command:

```sh
docker run --name videohub-redis --rm -p 6379:6379 redis:7-alpine
```

## Run locally

Start the API and static frontend:

```sh
npm start
```

In a second terminal, start the persistent background worker:

```sh
npm run worker
```

Open `http://localhost:3000/`. The frontend and API share an origin by default. Set `FRONTEND_URL` to the exact browser origin when using a separate frontend host. Set the same `TEMP_UPLOAD_DIRECTORY` on the API and worker, and use persistent shared storage if they run in separate containers.

## Database and access control

The migration creates `videos`, `video_provider_assets`, `categories`, and `upload_jobs`, indexes, timestamps, constraints, transactional upload-job creation functions, and RLS policies. Public API queries also explicitly filter to published videos and playable provider assets because the server uses a privileged Supabase client. Never expose `SUPABASE_SECRET_KEY` outside the server.

RLS permits anonymous reads of categories, published videos, and playable assets attached to published videos. Trusted administrators receive access through the `app_metadata.role = "admin"` claim. Upload jobs are administrator-only. The server uses its secret client only after validating the bearer token with Supabase Auth and checking that claim.

## Upload and publish flow

The admin form accepts one MP4. Multer streams it to a random disk file, checks its size, extension, MIME type and MP4 signature, and hashes it without buffering the full video. A database function atomically creates a draft and one job per provider. Both jobs are scheduled independently in BullMQ, which runs up to two uploads concurrently and retries transient worker failures with exponential backoff. Each provider result and status is stored independently. The original remains available for failed-provider retries and is removed after all jobs succeed or after 30 days in failed state. Admins can edit metadata, add/rename/delete categories, retry a failed provider, publish when at least one playable provider is confirmed, unpublish, or archive a video.

An HTTP request idempotency key and unique database job keys prevent duplicate job creation when an admin retries the same browser request. The hosting APIs do not document a remote idempotency mechanism; a process crash after a provider accepts a file but before the result is saved can still make a later upload retry ambiguous. Check the provider account before manually retrying that narrow failure case.

## Provider behavior and limits

- [LuluStream API documentation](https://api.lulustream.com/api.html) documents dynamic upload-server retrieval, multipart upload, file codes, file info, `canplay`, thumbnails and encoding queue entries. Its public API reference does not document an embed URL or map its `h`/`l` encoding labels to actual resolutions. The integration therefore records LuluStream uploads and availability but does not expose an unverified player URL or claim that LuluStream is playable. Add a provider-supported, verified player URL contract before enabling it for public playback.
- [DoodStream API documentation](https://doodstream.com/api-docs) documents dynamic upload-server retrieval, multipart upload, file codes, file info, thumbnails, `canplay` and `protected_embed`. The integration uses only an absolute HTTPS `protected_embed` returned by the provider. Relative examples are not converted into guessed domains.
- Neither API reference provides a reliable resolution inventory for 360p, 480p or 720p. The app does not show quality choices unless verified quality data is available; currently no quality selector is exposed. FFmpeg transcoding is not configured.
- An iframe `load` event is not treated as proof of playback. The player allows manual provider switching among sources confirmed playable by provider metadata, but it does not claim automatic playback-error failover.
- API credentials and provider account settings are required for real uploads and provider health checks. This repository cannot complete real provider integration tests without your credentials and accounts.
- The original upload file is kept on disk while a provider job can be retried. Horizontally separated workers need a shared durable filesystem mounted at the same path. For deployments without one, replace the local source-file store with durable private object storage before production.

## API summary

Public routes: `GET /api/public/videos`, `GET /api/public/videos/:id`, `GET /api/public/categories`.

Administrator routes require `Authorization: Bearer <Supabase access token>`: video create/list/read/update/archive, publish/unpublish, provider retry, upload status, provider health, and category create/update/delete under `/api/admin`.

All responses use `{ data: ... }`; errors use `{ error: { code, message, requestId } }`. API keys are kept server-side and are redacted from logs.

## Tests

Run the mocked/unit test suite with:

```sh
npm test
```

The unit suite does not prove live account behavior. Before production, run authenticated Supabase checks and real provider uploads using dedicated test files and accounts, then confirm provider file info, embedding, availability and publication in the deployed environment.
