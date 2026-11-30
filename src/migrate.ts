/* Moves data saved by v1 of the app (browser-only) into the company cloud account, once. */
import { importLegacy, seedDefaultMenu, type LegacyState } from './cloud';
import { device, saveDevice } from './device';
import { app } from './state';
import { lsGet, lsSet, toast } from './util';

const LEGACY_KEY = 'bennebandi.v1';
const doneKey = () => `bb.migrated.${app.uid}`;

function readLegacy(): LegacyState | null {
  try {
    const s = JSON.parse(lsGet(LEGACY_KEY) || 'null');
    if (s && Array.isArray(s.menu)) {
      return { menu: s.menu, orders: Array.isArray(s.orders) ? s.orders : [], settings: s.settings || {}, lastBill: s.lastBill || 0, token: s.token || { day: '', last: 0 } };
    }
  } catch { /* ignore */ }
  return null;
}
export const legacyAvailable = () => !!readLegacy() && !!app.uid && !lsGet(doneKey());

export async function runLegacyImport(manual = false) {
  const s = readLegacy(); if (!s || !app.uid) return false;
  const includeMenu = app.menu.length === 0;
  const msg = `This device has data from the old version of the app:\n• ${s.menu.length} menu items\n• ${s.orders.length} orders\n\n` +
    `Upload it to the company account "${app.email}"?` + (includeMenu ? '' : '\n(The menu already exists in the cloud, so only orders will be uploaded.)');
  if (!confirm(msg)) { if (!manual) lsSet(doneKey(), 'skipped'); return false; }
  try {
    toast('Uploading old data…', 8000);
    await importLegacy(s, includeMenu);
    // carry the old per-device printer settings over
    const old = s.settings as Record<string, unknown>;
    for (const k of ['method', 'paperWidth', 'renderMode', 'copies', 'kitchenCopy', 'autoCut', 'chunkSize', 'chunkDelay'] as const) {
      if (old[k] != null) (device as unknown as Record<string, unknown>)[k] = old[k];
    }
    saveDevice();
    lsSet(doneKey(), 'done');
    toast(`Uploaded ${s.orders.length} orders ✓`, 4000);
    return true;
  } catch (e) {
    toast('Upload failed: ' + (e as Error).message + '. Try again from Settings.', 7000, true);
    return false;
  }
}

/** Called when the cloud menu is confirmed empty on the server (brand new account). */
export async function onEmptyCloudMenu() {
  if (legacyAvailable() && await runLegacyImport()) return;
  if (app.menu.length === 0) await seedDefaultMenu().catch(() => {});
}
