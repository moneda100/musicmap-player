// Favorites, History, Playlists and Downloads views.
import { call, safe } from '../lib/api.js';
import { state, bus, player, refreshFavorites, refreshHistory, refreshPlaylists, toggleFavorite, currentTrack } from '../lib/store.js';
import { hydrateCovers } from '../lib/covers.js';
import { trackRow, trackHead } from '../lib/trackrow.js';
import { esc, icon, fmtTime, fmtDate, fmtDateTime, toast, openModal, confirmDialog, promptDialog, $, $$ } from '../lib/util.js';

const header = (title, sub, actions = '') => `
  <div class="view-header">
    <div><div class="view-title">${esc(title)}</div><div class="view-sub">${sub}</div></div>
    <span class="spacer"></span>${actions}
  </div>`;

const empty = (ico, title, text, extra = '') => `
  <div class="empty"><div class="big">${icon(ico)}</div><h4>${esc(title)}</h4><p class="small" style="max-width:440px">${text}</p>${extra}</div>`;

// ================================ FAVORITES ================================
export function mountFavorites(root, ctx) {
  root.innerHTML = header('Favoritos', 'Las canciones que has marcado con el corazón.', `
    <button class="btn" id="fav-queue">${icon('plus')} A la cola</button>
    <button class="btn primary" id="fav-play">${icon('play')} Reproducir todo</button>`) + `<div id="fav-list"></div>`;
  const listEl = $('#fav-list');
  const render = () => {
    const favs = state.favorites;
    $('#fav-sub') && ($('#fav-sub').textContent = '');
    const sub = root.querySelector('.view-sub');
    if (sub) sub.textContent = `${favs.length} canción${favs.length === 1 ? '' : 'es'} guardada${favs.length === 1 ? '' : 's'}.`;
    if (!favs.length) {
      listEl.innerHTML = empty('heart', 'Aún no tienes favoritos', 'Pulsa el corazón en cualquier pista para guardarla aquí.', `<button class="btn primary" id="fav-go">${icon('compass')} Ir a Descubrir</button>`);
      $('#fav-go')?.addEventListener('click', () => ctx.navigate('discover'));
      return;
    }
    const cur = currentTrack();
    listEl.innerHTML = `<div class="card" style="padding:8px 6px">${trackHead(false, true, true)}${favs.map((t, i) => trackRow(t, i, { playingKey: cur?.key, actions: ['play', 'queue', 'fav'] })).join('')}</div>`;
    hydrateCovers(listEl);
  };
  const onClick = async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const i = Number(b.dataset.i);
    const list = state.favorites;
    const t = list[i];
    if (!t) return;
    if (b.dataset.act === 'play') player.playQueue(list, i, true);
    else if (b.dataset.act === 'queue') player.enqueue([t]);
    else if (b.dataset.act === 'fav') {
      await toggleFavorite(t);
    }
  };
  listEl.addEventListener('click', onClick);
  root.querySelector('#fav-play').addEventListener('click', () => { if (state.favorites.length) player.playQueue(state.favorites, 0, true); });
  root.querySelector('#fav-queue').addEventListener('click', () => { if (state.favorites.length) player.enqueue(state.favorites); });
  const unsub = bus.on('favorites', render);
  refreshFavorites();
  render();
  return () => unsub();
}

