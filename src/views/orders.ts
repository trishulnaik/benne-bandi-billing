import { patchOrder, setWatchedDays } from '../cloud';
import { device } from '../device';
import { printOrderHere } from '../print';
import { buildBill, receiptHTML } from '../receipt';
import { app, ordersFor } from '../state';
import type { Order } from '../types';
import { $, $$, $in, dayKey, esc, fmtDay, fmtTime, money, openDialog, toast } from '../util';

let filter = 'all';
const LABEL: Record<string, string> = { pending: 'Pending', served: 'Served', cancelled: 'Cancelled' };

export const ordersDay = () => $in('#ordersDate').value || dayKey();

function printLine(o: Order): string {
  if (o.printPending) return '<div class="print-st wait">🖨 Waiting for print station…</div>';
  if (o.printError) return `<div class="print-st err">⚠ Print failed${o.printedBy ? ' at ' + esc(o.printedBy) : ''}: ${esc(o.printError)}</div>`;
  if (o.printedBy) return `<div class="print-st ok">✓ Printed at ${esc(o.printedBy)}</div>`;
  return '';
}

export function renderOrders() {
  const day = ordersDay();
  const list = ordersFor(day).filter(o => filter === 'all' || o.status === filter).sort((a, b) => b.ts - a.ts);
  $('#ordersList').innerHTML = list.length ? list.map(o => `
    <div class="order ${o.status}">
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
        <button type="button" class="btn soft sm" data-reprint="${o.id}">${o.printError ? 'Retry print' : 'Reprint'}</button>
        ${o.status !== 'cancelled' ? `<button type="button" class="btn danger sm" data-cancel="${o.id}">Cancel</button>` : ''}
      </div>
    </div>`).join('') : `<p class="muted empty">${app.days.has(day) ? `No ${filter === 'all' ? '' : LABEL[filter].toLowerCase() + ' '}orders on ${fmtDay(day)}.` : 'Loading…'}</p>`;
}

export function updatePendingBadge() {
  const n = ordersFor(dayKey()).filter(o => o.status === 'pending').length;
  const b = $('#pendingBadge'); b.hidden = !n; b.textContent = String(n);
}

function reprint(o: Order) {
  if (device.printOn === 'station') {
    patchOrder(o.id, { printPending: true, printDup: !o.printError, printReqAt: Date.now(), printError: '' });
    toast(`Token ${o.token} sent to print station`);
  } else printOrderHere(o, { duplicate: !o.printError });
}

export function bindOrders() {
  $('#ordersDate').addEventListener('change', () => { setWatchedDays([ordersDay(), $in('#reportDate').value]); renderOrders(); });
  $('#ordersFilter').addEventListener('click', e => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-f]'); if (!b) return;
    filter = b.dataset.f!; $$('#ordersFilter button').forEach(x => x.classList.toggle('active', x === b)); renderOrders();
  });
  $('#ordersList').addEventListener('click', e => {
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
