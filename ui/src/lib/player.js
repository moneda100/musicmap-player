// Player bar, queue/lyrics drawer, Now Playing overlay and mini player.
import { call, onEvent, safe } from './api.js';
import { state, bus, currentTrack, player, isFavorite, toggleFavorite, rememberTracks, markPlayed } from './store.js';
import { getCover, setBackgroundCover, hydrateCovers } from './covers.js';
import { markPlayedRows } from './trackrow.js';
import { icon, fmtTime, esc, toast, promptDialog, confirmDialog, initials, $, $$ } from './util.js';

const lyricsCache = new Map(); // key -> Lyrics
let lyr = { key: null, loading: false, data: null };
let drawerOpen = false;
let drawerTab = 'queue';
let npOpen = false;
let seeking = false;
let lastKey = null;
let lastActive = -1;
let scrobbledKey = null;
let maxPos = 0;
let miniMode = false;
const els = {};

// ---------- small DOM helpers ----------
function setCoverEl(el, track, url) {
  if (!el) return;
  if (url) {
    el.style.backgroundImage = `url("${url}")`;
    el.classList.remove('ph');
    el.textContent = '';
  } else {
    el.style.backgroundImage = '';
    el.classList.add('ph');
    el.textContent = initials(track?.title || '?');
  }
}

function setRangeFill(input) {
  if (!input) return;
  const min = Number(input.min) || 0;
  const max = Number(input.max) || 1;
  const v = Number(input.value) || 0;
  input.style.setProperty('--fill', `${max > min ? ((v - min) / (max - min)) * 100 : 0}%`);
}

function progressInputs() {
  return [els.seek, els.npSeek].filter(Boolean);
}

function controlButtonsHtml(prefix) {
  return `
    <button class="btn icon ghost" data-ctl="shuffle" title="Aleatorio" aria-label="Aleatorio">${icon('shuffle')}</button>
    <button class="btn icon ghost" data-ctl="prev" title="Anterior" aria-label="Anterior">${icon('prev')}</button>
    <button class="pb-play" data-ctl="toggle" title="Reproducir / Pausar" aria-label="Reproducir o pausar"><span data-role="playicon">${icon('play')}</span></button>
    <button class="btn icon ghost" data-ctl="next" title="Siguiente" aria-label="Siguiente">${icon('next')}</button>
    <button class="btn icon ghost" data-ctl="repeat" title="Repetir" aria-label="Repetir">${icon('repeat')}</button>`;
}

function wireControls(root) {
  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-ctl]');
    if (!b) return;
    const ctl = b.dataset.ctl;
    if (ctl === 'toggle') {
      if (state.player.state === 'stopped' || state.player.state === 'error') {
        const p = state.player;
        if (p.index == null && p.tracks.length) player.playAt(0);
        else player.toggle();
      } else player.toggle();
    } else if (ctl === 'next') player.next();
    else if (ctl === 'prev') player.prev();
    else if (ctl === 'shuffle') player.shuffle(!state.player.shuffle);
    else if (ctl === 'repeat') {
      const cur = state.player.repeat || 'none';
      player.repeat(cur === 'none' ? 'all' : cur === 'all' ? 'one' : 'none');
    }
  });
}

// ---------- mount ----------
export function initPlayer({ mini = false } = {}) {
  miniMode = mini;
  if (mini) {
    mountMini();
  } else {
    mountBar();
    mountDrawer();
    mountNowPlaying();
  }
  bindBackendEvents();
  applyState(true);
  // The queue restore command is async in the backend; re-read the snapshot once
  // if boot/events have not delivered the queue yet. Never let this response
  // overwrite a queue already populated by a newer event or the bootstrap.
  call('player_state').then((snap) => {
    if (!snap || state.player.tracks?.length || !snap.tracks?.length) return;
    state.player = { ...state.player, ...snap };
    rememberTracks(snap.tracks);
    applyState(true);
  }).catch(() => {});
  if (!mini) {
    hydrateCovers(document.body);
  }
}

