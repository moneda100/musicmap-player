// 14 palettes (7 bases + 7 clay variants) rendered through one glass token system,
// plus `auto` and an opaque WCAG-AAA high-contrast variant.

const BASE = {
  dark: { label: 'Oscuro', dark: true, bg: '#101014', surface: '#1C1C24', text: '#FFFFFF', muted: '#B4B4C2', accent: '#1DB954', accent2: '#59E38B', danger: '#F0575B', warning: '#F2C14E' },
  light: { label: 'Claro', dark: false, bg: '#EAECF2', surface: '#FFFFFF', text: '#111319', muted: '#555C6E', accent: '#5865F2', accent2: '#8B5CF6', danger: '#D13438', warning: '#A66A00' },
  cyberpunk: { label: 'Cyberpunk', dark: true, bg: '#07060C', surface: '#161324', text: '#7CFFFB', muted: '#4FB8B4', accent: '#FF2A6D', accent2: '#FFD166', danger: '#FF3860', warning: '#FFD166' },
  nord: { label: 'Nord', dark: true, bg: '#2E3440', surface: '#3B4252', text: '#ECEFF4', muted: '#C0CADB', accent: '#88C0D0', accent2: '#A3BE8C', danger: '#BF616A', warning: '#EBCB8B' },
  dracula: { label: 'Drácula', dark: true, bg: '#282A36', surface: '#363948', text: '#F8F8F2', muted: '#B9BFD8', accent: '#BD93F9', accent2: '#FF79C6', danger: '#FF5555', warning: '#F1FA8C' },
  catppuccin: { label: 'Catppuccin', dark: true, bg: '#1E1E2E', surface: '#313244', text: '#CDD6F4', muted: '#A6ADC8', accent: '#89B4FA', accent2: '#F5C2E7', danger: '#F38BA8', warning: '#FAB387' },
  solarized: { label: 'Solarized', dark: true, bg: '#002B36', surface: '#0A3F4C', text: '#EEE8D5', muted: '#93A1A1', accent: '#268BD2', accent2: '#2AA198', danger: '#DC322F', warning: '#B58900' },
};

function hexToRgb(hex) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function rgbToHex([r, g, b]) {
  return '#' + [r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
}
function mix(a, b, t) {
  const x = hexToRgb(a), y = hexToRgb(b);
  return rgbToHex([x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t]);
}
const lighten = (c, t) => mix(c, '#ffffff', t);
const darken = (c, t) => mix(c, '#000000', t);
function luminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const rgbStr = (hex) => hexToRgb(hex).join(', ');

export const HIGH_CONTRAST = {
  label: 'Alto contraste', dark: true, opaque: true,
  bg: '#000000', surface: '#000000', text: '#FFFFFF', muted: '#D4D4D4',
  accent: '#FFFF00', accent2: '#00FFFF', accentHover: '#FFFF66',
  danger: '#FF4444', warning: '#FFFF00',
};

export const THEME_LIST = [
  { id: 'auto', label: 'Automático', preview: null },
  ...Object.entries(BASE).map(([id, t]) => ({ id, label: t.label, preview: t })),
  ...Object.entries(BASE).map(([id, t]) => ({ id: 'clay_' + id, label: t.label + ' Clay', preview: { ...t, surface: lighten(t.bg, 0.16) }, clay: true })),
  { id: 'high_contrast', label: 'Alto contraste', preview: HIGH_CONTRAST, opaque: true },
];

export function resolveTheme(name) {
  let id = name || 'auto';
  if (id === 'auto') {
    id = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  if (id === 'high_contrast') {
    return { ...HIGH_CONTRAST, clay: false, opaque: true, light: false };
  }
  const clay = id.startsWith('clay_');
  const baseId = clay ? id.slice(5) : id;
  const base = BASE[baseId] || BASE.dark;
  return { ...base, clay, opaque: false, light: !base.dark, surface: clay ? lighten(base.bg, 0.16) : base.surface };
}

export function applyTheme(name, { performance = false } = {}) {
  window.__mppTheme = { name, opts: { performance } };
  const t = resolveTheme(name);
  const root = document.documentElement;
  const set = (k, v) => root.style.setProperty(k, v);
  set('--bg', t.bg);
  set('--bg-rgb', rgbStr(t.bg));
  set('--surface', t.surface);
  set('--surface-rgb', rgbStr(t.surface));
  set('--text', t.text);
  set('--text-rgb', rgbStr(t.text));
  set('--muted', t.muted);
  set('--accent', t.accent);
  set('--accent-rgb', rgbStr(t.accent));
  set('--accent2', t.accent2 || t.accent);
  set('--accent2-rgb', rgbStr(t.accent2 || t.accent));
  set('--danger', t.danger || '#E5484D');
  set('--danger-rgb', rgbStr(t.danger || '#E5484D'));
  set('--warning', t.warning || '#F2C14E');
  set('--warning-rgb', rgbStr(t.warning || '#F2C14E'));
  set('--border', t.opaque ? '#FFFFFF' : `rgba(${rgbStr(t.text)}, 0.10)`);
  set('--on-accent', luminance(t.accent) > 0.42 ? '#0b0b0d' : '#ffffff');
  set('--glass-a', t.opaque ? '1' : t.light ? '0.80' : t.clay ? '0.72' : '0.64');
  set('--glass-b', t.opaque ? '1' : t.light ? '0.62' : t.clay ? '0.50' : '0.42');
  set('--glass-blur', t.opaque || performance ? '0px' : '0px');
  set('--shadow', t.opaque ? 'none' : t.light ? '0 10px 28px rgba(20, 30, 60, 0.10)' : '0 12px 32px rgba(0, 0, 0, 0.28)');
  set('--radius', t.opaque ? '6px' : t.clay ? '20px' : '16px');
  set('--cover-opacity', t.opaque ? '0' : t.light ? '0.20' : '0.42');
  document.body.classList.toggle('clay', !!t.clay);
  document.body.classList.toggle('opaque', !!t.opaque);
  document.body.classList.toggle('light', !!t.light);
  document.body.classList.toggle('reduce-motion', !!performance);
  return t;
}

if (typeof window !== 'undefined' && window.matchMedia) {
  window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
    const cfg = window.__mppTheme;
    if (cfg && cfg.name === 'auto') applyTheme('auto', cfg.opts);
  });
}

// Distinct colors per genre family for the map.
export const FAMILY_COLORS = {
  'Raíces': '#d9a441',
  'Jazz': '#c98bff',
  'Soul y R&B': '#ff7eb6',
  'Rock': '#ff6b5e',
  'Punk y Alternativa': '#ff9f43',
  'Metal': '#9aa4b2',
  'Pop': '#4fd1ff',
  'Electrónica': '#4f7dff',
  'Hip-Hop': '#5fe08a',
  'Latina y Caribe': '#ffd166',
  'Mundo': '#2ec4b6',
};
export const familyColor = (name) => FAMILY_COLORS[name] || '#8b93a7';
