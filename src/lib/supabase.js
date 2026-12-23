import { createClient } from '@supabase/supabase-js';

export function createSupabaseClients(env) {
  const options = { auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false } };
  return {
    service: createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, options),
    auth: createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, options)
  };
}
