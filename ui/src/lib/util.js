// Small DOM/formatting helpers shared by all views.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function fmtTime(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}

export function fmtTotal(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return h > 0 ? `${h} h ${m} min` : `${m} min`;
}

export function fmtDate(ts) {
  const d = new Date((Number(ts) || 0) * 1000);
  return d.toLocaleDateString('es', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function fmtDateTime(ts) {
  const d = new Date((Number(ts) || 0) * 1000);
  return d.toLocaleString('es', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export function debounce(fn, ms = 220) {
  let t;
  const wrapped = (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
  wrapped.cancel = () => clearTimeout(t);
  return wrapped;
}

export function initials(text) {
  const words = String(text || '?').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '♪';
  return (words[0][0] + (words[1]?.[0] || '')).toUpperCase();
}

const PATHS = {
  compass: '<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2.1 5-5 2.1 2.1-5z"/>',
  library: '<path d="M4 5v14M8 5v14"/><circle cx="15.5" cy="15.5" r="3.5"/><path d="M19 15.5V5l-3.5.8"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  heart: '<path d="M12 20s-7.5-4.6-7.5-10A4.5 4.5 0 0 1 12 7a4.5 4.5 0 0 1 7.5 3c0 5.4-7.5 10-7.5 10z"/>',
  heartFill: '<path d="M12 20s-7.5-4.6-7.5-10A4.5 4.5 0 0 1 12 7a4.5 4.5 0 0 1 7.5 3c0 5.4-7.5 10-7.5 10z" fill="currentColor"/>',
  playlist: '<path d="M4 6h11M4 11h11M4 16h7"/><path d="M18 10v8.5"/><circle cx="16" cy="18.5" r="2"/>',
  history: '<path d="M4 12a8 8 0 1 0 2.3-5.6L4 8.5"/><path d="M4 4v4.5h4.5M12 8v4.5l3 1.8"/>',
  download: '<path d="M12 4v11m0 0-4-4m4 4 4-4M5 19h14"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.1-1.2l2-1.5-2-3.4-2.3.9a7 7 0 0 0-2.1-1.2L14 3h-4l-.5 2.6a7 7 0 0 0-2.1 1.2l-2.3-.9-2 3.4 2 1.5a7 7 0 0 0 0 2.4l-2 1.5 2 3.4 2.3-.9a7 7 0 0 0 2.1 1.2L10 21h4l.5-2.6a7 7 0 0 0 2.1-1.2l2.3.9 2-3.4-2-1.5c.1-.4.1-.8.1-1.2z"/>',
  play: '<path d="M7 4.5v15l12-7.5z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M7 4.5h3.5v15H7zM13.5 4.5H17v15h-3.5z" fill="currentColor" stroke="none"/>',
  next: '<path d="M5 5v14l10-7z" fill="currentColor" stroke="none"/><path d="M18 5v14" stroke-width="2.4"/>',
  prev: '<path d="M19 5v14L9 12z" fill="currentColor" stroke="none"/><path d="M6 5v14" stroke-width="2.4"/>',
  shuffle: '<path d="M4 7h3.5c4.5 0 4.5 10 9 10H20m0 0-3-3m3 3-3 3M4 17h3.5c1.4 0 2.3-1 3.1-2.2M14 8.8C14.7 7.7 15.6 7 17 7h3m0 0-3-3m3 3-3 3"/>',
  repeat: '<path d="M5 11V9a3 3 0 0 1 3-3h11m0 0-3-3m3 3-3 3M19 13v2a3 3 0 0 1-3 3H5m0 0 3 3m-3-3 3-3"/>',
  repeatOne: '<path d="M5 11V9a3 3 0 0 1 3-3h11m0 0-3-3m3 3-3 3M19 13v2a3 3 0 0 1-3 3H5m0 0 3 3m-3-3 3-3"/><path d="M11.5 10.5V14" stroke-width="2"/>',
  volume: '<path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z"/><path d="M15.5 9a4.5 4.5 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11"/>',
  mute: '<path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z"/><path d="m16 9.5 5 5m0-5-5 5"/>',
  queue: '<path d="M4 6h16M4 11h16M4 16h9"/><path d="m17 14 3 2.5-3 2.5z" fill="currentColor"/>',
  lyrics: '<path d="M4 6h16v10H9l-4 3.5V16H4z"/><path d="M8 10h8M8 13h5"/>',
  mini: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><rect x="12" y="12" width="6.5" height="5" rx="1" fill="currentColor" stroke="none"/>',
  min: '<path d="M5 12h14"/>',
  max: '<rect x="5.5" y="5.5" width="13" height="13" rx="1.5"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  trash: '<path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 12.5h9l1-12.5M10 11v5M14 11v5"/>',
  edit: '<path d="M4 20h4l11-11-4-4L4 16zM13.5 6.5l4 4"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  scan: '<path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16M8 12h8"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7"/>',
  music: '<circle cx="8" cy="17" r="3"/><path d="M11 17V5l9-2v12"/><circle cx="17" cy="15" r="3"/>',
  youtube: '<rect x="3" y="6" width="18" height="12" rx="3.5"/><path d="m10.5 9.5 4.5 2.5-4.5 2.5z" fill="currentColor"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10"/>',
  up: '<path d="m6 14 6-6 6 6"/>',
  down: '<path d="m6 10 6 6 6-6"/>',
  arrowUp: '<path d="M12 19V5m0 0-5 5m5-5 5 5"/>',
  arrowDown: '<path d="M12 5v14m0 0-5-5m5 5 5-5"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  spark: '<path d="m12 3 2 5.5L19.5 10 14 12l-2 5.5L10 12 4.5 10 10 8.5z"/>',
  wifi: '<path d="M4 9.5a12 12 0 0 1 16 0M7 13a8 8 0 0 1 10 0M10 16.4a3.5 3.5 0 0 1 4 0"/><circle cx="12" cy="19.5" r="1" fill="currentColor"/>',
  zoomIn: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2M11 8.5v5M8.5 11h5"/>',
  zoomOut: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2M8.5 11h5"/>',
  target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2.5" fill="currentColor"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.6v.2"/>',
  more: '<circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none"/>',
};

export function icon(name, cls = '') {
  return `<svg viewBox="0 0 24 24" class="ic ${cls}" aria-hidden="true">${PATHS[name] || ''}</svg>`;
}

export function toast(message, type = '', ms = 3400) {
  const host = $('#toasts');
  if (!host) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  el.innerHTML = `${type === 'error' ? icon('info') : type === 'ok' ? icon('check') : ''}<span>${esc(message)}</span>`;
  host.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity .2s';
    setTimeout(() => el.remove(), 220);
  }, ms);
}

let openScrims = [];
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && openScrims.length) {
    e.stopPropagation();
    openScrims[openScrims.length - 1]();
  }
});

