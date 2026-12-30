// Discover: recommendations + Musicmap-inspired genre map + local radio/YouTube fallback.
import { call, safe } from '../lib/api.js';
import { state, bus, rememberTracks, player, isPlayed } from '../lib/store.js';
import { hydrateCovers, coverHtml } from '../lib/covers.js';
import { playmarkHtml } from '../lib/trackrow.js';
import { esc, icon, toast, fmtTime, initials, $, $$ } from '../lib/util.js';
import { familyColor } from '../lib/themes.js';

let root, ctx;
let selected = null;
let familyFilter = null;
let zoom = 1;
let recs = [];
let recsLoading = false;
let detail = null; // { id, tracks, gems, loading }
const unsubs = [];
let mountId = 0;

// Artist explorer (Musicroamer-style) + suggestion lab (Gnoosic-style)
let libraryArtists = [];
let artistCenter = null;
let artistLoading = false;
let artistError = '';
let artistSeq = 0;
let likes = [];
let dislikes = [];
let suggItems = [];
let suggLoading = false;
let suggNote = '';
let suggSource = '';
let suggSeq = 0;
let lastArtistQuery = '';
const SEEDS_KEY = 'mpp.suggSeeds';
const MAX_LIKES = 5;
let seedsLoaded = false;

function normName(s) {
  return String(s || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function loadSeeds() {
  if (seedsLoaded) return;
  seedsLoaded = true;
  try {
    const saved = JSON.parse(localStorage.getItem(SEEDS_KEY) || 'null');
    if (Array.isArray(saved?.likes)) likes = saved.likes.filter((s) => typeof s === 'string' && s.trim()).slice(0, MAX_LIKES);
    if (Array.isArray(saved?.dislikes)) dislikes = saved.dislikes.filter((s) => typeof s === 'string' && s.trim());
  } catch { /* storage blocked or corrupt */ }
}

function persistSeeds() {
  try { localStorage.setItem(SEEDS_KEY, JSON.stringify({ likes, dislikes })); } catch { /* storage blocked */ }
}

export function mount(el, context) {
  root = el;
  ctx = context;
  loadSeeds();
  selected = ctx.params?.genreId || selected;
  mountId++;
  renderShell();
  loadRecs();
  loadLibraryArtists();
  if (artistCenter) { const input = $('#art-input'); if (input) input.value = artistCenter.query || artistCenter.name || ''; }
  if (likes.length && !suggItems.length && !suggLoading) loadSuggestions();
  if (selected) selectGenre(selected, false);
  renderContinue();
  unsubs.push(bus.on('history', () => { if (state.ready) loadRecs(); }));
  unsubs.push(bus.on('favorites', () => { if (state.ready) loadRecs(); }));
  unsubs.push(bus.on('player', renderContinue));
  unsubs.push(bus.on('played', () => { if (detail) renderDetail(); }));
  unsubs.push(bus.on('library', () => {
    if (selected) loadDetail(selected);
    loadRecs();
    loadLibraryArtists();
  }));
  return () => { unsubs.forEach((u) => u()); unsubs.length = 0; };
}

async function loadRecs() {
  const res = await safe('discover_recommendations');
  if (res.ok) {
    recs = res.value || [];
    recsLoading = false;
    renderRecs();
    // Recommendations change the scrollbar; re-fit the map once layout settles.
    requestAnimationFrame(() => { if (root?.isConnected && zoom === 1 && $('#map-canvas')) renderMap(); });
  }
}

function renderContinue() {
  const host = $('#disc-continue');
  if (!host) return;
  const p = state.player;
  const t = p.index != null ? p.tracks[p.index] : null;
  const pos = Number(p.position) || 0;
  if (!t || p.state === 'playing' || p.state === 'loading' || p.state === 'error' || pos < 2) {
    host.innerHTML = '';
    return;
  }
  const dur = Number(p.duration || t.duration) || 0;
  const pct = dur > 0 ? Math.min(100, (pos / dur) * 100) : 0;
  host.innerHTML = `
    <div class="card card-pad resume-card">
      ${coverHtml(t, 'cover resume-cover')}
      <div class="grow" style="min-width:0">
        <div class="hint">Te quedaste reproduciendo</div>
        <div class="tr-title ellipsis">${esc(t.title || 'Sin título')}</div>
        <div class="tr-sub ellipsis">${esc(t.artist || (t.source === 'youtube' ? 'YouTube' : 'Artista desconocido'))} · ${fmtTime(pos)} de ${fmtTime(dur)}</div>
        <div class="resume-bar" aria-hidden="true"><span style="width:${pct.toFixed(1)}%"></span></div>
      </div>
      <button class="btn primary" id="disc-resume">${icon('play')} Seguir en ${fmtTime(pos)}</button>
    </div>`;
  const mark = host.querySelector('#disc-resume');
  if (mark) mark.addEventListener('click', () => player.toggle());
  hydrateCovers(host);
}

function renderShell() {
  root.innerHTML = `
    <div class="view-header">
      <div>
        <div class="view-title">Descubrir</div>
        <div class="view-sub">Mapa de géneros, artistas relacionados y sugerencias para encontrar tu próximo sonido.</div>
      </div>
      <span class="spacer"></span>
      <button class="btn" id="disc-yt"><span class="icon">${icon('youtube')}</span>Buscar música en YouTube</button>
    </div>
    <div id="disc-continue"></div>
    <div class="section-title" style="margin-top:0"><h3>${icon('spark')} Para ti</h3><span class="spacer"></span><button class="btn ghost sm" id="disc-refresh">Actualizar</button></div>
    <div class="rec-row" id="disc-recs"></div>
    <div class="section-title">
      <h3>${icon('music')} Artistas</h3>
      <span class="hint">Explora artistas relacionados y prueba sugerencias</span>
    </div>
    <div class="artist-grid">
      <div class="card artist-card" id="artist-explore">
        <div class="row wrap" style="gap:8px">
          <div class="grow" style="min-width:190px;position:relative">
            <input class="input sm" id="art-input" type="search" placeholder="Busca un artista que te guste…" aria-label="Buscar artista para explorar" autocomplete="off" style="padding-left:30px">
            <span style="position:absolute;left:9px;top:6px;color:var(--muted)">${icon('search')}</span>
          </div>
          <button class="btn primary sm" id="art-go">${icon('compass')} Explorar</button>
        </div>
        <div class="art-quick" id="art-quick"></div>
        <div class="artist-graph" id="art-graph"></div>
        <div id="art-meta"></div>
      </div>
      <div class="card artist-card" id="artist-suggest">
        <div class="row" style="gap:8px;align-items:center">
          <div class="field-label" style="margin:0">${icon('spark')} Prueba de sugerencias</div>
          <span class="grow"></span>
          <span class="badge neutral" id="sugg-source" style="display:none"></span>
        </div>
        <div class="hint">Añade artistas que te gusten, marca «Me gusta» o «No» y prueba cada sugerencia en tu biblioteca o en YouTube.</div>
        <div class="row" style="gap:6px">
          <input class="input sm grow" id="sugg-input" type="text" placeholder="Artista que te gusta…" aria-label="Añadir artista que te gusta" autocomplete="off">
          <button class="btn primary sm" id="sugg-add">${icon('plus')} Añadir</button>
        </div>
        <div class="chips" id="sugg-likes"></div>
        <div class="hint" id="sugg-quick"></div>
        <div class="sugg-results" id="sugg-results"></div>
        <div class="hint" id="sugg-note"></div>
      </div>
    </div>
    <div class="section-title">
      <h3>Mapa de géneros</h3>
      <span class="hint">Haz clic en un género para explorarlo</span>
      <span class="spacer"></span>
      <div class="chips" id="disc-families" style="justify-content:flex-end"></div>
    </div>
    <div class="discover-grid">
      <div class="card map-wrap">
        <div class="map-tools">
          <button class="btn icon sm" id="disc-zoom-out" title="Alejar" aria-label="Alejar">${icon('zoomOut')}</button>
          <button class="btn icon sm" id="disc-zoom-in" title="Acercar" aria-label="Acercar">${icon('zoomIn')}</button>
          <button class="btn icon sm" id="disc-reset" title="Centrar" aria-label="Centrar">${icon('target')}</button>
        </div>
        <div class="map-scroll" id="map-scroll"><div class="map-canvas" id="map-canvas"></div></div>
        <div class="map-legend" id="map-legend"></div>
      </div>
      <div class="card genre-detail" id="genre-detail"></div>
    </div>
    <p class="hint" style="margin-top:12px">${esc(state.attribution || 'Taxonomía de géneros inspirada en musicmap.info; descripciones propias.')} <a href="https://musicmap.info/" target="_blank" rel="noreferrer">musicmap.info</a></p>`;
  const credit = document.createElement('p');
  credit.className = 'hint';
  credit.style.marginTop = '-8px';
  credit.innerHTML = 'Explorador de artistas inspirado en <a href="https://musicroamer.com/player" target="_blank" rel="noreferrer">Musicroamer</a> y pruebas de sugerencias al estilo <a href="https://www.gnoosic.com/" target="_blank" rel="noreferrer">Gnoosic</a>. Artistas relacionados vía Deezer; sin conexión se usa el mapa local.';
  root.querySelector('#artist-suggest')?.closest('.artist-grid')?.after(credit);
  renderFamilies();
  renderMap();
  if (selected) renderDetail();
  else renderEmptyDetail();
  $('#disc-refresh').addEventListener('click', () => { recsLoading = true; renderRecs(); loadRecs(); });
  $('#disc-yt').addEventListener('click', () => ctx.navigate('search', { youtube: true }));
  $('#disc-zoom-in').addEventListener('click', () => { zoom = Math.min(2, zoom + 0.25); renderMap(); });
  $('#disc-zoom-out').addEventListener('click', () => { zoom = Math.max(0.6, zoom - 0.25); renderMap(); });
  $('#disc-reset').addEventListener('click', () => { zoom = 1; renderMap(); $('#map-scroll').scrollLeft = 0; });
  $('#disc-families').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-fam]');
    if (!chip) return;
    const f = chip.dataset.fam || null;
    familyFilter = familyFilter === f ? null : f;
    renderFamilies();
    renderMap();
  });
  const canvas = $('#map-canvas');
  canvas.addEventListener('click', (e) => {
    const node = e.target.closest('[data-genre]');
    if (node) selectGenre(node.dataset.genre);
  });
  $('#genre-detail').addEventListener('click', handleDetailClick);
  renderArtistGraph();
  renderLikes();
  renderQuickArtists();
  renderSuggestions();

  const artInput = $('#art-input');
  artInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); exploreArtist(artInput.value); }
  });
  $('#art-go').addEventListener('click', () => exploreArtist(artInput.value));
  $('#art-quick').addEventListener('click', (e) => {
    const b = e.target.closest('[data-explore-artist]');
    if (!b) return;
    artInput.value = b.dataset.exploreArtist;
    exploreArtist(b.dataset.exploreArtist);
  });
  $('#art-graph').addEventListener('click', (e) => {
    if (e.target.closest('[data-art-retry]')) { exploreArtist(lastArtistQuery); return; }
    const b = e.target.closest('[data-explore-artist]');
    if (!b) return;
    artInput.value = b.dataset.exploreArtist;
    exploreArtist(b.dataset.exploreArtist);
  });
  $('#art-meta').addEventListener('click', handleArtistMetaClick);
  const suggInput = $('#sugg-input');
  suggInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); addLikeFromInput(); }
  });
  $('#sugg-add').addEventListener('click', addLikeFromInput);
  $('#sugg-likes').addEventListener('click', (e) => {
    const b = e.target.closest('[data-remove-like]');
    if (b) removeLike(b.dataset.removeLike);
  });
  $('#sugg-quick').addEventListener('click', (e) => {
    const b = e.target.closest('[data-like-artist]');
    if (b) addLike(b.dataset.likeArtist);
  });
  $('#sugg-results').addEventListener('click', handleSuggestionClick);
  // Loading the recs above changes the scrollbar and therefore the map width.
  let lastW = $('#map-scroll').clientWidth;
  const ro = new ResizeObserver(() => {
    const w = $('#map-scroll')?.clientWidth || 0;
    if (w && Math.abs(w - lastW) > 1) { lastW = w; if (zoom === 1) renderMap(); }
  });
  ro.observe($('#map-scroll'));
  unsubs.push(() => ro.disconnect());
}

