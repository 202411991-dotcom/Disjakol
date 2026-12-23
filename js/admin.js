const submitForm = document.getElementById('submitForm');
const submitBtn = document.getElementById('submitBtn');
const manageList = document.getElementById('manageList');
const manageCount = document.getElementById('manageCount');
const pageTitle = document.getElementById('pageTitle');
const navLinks = document.querySelectorAll('.side-nav a[data-view]');
const providerHealth = document.getElementById('providerHealth');
let categories = [];
let pendingUploadIdempotencyKey = crypto.randomUUID();

async function api(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.body && !(options.body instanceof FormData)) headers.set('content-type', 'application/json');
  const response = await fetch(path, { ...options, headers });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error?.message || 'The request could not be completed.');
  return payload.data;
}

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString();
}

function createStatusBadge(status) {
  const badge = document.createElement('span');
  badge.className = 'status-pill';
  badge.textContent = status;
  return badge;
}

async function loadCategories(selected = '') {
  categories = await api('/api/admin/categories');
  const select = document.getElementById('categorySelect');
  select.replaceChildren(new Option('Uncategorized', ''));
  for (const category of categories) select.add(new Option(category.name, category.id, false, category.id === selected));
}

function renderCategoryManager() {
  const list = document.getElementById('categoryList');
  list.replaceChildren();
  for (const category of categories) {
    const row = document.createElement('div');
    row.className = 'category-manager-item';
    const label = document.createElement('span');
    label.textContent = category.name;
    row.appendChild(label);
    appendButton(row, 'Rename', 'btn-secondary', async () => {
      const name = prompt('Category name:', category.name);
      if (!name?.trim()) return;
      const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      try {
        await api(`/api/admin/categories/${category.id}`, { method: 'PATCH', body: JSON.stringify({ name: name.trim(), slug }) });
        await loadCategories();
        renderCategoryManager();
      } catch (error) { showActionError(error); }
    });
    appendButton(row, 'Delete', 'mi-del', async () => {
      if (!confirm(`Delete category “${category.name}”? Videos using it will become uncategorized.`)) return;
      try {
        await api(`/api/admin/categories/${category.id}`, { method: 'DELETE' });
        await loadCategories();
        renderCategoryManager();
        await renderManageList();
      } catch (error) { showActionError(error); }
    });
    list.appendChild(row);
  }
}

async function loadProviderHealth() {
  try {
    const states = await api('/api/admin/providers/health');
    providerHealth.textContent = states.map((item) => `${item.provider}: ${item.configured ? (item.healthy ? 'online' : 'unavailable') : 'not configured'}`).join(' · ');
  } catch { providerHealth.textContent = 'Provider health unavailable'; }
}

function appendButton(parent, label, className, handler) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = label;
  button.addEventListener('click', handler);
  parent.appendChild(button);
  return button;
}

async function editVideo(video) {
  const title = prompt('Video title:', video.title);
  if (title === null) return;
  const description = prompt('Video description:', video.description || '');
  if (description === null) return;
  const categoryHint = categories.map((category) => category.name).join(', ');
  const categoryName = prompt(`Category name (blank for uncategorized). Available: ${categoryHint}`, video.category || '');
  if (categoryName === null) return;
  const category = categories.find((item) => item.name.toLowerCase() === categoryName.trim().toLowerCase());
  if (categoryName.trim() && !category) return showActionError(new Error('Choose a category from the available names.'));
  const thumbnailUrl = prompt('HTTPS thumbnail URL (blank to use the provider thumbnail):', video.thumbnailUrl || '');
  if (thumbnailUrl === null) return;
  await api(`/api/admin/videos/${video.id}`, { method: 'PATCH', body: JSON.stringify({
    title,
    description,
    categoryId: category?.id || null,
    thumbnailUrl: thumbnailUrl.trim() || null
  }) });
  await renderManageList();
}

