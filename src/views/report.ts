import { setWatchedDays } from '../cloud';
import { printReceipts } from '../print';
import { buildReport, dayStats } from '../receipt';
import { app, ordersFor } from '../state';
import { $, $in, dayKey, download, esc, fmtDay, fmtTime, money } from '../util';

export const reportDay = () => $in('#reportDate').value || dayKey();

export function renderReport() {
  const day = reportDay();
  if (!app.days.has(day)) { $('#reportBody').innerHTML = '<p class="muted empty">Loading…</p>'; return; }
  const st = dayStats(ordersFor(day));
  const avg = st.count ? st.total / st.count : 0;
  $('#reportBody').innerHTML = `
    <div class="tiles">
      <div class="tile main"><div class="k">Total sales</div><div class="v">₹${money(st.total)}</div></div>
      <div class="tile"><div class="k">Bills</div><div class="v">${st.count}</div></div>
      <div class="tile"><div class="k">Items sold</div><div class="v">${st.qty}</div></div>
      <div class="tile"><div class="k">Average bill</div><div class="v">₹${money(avg)}</div></div>
    </div>
    ${st.count ? `
    <h3>By payment</h3>
    <table class="tbl"><tbody>
      ${Object.entries(st.byPay).map(([p, v]) => `<tr><td>${esc(p)}</td><td class="n">₹${money(v)}</td></tr>`).join('')}
      ${st.disc ? `<tr><td class="muted">Discounts given</td><td class="n muted">₹${money(st.disc)}</td></tr>` : ''}
      ${st.cancelledCount ? `<tr><td class="muted">Cancelled bills (${st.cancelledCount}), not counted</td><td class="n muted">₹${money(st.cancelledValue)}</td></tr>` : ''}
      ${st.pending ? `<tr><td class="muted">Tokens still pending</td><td class="n muted">${st.pending}</td></tr>` : ''}
    </tbody></table>
    <h3>Item-wise sales</h3>
    <table class="tbl"><thead><tr><th>Item</th><th class="n">Qty</th><th class="n">Amount</th></tr></thead><tbody>
      ${st.items.map(i => `<tr><td>${esc(i.name)}</td><td class="n">${i.qty}</td><td class="n">₹${money(i.amount)}</td></tr>`).join('')}
    </tbody></table>` : `<p class="muted empty">No sales on ${fmtDay(day)}.</p>`}`;
}

function exportCsv() {
  const day = reportDay();
  const q = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows: unknown[][] = [['Bill', 'Token', 'Date', 'Time', 'Customer', 'Items', 'Payment', 'Subtotal', 'Discount', 'Total', 'Status', 'Device', 'Note']];
  for (const o of [...ordersFor(day)].sort((a, b) => a.ts - b.ts)) {
    rows.push([o.bill, o.token, fmtDay(o.day), fmtTime(o.ts), o.customer, o.items.map(i => `${i.name} x${i.qty}`).join('; '),
      o.pay, o.sub, o.disc, o.total, o.status, o.deviceName, o.note]);
  }
  download(`sales-${day}.csv`, '﻿' + rows.map(r => r.map(q).join(',')).join('\r\n'), 'text/csv');
}

export function bindReport() {
  $('#reportDate').addEventListener('change', () => { setWatchedDays([reportDay(), $in('#ordersDate').value]); renderReport(); });
  $('#btnPrintReport').addEventListener('click', () => printReceipts([buildReport(reportDay(), ordersFor(reportDay()))], 'Report printed'));
  $('#btnCsv').addEventListener('click', exportCsv);
}
