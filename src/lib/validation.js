import { z } from 'zod';

export const videoMetadataSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(10000).optional().default(''),
  categoryId: z.string().uuid().nullable().optional(),
  thumbnailUrl: z.string().url().max(2048).refine((value) => value.startsWith('https://'), 'Thumbnail URLs must use HTTPS.').nullable().optional()
});

export const uuidSchema = z.string().uuid();

export function parseVideoFileType(fileType) {
  return fileType?.mime === 'video/mp4' && fileType?.ext === 'mp4';
}
