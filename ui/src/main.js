// App bootstrap, shell, navigation, window controls and shortcuts.
import './styles.css';
import { call, onEvent, safe, appWindow } from './lib/api.js';
import { state, bus, player, rememberTracks, refreshFavSet, reloadLibrary, refreshHistory, refreshPlaylists, currentTrack } from './lib/store.js';
import { applyTheme } from './lib/themes.js';
import { initPlayer, playerUi } from './lib/player.js';
import { hydrateCovers } from './lib/covers.js';
import { esc, icon, toast, $, $$ } from './lib/util.js';
import * as discover from './views/discover.js';
import * as library from './views/library.js';
import * as search from './views/search.js';
import * as collections from './views/collections.js';
import * as settings from './views/settings.js';

const NAV = [
  { section: 'Explorar' },
  { id: 'discover', label: 'Descubrir', ico: 'compass' },
  { id: 'library', label: 'Biblioteca', ico: 'library', count: 'library' },
  { id: 'search', label: 'Búsqueda', ico: 'search' },
  { section: 'Tu música' },
  { id: 'favorites', label: 'Favoritos', ico: 'heart', count: 'favorites' },
  { id: 'history', label: 'Historial', ico: 'history' },
  { id: 'playlists', label: 'Listas', ico: 'playlist' },
  { id: 'downloads', label: 'Descargas', ico: 'download' },
];
const VIEW_IDS = ['discover', 'library', 'search', 'favorites', 'history', 'playlists', 'downloads', 'settings'];
let currentView = null;
let currentParams = {};
let cleanup = null;
let viewHost = null;
let navToken = 0;

const isMini = new URLSearchParams(location.search).has('mini');

async function start() {
  if (isMini) {
    document.body.classList.add('mini-mode');
    const res = await safe('bootstrap');
    if (!res.ok) { document.getElementById('app').textContent = `Error: ${res.error}`; return; }
    applyBoot(res.value);
    initPlayer({ mini: true });
    return;
  }
  const res = await safe('bootstrap');
  if (!res.ok) {
    document.getElementById('app').innerHTML = `<div class="empty" style="height:100vh"><div class="big">${icon('info')}</div><h4>No se pudo iniciar</h4><p class="small">${esc(res.error)}</p></div>`;
    return;
  }
  buildShell();
  applyBoot(res.value);
  updateSidebarCounts();
  initPlayer();
  bindEvents();
  bindShortcuts();
  const initial = VIEW_IDS.includes(state.config.lastView) ? state.config.lastView : 'discover';
  navigate(initial, {}, true);
  // The full library is loaded on demand by the Biblioteca view; startup only
  // needs the count from bootstrap.
  refreshHistory();
}

function applyBoot(boot) {
  state.version = boot.version || '';
  state.dataRoot = boot.dataRoot || '';
  state.attribution = boot.attribution || '';
  state.config = boot.config || {};
  state.genres = boot.genres?.genres || [];
  state.favorites = boot.favorites || [];
  state.history = boot.history || [];
  state.played = new Set(boot.played || []);
  for (const h of state.history) if (h?.key) state.played.add(h.key);
  state.playlists = boot.playlists || [];
  state.tools = boot.tools || { ytdlp: null, ffmpeg: false };
  state.libraryCount = boot.libraryCount || 0;
  state.libraryOrder = boot.libraryOrder || [];
  if (boot.player) state.player = { ...state.player, ...boot.player };
  rememberTracks(boot.favorites);
  rememberTracks(boot.player?.tracks || []);
  rememberTracks(boot.history);
  refreshFavSet();
  applyTheme(state.config.theme || 'auto', { performance: !!state.config.performanceMode });
}

