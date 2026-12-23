let videos = [];
let watchedHistory = [];
let currentView = new URLSearchParams(location.search).get('view') || 'home';
let providerLoadTimer;

const contentArea = document.querySelector('.content');
const navLinks = document.querySelectorAll('#navLinks a');
const sidebar = document.getElementById('sidebar');
const menuToggle = document.getElementById('menuToggle');
const searchInput = document.getElementById('searchInput');

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}
function formatViews(value) {
  const n = Number(value || 0);
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(n);
}
function formatDuration(seconds) {
  const value = Math.max(0, Math.floor(Number(seconds) || 0));
  const hours = Math.floor(value / 3600);
  const minutes = Math.floor((value % 3600) / 60);
  const secs = value % 60;
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}` : `${minutes}:${String(secs).padStart(2, '0')}`;
}
function shuffle(items) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}
function getCategories(video) { return Array.isArray(video.category) ? video.category : []; }
function mapVideo(video) {
  return {
    ...video,
    duration: Number(video.durationSeconds || 0),
    durationLabel: formatDuration(video.durationSeconds),
    category: Array.isArray(video.category) ? video.category : [],
    providerAssets: Array.isArray(video.providerAssets) ? video.providerAssets : []
  };
}
async function fetchVideos({ q = '', category = '' } = {}) {
  const params = new URLSearchParams({ limit: '1000' });
  if (q) params.set('q', q);
  if (category) params.set('category', category);
  const response = await fetch(`/api/public/videos?${params}`);
  if (!response.ok) throw new Error('Could not load published videos.');
  const payload = await response.json();
  return (payload.data || []).map(mapVideo);
}
async function fetchCategories() {
  const response = await fetch('/api/public/categories');
  if (!response.ok) throw new Error('Could not load categories.');
  const payload = await response.json();
  return payload.data || [];
}
function setActiveNav(view) { navLinks.forEach((link) => link.classList.toggle('active', link.dataset.view === view)); }
function renderCategoryBadges(categories) { return categories.map((category) => `<span class="category-badge">${escapeHtml(category)}</span>`).join(''); }

function createCard(video) {
  const card = document.createElement('article');
  card.className = 'video-card';
  card.tabIndex = 0;
  card.setAttribute('role', 'button');
  card.setAttribute('aria-label', `Watch ${video.title}`);
  const thumb = video.thumbnailUrl
    ? `<img src="${escapeHtml(video.thumbnailUrl)}" alt="" loading="lazy" /><i class="fas fa-play play-icon"></i><span class="duration">${escapeHtml(video.durationLabel)}</span>`
    : `<i class="fas fa-play play-icon"></i><span class="duration">${escapeHtml(video.durationLabel)}</span>`;
  card.innerHTML = `<div class="thumbnail">${thumb}</div><div class="video-info"><div class="video-title">${escapeHtml(video.title)}</div><div class="meta"><span><i class="fas fa-eye"></i> ${formatViews(video.views)}</span><span class="category-badge">${escapeHtml(getCategories(video)[0] || 'Video')}</span></div></div>`;
  const open = () => openVideo(video);
  card.addEventListener('click', open);
  card.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); } });
  return card;
}
function renderVideoList(title, items, emptyMessage = 'No published videos found.') {
  contentArea.innerHTML = `<div class="section-head"><h1>${escapeHtml(title)}</h1><span class="count-pill">${items.length} videos</span></div><div class="video-grid"></div>`;
  const grid = contentArea.querySelector('.video-grid');
  if (!items.length) grid.innerHTML = `<div class="empty-video-state" style="grid-column:1/-1;text-align:center;padding:3rem;color:var(--text-muted)">${escapeHtml(emptyMessage)}</div>`;
  else items.forEach((video) => grid.appendChild(createCard(video)));
}

function renderHome() { renderVideoList('Home', shuffle(videos).slice(0, 8)); }
function renderAll() { renderVideoList('All Videos', videos); }
async function renderCategories() {
  contentArea.innerHTML = '<div class="section-head"><h1>Categories</h1></div><div class="video-grid"></div>';
  const grid = contentArea.querySelector('.video-grid');
  try {
    const categories = await fetchCategories();
    if (!categories.length) { grid.innerHTML = '<p>No categories are available.</p>'; return; }
    categories.forEach((category) => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'video-card category-card';
      card.innerHTML = `<div style="background:var(--surface);border:1px solid var(--border);border-radius:16px;padding:2rem;text-align:center"><h3>${escapeHtml(category.name)}</h3></div>`;
      card.addEventListener('click', async () => {
        contentArea.innerHTML = '<p>Loading videos…</p>';
        try { renderVideoList(category.name, await fetchVideos({ category: category.slug })); }
        catch { renderVideoList(category.name, [], 'Could not load this category.'); }
      });
      grid.appendChild(card);
    });
  } catch { grid.innerHTML = '<p>Could not load categories.</p>'; }
}
function renderLatest() { renderVideoList('Latest', [...videos].sort((a, b) => a.addedDaysAgo - b.addedDaysAgo)); }
function renderMostViewed() { renderVideoList('Most Viewed', [...videos].sort((a, b) => b.views - a.views)); }
function renderLongest() { renderVideoList('Longest Video', [...videos].sort((a, b) => b.duration - a.duration)); }
function renderRandom() { renderVideoList('Random', shuffle(videos)); }
function renderRecentlyWatched() {
  const watched = watchedHistory.map((id) => videos.find((video) => String(video.id) === String(id))).filter(Boolean);
  renderVideoList('Recently Watched', watched, 'Click a video to add it to your history.');
}
function renderView() {
  switch (currentView) {
    case 'all': return renderAll();
    case 'categories': return renderCategories();
    case 'latest': return renderLatest();
    case 'most-viewed': return renderMostViewed();
    case 'longest': return renderLongest();
    case 'random': return renderRandom();
    case 'recently-watched': return renderRecentlyWatched();
    default: return renderHome();
  }
}

function renderWatchPage(video) {
  watchedHistory = [video.id, ...watchedHistory.filter((id) => String(id) !== String(video.id))].slice(0, 20);
  try { localStorage.setItem('recentlyWatched', JSON.stringify(watchedHistory)); } catch { /* Browsing still works when storage is disabled. */ }
  const categories = getCategories(video);
  const sources = video.providerAssets || [];
  const sourceOptions = sources.map((source) => `<option value="${escapeHtml(source.provider)}">${source.provider === 'lulustream' ? 'LuluStream' : 'DoodStream'}</option>`).join('');
  const player = sources.length
    ? `<div class="video-player-container provider-player">${sources.length > 1 ? `<label class="provider-picker">Playback provider <select id="providerSelect">${sourceOptions}</select></label>` : `<p class="provider-label">Playing on ${sources[0].provider === 'lulustream' ? 'LuluStream' : 'DoodStream'}</p>`}<p class="player-status" id="playerStatus" aria-live="polite"><i class="fas fa-spinner fa-spin" aria-hidden="true"></i> Connecting to the external player…</p><iframe id="providerFrame" src="${escapeHtml(sources[0].playerUrl)}" title="${escapeHtml(video.title)} video player" allow="autoplay; fullscreen; picture-in-picture" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe><p class="provider-note">Playback is provided by an external host. If it does not play, try another available provider.</p></div>`
    : '<div class="player-placeholder"><i class="fas fa-circle-exclamation"></i><p>This video is currently unavailable.</p></div>';
  const moreVideos = videos.filter((item) => String(item.id) !== String(video.id));
  contentArea.innerHTML = `<div class="watch-page"><div class="watch-main-area"><a href="#" class="back-btn" id="backToVideos"><i class="fas fa-arrow-left"></i> Back to videos</a><div class="player-wrapper">${player}</div><h1 class="watch-title">${escapeHtml(video.title)}</h1>${video.description ? `<p class="watch-description">${escapeHtml(video.description)}</p>` : ''}<div class="watch-meta"><span class="watch-views"><i class="fas fa-eye"></i> ${formatViews(video.views)} views</span><div class="watch-cats">${renderCategoryBadges(categories)}</div></div><div class="section-label">Related Videos</div></div><div class="more-section"><div class="more-header"><i class="fas fa-list-ul"></i><h3>More Videos</h3></div><div class="more-grid"></div></div></div>`;
  document.getElementById('backToVideos').addEventListener('click', (event) => { event.preventDefault(); renderView(); });
  const grid = contentArea.querySelector('.more-grid');
  if (!moreVideos.length) grid.innerHTML = '<p>No other published videos found.</p>';
  else moreVideos.forEach((item) => grid.appendChild(createCard(item)));
  document.getElementById('providerSelect')?.addEventListener('change', (event) => {
    const source = sources.find((item) => item.provider === event.target.value);
    if (source) {
      document.getElementById('providerFrame').src = source.playerUrl;
      const status = document.getElementById('playerStatus');
      if (status) status.innerHTML = '<i class="fas fa-spinner fa-spin" aria-hidden="true"></i> Connecting to the external player…';
      clearTimeout(providerLoadTimer);
      providerLoadTimer = setTimeout(() => {
        if (status) status.textContent = 'The player is taking longer than expected. Try another available provider.';
      }, 15000);
      const note = document.querySelector('.provider-note');
      if (note) note.textContent = 'Provider switched. Playback is controlled by the external host.';
    }
  });
  document.getElementById('providerFrame')?.addEventListener('error', () => {
    clearTimeout(providerLoadTimer);
    const note = document.querySelector('.provider-note');
    if (note) note.textContent = 'The external player could not be loaded. Try another available provider.';
    const status = document.getElementById('playerStatus');
    if (status) status.textContent = 'The external player could not be loaded.';
  });
  document.getElementById('providerFrame')?.addEventListener('load', () => {
    clearTimeout(providerLoadTimer);
    const status = document.getElementById('playerStatus');
    if (status) status.textContent = 'Player page loaded; video playback is not confirmed.';
  });
  if (document.getElementById('providerFrame')) {
    clearTimeout(providerLoadTimer);
    providerLoadTimer = setTimeout(() => {
      const status = document.getElementById('playerStatus');
      if (status) status.textContent = 'The player is taking longer than expected. Try another available provider.';
    }, 15000);
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

async function openVideo(video) {
  try {
    const response = await fetch(`/api/public/videos/${encodeURIComponent(video.id)}`);
    if (!response.ok) throw new Error('Video unavailable');
    const payload = await response.json();
    renderWatchPage(mapVideo(payload.data));
  } catch {
    renderWatchPage(video);
  }
}

navLinks.forEach((link) => link.addEventListener('click', (event) => {
  event.preventDefault();
  currentView = link.dataset.view;
  setActiveNav(currentView);
  renderView();
  if (window.innerWidth <= 800) {
    sidebar.classList.remove('open');
    menuToggle.setAttribute('aria-expanded', 'false');
    menuToggle.setAttribute('aria-label', 'Show sidebar');
  }
}));

let searchTimer;
searchInput.addEventListener('input', () => {
  clearTimeout(searchTimer);
  const query = searchInput.value.trim();
  if (!query) { renderView(); return; }
  searchTimer = setTimeout(async () => {
    contentArea.innerHTML = '<p>Searching published videos…</p>';
    try { renderVideoList('Search results', await fetchVideos({ q: query }), 'No published videos match your search.'); }
    catch { renderVideoList('Search results', [], 'Search is temporarily unavailable.'); }
  }, 250);
});

async function init() {
  contentArea.innerHTML = '<p>Loading published videos…</p>';
  try {
    videos = await fetchVideos();
    try { watchedHistory = JSON.parse(localStorage.getItem('recentlyWatched')) || []; } catch { watchedHistory = []; }
    setActiveNav(currentView);
    await renderView();
  } catch {
    contentArea.innerHTML = '<div class="empty-state"><h2>Video library unavailable</h2><p>Please try again later.</p><button type="button" class="btn-primary" id="reloadVideos">Retry</button></div>';
    document.getElementById('reloadVideos').addEventListener('click', init);
  }
}

init();