export function openModal({ title, body, actions = [], wide = false, onClose, className = '' }) {
  const scrim = document.createElement('div');
  scrim.className = 'scrim';
  const modal = document.createElement('div');
  modal.className = `modal card ${wide ? 'wide' : ''} ${className}`;
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.innerHTML = `<h3>${esc(title)}</h3><div class="modal-body"></div><div class="modal-actions"></div>`;
  const bodyEl = $('.modal-body', modal);
  if (typeof body === 'string') bodyEl.innerHTML = body;
  else if (body) bodyEl.appendChild(body);
  const close = () => {
    const i = openScrims.indexOf(close);
    if (i >= 0) openScrims.splice(i, 1);
    scrim.remove();
    onClose?.();
  };
  openScrims.push(close);
  scrim.addEventListener('mousedown', (e) => {
    if (e.target === scrim) close();
  });
  const actionsEl = $('.modal-actions', modal);
  for (const a of actions) {
    const b = document.createElement('button');
    b.className = `btn ${a.primary ? 'primary' : ''} ${a.danger ? 'danger' : ''}`;
    b.textContent = a.label;
    b.addEventListener('click', async () => {
      if (a.onClick) {
        const res = await a.onClick({ close, modal });
        if (res === false) return;
      }
      if (a.close !== false) close();
    });
    actionsEl.appendChild(b);
  }
  scrim.appendChild(modal);
  document.body.appendChild(scrim);
  const first = modal.querySelector('input, select, textarea, button.primary, button');
  first?.focus();
  return { close, modal, bodyEl };
}

export function confirmDialog(title, message, confirmLabel = 'Aceptar') {
  return new Promise((resolve) => {
    let answered = false;
    let modal;
    modal = openModal({
      title,
      body: `<p class="muted">${esc(message)}</p>`,
      actions: [
        { label: 'Cancelar', onClick: () => { answered = true; resolve(false); } },
        { label: confirmLabel, primary: true, onClick: () => { answered = true; resolve(true); } },
      ],
      onClose: () => { if (!answered) resolve(false); },
    });
    return modal;
  });
}

export function promptDialog(title, label, value = '', placeholder = '') {
  return new Promise((resolve) => {
    let answered = false;
    const input = document.createElement('input');
    input.className = 'input';
    input.value = value;
    input.placeholder = placeholder;
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const okBtn = modal?.modal.querySelector('.btn.primary');
        okBtn?.click();
      }
    });
    const wrap = document.createElement('div');
    wrap.className = 'field';
    wrap.innerHTML = `<label>${esc(label)}</label>`;
    wrap.appendChild(input);
    const modal = openModal({
      title,
      body: wrap,
      actions: [
        { label: 'Cancelar', onClick: () => { answered = true; resolve(null); } },
        { label: 'Guardar', primary: true, onClick: () => { answered = true; resolve(input.value.trim()); } },
      ],
      onClose: () => { if (!answered) resolve(null); },
    });
    setTimeout(() => { input.focus(); input.select(); }, 20);
  });
}

// Efficient list rendering: build HTML string and replace container content.
export function setHTML(el, html) {
  if (!el) return;
  el.innerHTML = html;
}

// Checkbox / button icon size helper for inline buttons.
export const btnIcon = (name, title, cls = '') => `<button class="btn icon ghost ${cls}" title="${esc(title)}" aria-label="${esc(title)}">${icon(name)}</button>`;

export function pct(a, b) {
  return b > 0 ? Math.max(0, Math.min(100, (a / b) * 100)) : 0;
}