function mountBar() {
  const host = $('#playerbar');
  host.innerHTML = `
    <div class="pb-now">
      <button class="pb-cover vinyl" id="pb-cover-btn" title="Abrir reproductor" aria-label="Abrir reproductor">
        <span class="vinyl-disc"><span class="vinyl-label cover ph" id="pb-cover">♪</span></span>
      </button>
      <div class="pb-meta" id="pb-meta" title="Abrir reproductor">
        <div class="pb-title ellipsis" id="pb-title">Sin reproducción</div>
        <div class="pb-artist ellipsis" id="pb-artist">Elige música para empezar</div>
      </div>
      <button class="btn icon ghost sm" id="pb-fav" title="Favorito" aria-label="Favorito">${icon('heart')}</button>
    </div>
    <div class="pb-center">
      <div class="pb-controls" id="pb-controls">${controlButtonsHtml('bar')}</div>
      <div class="pb-progress">
        <span class="time" id="pb-cur">0:00</span>
        <input type="range" class="slider" id="pb-seek" min="0" max="1" step="0.1" value="0" aria-label="Progreso">
        <span class="time" id="pb-dur">0:00</span>
      </div>
    </div>
    <div class="pb-right">
      <button class="btn icon ghost" id="pb-lyrics" title="Letra" aria-label="Letra">${icon('lyrics')}</button>
      <button class="btn icon ghost" id="pb-queue" title="Cola de reproducción" aria-label="Cola">${icon('queue')}</button>
      <button class="btn icon ghost" id="pb-mini" title="Mini reproductor" aria-label="Mini reproductor">${icon('mini')}</button>
      <button class="btn icon ghost" id="pb-mute" title="Silenciar" aria-label="Silenciar">${icon('volume')}</button>
      <input type="range" class="slider vol" id="pb-vol" min="0" max="100" step="1" value="70" aria-label="Volumen">
    </div>`;
  els.cover = $('#pb-cover');
  els.coverBtn = $('#pb-cover-btn');
  els.title = $('#pb-title');
  els.artist = $('#pb-artist');
  els.fav = $('#pb-fav');
  els.playIcon = $('#pb-controls [data-role="playicon"]');
  els.shuffle = $('#pb-controls [data-ctl="shuffle"]');
  els.repeat = $('#pb-controls [data-ctl="repeat"]');
  els.seek = $('#pb-seek');
  els.cur = $('#pb-cur');
  els.dur = $('#pb-dur');
  els.lyrics = $('#pb-lyrics');
  els.queue = $('#pb-queue');
  els.mini = $('#pb-mini');
  els.mute = $('#pb-mute');
  els.vol = $('#pb-vol');
  let lastVol = state.config.volume || 70;

  wireControls($('#pb-controls'));
  $('#pb-meta').addEventListener('click', openNowPlaying);
  els.coverBtn.addEventListener('click', openNowPlaying);
  els.fav.addEventListener('click', () => {
    const t = currentTrack();
    if (t) toggleFavorite(t);
  });
  els.lyrics.addEventListener('click', () => { openDrawer('lyrics'); });
  els.queue.addEventListener('click', () => { openDrawer(drawerOpen && drawerTab === 'queue' ? null : 'queue'); });
  els.mini.addEventListener('click', async () => {
    const res = await safe('open_mini');
    if (!res.ok) toast(res.error, 'error');
  });
  els.seek.addEventListener('input', () => {
    seeking = true;
    els.cur.textContent = fmtTime(Number(els.seek.value));
    setRangeFill(els.seek);
  });
  els.seek.addEventListener('change', () => {
    player.seek(Number(els.seek.value));
    seeking = false;
  });
  els.vol.addEventListener('input', () => {
    const v = Number(els.vol.value);
    lastVol = v || lastVol;
    elVolume(v);
    player.volume(v);
  });
  els.mute.addEventListener('click', () => {
    const cur = state.player.volume || 0;
    const next = cur > 0 ? 0 : lastVol || 70;
    player.volume(next);
    els.vol.value = String(next);
    elVolume(next);
  });
  els.vol.value = String(state.player.volume ?? 70);
  elVolume(state.player.volume ?? 70);
}

function elVolume(v) {
  setRangeFill(els.vol);
  if (els.mute) els.mute.innerHTML = icon(v > 0 ? 'volume' : 'mute');
  const m = els.miniVol;
  if (m) { m.value = String(v); setRangeFill(m); }
  if (els.npVol) { els.npVol.value = String(v); setRangeFill(els.npVol); }
}

// ---------- drawer ----------
function mountDrawer() {
  const d = document.createElement('aside');
  d.id = 'drawer';
  d.className = 'drawer';
  d.setAttribute('aria-label', 'Cola y letra');
  d.innerHTML = `
    <div class="drawer-head">
      <div class="tabs" id="drawer-tabs">
        <button class="tab active" data-tab="queue">Cola</button>
        <button class="tab" data-tab="lyrics">Letra</button>
      </div>
      <span class="grow"></span>
      <button class="btn icon ghost sm" id="drawer-close" aria-label="Cerrar">${icon('x')}</button>
    </div>
    <div class="drawer-body" id="drawer-body"></div>`;
  document.body.appendChild(d);
  els.drawer = d;
  els.drawerBody = $('#drawer-body', d);
  d.addEventListener('click', (e) => {
    const tab = e.target.closest('[data-tab]');
    if (tab) {
      drawerTab = tab.dataset.tab;
      if (tab.dataset.tab === 'lyrics') ensureLyrics();
      renderDrawer();
    }
    if (e.target.closest('#drawer-close')) openDrawer(null);
  });
  els.drawerBody.addEventListener('click', handleQueueClick);
}

