// Modal to add tracks to an existing playlist or a brand-new one.
import { safe } from './api.js';
import { state, bus } from './store.js';
import { openModal, esc, toast } from './util.js';

export async function pickPlaylistAndAdd(tracks, title = 'Añadir a lista') {
  if (!tracks?.length) return;
  const res = await safe('get_playlists');
  if (res.ok) state.playlists = res.value || [];
  const options = state.playlists.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
  const body = document.createElement('div');
  body.className = 'col';
  body.innerHTML = `
    <div class="field"><label>Lista existente</label>
      <select class="input" id="pp-existing" ${options ? '' : 'disabled'}>
        ${options || '<option value="">No hay listas todavía</option>'}
      </select>
    </div>
    <div class="field"><label>O crea una lista nueva (opcional)</label>
      <input class="input" id="pp-new" placeholder="Nombre de la nueva lista" maxlength="120">
    </div>
    <div class="hint">Se añadirán ${tracks.length} ${tracks.length === 1 ? 'pista' : 'pistas'}. Las pistas duplicadas se ignoran.</div>`;
  let added = false;
  openModal({
    title,
    body,
    actions: [
      { label: 'Cancelar' },
      {
        label: 'Añadir',
        primary: true,
        onClick: async () => {
          const newName = body.querySelector('#pp-new').value.trim();
          let id = body.querySelector('#pp-existing').value;
          if (newName) {
            const created = await safe('create_playlist', { name: newName });
            if (!created.ok) { toast(created.error, 'error'); return false; }
            id = created.value.id;
            bus.emit('playlists-changed');
          }
          if (!id) { toast('Escribe un nombre para la nueva lista', 'error'); return false; }
          const added2 = await safe('add_to_playlist', { id, tracks });
          if (!added2.ok) { toast(added2.error, 'error'); return false; }
          added = true;
          const list = state.playlists.find((p) => p.id === id);
          toast(`Añadido a ${list ? `"${list.name}"` : 'la lista'}`, 'ok');
          bus.emit('playlists-changed');
        },
      },
    ],
  });
  return added;
}
