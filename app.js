'use strict';
/* Benne Bandi — billing & token app with direct Bluetooth (ESC/POS) printing.
 * Pure static site: no server. Data lives in localStorage on the device. */

/* =========================================================================
 * Utilities
 * ========================================================================= */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const pad = n => String(n).padStart(2, '0');
const dayKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const round2 = n => Math.round((+n || 0) * 100) / 100;
const money = n => { n = round2(n); return Number.isInteger(n) ? String(n) : n.toFixed(2); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
function fmtTime(ts) {
  const d = new Date(ts); let h = d.getHours(); const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12;
  return `${h}:${pad(d.getMinutes())} ${ap}`;
}
const fmtDate = ts => { const d = new Date(ts); return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`; };
const fmtDay = key => key.split('-').reverse().join('/');
function withTimeout(p, ms, msg) {
  let t; return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(msg)), ms); })]).finally(() => clearTimeout(t));
}
function concatBytes(parts) {
  const len = parts.reduce((a, p) => a + p.length, 0); const out = new Uint8Array(len); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; } return out;
}
function bytesToB64(bytes) {
  let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/* =========================================================================
 * State
 * ========================================================================= */
const STORE_KEY = 'bennebandi.v1';
const DEFAULT_MENU = [
  ['Benne Dosa', 80], ['Benne Masala Dosa', 90], ['Ghee Roast Dosa', 90], ['Ghee Idli', 55],
  ['Ghee Podi Idli', 65], ['Paramannam (Extra)', 20], ['Water (500ml)', 10], ['Plain idli', 50],
];
const DEFAULT_SETTINGS = {
  shopName: 'BENNE BANDI', tagline: 'Mini Hotel', address: '', phone: '', gstin: '',
  footer: 'Thank you! Visit again.', tokenReset: 'daily',
  method: 'bluetooth', paperWidth: 58, renderMode: 'text', copies: 1, kitchenCopy: false, autoCut: true,
  chunkSize: 100, chunkDelay: 15,
};
const NUMERIC_SETTINGS = ['paperWidth', 'copies', 'chunkSize', 'chunkDelay'];

function freshState() {
  return {
    v: 1,
    menu: DEFAULT_MENU.map(([name, rate]) => ({ id: uid(), name, rate, active: true })),
    orders: [],
    settings: { ...DEFAULT_SETTINGS },
    token: { day: dayKey(), last: 0 },
    lastBill: 0,
  };
}
function normalize(s) {
  if (!s || !Array.isArray(s.menu)) return null;
  s.settings = { ...DEFAULT_SETTINGS, ...(s.settings || {}) };
  s.orders = Array.isArray(s.orders) ? s.orders : [];
  s.token = s.token || { day: dayKey(), last: 0 };
  s.lastBill = s.lastBill || 0;
  return s;
}
function loadState() {
  try { const s = normalize(JSON.parse(localStorage.getItem(STORE_KEY))); if (s) return s; } catch { /* ignore */ }
  return freshState();
}
let state = loadState();

function persist() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); return true; }
  catch { toast('Could not save! Storage may be full: download a backup, then delete old orders.', 7000, true); return false; }
}

function tokenDayExpired() { return state.settings.tokenReset === 'daily' && state.token.day !== dayKey(); }
function peekToken() { return tokenDayExpired() ? 1 : state.token.last + 1; }
function takeToken() {
  if (tokenDayExpired()) state.token = { day: dayKey(), last: 0 };
  state.token.last += 1; state.token.day = dayKey();
  return state.token.last;
}

/* =========================================================================
 * Receipt model — rendered to ESC/POS text, raster image, or HTML
 * ========================================================================= */
const ASCII_MAP = { '₹': 'Rs.', '–': '-', '—': '-', '×': 'x', '·': '-', '‘': "'", '’': "'", '“': '"', '”': '"', '…': '...', '•': '*' };
const cleanText = s => String(s ?? '').replace(/[₹–—×·‘’“”…•]/g, c => ASCII_MAP[c]).replace(/[\r\t]/g, ' ');

function wrap(s, w) {
  w = Math.max(1, w); const out = [];
  for (const para of String(s).split('\n')) {
    let line = '';
    for (let word of para.split(/\s+/).filter(Boolean)) {
      while (word.length > w) { if (line) { out.push(line); line = ''; } out.push(word.slice(0, w)); word = word.slice(w); }
      if (!word) continue;
      if (!line) line = word;
      else if (line.length + 1 + word.length <= w) line += ' ' + word;
      else { out.push(line); line = word; }
    }
    out.push(line);
  }
  return out;
}

class Receipt {
  constructor(cols) { this.cols = cols; this.ops = []; }
  width(size) { return size === 'big' ? Math.floor(this.cols / 2) : this.cols; }
  raw(lines, o = {}) {
    this.ops.push({ t: 'text', lines, align: o.align || 'left', bold: !!o.bold, size: o.size || 'normal' }); return this;
  }
  add(text, o = {}) { return this.raw(wrap(cleanText(text), this.width(o.size)), o); }
  center(text, o = {}) { return this.add(text, { ...o, align: 'center' }); }
  rule(ch = '-') { return this.raw([ch.repeat(this.cols)]); }
  pair(left, right, o = {}) {
    const W = this.width(o.size); left = cleanText(left); right = cleanText(right);
    const ls = wrap(left, Math.max(1, W - right.length - 1)); const i = ls.length - 1;
    ls[i] = ls[i].padEnd(W - right.length) + right;
    return this.raw(ls, o);
  }
  colW() { const c = this.cols; const amt = c >= 48 ? 11 : 9, qty = c >= 48 ? 6 : 4; return { name: c - amt - qty, qty, amt }; }
  itemHeader() { const w = this.colW(); return this.raw(['Item'.padEnd(w.name) + 'Qty'.padStart(w.qty) + 'Amount'.padStart(w.amt)], { bold: true }); }
  item(name, qty, amt) {
    const w = this.colW(); const nl = wrap(cleanText(name), w.name - 1);
    nl[0] = nl[0].padEnd(w.name) + String(qty).padStart(w.qty) + String(amt).padStart(w.amt);
    return this.raw(nl);
  }
  feed(n = 1) { this.ops.push({ t: 'feed', n }); return this; }
}

const paperCols = () => (+state.settings.paperWidth === 80 ? 48 : 32);
const paperDots = () => (+state.settings.paperWidth === 80 ? 576 : 384);

function shopHeader(r) {
  const s = state.settings;
  r.center(s.shopName || 'BILL', { bold: true, size: 'big' });
  if (s.tagline) r.center(s.tagline);
  if (s.address) r.center(s.address);
  if (s.phone) r.center('Ph: ' + s.phone);
  if (s.gstin) r.center('GSTIN: ' + s.gstin);
  r.rule();
}

function buildBill(o, { duplicate = false } = {}) {
  const s = state.settings; const r = new Receipt(paperCols());
  shopHeader(r);
  r.center(`TOKEN ${o.token}`, { bold: true, size: 'big' });
  if (o.status === 'cancelled') r.center('*** CANCELLED ***', { bold: true });
  else if (duplicate) r.center('(Duplicate copy)');
  r.pair(`Bill #${o.bill}`, `${fmtDate(o.ts)} ${fmtTime(o.ts)}`);
  if (o.customer) r.add('Customer: ' + o.customer);
  r.rule(); r.itemHeader(); r.rule();
  for (const it of o.items) r.item(it.name, it.qty, money(it.amount));
  r.rule();
  if (o.disc) { r.pair('Subtotal', money(o.sub)); r.pair('Discount', '-' + money(o.disc)); }
  r.pair('TOTAL', 'Rs.' + money(o.total), { bold: true, size: 'tall' });
  r.pair('Paid by', o.pay);
  if (o.note) r.add('Note: ' + o.note);
  r.rule();
  if (s.footer) r.center(s.footer);
  r.feed(3);
  return r;
}

function buildKitchen(o) {
  const r = new Receipt(paperCols());
  r.center('KITCHEN', { bold: true });
  r.center(`TOKEN ${o.token}`, { bold: true, size: 'big' });
  r.center(`${fmtTime(o.ts)}${o.customer ? ' - ' + o.customer : ''}`);
  r.rule();
  for (const it of o.items) r.pair(it.name, 'x' + it.qty, { bold: true, size: 'tall' });
  if (o.note) { r.rule(); r.add('NOTE: ' + o.note, { bold: true }); }
  r.feed(3);
  return r;
}

function dayStats(day) {
  const all = state.orders.filter(o => o.day === day);
  const valid = all.filter(o => o.status !== 'cancelled');
  const cancelled = all.filter(o => o.status === 'cancelled');
  const byPay = {}; const items = new Map();
  for (const o of valid) {
    byPay[o.pay] = round2((byPay[o.pay] || 0) + o.total);
    for (const it of o.items) {
      const e = items.get(it.name) || { name: it.name, qty: 0, amount: 0 };
      e.qty += it.qty; e.amount = round2(e.amount + it.amount); items.set(it.name, e);
    }
  }
  const total = round2(valid.reduce((a, o) => a + o.total, 0));
  return {
    all, valid, count: valid.length, total, byPay,
    disc: round2(valid.reduce((a, o) => a + (o.disc || 0), 0)),
    qty: valid.reduce((a, o) => a + o.items.reduce((b, i) => b + i.qty, 0), 0),
    cancelledCount: cancelled.length, cancelledValue: round2(cancelled.reduce((a, o) => a + o.total, 0)),
    pending: valid.filter(o => o.status === 'pending').length,
    items: [...items.values()].sort((a, b) => b.amount - a.amount),
  };
}

function buildReport(day) {
  const st = dayStats(day); const r = new Receipt(paperCols());
  shopHeader(r);
  r.center('DAILY SALES REPORT', { bold: true });
  r.center(fmtDay(day));
  r.rule();
  r.pair('Bills', String(st.count));
  r.pair('Items sold', String(st.qty));
  if (st.cancelledCount) r.pair('Cancelled', `${st.cancelledCount} (Rs.${money(st.cancelledValue)})`);
  if (st.disc) r.pair('Discounts given', 'Rs.' + money(st.disc));
  r.rule();
  for (const [p, v] of Object.entries(st.byPay)) r.pair(p, 'Rs.' + money(v));
  r.pair('TOTAL SALES', 'Rs.' + money(st.total), { bold: true, size: 'tall' });
  r.rule(); r.itemHeader(); r.rule();
  for (const it of st.items) r.item(it.name, it.qty, money(it.amount));
  r.rule();
  r.center(`Printed ${fmtDate(Date.now())} ${fmtTime(Date.now())}`);
  r.feed(3);
  return r;
}

function buildTest() {
  const r = new Receipt(paperCols());
  shopHeader(r);
  r.center('PRINTER TEST', { bold: true, size: 'big' });
  r.center('If you can read this,');
  r.center('the printer works!');
  r.rule();
  r.add('1234567890'.repeat(5).slice(0, r.cols));
  r.pair('Paper', `${state.settings.paperWidth} mm / ${r.cols} chars`);
  r.pair('Style', state.settings.renderMode === 'image' ? 'Image' : 'Text');
  r.pair('Bold + tall', 'Rs.123', { bold: true, size: 'tall' });
  r.rule();
  r.center(`${fmtDate(Date.now())} ${fmtTime(Date.now())}`);
  r.feed(3);
  return r;
}

/* ---------- ESC/POS text renderer ---------- */
const ESC = 0x1b, GS = 0x1d;
function asciiBytes(s) { const out = []; for (const ch of s) { const c = ch.codePointAt(0); out.push(c >= 32 && c < 127 ? c : 0x3f); } return out; }

function escposText(r) {
  const b = [ESC, 0x40];
  for (const op of r.ops) {
    if (op.t === 'feed') { b.push(ESC, 0x64, op.n); continue; }
    b.push(ESC, 0x61, op.align === 'center' ? 1 : op.align === 'right' ? 2 : 0);
    b.push(ESC, 0x45, op.bold ? 1 : 0);
    b.push(GS, 0x21, op.size === 'big' ? 0x11 : op.size === 'tall' ? 0x01 : 0x00);
    for (const line of op.lines) { b.push(...asciiBytes(line), 0x0a); }
  }
  b.push(ESC, 0x61, 0, ESC, 0x45, 0, GS, 0x21, 0);
  return Uint8Array.from(b);
}

/* ---------- Raster (image) renderer: supports ₹, Kannada, anything the browser can draw ---------- */
function receiptCanvas(r, dots) {
  const charW = dots / r.cols; const fs = Math.floor(charW / 0.6); const lh = Math.round(fs * 1.22);
  const font = (bold, px) => `${bold ? 'bold ' : ''}${px}px "Courier New", Courier, monospace`;
  let h = 8;
  for (const op of r.ops) h += op.t === 'feed' ? op.n * lh : op.lines.length * lh * (op.size === 'normal' ? 1 : 2);
  const cv = document.createElement('canvas'); cv.width = dots; cv.height = h + 8;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.fillStyle = '#000'; ctx.textBaseline = 'top';
  let y = 4;
  for (const op of r.ops) {
    if (op.t === 'feed') { y += op.n * lh; continue; }
    const sx = op.size === 'big' ? 2 : 1, sy = op.size === 'normal' ? 1 : 2;
    ctx.font = font(op.bold, fs);
    for (const line of op.lines) {
      const text = line.replace(/Rs\./g, '₹');
      const w = ctx.measureText(text).width * sx;
      const x = op.align === 'center' ? (dots - w) / 2 : op.align === 'right' ? dots - w : 0;
      ctx.setTransform(sx, 0, 0, sy, Math.max(0, x), y);
      ctx.fillText(text, 0, 0);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      y += lh * sy;
    }
  }
  return cv;
}
function escposRaster(cv) {
  const w = cv.width, h = cv.height, bw = Math.ceil(w / 8);
  const px = cv.getContext('2d').getImageData(0, 0, w, h).data;
  const parts = [Uint8Array.of(ESC, 0x40)]; const BAND = 64;
  for (let y0 = 0; y0 < h; y0 += BAND) {
    const bh = Math.min(BAND, h - y0); const band = new Uint8Array(8 + bw * bh);
    band.set([GS, 0x76, 0x30, 0x00, bw & 255, bw >> 8, bh & 255, bh >> 8]);
    let o = 8;
    for (let y = y0; y < y0 + bh; y++) {
      for (let xb = 0; xb < bw; xb++) {
        let byte = 0;
        for (let bit = 0; bit < 8; bit++) {
          const x = xb * 8 + bit; if (x >= w) continue;
          const i = (y * w + x) * 4; const lum = px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114;
          if (lum < 140) byte |= 0x80 >> bit;
        }
        band[o++] = byte;
      }
    }
    parts.push(band);
  }
  return concatBytes(parts);
}

function receiptsToBytes(receipts) {
  const parts = [];
  for (const r of receipts) {
    parts.push(state.settings.renderMode === 'image' ? escposRaster(receiptCanvas(r, paperDots())) : escposText(r));
    if (state.settings.autoCut) parts.push(Uint8Array.of(GS, 0x56, 0x42, 0x00)); // feed & partial cut
  }
  return concatBytes(parts);
}

/* ---------- HTML renderer (preview + system print) ---------- */
function receiptHTML(r) {
  const out = [];
  for (const op of r.ops) {
    if (op.t === 'feed') { out.push('<div class="rc-gap"></div>'); continue; }
    const cls = ['rc', op.align === 'center' ? 'c' : op.align === 'right' ? 'r' : '', op.bold ? 'b' : '', op.size !== 'normal' ? op.size : ''].join(' ');
    for (const line of op.lines) out.push(`<div class="${cls}">${esc(line.replace(/Rs\./g, '₹')) || ' '}</div>`);
  }
  const pw = +state.settings.paperWidth === 80 ? '72mm' : '48mm';
  return `<div class="receipt" style="--cols:${r.cols};--pw:${pw}">${out.join('')}</div>`;
}

/* =========================================================================
 * Bluetooth printer driver (Web Bluetooth, BLE GATT)
 * ========================================================================= */
const BT_SERVICES = [
  '000018f0-0000-1000-8000-00805f9b34fb', // most common Chinese thermal printers (char 2af1)
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2', // generic BLE printers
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
const LS_PRINTER_ID = 'bb.printerId', LS_PRINTER_NAME = 'bb.printerName';
const lsGet = k => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* ignore */ } };

