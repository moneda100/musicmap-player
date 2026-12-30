// Library: list / albums / artists views, filter, multi-select, batch tags, scan.
import { call, onEvent, safe } from '../lib/api.js';
import { state, bus, player, reloadLibrary, toggleFavorite, isFavorite, isPlayed, refreshFavSet, currentTrack } from '../lib/store.js';
import { hydrateCovers } from '../lib/covers.js';
import { trackRow, trackHead } from '../lib/trackrow.js';
import { pickPlaylistAndAdd } from '../lib/playlistpick.js';
import { esc, icon, fmtTime, fmtTotal, toast, openModal, confirmDialog, initials, $, $$ } from '../lib/util.js';

let root, ctx;
let filter = '';
const SORT_KEY = 'mpp.libSort';
const SORTS = ['artist', 'title', 'album', 'genre', 'duration', 'manual'];
let sort = (() => {
  try {
    const s = localStorage.getItem(SORT_KEY);
    return SORTS.includes(s) ? s : 'artist';
  } catch { return 'artist'; }
})();
let mode = 'list'; // list | albums | artists
let selected = new Set();
let limit = 300;
let drill = null; // { type: 'album'|'artist', name }
let scanning = false;
let scanSeen = 0;
let unsubs = [];
let contentEl, statusEl, selbarEl;
let suggestToken = 0;
const suggestCache = new Map();
const insightsCache = new Map();

const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const normDir = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

export function mount(el, context) {
  root = el;
  ctx = context;
  limit = 300;
  selected = new Set();
  drill = null;
  renderShell();
  if (!state.libraryLoaded) reloadLibrary();
  render();
  const u1 = bus.on('library', () => { suggestCache.clear(); insightsCache.clear(); render(); });
  const u2 = bus.on('favorites', render);
  const u3 = bus.on('player', updatePlayingHighlight);
  const u4 = bus.on('played', renderSub);
  unsubs.push(u1, u2, u3, u4);
  return () => { unsubs.forEach((u) => u()); unsubs.length = 0; };
}

function updatePlayingHighlight() {
  if (!contentEl || !contentEl.isConnected) return;
  const cur = currentTrack();
  $$('.tr.playing', contentEl).forEach((el) => el.classList.remove('playing'));
  if (cur) {
    const row = contentEl.querySelector(`.tr[data-key="${CSS.escape(cur.key)}"]`);
    row?.classList.add('playing');
  }
}

function renderShell() {
  root.innerHTML = `
    <div class="view-header">
      <div>
        <div class="view-title">Biblioteca</div>
        <div class="view-sub" id="lib-sub">Cargando…</div>
      </div>
      <span class="spacer"></span>
      <button class="btn" id="lib-add-folder">${icon('folder')} Añadir carpeta</button>
      <button class="btn primary" id="lib-scan">${icon('scan')} Escanear</button>
    </div>
    <div class="library-toolbar">
      <div class="grow" style="max-width:340px;position:relative">
        <input class="input" id="lib-filter" type="search" placeholder="Filtrar por título, artista, álbum o género…" aria-label="Filtrar biblioteca">
      </div>
      <select class="select" id="lib-sort" aria-label="Ordenar">
        <option value="artist">Artista / Álbum</option>
        <option value="title">Título</option>
        <option value="album">Álbum</option>
        <option value="genre">Género</option>
        <option value="duration">Duración</option>
        <option value="manual">Personalizado (manual)</option>
      </select>
      <div class="tabs" id="lib-modes">
        <button class="tab" data-mode="list">Lista</button>
        <button class="tab" data-mode="albums">Álbumes</button>
        <button class="tab" data-mode="artists">Artistas</button>
      </div>
      <span class="spacer"></span>
      <span class="hint" id="lib-status"></span>
    </div>
    <div id="lib-selbar"></div>
    <div id="lib-crumb" class="crumb" style="margin-bottom:8px"></div>
    <div id="lib-suggest"></div>
    <div id="lib-content"></div>`;
  contentEl = $('#lib-content');
  statusEl = $('#lib-status');
  selbarEl = $('#lib-selbar');
  $$('#lib-modes .tab').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
  $('#lib-sort').value = sort;
  const onFilter = () => { filter = $('#lib-filter').value; limit = 300; renderContent(); };
  $('#lib-filter').addEventListener('input', onFilter);
  $('#lib-sort').addEventListener('change', (e) => {
    sort = SORTS.includes(e.target.value) ? e.target.value : 'artist';
    try { localStorage.setItem(SORT_KEY, sort); } catch { /* storage blocked */ }
    renderContent();
  });
  $('#lib-modes').addEventListener('click', (e) => {
    const b = e.target.closest('[data-mode]');
    if (!b) return;
    mode = b.dataset.mode;
    drill = null;
    $$('#lib-modes .tab').forEach((x) => x.classList.toggle('active', x.dataset.mode === mode));
    renderContent();
  });
  $('#lib-add-folder').addEventListener('click', addFolder);
  $('#lib-scan').addEventListener('click', () => runScan(null));
  contentEl.addEventListener('click', onContentClick);
  contentEl.addEventListener('dblclick', onContentDblClick);
  contentEl.addEventListener('change', onContentChange);
  contentEl.addEventListener('contextmenu', onContentContextMenu);
  contentEl.addEventListener('dragstart', onDragStart);
  contentEl.addEventListener('dragover', onDragOver);
  contentEl.addEventListener('dragleave', onDragLeave);
  contentEl.addEventListener('drop', onDrop);
  contentEl.addEventListener('dragend', onDragEnd);
  selbarEl.addEventListener('click', onSelbarClick);
  contentEl.addEventListener('click', (e) => {
    if (e.target.closest('#lib-more')) { limit += 300; renderContent(); }
  });
  $('#lib-suggest').addEventListener('click', onSuggestClick);
}