function buildShell() {
  const app = document.getElementById('app');
  app.innerHTML = `
    <div class="bg" aria-hidden="true"><div class="bg-cover" id="bg-cover"></div><div class="bg-grain"></div></div>
    <header class="titlebar" data-tauri-drag-region>
      <div class="brand" data-tauri-drag-region><img src="/icon.png" alt="" draggable="false">MusicMap</div>
      <div class="tb-track" id="tb-track" data-tauri-drag-region></div>
      <div class="win-controls">
        <button class="win-btn" id="win-min" title="Minimizar" aria-label="Minimizar">${icon('min')}</button>
        <button class="win-btn" id="win-max" title="Maximizar" aria-label="Maximizar">${icon('max')}</button>
        <button class="win-btn close" id="win-close" title="Cerrar" aria-label="Cerrar">${icon('close')}</button>
      </div>
    </header>
    <div class="shell">
      <aside class="sidebar" id="sidebar" aria-label="Navegación">
        <nav id="nav-main" class="col" style="gap:2px"></nav>
        <div class="nav-section" id="side-pl-head">Listas</div>
        <div class="side-playlists" id="side-playlists"></div>
        <div class="side-foot">
          <button class="nav-item" data-nav="settings"><span class="ico">${icon('settings')}</span><span>Ajustes</span></button>
        </div>
      </aside>
      <main class="view" id="view"></main>
    </div>
    <footer class="playerbar" id="playerbar"></footer>
    <div id="toasts"></div>`;
  viewHost = $('#view');

  const nav = $('#nav-main');
  nav.innerHTML = NAV.map((item) => {
    if (item.section) return `<div class="nav-section">${esc(item.section)}</div>`;
    return `<button class="nav-item" data-nav="${item.id}"><span class="ico">${icon(item.ico)}</span><span class="grow ellipsis">${esc(item.label)}</span>${item.count ? `<span class="count" data-count="${item.count}"></span>` : ''}</button>`;
  }).join('');
  nav.addEventListener('click', (e) => {
    const b = e.target.closest('[data-nav]');
    if (b) navigate(b.dataset.nav);
  });
  $('#sidebar').addEventListener('click', (e) => {
    const pl = e.target.closest('[data-side-pl]');
    if (pl) { navigate('playlists', { id: pl.dataset.sidePl }); return; }
    const b = e.target.closest('[data-nav]');
    if (b && b.closest('.side-foot')) navigate(b.dataset.nav);
  });
  $('#win-min').addEventListener('click', () => appWindow().minimize());
  $('#win-max').addEventListener('click', () => appWindow().toggleMaximize());
  $('#win-close').addEventListener('click', () => appWindow().close());
  renderSidePlaylists();
  updateSidebarCounts();
}

function updateSidebarCounts() {
  const lib = state.library.length || state.libraryCount || 0;
  const libEl = document.querySelector('[data-count="library"]');
  if (libEl) { libEl.textContent = lib ? lib.toLocaleString('es') : ''; libEl.style.display = lib ? '' : 'none'; }
  const favEl = document.querySelector('[data-count="favorites"]');
  if (favEl) { favEl.textContent = state.favorites.length || ''; favEl.style.display = state.favorites.length ? '' : 'none'; }
}

function renderSidePlaylists() {
  const host = $('#side-playlists');
  if (!host) return;
  const head = $('#side-pl-head');
  const list = state.playlists.slice(0, 8);
  if (head) head.style.display = list.length ? '' : 'none';
  host.innerHTML = list.map((p) => `<button class="nav-item ellipsis ${currentView === 'playlists' && currentParams.id === p.id ? 'active' : ''}" data-side-pl="${esc(p.id)}" title="${esc(p.name)}"><span class="ico">${icon('playlist')}</span><span class="ellipsis">${esc(p.name)}</span></button>`).join('');
}

function setActiveNav(view, params) {
  $$('#nav-main .nav-item, .side-foot .nav-item', document).forEach((b) => {
    b.classList.toggle('active', b.dataset.nav === view && view !== 'playlists');
  });
  renderSidePlaylists();
}

async function navigate(view, params = {}, replace = false) {
  if (!VIEW_IDS.includes(view)) view = 'discover';
  if (cleanup) { try { cleanup(); } catch (e) { console.error('cleanup', e); } cleanup = null; }
  currentView = view;
  currentParams = params || {};
  const token = ++navToken;
  setActiveNav(view, currentParams);
  viewHost.scrollTop = 0;
  const ctx = { navigate, params: currentParams, post: (v, p) => navigate(v, p, true) };
  try {
    let maybeCleanup;
    if (view === 'discover') maybeCleanup = discover.mount(viewHost, ctx);
    else if (view === 'library') maybeCleanup = library.mount(viewHost, ctx);
    else if (view === 'search') maybeCleanup = search.mount(viewHost, ctx);
    else if (view === 'favorites') maybeCleanup = collections.mountFavorites(viewHost, ctx);
    else if (view === 'history') maybeCleanup = collections.mountHistory(viewHost, ctx);
    else if (view === 'playlists') maybeCleanup = collections.mountPlaylists(viewHost, ctx);
    else if (view === 'downloads') maybeCleanup = collections.mountDownloads(viewHost, ctx);
    else if (view === 'settings') maybeCleanup = settings.mount(viewHost, ctx);
    if (token === navToken && typeof maybeCleanup === 'function') cleanup = maybeCleanup;
    else if (typeof maybeCleanup === 'function') maybeCleanup();
    hydrateCovers(viewHost);
  } catch (e) {
    console.error('view mount', view, e);
    viewHost.innerHTML = `<div class="empty"><div class="big">${icon('info')}</div><h4>No se pudo abrir la vista</h4><p class="small">${esc(String(e?.message || e))}</p></div>`;
  }
  // Persist last view quietly (settings/draft saves must not be clobbered).
  if (currentView !== 'settings') {
    state.config.lastView = view;
    saveLastView(view);
  }
}

