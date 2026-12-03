/* Print station: a device that auto-prints orders sent from other devices.
 *
 * Guarantees:
 *  - An order is only claimed when this device's printer is ready, so a disconnected printer
 *    leaves orders waiting (and they print as soon as it reconnects) instead of failing them.
 *  - Jobs print one at a time, oldest request first, through one queue for the whole app.
 *  - A failed print is re-queued automatically (up to MAX_TRIES), then left for a manual retry.
 *  - Nothing can stall the queue: claims and printer writes have timeouts, and a periodic tick
 *    retries anything missed and keeps the Bluetooth printer connected.
 */
import { claimPrint, patchOrder } from './cloud';
import { device } from './device';
import { printOrderHere } from './print';
import { printer } from './printer';
import { app, ordersFor } from './state';
import type { Order } from './types';
import { dayKey, withTimeout } from './util';

export const MAX_AGE = 30 * 60 * 1000; // ignore print requests older than 30 min (don't dump a backlog)
const MAX_TRIES = 3;
const CLAIM_TIMEOUT = 10000;
const TICK_MS = 10000;

const inflight = new Set<string>();
const tries = new Map<string, number>();
let chain: Promise<void> = Promise.resolve();

const isStationActive = () => device.isStation && !!app.uid;

export function stationTick() {
  if (!isStationActive() || !navigator.onLine) return;
  const now = Date.now();
  const due = ordersFor(dayKey())
    .filter(o => o.printPending && o.status !== 'cancelled' && !inflight.has(o.id) && now - (o.printReqAt ?? o.ts) <= MAX_AGE)
    .sort((a, b) => (a.printReqAt ?? a.ts) - (b.printReqAt ?? b.ts));
  for (const o of due) {
    inflight.add(o.id);
    // One shared chain: each job waits for the previous one, and a failure never breaks the chain.
    chain = chain.then(() => handle(o.id)).catch(e => console.error('station job failed', e)).finally(() => inflight.delete(o.id));
  }
}

async function handle(id: string) {
  if (!isStationActive()) return;
  if (!(await printerReady())) return; // stays printPending; printed when the printer is back

  const claim = claimPrint(id);
  let o: Order | null;
  try {
    o = await withTimeout(claim, CLAIM_TIMEOUT, 'claim timeout');
  } catch (e) {
    console.warn('claim failed or slow', e);
    // A slow transaction may still commit later. If it does, this station owns the job, so print it then.
    claim.then(late => { if (late) void printClaimed(late); }).catch(() => {});
    return;
  }
  if (!o) return; // another station took it, or it was already printed / cancelled
  await printClaimed(o);
}

async function printClaimed(o: Order) {
  const res = await printOrderHere(o, { duplicate: !!o.printDup });
  if (res.ok) {
    tries.delete(o.id);
    if (o.printDup) patchOrder(o.id, { printDup: false });
    return;
  }
  const n = (tries.get(o.id) ?? 0) + 1; tries.set(o.id, n);
  const error = res.error || 'Print failed';
  if (n < MAX_TRIES) {
    // put it back in the queue; it will be picked up again once the printer is ready
    patchOrder(o.id, { printPending: true, printError: error });
  } else {
    tries.delete(o.id);
    patchOrder(o.id, { printPending: false, printError: `${error} (after ${n} tries)` });
  }
}

/* ----------------------- printer readiness / keep-alive ----------------------- */
let connecting: Promise<boolean> | null = null;
let nextReconnectAt = 0;
let backoff = TICK_MS;

/** True when this device can print right now. Never opens the Bluetooth chooser (needs a tap). */
function printerReady(): Promise<boolean> {
  if (device.method !== 'bluetooth') return Promise.resolve(true);
  if (printer.connected) return Promise.resolve(true);
  return reconnect();
}

/** Try the printer again right away (skip the back-off), e.g. when another device asks. */
export function reconnectNow(): Promise<boolean> {
  backoff = TICK_MS; nextReconnectAt = 0;
  return printerReady();
}

function reconnect(): Promise<boolean> {
  if (connecting) return connecting;
  if (!printer.known || Date.now() < nextReconnectAt) return Promise.resolve(false);
  connecting = (async () => {
    try {
      await printer.reconnectSilently();
      backoff = TICK_MS; nextReconnectAt = 0;
      return printer.connected;
    } catch {
      nextReconnectAt = Date.now() + backoff;
      backoff = Math.min(backoff * 2, 60000); // 10s → 20s → 40s → 60s
      return false;
    } finally { connecting = null; }
  })();
  return connecting;
}

setInterval(() => {
  if (!isStationActive()) return;
  if (device.method === 'bluetooth' && !printer.connected) void reconnect();
  stationTick();
}, TICK_MS);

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
document.addEventListener('visibilitychange', () => {
  lock = null; updateWakeLock();
  if (document.visibilityState === 'visible') { backoff = TICK_MS; nextReconnectAt = 0; stationTick(); }
});