function openDrawer(tab) {
  if (tab === null) {
    drawerOpen = false;
    els.drawer?.classList.remove('open');
  } else {
    drawerOpen = true;
    if (tab) drawerTab = tab;
    if (drawerTab === 'lyrics') ensureLyrics();
    els.drawer.classList.add('open');
  }
  if (els.queue) els.queue.classList.toggle('active', drawerOpen && drawerTab === 'queue');
  if (els.lyrics) els.lyrics.classList.toggle('active', drawerOpen && drawerTab === 'lyrics');
  renderDrawer();
}

function renderDrawer() {
  if (!els.drawer) return;
  $$('#drawer-tabs .tab', els.drawer).forEach((b) => b.classList.toggle('active', b.dataset.tab === drawerTab));
  if (drawerTab === 'queue') renderQueue();
  else renderLyrics();
}

async function handleQueueClick(e) {
  if (e.target.closest('#q-save')) {
    const name = await promptDialog('Guardar cola como lista', 'Nombre de la lista', 'Mi cola');
    if (name) {
      const res = await safe('save_queue_as_playlist', { name });
      if (res.ok) {
        toast(`Lista "${name}" creada`, 'ok');
        bus.emit('playlists-changed');
      } else toast(res.error, 'error');
    }
    return;
  }
  if (e.target.closest('#q-clear')) {
    if (!state.player.tracks.length) return;
    if (await confirmDialog('Vaciar cola', 'Se quitarán todas las pistas de la cola actual.', 'Vaciar')) player.clear();
    return;
  }
  const item = e.target.closest('[data-qi]');
  if (!item) return;
  const i = Number(item.dataset.qi);
  const act = e.target.closest('[data-qact]')?.dataset.qact;
  if (act === 'remove') { player.removeAt(i); return; }
  if (act === 'up' && i > 0) { player.move(i, i - 1); return; }
  if (act === 'down' && i < state.player.tracks.length - 1) { player.move(i, i + 1); return; }
  if (!act) player.playAt(i);
}

function renderQueue() {
  const body = els.drawerBody;
  if (!body) return;
  if (drawerTab !== 'queue') return;
  body.onclick = null;
  body.style.whiteSpace = '';
  body.classList.remove('plain');
  const { tracks, index } = state.player;
  if (!tracks.length) {
    body.innerHTML = `<div class="empty"><div class="big">${icon('queue')}</div><h4>La cola está vacía</h4><p class="small">Reproduce algo desde Descubrir o Biblioteca.</p></div>`;
    return;
  }
  let total = 0;
  for (const t of tracks) total += Number(t.duration) || 0;
  body.innerHTML = `
    <div class="row" style="justify-content:space-between;margin:2px 0 10px">
      <span class="hint">${tracks.length} pistas · ${fmtTime(total)}</span>
      <div class="row">
        <button class="btn sm" id="q-save">Guardar lista</button>
        <button class="btn sm danger" id="q-clear">Vaciar</button>
      </div>
    </div>
    <div id="q-list">
      ${tracks.map((t, i) => `
        <div class="q-item ${i === index ? 'playing' : ''}" data-qi="${i}">
          <span class="cover ph" data-cover="${esc(t.key)}">${initials(t.title)}</span>
          <div class="grow">
            <div class="q-title ellipsis">${esc(t.title)}</div>
            <div class="q-sub ellipsis">${esc(t.artist || (t.source === 'youtube' ? 'YouTube' : 'Artista desconocido'))}</div>
          </div>
          <button class="btn icon ghost sm" data-qact="up" title="Subir" ${i === 0 ? 'disabled' : ''}>${icon('up')}</button>
          <button class="btn icon ghost sm" data-qact="down" title="Bajar" ${i === tracks.length - 1 ? 'disabled' : ''}>${icon('down')}</button>
          <button class="btn icon ghost sm" data-qact="remove" title="Quitar">${icon('x')}</button>
        </div>`).join('')}
    </div>`;
  hydrateCovers(body);
}

// ---------- lyrics ----------
async function fetchLyrics() {
  const t = currentTrack();
  if (!t) return null;
  if (lyricsCache.has(t.key)) return lyricsCache.get(t.key);
  const res = await safe('get_lyrics', { track: t });
  if (res.ok) {
    lyricsCache.set(t.key, res.value);
    return res.value;
  }
  throw new Error(res.error);
}