function renderSub() {
  if (!root?.isConnected) return;
  const lib = state.library;
  const sub = $('#lib-sub');
  if (!sub) return;
  if (!state.libraryLoaded) { sub.textContent = 'Cargando…'; return; }
  const played = lib.reduce((n, t) => n + (isPlayed(t.key) ? 1 : 0), 0);
  sub.textContent = `${lib.length.toLocaleString('es')} pistas · ${fmtTotal(lib.reduce((a, t) => a + (Number(t.duration) || 0), 0))} · ${played.toLocaleString('es')} escuchadas · ${(lib.length - played).toLocaleString('es')} nuevas`;
}

function render() {
  if (!root?.isConnected) return;
  renderSub();
  renderModeTabsState();
  renderContent();
}

function renderModeTabsState() {
  $$('#lib-modes .tab', root).forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
}

function applyFilters(list) {
  const q = norm(filter.trim());
  if (!q) return list;
  return list.filter((t) => norm(`${t.title} ${t.artist} ${t.album} ${t.genre}`).includes(q));
}

function manualSortedLibrary() {
  const pos = new Map((state.libraryOrder || []).map((k, i) => [k, i]));
  const known = state.library.filter((t) => pos.has(t.key)).sort((a, b) => pos.get(a.key) - pos.get(b.key));
  const rest = state.library.filter((t) => !pos.has(t.key));
  return [...known, ...rest];
}

function sortTracks(list) {
  const arr = [...list];
  if (sort === 'manual') {
    const pos = new Map(manualSortedLibrary().map((t, i) => [t.key, i]));
    arr.sort((a, b) => (pos.get(a.key) ?? 0) - (pos.get(b.key) ?? 0));
    return arr;
  }
  const by = {
    artist: (a, b) => norm(a.artist).localeCompare(norm(b.artist)) || norm(a.album).localeCompare(norm(b.album)) || (a.title || '').localeCompare(b.title || ''),
    title: (a, b) => norm(a.title).localeCompare(norm(b.title)),
    album: (a, b) => norm(a.album).localeCompare(norm(b.album)) || norm(a.artist).localeCompare(norm(b.artist)),
    genre: (a, b) => norm(a.genre).localeCompare(norm(b.genre)) || norm(a.artist).localeCompare(norm(b.artist)),
    duration: (a, b) => (Number(a.duration) || 0) - (Number(b.duration) || 0),
  };
  arr.sort(by[sort] || by.artist);
  return arr;
}

function filteredLibrary() {
  let list = applyFilters(state.library);
  if (drill?.type === 'album') {
    list = list.filter((t) => (t.album || 'Sin álbum') === drill.name && (!drill.artist || (t.artist || 'Artista desconocido') === drill.artist));
  }
  if (drill?.type === 'artist') list = list.filter((t) => (t.artist || 'Artista desconocido') === drill.name);
  return list;
}

function commonGenre(tracks) {
  const counts = new Map();
  for (const t of tracks) {
    const g = (t.genre || '').trim();
    if (g) counts.set(g, (counts.get(g) || 0) + 1);
  }
  let best = '';
  let n = 0;
  for (const [g, c] of counts) if (c > n) { best = g; n = c; }
  return best;
}

async function saveOrder(keys) {
  state.libraryOrder = keys;
  renderContent();
  const res = await safe('set_library_order', { keys });
  if (!res.ok) toast(res.error, 'error');
}