let lastViewSave = 0;
function saveLastView(view) {
  const now = Date.now();
  if (now - lastViewSave < 1500) return;
  lastViewSave = now;
  // Dedicated command so switching views never re-sends player settings.
  safe('set_last_view', { view });
}

function bindEvents() {
  bus.on('toast', (p) => { if (p?.message) toast(p.message, p.type, p.ms); });
  bus.on('favorites', () => { updateSidebarCounts(); });
  bus.on('playlists-changed', async () => { await refreshPlaylists(); renderSidePlaylists(); });
  bus.on('track-started', () => { refreshHistoryDebounced(); });
  document.addEventListener('mpp-navigate', (e) => {
    if (e.detail?.view) navigate(e.detail.view, e.detail.params || {});
  });
  document.addEventListener('mpp-library-changed', async () => {
    await reloadLibrary();
    updateSidebarCounts();
  });

  onEvent('library://updated', async (summary) => {
    if (summary && typeof summary.total === 'number') {
      state.libraryCount = summary.total;
      updateSidebarCounts();
    }
    if (state.libraryLoaded) await reloadLibrary();
    else bus.emit('library');
    if (summary && (summary.added || summary.removed || summary.updated)) {
      bus.emit('library-updated', summary);
    }
  });
  onEvent('download://progress', (p) => {
    if (!p?.id) return;
    const job = state.downloads.find((j) => j.id === p.id);
    if (job) { job.percent = p.percent; bus.emit('downloads'); }
  });
  onEvent('download://done', (job) => {
    if (!job?.id) return;
    const i = state.downloads.findIndex((j) => j.id === job.id);
    if (i >= 0) state.downloads[i] = job; else state.downloads.unshift(job);
    bus.emit('downloads');
    if (job.status === 'done') toast(`Descarga completada: ${job.title}`, 'ok', 4200);
    else if (job.status === 'error') toast(`Error al descargar «${job.title}»: ${job.error}`, 'error', 5600);
  });

  let histTimer = null;
  function refreshHistoryDebounced() {
    if (histTimer) return;
    histTimer = setTimeout(async () => {
      histTimer = null;
      await refreshHistory();
      updateSidebarCounts();
    }, 900);
  }
}

function bindShortcuts() {
  window.addEventListener('keydown', (e) => {
    const tag = (e.target?.tagName || '').toLowerCase();
    const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable;
    const modalOpen = !!document.querySelector('.scrim');
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      if (currentView !== 'search') navigate('search');
      setTimeout(() => $('#search-input')?.focus(), 40);
      return;
    }
    if (mod && e.key.toLowerCase() === 'q') {
      e.preventDefault();
      appWindow().close();
      return;
    }
    if (typing || modalOpen) return;
    const p = state.player;
    if (e.code === 'Space') {
      e.preventDefault();
      if (p.state === 'stopped' || p.state === 'error') {
        if (p.tracks.length) player.playAt(p.index ?? 0); else return;
      } else player.toggle();
    } else if (e.key === 'ArrowRight' && (mod || e.altKey)) {
      e.preventDefault(); player.next();
    } else if (e.key === 'ArrowLeft' && (mod || e.altKey)) {
      e.preventDefault(); player.prev();
    } else if (e.key === 'ArrowRight') {
      e.preventDefault(); player.seek(Math.min((p.duration || 0), (p.position || 0) + 5));
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault(); player.seek(Math.max(0, (p.position || 0) - 5));
    } else if (e.key === 'ArrowUp' && mod) {
      e.preventDefault(); player.volume(Math.min(100, (p.volume || 0) + 5));
    } else if (e.key === 'ArrowDown' && mod) {
      e.preventDefault(); player.volume(Math.max(0, (p.volume || 0) - 5));
    } else if (e.key === 'Escape') {
      if (playerUi.isNpOpen()) playerUi.closeNowPlaying();
      else if (playerUi.isDrawerOpen()) playerUi.openDrawer(null);
    }
  });
}

start().catch((e) => {
  console.error(e);
  const app = document.getElementById('app');
  if (app) app.innerHTML = `<div class="empty" style="height:100vh"><div class="big">${icon('info')}</div><h4>Error inesperado</h4><p class="small">${esc(String(e?.message || e))}</p></div>`;
});
