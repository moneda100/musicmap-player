// Unified search: local library + YouTube (yt-dlp) with 20-per-page pagination.
import { call, safe } from '../lib/api.js';
import { state, bus, player, rememberTracks, toggleFavorite } from '../lib/store.js';
import { hydrateCovers } from '../lib/covers.js';
import { trackRow, trackHead } from '../lib/trackrow.js';
import { esc, icon, toast, debounce, $, $$ } from '../lib/util.js';
import { familyColor } from '../lib/themes.js';

const SAVED_SEARCH_KEY = 'mpp.lastSearch';
let savedSearch = null;
try { savedSearch = JSON.parse(localStorage.getItem(SAVED_SEARCH_KEY) || 'null'); } catch { /* storage blocked */ }
let root, ctx;
let tab = savedSearch?.tab === 'youtube' ? 'youtube' : 'local';
let query = typeof savedSearch?.query === 'string' ? savedSearch.query : '';
let localResults = [];
let localSearched = '';
let ytResults = [];
let ytSearched = '';
let ytGenres = null; // GenreIdentify for the current YouTube results
let ytHasMore = false;
let ytLoading = false;
let ytError = '';
let installing = false;
let reqSeq = 0;
let unsubs = [];

function persistSearch() {
  try { localStorage.setItem(SAVED_SEARCH_KEY, JSON.stringify({ tab, query })); } catch { /* storage blocked */ }
}

export function mount(el, context) {
  root = el;
  ctx = context;
  const p = ctx.params || {};
  const fromParams = p.query !== undefined || !!p.youtube;
  if (p.query !== undefined) {
    query = String(p.query || '');
    if (!p.youtube) tab = 'local';
  }
  if (p.youtube) tab = 'youtube';
  if (fromParams) persistSearch();
  renderShell();
  const input = $('#search-input');
  if (input) input.value = query;
  const q = query.trim();
  // Results stay cached while navigating inside the app; on a fresh start the
  // saved query is searched again automatically.
  const staleLocal = tab === 'local' && q && localSearched !== q;
  const staleYt = tab === 'youtube' && q && !ytLoading && ytSearched !== q;
  if (q && (p.query !== undefined || staleLocal || staleYt)) runSearch(true);
  else renderResults();
  return () => {
    unsubs.forEach((u) => u());
    unsubs.length = 0;
    reqSeq++; // discard in-flight responses from a view we already left
    ytLoading = false;
  };
}

function renderShell() {
  const yt = state.tools.ytdlp;
  root.innerHTML = `
    <div class="view-header">
      <div>
        <div class="view-title">Búsqueda</div>
        <div class="view-sub">Busca en tu biblioteca local o en YouTube. Escribe <kbd>yt:</kbd> delante para ir directo a YouTube.</div>
      </div>
    </div>
    <div class="card card-pad" style="margin-bottom:14px">
      <div class="row" style="gap:8px">
        <div class="grow" style="position:relative">
          <input class="input" id="search-input" type="search" placeholder="Canción, artista, álbum… o yt: consulta" autofocus aria-label="Buscar" style="padding-left:36px">
          <span style="position:absolute;left:11px;top:8px;color:var(--muted)">${icon('search')}</span>
        </div>
        <button class="btn primary" id="search-go">Buscar</button>
      </div>
      <div class="row wrap" style="margin-top:10px;gap:8px">
        <div class="tabs" id="search-tabs">
          <button class="tab ${tab === 'local' ? 'active' : ''}" data-tab="local">Biblioteca local</button>
          <button class="tab ${tab === 'youtube' ? 'active' : ''}" data-tab="youtube">YouTube</button>
        </div>
        <span class="grow"></span>
        <div class="row" id="search-yt-tools" style="gap:6px">
          <label class="hint" for="search-fmt">Formato</label>
          <select class="select sm" id="search-fmt" aria-label="Formato de descarga">
            ${['mp3', 'flac', 'm4a', 'wav', 'best'].map((f) => `<option value="${f}">${f === 'best' ? 'Original' : f.toUpperCase()}</option>`).join('')}
          </select>
          <span id="search-yt-status"></span>
        </div>
      </div>
    </div>
    <div id="search-info" class="hint" style="margin-bottom:8px"></div>
    <div id="search-results"></div>`;
  const input = $('#search-input');
  const fmtSel = $('#search-fmt');
  fmtSel.value = state.config.downloadFormat || 'mp3';
  if (!['mp3', 'flac', 'm4a', 'wav', 'best'].includes(fmtSel.value)) fmtSel.value = 'mp3';
  const debounced = debounce(() => runSearch(false), 320);
  input.addEventListener('input', () => {
    query = input.value;
    persistSearch();
    if (query.trim().toLowerCase().startsWith('yt:')) debounced.cancel();
    else debounced();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { debounced.cancel(); runSearch(true); }
  });
  $('#search-go').addEventListener('click', () => { debounced.cancel(); runSearch(true); });
  $('#search-tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (!b || b.dataset.tab === tab) return;
    tab = b.dataset.tab;
    persistSearch();
    $$('#search-tabs .tab').forEach((x) => x.classList.toggle('active', x.dataset.tab === tab));
    renderTools();
    const q = (input.value || '').trim().replace(/^yt:\s*/i, '');
    const cached = tab === 'local' ? (q && localSearched === q) : (q && ytSearched === q && !ytError);
    if (q && !cached) runSearch(true);
    else renderResults();
  });
  $('#search-results').addEventListener('click', onResultsClick);
  renderTools();
}

