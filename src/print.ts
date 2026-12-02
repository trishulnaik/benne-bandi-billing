import { device } from './device';
import { printer, btErrorText } from './printer';
import { buildBill, buildKitchen, receiptHTML, receiptsToBytes, type Receipt } from './receipt';
import type { Order } from './types';
import { $, bytesToB64, sleep, toast } from './util';

export interface PrintResult { ok: boolean; error?: string }

// Queue so rapid prints never interleave bytes on the printer.
let queue: Promise<unknown> = Promise.resolve();
export function printReceipts(receipts: Receipt[], label = 'Printed'): Promise<PrintResult> {
  const job = queue.then(() => doPrint(receipts, label));
  queue = job.catch(() => {});
  return job;
}

async function doPrint(receipts: Receipt[], label: string): Promise<PrintResult> {
  try {
    if (device.method === 'system') { systemPrint(receipts); return { ok: true }; }
    const bytes = receiptsToBytes(receipts);
    if (device.method === 'rawbt') {
      location.href = `intent:base64,${bytesToB64(bytes)}#Intent;scheme=rawbt;package=ru.a402d.rawbtprinter;end;`;
      await sleep(2000); // give RawBT time to take the job before the next one is handed over
      return { ok: true };
    }
    await printer.write(bytes);
    toast(label + ' ✓');
    return { ok: true };
  } catch (e) {
    console.error(e);
    const error = btErrorText(e);
    toast('Not printed: ' + error, 6000, true);
    return { ok: false, error };
  }
}

function systemPrint(receipts: Receipt[]) {
  $('#printArea').innerHTML = receipts.map(receiptHTML).join('');
  document.body.classList.add('printing');
  const done = () => { document.body.classList.remove('printing'); window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  setTimeout(() => window.print(), 50);
}

/** Print an order on THIS device's printer. */
export function printOrderHere(o: Order, { duplicate = false } = {}): Promise<PrintResult> {
  return printReceipts(orderReceipts(o, duplicate), `Token ${o.token} printed`);
}

/** Print several orders here as ONE job: one Bluetooth write, one RawBT intent or one system print dialog. */
export function printOrdersHere(orders: Order[], { duplicate = false } = {}): Promise<PrintResult> {
  return printReceipts(orders.flatMap(o => orderReceipts(o, duplicate)), `${orders.length} bills printed`);
}

function orderReceipts(o: Order, duplicate: boolean): Receipt[] {
  const jobs: Receipt[] = [];
  const copies = Math.min(3, Math.max(1, +device.copies || 1));
  for (let i = 0; i < copies; i++) jobs.push(buildBill(o, { duplicate: duplicate || i > 0 }));
  if (device.kitchenCopy && !duplicate) jobs.push(buildKitchen(o));
  return jobs;
}
