import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, unlink } from 'node:fs';
import { promisify } from 'node:util';
import { Worker, Queue } from 'bullmq';
import { loadEnv } from '../config/env.js';
import { createSupabaseClients } from '../lib/supabase.js';
import { createQueueConnection, UPLOAD_QUEUE_NAME } from '../lib/queues.js';
import { createProviders } from '../providers/index.js';
import { logger } from '../lib/logger.js';

const unlinkAsync = promisify(unlink);
const env = loadEnv();
const { service } = createSupabaseClients(env);
const providers = createProviders(env);
const connection = createQueueConnection(env.REDIS_URL);
const monitorQueue = new Queue(UPLOAD_QUEUE_NAME, { connection });
const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', env.TEMP_UPLOAD_DIRECTORY);

function safeSourcePath(filePath) {
  const resolved = path.resolve(filePath || '');
  const relative = path.relative(sourceRoot, resolved);
  return relative && !relative.startsWith('..') && !path.isAbsolute(relative) ? resolved : null;
}

async function markJobStarted(jobId) {
  const { data, error } = await service.from('upload_jobs').select('*').eq('id', jobId).single();
  if (error || !data) throw new Error('Upload job is missing from the database.');
  if (data.job_status === 'completed') return data;
  const { error: updateError } = await service.from('upload_jobs').update({
    job_status: 'processing',
    attempt_count: data.attempt_count + 1,
    started_at: new Date().toISOString(),
    error_message: null
  }).eq('id', jobId);
  if (updateError) throw new Error('Could not mark the provider upload job as processing.');
  return data;
}

async function cleanupSourceAfterCompletion(filePath, videoId) {
  const { data, error } = await service.from('upload_jobs').select('job_status').eq('video_id', videoId);
  if (error || !data?.length || data.some((job) => job.job_status !== 'completed')) return;
  const safePath = safeSourcePath(filePath);
  if (safePath && existsSync(safePath)) await unlinkAsync(safePath).catch(() => {});
}

async function processUpload(job) {
  const { uploadJobId, videoId, sourcePath, originalFilename, title, description } = job.data;
  const source = safeSourcePath(sourcePath);
  const jobRow = await markJobStarted(uploadJobId);
  if (jobRow.job_status === 'completed') return { provider: jobRow.provider, skipped: true };
  try {
    if (!source || !existsSync(source)) throw new Error('The persistent upload source file is unavailable.');
    const provider = providers[jobRow.provider];
    if (!provider) throw new Error(`Provider credentials are not configured for ${jobRow.provider}.`);
    const uploaded = await provider.upload({ filePath: source, originalName: originalFilename, title, description });
    const { error } = await service.rpc('record_provider_upload', {
      p_job_id: uploadJobId,
      p_file_code: uploaded.fileCode,
      p_player_url: uploaded.playerUrl || null
    });
    if (error) throw new Error('Provider upload succeeded but its result could not be saved. Check the provider account before retrying.');
    await monitorQueue.add('monitor-provider-assets', {}, { jobId: `monitor-${Date.now()}`, delay: 15000 }).catch(() => {});
    await cleanupSourceAfterCompletion(source, videoId).catch(() => {});
    return { provider: jobRow.provider, fileCode: uploaded.fileCode };
  } catch (error) {
    const final = job.attemptsMade + 1 >= (job.opts.attempts || 1);
    const safeMessage = error.code || error.message || 'Provider upload failed';
    await service.rpc('fail_provider_upload', { p_job_id: uploadJobId, p_error_message: safeMessage, p_final: final });
    if (!final) throw error;
    logger.warn({ jobId: uploadJobId, provider: jobRow.provider, code: error.code || 'UPLOAD_FAILED' }, 'Provider upload exhausted retries');
  }
}

async function monitorProviderAssets() {
  const { data: assets, error } = await service.from('video_provider_assets')
    .select('video_id, provider, file_code, player_url, encoding_status')
    .not('file_code', 'is', null)
    .neq('encoding_status', 'ready')
    .limit(50);
  if (error) throw error;

  for (const asset of assets || []) {
    const provider = providers[asset.provider];
    if (!provider) continue;
    try {
      let info;
      let providerStatus = 'unknown';
      let encodingDetails = [];
      if (asset.provider === 'doodstream') {
        providerStatus = await provider.checkStatus(asset.file_code);
        info = await provider.getFileInfo(asset.file_code, asset.player_url);
      } else {
        info = await provider.getFileInfo(asset.file_code);
        // Encodings endpoint reports provider quality labels/progress, not resolution dimensions.
        encodingDetails = await provider.getEncodings(asset.file_code).catch(() => []);
        providerStatus = String(info.providerStatus ?? 'unknown');
      }
      const { error: updateError } = await service.rpc('set_provider_check', {
        p_video_id: asset.video_id,
        p_provider: asset.provider,
        p_can_play: info.canPlay,
        p_provider_status: String(providerStatus),
        p_thumbnail_url: info.thumbnailUrl,
        p_duration_seconds: info.durationSeconds,
        p_encoding_details: encodingDetails
      });
      if (updateError) throw updateError;
    } catch (error) {
      logger.warn({ videoId: asset.video_id, provider: asset.provider, code: error.code || 'PROVIDER_CHECK_FAILED' }, 'Provider availability check failed');
    }
  }
}

async function cleanupExpiredSources() {
  const cutoff = new Date(Date.now() - 30 * 86400000).toISOString();
  const { data: jobs, error } = await service.from('upload_jobs')
    .select('id,source_path')
    .eq('job_status', 'failed')
    .not('source_path', 'is', null)
    .lt('updated_at', cutoff)
    .limit(100);
  if (error) throw error;
  for (const job of jobs || []) {
    const filePath = safeSourcePath(job.source_path);
    if (filePath && existsSync(filePath)) {
      try { await unlinkAsync(filePath); } catch { continue; }
    }
    await service.from('upload_jobs').update({ source_path: null }).eq('id', job.id).eq('job_status', 'failed');
  }
}

const worker = new Worker(UPLOAD_QUEUE_NAME, async (job) => {
  if (job.name === 'upload-video-provider') return processUpload(job);
  if (job.name === 'monitor-provider-assets') return monitorProviderAssets();
  if (job.name === 'cleanup-expired-sources') return cleanupExpiredSources();
  throw new Error('Unsupported background job.');
}, { connection, concurrency: 2 });

worker.on('failed', (job, error) => {
  logger.warn({ jobId: job?.id, code: error.code || 'WORKER_FAILED' }, 'Background job failed');
});
worker.on('error', (error) => logger.error({ code: error.code || 'WORKER_ERROR' }, 'Background worker error'));

await monitorQueue.add('monitor-provider-assets', {}, {
  jobId: 'provider-monitor-repeat',
  repeat: { every: env.PROVIDER_POLL_INTERVAL_MS },
  removeOnComplete: true
});
await monitorQueue.add('cleanup-expired-sources', {}, {
  jobId: 'failed-source-cleanup-repeat',
  repeat: { every: 86400000 },
  removeOnComplete: true
});

async function shutdown() {
  await worker.close();
  await monitorQueue.close();
  await connection.quit();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
