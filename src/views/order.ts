import { allocateNumbers, putOrder } from '../cloud';
import { device, deviceId } from '../device';
import { printOrderHere } from '../print';
import { showStationDialog, stationWarning } from '../presence';
import { app } from '../state';
import type { Order } from '../types';
import { $, $$, $in, dayKey, esc, lsGet, money, round2, toast, uid } from '../util';

const cart = new Map<string, number>();
let payMode = 'Cash';
let busy = false;

export function nextTokenLabel(): string {
  if (!navigator.onLine) {
    const n = (Number(lsGet(`bb.offseq.${app.uid}.${app.shop.tokenReset === 'never' ? 'all' : dayKey()}`)) || 0) + 1;
    return `Offline · next ${(device.deviceCode || 'X').toUpperCase()}${n}`;
  }
  return app.counter == null ? 'Next token: …' : `Next token: ${app.counter + 1}`;
}

export function renderOrder() {
  const items = app.menu.filter(m => m.active);
  $('#itemGrid').innerHTML = !app.menuLoaded ? '<p class="muted">Loading menu…</p>' : items.length ? items.map(m => {
    const q = cart.get(m.id) || 0;
    return `<button type="button" class="item ${q ? 'in' : ''}" data-id="${m.id}">
      <span class="item-name">${esc(m.name)}</span><span class="item-rate">₹${money(m.rate)}</span>
      ${q ? `<span class="badge">${q}</span>` : ''}</button>`;
  }).join('') : '<p class="muted">No active items. Add or show items in <b>Menu &amp; Rates</b>.</p>';
  $('#nextToken').textContent = nextTokenLabel();
  renderCart();
}

function totals() {
  const lines = [];
  for (const [id, qty] of cart) {
    const m = app.menu.find(x => x.id === id);
    if (!m || qty <= 0) { if (app.menuLoaded) cart.delete(id); continue; }
    lines.push({ id, name: m.name, rate: +m.rate, qty, amount: round2(m.rate * qty) });
  }
  const sub = round2(lines.reduce((a, l) => a + l.amount, 0));
  const disc = round2(Math.min(sub, Math.max(0, +$in('#discount').value || 0)));
  return { lines, sub, disc, total: round2(sub - disc), count: lines.reduce((a, l) => a + l.qty, 0) };
}

function renderCart() {
  const { lines, sub, disc, total, count } = totals();
  $('#cartList').innerHTML = lines.length ? lines.map(l => `
    <div class="cart-row">
      <div class="cart-name">${esc(l.name)}<small>₹${money(l.rate)} each</small></div>
      <div class="stepper"><button type="button" data-dec="${l.id}" aria-label="Less">−</button><span>${l.qty}</span><button type="button" data-inc="${l.id}" aria-label="More">+</button></div>
      <div class="cart-amt">₹${money(l.amount)}</div>
    </div>`).join('') : '<p class="muted empty">Cart is empty. Tap items to add.</p>';
  $('#subRow').hidden = !disc;
  $('#subTotal').textContent = `₹${money(sub)}  − ₹${money(disc)}`;
  $('#grandTotal').textContent = '₹' + money(total);
  $('#mbarInfo').textContent = count ? `${count} item${count > 1 ? 's' : ''} · ₹${money(total)}` : 'Cart empty';
  $('#mbar').classList.toggle('show', count > 0);
  const printLabel = busy ? 'Saving…' : device.printOn === 'station' ? 'Save & Send to printer' : 'Save & Print';
  for (const s of ['#btnSavePrint', '#mbarPrint']) { const b = $<HTMLButtonElement>(s); b.disabled = !count || busy; b.textContent = printLabel; }
  $<HTMLButtonElement>('#btnSave').disabled = !count || busy;
  const warn = device.printOn === 'station' && !device.isStation ? stationWarning() : '';
  $('#stationWarn').hidden = !warn;
  if (warn) $('#stationWarn').innerHTML = `⚠ ${esc(warn)} <button type="button" class="linkish" id="btnStationInfo">Check / alert station</button>`;
}

function bump(id: string, d: number) {
  const q = (cart.get(id) || 0) + d;
  if (q <= 0) cart.delete(id); else cart.set(id, q);
  navigator.vibrate?.(8);
  renderOrder();
}

async function saveOrder(print: boolean) {
  if (busy) return;
  const { lines, sub, disc, total } = totals();
  if (!lines.length) return;
  busy = true; renderCart();
  try {
    const n = await allocateNumbers();
    const toStation = print && device.printOn === 'station';
    const order: Order = {
      id: uid(), token: n.token, bill: n.bill, offline: n.offline || undefined, ts: Date.now(), day: dayKey(),
      items: lines.map(({ id, name, rate, qty, amount }) => ({ id, name, rate, qty, amount })),
      sub, disc, total, pay: payMode,
      customer: $in('#custName').value.trim(), note: $in('#orderNote').value.trim(), status: 'pending',
      device: deviceId, deviceName: device.deviceName,
      printPending: toStation || undefined, printReqAt: toStation ? Date.now() : undefined,
    };
    putOrder(order);
    cart.clear(); $in('#custName').value = ''; $in('#orderNote').value = ''; $in('#discount').value = '';
    const warn = toStation ? stationWarning() : '';
    toast(`Token ${order.token} saved · ₹${money(total)}${toStation ? (warn ? ' · ⚠ station not ready, bill is waiting' : ' · sent to print station') : ''}${n.offline ? ' (offline, will sync)' : ''}`, warn ? 5000 : 3200, !!warn);
    busy = false; renderOrder();
    if (print && !toStation) await printOrderHere(order);
  } finally { busy = false; renderCart(); }
}

export function bindOrder() {
  $('#itemGrid').addEventListener('click', e => { const b = (e.target as HTMLElement).closest<HTMLElement>('.item'); if (b) bump(b.dataset.id!, 1); });
  $('#cartList').addEventListener('click', e => {
    const t = e.target as HTMLElement;
    const inc = t.closest<HTMLElement>('[data-inc]'), dec = t.closest<HTMLElement>('[data-dec]');
    if (inc) bump(inc.dataset.inc!, 1);
    if (dec) bump(dec.dataset.dec!, -1);
  });
  $('#discount').addEventListener('input', renderCart);
  $('#paySeg').addEventListener('click', e => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-pay]'); if (!b) return;
    payMode = b.dataset.pay!; $$('#paySeg button').forEach(x => x.classList.toggle('active', x === b));
  });
  $('#stationWarn').addEventListener('click', e => { if ((e.target as HTMLElement).id === 'btnStationInfo') showStationDialog(); });
  $('#btnClear').addEventListener('click', () => { cart.clear(); $in('#discount').value = ''; renderOrder(); });
  $('#btnSave').addEventListener('click', () => saveOrder(false));
  $('#btnSavePrint').addEventListener('click', () => saveOrder(true));
  $('#mbarPrint').addEventListener('click', () => saveOrder(true));
  $('#mbarInfo').addEventListener('click', () => $('#cartCard').scrollIntoView({ behavior: 'smooth' }));
}