function renderContent() {
  if (!contentEl) return;
  const base = filteredLibrary();
  // crumb
  const crumb = $('#lib-crumb');
  if (drill) {
    const label = drill.type === 'album'
      ? `Álbum: <strong>${esc(drill.name)}</strong>${drill.artist ? ` · ${esc(drill.artist)}` : ''}`
      : `Artista: <strong>${esc(drill.name)}</strong>`;
    crumb.innerHTML = `<button id="lib-back">← Biblioteca</button><span>/</span><span>${label}</span>`;
    crumb.style.display = 'flex';
    $('#lib-back').onclick = () => { drill = null; renderContent(); };
  } else {
    crumb.innerHTML = '';
    crumb.style.display = 'none';
  }
  updateSuggestions(base);
  if (mode === 'list' || drill) {
    if (!state.libraryLoaded) {
      contentEl.innerHTML = `<div class="empty"><span class="spinner"></span><span>Cargando biblioteca…</span></div>`;
      renderSelbar();
      return;
    }
    if (!state.library.length) {
      contentEl.innerHTML = emptyLibraryHtml();
      bindEmpty();
      renderSelbar();
      return;
    }
    const sorted = mode === 'list' || drill ? sortTracks(base) : base;
    if (!sorted.length) {
      contentEl.innerHTML = `<div class="empty"><div class="big">${icon('search')}</div><h4>Sin resultados</h4><p class="small">Ninguna pista coincide con el filtro.</p></div>`;
      renderSelbar();
      return;
    }
    const shown = sorted.slice(0, limit);
    const cur = currentTrack();
    const canReorder = mode === 'list' && !drill && sort === 'manual';
    const reorderHint = canReorder
      ? `<div class="hint" style="margin:0 0 8px 10px">Arrastra las pistas (o usa ⋮ → Subir/Bajar) para cambiar el orden personalizado.</div>`
      : '';
    contentEl.innerHTML = trackHead(true, true, true) + reorderHint + shown.map((t, i) => trackRow(t, i, {
      selectable: true, checked: selected.has(t.key), playingKey: cur?.key,
      actions: ['play', 'queue', 'fav', 'more'], draggable: canReorder,
    })).join('') + (sorted.length > shown.length
      ? `<button class="btn more" id="lib-more">Mostrar más (${shown.length} de ${sorted.length.toLocaleString('es')})</button>`
      : '');
    contentEl._list = sorted;
    hydrateCovers(contentEl);
  } else if (mode === 'albums') {
    const groups = new Map();
    for (const t of base) {
      const name = t.album || 'Sin álbum';
      const key = `${name}|||${(t.artist || '').toLowerCase()}`;
      if (!groups.has(key)) groups.set(key, { name, artist: t.artist || 'Artista desconocido', tracks: [], dur: 0, genre: '' });
      const g = groups.get(key);
      g.tracks.push(t);
      g.dur += Number(t.duration) || 0;
    }
    for (const g of groups.values()) g.genre = commonGenre(g.tracks);
    const albums = [...groups.values()].sort((a, b) => norm(a.artist).localeCompare(norm(b.artist)) || norm(a.name).localeCompare(norm(b.name)));
    if (!albums.length) {
      contentEl.innerHTML = `<div class="empty"><div class="big">${icon('library')}</div><h4>Nada que agrupar</h4><p class="small">${state.library.length ? 'Prueba con otro filtro.' : 'Añade carpetas de música para empezar.'}</p></div>`;
      renderSelbar();
      return;
    }
    contentEl.innerHTML = `<div class="cards">${albums.slice(0, 600).map((a) => `
      <button class="card tile" data-album="${esc(a.name)}" data-album-artist="${esc(a.artist)}" style="text-align:left">
        <span class="cover lg ph" data-cover="${esc(a.tracks[0].key)}" aria-hidden="true">${initials(a.name)}</span>
        <span class="t-name ellipsis">${esc(a.name)}</span>
        <span class="t-sub ellipsis">${esc(a.artist)} · ${a.tracks.length} ${a.tracks.length === 1 ? 'pista' : 'pistas'}${a.genre ? ` · ${esc(a.genre)}` : ''}</span>
      </button>`).join('')}</div>${albums.length > 600 ? `<p class="hint" style="text-align:center;margin-top:10px">Mostrando 600 de ${albums.length} álbumes. Filtra para acotar.</p>` : ''}`;
    contentEl._list = null;
    hydrateCovers(contentEl);
  } else {
    const groups = new Map();
    for (const t of base) {
      const name = t.artist || 'Artista desconocido';
      if (!groups.has(name)) groups.set(name, { name, tracks: [], dur: 0, genre: '' });
      const g = groups.get(name);
      g.tracks.push(t);
      g.dur += Number(t.duration) || 0;
    }
    for (const g of groups.values()) g.genre = commonGenre(g.tracks);
    const artists = [...groups.values()].sort((a, b) => norm(a.name).localeCompare(norm(b.name)));
    if (!artists.length) {
      contentEl.innerHTML = `<div class="empty"><div class="big">${icon('library')}</div><h4>Nada que agrupar</h4><p class="small">${state.library.length ? 'Prueba con otro filtro.' : 'Añade carpetas de música para empezar.'}</p></div>`;
      renderSelbar();
      return;
    }
    contentEl.innerHTML = `<div class="cards">${artists.slice(0, 600).map((a) => `
      <button class="card tile" data-artist="${esc(a.name)}" style="text-align:left">
        <span class="cover lg ph" data-cover="${esc(a.tracks[0].key)}" aria-hidden="true">${initials(a.name)}</span>
        <span class="t-name ellipsis">${esc(a.name)}</span>
        <span class="t-sub ellipsis">${a.tracks.length} ${a.tracks.length === 1 ? 'pista' : 'pistas'} · ${fmtTime(a.dur)}${a.genre ? ` · ${esc(a.genre)}` : ''}</span>
      </button>`).join('')}</div>${artists.length > 600 ? `<p class="hint" style="text-align:center;margin-top:10px">Mostrando 600 de ${artists.length} artistas. Filtra para acotar.</p>` : ''}`;
    contentEl._list = null;
    hydrateCovers(contentEl);
  }
  renderSelbar();
}

