// Settings: appearance (all palettes), playback/downloads, integrations, system, about.
import { safe } from '../lib/api.js';
import { state, bus, player, refreshFavorites } from '../lib/store.js';
import { applyTheme, THEME_LIST, resolveTheme } from '../lib/themes.js';
import { esc, icon, toast, fmtDate, confirmDialog, $, $$ } from '../lib/util.js';

let root, draft, dirty = false;

export function mount(el) {
  root = el;
  draft = JSON.parse(JSON.stringify(state.config));
  dirty = false;
  render();
  return () => {};
}

function setDirty() {
  dirty = true;
  const b = $('#set-save');
  if (b) { b.disabled = false; b.textContent = 'Guardar cambios'; }
}

function field(label, desc, control) {
  return `<div class="setting"><div><div class="s-label">${esc(label)}</div>${desc ? `<div class="s-desc">${desc}</div>` : ''}</div><div class="s-ctrl">${control}</div></div>`;
}

const sw = (key, label, desc) => field(label, desc, `<button class="switch ${draft[key] ? 'on' : ''}" data-toggle="${key}" role="switch" aria-checked="${!!draft[key]}" aria-label="${esc(label)}"></button>`);

const text = (key, label, desc, opts = {}) => field(label, desc, `<input class="input sm" data-text="${key}" type="${opts.type || 'text'}" value="${esc(draft[key] ?? '')}" placeholder="${esc(opts.placeholder || '')}" style="width:${opts.width || 190}px" ${opts.min != null ? `min="${opts.min}"` : ''} ${opts.max != null ? `max="${opts.max}"` : ''}>`);

function themeSwatch(t) {
  let bg, accent, textC, surface, border;
  if (t.id === 'auto') {
    bg = 'linear-gradient(90deg,#15151c 50%,#eef0f5 50%)'; accent = '#7c8cff'; textC = '#9aa0b4'; surface = 'transparent';
  } else {
    const p = t.preview;
    bg = p.bg; accent = p.accent; textC = p.text; surface = p.surface || p.bg; border = t.opaque ? '#fff' : 'rgba(128,128,128,.3)';
  }
  const sel = draft.theme === t.id;
  return `<button class="theme-swatch ${sel ? 'sel' : ''}" data-theme="${esc(t.id)}" title="${esc(t.label)}" aria-pressed="${sel}">
    <span class="sw-prev" style="background:${bg};${border ? `border:1px solid ${border};` : ''}">
      <span class="sw-dot" style="background:${accent}"></span>
      <span class="sw-dot" style="background:${textC}"></span>
      ${surface !== 'transparent' ? `<span class="sw-dot" style="background:${surface};border:1px solid rgba(128,128,128,.35)"></span>` : ''}
    </span>
    <span class="sw-name">${esc(t.label)}</span>
  </button>`;
}

