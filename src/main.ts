import './styles.css';
import { configured, onAuth, setWatchedDays, startSync, stopSync, watchCounter } from './cloud';
import { device } from './device';
import { onEmptyCloudMenu } from './migrate';
import { heartbeat, onStationsChanged, showStationDialog, stationChip } from './presence';
import { onPrinterState, printer, btErrorText } from './printer';
import { app, onChange } from './state';
import { stationTick, updateWakeLock } from './station';
import { $, $$, $in, dayKey, toast } from './util';
import { bindAuth, renderAuth } from './views/auth';
import { bindMenu, renderMenu } from './views/menu';
import { bindOrder, renderOrder } from './views/order';
import { bindOrders, renderOrders, updatePendingBadge } from './views/orders';
import { bindReport, renderReport } from './views/report';
import { bindSettings, renderPrinterBox, renderSettings } from './views/settings';

const renderers: Record<string, () => void> = { order: renderOrder, menu: renderMenu, orders: renderOrders, report: renderReport, settings: renderSettings };
let currentTab = 'order';

function showTab(name: string) {
  if (!renderers[name]) name = 'order';
  currentTab = name;
  $$('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  $$('.view').forEach(v => { v.hidden = v.id !== 'tab-' + name; });
  renderers[name]();
  try { sessionStorage.setItem('bb.tab', name); } catch { /* ignore */ }
}

/* ------------------------------ header ---------------------------------- */
function renderHeader() {
  const s = app.shop;
  $('#hdrName').textContent = s.shopName || 'Billing';
  $('#hdrTag').textContent = `${s.tagline ? s.tagline + ' · ' : ''}Billing & Advance Tokens`;
  document.title = `${s.shopName || 'Billing'} Billing`;
}
function renderSyncChip() {
  const chip = $('#syncChip'); const n = app.pendingWrites;
  const online = navigator.onLine;
  chip.className = 'chip sync ' + (!online ? 'off' : n ? 'connecting' : 'on');
  $('#syncText').textContent = !online ? (n ? `Offline · ${n} to sync` : 'Offline') : n ? `Syncing ${n}…` : 'Synced';
  chip.title = !online ? 'No internet. Orders are saved on this device and will sync automatically.' : 'All changes saved to the cloud';
}
function renderPrinterChip(st: string = printer.state()) {
  let cls = 'on', text: string;
  if (device.printOn === 'station' && !device.isStation) ({ cls, text } = stationChip());
  else if (device.method === 'rawbt') text = 'RawBT';
  else if (device.method === 'system') text = 'System print';
  else {
    cls = st;
    text = st === 'on' ? (device.isStation ? 'Station · ' : '') + printer.name : st === 'connecting' ? 'Connecting…' : 'Connect printer';
  }
  $('#printerChip').className = 'chip ' + cls;
  $('#chipText').textContent = text;
}

/* ------------------------------ screens --------------------------------- */
function showScreen(which: 'boot' | 'login' | 'app' | 'config') {
  $('#bootScreen').hidden = which !== 'boot';
  $('#loginScreen').hidden = which !== 'login';
  $('#appRoot').hidden = which !== 'app';
  $('#configScreen').hidden = which !== 'config';
}

function init() {
  if (!configured) { showScreen('config'); return; }
  $in('#ordersDate').value = $in('#reportDate').value = dayKey();

  bindAuth(); bindOrder(); bindMenu(); bindOrders(); bindReport();
  bindSettings(() => { renderPrinterChip(); if (currentTab === 'order') renderOrder(); stationTick(); heartbeat(); });

  $('.tabs').addEventListener('click', e => { const b = (e.target as HTMLElement).closest<HTMLElement>('.tab'); if (b) showTab(b.dataset.tab!); });
  $('#printerChip').addEventListener('click', async () => {
    if (device.printOn === 'station' && !device.isStation) { showStationDialog(); return; }
    if (device.method !== 'bluetooth' || printer.connected) { showTab('settings'); return; }
    try { await printer.ensure(); toast(`Connected to ${printer.name}`); } catch (e) { toast(btErrorText(e), 6000, true); }
  });
  $('#syncChip').addEventListener('click', () => toast($('#syncChip').title, 3500));
  $('#dlg').addEventListener('click', e => { if (e.target === $('#dlg')) $<HTMLDialogElement>('#dlg').close(); });

  onPrinterState(st => { renderPrinterChip(st); renderPrinterBox(); heartbeat(); if (st === 'on') stationTick(); });

  onChange(kind => {
    if (kind === 'menuEmptyOnServer') { onEmptyCloudMenu(); return; }
    if (kind === 'shop') { renderHeader(); if (currentTab === 'settings') renderSettings(); }
    if (kind === 'sync') renderSyncChip();
    if (kind === 'stations') {
      onStationsChanged(); renderPrinterChip();
      if (currentTab === 'order' || currentTab === 'orders') renderers[currentTab]();
    }
    if (kind === 'orders') { updatePendingBadge(); stationTick(); }
    if ((kind === 'menu' && (currentTab === 'order' || currentTab === 'menu'))
      || (kind === 'orders' && (currentTab === 'orders' || currentTab === 'report'))
      || (kind === 'counter' && currentTab === 'order')) renderers[currentTab]();
  });

  const netChange = () => { renderSyncChip(); if (currentTab === 'order') renderOrder(); if (navigator.onLine) stationTick(); };
  window.addEventListener('online', netChange);
  window.addEventListener('offline', netChange);

  // station status depends on time since its last check-in, so refresh it even when nothing changes
  setInterval(() => {
    if (!app.uid || device.isStation || device.printOn !== 'station') return;
    renderPrinterChip();
    if (currentTab === 'order') renderOrder();
  }, 15000);

  // a new day while the app stays open → move dates, counters and listeners forward
  let lastDay = dayKey();
  setInterval(() => {
    if (dayKey() === lastDay) return;
    lastDay = dayKey();
    $in('#ordersDate').value = $in('#reportDate').value = lastDay;
    setWatchedDays([lastDay]); watchCounter(); updatePendingBadge();
    renderers[currentTab]();
  }, 30000);

  renderAuth();
  onAuth(user => {
    if (user) {
      startSync(user);
      showScreen('app');
      renderHeader(); renderSyncChip(); renderPrinterChip();
      let tab = 'order'; try { tab = sessionStorage.getItem('bb.tab') || 'order'; } catch { /* ignore */ }
      showTab(tab);
      printer.autoReconnect();
      updateWakeLock();
      heartbeat();
    } else {
      stopSync();
      showScreen('login');
      renderAuth();
    }
  });

  navigator.storage?.persist?.().catch(() => {});
  if ('serviceWorker' in navigator && import.meta.env.PROD) navigator.serviceWorker.register('sw.js').catch(() => {});
}

init();