async function archiveVideo(video) {
  if (!confirm(`Archive “${video.title}”? It will be removed from public view.`)) return;
  await api(`/api/admin/videos/${video.id}`, { method: 'DELETE' });
  await renderManageList();
}

async function publishVideo(video) {
  if (video.status === 'published') await api(`/api/admin/videos/${video.id}/unpublish`, { method: 'POST' });
  else await api(`/api/admin/videos/${video.id}/publish`, { method: 'POST' });
  await renderManageList();
}

async function retryProvider(video, provider) {
  await api(`/api/admin/videos/${video.id}/retry/${provider}`, { method: 'POST' });
  await renderManageList();
}

async function renderManageList() {
  const videos = await api('/api/admin/videos');
  await loadCategories();
  renderCategoryManager();
  manageList.replaceChildren();
  manageCount.textContent = `${videos.length} video${videos.length === 1 ? '' : 's'} total`;
  if (!videos.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.innerHTML = '<i class="fas fa-inbox"></i><h3>No videos found</h3><p>Upload a video to start a dual-provider job.</p>';
    manageList.appendChild(empty);
    return;
  }

  for (const video of videos) {
    const item = document.createElement('article');
    item.className = 'manage-item';
    const info = document.createElement('div');
    info.className = 'mi-info';
    const titleRow = document.createElement('div');
    titleRow.className = 'mi-title-row';
    const title = document.createElement('span');
    title.className = 'mi-title';
    title.textContent = video.title;
    titleRow.append(title, createStatusBadge(video.status));
    info.appendChild(titleRow);
    const meta = document.createElement('div');
    meta.className = 'mi-meta';
    meta.textContent = `${video.category || 'Uncategorized'} · ${video.views} views · Updated ${formatDate(video.updatedAt)}`;
    info.appendChild(meta);

    const providerList = document.createElement('div');
    providerList.className = 'provider-status-list';
    for (const provider of ['lulustream', 'doodstream']) {
      const asset = video.providers.find((entry) => entry.provider === provider);
      const job = video.jobs.find((entry) => entry.provider === provider);
      const label = provider === 'lulustream' ? 'LuluStream' : 'DoodStream';
      const encoding = Array.isArray(asset?.encoding_details)
        ? asset.encoding_details.map((entry) => `${entry.quality || ''} ${entry.status || ''}${Number.isFinite(Number(entry.progress)) ? ` ${entry.progress}%` : ''}`.trim()).filter(Boolean).join(', ')
        : '';
      const state = document.createElement('span');
      state.className = 'provider-status';
      state.textContent = `${label}: ${asset?.upload_status || job?.status || 'not started'}${asset?.is_playable ? ' · playable' : ''}${asset?.encoding_status === 'processing' ? ` · encoding${encoding ? ` (${encoding})` : ''}` : ''}${asset?.encoding_status === 'ready' && !asset?.is_playable ? ' · no verified player URL' : ''}${job?.errorMessage ? ` · ${job.errorMessage}` : ''}`;
      providerList.appendChild(state);
      if (job?.status === 'failed') appendButton(providerList, `Retry ${label}`, 'btn-secondary', () => retryProvider(video, provider).catch(showActionError));
    }
    info.appendChild(providerList);

    const actions = document.createElement('div');
    actions.className = 'manage-actions';
    appendButton(actions, 'Edit', 'btn-secondary', () => editVideo(video).catch(showActionError));
    appendButton(actions, video.status === 'published' ? 'Unpublish' : 'Publish', 'btn-secondary', () => publishVideo(video).catch(showActionError));
    appendButton(actions, 'Archive', 'mi-del', () => archiveVideo(video).catch(showActionError));
    item.append(info, actions);
    manageList.appendChild(item);
  }
}

function showActionError(error) { alert(error.message || 'The action failed.'); }

