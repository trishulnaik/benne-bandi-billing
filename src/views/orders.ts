import { patchOrder, setWatchedDays } from '../cloud';
import { device } from '../device';
import { printOrderHere, printOrdersHere } from '../print';
import { buildBill, receiptHTML } from '../receipt';
import { app, ordersFor } from '../state';
import { MAX_AGE } from '../station';
import { stationStatus } from '../presence';
import type { Order } from '../types';
import { $, $$, $in, dayKey, esc, fmtDay, fmtTime, money, openDialog, toast } from '../util';

let filter = 'all';
let selecting = false;
const selected = new Set<string>();
let visible: Order[] = [];
const LABEL: Record<string, string> = { pending: 'Pending', served: 'Served', cancelled: 'Cancelled' };

export const ordersDay = () => $in('#ordersDate').value || dayKey();

/** A reprint is a duplicate only if this bill was actually printed before. */
const wasPrinted = (o: Order) => !!o.printedBy && !o.printError && !o.printPending;
const isStale = (o: Order) => !!o.printPending && Date.now() - (o.printReqAt ?? o.ts) > MAX_AGE;

function printLine(o: Order): string {
  if (isStale(o)) return '<div class="print-st err">⚠ Not printed: the print station did not pick this up within 30 min. Tap Retry print.</div>';
  if (o.printPending) {
    const st = stationStatus().state;
    const why = st === 'asleep' ? ' (station screen is OFF)' : st === 'offline' ? ' (station is OFFLINE)' : st === 'printer-off' ? ' (station printer is OFF)' : st === 'none' ? ' (no print station set up)' : '';
    return `<div class="print-st wait">🖨 Waiting for print station…${why}${o.printError ? ` (last try: ${esc(o.printError)}, retrying)` : ''}</div>`;
  }
  if (o.printError) return `<div class="print-st err">⚠ Print failed${o.printedBy ? ' at ' + esc(o.printedBy) : ''}: ${esc(o.printError)}</div>`;
  if (o.printedBy) return `<div class="print-st ok">✓ Printed at ${esc(o.printedBy)}</div>`;
  return '';
}

export function renderOrders() {
  const day = ordersDay();
  const list = ordersFor(day).filter(o => filter === 'all' || o.status === filter).sort((a, b) => b.ts - a.ts);
  visible = list;
  const ids = new Set(list.map(o => o.id));
  [...selected].forEach(id => { if (!ids.has(id)) selected.delete(id); });
  $('#ordersList').classList.toggle('selecting', selecting);
  $('#ordersList').innerHTML = list.length ? list.map(o => `
    <div class="order ${o.status}${selected.has(o.id) ? ' sel' : ''}" data-row="${o.id}">
      ${selecting ? `<input type="checkbox" class="order-check" data-pick="${o.id}" aria-label="Select token ${esc(o.token)}"${selected.has(o.id) ? ' checked' : ''}>` : ''}
      <button type="button" class="order-token" data-view="${o.id}" title="View bill"><small>TOKEN</small>${esc(o.token)}</button>
      <div>
        <div class="order-top"><b>Bill #${esc(o.bill)}</b> · ${fmtTime(o.ts)} · ${esc(o.pay)}${o.customer ? ' · ' + esc(o.customer) : ''}
          <span class="pill ${o.status}">${LABEL[o.status]}</span>${o.deviceName ? `<span class="muted">· ${esc(o.deviceName)}</span>` : ''}</div>
        <div class="order-items">${o.items.map(i => `${esc(i.name)} ×${i.qty}`).join(', ')}</div>
        ${o.note ? `<div class="muted">Note: ${esc(o.note)}</div>` : ''}
        ${printLine(o)}
      </div>
      <div class="order-amt">₹${money(o.total)}</div>
      <div class="order-actions">
        ${o.status === 'pending' ? `<button type="button" class="btn primary sm" data-serve="${o.id}">Mark served</button>` : ''}
        ${o.status === 'served' ? `<button type="button" class="btn soft sm" data-unserve="${o.id}">Undo served</button>` : ''}
        <button type="button" class="btn soft sm" data-reprint="${o.id}">${o.printError || isStale(o) ? 'Retry print' : 'Reprint'}</button>
        ${o.status !== 'cancelled' ? `<button type="button" class="btn danger sm" data-cancel="${o.id}">Cancel</button>` : ''}
      </div>
    </div>`).join('') : `<p class="muted empty">${app.days.has(day) ? `No ${filter === 'all' ? '' : LABEL[filter].toLowerCase() + ' '}orders on ${fmtDay(day)}.` : 'Loading…'}</p>`;
  renderBulkBar();
}