// ================================ HISTORY ================================
export function mountHistory(root, ctx) {
  root.innerHTML = header('Historial', 'Lo que has escuchado recientemente.', `
    <button class="btn" id="hist-queue">${icon('plus')} A la cola</button>
    <button class="btn" id="hist-clear">${icon('trash')} Limpiar</button>
    <button class="btn primary" id="hist-play">${icon('play')} Reproducir todo</button>`) + `<div id="hist-list"></div>`;
  const listEl = $('#hist-list');
  const render = () => {
    const hist = state.history;
    const sub = root.querySelector('.view-sub');
    if (sub) sub.textContent = hist.length ? `${hist.length} reproducción${hist.length === 1 ? '' : 'es'} reciente${hist.length === 1 ? '' : 's'}.` : 'Sin reproducciones todavía.';
    if (!hist.length) {
      listEl.innerHTML = empty('history', 'Tu historial está vacío', 'Cada pista que suene aparecerá aquí.');
      return;
    }
    const rows = [];
    let lastDay = '';
    hist.forEach((h, i) => {
      const d = new Date(h.playedAt * 1000);
      const dayKey = d.toDateString();
      if (dayKey !== lastDay) {
        lastDay = dayKey;
        const today = new Date().toDateString();
        const yest = new Date(Date.now() - 86400000).toDateString();
        const label = dayKey === today ? 'Hoy' : dayKey === yest ? 'Ayer' : d.toLocaleDateString('es', { weekday: 'long', day: 'numeric', month: 'long' });
        rows.push(`<div class="field-label" style="margin:14px 8px 6px">${esc(label)}</div>`);
      }
      rows.push(`<div class="row" style="gap:4px" data-hist-row="${i}">
        <span class="muted tiny" style="width:44px;text-align:right;flex:none" title="${esc(fmtDateTime(h.playedAt))}">${esc(d.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' }))}</span>
        <div class="grow" style="min-width:0">${trackRow(h, i, { actions: ['play', 'queue', 'fav', 'remove'], num: '' })}</div>
      </div>`);
    });
    listEl.innerHTML = rows.join('');
    hydrateCovers(listEl);
  };
  const onClick = async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const i = Number(b.dataset.i);
    const h = state.history[i];
    if (!h) return;
    const tracks = state.history.map((x) => x);
    if (b.dataset.act === 'play') player.playQueue(tracks, i, true);
    else if (b.dataset.act === 'queue') player.enqueue([h]);
    else if (b.dataset.act === 'fav') await toggleFavorite(h);
    else if (b.dataset.act === 'remove') {
      const res = await safe('remove_history', { id: h.historyId });
      if (!res.ok) toast(res.error, 'error');
      refreshHistory();
    }
  };
  listEl.addEventListener('click', onClick);
  root.querySelector('#hist-play').addEventListener('click', () => { if (state.history.length) player.playQueue(state.history.map((x) => x), 0, true); });
  root.querySelector('#hist-queue').addEventListener('click', () => { if (state.history.length) player.enqueue(state.history.map((x) => x)); });
  root.querySelector('#hist-clear').addEventListener('click', async () => {
    if (!state.history.length) return;
    if (!(await confirmDialog('Limpiar historial', 'Se borrarán todas las reproducciones del historial. Esta acción no se puede deshacer.', 'Limpiar'))) return;
    const res = await safe('clear_history');
    if (res.ok) { toast('Historial limpio', 'ok'); refreshHistory(); } else toast(res.error, 'error');
  });
  const unsub = bus.on('history', render);
  refreshHistory();
  render();
  return () => unsub();
}

// ================================ PLAYLISTS ================================
let currentPlaylistId = null;
let playlistTracks = [];

