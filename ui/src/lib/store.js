// Global app state + tiny event bus. Views subscribe to the topics they care about.
import { call, safe } from './api.js';

export const state = {
  ready: false,
  version: '',
  dataRoot: '',
  attribution: '',
  config: {},
  genres: [],
  library: [],
  libraryCount: 0,
  libraryOrder: [], // manual sort order (track keys, persisted by the backend)
  libraryLoaded: false,
  libraryLoading: null,
  played: new Set(), // track keys played at least once (persisted by the backend)
  favorites: [],
  favSet: new Set(),
  history: [],
  playlists: [],
  tools: { ytdlp: null, ffmpeg: false },
  player: {
    tracks: [], index: null, state: 'stopped', position: 0, duration: 0,
    volume: 70, shuffle: false, repeat: 'none', error: null,
  },
  downloads: [],
  coverCache: new Map(), // key -> data url
  trackIndex: new Map(), // key -> track (library + favorites + playlists loaded)
  currentCover: null,
};

const listeners = new Map();
export const bus = {
  on(topic, fn) {
    if (!listeners.has(topic)) listeners.set(topic, new Set());
    listeners.get(topic).add(fn);
    return () => listeners.get(topic)?.delete(fn);
  },
  emit(topic, payload) {
    for (const fn of listeners.get(topic) || []) {
      try { fn(payload); } catch (e) { console.error('listener', topic, e); }
    }
  },
};

export function currentTrack() {
  const p = state.player;
  return p.index != null && p.tracks[p.index] ? p.tracks[p.index] : null;
}

export function isFavorite(key) {
  return state.favSet.has(key);
}

export function isPlayed(key) {
  return state.played.has(key);
}

export function markPlayed(key) {
  if (key) state.played.add(key);
}

export function rememberTracks(tracks) {
  for (const t of tracks || []) if (t?.key) state.trackIndex.set(t.key, t);
}

export function refreshFavSet() {
  state.favSet = new Set(state.favorites.map((t) => t.key));
  rememberTracks(state.favorites);
}

export async function toggleFavorite(track) {
  const res = await safe('toggle_favorite', { track });
  if (!res.ok) {
    bus.emit('toast', { message: res.error, type: 'error' });
    return false;
  }
  if (res.value) {
    state.favorites = [track, ...state.favorites.filter((t) => t.key !== track.key)];
    rememberTracks([track]);
  } else {
    state.favorites = state.favorites.filter((t) => t.key !== track.key);
  }
  refreshFavSet();
  bus.emit('favorites');
  return res.value;
}

export async function reloadLibrary() {
  if (state.libraryLoading) return state.libraryLoading;
  state.libraryLoading = (async () => {
    const res = await safe('get_library');
    if (res.ok) {
      state.library = res.value || [];
      state.libraryLoaded = true;
      state.libraryCount = state.library.length;
      rememberTracks(state.library);
      bus.emit('library');
    }
    state.libraryLoading = null;
    return state.library;
  })();
  return state.libraryLoading;
}

export async function refreshFavorites() {
  const res = await safe('get_favorites');
  if (res.ok) {
    state.favorites = res.value || [];
    refreshFavSet();
    bus.emit('favorites');
  }
}

export async function refreshHistory() {
  const res = await safe('get_history', { limit: 200 });
  if (res.ok) {
    state.history = res.value || [];
    for (const h of state.history) if (h?.key) state.played.add(h.key);
    rememberTracks(state.history);
    bus.emit('history');
  }
}

export async function refreshPlaylists() {
  const res = await safe('get_playlists');
  if (res.ok) {
    state.playlists = res.value || [];
    bus.emit('playlists');
  }
}

// ---------- player commands ----------
export const player = {
  playQueue(tracks, start = 0, autoplay = true) {
    if (!tracks?.length) return;
    rememberTracks(tracks);
    call('player_set_queue', { tracks, start, autoplay }).catch((e) => bus.emit('toast', { message: String(e), type: 'error' }));
  },
  playAt(index) { call('player_play_at', { index }); },
  enqueue(tracks) {
    if (!tracks?.length) return;
    rememberTracks(tracks);
    call('player_enqueue', { tracks });
    bus.emit('toast', { message: tracks.length === 1 ? `Añadido a la cola: ${tracks[0].title}` : `${tracks.length} pistas añadidas a la cola` });
  },
  toggle() { call('player_toggle'); },
  next() { call('player_next'); },
  prev() { call('player_prev'); },
  stop() { call('player_stop'); },
  seek(sec) { call('player_seek', { seconds: sec }); },
  volume(v) { state.player.volume = v; call('player_set_volume', { volume: v }); },
  shuffle(on) { state.player.shuffle = on; call('player_set_shuffle', { shuffle: on }); },
  repeat(mode) { state.player.repeat = mode; call('player_set_repeat', { mode }); },
  removeAt(i) { call('player_remove_at', { index: i }); },
  move(from, to) { call('player_move', { from, to }); },
  clear() { call('player_clear'); },
};

export const FAV_KEY = '__fav__';