function renderTools() {
  const isYt = tab === 'youtube';
  $('#search-yt-tools').style.display = isYt ? 'flex' : 'none';
  $('#search-input').placeholder = isYt ? 'Busca canciones, artistas o mezclas en YouTube…' : 'Título, artista, álbum o género…';
  const st = $('#search-yt-status');
  if (!st) return;
  if (state.tools.ytdlp) {
    st.innerHTML = `<span class="badge">yt-dlp listo</span>`;
  } else if (installing) {
    st.innerHTML = `<span class="badge neutral"><span class="spinner" style="width:11px;height:11px"></span> Instalando yt-dlp…</span>`;
  } else {
    st.innerHTML = `<span class="badge warn">yt-dlp no instalado</span><button class="btn sm" id="search-install">Instalar yt-dlp</button>`;
  }
}

async function installYt() {
  if (installing) return;
  installing = true;
  renderTools();
  const res = await safe('install_ytdlp');
  installing = false;
  if (res.ok) {
    state.tools = res.value;
    toast('yt-dlp instalado en la carpeta de datos de la app', 'ok');
    renderTools();
    if (tab === 'youtube' && query.trim()) runSearch(true);
  } else {
    renderTools();
    toast(`No se pudo instalar yt-dlp: ${res.error}`, 'error', 6000);
  }
}

function normalizeQuery(raw) {
  let q = raw.trim();
  if (q.toLowerCase().startsWith('yt:')) {
    q = q.slice(3).trim();
    if (tab !== 'youtube') {
      tab = 'youtube';
      $$('#search-tabs .tab').forEach((x) => x.classList.toggle('active', x.dataset.tab === tab));
      renderTools();
    }
  }
  return q;
}

async function runSearch(reset) {
  const input = $('#search-input');
  if (!input) return; // left the view while a debounced search was pending
  const q = normalizeQuery(input.value || '');
  query = q;
  if (input.value !== q) input.value = q;
  persistSearch();
  if (!q) {
    localResults = []; ytResults = []; ytHasMore = false; ytError = ''; localSearched = ''; ytSearched = '';
    renderResults();
    return;
  }
  const my = ++reqSeq;
  if (tab === 'local') {
    const res = await safe('search_local', { query: q, limit: 300 });
    if (my !== reqSeq) return;
    if (res.ok) {
      localResults = res.value || [];
      localSearched = q;
      rememberTracks(localResults);
    } else toast(res.error, 'error');
    renderResults();
  } else {
    if (!state.tools.ytdlp) {
      ytResults = []; ytHasMore = false; ytError = 'missing'; ytSearched = q;
      renderResults();
      return;
    }
    if (reset) {
      ytResults = [];
      ytGenres = null;
      ytHasMore = false;
      ytError = '';
      ytSearched = '';
    }
    ytLoading = true;
    renderResults();
    const res = await safe('youtube_search', { query: q, offset: ytResults.length, limit: 20 });
    if (my !== reqSeq) return;
    ytLoading = false;
    ytSearched = q;
    if (res.ok) {
      const items = res.value.items || [];
      const seen = new Set(ytResults.map((t) => t.key));
      ytResults = [...ytResults, ...items.filter((t) => !seen.has(t.key))];
      ytHasMore = !!res.value.hasMore;
      ytError = '';
      rememberTracks(ytResults);
      await identifyGenres(ytResults);
      if (my !== reqSeq) return;
    } else {
      ytError = res.error || 'Búsqueda fallida';
      ytHasMore = false;
    }
    renderResults();
  }
}

