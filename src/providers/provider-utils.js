import axios from 'axios';
import FormData from 'form-data';
import { createReadStream, statSync } from 'node:fs';
import { AppError } from '../lib/errors.js';

export function createProviderHttp(timeout) {
  return axios.create({ timeout, maxRedirects: 0, maxBodyLength: Infinity, maxContentLength: Infinity });
}

export function assertApiSuccess(payload) {
  if (!payload || Number(payload.status) !== 200 || payload.msg !== 'OK') {
    throw new AppError(502, 'PROVIDER_REJECTED', 'The video provider rejected the request.');
  }
}

export function resultArray(payload) {
  if (Array.isArray(payload?.result)) return payload.result;
  return [];
}

export function validateUploadServer(urlValue, suffixes) {
  let url;
  try { url = new URL(urlValue); } catch { throw new AppError(502, 'PROVIDER_BAD_UPLOAD_SERVER', 'The provider returned an invalid upload server.'); }
  const host = url.hostname.toLowerCase();
  const validHost = suffixes.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
  if (url.protocol !== 'https:' || !validHost || url.username || url.password) {
    throw new AppError(502, 'PROVIDER_BAD_UPLOAD_SERVER', 'The provider returned an untrusted upload server.');
  }
  return url;
}

function getFormLength(form) {
  return new Promise((resolve, reject) => form.getLength((error, length) => error ? reject(error) : resolve(length)));
}

export async function postVideo({ http, url, filePath, originalName, fields, timeout }) {
  const stat = statSync(filePath);
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, String(value));
  form.append('file', createReadStream(filePath), {
    filename: originalName,
    contentType: 'video/mp4',
    knownLength: stat.size
  });
  const contentLength = await getFormLength(form);
  try {
    const response = await http.post(url.toString(), form, {
      headers: { ...form.getHeaders(), 'content-length': contentLength },
      timeout,
      maxBodyLength: Infinity,
      maxContentLength: Infinity
    });
    return response.data;
  } catch (error) {
    // Never log or expose provider URLs: DoodStream requires its API key in the upload URL.
    throw new AppError(502, 'PROVIDER_UPLOAD_FAILED', 'The video provider upload request failed.');
  }
}

export function safeAbsoluteHttpUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return url.toString();
  } catch { return null; }
}

export function apiUrl(base, endpoint, params) {
  const url = new URL(endpoint, `${base.replace(/\/$/, '')}/`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  return url;
}