export function mountPlaylists(root, ctx) {
  currentPlaylistId = ctx.params?.id || currentPlaylistId;
  root.innerHTML = header('Listas de reproducción', 'Crea listas, importa M3U y exporta a M3U o JSON.', `
    <button class="btn" id="pl-import">${icon('folder')} Importar M3U</button>
    <button class="btn primary" id="pl-new">${icon('plus')} Nueva lista</button>`) + `
    <div style="display:grid;grid-template-columns:260px minmax(0,1fr);gap:16px;align-items:start" id="pl-grid">
      <div class="card card-pad" style="padding:10px">
        <div class="field-label" style="padding:4px 8px 8px">Tus listas</div>
        <div id="pl-list" class="col" style="gap:2px"></div>
      </div>
      <div id="pl-detail" class="card card-pad"></div>
    </div>`;
  if (window.matchMedia('(max-width: 900px)').matches) {
    $('#pl-grid').style.gridTemplateColumns = '1fr';
  }
  const listEl = $('#pl-list');
  const detailEl = $('#pl-detail');

  const renderList = () => {
    if (!state.playlists.length) {
      listEl.innerHTML = `<p class="hint" style="padding:8px">No hay listas todavía.</p>`;
      return;
    }
    listEl.innerHTML = state.playlists.map((p) => `
      <button class="nav-item ${p.id === currentPlaylistId ? 'active' : ''}" data-pl="${esc(p.id)}" style="padding:7px 10px">
        <span class="ico">${icon('playlist')}</span><span class="ellipsis">${esc(p.name)}</span>
      </button>`).join('');
  };

  const renderDetail = () => {
    const meta = state.playlists.find((p) => p.id === currentPlaylistId);
    if (!meta) {
      if (state.playlists.length) { currentPlaylistId = state.playlists[0].id; return renderDetail(); }
      detailEl.innerHTML = empty('playlist', 'Sin listas', 'Crea tu primera lista o añade pistas desde la biblioteca con el botón «A lista».', `<button class="btn primary" id="pl-empty-new">${icon('plus')} Nueva lista</button>`);
      $('#pl-empty-new')?.addEventListener('click', newPlaylist);
      return;
    }
    const tracks = playlistTracks;
    const total = tracks.reduce((a, t) => a + (Number(t.duration) || 0), 0);
    const cur = currentTrack();
    detailEl.innerHTML = `
      <div class="row wrap" style="gap:8px;margin-bottom:6px">
        <h2 style="font-size:20px" class="ellipsis">${esc(meta.name)}</h2>
        <span class="badge neutral">${tracks.length} pista${tracks.length === 1 ? '' : 's'} · ${fmtTime(total)}</span>
        <span class="grow"></span>
        <button class="btn icon ghost sm" id="pl-rename" title="Renombrar" aria-label="Renombrar">${icon('edit')}</button>
        <button class="btn icon ghost sm" id="pl-delete" title="Eliminar lista" aria-label="Eliminar lista">${icon('trash')}</button>
      </div>
      <div class="row wrap" style="gap:8px;margin-bottom:12px">
        <button class="btn primary" id="pl-play" ${tracks.length ? '' : 'disabled'}>${icon('play')} Reproducir</button>
        <button class="btn" id="pl-queue" ${tracks.length ? '' : 'disabled'}>${icon('plus')} A la cola</button>
        <button class="btn" id="pl-export-m3u" ${tracks.length ? '' : 'disabled'}>${icon('download')} Exportar M3U</button>
        <button class="btn" id="pl-export-json" ${tracks.length ? '' : 'disabled'}>${icon('download')} Exportar JSON</button>
      </div>
      ${tracks.length
        ? `<div>${trackHead(false, true, true)}${tracks.map((t, i) => trackRow(t, i, { playingKey: cur?.key, actions: ['play', 'queue', 'up', 'down', 'remove'] })).join('')}</div>`
        : empty('playlist', 'Lista vacía', 'Añade pistas desde la biblioteca, la búsqueda o el mapa de géneros.')}`;
    hydrateCovers(detailEl);
  };

  const loadPlaylist = async (id) => {
    currentPlaylistId = id;
    renderList();
    if (!id) { playlistTracks = []; renderDetail(); return; }
    const res = await safe('get_playlist_tracks', { id });
    if (res.ok) playlistTracks = res.value || [];
    else { playlistTracks = []; toast(res.error, 'error'); }
    renderDetail();
  };

  const refresh = async () => {
    await refreshPlaylists();
    if (!state.playlists.some((p) => p.id === currentPlaylistId)) {
      currentPlaylistId = state.playlists[0]?.id || null;
    }
    renderList();
    if (currentPlaylistId) await loadPlaylist(currentPlaylistId);
    else { playlistTracks = []; renderList(); renderDetail(); }
  };

  async function newPlaylist() {
    const name = await promptDialog('Nueva lista', 'Nombre de la lista', '', 'Mis favoritas de siempre');
    if (!name) return;
    const res = await safe('create_playlist', { name });
    if (!res.ok) { toast(res.error, 'error'); return; }
    currentPlaylistId = res.value.id;
    toast(`Lista "${name}" creada`, 'ok');
    await refreshPlaylists();
    await loadPlaylist(currentPlaylistId);
    renderList();
    bus.emit('playlists-changed');
  }

  listEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-pl]');
    if (b) loadPlaylist(b.dataset.pl);
  });

  detailEl.addEventListener('click', async (e) => {
    const meta = state.playlists.find((p) => p.id === currentPlaylistId);
    if (!meta) return;
    if (e.target.closest('#pl-play')) { if (playlistTracks.length) player.playQueue(playlistTracks, 0, true); return; }
    if (e.target.closest('#pl-queue')) { if (playlistTracks.length) player.enqueue(playlistTracks); return; }
    if (e.target.closest('#pl-rename')) {
      const name = await promptDialog('Renombrar lista', 'Nuevo nombre', meta.name);
      if (!name) return;
      const res = await safe('rename_playlist', { id: meta.id, name });
      if (!res.ok) { toast(res.error, 'error'); return; }
      toast('Lista renombrada', 'ok');
      await refresh();
      bus.emit('playlists-changed');
      return;
    }
    if (e.target.closest('#pl-delete')) {
      if (!(await confirmDialog('Eliminar lista', `Se eliminará la lista "${meta.name}". Las canciones de tu biblioteca no se tocan.`, 'Eliminar'))) return;
      const res = await safe('delete_playlist', { id: meta.id });
      if (!res.ok) { toast(res.error, 'error'); return; }
      currentPlaylistId = null;
      toast('Lista eliminada', 'ok');
      await refresh();
      bus.emit('playlists-changed');
      return;
    }
    const exp = e.target.closest('#pl-export-m3u') || e.target.closest('#pl-export-json');
    if (exp) {
      const format = exp.id === 'pl-export-json' ? 'json' : 'm3u';
      const res = await safe('export_playlist', { id: meta.id, format, path: null, tracks: null });
      if (res.ok) toast(`Exportado a ${res.value}`, 'ok', 4200);
      else if (!/cancel/i.test(res.error)) toast(res.error, 'error');
      return;
    }
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const i = Number(b.dataset.i);
    const t = playlistTracks[i];
    if (!t) return;
    const act = b.dataset.act;
    if (act === 'play') player.playQueue(playlistTracks, i, true);
    else if (act === 'queue') player.enqueue([t]);
    else if (act === 'remove') {
      const res = await safe('remove_from_playlist', { id: meta.id, key: t.key });
      if (!res.ok) toast(res.error, 'error');
      await loadPlaylist(meta.id);
    } else if (act === 'up' || act === 'down') {
      const j = act === 'up' ? i - 1 : i + 1;
      if (j < 0 || j >= playlistTracks.length) return;
      const keys = playlistTracks.map((x) => x.key);
      [keys[i], keys[j]] = [keys[j], keys[i]];
      const res = await safe('reorder_playlist', { id: meta.id, keys });
      if (!res.ok) { toast(res.error, 'error'); return; }
      await loadPlaylist(meta.id);
    }
  });

  root.querySelector('#pl-new').addEventListener('click', newPlaylist);
  root.querySelector('#pl-import').addEventListener('click', async () => {
    const res = await safe('import_m3u', { path: null });
    if (!res.ok) {
      if (!/cancel/i.test(res.error)) toast(res.error, 'error', 5000);
      return;
    }
    currentPlaylistId = res.value.id;
    toast(`Lista "${res.value.name}" importada`, 'ok');
    await refreshPlaylists();
    await loadPlaylist(currentPlaylistId);
    renderList();
    bus.emit('playlists-changed');
  });
  const unsub = bus.on('playlists-changed', async () => {
    // Re-read silently (do not re-emit) so local refreshes never loop.
    const res = await safe('get_playlists');
    if (res.ok) state.playlists = res.value || [];
    if (!state.playlists.some((p) => p.id === currentPlaylistId)) {
      currentPlaylistId = state.playlists[0]?.id || null;
    }
    renderList();
    if (currentPlaylistId) await loadPlaylist(currentPlaylistId);
    else { playlistTracks = []; renderDetail(); }
  });
  refresh();
  return () => unsub();
}

