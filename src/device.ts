import { lsGet, lsSet, uid } from './util';

/** Settings that belong to one physical device (its printer, its role), stored locally. */
export interface DeviceSettings {
  deviceName: string;
  /** 1–2 letters used for offline tokens, e.g. "K" → K1, K2… */
  deviceCode: string;
  method: 'bluetooth' | 'rawbt' | 'system';
  paperWidth: 58 | 80;
  renderMode: 'text' | 'image';
  copies: number;
  kitchenCopy: boolean;
  autoCut: boolean;
  chunkSize: number;
  chunkDelay: number;
  /** Where "Save & Print" sends the bill. */
  printOn: 'local' | 'station';
  /** This device auto-prints orders sent to the print station. */
  isStation: boolean;
}

const KEY = 'bb.device.v2';
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const code = LETTERS[Math.floor(Math.random() * LETTERS.length)];

export const DEFAULT_DEVICE: DeviceSettings = {
  deviceName: `Device ${code}`, deviceCode: code,
  method: 'bluetooth', paperWidth: 58, renderMode: 'text', copies: 1, kitchenCopy: false, autoCut: true,
  chunkSize: 100, chunkDelay: 15, printOn: 'local', isStation: false,
};

function load(): DeviceSettings {
  try {
    const s = JSON.parse(lsGet(KEY) || 'null');
    if (s && typeof s === 'object') return { ...DEFAULT_DEVICE, ...s };
  } catch { /* ignore */ }
  const fresh = { ...DEFAULT_DEVICE };
  lsSet(KEY, JSON.stringify(fresh));
  return fresh;
}

export const device: DeviceSettings = load();
export const saveDevice = () => lsSet(KEY, JSON.stringify(device));

export const deviceId: string = (() => {
  let id = lsGet('bb.deviceId');
  if (!id) { id = uid(); lsSet('bb.deviceId', id); }
  return id;
})();

export const paperCols = () => (+device.paperWidth === 80 ? 48 : 32);
export const paperDots = () => (+device.paperWidth === 80 ? 576 : 384);
