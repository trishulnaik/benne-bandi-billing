import { fetchAll, pruneBefore, saveShop, signOut } from '../cloud';
import { device, saveDevice, type DeviceSettings } from '../device';
import { printReceipts } from '../print';
import { btErrorText, btProblem, printer } from '../printer';
import { buildBill, buildTest, receiptHTML } from '../receipt';
import { app } from '../state';
import { updateWakeLock } from '../station';
import { leaveStation } from '../presence';
import type { Order, ShopSettings } from '../types';
import { $, $$, dayKey, download, openDialog, round2, toast } from '../util';
import { legacyAvailable, runLegacyImport } from '../migrate';

const NUMERIC = ['paperWidth', 'copies', 'chunkSize', 'chunkDelay'];
type Field = HTMLInputElement | HTMLSelectElement;

function fill(el: Field, v: unknown) {
  if (document.activeElement === el) return; // don't overwrite what someone is typing
  if (el instanceof HTMLInputElement && el.type === 'checkbox') el.checked = !!v; else el.value = String(v ?? '');
}
const read = (el: Field): string | boolean => (el instanceof HTMLInputElement && el.type === 'checkbox') ? el.checked : el.value.trim();

export function renderSettings() {
  $$<Field>('[data-dev]').forEach(el => fill(el, device[el.dataset.dev as keyof DeviceSettings]));
  $$<Field>('[data-shop]').forEach(el => fill(el, app.shop[el.dataset.shop as keyof ShopSettings]));
  $('#acctEmail').textContent = app.email;
  const problem = device.method === 'bluetooth' ? btProblem() : null;
  $('#btWarn').hidden = !problem; $('#btWarn').textContent = problem ?? '';
  $('#btControls').hidden = device.method !== 'bluetooth';
  $('#stationNote').hidden = !device.isStation;
  $('#legacyBox').hidden = !legacyAvailable();
  renderPrinterBox();
}

export function renderPrinterBox() {
  const st = printer.state();
  $('#prName').textContent = printer.known ? printer.name : 'No printer';
  $('#prStatus').textContent = st === 'on' ? 'Connected ✓' : 'Not connected';
  $('#btnConnect').textContent = st === 'on' ? 'Change printer' : 'Connect printer';
}

export function bindSettings(onDeviceChange: () => void) {
  $$<Field>('[data-dev]').forEach(el => el.addEventListener('change', () => {
    const k = el.dataset.dev as keyof DeviceSettings;
    let v: string | boolean | number = read(el);
    if (NUMERIC.includes(k)) v = Number(v);
    if (k === 'deviceCode') v = String(v).toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2) || device.deviceCode;
    (device as unknown as Record<string, unknown>)[k] = v; saveDevice();
    if (k === 'isStation') updateWakeLock();
    renderSettings(); onDeviceChange();
    toast('Saved on this device', 1300);
  }));
  $$<Field>('[data-shop]').forEach(el => el.addEventListener('change', () => {
    saveShop({ [el.dataset.shop!]: read(el) } as Partial<ShopSettings>);
    toast('Saved for all devices', 1300);
  }));

  $('#btnConnect').addEventListener('click', async () => {
    try { await printer.choose(); toast(`Connected to ${printer.name}`); } catch (e) { toast(btErrorText(e), 6000, true); }
  });
  $('#btnForget').addEventListener('click', async () => { await printer.forget(); toast('Printer forgotten'); });
  $('#btnTest').addEventListener('click', () => printReceipts([buildTest()], 'Test page printed'));
  $('#btnPreview').addEventListener('click', () => {
    const items = app.menu.filter(m => m.active).slice(0, 3).map((m, i) => ({ id: m.id, name: m.name, rate: m.rate, qty: i + 1, amount: round2(m.rate * (i + 1)) }));
    const sub = round2(items.reduce((a, i) => a + i.amount, 0));
    const sample: Order = {
      id: 'sample', token: (app.counter ?? 0) + 1, bill: 'SAMPLE', ts: Date.now(), day: dayKey(), status: 'pending',
      pay: 'UPI', customer: 'Sample', note: '', items, sub, disc: 0, total: sub,
    };
    openDialog(receiptHTML(buildBill(sample)), [{ label: 'Close', primary: true }]);
  });

  $('#btnSignOut').addEventListener('click', async () => {
    if (confirm('Sign out on this device? Unsynced orders stay saved and sync after the next sign-in.')) { await leaveStation(); await signOut(); }
  });
  $('#btnBackup').addEventListener('click', async () => {
    try {
      toast('Preparing backup…');
      const data = await fetchAll();
      download(`benne-backup-${dayKey()}.json`, JSON.stringify(data, null, 1), 'application/json');
      toast(`Backup downloaded (${data.orders.length} orders)`);
    } catch (e) { toast('Backup failed: ' + (e as Error).message, 6000, true); }
  });
  $('#btnPrune').addEventListener('click', async () => {
    const cutoff = dayKey(new Date(Date.now() - 180 * 864e5));
    if (!confirm('Permanently delete orders older than 180 days from ALL devices?\nDownload a backup first if you need them.')) return;
    try { const n = await pruneBefore(cutoff); toast(n ? `Deleted ${n} old orders` : 'No orders older than 180 days'); }
    catch (e) { toast('Failed: ' + (e as Error).message, 6000, true); }
  });
  $('#btnLegacy').addEventListener('click', () => runLegacyImport(true));
}
