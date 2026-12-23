import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import multer from 'multer';
import { randomUUID } from 'node:crypto';
import pinoHttp from 'pino-http';
import { rateLimit } from 'express-rate-limit';
import { loadEnv } from './src/config/env.js';
import { createSupabaseClients } from './src/lib/supabase.js';
import { createQueueConnection, createUploadQueue } from './src/lib/queues.js';
import { logger } from './src/lib/logger.js';
import { requireLocalAdmin } from './src/middleware/admin-auth.js';
import { errorHandler, AppError } from './src/lib/errors.js';
import { createPublicRouter } from './src/routes/public.js';
import { createAdminRouter } from './src/routes/admin.js';
import { createProviders } from './src/providers/index.js';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const env = loadEnv();
const { service } = createSupabaseClients(env);
const redis = createQueueConnection(env.REDIS_URL);
const uploadQueue = createUploadQueue(redis);
const providers = createProviders(env);
const app = express();
const allowedHtml = new Set(['index.html', ...(env.NODE_ENV === 'development' ? ['admin.html'] : []), '2257.html', 'dmca.html', 'terms.html', 'privacy.html']);

app.disable('x-powered-by');
app.set('trust proxy', env.NODE_ENV === 'production' ? 1 : false);
app.use(pinoHttp({ logger, genReqId: (req) => req.headers['x-request-id']?.toString().slice(0, 100) || randomUUID() }));
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://cdnjs.cloudflare.com'],
      fontSrc: ["'self'", 'https://cdnjs.cloudflare.com', 'data:'],
      imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
      mediaSrc: ["'self'", 'blob:', 'https:'],
      connectSrc: ["'self'", env.SUPABASE_URL, 'https://lulustream.com', 'https://doodapi.co'],
      frameSrc: ['https:'],
      objectSrc: ["'none'"],
      upgradeInsecureRequests: env.NODE_ENV === 'production' ? [] : null
    }
  },
  crossOriginEmbedderPolicy: false
}));
app.use(cors({
  origin(origin, callback) {
    if (!origin || origin === env.FRONTEND_URL) return callback(null, true);
    callback(new AppError(403, 'CORS_ORIGIN_DENIED', 'This origin is not allowed.'));
  },
  methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Authorization', 'Content-Type', 'Idempotency-Key', 'X-Request-Id'],
  maxAge: 600
}));
app.use(express.json({ limit: '1mb', strict: true }));

const publicLimiter = rateLimit({ windowMs: 60_000, limit: 180, standardHeaders: 'draft-8', legacyHeaders: false });
const adminLimiter = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: 'draft-8', legacyHeaders: false });
app.use('/api/public', publicLimiter);
app.use('/api/admin', adminLimiter);

app.get('/', (_req, res) => res.sendFile(path.join(rootDir, 'index.html')));
app.get('/:page', (req, res, next) => {
  if (!allowedHtml.has(req.params.page)) return next();
  res.sendFile(path.join(rootDir, req.params.page));
});
app.use('/css', express.static(path.join(rootDir, 'css'), { dotfiles: 'deny', fallthrough: false, maxAge: 0 }));
app.use('/js', express.static(path.join(rootDir, 'js'), { dotfiles: 'deny', fallthrough: false, maxAge: 0 }));
app.get('/videohub-logo.svg', (_req, res) => res.sendFile(path.join(rootDir, 'videohub-logo.svg')));
app.get('/disjakol.png', (_req, res) => res.sendFile(path.join(rootDir, 'disjakol.png')));

app.get('/api/public/config', (_req, res) => res.json({
  data: { supabaseUrl: env.SUPABASE_URL, supabasePublishableKey: env.SUPABASE_PUBLISHABLE_KEY }
}));
app.use('/api/public', createPublicRouter({ service }));
if (env.NODE_ENV === 'development') app.use('/api/admin', createAdminRouter({
  service,
  requireAdmin: requireLocalAdmin(),
  uploadQueue,
  tempDirectory: path.resolve(rootDir, env.TEMP_UPLOAD_DIRECTORY),
  maxVideoSizeBytes: Math.floor(env.MAX_VIDEO_SIZE_MB * 1024 * 1024),
  providers
}));

app.use((_req, _res, next) => next(new AppError(404, 'NOT_FOUND', 'The requested resource was not found.')));
app.use((error, _req, res, next) => {
  if (error?.name === 'ZodError') {
    return next(new AppError(400, 'VALIDATION_ERROR', 'One or more fields are invalid.'));
  }
  if (error instanceof multer.MulterError) {
    const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    return next(new AppError(status, error.code, status === 413 ? 'The video exceeds the configured upload limit.' : 'The uploaded form is invalid.'));
  }
  next(error);
});
app.use(errorHandler(logger));

const listenOptions = env.NODE_ENV === 'development' ? { port: env.PORT, host: '127.0.0.1' } : { port: env.PORT };
export { app };

// Vercel imports the Express app as a function. Only open a listening socket
// when this file is run directly for local development or a dedicated server.
const isEntrypoint = process.argv[1]
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  const server = app.listen(listenOptions, async () => {
    logger.info({ port: env.PORT, environment: env.NODE_ENV }, 'VideoHub API server listening');
    try { await redis.ping(); }
    catch (error) { logger.error({ code: error.code || 'REDIS_UNAVAILABLE' }, 'Redis is unavailable; upload requests cannot be queued'); }
  });

  async function shutdown(signal) {
    logger.info({ signal }, 'Shutting down API server');
    server.close();
    await uploadQueue.close();
    await redis.quit();
    process.exit(0);
  }
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}