function render() {
  const cfg = draft;
  root.innerHTML = `
    <div class="view-header">
      <div>
        <div class="view-title">Ajustes</div>
        <div class="view-sub">Apariencia, biblioteca, descargas, integraciones y datos.</div>
      </div>
      <span class="spacer"></span>
      <span class="hint" id="set-dirty">${dirty ? 'Cambios sin guardar' : ''}</span>
      <button class="btn primary" id="set-save" ${dirty ? '' : 'disabled'}>Guardar cambios</button>
    </div>
    <div class="settings-grid">
      <section class="card card-pad" style="grid-column:1/-1">
        <h3 style="font-size:15px;margin-bottom:4px">Apariencia</h3>
        <p class="hint" style="margin-bottom:12px">14 paletas (7 base + 7 variantes arcilla) sobre un mismo sistema de cristal, más Automático y Alto contraste opaco (WCAG AAA). El tema se aplica al instante.</p>
        <div class="theme-grid">${THEME_LIST.map(themeSwatch).join('')}</div>
        <div style="margin-top:8px">
          ${sw('performanceMode', 'Modo rendimiento', 'Desactiva animaciones y efectos de desenfoque para reducir CPU/GPU.')}
        </div>
      </section>

      <section class="card card-pad">
        <h3 style="font-size:15px;margin-bottom:8px">Biblioteca</h3>
        <p class="hint">Carpetas que se escanean en busca de MP3, FLAC, WAV, M4A/AAC, OGG, OPUS, WMA, AIFF y APE. Las carátulas incrustadas o <code>cover.jpg</code>/<code>folder.jpg</code> se cachean automáticamente.</p>
        <div class="dir-list" id="set-dirs">
          ${(cfg.libraryDirs || []).length
            ? cfg.libraryDirs.map((d, i) => `<div class="dir-item"><span class="icon" style="opacity:.7">${icon('folder')}</span><span class="grow ellipsis" title="${esc(d)}">${esc(d)}</span><button class="btn icon ghost sm" data-dir-remove="${i}" title="Quitar carpeta" aria-label="Quitar carpeta">${icon('x')}</button></div>`).join('')
            : '<p class="hint">Sin carpetas todavía.</p>'}
        </div>
        <div class="row" style="margin-top:10px">
          <button class="btn" id="set-dir-add">${icon('plus')} Añadir carpeta</button>
        </div>
        <p class="hint" style="margin-top:8px">Quitar una carpeta no borra sus pistas de la biblioteca actual hasta el próximo escaneo de esa carpeta.</p>
      </section>

      <section class="card card-pad">
        <h3 style="font-size:15px;margin-bottom:8px">Descargas y caché</h3>
        ${field('Formato de descarga', 'Se usa al descargar desde YouTube (requiere FFmpeg para convertir).', `<select class="select sm" data-select="downloadFormat">${['mp3', 'flac', 'm4a', 'wav', 'best'].map((f) => `<option value="${f}" ${cfg.downloadFormat === f ? 'selected' : ''}>${f === 'best' ? 'Original (sin convertir)' : f.toUpperCase()}</option>`).join('')}</select>`)}
        ${field('Carpeta de descargas', 'Vacío = caché de audio de la app.', `<input class="input sm" data-text="downloadDir" value="${esc(cfg.downloadDir || '')}" style="width:210px"><button class="btn sm" id="set-dl-pick">Elegir…</button>`)}
        ${field('Caché máxima de audio', 'MB. Al escanear se eliminan los archivos más antiguos si se supera.', `<input class="input sm" data-number="maxCacheMb" type="number" min="64" max="100000" step="64" value="${Number(cfg.maxCacheMb) || 512}" style="width:110px">`)}
        <div class="setting"><div><div class="s-label">Depurar caché ahora</div><div class="s-desc">Libera espacio según el límite anterior y muestra lo recuperado.</div></div><div class="s-ctrl"><button class="btn sm" id="set-prune">Depurar</button></div></div>
      </section>

      <section class="card card-pad">
        <h3 style="font-size:15px;margin-bottom:8px">YouTube (yt-dlp)</h3>
        ${field('Estado', state.tools.ytdlp ? `Detectado en <code>${esc(state.tools.ytdlp)}</code>` : 'No instalado. Sin él no hay búsqueda, streaming ni descargas de YouTube.', `<span class="badge ${state.tools.ytdlp ? '' : 'warn'}" id="set-yt-badge">${state.tools.ytdlp ? 'Listo' : 'Falta yt-dlp'}</span>`)}
        ${text('ytdlpPath', 'Ruta personalizada', 'Opcional. Si está vacío se busca en <code>bin/</code> de la app y en el PATH.', { placeholder: 'C:\\ruta\\a\\yt-dlp.exe', width: 230 })}
        <div class="setting"><div><div class="s-label">Instalar / actualizar yt-dlp</div><div class="s-desc">Descarga el binario oficial de GitHub a la carpeta de datos de la app (unos 15 MB).</div></div><div class="s-ctrl"><button class="btn sm" id="set-yt-install">${state.tools.ytdlp ? 'Reinstalar' : 'Instalar'}</button></div></div>
        ${field('FFmpeg', 'Necesario para convertir a MP3/FLAC/M4A/WAV y para etiquetas incrustadas.', `<span class="badge ${state.tools.ffmpeg ? '' : 'warn'}">${state.tools.ffmpeg ? 'Disponible' : 'No encontrado'}</span>`)}
      </section>

      <section class="card card-pad">
        <h3 style="font-size:15px;margin-bottom:8px">Last.fm</h3>
        <p class="hint" style="margin-bottom:6px">Scrobbles offline: si no hay conexión se guardan en una cola local y se envían después.</p>
        ${sw('featuresLastfm', 'Activar scrobbling', 'Envía «Now playing» y scrobble al superar el 50 % de la pista (máx. 4 min).')}
        ${text('lastfmApiKey', 'API key', '', { width: 230 })}
        ${text('lastfmApiSecret', 'API secret', '', { width: 230, type: 'password' })}
        ${text('lastfmUsername', 'Usuario', '', { width: 180 })}
        ${text('lastfmSessionKey', 'Session key', 'Se obtiene con el proceso de autenticación de Last.fm.', { width: 230, type: 'password' })}
        <div class="setting"><div><div class="s-label">Enviar scrobbles pendientes</div><div class="s-desc">Prueba la conexión y vacía la cola local.</div></div><div class="s-ctrl"><button class="btn sm" id="set-lastfm-flush">Enviar cola</button></div></div>
      </section>

      <section class="card card-pad">
        <h3 style="font-size:15px;margin-bottom:8px">Sistema</h3>
        ${sw('featuresTray', 'Icono en la bandeja', 'Menú con Mostrar, Reproducir/Pausar, Siguiente, Anterior y Salir.')}
        ${sw('closeToTray', 'Cerrar a la bandeja', 'Al cerrar la ventana principal se libera el WebView y la música sigue sonando.')}
        <p class="hint" style="margin-top:8px">Nota: la bandeja se inicializa al arrancar; si la desactivas o activas, reinicia la aplicación.</p>
        <div class="setting"><div><div class="s-label">Mini reproductor</div><div class="s-desc">Ventana compacta siempre encima. También está el botón en la barra inferior.</div></div><div class="s-ctrl"><button class="btn sm" id="set-open-mini">Abrir mini</button></div></div>
      </section>

      <section class="card card-pad">
        <h3 style="font-size:15px;margin-bottom:8px">Datos y acerca de</h3>
        ${field('Carpeta de datos', `<code class="small" style="word-break:break-all">${esc(state.dataRoot)}</code>`, `<span class="badge neutral">v${esc(state.version)}</span>`)}
        <div class="setting"><div><div class="s-label">Contenido</div><div class="s-desc">Mapa de géneros con ${state.genres.length} géneros y descripciones propias.</div></div><div class="s-ctrl"><span class="badge neutral">${(state.libraryCount || state.library.length).toLocaleString('es')} pistas</span></div></div>
        <p class="hint" style="margin:6px 0">Los datos viven en <code>state.db</code> (SQLite), <code>settings.json</code>, <code>cache/</code> y <code>bin/</code>. Si existe <code>portable.txt</code> junto al ejecutable o una carpeta <code>data/</code> escribible, se usa modo portable. La variable <code>MUSICPLAYERPRO_HOME</code> fuerza otra carpeta.</p>
        <p class="hint">Atajos: <kbd>Espacio</kbd> play/pausa · <kbd>Ctrl</kbd>+<kbd>←</kbd>/<kbd>→</kbd> anterior/siguiente · <kbd>←</kbd>/<kbd>→</kbd> ±5 s · <kbd>Ctrl</kbd>+<kbd>F</kbd> buscar · <kbd>Ctrl</kbd>+<kbd>Q</kbd> salir.</p>
        <p class="hint" style="margin-top:8px">${esc(state.attribution || '')} <a href="https://musicmap.info/" target="_blank" rel="noreferrer">musicmap.info</a></p>
      </section>
    </div>`;
  bind();
}