// ---------- artist explorer + suggestion lab ----------
function artistAvatar(name, image, extra = '') {
  return `<span class="art-avatar ${extra}">${image ? `<img src="${esc(image)}" alt="" loading="lazy" onerror="this.remove()">` : ''}<span>${esc(initials(name || '?'))}</span></span>`;
}

async function loadLibraryArtists() {
  const res = await safe('library_artists', { limit: 10 });
  if (!res.ok || !root?.isConnected || !$('#art-quick')) return;
  libraryArtists = res.value || [];
  renderQuickArtists();
  if (!artistCenter && !artistLoading && libraryArtists.length) exploreArtist(libraryArtists[0].name);
}

function renderQuickArtists() {
  const artHost = $('#art-quick');
  if (artHost) {
    const list = libraryArtists.slice(0, 8);
    artHost.innerHTML = list.length
      ? `<span class="hint">En tu biblioteca:</span>${list.map((a) => `<button class="chip" data-explore-artist="${esc(a.name)}" title="Explorar ${esc(a.name)}">${esc(a.name)}${a.localCount ? ` <span class="muted">${a.localCount}</span>` : ''}</button>`).join('')}`
      : '';
  }
  const suggHost = $('#sugg-quick');
  if (suggHost) {
    const taken = new Set(likes.map(normName));
    const list = libraryArtists.filter((a) => !taken.has(normName(a.name))).slice(0, 5);
    suggHost.innerHTML = list.length
      ? `<span>Prueba con: </span>${list.map((a) => `<button class="chip" data-like-artist="${esc(a.name)}">${icon('plus')} ${esc(a.name)}</button>`).join('')}`
      : '';
  }
}