function renderBulkBar() {
  $('#bulkBar').hidden = !selecting;
  $('#btnSelect').textContent = selecting ? 'Done' : 'Select';
  if (!selecting) return;
  const picked = visible.filter(o => selected.has(o.id));
  $('#bulkCount').textContent = `${picked.length} selected`;
  const all = $in('#bulkAll');
  all.checked = !!visible.length && picked.length === visible.length;
  all.indeterminate = picked.length > 0 && picked.length < visible.length;
  const can: Record<string, boolean> = {
    serve: picked.some(o => o.status === 'pending'),
    unserve: picked.some(o => o.status === 'served'),
    reprint: picked.length > 0,
    cancel: picked.some(o => o.status !== 'cancelled'),
  };
  $$<HTMLButtonElement>('#bulkBar [data-bulk]').forEach(b => { b.disabled = !can[b.dataset.bulk!]; });
}

function setSelecting(on: boolean) {
  selecting = on; selected.clear(); renderOrders();
}

function bulk(action: string) {
  const picked = visible.filter(o => selected.has(o.id));
  if (action === 'serve') {
    const t = picked.filter(o => o.status === 'pending');
    t.forEach(o => patchOrder(o.id, { status: 'served' }));
    toast(`${t.length} order${t.length === 1 ? '' : 's'} marked served`);
  } else if (action === 'unserve') {
    const t = picked.filter(o => o.status === 'served');
    t.forEach(o => patchOrder(o.id, { status: 'pending' }));
    toast(`${t.length} order${t.length === 1 ? '' : 's'} moved back to pending`);
  } else if (action === 'reprint') {
    if (picked.length > 1 && !confirm(`Reprint ${picked.length} bills?`)) return;
    const t = [...picked].sort((a, b) => a.ts - b.ts);
    if (t.length === 1) reprint(t[0]);
    else if (device.printOn === 'station') {
      const now = Date.now();
      t.forEach((o, i) => patchOrder(o.id, { printPending: true, printDup: wasPrinted(o), printReqAt: now + i, printError: '' }));
      toast(`${t.length} bills sent to print station`);
    } else printOrdersHere(t, { duplicate: true });
  } else if (action === 'cancel') {
    const t = picked.filter(o => o.status !== 'cancelled');
    const sum = t.reduce((n, o) => n + o.total, 0);
    if (!confirm(`Cancel ${t.length} bill${t.length === 1 ? '' : 's'} (₹${money(sum)} total)?\nThey will be removed from sales totals on all devices.`)) return;
    const now = Date.now();
    t.forEach(o => patchOrder(o.id, { status: 'cancelled', cancelledAt: now, printPending: false }));
    toast(`${t.length} bill${t.length === 1 ? '' : 's'} cancelled`);
  } else return;
  setSelecting(false);
}

export function updatePendingBadge() {
  const n = ordersFor(dayKey()).filter(o => o.status === 'pending').length;
  const b = $('#pendingBadge'); b.hidden = !n; b.textContent = String(n);
}

function reprint(o: Order) {
  if (device.printOn === 'station') {
    patchOrder(o.id, { printPending: true, printDup: wasPrinted(o), printReqAt: Date.now(), printError: '' });
    toast(`Token ${o.token} sent to print station`);
  } else printOrderHere(o, { duplicate: wasPrinted(o) || !o.printPending && !o.printError && !o.printReqAt });
}

export function bindOrders() {
  $('#ordersDate').addEventListener('change', () => { setWatchedDays([ordersDay(), $in('#reportDate').value]); renderOrders(); });
  $('#ordersFilter').addEventListener('click', e => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-f]'); if (!b) return;
    filter = b.dataset.f!; $$('#ordersFilter button').forEach(x => x.classList.toggle('active', x === b)); renderOrders();
  });
  $('#btnSelect').addEventListener('click', () => setSelecting(!selecting));
  $in('#bulkAll').addEventListener('change', e => {
    if ((e.target as HTMLInputElement).checked) visible.forEach(o => selected.add(o.id)); else selected.clear();
    renderOrders();
  });
  $('#bulkBar').addEventListener('click', e => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-bulk]'); if (b) bulk(b.dataset.bulk!);
  });
  $('#ordersList').addEventListener('click', e => {
    if (selecting) {
      const row = (e.target as HTMLElement).closest<HTMLElement>('[data-row]'); if (!row) return;
      const id = row.dataset.row!;
      if (selected.has(id)) selected.delete(id); else selected.add(id);
      renderOrders();
      return;
    }
    const b = (e.target as HTMLElement).closest<HTMLElement>('button'); if (!b) return;
    const d = b.dataset;
    const o = ordersFor(ordersDay()).find(x => x.id === (d.view || d.serve || d.unserve || d.reprint || d.cancel));
    if (!o) return;
    if (d.view) openDialog(receiptHTML(buildBill(o)), [{ label: 'Close' }, { label: 'Reprint', primary: true, onClick: () => reprint(o) }]);
    else if (d.serve) patchOrder(o.id, { status: 'served' });
    else if (d.unserve) patchOrder(o.id, { status: 'pending' });
    else if (d.reprint) reprint(o);
    else if (d.cancel && confirm(`Cancel bill #${o.bill} (Token ${o.token}, ₹${money(o.total)})?\nIt will be removed from sales totals on all devices.`)) {
      patchOrder(o.id, { status: 'cancelled', cancelledAt: Date.now(), printPending: false });
      toast(`Bill #${o.bill} cancelled`);
    }
  });
}