async function identifyGenres(list) {
  const res = await safe('identify_youtube_genres', {
    tracks: list.map((t) => ({ title: t.title || '', artist: t.artist || '' })),
  });
  if (!res.ok) { ytGenres = null; return; }
  ytGenres = res.value;
  list.forEach((t, i) => { t.genre = res.value.matches?.[i]?.[0]?.name || ''; });
}

function genrePanel() {
  const g = ytGenres;
  if (!g || !g.genres?.length) return '';
  const top = g.genres[0];
  return `
    <div class="card card-pad" style="margin-bottom:10px">
      <div class="row wrap" style="gap:8px;align-items:center">
        <span class="field-label" style="margin:0">${icon('compass')} Mapa de géneros</span>
        ${g.genres.map((x) => {
          const c = familyColor(x.family);
          return `<button class="badge" data-goto-genre="${esc(x.id)}" title="Abrir ${esc(x.name)} en Descubrir" style="background:${c}22;color:${c};border-color:transparent;cursor:pointer">${esc(x.name)}</button>`;
        }).join('')}
        <span class="grow"></span>
        <button class="btn sm" id="search-similar" data-yt-query="${esc(top.name)} mix">${icon('spark')} Buscar similares en YouTube</button>
      </div>
      ${g.related?.length ? `<div class="row wrap" style="gap:6px;margin-top:8px;align-items:center">
        <span class="hint">Géneros similares:</span>
        ${g.related.map((x) => `<button class="chip" data-goto-genre="${esc(x.id)}" title="Abrir ${esc(x.name)} en Descubrir">${esc(x.name)}</button>`).join('')}
      </div>` : ''}
      ${g.artists?.length ? `<div class="row wrap" style="gap:6px;margin-top:8px;align-items:center">
        <span class="hint">Artistas similares:</span>
        ${g.artists.map((a) => `<button class="chip" data-yt-query="${esc(a)}" title="Buscar ${esc(a)} en YouTube">${icon('search')} ${esc(a)}</button>`).join('')}
      </div>` : ''}
    </div>`;
}

function renderResults() {
  const info = $('#search-info');
  const box = $('#search-results');
  if (!info || !box) return;
  const q = query.trim();
  if (tab === 'local') {
    if (!q) {
      info.textContent = `${(state.libraryCount || state.library.length).toLocaleString('es')} pistas en tu biblioteca. Escribe para buscar.`;
      box.innerHTML = `<div class="empty"><div class="big">${icon('search')}</div><h4>Busca en tu música</h4><p class="small">Filtra por título, artista, álbum o género. Enter para buscar ya.</p></div>`;
      return;
    }
    info.textContent = localSearched === q ? `${localResults.length} resultado${localResults.length === 1 ? '' : 's'} para «${q}»` : 'Buscando…';
    if (!localResults.length) {
      box.innerHTML = `<div class="empty"><div class="big">${icon('search')}</div><h4>Sin resultados locales</h4><p class="small">No hay coincidencias para «${esc(q)}».</p><button class="btn" id="search-go-yt">${icon('youtube')} Buscar «${esc(q)}» en YouTube</button></div>`;
      return;
    }
    box.innerHTML = `<div class="card" style="padding:8px 6px">${trackHead(false, true, true)}${localResults.map((t, i) => trackRow(t, i, { actions: ['play', 'queue', 'fav'] })).join('')}</div>`;
    box._list = localResults;
    hydrateCovers(box);
  } else {
    if (!state.tools.ytdlp) {
      info.textContent = '';
      box.innerHTML = installing
        ? `<div class="empty"><span class="spinner"></span><span>Descargando yt-dlp desde GitHub…</span></div>`
        : `<div class="empty"><div class="big">${icon('youtube')}</div><h4>yt-dlp no está instalado</h4><p class="small" style="max-width:440px">La búsqueda, el streaming y las descargas de YouTube usan <strong>yt-dlp</strong>. Se descarga a la carpeta de datos de la app (no hace falta Python).</p><button class="btn primary" id="search-install-big">${icon('download')} Instalar yt-dlp</button></div>`;
      return;
    }
    if (!q) {
      info.textContent = 'Busca en YouTube. Los resultados se reproducen en streaming y se pueden descargar.';
      box.innerHTML = `<div class="empty"><div class="big">${icon('youtube')}</div><h4>¿Qué quieres escuchar?</h4><p class="small">Escribe una canción o artista y pulsa Enter.</p></div>`;
      return;
    }
    info.textContent = ytResults.length ? `${ytResults.length} resultado${ytResults.length === 1 ? '' : 's'} de YouTube${ytHasMore ? ' (hay más)' : ''}` : (ytLoading ? 'Buscando en YouTube…' : '');
    if (ytError && ytError !== 'missing') {
      box.innerHTML = `<div class="empty"><div class="big">${icon('info')}</div><h4>No se pudo buscar</h4><p class="small">${esc(ytError)}</p><button class="btn" id="search-retry">Reintentar</button></div>`;
      return;
    }
    if (!ytResults.length && ytLoading) {
      box.innerHTML = `<div class="empty"><span class="spinner"></span><span>Buscando en YouTube…</span></div>`;
      return;
    }
    if (!ytResults.length) {
      box.innerHTML = `<div class="empty"><div class="big">${icon('youtube')}</div><h4>Sin resultados en YouTube</h4><p class="small">Prueba con otra búsqueda.</p></div>`;
      return;
    }
    box.innerHTML = `${genrePanel()}<div class="card" style="padding:8px 6px">${trackHead(false, false, true)}${ytResults.map((t, i) => trackRow(t, i, { showAlbum: false, showGenre: true, actions: ['play', 'queue', 'download', 'fav'] })).join('')}</div>
      <div style="text-align:center;margin-top:12px">${ytLoading ? '<span class="spinner"></span>' : ytHasMore ? `<button class="btn" id="search-more">Cargar 20 más</button>` : '<span class="hint">Fin de los resultados</span>'}</div>`;
    box._list = ytResults;
    hydrateCovers(box);
  }
}