async function exploreArtist(raw) {
  const name = String(raw || '').trim();
  if (!name) { toast('Escribe un artista para explorar', 'info'); return; }
  lastArtistQuery = name;
  const seq = ++artistSeq;
  artistLoading = true;
  artistError = '';
  renderArtistGraph();
  const input = $('#art-input');
  if (input && document.activeElement !== input) input.value = name;
  const res = await safe('artist_explore', { artist: name });
  if (seq !== artistSeq) return;
  artistLoading = false;
  if (res.ok) {
    artistCenter = res.value;
    rememberTracks(artistCenter?.localTracks || []);
  } else {
    artistCenter = null;
    artistError = res.error || 'No se pudo explorar el artista';
  }
  if (!root?.isConnected || !$('#art-graph')) return;
  renderArtistGraph();
  renderArtistMeta();
}

function renderArtistGraph() {
  const host = $('#art-graph');
  if (!host) return;
  if (artistLoading) {
    host.innerHTML = `<div class="art-state"><span class="spinner"></span><span>Buscando artistas relacionados…</span></div>`;
    return;
  }
  if (artistError) {
    host.innerHTML = `<div class="art-state"><span>${esc(artistError)}</span><button class="btn sm" data-art-retry>Reintentar</button></div>`;
    return;
  }
  const c = artistCenter;
  if (!c) {
    host.innerHTML = `<div class="art-state">${icon('compass')}<span>Busca un artista o elige uno de tu biblioteca para ver su mapa de relaciones.</span></div>`;
    return;
  }
  const rel = c.related || [];
  const nodes = rel.map((a, i) => {
    const angle = -Math.PI / 2 + (i * 2 * Math.PI) / Math.max(rel.length, 1);
    return { a, x: 50 + 38 * Math.cos(angle), y: 50 + 37 * Math.sin(angle) };
  });
  const lines = nodes.map(({ x, y }) => `<line x1="50" y1="50" x2="${x.toFixed(2)}" y2="${y.toFixed(2)}"/>`).join('');
  const genre = c.genres?.[0]?.name || (c.localCount ? `${c.localCount} en tu biblioteca` : '');
  host.innerHTML = `
    <svg class="art-edges" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${lines}</svg>
    <div class="art-center" title="${esc(c.name)}">
      ${artistAvatar(c.name, c.image)}
      <span class="art-center-name">${esc(c.name)}</span>
      ${genre ? `<span class="hint ellipsis" style="max-width:130px">${esc(genre)}</span>` : ''}
    </div>
    ${nodes.map(({ a, x, y }) => `
      <button class="art-node" data-explore-artist="${esc(a.name)}" style="left:${x.toFixed(2)}%;top:${y.toFixed(2)}%" title="Explorar ${esc(a.name)}${a.localCount ? ` · ${a.localCount} en tu biblioteca` : ''}">
        ${artistAvatar(a.name, a.image)}
        <span class="art-node-name">${esc(a.name)}</span>
      </button>`).join('')}
    ${!nodes.length ? `<div class="art-empty-note hint">Sin artistas relacionados para mostrar.</div>` : ''}`;
}