function emptyLibraryHtml() {
  return `<div class="empty">
    <div class="big">${icon('library')}</div>
    <h4>Tu biblioteca está vacía</h4>
    <p class="small" style="max-width:420px">Añade una carpeta con archivos MP3, FLAC, WAV, M4A, OGG u OPUS. Se leerán las etiquetas y las carátulas incrustadas.</p>
    <button class="btn primary" id="lib-empty-add">${icon('folder')} Añadir carpeta de música</button>
  </div>`;
}

function bindEmpty() {
  contentEl.querySelector('#lib-empty-add')?.addEventListener('click', addFolder);
}

async function addFolder() {
  const res = await safe('pick_folder');
  if (!res.ok || !res.value) return;
  const dir = res.value;
  const existing = (state.config.libraryDirs || []).some((d) => normDir(d) === normDir(dir));
  if (existing) {
    toast('Esa carpeta ya está en la biblioteca; buscando cambios…', '', 2800);
    runScan([dir], true);
    return;
  }
  const dirs = (state.config.libraryDirs || []).filter((d) => normDir(d) !== normDir(dir));
  const cfg = { ...state.config, libraryDirs: [...dirs, dir] };
  const saved = await safe('save_settings', { config: cfg });
  if (!saved.ok) { toast(saved.error, 'error'); return; }
  state.config = saved.value;
  toast('Carpeta añadida; escaneando…', 'ok');
  runScan([dir]);
}

async function runScan(dirs, quiet = false) {
  if (scanning) { toast('Ya hay un escaneo en curso'); return; }
  scanning = true;
  scanSeen = 0;
  if (statusEl) statusEl.innerHTML = `<span class="spinner"></span> Escaneando…`;
  $('#lib-scan')?.setAttribute('disabled', '');
  const off = await onEvent('library://scan-progress', (p) => {
    scanSeen = p?.filesSeen || 0;
    if (statusEl) statusEl.innerHTML = `<span class="spinner"></span> ${scanSeen} archivos vistos…`;
  });
  try {
    const res = await safe('scan_library', { dirs: dirs || null });
    if (res.ok) {
      const s = res.value;
      if (!quiet || s.added || s.updated || s.removed) {
        toast(`Biblioteca actualizada: ${s.added} nuevas, ${s.updated} actualizadas, ${s.removed} quitadas (${s.total} en total)`, 'ok', 4600);
      }
    } else {
      toast(res.error, 'error', 5000);
    }
    await reloadLibrary();
  } finally {
    off?.();
    scanning = false;
    if (statusEl) statusEl.lastElementChild?.remove?.();
    if (statusEl) statusEl.textContent = scanSeen ? `${scanSeen} archivos revisados` : '';
    $('#lib-scan')?.removeAttribute('disabled');
    render();
  }
}

function onContentClick(e) {
  const list = contentEl._list;
  const tileAlbum = e.target.closest('[data-album]');
  if (tileAlbum) { drill = { type: 'album', name: tileAlbum.dataset.album, artist: tileAlbum.dataset.albumArtist || '' }; renderContent(); return; }
  const tileArtist = e.target.closest('[data-artist]');
  if (tileArtist) { drill = { type: 'artist', name: tileArtist.dataset.artist }; renderContent(); return; }
  const actBtn = e.target.closest('[data-act]');
  if (!actBtn || !list) return;
  const i = Number(actBtn.dataset.i);
  const t = list[i];
  if (!t) return;
  const act = actBtn.dataset.act;
  if (act === 'play') { player.playQueue(sortTracks(list), i, true); }
  else if (act === 'queue') { player.enqueue([t]); }
  else if (act === 'fav') {
    toggleFavorite(t).then((fav) => { actBtn.classList.toggle('active', !!fav); actBtn.innerHTML = icon(fav ? 'heartFill' : 'heart'); });
  } else if (act === 'more') {
    openRowMenu(t);
  }
}

function onContentContextMenu(e) {
  const row = e.target.closest('[data-row]');
  const list = contentEl._list;
  if (!row || !list) return;
  const t = list[Number(row.dataset.row)];
  if (!t) return;
  e.preventDefault();
  openRowMenu(t);
}

// ---------- manual reorder (drag & drop + menu) ----------
let dragKey = null;

function onDragStart(e) {
  const row = e.target.closest?.('[data-row]');
  if (!row || !row.classList.contains('draggable') || !contentEl._list) return;
  dragKey = row.dataset.key;
  e.dataTransfer.effectAllowed = 'move';
  try { e.dataTransfer.setData('text/plain', dragKey); } catch { /* IE fallback */ }
  row.classList.add('dragging');
}

function clearDragMarks() {
  $$('.tr.drag-over-top, .tr.drag-over-bottom', contentEl).forEach((el) => el.classList.remove('drag-over-top', 'drag-over-bottom'));
}

function onDragOver(e) {
  if (!dragKey) return;
  const row = e.target.closest?.('[data-row].draggable');
  if (!row || row.dataset.key === dragKey) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  const rect = row.getBoundingClientRect();
  const after = e.clientY > rect.top + rect.height / 2;
  clearDragMarks();
  row.classList.add(after ? 'drag-over-bottom' : 'drag-over-top');
}

function onDragLeave(e) {
  const row = e.target.closest?.('[data-row].draggable');
  if (row && !row.contains(e.relatedTarget)) row.classList.remove('drag-over-top', 'drag-over-bottom');
}

