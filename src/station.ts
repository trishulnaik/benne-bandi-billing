/* Print station: a device that auto-prints orders sent from other devices. */
import { claimPrint, patchOrder } from './cloud';
import { device } from './device';
import { printOrderHere } from './print';
import { app, ordersFor } from './state';
import { dayKey } from './util';

const MAX_AGE = 30 * 60 * 1000; // ignore print requests older than 30 min (don't dump a backlog)
const inflight = new Set<string>();

export function stationTick() {
  if (!device.isStation || !app.uid || !navigator.onLine) return;
  const now = Date.now();
  for (const o of ordersFor(dayKey())) {
    if (!o.printPending || o.status === 'cancelled' || inflight.has(o.id)) continue;
    if (now - (o.printReqAt ?? o.ts) > MAX_AGE) continue;
    inflight.add(o.id);
    handle(o.id).finally(() => inflight.delete(o.id));
  }
}

async function handle(id: string) {
  let o;
  try { o = await claimPrint(id); } catch (e) { console.warn('claim failed', e); return; }
  if (!o) return; // another station took it, or it was already printed
  const res = await printOrderHere(o, { duplicate: !!o.printDup });
  if (!res.ok) patchOrder(id, { printError: res.error || 'Print failed' });
  else if (o.printDup) patchOrder(id, { printDup: false });
}

/* Keep the station's screen awake so it keeps listening for orders. */
type WakeLock = { release(): Promise<void> };
let lock: WakeLock | null = null;
export async function updateWakeLock() {
  const wl = (navigator as unknown as { wakeLock?: { request(t: 'screen'): Promise<WakeLock> } }).wakeLock;
  if (!wl) return;
  if (device.isStation && document.visibilityState === 'visible') {
    if (!lock) { try { lock = await wl.request('screen'); } catch { lock = null; } }
  } else if (lock) { await lock.release().catch(() => {}); lock = null; }
}
document.addEventListener('visibilitychange', () => { lock = null; updateWakeLock(); });