function renderArtistMeta() {
  const host = $('#art-meta');
  if (!host) return;
  const c = artistCenter;
  if (!c) { host.innerHTML = ''; return; }
  const tracks = c.localTracks || [];
  const sourceLabel = c.source === 'deezer' ? 'Deezer' : c.source === 'local' ? 'Mapa local' : c.source;
  const genres = (c.genres || []).map((g) => `<span class="badge neutral">${esc(g.name)}</span>`).join('');
  const liked = likes.some((x) => normName(x) === normName(c.name));
  host.innerHTML = `
    <div class="row wrap" style="gap:8px;align-items:center">
      <span class="badge neutral" title="Fuente de artistas relacionados">${esc(sourceLabel)}</span>
      ${genres}
      ${c.note ? `<span class="hint">${esc(c.note)}</span>` : ''}
    </div>
    <div class="row wrap" style="gap:8px">
      <button class="btn primary sm" data-art-radio ${tracks.length ? '' : 'disabled'}>${icon('play')} Radio local (${c.localCount || tracks.length})</button>
      <button class="btn sm" data-art-yt>${icon('youtube')} Buscar en YouTube</button>
      <button class="btn sm" data-art-search>${icon('search')} Buscar en biblioteca</button>
      <button class="btn sm" data-art-seed ${liked ? 'disabled' : ''}>${liked ? `${icon('check')} En tus gustos` : `${icon('plus')} Añadir a gustos`}</button>
    </div>
    ${tracks.length ? `<div>
      <div class="field-label" style="margin-bottom:4px">En tu biblioteca · ${tracks.length}</div>
      <div class="gd-tracks art-tracks">
        ${tracks.slice(0, 6).map((t, i) => `
          <div class="gd-track" data-art-track-i="${i}" title="Reproducir">
            ${coverHtml(t)}
            <div class="grow" style="min-width:0">
              <div class="tr-title ellipsis" style="font-weight:600;font-size:12.5px">${playmarkHtml(isPlayed(t.key))}${esc(t.title)}</div>
              <div class="ellipsis muted" style="font-size:11px">${esc(t.album || t.genre || '')}</div>
            </div>
            <span class="muted tiny">${fmtTime(t.duration)}</span>
          </div>`).join('')}
      </div>
    </div>` : ''}`;
  hydrateCovers(host);
}

function handleArtistMetaClick(e) {
  const c = artistCenter;
  if (!c) return;
  if (e.target.closest('[data-art-radio]')) {
    if (c.localTracks?.length) player.playQueue(c.localTracks, 0, true);
    return;
  }
  if (e.target.closest('[data-art-yt]')) { ctx.navigate('search', { youtube: true, query: c.name }); return; }
  if (e.target.closest('[data-art-search]')) { ctx.navigate('search', { query: c.name }); return; }
  if (e.target.closest('[data-art-seed]')) { addLike(c.name); return; }
  const row = e.target.closest('[data-art-track-i]');
  if (row) {
    const i = Number(row.dataset.artTrackI);
    if (c.localTracks?.[i]) player.playQueue(c.localTracks, i, true);
  }
}

function findLike(name) {
  const k = normName(name);
  return likes.findIndex((x) => normName(x) === k);
}

function addLike(raw) {
  const name = String(raw || '').trim();
  if (!name) return;
  if (findLike(name) >= 0) { toast(`«${name}» ya está en tus gustos`, 'info'); return; }
  if (likes.length >= MAX_LIKES) { toast(`Máximo ${MAX_LIKES} artistas que te gustan`, 'info'); return; }
  const k = normName(name);
  dislikes = dislikes.filter((x) => normName(x) !== k);
  likes.push(name);
  persistSeeds();
  renderLikes();
  renderQuickArtists();
  renderArtistMeta();
  loadSuggestions();
}