async function ensureLyrics() {
  const t = currentTrack();
  if (!t) { lyr = { key: null, loading: false, data: null }; renderLyrics(); return; }
  if (lyr.key === t.key && (lyr.loading || lyr.data)) { renderLyrics(); return; }
  lyr = { key: t.key, loading: true, data: null };
  renderLyrics();
  try {
    const data = await fetchLyrics();
    if (lyr.key === t.key) { lyr = { key: t.key, loading: false, data }; lastActive = -1; renderLyrics(); updateActiveLyric(); }
  } catch (e) {
    if (lyr.key === t.key) { lyr = { key: t.key, loading: false, data: null, error: String(e) }; renderLyrics(); }
  }
}

function lyricSourceLabel(src) {
  return { lrclib: 'LRCLIB', 'lyrics.ovh': 'lyrics.ovh', embedded: 'Etiqueta del archivo', none: 'Sin letra' }[src] || src || '';
}

function renderLyrics() {
  const targets = [];
  if (els.drawerBody && drawerTab === 'lyrics' && drawerOpen) targets.push(els.drawerBody);
  if (els.npLyrics && npOpen) targets.push(els.npLyrics);
  for (const box of targets) {
    const t = currentTrack();
    if (!t) {
      box.innerHTML = `<div class="empty small">Sin reproducción.</div>`;
      continue;
    }
    if (lyr.loading && lyr.key === t.key) {
      box.innerHTML = `<div class="empty small"><span class="spinner"></span><span>Buscando letra…</span></div>`;
      continue;
    }
    const data = lyr.key === t.key ? lyr.data : null;
    if (!data || (!data.plain && !(data.lines || []).length)) {
      box.classList.remove('plain');
      box.style.whiteSpace = '';
      box.dataset.synced = '0';
      box.innerHTML = `<div class="empty"><div class="big">${icon('lyrics')}</div><h4>Sin letra disponible</h4><p class="small">No se encontró letra para «${esc(t.title)}»${t.artist ? ` de ${esc(t.artist)}` : ''}.</p><button class="btn sm" data-retry-lyrics>Reintentar</button></div>`;
      box.querySelector('[data-retry-lyrics]')?.addEventListener('click', () => { lyricsCache.delete(t.key); lyr = { key: t.key, loading: false, data: null }; ensureLyrics(); });
      continue;
    }
    if (data.synced && (data.lines || []).length) {
      box.classList.remove('plain');
      box.style.whiteSpace = '';
      box.innerHTML = data.lines.map((l, i) => `<div class="lyric-line" data-li="${i}" data-ms="${l.timestamp_ms}">${esc(l.text || '♪')}</div>`).join('');
      box.dataset.lyricKey = t.key;
      box.dataset.synced = '1';
      box.onclick = (e) => {
        const line = e.target.closest('[data-li]');
        if (line) player.seek(Number(line.dataset.ms) / 1000);
      };
    } else {
      box.classList.add('plain');
      box.style.whiteSpace = 'pre-wrap';
      box.innerHTML = `<div class="lyric-plain">${esc(data.plain)}</div>`;
      box.dataset.lyricKey = t.key;
      box.dataset.synced = '0';
      box.onclick = null;
    }
    const badge = $('#np-lyr-src');
    if (badge) badge.textContent = lyricSourceLabel(data.source);
  }
  lastActive = -1;
  updateActiveLyric();
}

function updateActiveLyric() {
  if (lyr.loading || !lyr.data) return;
  const boxes = [];
  if (els.drawerBody && drawerTab === 'lyrics' && drawerOpen) boxes.push(els.drawerBody);
  if (els.npLyrics && npOpen) boxes.push(els.npLyrics);
  if (!boxes.length) return;
  const ms = (state.player.position || 0) * 1000;
  for (const box of boxes) {
    if (box.dataset.synced !== '1') continue;
    const lines = $$('.lyric-line', box);
    if (!lines.length) continue;
    let active = -1;
    for (let i = 0; i < lines.length; i++) {
      if (Number(lines[i].dataset.ms) <= ms) active = i; else break;
    }
    if (active === -1 && lines.length) active = 0;
    const prev = box.querySelector('.lyric-line.active');
    if (prev && Number(prev.dataset.li) === active) continue;
    prev?.classList.remove('active');
    const el = lines[active];
    if (el) {
      el.classList.add('active');
      if (box === els.npLyrics) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      else el.scrollIntoView({ block: 'nearest' });
    }
  }
}