function isIOS() { return /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); }
function btProblem() {
  if (!window.isSecureContext) return 'Bluetooth printing needs a secure https:// link. Open the app from its https address.';
  if (!('bluetooth' in navigator)) {
    if (isIOS()) return 'iPhone/iPad browsers cannot use Bluetooth. Install the free "Bluefy – Web BLE Browser" app from the App Store and open this link inside it.';
    return 'This browser does not support Bluetooth. Open this link in Google Chrome (Android / Windows / Mac) or Microsoft Edge, or switch the print method to "RawBT app".';
  }
  return null;
}

const printer = {
  device: null, char: null, state: 'off',
  get connected() { return !!(this.device && this.device.gatt && this.device.gatt.connected && this.char); },
  get name() { return (this.device && this.device.name) || lsGet(LS_PRINTER_NAME) || 'Printer'; },

  async choose() {
    const p = btProblem(); if (p) throw new Error(p);
    const device = await navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: BT_SERVICES });
    await this.attach(device);
  },
  async attach(device) {
    if (this.device && this.device !== device) this.disconnect();
    this.device = device; this.char = null;
    device.removeEventListener('gattserverdisconnected', onBtDisconnected);
    device.addEventListener('gattserverdisconnected', onBtDisconnected);
    lsSet(LS_PRINTER_ID, device.id); lsSet(LS_PRINTER_NAME, device.name || 'Printer');
    await this.connect();
  },
  async connect() {
    setChip('connecting');
    try {
      let lastErr;
      for (let attempt = 0; attempt < 2; attempt++) {           // BLE connects often fail once; retry
        try {
          const server = await withTimeout(this.device.gatt.connect(), 12000, 'Printer did not respond. Is it switched on and close by?');
          this.char = await findWritable(server);
          if (!this.char) {
            server.disconnect();
            throw new Error('Connected, but no print channel found. This printer may be "Bluetooth Classic" only: use the RawBT app method in Settings.');
          }
          setChip(); return;
        } catch (e) { lastErr = e; if (/no print channel/.test(e.message)) break; await sleep(400); }
      }
      throw lastErr;
    } catch (e) { this.char = null; setChip(); throw e; }
  },
  async remembered() {
    const id = lsGet(LS_PRINTER_ID);
    if (!id || !navigator.bluetooth || !navigator.bluetooth.getDevices) return null;
    try { return (await navigator.bluetooth.getDevices()).find(d => d.id === id) || null; } catch { return null; }
  },
  async ensure() {
    if (this.connected) return;
    if (this.device) { await this.connect(); return; }
    const d = await this.remembered();
    if (d) { try { await this.attach(d); return; } catch { /* fall through to chooser */ } }
    await this.choose();
  },
  async write(bytes) {
    await this.ensure();
    const c = this.char; const noResp = c.properties.writeWithoutResponse;
    let size = Math.max(20, +state.settings.chunkSize || 100); const delay = +state.settings.chunkDelay || 0;
    const send = chunk => (noResp && c.writeValueWithoutResponse) ? c.writeValueWithoutResponse(chunk)
      : c.writeValueWithResponse ? c.writeValueWithResponse(chunk) : c.writeValue(chunk);
    for (let i = 0; i < bytes.length;) {
      const chunk = bytes.slice(i, i + size);
      try { await send(chunk); }
      catch (e) {
        // Packet too big for this printer's BLE MTU → drop to the universally safe 20 bytes and retry
        if (size > 20 && this.connected) { size = 20; state.settings.chunkSize = 20; persist(); continue; }
        throw e;
      }
      i += chunk.length;
      if (noResp && delay) await sleep(delay);
    }
  },
  disconnect() { try { this.device && this.device.gatt && this.device.gatt.disconnect(); } catch { /* ignore */ } },
  async forget() {
    this.disconnect();
    try { this.device && this.device.forget && await this.device.forget(); } catch { /* ignore */ }
    this.device = null; this.char = null; lsSet(LS_PRINTER_ID, null); lsSet(LS_PRINTER_NAME, null); setChip();
  },
};
function onBtDisconnected() { printer.char = null; setChip(); }

