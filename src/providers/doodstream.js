import { createProviderHttp, assertApiSuccess, resultArray, validateUploadServer, postVideo, apiUrl, safeAbsoluteHttpUrl } from './provider-utils.js';
import { AppError } from '../lib/errors.js';

export class DoodStreamProvider {
  constructor({ apiKey, apiBase, timeout, httpClient }) {
    this.apiKey = apiKey;
    this.apiBase = apiBase;
    this.timeout = timeout;
    this.http = httpClient || createProviderHttp(timeout);
  }

  async getUploadServer() {
    const { data } = await this.http.get(apiUrl(this.apiBase, 'upload/server', { key: this.apiKey }));
    assertApiSuccess(data);
    return validateUploadServer(data.result, ['cloudatacdn.com']);
  }

  async upload({ filePath, originalName, title }) {
    const server = await this.getUploadServer();
    // DoodStream's documented upload form requires api_key and its sample also adds the key to the upload URL.
    server.search = encodeURIComponent(this.apiKey);
    const payload = await postVideo({
      http: this.http,
      url: server,
      filePath,
      originalName,
      timeout: this.timeout,
      fields: { api_key: this.apiKey, new_title: title }
    });
    assertApiSuccess(payload);
    const item = resultArray(payload)[0];
    const fileCode = item?.filecode;
    if (typeof fileCode !== 'string' || !fileCode) throw new AppError(502, 'PROVIDER_BAD_UPLOAD_RESPONSE', 'DoodStream returned no usable file code.');
    return { fileCode, playerUrl: safeAbsoluteHttpUrl(item.protected_embed) };
  }

  async getFileInfo(fileCode, previouslyReturnedPlayerUrl = null) {
    const { data } = await this.http.get(apiUrl(this.apiBase, 'file/info', { key: this.apiKey, file_code: fileCode }));
    assertApiSuccess(data);
    const info = resultArray(data)[0];
    if (!info || info.filecode !== fileCode) throw new AppError(502, 'PROVIDER_BAD_FILE_INFO', 'DoodStream returned no file information.');
    const playerUrl = safeAbsoluteHttpUrl(previouslyReturnedPlayerUrl) || safeAbsoluteHttpUrl(info.protected_embed);
    return {
      fileCode,
      thumbnailUrl: typeof info.single_img === 'string' ? info.single_img : null,
      durationSeconds: Number.isFinite(Number(info.length)) ? Number(info.length) : null,
      canPlay: Number(info.canplay) === 1,
      providerStatus: info.status,
      playerUrl,
      qualityData: []
    };
  }

  async checkStatus(fileCode) {
    const { data } = await this.http.get(apiUrl(this.apiBase, 'file/check', { key: this.apiKey, file_code: fileCode }));
    assertApiSuccess(data);
    const item = resultArray(data)[0];
    return item?.status || 'unknown';
  }

  async health() {
    const { data } = await this.http.get(apiUrl(this.apiBase, 'account/info', { key: this.apiKey }));
    assertApiSuccess(data);
    return { ok: true };
  }
}