function onDrop(e) {
  if (!dragKey) return;
  const row = e.target.closest?.('[data-row].draggable');
  if (!row || row.dataset.key === dragKey) return;
  e.preventDefault();
  const rect = row.getBoundingClientRect();
  const after = e.clientY > rect.top + rect.height / 2;
  const from = dragKey;
  dragKey = null;
  reorderKey(from, row.dataset.key, after);
}

function onDragEnd() {
  dragKey = null;
  clearDragMarks();
  $$('.tr.dragging', contentEl).forEach((el) => el.classList.remove('dragging'));
}

function reorderKey(fromKey, toKey, after) {
  const full = manualSortedLibrary().map((t) => t.key);
  const from = full.indexOf(fromKey);
  if (from < 0 || fromKey === toKey) return;
  full.splice(from, 1);
  const to = full.indexOf(toKey);
  if (to < 0) return;
  full.splice(after ? to + 1 : to, 0, fromKey);
  saveOrder(full);
}

function moveTrack(key, dir) {
  const full = manualSortedLibrary().map((t) => t.key);
  const i = full.indexOf(key);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= full.length) return;
  [full[i], full[j]] = [full[j], full[i]];
  saveOrder(full);
}

// ---------- genre origin + suggestions ----------
async function fetchInsights(t) {
  if (insightsCache.has(t.key)) return insightsCache.get(t.key);
  const res = await safe('track_insights', { track: t });
  if (!res.ok) throw new Error(res.error);
  insightsCache.set(t.key, res.value);
  return res.value;
}

function suggestionHtml(ins, rep, d) {
  const groups = [];
  const related = ins.related || [];
  if (related.length) {
    groups.push(`<div class="suggest-group">
      <div class="field-label">Géneros similares</div>
      <div class="chips">${related.slice(0, 10).map((g) => `<button class="chip" data-suggest-genre="${esc(g.id)}" title="${esc(g.family || '')}">${esc(g.name)}</button>`).join('')}</div>
    </div>`);
  }
  if ((ins.similarArtists || []).length) {
    groups.push(`<div class="suggest-group">
      <div class="field-label">Artistas similares</div>
      <div class="chips">${ins.similarArtists.slice(0, 10).map((a) => `<button class="chip" data-suggest-artist="${esc(a)}" title="Buscar en YouTube">${esc(a)}</button>`).join('')}</div>
    </div>`);
  }
  const artistName = d.type === 'artist' ? d.name : d.artist || rep.artist || '';
  let albums = ins.artistAlbums || [];
  if (d.type === 'album') albums = albums.filter((a) => norm(a.name) !== norm(d.name));
  if (albums.length && artistName) {
    groups.push(`<div class="suggest-group">
      <div class="field-label">${d.type === 'artist' ? `Álbumes de ${esc(artistName)}` : `Otros álbumes de ${esc(artistName)}`}</div>
      <div class="chips">${albums.slice(0, 10).map((a) => `<button class="chip" data-suggest-album="${esc(a.name)}" data-suggest-album-artist="${esc(artistName)}" title="${a.count} pista${a.count === 1 ? '' : 's'} en tu biblioteca">${esc(a.name)} <span class="muted">· ${a.count}</span></button>`).join('')}</div>
    </div>`);
  }
  if (!groups.length) return '';
  return `<div class="card suggest-strip">${groups.join('')}</div>`;
}

async function updateSuggestions(base) {
  const box = $('#lib-suggest');
  if (!box) return;
  const my = ++suggestToken;
  if (!drill || !base.length) { box.innerHTML = ''; return; }
  const rep = base[0];
  let ins = suggestCache.get(rep.key);
  if (!ins) {
    try {
      ins = await fetchInsights(rep);
      suggestCache.set(rep.key, ins);
    } catch { if (my === suggestToken) box.innerHTML = ''; return; }
  }
  if (my !== suggestToken || !box.isConnected) return;
  box.innerHTML = suggestionHtml(ins, rep, drill);
}

function onSuggestClick(e) {
  const g = e.target.closest('[data-suggest-genre]');
  if (g) { ctx.navigate('discover', { genreId: g.dataset.suggestGenre }); return; }
  const a = e.target.closest('[data-suggest-artist]');
  if (a) { ctx.navigate('search', { youtube: true, query: a.dataset.suggestArtist }); return; }
  const al = e.target.closest('[data-suggest-album]');
  if (al) {
    drill = { type: 'album', name: al.dataset.suggestAlbum, artist: al.dataset.suggestAlbumArtist || '' };
    renderContent();
  }
}

function onContentDblClick(e) {
  if (e.target.closest('input, button')) return;
  const row = e.target.closest('[data-row]');
  const list = contentEl._list;
  if (!row || !list) return;
  player.playQueue(sortTracks(list), Number(row.dataset.row), true);
}

function onContentChange(e) {
  const list = contentEl._list;
  if (!list) return;
  if (e.target.matches('[data-sel-all]')) {
    const checked = e.target.checked;
    const shown = list.slice(0, limit);
    if (checked) shown.forEach((t) => selected.add(t.key));
    else shown.forEach((t) => selected.delete(t.key));
    renderContent();
    return;
  }
  const sel = e.target.closest('[data-sel]');
  if (sel) {
    const t = list[Number(sel.dataset.sel)];
    if (!t) return;
    if (sel.checked) selected.add(t.key); else selected.delete(t.key);
    renderSelbar();
  }
}

