import { app } from './state';
import { device, paperCols, paperDots } from './device';
import type { Order } from './types';
import { concatBytes, esc, fmtDate, fmtDay, fmtTime, money, round2 } from './util';

/* ---------------------------------------------------------------------------
 * Receipt model: a list of formatted lines, rendered to ESC/POS text,
 * a raster image (for ₹ / Kannada), or HTML (preview + system print).
 * ------------------------------------------------------------------------- */
type Size = 'normal' | 'tall' | 'big';
type Align = 'left' | 'center' | 'right';
interface TextOp { t: 'text'; lines: string[]; align: Align; bold: boolean; size: Size }
interface FeedOp { t: 'feed'; n: number }
type Op = TextOp | FeedOp;
interface Style { align?: Align; bold?: boolean; size?: Size }

const ASCII_MAP: Record<string, string> = { '₹': 'Rs.', '–': '-', '—': '-', '×': 'x', '·': '-', '‘': "'", '’': "'", '“': '"', '”': '"', '…': '...', '•': '*' };
export const cleanText = (s: unknown) => String(s ?? '').replace(/[₹–—×·‘’“”…•]/g, c => ASCII_MAP[c]).replace(/[\r\t]/g, ' ');

export function wrap(s: string, w: number): string[] {
  w = Math.max(1, w); const out: string[] = [];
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

/** "Rs." → "₹", padded so right-aligned amounts keep their column (₹ is 2 chars shorter). */
const rupee = (line: string) => line.replace(/ Rs\./g, '   ₹').replace(/^Rs\./, '₹');

export class Receipt {
  ops: Op[] = [];
  constructor(public cols: number) {}
  width(size?: Size) { return size === 'big' ? Math.floor(this.cols / 2) : this.cols; }
  raw(lines: string[], o: Style = {}) {
    this.ops.push({ t: 'text', lines, align: o.align ?? 'left', bold: !!o.bold, size: o.size ?? 'normal' }); return this;
  }
  add(text: string, o: Style = {}) { return this.raw(wrap(cleanText(text), this.width(o.size)), o); }
  center(text: string, o: Style = {}) { return this.add(text, { ...o, align: 'center' }); }
  rule(ch = '-') { return this.raw([ch.repeat(this.cols)]); }
  pair(left: string, right: string, o: Style = {}) {
    const W = this.width(o.size); const l = cleanText(left), r = cleanText(right);
    const ls = wrap(l, Math.max(1, W - r.length - 1)); const i = ls.length - 1;
    ls[i] = ls[i].padEnd(W - r.length) + r;
    return this.raw(ls, o);
  }
  colW() { const c = this.cols; const amt = c >= 48 ? 11 : 9, qty = c >= 48 ? 6 : 4; return { name: c - amt - qty, qty, amt }; }
  itemHeader() { const w = this.colW(); return this.raw(['Item'.padEnd(w.name) + 'Qty'.padStart(w.qty) + 'Amount'.padStart(w.amt)], { bold: true }); }
  item(name: string, qty: number, amt: string) {
    const w = this.colW(); const nl = wrap(cleanText(name), w.name - 1);
    nl[0] = nl[0].padEnd(w.name) + String(qty).padStart(w.qty) + amt.padStart(w.amt);
    return this.raw(nl);
  }
  feed(n = 1) { this.ops.push({ t: 'feed', n }); return this; }
}

/* ---------------------------- builders ---------------------------------- */
function shopHeader(r: Receipt) {
  const s = app.shop;
  r.center(s.shopName || 'BILL', { bold: true, size: 'big' });
  if (s.tagline) r.center(s.tagline);
  if (s.address) r.center(s.address);
  if (s.phone) r.center('Ph: ' + s.phone);
  if (s.gstin) r.center('GSTIN: ' + s.gstin);
  r.rule();
}

export function buildBill(o: Order, { duplicate = false } = {}): Receipt {
  const r = new Receipt(paperCols());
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
  if (app.shop.footer) r.center(app.shop.footer);
  r.feed(3);
  return r;
}

export function buildKitchen(o: Order): Receipt {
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

export function dayStats(orders: Order[]) {
  const valid = orders.filter(o => o.status !== 'cancelled');
  const cancelled = orders.filter(o => o.status === 'cancelled');
  const byPay: Record<string, number> = {};
  const items = new Map<string, { name: string; qty: number; amount: number }>();
  for (const o of valid) {
    byPay[o.pay] = round2((byPay[o.pay] || 0) + o.total);
    for (const it of o.items) {
      const e = items.get(it.name) ?? { name: it.name, qty: 0, amount: 0 };
      e.qty += it.qty; e.amount = round2(e.amount + it.amount); items.set(it.name, e);
    }
  }
  return {
    count: valid.length,
    total: round2(valid.reduce((a, o) => a + o.total, 0)),
    byPay,
    disc: round2(valid.reduce((a, o) => a + (o.disc || 0), 0)),
    qty: valid.reduce((a, o) => a + o.items.reduce((b, i) => b + i.qty, 0), 0),
    cancelledCount: cancelled.length,
    cancelledValue: round2(cancelled.reduce((a, o) => a + o.total, 0)),
    pending: valid.filter(o => o.status === 'pending').length,
    items: [...items.values()].sort((a, b) => b.amount - a.amount),
  };
}

export function buildReport(day: string, orders: Order[]): Receipt {
  const st = dayStats(orders); const r = new Receipt(paperCols());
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

export function buildTest(): Receipt {
  const r = new Receipt(paperCols());
  shopHeader(r);
  r.center('PRINTER TEST', { bold: true, size: 'big' });
  r.center('If you can read this,');
  r.center('the printer works!');
  r.rule();
  r.add('1234567890'.repeat(5).slice(0, r.cols));
  r.pair('Device', device.deviceName);
  r.pair('Paper', `${device.paperWidth} mm / ${r.cols} chars`);
  r.pair('Style', device.renderMode === 'image' ? 'Image' : 'Text');
  r.pair('Bold + tall', 'Rs.123', { bold: true, size: 'tall' });
  r.rule();
  r.center(`${fmtDate(Date.now())} ${fmtTime(Date.now())}`);
  r.feed(3);
  return r;
}

/* ------------------------- ESC/POS text renderer ------------------------- */
const ESC = 0x1b, GS = 0x1d;
function asciiBytes(s: string): number[] {
  const out: number[] = [];
  for (const ch of s) { const c = ch.codePointAt(0)!; out.push(c >= 32 && c < 127 ? c : 0x3f); }
  return out;
}
export function escposText(r: Receipt): Uint8Array {
  const b: number[] = [ESC, 0x40];
  for (const op of r.ops) {
    if (op.t === 'feed') { b.push(ESC, 0x64, op.n); continue; }
    b.push(ESC, 0x61, op.align === 'center' ? 1 : op.align === 'right' ? 2 : 0);
    b.push(ESC, 0x45, op.bold ? 1 : 0);
    b.push(GS, 0x21, op.size === 'big' ? 0x11 : op.size === 'tall' ? 0x01 : 0x00);
    for (const line of op.lines) b.push(...asciiBytes(line), 0x0a);
  }
  b.push(ESC, 0x61, 0, ESC, 0x45, 0, GS, 0x21, 0);
  return Uint8Array.from(b);
}

/* -------------- raster renderer: prints ₹, Kannada, any script ----------- */
function receiptCanvas(r: Receipt, dots: number): HTMLCanvasElement {
  const charW = dots / r.cols; const fs = Math.floor(charW / 0.6); const lh = Math.round(fs * 1.22);
  let h = 8;
  for (const op of r.ops) h += op.t === 'feed' ? op.n * lh : op.lines.length * lh * (op.size === 'normal' ? 1 : 2);
  const cv = document.createElement('canvas'); cv.width = dots; cv.height = h + 8;
  const ctx = cv.getContext('2d')!;
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.fillStyle = '#000'; ctx.textBaseline = 'top';
  let y = 4;
  for (const op of r.ops) {
    if (op.t === 'feed') { y += op.n * lh; continue; }
    const sx = op.size === 'big' ? 2 : 1, sy = op.size === 'normal' ? 1 : 2;
    ctx.font = `${op.bold ? 'bold ' : ''}${fs}px "Courier New", Courier, monospace`;
    for (const line of op.lines) {
      const text = rupee(line);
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
function escposRaster(cv: HTMLCanvasElement): Uint8Array {
  const w = cv.width, h = cv.height, bw = Math.ceil(w / 8);
  const px = cv.getContext('2d')!.getImageData(0, 0, w, h).data;
  const parts: Uint8Array[] = [Uint8Array.of(ESC, 0x40)]; const BAND = 64;
  for (let y0 = 0; y0 < h; y0 += BAND) {
    const bh = Math.min(BAND, h - y0); const band = new Uint8Array(8 + bw * bh);
    band.set([GS, 0x76, 0x30, 0x00, bw & 255, bw >> 8, bh & 255, bh >> 8]);
    let o = 8;
    for (let y = y0; y < y0 + bh; y++) {
      for (let xb = 0; xb < bw; xb++) {
        let byte = 0;
        for (let bit = 0; bit < 8; bit++) {
          const x = xb * 8 + bit; if (x >= w) continue;
          const i = (y * w + x) * 4;
          if (px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114 < 140) byte |= 0x80 >> bit;
        }
        band[o++] = byte;
      }
    }
    parts.push(band);
  }
  return concatBytes(parts);
}

export function receiptsToBytes(receipts: Receipt[]): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const r of receipts) {
    parts.push(device.renderMode === 'image' ? escposRaster(receiptCanvas(r, paperDots())) : escposText(r));
    if (device.autoCut) parts.push(Uint8Array.of(GS, 0x56, 0x42, 0x00));
  }
  return concatBytes(parts);
}

/* --------------------------- HTML renderer ------------------------------- */
export function receiptHTML(r: Receipt): string {
  const out: string[] = [];
  for (const op of r.ops) {
    if (op.t === 'feed') { out.push('<div class="rc-gap"></div>'); continue; }
    const cls = ['rc', op.align === 'center' ? 'c' : op.align === 'right' ? 'r' : '', op.bold ? 'b' : '', op.size !== 'normal' ? op.size : ''].join(' ');
    for (const line of op.lines) out.push(`<div class="${cls}">${esc(rupee(line)) || ' '}</div>`);
  }
  const pw = +device.paperWidth === 80 ? '72mm' : '48mm';
  return `<div class="receipt" style="--cols:${r.cols};--pw:${pw}">${out.join('')}</div>`;
}