function addLikeFromInput() {
  const input = $('#sugg-input');
  if (!input) return;
  const name = input.value.trim();
  if (!name) { input.focus(); return; }
  addLike(name);
  input.value = '';
  input.focus();
}

function removeLike(name) {
  const k = normName(name);
  likes = likes.filter((x) => normName(x) !== k);
  persistSeeds();
  renderLikes();
  renderQuickArtists();
  renderArtistMeta();
  loadSuggestions();
}

function dislikeSuggestion(raw) {
  const name = String(raw || '').trim();
  if (!name) return;
  const k = normName(name);
  if (!dislikes.some((x) => normName(x) === k)) dislikes.push(name);
  likes = likes.filter((x) => normName(x) !== k);
  suggItems = suggItems.filter((x) => normName(x.name) !== k);
  persistSeeds();
  renderLikes();
  renderQuickArtists();
  renderArtistMeta();
  renderSuggestions();
  loadSuggestions();
}

async function playArtistRadio(name) {
  const res = await safe('artist_explore', { artist: name });
  if (!res.ok) { toast(res.error || `No se pudo cargar ${name}`, 'error'); return; }
  const tracks = res.value?.localTracks || [];
  if (!tracks.length) { toast(`No hay pistas locales de ${name}`, 'info'); return; }
  rememberTracks(tracks);
  player.playQueue(tracks, 0, true);
}

async function loadSuggestions() {
  const seq = ++suggSeq;
  if (!likes.length) {
    suggLoading = false;
    suggItems = [];
    suggNote = '';
    suggSource = '';
    renderSuggestions();
    return;
  }
  suggLoading = true;
  renderSuggestions();
  const res = await safe('artist_suggestions', { likes: [...likes], dislikes: [...dislikes] });
  if (seq !== suggSeq) return;
  suggLoading = false;
  if (res.ok) {
    suggItems = res.value?.items || [];
    suggNote = res.value?.note || '';
    suggSource = res.value?.source || '';
  } else {
    suggItems = [];
    suggNote = res.error || 'No se pudieron cargar las sugerencias.';
    suggSource = '';
  }
  if ($('#sugg-results')) renderSuggestions();
}

function renderLikes() {
  const host = $('#sugg-likes');
  if (!host) return;
  host.innerHTML = likes.length
    ? likes.map((name) => `<span class="chip sugg-like">${esc(name)}<button class="sugg-x" data-remove-like="${esc(name)}" title="Quitar ${esc(name)}" aria-label="Quitar ${esc(name)}">${icon('x')}</button></span>`).join('')
    : `<span class="hint">Aún no has añadido artistas. Prueba con los de tu biblioteca.</span>`;
}

const SOURCE_LABELS = { deezer: 'Deezer', 'deezer+local': 'Deezer + mapa local', local: 'Mapa local' };

function renderSuggestions() {
  const host = $('#sugg-results');
  if (!host) return;
  const src = $('#sugg-source');
  if (src) {
    src.style.display = suggSource && (suggItems.length || suggLoading) ? '' : 'none';
    src.textContent = SOURCE_LABELS[suggSource] || suggSource;
  }
  const note = $('#sugg-note');
  if (note) note.textContent = suggNote || '';
  if (suggLoading) {
    host.innerHTML = `<div class="muted small sugg-state"><span class="spinner"></span> Buscando artistas parecidos…</div>`;
    return;
  }
  if (!likes.length) {
    host.innerHTML = `<div class="muted small sugg-state">Añade artistas que te gusten y te propondremos nombres parecidos para probar.</div>`;
    return;
  }
  if (!suggItems.length) {
    host.innerHTML = `<div class="muted small sugg-state">Sin sugerencias por ahora.</div>`;
    return;
  }
  host.innerHTML = suggItems.map((a) => `
    <div class="sugg-item">
      <button class="sugg-avatar-btn" data-sugg-explore="${esc(a.name)}" title="Explorar ${esc(a.name)} en el mapa">${artistAvatar(a.name, a.image)}</button>
      <div class="grow" style="min-width:0">
        <div class="row" style="gap:6px;min-width:0">
          <button class="sugg-name ellipsis" data-sugg-explore="${esc(a.name)}" title="Explorar ${esc(a.name)}">${esc(a.name)}</button>
          ${a.genre ? `<span class="badge neutral" style="flex:none">${esc(a.genre.name)}</span>` : ''}
        </div>
        <div class="sugg-reason ellipsis">${esc(a.reason || '')}${a.localCount ? ` · ${a.localCount} en tu biblioteca` : ''}</div>
        <div class="chips" style="margin-top:5px">
          ${a.localCount ? `<button class="chip" data-sugg-radio="${esc(a.name)}">${icon('play')} Radio local</button>` : ''}
          <button class="chip" data-sugg-local="${esc(a.name)}">${icon('search')} Biblioteca</button>
          <button class="chip" data-sugg-yt="${esc(a.name)}">${icon('youtube')} YouTube</button>
        </div>
      </div>
      <div class="sugg-vote">
        <button class="btn icon sm" data-sugg-like="${esc(a.name)}" title="Me gusta: añadir a mis gustos" aria-label="Me gusta ${esc(a.name)}">${icon('heart')}</button>
        <button class="btn icon sm" data-sugg-dislike="${esc(a.name)}" title="No me gusta: descartar" aria-label="Descartar ${esc(a.name)}">${icon('x')}</button>
      </div>
    </div>`).join('');
}