function selectedTracks() {
  return state.library.filter((t) => selected.has(t.key));
}

function renderSelbar() {
  if (!selbarEl) return;
  const n = selected.size;
  if (!n) { selbarEl.innerHTML = ''; return; }
  const hasLocal = state.library.some((t) => selected.has(t.key) && t.source === 'local' && t.path);
  selbarEl.innerHTML = `
    <div class="selbar">
      <strong>${n} seleccionada${n === 1 ? '' : 's'}</strong>
      <button class="btn sm primary" data-bact="play">${icon('play')} Reproducir</button>
      <button class="btn sm" data-bact="queue">${icon('plus')} A la cola</button>
      <button class="btn sm" data-bact="fav">${icon('heart')} Favorito</button>
      <button class="btn sm" data-bact="playlist">${icon('playlist')} A lista</button>
      <button class="btn sm" data-bact="tags">${icon('edit')} Etiquetas</button>
      <button class="btn sm danger" data-bact="remove">${icon('library')} Quitar de biblioteca</button>
      ${hasLocal ? `<button class="btn sm danger" data-bact="delete">${icon('trash')} Eliminar archivos</button>` : ''}
      <span class="spacer" style="flex:1"></span>
      <button class="btn sm ghost" data-bact="clear">Quitar selección</button>
    </div>`;
}

async function onSelbarClick(e) {
  const b = e.target.closest('[data-bact]');
  if (!b) return;
  const act = b.dataset.bact;
  const tracks = selectedTracks();
  if (act === 'clear') { selected.clear(); renderContent(); return; }
  if (!tracks.length) { toast('Esas pistas ya no están en la biblioteca'); selected.clear(); renderContent(); return; }
  if (act === 'play') {
    const all = sortTracks(filteredLibrary());
    const first = all.findIndex((t) => selected.has(t.key));
    player.playQueue(all, first >= 0 ? first : 0, true);
  } else if (act === 'queue') {
    player.enqueue(tracks);
  } else if (act === 'fav') {
    let added = 0;
    for (const t of tracks) {
      if (!isFavorite(t.key)) {
        const res = await safe('toggle_favorite', { track: t });
        if (res.ok && res.value) added++;
      }
    }
    const favRes = await safe('get_favorites');
    if (favRes.ok) { state.favorites = favRes.value; refreshFavSet(); bus.emit('favorites'); }
    toast(added ? `${added} añadidas a favoritos` : 'Ya estaban en favoritos', 'ok');
  } else if (act === 'playlist') {
    await pickPlaylistAndAdd(tracks);
  } else if (act === 'tags') {
    openTagEditor(tracks);
  } else if (act === 'remove') {
    await removeFromLibrary(tracks);
  } else if (act === 'delete') {
    await deleteFiles(tracks);
  }
}

async function removeFromLibrary(tracks) {
  const keys = tracks.map((t) => t.key);
  if (!keys.length) return;
  const res = await safe('remove_library_tracks', { keys });
  if (!res.ok) { toast(res.error, 'error', 5000); return; }
  const removed = Number(res.value) || 0;
  selected.clear();
  toast(`${removed} pista${removed === 1 ? '' : 's'} quitada${removed === 1 ? '' : 's'} de la biblioteca (archivos conservados)`, 'ok', 4200);
  await reloadLibrary();
}

async function deleteFiles(tracks) {
  const local = tracks.filter((t) => t.source === 'local' && t.path);
  if (!local.length) { toast('Solo se pueden eliminar archivos locales del disco', 'error'); return; }
  const n = local.length;
  const ok = await confirmDialog(
    'Eliminar archivos del disco',
    `Se eliminarán definitivamente ${n} archivo${n === 1 ? '' : 's'} de audio del disco y se quitará${n === 1 ? '' : 'n'} de la biblioteca. Esta acción no se puede deshacer.`,
    'Eliminar del disco',
  );
  if (!ok) return;
  const res = await safe('delete_library_files', { keys: local.map((t) => t.key) });
  if (!res.ok) { toast(res.error, 'error', 5000); return; }
  const { removed = 0, errors = [] } = res.value || {};
  if (errors.length) {
    console.warn('delete errors', errors);
    toast(`${removed} eliminado${removed === 1 ? '' : 's'} · ${errors.length} error${errors.length === 1 ? '' : 'es'}: ${errors[0]}`, 'error', 6000);
  } else {
    toast(`${removed} archivo${removed === 1 ? '' : 's'} eliminado${removed === 1 ? '' : 's'} del disco`, 'ok', 4200);
  }
  selected.clear();
  await reloadLibrary();
}