// ================================ DOWNLOADS ================================
export function mountDownloads(root) {
  root.innerHTML = header('Descargas', 'Descargas de YouTube a tu carpeta de música.', `
    <button class="btn" id="dl-go-search">${icon('youtube')} Buscar en YouTube</button>`) + `<div id="dl-list" class="col"></div>`;
  const listEl = $('#dl-list');
  const render = () => {
    const jobs = state.downloads;
    if (!jobs.length) {
      listEl.innerHTML = empty('download', 'No hay descargas', `Busca una canción en la pestaña de YouTube y pulsa el botón de descarga. Se guardarán en <code>${esc(state.config.downloadDir || 'la carpeta de caché')}</code> en formato ${esc((state.config.downloadFormat || 'mp3').toUpperCase())}.`, `<button class="btn primary" id="dl-empty-search">${icon('youtube')} Ir a la búsqueda</button>`);
      $('#dl-empty-search')?.addEventListener('click', () => { document.dispatchEvent(new CustomEvent('mpp-navigate', { detail: { view: 'search', params: { youtube: true } } })); });
      return;
    }
    listEl.innerHTML = jobs.map((j) => {
      const done = j.status === 'done';
      const err = j.status === 'error';
      const pct = Math.max(0, Math.min(100, Number(j.percent) || 0));
      return `<div class="card dl-row" data-job="${esc(j.id)}">
        <span class="cover ph" style="width:42px;height:42px">${icon('youtube')}</span>
        <div class="grow" style="min-width:0">
          <div class="row" style="gap:8px"><strong class="ellipsis">${esc(j.title || j.videoId)}</strong><span class="badge neutral">${esc((j.format || '').toUpperCase())}</span></div>
          ${done
            ? `<div class="hint ellipsis" title="${esc(j.path)}">${esc(j.path)}</div>`
            : err
              ? `<div class="small" style="color:var(--danger)">${esc(j.error || 'Error en la descarga')}</div>`
              : `<div class="row" style="gap:8px;margin-top:4px"><div class="progress-bar"><i style="width:${pct}%"></i></div><span class="tiny muted" style="width:40px;text-align:right">${Math.round(pct)}%</span></div>`}
        </div>
        ${done
          ? `<button class="btn sm" data-dlact="play">${icon('play')} Reproducir</button><button class="btn icon ghost sm" data-dlact="dismiss" title="Quitar de la lista">${icon('x')}</button>`
          : err
            ? `<button class="btn icon ghost sm" data-dlact="dismiss" title="Quitar de la lista">${icon('x')}</button>`
            : `<button class="btn sm danger" data-dlact="cancel">Cancelar</button>`}
      </div>`;
    }).join('');
  };
  listEl.addEventListener('click', async (e) => {
    const row = e.target.closest('[data-job]');
    if (!row) return;
    const job = state.downloads.find((j) => j.id === row.dataset.job);
    if (!job) return;
    const act = e.target.closest('[data-dlact]')?.dataset.dlact;
    if (act === 'cancel') {
      const res = await safe('cancel_download', { id: job.id });
      if (res.ok && res.value) toast('Cancelando descarga…');
      else toast('La descarga ya terminó o no se pudo cancelar');
    } else if (act === 'dismiss') {
      state.downloads = state.downloads.filter((j) => j.id !== job.id);
      render();
    } else if (act === 'play') {
      const res = await safe('add_local_file', { path: job.path });
      if (!res.ok) { toast(res.error, 'error'); return; }
      player.playQueue([res.value], 0, true);
      toast('Añadida a la biblioteca y reproduciendo', 'ok');
      bus.emit('playlists-changed');
      document.dispatchEvent(new CustomEvent('mpp-library-changed'));
    }
  });
  root.querySelector('#dl-go-search').addEventListener('click', () => {
    document.dispatchEvent(new CustomEvent('mpp-navigate', { detail: { view: 'search', params: { youtube: true } } }));
  });
  const unsub = bus.on('downloads', render);
  render();
  return () => unsub();
}
