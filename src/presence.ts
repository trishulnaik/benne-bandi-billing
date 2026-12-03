/* Print station presence: the station checks in every 30 s, so every other device can see whether
 * it is online and whether its printer is connected, and can "alert" it to check the printer.
 *
 * Nothing here can switch a phone or printer on from another device: Bluetooth only links a
 * printer to the phone next to it. What this gives is a clear status everywhere, plus a beep and
 * an immediate reconnect attempt on the station when someone taps "Alert station".
 */
import { putStation, removeStation } from './cloud';
import { device, deviceId } from './device';
import { btErrorText, printer } from './printer';
import { app } from './state';
import { reconnectNow } from './station';
import type { StationDoc } from './types';
import { esc, fmtTime, openDialog, toast } from './util';

const BEAT_MS = 30000;
/** No check-in heard for this long → the station is treated as offline. */
const OFFLINE_AFTER = 80000;

type Station = StationDoc & { heardAt: number };

/* ----------------------------- on the station ----------------------------- */
const isStationActive = () => device.isStation && !!app.uid;
let published = false;

function printerField(): StationDoc['printer'] {
  if (device.method !== 'bluetooth') return 'na';
  return printer.state();
}

/** Publish this station's status now (call on every printer change and on a timer). */
export function heartbeat() {
  if (!app.uid) return;
  if (!device.isStation) {
    if (published) { published = false; void removeStation(deviceId); }
    return;
  }
  if (!navigator.onLine) return; // don't queue a pile of stale check-ins while offline
  published = true;
  putStation(deviceId, { name: device.deviceName, printer: printerField(), printerName: printer.known ? printer.name : '',
    screen: document.visibilityState === 'visible' ? 'on' : 'off', seen: Date.now() });
}
setInterval(heartbeat, BEAT_MS);
// also on hide: tell the others right away that this screen went off
document.addEventListener('visibilitychange', heartbeat);
window.addEventListener('online', heartbeat);

/** Call before signing out, while this device still has permission to write. */
export async function leaveStation() {
  if (published) { published = false; await removeStation(deviceId); }
}

let answeredPing = 0;
/** Station side: react to an "Alert station" from another device. */
function handlePing() {
  if (!isStationActive()) return;
  const me = app.stations.find(s => s.id === deviceId);
  if (!me?.pingAt || me.pingAt <= (me.pingAck ?? 0) || me.pingAt <= answeredPing) return;
  if (Date.now() - me.pingAt > 120000) return; // an old alert from while this device was off
  answeredPing = me.pingAt;
  const from = me.pingBy || 'Another device';
  beep();
  void reconnectNow().then(ok => {
    putStation(deviceId, { pingAck: me.pingAt, printer: printerField(), seen: Date.now() });
    if (ok) { toast(`${from} checked the printer: connected ✓`, 5000); return; }
    // Re-opening the Bluetooth chooser needs a tap on this device, so ask whoever is near it.
    openDialog(`<h3>🖨 Printer not connected</h3><p><b>${esc(from)}</b> is waiting for bills to print here.</p>
      <p>Switch the printer on, keep it close to this device, then tap <b>Connect printer</b>.</p>`, [
      { label: 'Later' },
      { label: 'Connect printer', primary: true, onClick: async () => {
        try { await printer.ensure(); toast(`Connected to ${printer.name}`); } catch (e) { toast(btErrorText(e), 6000, true); }
        heartbeat();
      } },
    ]);
  });
}

function beep() {
  navigator.vibrate?.([300, 150, 300, 150, 300]);
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx(); const t = ctx.currentTime;
    for (let i = 0; i < 3; i++) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = 1100; g.gain.value = 0.25;
      o.connect(g); g.connect(ctx.destination);
      o.start(t + i * 0.35); o.stop(t + i * 0.35 + 0.2);
    }
    setTimeout(() => ctx.close().catch(() => {}), 1500);
  } catch { /* sound not allowed; the vibration and dialog still show */ }
}

/* --------------------------- on the other devices --------------------------- */
export type StationState = 'ready' | 'asleep' | 'printer-off' | 'offline' | 'none';
export interface StationStatus { state: StationState; station?: Station }

