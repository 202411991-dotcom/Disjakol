import { Router } from 'express';
import multer from 'multer';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { chmod, mkdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileTypeFromFile } from 'file-type';
import { z } from 'zod';
import { asyncRoute, AppError } from '../lib/errors.js';
import { parseVideoFileType, uuidSchema, videoMetadataSchema } from '../lib/validation.js';

const providersList = ['lulustream', 'doodstream'];
const patchSchema = videoMetadataSchema.partial().refine((value) => Object.keys(value).length > 0, 'At least one field is required.');

async function sha256File(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

function safeOriginalName(name) {
  return path.basename(name || 'video.mp4').replace(/[^a-zA-Z0-9._-]/g, '_').slice(-180) || 'video.mp4';
}

function publicAdminVideo(row) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    categoryId: row.category_id,
    category: row.categories?.name || null,
    thumbnailUrl: row.thumbnail_url,
    durationSeconds: row.duration_seconds,
    views: Number(row.views || 0),
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    providers: row.video_provider_assets || [],
    jobs: (row.upload_jobs || []).map((job) => ({
      id: job.id,
      provider: job.provider,
      status: job.job_status,
      attemptCount: job.attempt_count,
      errorMessage: job.error_message,
      createdAt: job.created_at,
      completedAt: job.completed_at
    }))
  };
}