async function findWritable(server) {
  const services = await server.getPrimaryServices();
  const rank = u => { const i = BT_SERVICES.indexOf(u); return i < 0 ? 99 : i; };
  services.sort((a, b) => rank(a.uuid) - rank(b.uuid));
  for (const s of services) {
    let chars; try { chars = await s.getCharacteristics(); } catch { continue; }
    const c = chars.find(ch => ch.properties.writeWithoutResponse) || chars.find(ch => ch.properties.write);
    if (c) return c;
  }
  return null;
}

function btErrorText(e) {
  if (!e) return 'Unknown printer error';
  if (e.name === 'NotFoundError') return 'No printer selected.';
  if (e.name === 'SecurityError') return 'Tap "Connect printer" first, then print again.';
  if (e.name === 'NetworkError') return 'Lost connection to printer. Make sure it is on and close by, then try again.';
  return e.message || String(e);
}

/* =========================================================================
 * Print pipeline (queued so rapid orders never interleave)
 * ========================================================================= */
let printQueue = Promise.resolve();
function printReceipts(receipts, label = 'Printed') {
  const job = printQueue.then(() => doPrint(receipts, label));
  printQueue = job.catch(() => {});
  return job;
}
async function doPrint(receipts, label) {
  const method = state.settings.method;
  try {
    if (method === 'system') { systemPrint(receipts); return true; }
    const bytes = receiptsToBytes(receipts);
    if (method === 'rawbt') {
      location.href = `intent:base64,${bytesToB64(bytes)}#Intent;scheme=rawbt;package=ru.a402d.rawbtprinter;end;`;
      return true;
    }
    await printer.write(bytes);
    toast(label + ' ✓');
    return true;
  } catch (e) {
    console.error(e);
    toast('Not printed: ' + btErrorText(e), 6000, true);
    return false;
  }
}
function systemPrint(receipts) {
  $('#printArea').innerHTML = receipts.map(receiptHTML).join('');
  document.body.classList.add('printing');
  const done = () => { document.body.classList.remove('printing'); window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  setTimeout(() => window.print(), 50);
}

function printOrder(o, { duplicate = false } = {}) {
  const jobs = [];
  const copies = Math.min(3, Math.max(1, +state.settings.copies || 1));
  for (let i = 0; i < copies; i++) jobs.push(buildBill(o, { duplicate: duplicate || i > 0 }));
  if (state.settings.kitchenCopy && !duplicate) jobs.push(buildKitchen(o));
  return printReceipts(jobs, `Token ${o.token} printed`);
}

/* =========================================================================
 * UI helpers
 * ========================================================================= */
let toastTimer;
function toast(msg, ms = 2600, isErr = false) {
  const t = $('#toast'); t.textContent = msg; t.classList.toggle('err', isErr); t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}
function openDialog(html, buttons) {
  const dlg = $('#dlg'); $('#dlgBody').innerHTML = html;
  const act = $('#dlgActions'); act.innerHTML = '';
  for (const b of buttons) {
    const el = document.createElement('button'); el.type = 'button'; el.className = 'btn ' + (b.primary ? 'primary' : 'soft');
    el.textContent = b.label; el.onclick = () => { dlg.close(); b.onClick && b.onClick(); }; act.appendChild(el);
  }
  dlg.showModal();
}
function setChip(force) {
  const st = force || (printer.connected ? 'on' : 'off');
  printer.state = st;
  const chip = $('#printerChip'); if (!chip) return;
  const method = state.settings.method;
  chip.className = 'chip ' + (method === 'bluetooth' ? st : 'on');
  $('#chipText').textContent = method === 'rawbt' ? 'RawBT' : method === 'system' ? 'System print'
    : st === 'on' ? printer.name : st === 'connecting' ? 'Connecting…' : 'Connect printer';
  const prName = $('#prName'); if (!prName) return;
  prName.textContent = printer.device || lsGet(LS_PRINTER_ID) ? printer.name : 'No printer';
  $('#prStatus').textContent = st === 'on' ? 'Connected ✓' : st === 'connecting' ? 'Connecting…' : 'Not connected';
  $('#btnConnect').textContent = st === 'on' ? 'Change printer' : 'Connect printer';
}
function updateHeader() {
  const s = state.settings;
  $('#hdrName').textContent = s.shopName || 'Billing';
  $('#hdrTag').textContent = `${s.tagline ? s.tagline + ' · ' : ''}Billing & Advance Tokens`;
  document.title = `${s.shopName || 'Billing'} Billing`;
}
function updatePendingBadge() {
  const n = state.orders.filter(o => o.day === dayKey() && o.status === 'pending').length;
  const b = $('#pendingBadge'); b.hidden = !n; b.textContent = n;
}
function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1000);
}

