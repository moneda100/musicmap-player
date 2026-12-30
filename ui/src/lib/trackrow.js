// Shared track row markup. Views handle [data-act] clicks with their own list index.
import { esc, fmtTime, icon, initials } from './util.js';
import { isFavorite, isPlayed } from './store.js';

export function playmarkHtml(played) {
  return `<span class="playmark ${played ? 'on' : 'off'}" title="${played ? 'Ya escuchada' : 'Sin escuchar'}" aria-label="${played ? 'Ya escuchada' : 'Sin escuchar'}">${played ? icon('check') : ''}</span>`;
}

export function trackRow(t, i, opts = {}) {
  const {
    selectable = false, checked = false, playingKey = null, coverKey = null,
    extra = '', showAlbum = true, showGenre = true, num = null, actions = ['play', 'queue', 'fav'],
    draggable = false,
  } = opts;
  const fav = isFavorite(t.key);
  const played = isPlayed(t.key);
  const isYt = t.source === 'youtube';
  const sub = [t.artist || (isYt ? 'YouTube' : 'Artista desconocido')].filter(Boolean).join(' · ');
  const cover = isYt
    ? `<img class="cover" src="${esc(t.cover_url || '')}" data-cover="${esc(t.key)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.visibility='hidden'">`
    : `<span class="cover ph" data-cover="${esc(t.key)}" aria-hidden="true">${initials(t.title)}</span>`;
  let acts = '';
  if (actions.includes('play')) acts += `<button class="btn icon ghost sm" data-act="play" data-i="${i}" title="Reproducir" aria-label="Reproducir">${icon('play')}</button>`;
  if (actions.includes('queue')) acts += `<button class="btn icon ghost sm" data-act="queue" data-i="${i}" title="Añadir a la cola" aria-label="Añadir a la cola">${icon('plus')}</button>`;
  if (actions.includes('fav')) acts += `<button class="btn icon ghost sm ${fav ? 'active' : ''}" data-act="fav" data-i="${i}" title="${fav ? 'Quitar de favoritos' : 'Añadir a favoritos'}" aria-label="Favorito">${icon(fav ? 'heartFill' : 'heart')}</button>`;
  if (actions.includes('more')) acts += `<button class="btn icon ghost sm" data-act="more" data-i="${i}" title="Más opciones" aria-label="Más opciones">${icon('more')}</button>`;
  if (actions.includes('download')) acts += `<button class="btn icon ghost sm" data-act="download" data-i="${i}" title="Descargar" aria-label="Descargar">${icon('download')}</button>`;
  if (actions.includes('remove')) acts += `<button class="btn icon ghost sm" data-act="remove" data-i="${i}" title="Quitar" aria-label="Quitar">${icon('x')}</button>`;
  if (actions.includes('up')) acts += `<button class="btn icon ghost sm" data-act="up" data-i="${i}" title="Subir" aria-label="Subir">${icon('up')}</button>`;
  if (actions.includes('down')) acts += `<button class="btn icon ghost sm" data-act="down" data-i="${i}" title="Bajar" aria-label="Bajar">${icon('down')}</button>`;
  acts += extra;
  return `
    <div class="tr cols-${4 + (showAlbum ? 1 : 0) + (showGenre ? 1 : 0)} ${playingKey === t.key ? 'playing' : ''} ${played ? 'played' : 'unplayed'} ${draggable ? 'draggable' : ''}" ${draggable ? 'draggable="true"' : ''} data-row="${i}" data-key="${esc(t.key)}">
      ${selectable ? `<input type="checkbox" data-sel="${i}" ${checked ? 'checked' : ''} aria-label="Seleccionar">` : `<span class="tr-num">${num ?? i + 1}</span>`}
      ${cover}
      <div class="grow" style="min-width:0">
        <div class="tr-title ellipsis">${playmarkHtml(played)}<span class="ellipsis">${esc(t.title || 'Sin título')}</span></div>
        <div class="tr-sub ellipsis">${esc(sub)}</div>
      </div>
      ${showAlbum ? `<div class="tr-sub ellipsis col-album">${esc(t.album || '—')}</div>` : ''}
      ${showGenre ? `<div class="tr-sub ellipsis col-genre">${esc(t.genre || (isYt ? 'YouTube' : '—'))}</div>` : ''}
      <div class="tr-actions"><span class="tr-dur" style="align-self:center;margin-right:4px">${fmtTime(t.duration)}</span>${acts}</div>
    </div>`;
}

/** Update every visible row for a track key once it starts playing. */
export function markPlayedRows(key) {
  if (!key) return;
  for (const row of document.querySelectorAll('.tr.played, .tr.unplayed')) {
    if (row.dataset.key !== key) continue;
    row.classList.add('played');
    row.classList.remove('unplayed');
    const mark = row.querySelector('.playmark');
    if (mark) {
      mark.classList.add('on');
      mark.classList.remove('off');
      mark.title = 'Ya escuchada';
      mark.setAttribute('aria-label', 'Ya escuchada');
      mark.innerHTML = icon('check');
    }
  }
}

export function trackHead(selectable = false, showAlbum = true, showGenre = true) {
  return `<div class="tr-grid-head cols-${4 + (showAlbum ? 1 : 0) + (showGenre ? 1 : 0)}">
    <span>${selectable ? '<input type="checkbox" data-sel-all aria-label="Seleccionar todo">' : '#'}</span>
    <span></span><span>Título</span>
    ${showAlbum ? '<span class="col-album">Álbum</span>' : ''}
    ${showGenre ? '<span class="col-genre">Género</span>' : ''}
    <span class="r">Duración</span>
  </div>`;
}