export function createAdminRouter({ service, requireAdmin, uploadQueue, tempDirectory, maxVideoSizeBytes, providers }) {
  const router = Router();
  const upload = multer({
    storage: multer.diskStorage({
      destination: async (_req, _file, callback) => {
        try { await mkdir(tempDirectory, { recursive: true, mode: 0o700 }); callback(null, tempDirectory); }
        catch (error) { callback(error); }
      },
      filename: (_req, _file, callback) => callback(null, `${randomUUID()}.mp4`)
    }),
    limits: { fileSize: maxVideoSizeBytes, files: 1, fields: 12 },
    fileFilter: (_req, file, callback) => {
      if (file.mimetype !== 'video/mp4') return callback(new AppError(415, 'INVALID_VIDEO_TYPE', 'Upload an MP4 video file.'));
      callback(null, true);
    }
  });
  router.use(requireAdmin);

  router.get('/videos', asyncRoute(async (_req, res) => {
    const { data, error } = await service.from('videos')
      .select('*,categories(id,name,slug),video_provider_assets(*),upload_jobs(*)')
      .neq('status', 'archived')
      .order('created_at', { ascending: false });
    if (error) throw error;
    res.json({ data: (data || []).map(publicAdminVideo) });
  }));

  router.get('/videos/:id', asyncRoute(async (req, res) => {
    const id = uuidSchema.parse(req.params.id);
    const { data, error } = await service.from('videos')
      .select('*,categories(id,name,slug),video_provider_assets(*),upload_jobs(*)')
      .eq('id', id).maybeSingle();
    if (error) throw error;
    if (!data) throw new AppError(404, 'VIDEO_NOT_FOUND', 'Video not found.');
    res.json({ data: publicAdminVideo(data) });
  }));

  router.post('/videos', upload.single('video'), asyncRoute(async (req, res) => {
    const filePath = req.file?.path;
    if (!req.file) throw new AppError(400, 'VIDEO_REQUIRED', 'Choose an MP4 video file.');
    let keepFile = false;
    try {
      await chmod(filePath, 0o600).catch(() => {});
      const type = await fileTypeFromFile(filePath);
      if (!parseVideoFileType(type) || path.extname(req.file.originalname).toLowerCase() !== '.mp4') {
        throw new AppError(415, 'INVALID_VIDEO_FILE', 'The uploaded file is not a valid MP4 video.');
      }
      const metadata = videoMetadataSchema.parse({
        title: req.body.title,
        description: req.body.description || '',
        categoryId: req.body.categoryId || null
      });
      const idempotencyKey = req.get('idempotency-key');
      if (!idempotencyKey || !z.string().uuid().safeParse(idempotencyKey).success) {
        throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'A valid idempotency key is required.');
      }

      const sourceSha = await sha256File(filePath);
      const videoId = randomUUID();
      const originalFilename = safeOriginalName(req.file.originalname);
      const { data: jobs, error } = await service.rpc('create_video_with_upload_jobs', {
        p_video_id: videoId,
        p_title: metadata.title,
        p_description: metadata.description,
        p_category_id: metadata.categoryId || null,
        p_created_by: req.user.id,
        p_source_path: filePath,
        p_original_filename: originalFilename,
        p_source_sha256: sourceSha,
        p_idempotency_key: idempotencyKey
      });
      if (error) throw error;
      const actualVideoId = jobs?.[0]?.video_id || videoId;
      const sourceIsReferenced = (jobs || []).some((job) => job.source_path === filePath);
      keepFile = sourceIsReferenced;

      const { data: videoRow, error: videoError } = await service.from('videos').select('id,title,description').eq('id', actualVideoId).single();
      if (videoError) throw videoError;
      const enqueueResults = await Promise.allSettled((jobs || []).filter((job) => job.job_status === 'queued' && job.source_path).map(async (job) => {
        const existing = await uploadQueue.getJob(job.id);
        if (!existing) return uploadQueue.add('upload-video-provider', {
          uploadJobId: job.id,
          videoId: actualVideoId,
          sourcePath: job.source_path,
          originalFilename: job.original_filename,
          title: videoRow.title,
          description: videoRow.description
        }, { jobId: job.id });
      }));
      if (enqueueResults.some((result) => result.status === 'rejected')) {
        throw new AppError(503, 'UPLOAD_QUEUE_UNAVAILABLE', 'The upload queue is unavailable. Retry this request using the same idempotency key.');
      }
      res.status(202).json({ data: { videoId: actualVideoId, jobs: jobs?.map((job) => ({ id: job.id, provider: job.provider, status: job.job_status })) || [] } });
    } finally {
      if (!keepFile) await unlink(filePath).catch(() => {});
    }
  }));

  router.patch('/videos/:id', asyncRoute(async (req, res) => {
    const id = uuidSchema.parse(req.params.id);
    const updates = patchSchema.parse(req.body);
    const dbUpdates = {};
    if (updates.title !== undefined) dbUpdates.title = updates.title;
    if (updates.description !== undefined) dbUpdates.description = updates.description;
    if (updates.categoryId !== undefined) dbUpdates.category_id = updates.categoryId;
    if (updates.thumbnailUrl !== undefined) dbUpdates.thumbnail_url = updates.thumbnailUrl;
    const { data, error } = await service.from('videos').update(dbUpdates).eq('id', id).neq('status', 'archived').select('id,title,description,category_id,status,updated_at').maybeSingle();
    if (error) throw error;
    if (!data) throw new AppError(404, 'VIDEO_NOT_FOUND', 'Video not found.');
    res.json({ data });
  }));

  router.delete('/videos/:id', asyncRoute(async (req, res) => {
    const id = uuidSchema.parse(req.params.id);
    const { data, error } = await service.from('videos').update({ status: 'archived', published_at: null }).eq('id', id).select('id,status').maybeSingle();
    if (error) throw error;
    if (!data) throw new AppError(404, 'VIDEO_NOT_FOUND', 'Video not found.');
    res.json({ data, message: 'Video archived.' });
  }));

  router.post('/videos/:id/publish', asyncRoute(async (req, res) => {
    const id = uuidSchema.parse(req.params.id);
    const { data: existing, error: existingError } = await service.from('videos').select('id,status').eq('id', id).maybeSingle();
    if (existingError) throw existingError;
    if (!existing || existing.status === 'archived') throw new AppError(404, 'VIDEO_NOT_FOUND', 'Video not found.');
    const { data, error } = await service.rpc('publish_video_if_playable', { p_video_id: id });
    if (error) throw error;
    if (!data || data.status !== 'published') throw new AppError(409, 'NO_PLAYABLE_PROVIDER', 'Confirm at least one provider player is available before publishing.');
    res.json({ data: { id: data.id, status: data.status, published_at: data.published_at } });
  }));

  router.post('/videos/:id/unpublish', asyncRoute(async (req, res) => {
    const id = uuidSchema.parse(req.params.id);
    const { data, error } = await service.from('videos').update({ status: 'draft', published_at: null }).eq('id', id).eq('status', 'published').select('id,status').maybeSingle();
    if (error) throw error;
    if (!data) throw new AppError(404, 'PUBLISHED_VIDEO_NOT_FOUND', 'Published video not found.');
    res.json({ data });
  }));

  router.post('/videos/:id/retry/:provider', asyncRoute(async (req, res) => {
    const id = uuidSchema.parse(req.params.id);
    if (!providersList.includes(req.params.provider)) throw new AppError(400, 'INVALID_PROVIDER', 'Unknown video provider.');
    const { data: job, error } = await service.from('upload_jobs').select('*').eq('video_id', id).eq('provider', req.params.provider).maybeSingle();
    if (error) throw error;
    if (!job) throw new AppError(404, 'UPLOAD_JOB_NOT_FOUND', 'Provider upload job not found.');
    if (!job.source_path || !existsSync(job.source_path)) throw new AppError(409, 'UPLOAD_SOURCE_UNAVAILABLE', 'The original video file is no longer available for retry.');
    const { data: retried, error: retryError } = await service.rpc('retry_provider_upload', { p_job_id: job.id });
    if (retryError) throw retryError;
    if (!retried?.length) throw new AppError(409, 'UPLOAD_NOT_RETRYABLE', 'Only a failed provider upload with a retained source file can be retried.');
    const retryJob = retried[0];
    const { data: video, error: videoError } = await service.from('videos').select('title,description').eq('id', id).single();
    if (videoError) throw videoError;
    const queueId = `${retryJob.id}-${retryJob.attempt_count + 1}`;
    await uploadQueue.add('upload-video-provider', {
      uploadJobId: retryJob.id,
      videoId: id,
      sourcePath: retryJob.source_path,
      originalFilename: retryJob.original_filename,
      title: video.title,
      description: video.description
    }, { jobId: queueId });
    res.status(202).json({ data: { jobId: retryJob.id, provider: retryJob.provider, status: 'queued' } });
  }));

  router.get('/uploads/:id', asyncRoute(async (req, res) => {
    const id = uuidSchema.parse(req.params.id);
    const { data, error } = await service.from('upload_jobs').select('id,video_id,provider,job_status,attempt_count,error_message,started_at,completed_at,created_at').eq('id', id).maybeSingle();
    if (error) throw error;
    if (!data) throw new AppError(404, 'UPLOAD_JOB_NOT_FOUND', 'Upload job not found.');
    res.json({ data });
  }));

  router.get('/providers/health', asyncRoute(async (_req, res) => {
    const results = await Promise.all(providersList.map(async (name) => {
      if (!providers[name]) return { provider: name, configured: false, healthy: false };
      try { await providers[name].health(); return { provider: name, configured: true, healthy: true }; }
      catch { return { provider: name, configured: true, healthy: false }; }
    }));
    res.json({ data: results });
  }));

  router.get('/categories', asyncRoute(async (_req, res) => {
    const { data, error } = await service.from('categories').select('id,name,slug').order('name');
    if (error) throw error;
    res.json({ data: data || [] });
  }));

  router.post('/categories', asyncRoute(async (req, res) => {
    const input = z.object({ name: z.string().trim().min(1).max(80), slug: z.string().trim().min(1).max(100).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) }).parse(req.body);
    const { data, error } = await service.from('categories').insert(input).select('id,name,slug').single();
    if (error) throw error;
    res.status(201).json({ data });
  }));

  router.patch('/categories/:id', asyncRoute(async (req, res) => {
    const id = uuidSchema.parse(req.params.id);
    const input = z.object({ name: z.string().trim().min(1).max(80), slug: z.string().trim().min(1).max(100).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) }).parse(req.body);
    const { data, error } = await service.from('categories').update(input).eq('id', id).select('id,name,slug').maybeSingle();
    if (error) throw error;
    if (!data) throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Category not found.');
    res.json({ data });
  }));

  router.delete('/categories/:id', asyncRoute(async (req, res) => {
    const id = uuidSchema.parse(req.params.id);
    const { error, count } = await service.from('categories').delete({ count: 'exact' }).eq('id', id);
    if (error) throw error;
    if (!count) throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Category not found.');
    res.json({ data: { id, deleted: true } });
  }));

  return router;
}
