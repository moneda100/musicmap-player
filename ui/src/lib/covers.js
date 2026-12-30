// Cover loading + lazy DOM hydration + cheap pre-blurred background.
import { call, safe } from './api.js';
import { state, bus } from './store.js';
import { initials } from './util.js';

const pending = new Map(); // key -> track
let observer = null;

function ensureObserver() {
  if (observer) return observer;
  observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) {
        if (!entry.target.isConnected) observer.unobserve(entry.target);
        continue;
      }
      const el = entry.target;
      observer.unobserve(el);
      const key = el.dataset.cover;
      if (!key) continue;
      const track = pending.get(key);
      pending.delete(key);
      if (track) fillImage(el, track);
    }
  }, { rootMargin: '120px' });
  return observer;
}

export async function getCover(track) {
  if (!track) return null;
  const key = track.key || track.id;
  if (!key) return null;
  // YouTube art is a public static URL; let the webview load it directly.
  if (track.source === 'youtube' && track.cover_url) return track.cover_url;
  if (state.coverCache.has(key)) return state.coverCache.get(key);
  const res = await safe('get_cover', { track });
  if (res.ok && res.value) {
    state.coverCache.set(key, res.value);
    bus.emit('cover', { key, url: res.value });
    return res.value;
  }
  state.coverCache.set(key, null);
  return null;
}

async function fillImage(el, track) {
  const url = track.source === 'youtube' && track.cover_url ? track.cover_url : await getCover(track);
  if (!url) return;
  if (el.tagName === 'IMG') {
    el.src = url;
    el.classList.remove('ph');
  } else {
    el.style.backgroundImage = `url("${url}")`;
    el.style.backgroundSize = 'cover';
    el.style.backgroundPosition = 'center';
    el.dataset.loaded = '1';
    el.textContent = '';
  }
}

/** Hydrate every `[data-cover]` element under root. Elements hold track keys (or "yt:<url>" pseudo keys). */
export function hydrateCovers(root, trackLookup) {
  const io = ensureObserver();
  for (const el of root.querySelectorAll('[data-cover]:not([data-cover-bound])')) {
    el.dataset.coverBound = '1';
    const key = el.dataset.cover;
    if (!key) continue;
    const track = trackLookup ? trackLookup(key, el) : state.trackIndex.get(key);
    if (!track) continue;
    if (track.source === 'youtube' && track.cover_url) {
      if (el.tagName === 'IMG') {
        el.src = track.cover_url;
        el.referrerPolicy = 'no-referrer';
        el.onerror = () => { el.onerror = null; el.src = ''; el.classList.add('ph'); };
      }
      continue;
    }
    if (state.coverCache.has(key)) {
      const url = state.coverCache.get(key);
      if (url) {
        if (el.tagName === 'IMG') el.src = url;
        else {
          el.style.backgroundImage = `url("${url}")`;
          el.style.backgroundSize = 'cover';
          el.style.backgroundPosition = 'center';
          el.dataset.loaded = '1';
          el.textContent = '';
        }
      }
      continue;
    }
    pending.set(key, track);
    io.observe(el);
  }
}

/** Cover element markup: <img> with placeholder styling until loaded. */
export function coverHtml(track, cls = 'cover') {
  const key = track?.key || '';
  const ph = initials(track?.title || '?');
  return `<span class="${cls} cover ph" data-cover="${escapeAttr(key)}" aria-hidden="true">${ph}</span>`;
}

function escapeAttr(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

/**
 * Downscale a cover to 16x16 on a canvas and use that as an upscaled background:
 * a pre-blurred glow with zero runtime CSS blur cost.
 */
export function setBackgroundCover(url) {
  const layer = document.getElementById('bg-cover');
  if (!layer) return;
  if (!url) return;
  const img = new Image();
  img.onload = () => {
    try {
      const c = document.createElement('canvas');
      c.width = 16;
      c.height = 16;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0, 16, 16);
      layer.style.backgroundImage = `url("${c.toDataURL('image/png')}")`;
      layer.classList.add('on');
    } catch {
      layer.style.backgroundImage = `url("${url}")`;
      layer.classList.add('on');
    }
  };
  img.src = url;
}
