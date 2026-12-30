<div align="center">
  <img src="app_icon.png" alt="MusicMap Player" width="96" height="96" />
  <h1>MusicMap Player</h1>
  <p><strong>Reproductor de música de escritorio para Windows con mapa interactivo de géneros, descubrimiento de artistas, soporte de YouTube y arquitectura ligera en Rust + Tauri 2.</strong></p>

  <p>
    <img src="https://img.shields.io/badge/versión-0.1.0-1DB954?style=flat-square" alt="Versión 0.1.0" />
    <img src="https://img.shields.io/badge/Rust-2021-orange?style=flat-square&logo=rust" alt="Rust" />
    <img src="https://img.shields.io/badge/Tauri-2.0-24C8DB?style=flat-square&logo=tauri" alt="Tauri 2" />
    <img src="https://img.shields.io/badge/Plataforma-Windows%2010%2F11-0078D6?style=flat-square&logo=windows" alt="Windows" />
    <img src="https://img.shields.io/badge/UI-Vite%20%2B%20Vanilla%20JS-646CFF?style=flat-square&logo=vite" alt="Vite" />
  </p>
</div>

---

## Acerca del proyecto

**MusicMap Player** es una reescritura completa en **Rust + Tauri 2 (WebView2)** de [*reproductor-musical-pyqt6* (Music Player Pro)](https://github.com/moneda100/reproductor-musical-pyqt6). Nace con tres objetivos claros: **bajo consumo de memoria**, **portabilidad real** (modo portable sin instalador) y una **experiencia visual de descubrimiento musical** que combina tu biblioteca local con YouTube y un mapa genealógico de **101 géneros en 11 familias** inspirado en [musicmap.info](https://musicmap.info/).

---

## Interfaz

> *Las capturas muestran la interfaz real compilada (`ui/dist`) con datos ilustrativos de biblioteca y reproducción.*

### Descubrir — Mapa de géneros
Explora 101 géneros organizados por época y familia con relaciones padre/hijo, radio local, búsqueda en YouTube y joyas ocultas (pistas de tu biblioteca que aún no has escuchado).

![Mapa de géneros de MusicMap Player](docs/screenshots/01-descubrir-mapa.png)

### Descubrir — Explorador de artistas y prueba de sugerencias
Grafo radial inspirado en [Musicroamer](https://musicroamer.com/player) (artistas relacionados vía Deezer con respaldo local sin conexión) junto a una prueba de sugerencias al estilo [Gnoosic](https://www.gnoosic.com/).

![Explorador de artistas y prueba de sugerencias](docs/screenshots/02-descubrir-artistas.png)

### Biblioteca — Vista de álbumes
Organiza tu colección local en vistas **Lista**, **Álbumes** y **Artistas**, con filtros instantáneos, orden manual persistente, detección de género y edición de etiquetas en lote.

![Biblioteca en vista de álbumes](docs/screenshots/03-biblioteca.png)

### Búsqueda en YouTube con detección de géneros
Los resultados de YouTube se cruzan automáticamente con el mapa de géneros para mostrar géneros detectados, géneros vecinos y artistas similares listos para explorar.

![Búsqueda en YouTube con detección de géneros](docs/screenshots/04-busqueda-youtube.png)

### Ahora reproduciendo — Vinilo y letra sincronizada
Carátula presentada como un disco de vinilo que gira solo mientras hay audio activo, junto a letras sincronizadas (incrustadas → LRCLIB → lyrics.ovh) que permiten saltar a cualquier línea con un clic.

![Pantalla Ahora reproduciendo con vinilo y letra sincronizada](docs/screenshots/05-ahora-reproduciendo.png)

### Ajustes y temas
14 paletas (7 base + 7 variantes *Clay*) sobre un mismo sistema de cristal, además de **Automático**, **Alto contraste** opaco y **Modo rendimiento**.

![Ajustes y selector de temas](docs/screenshots/06-ajustes-temas.png)

---

## ¿Qué puede hacer?

### Descubrimiento musical
- **Mapa interactivo de géneros**: 101 géneros en 11 familias (*Raíces*, *Jazz*, *Soul y R&B*, *Rock*, *Punk y Alternativa*, *Metal*, *Pop*, *Electrónica*, *Hip-Hop*, *Latina y Caribe* y *Mundo*), dispuestos por época y conectados por relaciones padre/hijo. Incluye panel de detalle con descripción, época, región, artistas clave, géneros vecinos, pistas locales, radio local y botón para buscar en YouTube.
- **Recomendaciones y joyas ocultas**: sugiere géneros a partir de tu historial y favoritos, y destaca canciones de tu biblioteca marcadas como no escuchadas.
- **Explorador de artistas (estilo Musicroamer)**: grafo radial de artistas relacionados usando la API pública de Deezer, con radio local, búsqueda en biblioteca/YouTube y respaldo automático con el mapa de géneros si no hay conexión.
- **Prueba de sugerencias (estilo Gnoosic)**: añade hasta 5 artistas que te gustan y vota «Me gusta» / «No» para afinar recomendaciones y probarlas al instante en tu biblioteca o YouTube.
- **Continuar donde te quedaste**: al reabrir la app, la cola vuelve pausada en el punto exacto y *Descubrir* muestra el aviso «Te quedaste reproduciendo… Seguir en m:ss».

### Biblioteca local
- **Formatos soportados**: `mp3`, `flac`, `wav`, `m4a`, `aac`, `ogg`, `opus`, `wma`, `aiff` y `ape`.
- **Escaneo incremental por carpeta**: progreso en tiempo real, omite archivos sin cambios (comparación por tamaño y `mtime`) y limpia rutas eliminadas.
- **Tres vistas**: Lista (con paginación de 300 filas), Álbumes y Artistas, con filtrado rápido y orden manual persistente (arrastrar y soltar o subir/bajar).
- **Gestión y etiquetas**: selección múltiple, edición de etiquetas en lote (vía `lofty`), menú contextual por pista (reproducir, cola, listas, favorito, quitar de la biblioteca o eliminar archivo del disco) y acciones en lote.
- **Explicación de género y sugerencias (`track_insights`)**: detalla si el género proviene de la etiqueta del archivo, de un artista conocido o de inferencia por título, y propone álbumes/pistas del mismo artista y pistas afines de la biblioteca.
- **Indicador de escuchadas**: marca visualmente las pistas ya escuchadas (`✓`) frente a las nuevas (`○`) en biblioteca, búsqueda, favoritos, listas y Descubrir.

### Búsqueda y YouTube
- **Búsqueda local**: normalizada sin distinción de acentos sobre un índice en memoria.
- **Búsqueda en YouTube**: paginación de 20 resultados mediante `yt-dlp`; usa el prefijo `yt:` para ir directo a YouTube. La última búsqueda (pestaña, texto y resultados) se conserva al cambiar de vista y entre reinicios.
- **Identificación automática de géneros**: analiza títulos y canales de los resultados de YouTube contra el mapa local para mostrar géneros detectados, similares y artistas sugeridos.
- **Instalación integrada de `yt-dlp`**: se puede descargar directamente desde GitHub Releases a `<datos>/bin` desde la propia interfaz o configurar una ruta personalizada / usar la del `PATH`.
- **Descargas de audio**: cola con progreso en tiempo real, cancelación y conversión opcional / incrustación de etiquetas mediante FFmpeg.

### Reproductor, letras y Last.fm
- **Motor de audio dedicado**: corre en su propio hilo con `rodio` + `Symphonia`. La reproducción continúa incluso si se cierra la ventana principal a la bandeja (destruyendo WebView2 para liberar memoria).
- **Controles completos**: cola reordenable, aleatorio, repetición (*ninguna* / *todas* / *una*), búsqueda temporal (*seek*), volumen persistente y reintento automático en streams de YouTube (hasta 4 intentos frente a errores 403 y hasta 2 saltos automáticos seguidos si una pista falla).
- **Experiencia «Ahora reproduciendo»**: disco de vinilo con la portada como etiqueta central que gira únicamente mientras suena música, fondo difuminado de bajo coste (miniatura de 16×16 reescalada, sin `backdrop-filter` pesado en tiempo real).
- **Letras**: prioridad `etiqueta incrustada` → `LRCLIB` → `lyrics.ovh`, con caché local en SQLite. Las letras sincronizadas resaltan la línea activa y permiten saltar a ella.
- **Last.fm**: envía *Now Playing* y *scrobbles*, con cola offline (`lastfm_queue`) para reintentar envíos cuando vuelva la conexión.
- **Mini reproductor y bandeja del sistema**: ventana flotante independiente siempre encima y menú de bandeja (*Mostrar*, *Reproducir/Pausar*, *Siguiente*, *Anterior*, *Salir*).

### Colecciones, personalización y portabilidad
- **Favoritos, historial y listas**: favoritos rápidos, historial agrupado por día, listas de reproducción (crear, renombrar, eliminar, reordenar, guardar cola actual, importar `M3U`/`M3U8` y exportar `M3U`/`JSON`).
- **Temas y accesibilidad**: 14 paletas (*Oscuro*, *Claro*, *Cyberpunk*, *Nord*, *Drácula*, *Catppuccin*, *Solarized* y sus 7 variantes *Clay*) más **Automático** (sigue el sistema) y **Alto contraste** opaco (WCAG AAA), además de **Modo rendimiento**.
- **Atajos de teclado**:
  - `Espacio`: reproducir / pausar
  - `←` / `→`: retroceder / adelantar 5 segundos
  - `Ctrl` o `Alt` + `←` / `→`: pista anterior / siguiente
  - `Ctrl` + `↑` / `↓`: subir / bajar volumen
  - `Ctrl` + `F`: abrir y enfocar la búsqueda
  - `Ctrl` + `Q`: cerrar la ventana (o enviar a bandeja según ajustes)
  - `Esc`: cerrar *Ahora reproduciendo* o el panel lateral
- **Modo portable**: crea un archivo `portable.txt` junto al ejecutable o una carpeta `data/` escribible para guardar todo junto a la app. También puedes definir la variable de entorno `MUSICPLAYERPRO_HOME` para elegir cualquier ruta de datos.

---

## Tecnologías usadas

### Backend y núcleo (Rust)
| Tecnología | Uso en el proyecto |
| --- | --- |
| **Rust (Edition 2021)** | Lenguaje principal del workspace (`mpp-core` y `musicmap-player`) |
| **Tauri 2** | Framework de escritorio, IPC, eventos, ventanas múltiples, menú de bandeja (`tray-icon`) y empaquetado NSIS |
| **rodio 0.23 + Symphonia** | Hilo dedicado de reproducción y decodificación de audio |
| **lofty 0.22** | Lectura/escritura de metadatos y carátulas incrustadas |
| **rusqlite 0.32 (SQLite bundled)** | Persistencia local (`state.db`), historial, favoritos, listas, caché de letras, cola de Last.fm y estado de sesión |
| **reqwest 0.12 (rustls)** | Cliente HTTP para Deezer, LRCLIB, lyrics.ovh, Last.fm y descarga de `yt-dlp` |
| **window-vibrancy 0.5** | Efecto de cristal nativo en Windows (*Mica* con respaldo *Acrylic*) |
| **image 0.25** | Redimensionado y caché de carátulas (320 px JPEG, calidad 78) |
| **walkdir 2** | Escaneo recursivo de carpetas de biblioteca |
| **rfd 0.15** | Diálogos nativos del sistema para carpetas, archivos de audio y listas `M3U` |
| **serde / serde_json** | Serialización entre backend, frontend, `settings.json` y `genres.json` |
| **sha1 / md-5 / unicode-normalization** | Claves estables `track_key`, firma de API de Last.fm y normalización de búsqueda sin acentos |

### Frontend (WebView2)
| Tecnología | Uso en el proyecto |
| --- | --- |
| **Vite 6** | Bundler y servidor de desarrollo del frontend (`ui/`) |
| **JavaScript vanilla (ES Modules)** | Vistas modulares sin framework (`discover`, `library`, `search`, `collections`, `settings`) para minimizar memoria y tamaño |
| **CSS Custom Properties** | Sistema de diseño tipo cristal, 14 paletas, variantes *Clay*, *Alto contraste* y `content-visibility: auto` |
| **@tauri-apps/api 2** | Puente tipado de comandos IPC, eventos en tiempo real y controles de ventana |
| **IntersectionObserver** | Carga perezosa de carátulas cacheadas |

### Herramientas e integraciones externas
| Herramienta / Servicio | Rol |
| --- | --- |
| **[yt-dlp](https://github.com/yt-dlp/yt-dlp)** | Búsqueda, streaming temporal y descarga de audio desde YouTube (binario externo sin ventana de consola) |
| **FFmpeg** *(opcional, en `PATH`)* | Conversión de formatos e incrustación de metadatos en descargas |
| **[Deezer Public API](https://developers.deezer.com/)** | Artistas relacionados para el explorador radial y la prueba de sugerencias (con respaldo offline) |
| **[LRCLIB](https://lrclib.net/) / lyrics.ovh** | Búsqueda de letras sincronizadas y planas con caché en SQLite |
| **Last.fm API** | *Now Playing* y *scrobbling* con cola offline |

---

## Arquitectura del repositorio

```text
├── crates/core/         # mpp-core: dominio sin UI ni audio (modelos, track_key, SQLite, cola, letras, mapa de 101 géneros)
│   └── data/genres.json # Taxonomía original de 101 géneros en 11 familias
├── src-tauri/           # musicmap-player: backend Tauri, hilo de audio (rodio), escaneo (lofty), yt-dlp, Deezer, Last.fm
├── ui/                  # Frontend Vite + JS vanilla (vistas, reproductor, mini reproductor, temas)
├── docs/screenshots/    # Capturas de la interfaz
├── Cargo.toml           # Workspace Rust (release con opt-level="s", LTO, strip y panic="abort")
└── app_icon.png         # Icono de la aplicación
```

### Presupuestos de rendimiento (objetivo)
| Escenario | Objetivo |
| --- | --- |
| Solo en bandeja | `< 40 MB` |
| Ventana principal inactiva | `< 180 MB` |
| Reproduciendo con 20 000 pistas | `< 250 MB` |
| Pico durante escaneo | `< 400 MB` |
| CPU inactiva / reproduciendo | `< 1 %` / `< 5 %` |

Al cerrar hacia la bandeja se **destruye** la ventana principal (liberando WebView2) en lugar de ocultarla; la música continúa en el hilo de audio.

---

## Limitaciones conocidas

- **Enfoque principal en Windows**: utiliza WebView2 y `window-vibrancy` (*Mica*/*Acrylic*). Aunque el núcleo en Rust es multiplataforma, la experiencia y el binario de release están orientados a Windows 10/11.
- **Dependencia de binarios externos para YouTube**: buscar, reproducir y descargar desde YouTube requiere `yt-dlp` (instalable desde la app). Las respuestas `403` de YouTube pueden afectar la reproducción ocasionalmente; la app reintenta hasta 4 veces y salta hasta 2 pistas consecutivas con error. FFmpeg en el `PATH` es necesario para convertir formatos (p. ej. a MP3) e incrustar etiquetas.
- **Formatos de streaming de YouTube**: la reproducción directa solo solicita formatos decodificables por `rodio`/Symphonia (`m4a`/`mp3`), evitando flujos `webm`/`Opus` incompatibles.
- **Funciones de la versión Python aún no portadas**:
  - Sincronización entre dispositivos (planificada para `v1.1`; el esquema SQLite y los `track_key` ya están preparados).
  - Visor de vídeo incrustado y sus 4 modos.
  - Comprobación automática de actualizaciones con checksum y rollback.
  - Detección de duplicados por hash/audio.
  - Búsqueda de metadatos vía iTunes Search API.
  - Teclas multimedia globales del sistema.
  - Arrastrar y soltar dentro de la cola de reproducción.
- **Procesamiento de audio**: no incluye ecualizador, *crossfade* ni normalización de volumen (tampoco estaban presentes en la versión Python).
- **Dependencia de red para servicios externos**: el explorador radial completo requiere conexión a Deezer, las letras remotas requieren LRCLIB/lyrics.ovh y el *scrobbling* requiere Last.fm; sin conexión se aplican respaldos locales y caché SQLite.
- **Taxonomía propia**: el mapa de géneros contiene descripciones y relaciones originales inspiradas en musicmap.info y no reproduce su texto ni sus imágenes.
- **Binario sin firma comercial**: el ejecutable de release no está firmado con certificado EV, por lo que Windows SmartScreen podría mostrar un aviso la primera vez que se ejecuta.

---

## Descargar o compilar desde el código fuente

### Ejecutable listo para usar (Release)
Descarga la última versión desde la sección [Releases](https://github.com/moneda100/musicmap-player/releases) y ejecuta `musicmap-player.exe` (requiere **WebView2 Runtime**, incluido en Windows 11).

### Compilar localmente
Requisitos: **Rust estable** (toolchain MSVC), **Node.js 20+**, **WebView2 Runtime** y opcionalmente **FFmpeg** en el `PATH`.

```powershell
npm --prefix ui install
npm --prefix ui run build
cargo build --release -p musicmap-player
.\target\release\musicmap-player.exe
```

### Comprobaciones rápidas (sin abrir ventana)
```powershell
cargo test --workspace
cargo run -p musicmap-player -- --smoke-test
cargo run -p musicmap-player -- --verify-startup
```

### Generar instalador NSIS
```powershell
npm --prefix ui run tauri build
```

---

## Créditos

- Concepto del mapa genealógico de géneros: [musicmap.info](https://musicmap.info/) (atribución visible en la interfaz).
- Inspiración para el explorador de artistas y sugerencias: [Musicroamer](https://musicroamer.com/player) y [Gnoosic](https://www.gnoosic.com/).
- Artistas relacionados vía la API pública de [Deezer](https://developers.deezer.com/).
- Construido con [Tauri](https://tauri.app/), [rodio](https://github.com/RustAudio/rodio), [lofty](https://github.com/Serial-ATA/lofty-rs), [Symphonia](https://github.com/pdeljanov/Symphonia) y [yt-dlp](https://github.com/yt-dlp/yt-dlp).