function openRowMenu(t) {
  const isLocal = t.source === 'local' && !!t.path;
  const canMove = sort === 'manual' && mode === 'list' && !drill;
  const fav = isFavorite(t.key);
  const body = document.createElement('div');
  body.className = 'col';
  body.innerHTML = `
    <div class="menu-head">
      <div class="tr-title" style="font-weight:650">${esc(t.title || 'Sin título')}</div>
      <div class="hint ellipsis">${esc(t.artist || (t.source === 'youtube' ? 'YouTube' : 'Artista desconocido'))}${t.album ? ` · ${esc(t.album)}` : ''}${t.genre ? ` · ${esc(t.genre)}` : ''}</div>
    </div>
    <div class="menu-list">
      <button class="menu-item" data-m="play">${icon('play')} Reproducir</button>
      <button class="menu-item" data-m="queue">${icon('plus')} Añadir a la cola</button>
      <button class="menu-item" data-m="playlist">${icon('playlist')} Añadir a lista</button>
      <button class="menu-item" data-m="fav">${icon(fav ? 'heartFill' : 'heart')} ${fav ? 'Quitar de favoritos' : 'Añadir a favoritos'}</button>
      <button class="menu-item" data-m="insights">${icon('spark')} Género y sugerencias</button>
      ${isLocal ? `<button class="menu-item" data-m="tags">${icon('edit')} Editar etiquetas</button>` : ''}
      ${canMove ? `<button class="menu-item" data-m="up">${icon('arrowUp')} Subir</button><button class="menu-item" data-m="down">${icon('arrowDown')} Bajar</button>` : ''}
      <div class="menu-sep"></div>
      <button class="menu-item danger" data-m="remove">${icon('library')} Quitar de la biblioteca</button>
      ${isLocal ? `<button class="menu-item danger" data-m="delete">${icon('trash')} Eliminar archivo del disco</button>` : ''}
    </div>`;
  const modal = openModal({ title: 'Opciones de la pista', body, actions: [{ label: 'Cerrar' }] });
  body.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-m]');
    if (!b) return;
    const m = b.dataset.m;
    modal.close();
    if (m === 'play') {
      const all = sortTracks(filteredLibrary());
      const i = all.findIndex((x) => x.key === t.key);
      player.playQueue(all, i >= 0 ? i : 0, true);
    } else if (m === 'queue') player.enqueue([t]);
    else if (m === 'playlist') await pickPlaylistAndAdd([t]);
    else if (m === 'fav') await toggleFavorite(t);
    else if (m === 'tags') openTagEditor([t]);
    else if (m === 'insights') openInsights(t);
    else if (m === 'up') moveTrack(t.key, -1);
    else if (m === 'down') moveTrack(t.key, 1);
    else if (m === 'remove') await removeFromLibrary([t]);
    else if (m === 'delete') await deleteFiles([t]);
  });
}