const isOnline = (s: Station) => Date.now() - s.heardAt < OFFLINE_AFTER;
const canPrint = (s: Station) => s.printer === 'on' || s.printer === 'na';

export function stationStatus(): StationStatus {
  const all = app.stations;
  const online = all.filter(isOnline);
  const ready = online.find(s => canPrint(s) && s.screen !== 'off');
  if (ready) return { state: 'ready', station: ready };
  const asleep = online.find(s => s.screen === 'off');
  if (asleep) return { state: 'asleep', station: asleep };
  if (online.length) return { state: 'printer-off', station: online[0] };
  if (all.length) return { state: 'offline', station: [...all].sort((a, b) => b.heardAt - a.heardAt)[0] };
  return { state: 'none' };
}

export function stationChip(): { cls: 'on' | 'off' | 'connecting'; text: string } {
  const { state, station } = stationStatus();
  if (state === 'ready') return { cls: 'on', text: `Station ready · ${station!.name}` };
  if (state === 'asleep') return { cls: 'connecting', text: 'Station screen OFF' };
  if (state === 'printer-off') return { cls: 'connecting', text: 'Station printer OFF' };
  if (state === 'offline') return { cls: 'off', text: 'Station OFFLINE' };
  return { cls: 'off', text: 'No print station' };
}

/** Short warning for places that send bills to the station; '' when all is well. */
export function stationWarning(): string {
  const { state, station } = stationStatus();
  if (state === 'asleep') return `The screen of ${station!.name} is off or the app is in the background, so bills may not print. Turn its screen on and keep the app open.`;
  if (state === 'printer-off') return `The printer at ${station!.name} is not connected. Bills will wait and print once it reconnects.`;
  if (state === 'offline') return `Print station ${station!.name} is offline (last seen ${fmtTime(station!.heardAt)}). Bills will wait until it is back.`;
  if (state === 'none') return 'No print station is set up. On the printing device, tick "This device is the print station" in Settings.';
  return '';
}

let waitingPing = 0;
export function alertStation(s: Station) {
  const at = Date.now();
  waitingPing = at;
  putStation(s.id, { pingAt: at, pingBy: device.deviceName });
  toast(`Alert sent to ${s.name}…`, 3000);
  setTimeout(() => {
    if (waitingPing !== at) return;
    waitingPing = 0;
    toast(`${s.name} did not answer. Check that the device is on and the app is open.`, 6000, true);
  }, 20000);
}

/** Sender side: report the station's answer to our alert. */
function checkPingAnswer() {
  if (!waitingPing) return;
  const s = app.stations.find(x => x.pingAck === waitingPing);
  if (!s) return;
  waitingPing = 0;
  if (canPrint(s)) toast(`${s.name} answered: printer connected ✓`, 4000);
  else toast(`${s.name} answered, but its printer is not connected. Someone there needs to switch it on and tap Connect.`, 7000, true);
}

export function showStationDialog() {
  const rows = app.stations.length ? [...app.stations].sort((a, b) => b.heardAt - a.heardAt).map(s => {
    const on = isOnline(s);
    const pr = !on ? '—' : s.printer === 'na' ? 'Ready (RawBT / system print)' : s.printer === 'on' ? `Connected ✓ ${esc(s.printerName)}` : s.printer === 'connecting' ? 'Connecting…' : '⚠ Not connected';
    return `<div class="st-row"><b>${esc(s.name)}</b><br>
      Device: ${on ? (s.screen === 'off' ? '🟡 Online, but screen OFF / app in background' : '🟢 Online, app open') : `🔴 Offline · last seen ${fmtTime(s.heardAt)}`}<br>Printer: ${pr}</div>`;
  }).join('') : '<p>No print station is set up yet.</p>';
  const target = stationStatus().station;
  openDialog(`<h3>Print station</h3>${rows}
    <p class="muted">"Alert station" makes the station beep and try its printer again. It cannot switch a device or printer on: if the station is offline, someone has to go to it.</p>`, [
    { label: 'Close' },
    ...(target ? [{ label: 'Alert station', primary: true, onClick: () => alertStation(target) }] : []),
  ]);
}

export function onStationsChanged() {
  handlePing();
  checkPingAnswer();
}