navLinks.forEach((link) => link.addEventListener('click', async (event) => {
  event.preventDefault();
  navLinks.forEach((item) => item.classList.toggle('active', item === link));
  document.querySelectorAll('.view-section').forEach((view) => view.classList.remove('active-view'));
  if (link.dataset.view === 'manage') {
    pageTitle.textContent = 'Manage Videos';
    document.getElementById('manageView').classList.add('active-view');
    try { await renderManageList(); } catch (error) { showActionError(error); }
  } else {
    pageTitle.textContent = 'Submit a New Video';
    document.getElementById('submitView').classList.add('active-view');
  }
}));

document.getElementById('refreshManageBtn').addEventListener('click', () => renderManageList().catch(showActionError));
document.getElementById('fFile').addEventListener('change', () => { pendingUploadIdempotencyKey = crypto.randomUUID(); });
['fTitle', 'fDescription', 'categorySelect'].forEach((id) => document.getElementById(id).addEventListener('input', () => { pendingUploadIdempotencyKey = crypto.randomUUID(); }));
document.getElementById('addCategoryBtn')?.addEventListener('click', async () => {
  const name = prompt('New category name:');
  if (!name?.trim()) return;
  const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  try { await api('/api/admin/categories', { method: 'POST', body: JSON.stringify({ name: name.trim(), slug }) }); await loadCategories(); renderCategoryManager(); }
  catch (error) { showActionError(error); }
});

function uploadWithProgress(formData, idempotencyKey) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/admin/videos');
    xhr.setRequestHeader('idempotency-key', idempotencyKey);
    xhr.upload.addEventListener('progress', (event) => {
      if (!event.lengthComputable) return;
      const percent = Math.round((event.loaded / event.total) * 100);
      document.getElementById('uploadProgress').value = percent;
      document.getElementById('uploadProgressLabel').textContent = `Sending source file to server: ${percent}%`;
    });
    xhr.addEventListener('load', () => {
      let payload;
      try { payload = JSON.parse(xhr.responseText); } catch { return reject(new Error('The server returned an invalid response.')); }
      if (xhr.status < 200 || xhr.status >= 300) return reject(new Error(payload.error?.message || 'Upload failed.'));
      resolve(payload.data);
    });
    xhr.addEventListener('error', () => reject(new Error('The upload connection was interrupted. Retry with a new upload.')));
    xhr.send(formData);
  });
}

submitForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const file = document.getElementById('fFile').files[0];
  if (!file) return;
  if (file.type !== 'video/mp4' || !file.name.toLowerCase().endsWith('.mp4')) return showActionError(new Error('Select a valid MP4 file.'));
  const formData = new FormData();
  formData.append('title', document.getElementById('fTitle').value.trim());
  formData.append('description', document.getElementById('fDescription').value.trim());
  formData.append('categoryId', document.getElementById('categorySelect').value);
  formData.append('video', file, file.name);
  const progressWrap = document.getElementById('uploadProgressWrap');
  const progress = document.getElementById('uploadProgress');
  const progressLabel = document.getElementById('uploadProgressLabel');
  const message = document.getElementById('submitMessage');
  progressWrap.hidden = false;
  progress.value = 0;
  progressLabel.textContent = 'Preparing upload…';
  message.textContent = '';
  submitBtn.disabled = true;
  try {
    const result = await uploadWithProgress(formData, pendingUploadIdempotencyKey);
    progress.value = 100;
    progressLabel.textContent = 'Source file received. LuluStream and DoodStream jobs are queued independently.';
    message.textContent = `Draft created (${result.videoId}). Check Manage Videos for upload and playback status.`;
    submitForm.reset();
    pendingUploadIdempotencyKey = crypto.randomUUID();
  } catch (error) {
    message.textContent = error.message;
    message.className = 'admin-message auth-error';
  } finally {
    submitBtn.disabled = false;
  }
});

async function init() {
  const [categoriesResult] = await Promise.allSettled([loadCategories(), loadProviderHealth()]);
  if (categoriesResult.status === 'rejected') providerHealth.textContent = '';
}

init();