/* =========================================================================
 * Tabs
 * ========================================================================= */
const renderers = { order: renderOrder, menu: renderMenu, orders: renderOrders, report: renderReport, settings: renderSettings };
let currentTab = 'order';
function showTab(name) {
  if (!renderers[name]) name = 'order';
  currentTab = name;
  $$('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  $$('.view').forEach(v => { v.hidden = v.id !== 'tab-' + name; });
  renderers[name]();
  try { sessionStorage.setItem('bb.tab', name); } catch { /* ignore */ }
}

/* =========================================================================
 * New Order
 * ========================================================================= */
const cart = new Map();
let payMode = 'Cash';
let busy = false;

function renderOrder() {
  const items = state.menu.filter(m => m.active);
  $('#itemGrid').innerHTML = items.length ? items.map(m => {
    const q = cart.get(m.id) || 0;
    return `<button type="button" class="item ${q ? 'in' : ''}" data-id="${m.id}">
      <span class="item-name">${esc(m.name)}</span><span class="item-rate">₹${money(m.rate)}</span>
      ${q ? `<span class="badge">${q}</span>` : ''}</button>`;
  }).join('') : '<p class="muted">No active items. Add or show items in <b>Menu &amp; Rates</b>.</p>';
  $('#nextToken').textContent = `Next token: ${peekToken()}`;
  renderCart();
}
function cartTotals() {
  const lines = [];
  for (const [id, qty] of cart) {
    const m = state.menu.find(x => x.id === id);
    if (!m || qty <= 0) { cart.delete(id); continue; }
    lines.push({ id, name: m.name, rate: +m.rate, qty, amount: round2(m.rate * qty) });
  }
  const sub = round2(lines.reduce((a, l) => a + l.amount, 0));
  const disc = round2(Math.min(sub, Math.max(0, +$('#discount').value || 0)));
  return { lines, sub, disc, total: round2(sub - disc), count: lines.reduce((a, l) => a + l.qty, 0) };
}
function renderCart() {
  const { lines, sub, disc, total, count } = cartTotals();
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
  for (const s of ['#btnSave', '#btnSavePrint', '#mbarPrint']) $(s).disabled = !count || busy;
}
function bump(id, d) {
  const q = (cart.get(id) || 0) + d;
  if (q <= 0) cart.delete(id); else cart.set(id, q);
  if (navigator.vibrate) navigator.vibrate(8);
  renderOrder();
}
async function saveOrder(print) {
  if (busy) return;
  const { lines, sub, disc, total } = cartTotals();
  if (!lines.length) return;
  busy = true;
  const order = {
    id: uid(), token: takeToken(), bill: ++state.lastBill, ts: Date.now(), day: dayKey(),
    items: lines.map(({ id, name, rate, qty, amount }) => ({ id, name, rate, qty, amount })),
    sub, disc, total, pay: payMode,
    customer: $('#custName').value.trim(), note: $('#orderNote').value.trim(), status: 'pending',
  };
  state.orders.push(order);
  persist();
  cart.clear(); $('#custName').value = ''; $('#orderNote').value = ''; $('#discount').value = '';
  busy = false;
  renderOrder(); updatePendingBadge();
  toast(`Token ${order.token} saved · ₹${money(total)}`);
  if (print) await printOrder(order);
}

/* =========================================================================
 * Menu
 * ========================================================================= */
function renderMenu() {
  $('#menuList').innerHTML = state.menu.length ? state.menu.map(m => `
    <div class="menu-row ${m.active ? '' : 'off'}">
      <div class="menu-info">
        <input class="name-input" value="${esc(m.name)}" data-name="${m.id}" maxlength="40" aria-label="Item name">
        <small>${m.active ? 'Active' : 'Hidden'}</small>
      </div>
      <input class="rate-input" type="number" inputmode="decimal" min="0" step="any" value="${m.rate}" data-rate="${m.id}" aria-label="Rate">
      <button type="button" class="btn soft" data-toggle="${m.id}">${m.active ? 'Hide' : 'Show'}</button>
      <button type="button" class="icon-btn" data-del="${m.id}" aria-label="Delete ${esc(m.name)}" title="Delete">✕</button>
    </div>`).join('') : '<p class="muted">No items yet.</p>';
}

/* =========================================================================
 * Orders
 * ========================================================================= */
let ordersFilter = 'all';
const STATUS_LABEL = { pending: 'Pending', served: 'Served', cancelled: 'Cancelled' };
function renderOrders() {
  const day = $('#ordersDate').value || dayKey();
  const list = state.orders.filter(o => o.day === day && (ordersFilter === 'all' || o.status === ordersFilter)).sort((a, b) => b.ts - a.ts);
  $('#ordersList').innerHTML = list.length ? list.map(o => `
    <div class="order ${o.status}">
      <button type="button" class="order-token" data-view="${o.id}" title="View bill"><small>TOKEN</small>${o.token}</button>
      <div>
        <div class="order-top"><b>Bill #${o.bill}</b> · ${fmtTime(o.ts)} · ${esc(o.pay)}${o.customer ? ' · ' + esc(o.customer) : ''}
          <span class="pill ${o.status}">${STATUS_LABEL[o.status]}</span></div>
        <div class="order-items">${o.items.map(i => `${esc(i.name)} ×${i.qty}`).join(', ')}</div>
        ${o.note ? `<div class="muted">Note: ${esc(o.note)}</div>` : ''}
      </div>
      <div class="order-amt">₹${money(o.total)}</div>
      <div class="order-actions">
        ${o.status === 'pending' ? `<button type="button" class="btn primary sm" data-serve="${o.id}">Mark served</button>` : ''}
        ${o.status === 'served' ? `<button type="button" class="btn soft sm" data-unserve="${o.id}">Undo served</button>` : ''}
        <button type="button" class="btn soft sm" data-reprint="${o.id}">Reprint</button>
        ${o.status !== 'cancelled' ? `<button type="button" class="btn danger sm" data-cancel="${o.id}">Cancel</button>` : ''}
      </div>
    </div>`).join('') : `<p class="muted empty">No ${ordersFilter === 'all' ? '' : STATUS_LABEL[ordersFilter].toLowerCase() + ' '}orders on ${fmtDay(day)}.</p>`;
}
const findOrder = id => state.orders.find(o => o.id === id);

/* =========================================================================
 * Report
 * ========================================================================= */
function renderReport() {
  const day = $('#reportDate').value || dayKey(); const st = dayStats(day);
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
  const day = $('#reportDate').value || dayKey();
  const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = [['Bill', 'Token', 'Date', 'Time', 'Customer', 'Items', 'Payment', 'Subtotal', 'Discount', 'Total', 'Status', 'Note']];
  for (const o of state.orders.filter(x => x.day === day).sort((a, b) => a.ts - b.ts)) {
    rows.push([o.bill, o.token, fmtDay(o.day), fmtTime(o.ts), o.customer, o.items.map(i => `${i.name} x${i.qty}`).join('; '), o.pay, o.sub, o.disc, o.total, o.status, o.note]);
  }
  download(`sales-${day}.csv`, '﻿' + rows.map(r => r.map(q).join(',')).join('\r\n'), 'text/csv');
}

/* =========================================================================
 * Settings
 * ========================================================================= */
function renderSettings() {
  $$('[data-set]').forEach(el => {
    const v = state.settings[el.dataset.set];
    if (el.type === 'checkbox') el.checked = !!v; else el.value = String(v ?? '');
  });
  const method = state.settings.method;
  const problem = method === 'bluetooth' ? btProblem() : null;
  $('#btWarn').hidden = !problem; $('#btWarn').textContent = problem || '';
  $('#btControls').hidden = method !== 'bluetooth';
  setChip();
}
function onSettingChange(el) {
  const k = el.dataset.set;
  let v = el.type === 'checkbox' ? el.checked : el.value;
  if (NUMERIC_SETTINGS.includes(k)) v = +v;
  if (typeof v === 'string') v = v.trim();
  state.settings[k] = v; persist();
  updateHeader();
  if (k === 'method' || k === 'tokenReset') renderSettings();
  toast('Saved', 1200);
}

/* =========================================================================
 * Event wiring
 * ========================================================================= */
function bind() {
  $('.tabs').addEventListener('click', e => { const b = e.target.closest('.tab'); if (b) showTab(b.dataset.tab); });

  // printer chip
  $('#printerChip').addEventListener('click', async () => {
    if (state.settings.method !== 'bluetooth') { showTab('settings'); return; }
    if (printer.connected) { showTab('settings'); return; }
    try { await printer.ensure(); toast(`Connected to ${printer.name}`); } catch (e) { toast(btErrorText(e), 6000, true); }
  });

  // new order
  $('#itemGrid').addEventListener('click', e => { const b = e.target.closest('.item'); if (b) bump(b.dataset.id, 1); });
  $('#cartList').addEventListener('click', e => {
    const inc = e.target.closest('[data-inc]'), dec = e.target.closest('[data-dec]');
    if (inc) bump(inc.dataset.inc, 1); if (dec) bump(dec.dataset.dec, -1);
  });
  $('#discount').addEventListener('input', renderCart);
  $('#paySeg').addEventListener('click', e => {
    const b = e.target.closest('[data-pay]'); if (!b) return;
    payMode = b.dataset.pay; $$('#paySeg button').forEach(x => x.classList.toggle('active', x === b));
  });
  $('#btnClear').addEventListener('click', () => { cart.clear(); $('#discount').value = ''; renderOrder(); });
  $('#btnSave').addEventListener('click', () => saveOrder(false));
  $('#btnSavePrint').addEventListener('click', () => saveOrder(true));
  $('#mbarPrint').addEventListener('click', () => saveOrder(true));
  $('#mbarInfo').addEventListener('click', () => $('#cartCard').scrollIntoView({ behavior: 'smooth' }));

  // menu
  $('#menuList').addEventListener('change', e => {
    const t = e.target;
    if (t.dataset.rate) {
      const m = state.menu.find(x => x.id === t.dataset.rate); const v = parseFloat(t.value);
      if (!m) return;
      if (!(v >= 0)) { t.value = m.rate; toast('Enter a valid rate', 2000, true); return; }
      m.rate = round2(v); persist(); toast(`${m.name}: ₹${money(m.rate)}`);
    } else if (t.dataset.name) {
      const m = state.menu.find(x => x.id === t.dataset.name); const v = t.value.trim();
      if (!m) return;
      if (!v) { t.value = m.name; return; }
      m.name = v; persist(); toast('Name updated');
    }
  });
  $('#menuList').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('input')) e.target.blur(); });
  $('#menuList').addEventListener('click', e => {
    const tg = e.target.closest('[data-toggle]'), del = e.target.closest('[data-del]');
    if (tg) { const m = state.menu.find(x => x.id === tg.dataset.toggle); m.active = !m.active; persist(); renderMenu(); }
    if (del) {
      const m = state.menu.find(x => x.id === del.dataset.del);
      if (m && confirm(`Delete "${m.name}" from the menu?\n(Old bills keep their items.)`)) {
        state.menu = state.menu.filter(x => x !== m); cart.delete(m.id); persist(); renderMenu();
      }
    }
  });
  $('#addItemForm').addEventListener('submit', e => {
    e.preventDefault();
    const name = $('#newName').value.trim(), rate = parseFloat($('#newRate').value);
    if (!name || !(rate >= 0)) { toast('Enter item name and rate', 2000, true); return; }
    if (state.menu.some(m => m.name.toLowerCase() === name.toLowerCase())) { toast('That item already exists', 2000, true); return; }
    state.menu.push({ id: uid(), name, rate: round2(rate), active: true }); persist();
    $('#newName').value = ''; $('#newRate').value = ''; renderMenu(); toast(`Added ${name}`);
  });

  // orders
  $('#ordersDate').addEventListener('change', renderOrders);
  $('#ordersFilter').addEventListener('click', e => {
    const b = e.target.closest('[data-f]'); if (!b) return;
    ordersFilter = b.dataset.f; $$('#ordersFilter button').forEach(x => x.classList.toggle('active', x === b)); renderOrders();
  });
  $('#ordersList').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    const o = findOrder(b.dataset.view || b.dataset.serve || b.dataset.unserve || b.dataset.reprint || b.dataset.cancel); if (!o) return;
    if (b.dataset.view) {
      openDialog(receiptHTML(buildBill(o)), [{ label: 'Close' }, { label: 'Reprint', primary: true, onClick: () => printOrder(o, { duplicate: true }) }]);
    } else if (b.dataset.serve) { o.status = 'served'; persist(); renderOrders(); updatePendingBadge(); }
    else if (b.dataset.unserve) { o.status = 'pending'; persist(); renderOrders(); updatePendingBadge(); }
    else if (b.dataset.reprint) printOrder(o, { duplicate: true });
    else if (b.dataset.cancel) {
      if (confirm(`Cancel bill #${o.bill} (Token ${o.token}, ₹${money(o.total)})?\nIt will be removed from sales totals.`)) {
        o.status = 'cancelled'; o.cancelledAt = Date.now(); persist(); renderOrders(); updatePendingBadge(); toast(`Bill #${o.bill} cancelled`);
      }
    }
  });

  // report
  $('#reportDate').addEventListener('change', renderReport);
  $('#btnPrintReport').addEventListener('click', () => printReceipts([buildReport($('#reportDate').value || dayKey())], 'Report printed'));
  $('#btnCsv').addEventListener('click', exportCsv);

  // settings
  $$('[data-set]').forEach(el => el.addEventListener('change', () => onSettingChange(el)));
  $('#btnConnect').addEventListener('click', async () => {
    try { await printer.choose(); toast(`Connected to ${printer.name}`); } catch (e) { toast(btErrorText(e), 6000, true); }
  });
  $('#btnForget').addEventListener('click', async () => { await printer.forget(); toast('Printer forgotten'); });
  $('#btnTest').addEventListener('click', () => printReceipts([buildTest()], 'Test page printed'));
  $('#btnPreview').addEventListener('click', () => {
    const sample = {
      token: peekToken(), bill: state.lastBill + 1, ts: Date.now(), status: 'pending', pay: 'UPI', customer: 'Sample', note: '',
      items: state.menu.filter(m => m.active).slice(0, 3).map((m, i) => ({ name: m.name, rate: m.rate, qty: i + 1, amount: round2(m.rate * (i + 1)) })),
    };
    sample.sub = round2(sample.items.reduce((a, i) => a + i.amount, 0)); sample.disc = 0; sample.total = sample.sub;
    openDialog(receiptHTML(buildBill(sample)), [{ label: 'Close', primary: true }]);
  });
  $('#btnBackup').addEventListener('click', () => {
    download(`benne-backup-${dayKey()}.json`, JSON.stringify(state, null, 1), 'application/json'); toast('Backup downloaded');
  });
  $('#restoreFile').addEventListener('change', async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    try {
      const s = normalize(JSON.parse(await f.text()));
      if (!s) throw new Error('bad');
      if (!confirm(`Restore backup with ${s.menu.length} items and ${s.orders.length} orders?\nThis REPLACES all current data.`)) return;
      state = s; persist(); cart.clear(); updateHeader(); showTab(currentTab); updatePendingBadge(); toast('Backup restored');
    } catch { toast('That file is not a valid backup', 4000, true); }
  });
  $('#btnPrune').addEventListener('click', () => {
    const cutoff = dayKey(new Date(Date.now() - 90 * 864e5));
    const n = state.orders.filter(o => o.day < cutoff).length;
    if (!n) { toast('No orders older than 90 days'); return; }
    if (confirm(`Delete ${n} orders older than 90 days? Download a backup first if you need them.`)) {
      state.orders = state.orders.filter(o => o.day >= cutoff); persist(); toast(`Deleted ${n} old orders`);
    }
  });
  $('#btnReset').addEventListener('click', () => {
    if (confirm('Erase ALL menu items, orders and settings on this device?') && confirm('Are you sure? This cannot be undone.')) {
      state = freshState(); persist(); cart.clear(); updateHeader(); showTab('order'); updatePendingBadge(); toast('Reset done');
    }
  });

  $('#dlg').addEventListener('click', e => { if (e.target === $('#dlg')) $('#dlg').close(); });
}

/* =========================================================================
 * Boot
 * ========================================================================= */
async function tryAutoReconnect() {
  if (state.settings.method !== 'bluetooth' || btProblem()) return;
  const d = await printer.remembered();
  if (!d) return;
  try { await printer.attach(d); } catch { setChip(); }
}

function init() {
  $('#ordersDate').value = $('#reportDate').value = dayKey();
  bind(); updateHeader(); updatePendingBadge(); setChip();
  let tab = 'order'; try { tab = sessionStorage.getItem('bb.tab') || 'order'; } catch { /* ignore */ }
  showTab(tab);

  // new day while the app stays open → refresh token & dates
  let lastDay = dayKey();
  setInterval(() => {
    if (dayKey() === lastDay) return;
    lastDay = dayKey(); $('#ordersDate').value = $('#reportDate').value = lastDay;
    updatePendingBadge(); if (currentTab === 'order') renderOrder();
  }, 30000);

  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
  tryAutoReconnect();
}

if (typeof document !== 'undefined' && document.getElementById('itemGrid')) {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
}
