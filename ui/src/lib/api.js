// Tauri command/event bridge. Keeps all command names in one place.
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';

export const call = (cmd, args) => invoke(cmd, args);

export async function safe(cmd, args) {
  try {
    return { ok: true, value: await invoke(cmd, args) };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}

export const onEvent = (name, handler) => listen(name, (e) => handler(e.payload));

export const appWindow = () => getCurrentWindow();
