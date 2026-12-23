import { createProviderHttp, assertApiSuccess, resultArray, validateUploadServer, postVideo, apiUrl } from './provider-utils.js';
import { AppError } from '../lib/errors.js';

export class LuluStreamProvider {
  constructor({ apiKey, apiBase, timeout, httpClient }) {
    this.apiKey = apiKey;
    this.apiBase = apiBase;
    this.timeout = timeout;
    this.http = httpClient || createProviderHttp(timeout);
  }

  async getUploadServer() {
    const { data } = await this.http.get(apiUrl(this.apiBase, 'upload/server', { key: this.apiKey }));
    assertApiSuccess(data);
    return validateUploadServer(data.result, ['myvideo.com', 'lulustream.com']);
  }

  async upload({ filePath, originalName, title, description }) {
    const server = await this.getUploadServer();
    const payload = await postVideo({
      http: this.http,
      url: server,
      filePath,
      originalName,
      timeout: this.timeout,
      fields: { key: this.apiKey, file_title: title, file_descr: description, file_public: 1 }
    });
    assertApiSuccess(payload);
    const uploadedFile = resultArray(payload.files ? { result: payload.files } : payload)[0];
    const fileCode = uploadedFile?.filecode;
    if (uploadedFile?.status !== 'OK' || typeof fileCode !== 'string' || !fileCode) {
      throw new AppError(502, 'PROVIDER_BAD_UPLOAD_RESPONSE', 'LuluStream returned no usable file code.');
    }
    return { fileCode };
  }

  async getFileInfo(fileCode) {
    const { data } = await this.http.get(apiUrl(this.apiBase, 'file/info', { key: this.apiKey, file_code: fileCode }));
    assertApiSuccess(data);
    const info = resultArray(data)[0];
    if (!info || info.file_code !== fileCode) throw new AppError(502, 'PROVIDER_BAD_FILE_INFO', 'LuluStream returned no file information.');
    return {
      fileCode,
      thumbnailUrl: typeof info.player_img === 'string' ? info.player_img : null,
      durationSeconds: Number.isFinite(Number(info.file_length)) ? Number(info.file_length) : null,
      canPlay: Number(info.canplay) === 1,
      providerStatus: info.status,
      playerUrl: null,
      // The documented API exposes encoding labels (h/l), not stable output resolutions or an embed URL.
      qualityData: []
    };
  }

  async getEncodings(fileCode) {
    const { data } = await this.http.get(apiUrl(this.apiBase, 'file/encodings', { key: this.apiKey, file_code: fileCode }));
    assertApiSuccess(data);
    return resultArray(data).map((encoding) => ({ status: encoding.status, progress: encoding.progress, quality: encoding.quality }));
  }

  async health() {
    const { data } = await this.http.get(apiUrl(this.apiBase, 'account/info', { key: this.apiKey }));
    assertApiSuccess(data);
    return { ok: true };
  }
}