// ---------- now playing overlay ----------
function mountNowPlaying() {
  const np = document.createElement('div');
  np.id = 'np';
  np.className = 'np-overlay';
  np.style.display = 'none';
  np.innerHTML = `
    <div class="np-top">
      <button class="btn icon ghost" id="np-close" title="Volver" aria-label="Volver">${icon('down')}</button>
      <span class="muted small">Reproduciendo</span>
      <span class="grow"></span>
      <button class="btn icon ghost" id="np-fav" title="Favorito" aria-label="Favorito">${icon('heart')}</button>
    </div>
    <div class="np-body">
      <div class="np-art">
        <div class="np-vinyl">
          <span class="vinyl-disc"><span class="vinyl-label cover ph" id="np-cover">♪</span></span>
        </div>
        <div class="np-meta">
          <h2 id="np-title" class="ellipsis"></h2>
          <div class="sub" id="np-sub"></div>
        </div>
        <div class="pb-controls" id="np-controls">${controlButtonsHtml('np')}</div>
        <div class="pb-progress" style="max-width:440px;width:100%">
          <span class="time" id="np-cur">0:00</span>
          <input type="range" class="slider" id="np-seek" min="0" max="1" step="0.1" value="0" aria-label="Progreso">
          <span class="time" id="np-dur">0:00</span>
        </div>
        <div class="row" style="width:100%;max-width:440px">
          <button class="btn icon ghost sm" id="np-vol-mute">${icon('volume')}</button>
          <input type="range" class="slider" id="np-vol" min="0" max="100" step="1" value="70" aria-label="Volumen">
          <button class="btn sm" id="np-enqueue">Añadir a la cola</button>
        </div>
      </div>
      <div class="col" style="height:100%;min-height:0">
        <div class="row">
          <h3 style="font-size:15px">Letra</h3>
          <span class="badge neutral" id="np-lyr-src"></span>
        </div>
        <div class="np-lyrics" id="np-lyrics"></div>
      </div>
    </div>`;
  document.body.appendChild(np);
  els.np = np;
  els.npCover = $('#np-cover', np);
  els.npTitle = $('#np-title', np);
  els.npSub = $('#np-sub', np);
  els.npCur = $('#np-cur', np);
  els.npDur = $('#np-dur', np);
  els.npSeek = $('#np-seek', np);
  els.npFav = $('#np-fav', np);
  els.npLyrics = $('#np-lyrics', np);
  els.npVol = $('#np-vol', np);
  els.npControls = $('#np-controls', np);
  els.npPlayIcon = $('#np-controls [data-role="playicon"]', np);
  els.npShuffle = $('#np-controls [data-ctl="shuffle"]', np);
  els.npRepeat = $('#np-controls [data-ctl="repeat"]', np);
  wireControls(els.npControls);
  $('#np-close', np).addEventListener('click', closeNowPlaying);
  els.npFav.addEventListener('click', () => { const t = currentTrack(); if (t) toggleFavorite(t); });
  els.npSeek.addEventListener('input', () => {
    seeking = true;
    els.npCur.textContent = fmtTime(Number(els.npSeek.value));
    setRangeFill(els.npSeek);
  });
  els.npSeek.addEventListener('change', () => {
    player.seek(Number(els.npSeek.value));
    seeking = false;
  });
  els.npVol.addEventListener('input', () => { const v = Number(els.npVol.value); elVolume(v); player.volume(v); });
  $('#np-enqueue', np).addEventListener('click', () => {
    const t = currentTrack();
    if (t) {
      // Re-enqueue the same track at the end of the queue.
      player.enqueue([t]);
    }
  });
}

function openNowPlaying() {
  if (!els.np) return;
  npOpen = true;
  els.np.style.display = 'flex';
  ensureLyrics();
  applyState(true);
}

function closeNowPlaying() {
  npOpen = false;
  if (els.np) els.np.style.display = 'none';
}

// ---------- backend events ----------
function bindBackendEvents() {
  onEvent('player://state', (snap) => {
    const p = state.player;
    const next = { ...p, ...snap };
    if (Array.isArray(snap.tracks)) next.tracks = snap.tracks;
    if (snap.duration === 0 && next.state !== 'stopped' && p.duration > 0 && snap.position > 0) next.duration = p.duration;
    state.player = next;
    rememberTracks(next.tracks);
    applyState();
  });
  onEvent('player://queue', (q) => {
    if (!q) return;
    state.player.tracks = q.tracks || [];
    state.player.index = q.index ?? null;
    state.player.shuffle = !!q.shuffle;
    state.player.repeat = q.repeat || 'none';
    rememberTracks(state.player.tracks);
    applyState(false);
  });
  onEvent('player://position', (payload) => {
    if (!Array.isArray(payload)) return;
    const [pos, dur] = payload;
    const p = state.player;
    p.position = pos;
    if (dur && dur > 0) p.duration = Math.max(p.duration || 0, dur);
    if (!seeking) updateProgress();
    trackScrobble(pos);
  });
  onEvent('player://track-started', (track) => {
    if (!track) return;
    markPlayed(track.key);
    markPlayedRows(track.key);
    bus.emit('played', track.key);
    bus.emit('track-started', track);
  });
  onEvent('player://error', (msg) => toast(String(msg), 'error', 5200));
}

