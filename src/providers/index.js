export function createProviders(env) {
  const providers = {};
  if (env.LULU_API_KEY) {
    // Imported lazily so a missing credential can disable just one provider.
    providers.lulustream = new LuluStreamProvider({ apiKey: env.LULU_API_KEY, apiBase: env.LULU_API_BASE_URL, timeout: env.UPLOAD_TIMEOUT_MS });
  }
  if (env.DOODSTREAM_API_KEY) {
    providers.doodstream = new DoodStreamProvider({ apiKey: env.DOODSTREAM_API_KEY, apiBase: env.DOOD_API_BASE_URL, timeout: env.UPLOAD_TIMEOUT_MS });
  }
  return providers;
}

import { LuluStreamProvider } from './lulustream.js';
import { DoodStreamProvider } from './doodstream.js';