async function persist(showToast = true) {
  // Collect text/number/select values that may not have blurred yet.
  const res = await safe('save_settings', { config: draft });
  if (!res.ok) { toast(res.error, 'error', 5000); return false; }
  state.config = res.value;
  draft = JSON.parse(JSON.stringify(res.value));
  dirty = false;
  applyTheme(state.config.theme, { performance: !!state.config.performanceMode });
  if (state.config.featuresTray !== undefined) {
    // Nothing to do until restart; kept for clarity.
  }
  if (showToast) toast('Ajustes guardados', 'ok');
  const b = $('#set-save');
  if (b) { b.disabled = true; b.textContent = 'Guardado'; }
  const d = $('#set-dirty');
  if (d) d.textContent = '';
  return true;
}

function bind() {
  root.querySelectorAll('[data-toggle]').forEach((el) => {
    el.addEventListener('click', () => {
      const key = el.dataset.toggle;
      draft[key] = !draft[key];
      el.classList.toggle('on', draft[key]);
      el.setAttribute('aria-checked', String(!!draft[key]));
      if (key === 'performanceMode') applyTheme(draft.theme, { performance: !!draft.performanceMode });
      setDirty();
    });
  });
  root.querySelectorAll('[data-text]').forEach((el) => {
    el.addEventListener('input', () => { draft[el.dataset.text] = el.value; setDirty(); });
  });
  root.querySelectorAll('[data-number]').forEach((el) => {
    el.addEventListener('input', () => {
      const v = Math.max(Number(el.min) || 0, Math.min(Number(el.max) || 1e9, Number(el.value) || 0));
      draft[el.dataset.number] = v;
      setDirty();
    });
  });
  root.querySelectorAll('[data-select]').forEach((el) => {
    el.addEventListener('change', () => { draft[el.dataset.select] = el.value; setDirty(); });
  });
  root.querySelectorAll('[data-theme]').forEach((el) => {
    el.addEventListener('click', async () => {
      draft.theme = el.dataset.theme;
      applyTheme(draft.theme, { performance: !!draft.performanceMode });
      $$('.theme-swatch', root).forEach((s) => {
        s.classList.toggle('sel', s.dataset.theme === draft.theme);
        s.setAttribute('aria-pressed', String(s.dataset.theme === draft.theme));
      });
      await persist(false);
      toast(`Tema aplicado: ${THEME_LIST.find((t) => t.id === draft.theme)?.label || draft.theme}`, 'ok', 2200);
    });
  });
  root.querySelectorAll('[data-dir-remove]').forEach((el) => {
    el.addEventListener('click', () => {
      const i = Number(el.dataset.dirRemove);
      draft.libraryDirs = (draft.libraryDirs || []).filter((_, idx) => idx !== i);
      setDirty();
      render();
    });
  });
  $('#set-dir-add')?.addEventListener('click', async () => {
    const res = await safe('pick_folder');
    if (!res.ok || !res.value) return;
    const dir = res.value;
    if (!(draft.libraryDirs || []).includes(dir)) draft.libraryDirs = [...(draft.libraryDirs || []), dir];
    setDirty();
    render();
  });
  $('#set-dl-pick')?.addEventListener('click', async () => {
    const res = await safe('pick_folder');
    if (!res.ok || !res.value) return;
    draft.downloadDir = res.value;
    setDirty();
    render();
  });
  $('#set-save')?.addEventListener('click', () => persist(true));
  $('#set-prune')?.addEventListener('click', async () => {
    const res = await safe('prune_cache');
    if (res.ok) toast(res.value > 0 ? `Caché depurada: ${(res.value / 1048576).toFixed(1)} MB liberados` : 'La caché ya está dentro del límite', 'ok');
    else toast(res.error, 'error');
  });
  $('#set-yt-install')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner" style="width:12px;height:12px"></span> Descargando…';
    const res = await safe('install_ytdlp');
    btn.disabled = false;
    if (res.ok) {
      state.tools = res.value;
      toast('yt-dlp instalado', 'ok');
      render();
    } else {
      toast(res.error, 'error', 6000);
      btn.textContent = 'Reintentar';
    }
  });
  $('#set-lastfm-flush')?.addEventListener('click', async () => {
    if (!dirty) {
      const res = await safe('lastfm_flush');
      if (res.ok) toast(res.value > 0 ? `${res.value} scrobble${res.value === 1 ? '' : 's'} enviado${res.value === 1 ? '' : 's'}` : 'No había scrobbles pendientes o faltan credenciales', 'ok');
      else toast(res.error, 'error');
    } else {
      toast('Guarda los cambios antes de enviar la cola de Last.fm');
    }
  });
  $('#set-open-mini')?.addEventListener('click', async () => {
    const res = await safe('open_mini');
    if (!res.ok) toast(res.error, 'error');
  });
}

export function applyAll() {
  // Called after save_settings from other places (not currently used, kept for API parity).
  applyTheme(state.config.theme, { performance: !!state.config.performanceMode });
}