function trackScrobble(pos) {
  if (!state.config.featuresLastfm) return;
  const t = currentTrack();
  if (!t || !t.artist || !t.title) return;
  if (scrobbledKey === t.key) return;
  maxPos = Math.max(maxPos, Number(pos) || 0);
  const dur = Number(t.duration || state.player.duration || 0);
  const threshold = dur > 30 ? Math.min(dur * 0.5, 240) : dur > 0 ? dur * 0.9 : 240;
  if (maxPos >= threshold && maxPos > 5) {
    scrobbledKey = t.key;
    const playedAt = Math.floor(Date.now() / 1000 - maxPos);
    safe('lastfm_scrobble', { track: t, playedAt }).then(async (res) => {
      if (res.ok) {
        const f = await safe('lastfm_flush');
        if (f.ok && f.value > 0) toast(`Scrobble enviado a Last.fm (${f.value})`, 'ok', 2200);
      }
    });
  }
}

// ---------- state application ----------
let lastStateStr = '';
function applyState(force = false) {
  const p = state.player;
  const t = currentTrack();
  const key = t?.key || null;
  const sig = JSON.stringify([key, p.state, p.volume, p.shuffle, p.repeat, p.duration, p.tracks.length, p.index, p.error]);
  const changed = force || sig !== lastStateStr;
  if (key !== lastKey) {
    lastKey = key;
    lastActive = -1;
    maxPos = 0;
    scrobbledKey = null;
    onTrackChanged(t);
  }
  if (!changed) { updateProgress(); return; }
  lastStateStr = sig;
  bus.emit('player', p);

  // bar
  if (!miniMode) {
    if (els.title) {
      const resumeHint = t && (p.state === 'paused' || p.state === 'stopped') && p.position > 0.5
        ? ` · ${p.state === 'paused' ? 'Pausado' : 'Te quedaste'} en ${fmtTime(p.position)}`
        : '';
      els.title.textContent = t ? t.title : 'Sin reproducción';
      els.artist.textContent = t ? (t.artist || (t.source === 'youtube' ? 'YouTube' : 'Artista desconocido')) + resumeHint : 'Elige música para empezar';
      els.title.title = els.title.textContent;
      els.titlebar = els.titlebar || $('#tb-track');
      if (els.titlebar) els.titlebar.textContent = t ? `${t.title}${t.artist ? ' — ' + t.artist : ''}` : '';
    }
    const playing = p.state === 'playing';
    const loading = p.state === 'loading';
    const iconHtml = loading ? '<span class="spinner" style="width:18px;height:18px;border-color:rgba(0,0,0,.25);border-top-color:currentColor"></span>' : icon(playing ? 'pause' : 'play');
    if (els.playIcon) els.playIcon.innerHTML = iconHtml;
    if (els.npPlayIcon) els.npPlayIcon.innerHTML = iconHtml;
    const sh = !!p.shuffle;
    els.shuffle?.classList.toggle('active', sh);
    els.npShuffle?.classList.toggle('active', sh);
    const rep = p.repeat || 'none';
    if (els.repeat) { els.repeat.innerHTML = icon(rep === 'one' ? 'repeatOne' : 'repeat'); els.repeat.classList.toggle('active', rep !== 'none'); els.repeat.title = rep === 'all' ? 'Repetir: todas' : rep === 'one' ? 'Repetir: una' : 'Repetir: desactivado'; }
    if (els.npRepeat) { els.npRepeat.innerHTML = icon(rep === 'one' ? 'repeatOne' : 'repeat'); els.npRepeat.classList.toggle('active', rep !== 'none'); }
    const fav = t && isFavorite(t.key);
    if (els.fav) { els.fav.innerHTML = icon(fav ? 'heartFill' : 'heart'); els.fav.classList.toggle('active', !!fav); els.fav.style.opacity = t ? '1' : '.4'; }
    if (els.npFav) { els.npFav.innerHTML = icon(fav ? 'heartFill' : 'heart'); els.npFav.classList.toggle('active', !!fav); }
    if (els.mute) els.mute.innerHTML = icon((p.volume ?? 0) > 0 ? 'volume' : 'mute');
    if (els.vol && document.activeElement !== els.vol) { els.vol.value = String(p.volume ?? 70); setRangeFill(els.vol); }
    if (els.npVol && document.activeElement !== els.npVol) { els.npVol.value = String(p.volume ?? 70); setRangeFill(els.npVol); }
    document.body.classList.toggle('is-playing', playing);

    // header error banner
    let errEl = $('#err-banner');
    if (p.error) {
      if (!errEl) {
        errEl = document.createElement('div');
        errEl.id = 'err-banner';
        errEl.className = 'card err-banner';
        errEl.style.cssText = 'padding:8px 14px;color:var(--danger);font-size:12.5px;';
        document.body.appendChild(errEl);
      }
      errEl.textContent = p.error;
      errEl.style.display = 'block';
    } else if (errEl) errEl.style.display = 'none';

    // now playing overlay
    if (els.npTitle) {
      els.npTitle.textContent = t ? t.title : 'Sin reproducción';
      els.npSub.textContent = t ? [t.artist, t.album, t.genre].filter(Boolean).join(' · ') + (t.source === 'youtube' ? ' · YouTube' : '') : '';
    }
    if (drawerOpen) renderDrawer();
    else renderQueueIfOpen();
  } else {
    applyMini(t);
  }
  updateProgress();
}

