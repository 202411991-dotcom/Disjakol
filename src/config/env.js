import 'dotenv/config';
import { z } from 'zod';

const schema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  FRONTEND_URL: z.string().url(),
  SUPABASE_URL: z.string().url(),
  SUPABASE_PUBLISHABLE_KEY: z.string().min(1),
  SUPABASE_SECRET_KEY: z.string().min(1),
  LULU_API_KEY: z.string().default(''),
  DOODSTREAM_API_KEY: z.string().default(''),
  LULU_API_BASE_URL: z.string().url().default('https://lulustream.com/api'),
  DOOD_API_BASE_URL: z.string().url().default('https://doodapi.co/api'),
  REDIS_URL: z.string().url(),
  MAX_VIDEO_SIZE_MB: z.coerce.number().positive().max(100000).default(2048),
  TEMP_UPLOAD_DIRECTORY: z.string().min(1).default('./var/uploads'),
  UPLOAD_TIMEOUT_MS: z.coerce.number().int().positive().default(1800000),
  PROVIDER_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(120000)
});

export function loadEnv(source = process.env) {
  const result = schema.safeParse(source);
  if (!result.success) {
    const details = result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  return result.data;
}
