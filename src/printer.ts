/* Bluetooth thermal printer driver (Web Bluetooth / BLE GATT, ESC/POS). */
import { device, saveDevice } from './device';
import { lsGet, lsSet, sleep, withTimeout } from './util';

// Minimal Web Bluetooth typings (not in TS's DOM lib)
interface BTChar {
  properties: { write: boolean; writeWithoutResponse: boolean };
  writeValueWithoutResponse?(v: BufferSource): Promise<void>;
  writeValueWithResponse?(v: BufferSource): Promise<void>;
  writeValue(v: BufferSource): Promise<void>;
}
interface BTService { uuid: string; getCharacteristics(): Promise<BTChar[]> }
interface BTServer { connected: boolean; connect(): Promise<BTServer>; disconnect(): void; getPrimaryServices(): Promise<BTService[]> }
interface BTDevice extends EventTarget { id: string; name?: string; gatt?: BTServer; forget?(): Promise<void> }
interface BTApi {
  requestDevice(o: { acceptAllDevices: boolean; optionalServices: string[] }): Promise<BTDevice>;
  getDevices?(): Promise<BTDevice[]>;
}
const bt = (): BTApi | undefined => (navigator as unknown as { bluetooth?: BTApi }).bluetooth;

const BT_SERVICES = [
  '000018f0-0000-1000-8000-00805f9b34fb', // most common Chinese thermal printers
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
  '49535343-fe7d-4ae5-8fa9-9fafd205e455', // Microchip/ISSC transparent UART
  '0000ff00-0000-1000-8000-00805f9b34fb',
  '0000ffe0-0000-1000-8000-00805f9b34fb',
  '0000fff0-0000-1000-8000-00805f9b34fb',
  '0000ae30-0000-1000-8000-00805f9b34fb',
  '0000af30-0000-1000-8000-00805f9b34fb',
  '0000fee7-0000-1000-8000-00805f9b34fb',
  '0000ffb0-0000-1000-8000-00805f9b34fb',
  '6e400001-b5a3-f393-e0a9-e50e24dcca9e', // Nordic UART
];
const LS_ID = 'bb.printerId', LS_NAME = 'bb.printerName';

export const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export function btProblem(): string | null {
  if (!window.isSecureContext) return 'Bluetooth printing needs a secure https:// link.';
  if (!bt()) {
    if (isIOS()) return 'iPhone/iPad browsers cannot use Bluetooth. Install the free "Bluefy – Web BLE Browser" app and open this link inside it, or use "Send to print station".';
    return 'This browser does not support Bluetooth. Open this link in Google Chrome or Microsoft Edge, or switch the print method to "RawBT app".';
  }
  return null;
}

type ChipState = 'on' | 'off' | 'connecting';
let stateListener: (s: ChipState) => void = () => {};
export const onPrinterState = (fn: (s: ChipState) => void) => { stateListener = fn; };

async function findWritable(server: BTServer): Promise<BTChar | null> {
  const services = await server.getPrimaryServices();
  const rank = (u: string) => { const i = BT_SERVICES.indexOf(u); return i < 0 ? 99 : i; };
  services.sort((a, b) => rank(a.uuid) - rank(b.uuid));
  for (const s of services) {
    let chars: BTChar[];
    try { chars = await s.getCharacteristics(); } catch { continue; }
    const c = chars.find(ch => ch.properties.writeWithoutResponse) ?? chars.find(ch => ch.properties.write);
    if (c) return c;
  }
  return null;
}

class Printer {
  device: BTDevice | null = null;
  char: BTChar | null = null;
  private onDisc = () => { this.char = null; stateListener(this.state()); };

  get connected() { return !!(this.device?.gatt?.connected && this.char); }
  get name() { return this.device?.name || lsGet(LS_NAME) || 'Printer'; }
  get known() { return !!(this.device || lsGet(LS_ID)); }
  state(): ChipState { return this.connected ? 'on' : 'off'; }