function renderQueueIfOpen() {
  // Keep the hidden drawer queue list in sync cheaply only when opened.
  if (drawerOpen && drawerTab === 'queue') renderQueue();
}

async function onTrackChanged(t) {
  // background + covers
  if (!t) {
    setBackgroundCover(null);
    document.getElementById('bg-cover')?.classList.remove('on');
    if (!miniMode) {
      setCoverEl(els.cover, null, null);
      setCoverEl(els.npCover, null, null);
      els.npLyrics && (els.npLyrics.innerHTML = '');
      lyr = { key: null, loading: false, data: null };
    } else setCoverEl(els.miniCover, null, null);
    document.title = 'MusicMap Player';
    return;
  }
  rememberTracks([t]);
  if (!miniMode) {
    setCoverEl(els.cover, t, null);
    setCoverEl(els.npCover, t, null);
  } else {
    setCoverEl(els.miniCover, t, null);
  }
  document.title = `${t.title} — MusicMap Player`;
  lyr = { key: t.key, loading: false, data: null };
  if (!miniMode && drawerOpen && drawerTab === 'lyrics') ensureLyrics();
  if (npOpen) ensureLyrics();
  const url = await getCover(t);
  if (currentTrack()?.key !== t.key) return;
  if (url) setBackgroundCover(url);
  else document.getElementById('bg-cover')?.classList.remove('on');
  if (!miniMode) {
    setCoverEl(els.cover, t, url);
    setCoverEl(els.npCover, t, url);
  } else setCoverEl(els.miniCover, t, url);
  bus.emit('track-cover', { key: t.key, url });
  if (state.config.featuresLastfm) safe('lastfm_now_playing', { track: t });
}

function updateProgress() {
  const p = state.player;
  const pos = Number(p.position) || 0;
  const dur = Number(p.duration) || 0;
  const cur = fmtTime(pos);
  const durStr = fmtTime(dur);
  if (els.cur) els.cur.textContent = cur;
  if (els.dur) els.dur.textContent = durStr;
  if (els.seek && !seeking && document.activeElement !== els.seek) {
    els.seek.max = String(Math.max(dur, 0.1));
    els.seek.value = String(Math.min(pos, dur || pos));
    if (Number(els.seek.max) > 0.1) setRangeFill(els.seek);
  }
  const npSeek = els.npSeek;
  if (npSeek && !seeking) {
    npSeek.max = String(Math.max(dur, 0.1));
    if (document.activeElement !== npSeek) {
      npSeek.value = String(Math.min(pos, dur || pos));
      setRangeFill(npSeek);
    }
  }
  if (els.npCur) els.npCur.textContent = cur;
  if (els.npDur) els.npDur.textContent = durStr;
  if (els.miniCur) els.miniCur.textContent = cur;
  if (els.miniDur) els.miniDur.textContent = durStr;
  if (els.miniSeek && !els.miniSeeking) {
    const m = els.miniSeek;
    m.max = String(Math.max(dur, 0.1));
    if (document.activeElement !== m) {
      m.value = String(Math.min(pos, dur || pos));
      setRangeFill(m);
    }
  }
  updateActiveLyric();
}