async function startDownload(t, fmt) {
  const res = await safe('start_download', {
    videoId: t.id, title: t.title, format: fmt, destDir: state.config.downloadDir || null,
  });
  if (res.ok) {
    state.downloads = [res.value, ...state.downloads.filter((j) => j.id !== res.value.id)];
    bus.emit('downloads');
    toast(`Descargando «${t.title}» (${fmt})`, 'ok');
  } else {
    toast(res.error, 'error', 5000);
  }
}

function runYtQuery(q) {
  if (!q) return;
  tab = 'youtube';
  persistSearch();
  $$('#search-tabs .tab').forEach((x) => x.classList.toggle('active', x.dataset.tab === 'youtube'));
  renderTools();
  const input = $('#search-input');
  if (!input) return;
  input.value = q;
  query = q;
  ytGenres = null;
  runSearch(true);
}

function onResultsClick(e) {
  if (e.target.closest('#search-install') || e.target.closest('#search-install-big')) { installYt(); return; }
  if (e.target.closest('#search-go-yt')) {
    const q = query.trim();
    tab = 'youtube';
    $$('#search-tabs .tab').forEach((x) => x.classList.toggle('active', x.dataset.tab === 'youtube'));
    renderTools();
    const input = $('#search-input');
    input.value = q;
    runSearch(true);
    return;
  }
  if (e.target.closest('#search-more')) { runSearch(false); return; }
  if (e.target.closest('#search-retry')) { runSearch(true); return; }
  const gotoGenre = e.target.closest('[data-goto-genre]');
  if (gotoGenre) { ctx.navigate('discover', { genreId: gotoGenre.dataset.gotoGenre }); return; }
  const ytQuery = e.target.closest('[data-yt-query]');
  if (ytQuery) { runYtQuery(ytQuery.dataset.ytQuery); return; }
  const box = $('#search-results');
  const list = box._list || [];
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const i = Number(b.dataset.i);
  const t = list[i];
  if (!t) return;
  const act = b.dataset.act;
  if (act === 'play') {
    player.playQueue(list, i, true);
  } else if (act === 'queue') {
    player.enqueue([t]);
  } else if (act === 'fav') {
    toggleFavorite(t).then((fav) => {
      b.classList.toggle('active', !!fav);
      b.innerHTML = icon(fav ? 'heartFill' : 'heart');
    });
  } else if (act === 'download') {
    const fmt = $('#search-fmt')?.value || 'mp3';
    startDownload(t, fmt);
  }
}
