import { Router } from 'express';
import { asyncRoute, AppError } from '../lib/errors.js';

function toPublicVideo(row) {
  const category = row.categories;
  const assets = (row.video_provider_assets || [])
    .filter((asset) => asset.is_playable && asset.player_url)
    .map((asset) => ({
      provider: asset.provider,
      playerUrl: asset.player_url,
      thumbnailUrl: asset.thumbnail_url,
      qualityData: Array.isArray(asset.quality_data) ? asset.quality_data : []
    }));
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    thumbnailUrl: row.thumbnail_url || assets.find((asset) => asset.thumbnailUrl)?.thumbnailUrl || null,
    durationSeconds: row.duration_seconds || 0,
    category: category?.name ? [category.name] : [],
    categoryId: row.category_id,
    categorySlug: category?.slug || null,
    views: Number(row.views || 0),
    addedDaysAgo: Math.max(0, (Date.now() - new Date(row.created_at).getTime()) / 86400000),
    providerAssets: assets
  };
}

export function createPublicRouter({ service }) {
  const router = Router();

  router.get('/videos', asyncRoute(async (req, res) => {
    const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 100, 1), 200);
    let query = service.from('videos')
      .select('id,title,description,category_id,thumbnail_url,duration_seconds,views,created_at,categories(id,name,slug),video_provider_assets(provider,player_url,thumbnail_url,is_playable,quality_data)')
      .eq('status', 'published')
      .order('created_at', { ascending: false })
      .limit(limit);
    if (typeof req.query.q === 'string' && req.query.q.trim()) query = query.ilike('title', `%${req.query.q.trim().slice(0, 100)}%`);
    if (typeof req.query.category === 'string') {
      const { data: category, error: categoryError } = await service.from('categories').select('id').eq('slug', req.query.category).maybeSingle();
      if (categoryError) throw categoryError;
      if (!category) return res.json({ data: [] });
      query = query.eq('category_id', category.id);
    }
    const { data, error } = await query;
    if (error) throw error;
    res.json({ data: (data || []).map(toPublicVideo) });
  }));

  router.get('/videos/:id', asyncRoute(async (req, res) => {
    const { data: row, error } = await service.from('videos')
      .select('id,title,description,category_id,thumbnail_url,duration_seconds,views,created_at,categories(id,name,slug),video_provider_assets(provider,player_url,thumbnail_url,is_playable,quality_data)')
      .eq('id', req.params.id)
      .eq('status', 'published')
      .maybeSingle();
    if (error) throw error;
    if (!row) throw new AppError(404, 'VIDEO_NOT_FOUND', 'Video not found.');
    const { error: viewError } = await service.rpc('increment_video_view', { p_video_id: row.id });
    if (viewError) throw viewError;
    res.json({ data: toPublicVideo({ ...row, views: Number(row.views || 0) + 1 }) });
  }));

  router.get('/categories', asyncRoute(async (_req, res) => {
    const { data, error } = await service.from('categories').select('id,name,slug').order('name');
    if (error) throw error;
    res.json({ data: data || [] });
  }));

  return router;
}