function openInsights(t) {
  const body = document.createElement('div');
  body.className = 'col';
  body.innerHTML = `<div class="empty small"><span class="spinner"></span><span>Analizando género y sugerencias…</span></div>`;
  const modal = openModal({ title: 'Género y sugerencias', body, wide: true, actions: [{ label: 'Cerrar' }] });
  const sourceLabel = { tag: 'etiqueta del archivo', artist: 'artista', inferred: 'detectado por título' };
  let currentIns = null;
  const renderBody = (ins) => {
    if (!modal.modal.isConnected) return;
    currentIns = ins;
    const genres = ins.genres || [];
    const related = ins.related || [];
    const albums = ins.artistAlbums || [];
    const similarArtists = ins.similarArtists || [];
    const sameArtist = ins.sameArtist || [];
    const similarTracks = ins.similarTracks || [];
    const genreChips = genres.map((g) => `<span class="ins-genre"><button class="chip" data-ins-genre="${esc(g.id)}" title="${esc(g.family || '')}">${esc(g.name)}</button><span class="hint">${esc(sourceLabel[g.source] || g.source)}</span></span>`).join('');
    const relatedChips = related.map((g) => `<button class="chip" data-ins-genre="${esc(g.id)}" title="${esc(g.family || '')}">${esc(g.name)}</button>`).join('');
    const albumChips = albums.map((a) => `<button class="chip" data-ins-album="${esc(a.name)}" data-ins-artist="${esc(t.artist || '')}" title="${a.count} pista${a.count === 1 ? '' : 's'} en tu biblioteca">${esc(a.name)} <span class="muted">· ${a.count}</span></button>`).join('');
    const artistChips = similarArtists.map((a) => `<button class="chip" data-ins-artist="${esc(a)}" title="Buscar en YouTube">${esc(a)}</button>`).join('');
    const listHtml = (title, list, name) => !list.length ? '' : `
      <div class="ins-section">
        <div class="field-label">${esc(title)}</div>
        <div class="ins-list" data-ins-list="${name}">
          ${list.map((x, i) => trackRow(x, i, { actions: ['play', 'queue', 'fav'], showAlbum: true, showGenre: false, playingKey: currentTrack()?.key })).join('')}
        </div>
      </div>`;
    body.innerHTML = `
      <div class="menu-head">
        <div class="tr-title" style="font-weight:650">${esc(t.title || 'Sin título')}</div>
        <div class="hint ellipsis">${esc(t.artist || 'Artista desconocido')}${t.album ? ` · ${esc(t.album)}` : ''}${t.genre ? ` · ${esc(t.genre)}` : ''}</div>
      </div>
      <div class="ins-section">
        <div class="field-label">¿De qué género viene?</div>
        ${genres.length
          ? `<div class="ins-genres">${genreChips}</div>`
          : `<p class="hint">No se detectó género para esta pista. Edita sus etiquetas o añade el género para mejorar las sugerencias.</p>`}
      </div>
      ${relatedChips ? `<div class="ins-section"><div class="field-label">Géneros similares</div><div class="chips">${relatedChips}</div></div>` : ''}
      ${albumChips ? `<div class="ins-section"><div class="field-label">Álbumes de ${esc(t.artist || 'este artista')}</div><div class="chips">${albumChips}</div></div>` : ''}
      ${artistChips ? `<div class="ins-section"><div class="field-label">Artistas similares</div><div class="chips">${artistChips}</div></div>` : ''}
      ${listHtml(`Más de ${t.artist || 'este artista'}`, sameArtist, 'same')}
      ${listHtml('Pistas similares en tu biblioteca', similarTracks, 'similar')}
      ${!genres.length && !related.length && !sameArtist.length && !similarTracks.length && !albums.length ? `<p class="hint">Añade más música o etiqueta géneros para recibir sugerencias.</p>` : ''}`;
    hydrateCovers(body);
  };
  body.addEventListener('click', async (e) => {
    const g = e.target.closest('[data-ins-genre]');
    if (g) { modal.close(); ctx.navigate('discover', { genreId: g.dataset.insGenre }); return; }
    const al = e.target.closest('[data-ins-album]');
    if (al) {
      modal.close();
      drill = { type: 'album', name: al.dataset.insAlbum, artist: al.dataset.insArtist || t.artist || '' };
      renderContent();
      return;
    }
    const a = e.target.closest('[data-ins-artist]');
    if (a) { modal.close(); ctx.navigate('search', { youtube: true, query: a.dataset.insArtist }); return; }
    const row = e.target.closest('[data-row]');
    if (!row) return;
    const listBox = row.closest('[data-ins-list]');
    const list = listBox?.dataset.insList === 'same' ? currentIns?.sameArtist : currentIns?.similarTracks;
    if (!list) return;
    const i = Number(row.dataset.row);
    const x = list[i];
    if (!x) return;
    const actBtn = e.target.closest('[data-act]');
    if (actBtn) {
      const act = actBtn.dataset.act;
      if (act === 'play') player.playQueue(list, i, true);
      else if (act === 'queue') player.enqueue([x]);
      else if (act === 'fav') {
        const fav = await toggleFavorite(x);
        actBtn.classList.toggle('active', !!fav);
        actBtn.innerHTML = icon(fav ? 'heartFill' : 'heart');
      }
      return;
    }
    if (e.target.closest('button, input, a')) return;
    player.playQueue(list, i, true);
  });
  fetchInsights(t).then((ins) => {
    if (modal.modal.isConnected) renderBody(ins);
  }).catch((e) => {
    if (!modal.modal.isConnected) return;
    body.innerHTML = `<p class="hint">${esc(String(e?.message || e))}</p>`;
  });
}

function commonValue(tracks, field) {
  const vals = new Set(tracks.map((t) => t[field] || ''));
  return vals.size === 1 ? [...vals][0] : '';
}

function openTagEditor(tracks) {
  const local = tracks.filter((t) => t.source === 'local' && t.path);
  if (!local.length) { toast('Solo se pueden editar etiquetas de archivos locales', 'error'); return; }
  const body = document.createElement('div');
  body.className = 'col';
  const fields = [
    ['title', 'Título'], ['artist', 'Artista'], ['album', 'Álbum'], ['genre', 'Género'],
  ];
  body.innerHTML = `
    <p class="hint">Editando ${local.length} archivo${local.length === 1 ? '' : 's'}${local.length !== tracks.length ? ` (${tracks.length - local.length} de YouTube omitidos)` : ''}. Los campos vacíos dejan el valor original de cada archivo.</p>
    ${fields.map(([f, label]) => `<div class="field"><label>${label}</label><input class="input" data-tag="${f}" value="${esc(commonValue(local, f))}" placeholder="(mantener el actual)"></div>`).join('')}
    <p class="hint">Los cambios se escriben directamente en los archivos. Si eliges varias pistas, el valor que escribas se aplicará a todas.</p>`;
  openModal({
    title: 'Editar etiquetas',
    body,
    actions: [
      { label: 'Cancelar' },
      {
        label: 'Guardar etiquetas',
        primary: true,
        onClick: async () => {
          const patch = {};
          for (const [f] of fields) {
            const v = body.querySelector(`[data-tag="${f}"]`).value.trim();
            if (v) patch[f] = v;
          }
          if (!Object.keys(patch).length) { toast('No hay cambios que guardar', 'error'); return false; }
          const paths = local.map((t) => t.path);
          const res = await safe('update_tags', { paths, patch });
          if (!res.ok) { toast(res.error, 'error', 5000); return false; }
          toast(`${res.value.updated} archivo${res.value.updated === 1 ? '' : 's'} actualizado${res.value.updated === 1 ? '' : 's'}${res.value.errors?.length ? ` · ${res.value.errors.length} errores` : ''}`, res.value.errors?.length ? 'error' : 'ok', 4600);
          if (res.value.errors?.length) console.warn('tag errors', res.value.errors);
          selected.clear();
          await reloadLibrary();
          return true;
        },
      },
    ],
  });
}