// ---------- mini player ----------
function miniControlsHtml() {
  return `
    <button class="btn icon ghost sm" data-ctl="prev" title="Anterior" aria-label="Anterior">${icon('prev')}</button>
    <button class="pb-play mini-btn" style="width:34px;height:34px" data-ctl="toggle" title="Reproducir / Pausar" aria-label="Reproducir o pausar"><span data-role="playicon">${icon('play')}</span></button>
    <button class="btn icon ghost sm" data-ctl="next" title="Siguiente" aria-label="Siguiente">${icon('next')}</button>`;
}

function mountMini() {
  const host = $('#app');
  host.innerHTML = `
    <div class="mini">
      <div class="mini-top" data-tauri-drag-region>
        <span class="mini-cover vinyl" id="mini-cover-wrap"><span class="vinyl-disc"><span class="vinyl-label cover ph" id="mini-cover">♪</span></span></span>
        <div class="mini-meta" data-tauri-drag-region>
          <div class="mini-title ellipsis" id="mini-title" data-tauri-drag-region>Sin reproducción</div>
          <div class="mini-artist ellipsis" id="mini-artist" data-tauri-drag-region>MusicMap Player</div>
        </div>
        <button class="btn icon ghost sm mini-btn" id="mini-close" title="Cerrar mini" aria-label="Cerrar mini">${icon('x')}</button>
      </div>
      <div class="mini-progress">
        <span class="time" id="mini-cur">0:00</span>
        <input type="range" class="slider" id="mini-seek" min="0" max="1" step="0.1" value="0" aria-label="Progreso">
        <span class="time" id="mini-dur">0:00</span>
      </div>
      <div class="row" style="justify-content:space-between">
        <div class="row" id="mini-ctls" style="gap:2px">${miniControlsHtml()}</div>
        <div class="row" style="gap:4px">
          <button class="btn icon ghost sm mini-btn" id="mini-main" title="Abrir reproductor" aria-label="Abrir reproductor">${icon('external')}</button>
          <button class="btn icon ghost sm mini-btn" id="mini-mute" title="Silenciar" aria-label="Silenciar">${icon('volume')}</button>
          <input type="range" class="slider" id="mini-vol" min="0" max="100" step="1" value="70" style="width:74px;flex:none" aria-label="Volumen">
        </div>
      </div>
    </div>`;
  els.miniCover = $('#mini-cover');
  els.miniTitle = $('#mini-title');
  els.miniArtist = $('#mini-artist');
  els.miniCur = $('#mini-cur');
  els.miniDur = $('#mini-dur');
  els.miniSeek = $('#mini-seek');
  els.miniVol = $('#mini-vol');
  els.miniMute = $('#mini-mute');
  const ctls = $('#mini-ctls');
  els.miniPlay = ctls.querySelector('[data-role="playicon"]');
  wireControls(ctls);
  $('#mini-close').addEventListener('click', () => call('close_mini'));
  $('#mini-main').addEventListener('click', () => call('show_main_window'));
  $('#mini-cover-wrap').addEventListener('dblclick', () => call('show_main_window'));
  $('#mini-title').addEventListener('dblclick', () => call('show_main_window'));
  els.miniSeek.addEventListener('input', () => { els.miniSeeking = true; els.miniCur.textContent = fmtTime(Number(els.miniSeek.value)); setRangeFill(els.miniSeek); });
  els.miniSeek.addEventListener('change', () => { player.seek(Number(els.miniSeek.value)); els.miniSeeking = false; });
  els.miniVol.addEventListener('input', () => { const v = Number(els.miniVol.value); player.volume(v); });
  els.miniMute.addEventListener('click', () => {
    const cur = state.player.volume || 0;
    player.volume(cur > 0 ? 0 : 70);
  });
  setRangeFill(els.miniSeek);
  setRangeFill(els.miniVol);
}

function applyMini(t) {
  const p = state.player;
  els.miniTitle.textContent = t ? t.title : 'Sin reproducción';
  els.miniArtist.textContent = t ? (t.artist || 'Artista desconocido') : 'MusicMap Player';
  const playing = p.state === 'playing';
  document.body.classList.toggle('is-playing', playing);
  if (els.miniPlay) els.miniPlay.innerHTML = p.state === 'loading' ? '<span class="spinner" style="width:15px;height:15px"></span>' : icon(playing ? 'pause' : 'play');
  if (els.miniVol && document.activeElement !== els.miniVol) { els.miniVol.value = String(p.volume ?? 70); setRangeFill(els.miniVol); }
  if (els.miniMute) els.miniMute.innerHTML = icon((p.volume ?? 0) > 0 ? 'volume' : 'mute');
}

// expose for keyboard shortcuts and views
export const playerUi = {
  openDrawer,
  openNowPlaying,
  closeNowPlaying,
  ensureLyrics,
  isNpOpen: () => npOpen,
  isDrawerOpen: () => drawerOpen,
};