function handleSuggestionClick(e) {
  const explore = e.target.closest('[data-sugg-explore]');
  if (explore) {
    const name = explore.dataset.suggExplore;
    const input = $('#art-input');
    if (input) input.value = name;
    exploreArtist(name);
    return;
  }
  const like = e.target.closest('[data-sugg-like]');
  if (like) { addLike(like.dataset.suggLike); return; }
  const dislike = e.target.closest('[data-sugg-dislike]');
  if (dislike) { dislikeSuggestion(dislike.dataset.suggDislike); return; }
  const yt = e.target.closest('[data-sugg-yt]');
  if (yt) { ctx.navigate('search', { youtube: true, query: yt.dataset.suggYt }); return; }
  const local = e.target.closest('[data-sugg-local]');
  if (local) { ctx.navigate('search', { query: local.dataset.suggLocal }); return; }
  const radio = e.target.closest('[data-sugg-radio]');
  if (radio) playArtistRadio(radio.dataset.suggRadio);
}

function renderFamilies() {
  const families = [...new Set(state.genres.map((g) => g.family))];
  $('#disc-families').innerHTML = families.map((f) => `
    <button class="chip ${familyFilter === f ? 'static' : ''}" data-fam="${esc(f)}" style="${familyFilter === f ? `background:${familyColor(f)};color:#0b0b0d` : ''}">${esc(f)}</button>`).join('');
}

function computeLayout() {
  const genres = state.genres.filter((g) => !familyFilter || g.family === familyFilter);
  const minEra = 1795;
  const maxEra = 2020;
  const padLeft = 44;
  const padRight = 76; // half-width of the widest genre pill next to the newest era
  // At zoom 1 the whole era range fits the column; zooming magnifies and scrolls.
  const viewW = Math.max(360, ($('#map-scroll')?.clientWidth || 600) - 2);
  const px = ((viewW - padLeft - padRight) / (maxEra - minEra)) * zoom;
  const width = Math.round(padLeft + (maxEra - minEra) * px + padRight);
  const familyOrder = [...new Set(genres.map((g) => g.family))];
  const laneH = 34;
  const headH = 24;
  const gap = 14;
  const pos = new Map();
  let y = 14;
  for (const fam of familyOrder) {
    const list = genres.filter((g) => g.family === fam).sort((a, b) => a.eraStart - b.eraStart || a.name.localeCompare(b.name));
    const rowsEnd = [];
    const placed = [];
    for (const g of list) {
      const w = Math.max(46, g.name.length * 6.3 + 36);
      // Center the pill on its era so both ends of the map stay inside the view.
      const x = padLeft + (g.eraStart - minEra) * px;
      let row = rowsEnd.findIndex((end) => end + 8 <= x - w / 2);
      if (row === -1) { row = rowsEnd.length; rowsEnd.push(0); }
      rowsEnd[row] = x + w / 2;
      placed.push({ g, row, x, w });
    }
    const rows = Math.max(1, rowsEnd.length);
    for (const p of placed) {
      pos.set(p.g.id, { x: p.x, y: y + headH + p.row * laneH + laneH / 2 - 4, w: p.w, row: p.row });
    }
    y += headH + rows * laneH + gap;
  }
  const height = y + 8;
  const familyTops = {};
  // recompute tops for labels (kept simple: iterate again)
  let yy = 14;
  for (const fam of familyOrder) {
    const ids = genres.filter((g) => g.family === fam).map((g) => g.id);
    const rowsUsed = Math.max(...ids.map((id) => pos.get(id).row), 0) + 1;
    familyTops[fam] = yy;
    yy += headH + rowsUsed * laneH + gap;
  }
  return { pos, width, height, familyTops, genres };
}

function renderMap() {
  const { pos, width, height, familyTops, genres } = computeLayout();
  const canvas = $('#map-canvas');
  if (!canvas) return;
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  const idSet = new Set(genres.map((g) => g.id));
  const sel = selected && idSet.has(selected) ? selected : null;
  const selGenre = sel ? genres.find((g) => g.id === sel) : null;
  const related = new Set();
  if (selGenre) {
    selGenre.parents.forEach((p) => related.add(p));
    genres.forEach((g) => { if (g.parents.includes(sel)) related.add(g.id); });
  }
  // edges
  let edges = '';
  for (const g of genres) {
    for (const p of g.parents) {
      if (!idSet.has(p)) continue;
      const a = pos.get(p), b = pos.get(g.id);
      if (!a || !b) continue;
      const mid = (a.y + b.y) / 2;
      const hl = sel && (p === sel || g.id === sel);
      const dim = sel && !hl;
      edges += `<path class="map-edge ${hl ? 'hl' : ''}" d="M ${a.x.toFixed(1)} ${(a.y + 12).toFixed(1)} C ${a.x.toFixed(1)} ${mid.toFixed(1)}, ${b.x.toFixed(1)} ${mid.toFixed(1)}, ${b.x.toFixed(1)} ${(b.y - 12).toFixed(1)}" ${dim ? 'opacity="0.25"' : ''}/>`;
    }
  }
  const famLabels = Object.entries(familyTops).map(([fam, top]) => `<div style="position:absolute;left:12px;top:${top + 2}px;font-size:10.5px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:${familyColor(fam)};opacity:.9;pointer-events:none">${esc(fam)}</div>`).join('');
  const nodes = genres.map((g) => {
    const p = pos.get(g.id);
    const cls = `map-node ${g.id === sel ? 'sel' : ''} ${related.has(g.id) ? 'rel' : ''}`;
    const dim = sel && g.id !== sel && !related.has(g.id);
    const era = g.eraStart ? `${g.eraStart}` : '';
    return `<button class="${cls}" data-genre="${esc(g.id)}" style="left:${p.x.toFixed(1)}px;top:${p.y.toFixed(1)}px;--fam:${familyColor(g.family)};${dim ? 'opacity:.42' : ''}" title="${esc(g.name)} · ${esc(g.region)} · ${era}">${g.id === sel ? '' : `<span class="dot"></span>`}${esc(g.name)}</button>`;
  }).join('');
  canvas.innerHTML = `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-hidden="true">${edges}</svg>${famLabels}${nodes}`;
  const legend = $('#map-legend');
  if (legend) {
    const fams = [...new Set(genres.map((g) => g.family))];
    legend.innerHTML = fams.map((f) => `<span><span class="dot" style="background:${familyColor(f)}"></span>${esc(f)}</span>`).join('') + `<span style="margin-left:auto">${genres.length} géneros</span>`;
  }
}

function renderRecs() {
  const host = $('#disc-recs');
  if (!host) return;
  if (!recs.length) {
    host.innerHTML = `<div class="card card-pad muted small" style="grid-column:1/-1">${recsLoading ? 'Analizando tu música…' : 'Reproduce o marca favoritos para recibir recomendaciones.'}</div>`;
    return;
  }
  host.innerHTML = recs.map((r) => `
    <button class="card rec" data-rec="${esc(r.id)}" style="text-align:left">
      <span class="rec-name ellipsis">${esc(r.name)}</span>
      <span class="rec-reason ellipsis">${esc(r.reason)}</span>
      <span class="rec-meta"><span class="badge neutral">${esc(r.family)}</span>${r.localCount > 0 ? `<span class="badge">${r.localCount} en tu biblioteca</span>` : '<span class="badge neutral">Solo YouTube</span>'}</span>
    </button>`).join('');
  host.onclick = (e) => {
    const card = e.target.closest('[data-rec]');
    if (card) selectGenre(card.dataset.rec);
  };
}

function renderEmptyDetail() {
  const box = $('#genre-detail');
  if (!box) return;
  box.innerHTML = `<div class="empty" style="padding:30px 12px"><div class="big">${icon('compass')}</div><h4>Elige un género del mapa</h4><p class="small">Verás su historia, artistas clave, lo que tienes en tu biblioteca y cómo seguir explorando.</p></div>`;
}

function selectGenre(id, doRender = true) {
  if (!id) return;
  selected = id;
  if (doRender) { renderMap(); }
  renderDetailLoading();
  loadDetail(id);
  // Center the node inside the map's own scroller; never scroll the whole view.
  const sc = $('#map-scroll');
  const node = root?.querySelector(`[data-genre="${CSS.escape(id)}"]`);
  if (sc && node) {
    sc.scrollTo({
      left: Math.max(0, node.offsetLeft - sc.clientWidth / 2),
      top: Math.max(0, node.offsetTop - sc.clientHeight / 2),
      behavior: 'smooth',
    });
  }
}

function renderDetailLoading() {
  const box = $('#genre-detail');
  if (!box) return;
  const g = state.genres.find((x) => x.id === selected);
  if (!g) { renderEmptyDetail(); return; }
  box.innerHTML = genreHeaderHtml(g) + `<div class="muted small"><span class="spinner"></span> Buscando en tu biblioteca…</div>`;
}

function eraLabel(g) {
  return g.eraEnd ? `${g.eraStart} – ${g.eraEnd}` : `Desde ${g.eraStart}`;
}

function genreHeaderHtml(g) {
  const color = familyColor(g.family);
  return `
    <div>
      <div class="row" style="gap:8px;flex-wrap:wrap">
        <span class="badge" style="background:${color}22;color:${color}"><span style="width:7px;height:7px;border-radius:50%;background:${color};display:inline-block"></span>${esc(g.family)}</span>
        <span class="badge neutral">${esc(eraLabel(g))}</span>
        <span class="badge neutral">${esc(g.region)}</span>
      </div>
      <div class="gd-title" style="margin-top:8px">${esc(g.name)}</div>
    </div>`;
}

async function loadDetail(id) {
  const my = ++mountId;
  const [tracksRes, gemsRes] = await Promise.all([
    safe('genre_tracks', { id }),
    safe('discover_gems', { genreId: id }),
  ]);
  if (my !== mountId || selected !== id) return;
  const tracks = tracksRes.ok ? tracksRes.value || [] : [];
  const gems = gemsRes.ok ? gemsRes.value || [] : [];
  rememberTracks(tracks);
  rememberTracks(gems);
  detail = { id, tracks, gems };
  renderDetail();
}

function renderDetail() {
  const box = $('#genre-detail');
  if (!box) return;
  const g = state.genres.find((x) => x.id === selected);
  if (!g) { renderEmptyDetail(); return; }
  const tracks = detail?.id === g.id ? detail.tracks : [];
  const gems = detail?.id === g.id ? detail.gems : [];
  const children = state.genres.filter((x) => x.parents.includes(g.id));
  const parents = (g.parents || []).map((p) => state.genres.find((x) => x.id === p)).filter(Boolean);
  const neighbors = [...parents.map((p) => ({ g: p, rel: 'padre' })), ...children.map((c) => ({ g: c, rel: 'derivado' }))];
  const totalDur = tracks.reduce((a, t) => a + (Number(t.duration) || 0), 0);
  box.innerHTML = `
    ${genreHeaderHtml(g)}
    <p class="gd-desc">${esc(g.description)}</p>
    <div class="row wrap" style="gap:8px">
      <button class="btn primary" id="gd-radio" ${tracks.length ? '' : 'disabled'}>${icon('play')} Radio local (${tracks.length})</button>
      <button class="btn" id="gd-yt">${icon('youtube')} Buscar en YouTube</button>
      <button class="btn ghost icon" id="gd-shuffle-radio" title="Radio aleatoria" ${tracks.length ? '' : 'disabled'}>${icon('shuffle')}</button>
    </div>
    ${tracks.length ? `<div class="hint">${tracks.length} pistas en tu biblioteca · ${fmtTime(totalDur)} · incluye géneros vecinos</div>` : `<div class="hint">Aún no tienes pistas de este género etiquetadas en tu biblioteca. Puedes buscarlas en YouTube y descargarlas.</div>`}
    <div>
      <div class="field-label" style="margin-bottom:5px">Artistas clave</div>
      <div class="chips">${(g.artists || []).map((a) => `<button class="chip" data-artist="${esc(a)}" title="Buscar en YouTube">${esc(a)}</button>`).join('')}</div>
    </div>
    ${neighbors.length ? `<div>
      <div class="field-label" style="margin-bottom:5px">Géneros vecinos</div>
      <div class="chips">${neighbors.map((n) => `<button class="chip" data-goto="${esc(n.g.id)}" title="${n.rel}">${n.rel === 'padre' ? '↑' : '↓'} ${esc(n.g.name)}</button>`).join('')}</div>
    </div>` : ''}
    ${tracks.length ? `<div>
      <div class="field-label" style="margin-bottom:5px">En tu biblioteca</div>
      <div class="gd-tracks">
        ${tracks.slice(0, 30).map((t, i) => `
          <div class="gd-track" data-track-i="${i}" title="Reproducir">
            ${coverHtml(t)}
            <div class="grow" style="min-width:0">
              <div class="ellipsis tr-title" style="font-weight:600;font-size:12.5px">${playmarkHtml(isPlayed(t.key))}<span class="ellipsis">${esc(t.title)}</span></div>
              <div class="ellipsis muted" style="font-size:11px">${esc(t.artist || 'Artista desconocido')} · ${esc(t.genre || '')}</div>
            </div>
            <span class="muted tiny">${fmtTime(t.duration)}</span>
          </div>`).join('')}
      </div>
    </div>` : ''}
    ${gems.length ? `<div>
      <div class="field-label" style="margin-bottom:5px">Joyas ocultas · sin escuchar todavía</div>
      <div class="chips">${gems.slice(0, 8).map((t, i) => `<button class="chip" data-gem-i="${i}">${icon('play')} ${esc(t.title)}</button>`).join('')}</div>
    </div>` : ''}
    <div class="hint">Historia y mapa original en <a href="https://musicmap.info/" target="_blank" rel="noreferrer" style="display:inline-flex;align-items:center;gap:3px">musicmap.info ${icon('external')}</a></div>`;
  hydrateCovers(box);
}

function handleDetailClick(e) {
  const goto = e.target.closest('[data-goto]');
  if (goto) { selectGenre(goto.dataset.goto); return; }
  const artist = e.target.closest('[data-artist]');
  if (artist) { ctx.navigate('search', { youtube: true, query: artist.dataset.artist }); return; }
  if (e.target.closest('#gd-yt')) {
    const g = state.genres.find((x) => x.id === selected);
    if (g) ctx.navigate('search', { youtube: true, query: `${g.name} mix` });
    return;
  }
  const tracks = detail?.tracks || [];
  const gems = detail?.gems || [];
  if (e.target.closest('#gd-radio')) {
    if (tracks.length) player.playQueue(tracks, 0, true);
    return;
  }
  if (e.target.closest('#gd-shuffle-radio')) {
    if (tracks.length) {
      player.shuffle(true);
      player.playQueue(tracks, 0, true);
    }
    return;
  }
  const gem = e.target.closest('[data-gem-i]');
  if (gem) {
    const t = gems[Number(gem.dataset.gemI)];
    if (t) player.playQueue([t, ...tracks], 0, true);
    return;
  }
  const row = e.target.closest('[data-track-i]');
  if (row) {
    const i = Number(row.dataset.trackI);
    if (tracks[i]) player.playQueue(tracks, i, true);
  }
}