  async choose() {
    const p = btProblem(); if (p) throw new Error(p);
    const d = await bt()!.requestDevice({ acceptAllDevices: true, optionalServices: BT_SERVICES });
    await this.attach(d);
  }
  async attach(d: BTDevice) {
    if (this.device && this.device !== d) this.disconnect();
    this.device = d; this.char = null;
    d.removeEventListener('gattserverdisconnected', this.onDisc);
    d.addEventListener('gattserverdisconnected', this.onDisc);
    lsSet(LS_ID, d.id); lsSet(LS_NAME, d.name || 'Printer');
    await this.connect();
  }
  async connect() {
    stateListener('connecting');
    try {
      let lastErr: unknown;
      for (let attempt = 0; attempt < 2; attempt++) { // BLE connects often fail once; retry
        try {
          const server = await withTimeout(this.device!.gatt!.connect(), 12000, 'Printer did not respond. Is it switched on and close by?');
          this.char = await findWritable(server);
          if (!this.char) {
            server.disconnect();
            throw new Error('Connected, but no print channel found. This printer may be "Bluetooth Classic" only: use the RawBT app method.');
          }
          stateListener('on'); return;
        } catch (e) {
          lastErr = e;
          if (e instanceof Error && /no print channel/.test(e.message)) break;
          await sleep(400);
        }
      }
      throw lastErr;
    } catch (e) { this.char = null; stateListener('off'); throw e; }
  }
  async remembered(): Promise<BTDevice | null> {
    const id = lsGet(LS_ID); const api = bt();
    if (!id || !api?.getDevices) return null;
    try { return (await api.getDevices()).find(d => d.id === id) ?? null; } catch { return null; }
  }
  async ensure() {
    if (this.connected) return;
    if (this.device) { await this.connect(); return; }
    const d = await this.remembered();
    if (d) { try { await this.attach(d); return; } catch { /* fall back to chooser */ } }
    await this.choose();
  }
  /** Reconnect to the already-paired printer without opening the chooser (works without a tap). */
  async reconnectSilently() {
    if (this.connected) return;
    if (this.device) { await this.connect(); return; }
    const d = await this.remembered();
    if (!d) throw new Error('No paired printer on this device. Tap "Connect printer".');
    await this.attach(d);
  }
  async write(bytes: Uint8Array) {
    await this.ensure();
    const c = this.char!; const noResp = c.properties.writeWithoutResponse;
    let size = Math.max(20, +device.chunkSize || 100); const delay = +device.chunkDelay || 0;
    const send = (chunk: Uint8Array<ArrayBuffer>) => (noResp && c.writeValueWithoutResponse) ? c.writeValueWithoutResponse(chunk)
      : c.writeValueWithResponse ? c.writeValueWithResponse(chunk) : c.writeValue(chunk);
    for (let i = 0; i < bytes.length;) {
      const chunk = new Uint8Array(bytes.subarray(i, i + size));
      // a write that never settles would block every later print, so cap it
      try { await withTimeout(send(chunk), 8000, 'Printer stopped responding. Is it on and close by?'); } catch (e) {
        // packet too big for this printer's BLE MTU → fall back to the universally safe 20 bytes
        if (size > 20 && this.connected) { size = 20; device.chunkSize = 20; saveDevice(); continue; }
        throw e;
      }
      i += chunk.length;
      if (noResp && delay) await sleep(delay);
    }
  }
  disconnect() { try { this.device?.gatt?.disconnect(); } catch { /* ignore */ } }
  async forget() {
    this.disconnect();
    try { await this.device?.forget?.(); } catch { /* ignore */ }
    this.device = null; this.char = null; lsSet(LS_ID, null); lsSet(LS_NAME, null); stateListener('off');
  }
  async autoReconnect() {
    if (device.method !== 'bluetooth' || btProblem()) return;
    const d = await this.remembered();
    if (d) { try { await this.attach(d); } catch { stateListener('off'); } }
  }
}
export const printer = new Printer();

export function btErrorText(e: unknown): string {
  if (!e) return 'Unknown printer error';
  const err = e as { name?: string; message?: string };
  if (err.name === 'NotFoundError') return 'No printer selected.';
  if (err.name === 'SecurityError') return 'Tap "Connect printer" on this device first.';
  if (err.name === 'NetworkError') return 'Lost connection to printer. Make sure it is on and close by.';
  return err.message || String(e);
}
