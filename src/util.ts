export const $ = <T extends HTMLElement = HTMLElement>(s: string, r: ParentNode = document): T => r.querySelector(s) as T;
export const $$ = <T extends HTMLElement = HTMLElement>(s: string, r: ParentNode = document): T[] => [...r.querySelectorAll(s)] as T[];
export const $in = (s: string) => $<HTMLInputElement>(s);

export const esc = (s: unknown): string =>
  String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
export const uid = (): string => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
export const pad = (n: number): string => String(n).padStart(2, '0');
export const dayKey = (d = new Date()): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const round2 = (n: unknown): number => Math.round((Number(n) || 0) * 100) / 100;
export const money = (n: unknown): string => { const v = round2(n); return Number.isInteger(v) ? String(v) : v.toFixed(2); };
export const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

export function fmtTime(ts: number): string {
  const d = new Date(ts); let h = d.getHours(); const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12;
  return `${h}:${pad(d.getMinutes())} ${ap}`;
}
export const fmtDate = (ts: number): string => { const d = new Date(ts); return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`; };
export const fmtDay = (key: string): string => key.split('-').reverse().join('/');

export function withTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  let t: ReturnType<typeof setTimeout>;
  return Promise.race([p, new Promise<never>((_, rej) => { t = setTimeout(() => rej(new Error(msg)), ms); })]).finally(() => clearTimeout(t));
}
export function concatBytes(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0)); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
export function bytesToB64(bytes: Uint8Array): string {
  let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export const lsGet = (k: string): string | null => { try { return localStorage.getItem(k); } catch { return null; } };
export const lsSet = (k: string, v: string | null): void => {
  try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* storage unavailable */ }
};

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function toast(msg: string, ms = 2600, isErr = false): void {
  const t = $('#toast'); t.textContent = msg; t.classList.toggle('err', isErr); t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

export interface DialogButton { label: string; primary?: boolean; onClick?: () => void }
export function openDialog(html: string, buttons: DialogButton[]): void {
  const dlg = $<HTMLDialogElement>('#dlg'); $('#dlgBody').innerHTML = html;
  const act = $('#dlgActions'); act.innerHTML = '';
  for (const b of buttons) {
    const el = document.createElement('button'); el.type = 'button'; el.className = 'btn ' + (b.primary ? 'primary' : 'soft');
    el.textContent = b.label; el.onclick = () => { dlg.close(); b.onClick?.(); }; act.appendChild(el);
  }
  dlg.showModal();
}

export function download(name: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1000);
}

/** Re-render a container without losing the focused input (live sync can re-render while someone is typing). */
export function renderKeepingFocus(container: HTMLElement, html: string): void {
  const active = document.activeElement as HTMLInputElement | null;
  const key = active && container.contains(active) ? [...active.attributes].find(a => a.name.startsWith('data-'))
    : undefined;
  const sel = key && active && 'selectionStart' in active ? [active.selectionStart, active.selectionEnd] : null;
  const typed = key && active ? active.value : null;
  container.innerHTML = html;
  if (key) {
    const el = container.querySelector<HTMLInputElement>(`[${key.name}="${CSS.escape(key.value)}"]`);
    if (el) {
      if (typed != null) el.value = typed;
      el.focus();
      try { if (sel && sel[0] != null) el.setSelectionRange(sel[0], sel[1]); } catch { /* number inputs */ }
    }
  }
}
