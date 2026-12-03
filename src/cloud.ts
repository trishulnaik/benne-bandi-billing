/* Firebase data layer. Firestore keeps a full offline copy on each device:
 * writes succeed instantly offline and sync when the internet returns. */
import { initializeApp } from 'firebase/app';
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword,
  sendPasswordResetEmail, signOut as fbSignOut, type User,
} from 'firebase/auth';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager, collection, doc, onSnapshot,
  setDoc, updateDoc, deleteDoc, writeBatch, runTransaction, query, where, getDocs,
  type Firestore, type Unsubscribe, type DocumentData, type WriteBatch,
} from 'firebase/firestore';
import { firebaseConfig } from './firebase-config';
import { app, notify } from './state';
import { device, deviceId } from './device';
import { DEFAULT_MENU, DEFAULT_SHOP, type MenuItem, type Order, type ShopSettings, type StationDoc } from './types';
import { dayKey, lsGet, lsSet, toast, uid, withTimeout } from './util';

export const configured = !firebaseConfig.apiKey.startsWith('REPLACE');
const fb = initializeApp(firebaseConfig);
export const auth = getAuth(fb);
const db: Firestore = initializeFirestore(fb, {
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
  ignoreUndefinedProperties: true,
});

const col = (name: string) => collection(db, 'shops', app.uid, name);
const ref = (name: string, id: string) => doc(db, 'shops', app.uid, name, id);

function onErr(e: unknown) {
  console.error(e);
  const code = (e as { code?: string }).code;
  if (code === 'permission-denied') toast('Access denied: please sign in again.', 6000, true);
}
const writeErr = (e: unknown) => { onErr(e); toast('Could not save to cloud: ' + ((e as Error).message || e), 6000, true); };

/* ------------------------------ auth ------------------------------------ */
export const onAuth = (fn: (u: User | null) => void) => onAuthStateChanged(auth, fn);
export const signIn = (email: string, pass: string) => signInWithEmailAndPassword(auth, email, pass);
export const signUp = (email: string, pass: string) => createUserWithEmailAndPassword(auth, email, pass);
export const resetPassword = (email: string) => sendPasswordResetEmail(auth, email);
export const signOut = () => fbSignOut(auth);

/* ----------------------------- listeners -------------------------------- */
let baseUnsubs: Unsubscribe[] = [];
const dayUnsubs = new Map<string, Unsubscribe>();
let counterUnsub: Unsubscribe | null = null;
let counterKeyWatched = '';
let emptyMenuReported = false;

export const counterKey = () => (app.shop.tokenReset === 'never' ? 'all' : dayKey());

export function startSync(user: User) {
  stopSync();
  app.uid = user.uid; app.email = user.email ?? '';
  baseUnsubs.push(onSnapshot(col('menu'), snap => {
    app.menu = snap.docs.map(d => ({ ...(d.data() as Omit<MenuItem, 'id'>), id: d.id }))
      .sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0) || a.name.localeCompare(b.name));
    app.menuLoaded = true;
    notify('menu');
    if (snap.empty && !snap.metadata.fromCache && !emptyMenuReported) { emptyMenuReported = true; notify('menuEmptyOnServer'); }
  }, onErr));
  baseUnsubs.push(onSnapshot(ref('settings', 'shop'), snap => {
    app.shop = { ...DEFAULT_SHOP, ...(snap.data() as Partial<ShopSettings> | undefined) };
    notify('shop');
    watchCounter();
  }, onErr));
  baseUnsubs.push(onSnapshot(col('stations'), snap => {
    // Judge liveness by when THIS device heard from a station, so phones with wrong clocks don't matter.
    const prev = new Map(app.stations.map(s => [s.id, s]));
    const now = Date.now();
    app.stations = snap.docs.map(d => {
      const s = { ...(d.data() as Omit<StationDoc, 'id'>), id: d.id };
      const old = prev.get(d.id);
      const fresh = !snap.metadata.fromCache && (!old || old.seen !== s.seen);
      return { ...s, heardAt: fresh ? now : old?.heardAt ?? Math.min(now, s.seen || 0) };
    });
    notify('stations');
  }, onErr));
  watchCounter();
  setWatchedDays([dayKey()]);
}

export function stopSync() {
  baseUnsubs.forEach(u => u()); baseUnsubs = [];
  dayUnsubs.forEach(u => u()); dayUnsubs.clear();
  counterUnsub?.(); counterUnsub = null; counterKeyWatched = '';
  emptyMenuReported = false;
  Object.assign(app, { uid: '', email: '', menu: [], menuLoaded: false, shop: { ...DEFAULT_SHOP }, counter: null, pendingWrites: 0, stations: [] });
  app.days.clear();
}

export function watchCounter() {
  if (!app.uid) return;
  const key = counterKey();
  if (key === counterKeyWatched) return;
  counterUnsub?.(); counterKeyWatched = key; app.counter = null;
  counterUnsub = onSnapshot(ref('counters', key), snap => {
    app.counter = snap.exists() ? Number(snap.data().n) || 0 : 0;
    notify('counter');
  }, onErr);
}

/** Keep live listeners only for the days currently on screen (today is always watched). */
export function setWatchedDays(days: string[]) {
  if (!app.uid) return;
  const want = new Set([dayKey(), ...days]);
  for (const [d, u] of dayUnsubs) if (!want.has(d)) { u(); dayUnsubs.delete(d); app.days.delete(d); }
  for (const d of want) {
    if (dayUnsubs.has(d)) continue;
    dayUnsubs.set(d, onSnapshot(query(col('orders'), where('day', '==', d)), { includeMetadataChanges: true }, snap => {
      app.days.set(d, snap.docs.map(x => ({ ...(x.data() as Order), id: x.id })));
      if (d === dayKey()) {
        const pending = snap.docs.filter(x => x.metadata.hasPendingWrites).length;
        if (pending !== app.pendingWrites) { app.pendingWrites = pending; notify('sync'); }
      }
      notify('orders');
    }, onErr));
  }
}

/* --------------------------- token numbers ------------------------------ */
/**
 * Online: a transaction on the shared counter guarantees two devices never get the same token.
 * Offline: the device issues tokens from its own series (e.g. K1, K2…) so they still can't clash.
 */
export async function allocateNumbers(): Promise<{ token: number | string; bill: number | string; offline: boolean }> {
  const key = counterKey();
  if (navigator.onLine) {
    try {
      return await withTimeout(runTransaction(db, async tx => {
        const tRef = ref('counters', key), bRef = ref('counters', 'bill');
        const t = await tx.get(tRef); const b = await tx.get(bRef);
        const token = (t.exists() ? Number(t.data().n) || 0 : 0) + 1;
        const bill = (b.exists() ? Number(b.data().n) || 0 : 0) + 1;
        tx.set(tRef, { n: token, updatedAt: Date.now() });
        tx.set(bRef, { n: bill, updatedAt: Date.now() });
        return { token, bill, offline: false };
      }), 5000, 'counter timeout');
    } catch (e) { console.warn('Online token failed, using offline series', e); }
  }
  const lsKey = `bb.offseq.${app.uid}.${key}`;
  const n = (Number(lsGet(lsKey)) || 0) + 1; lsSet(lsKey, String(n));
  const code = (device.deviceCode || 'X').toUpperCase();
  return { token: `${code}${n}`, bill: `${code}${n}`, offline: true };
}

/* ------------------------------ writes ---------------------------------- */
// Writes are not awaited: Firestore applies them locally at once and syncs in the background.
export function putOrder(o: Order) { setDoc(ref('orders', o.id), o).catch(writeErr); }
export function patchOrder(id: string, patch: Partial<Order>) { updateDoc(ref('orders', id), patch as DocumentData).catch(writeErr); }

export function addMenuItem(name: string, rate: number) {
  const sort = Math.max(0, ...app.menu.map(m => m.sort ?? 0)) + 1;
  const id = uid();
  setDoc(ref('menu', id), { name, rate, active: true, sort }).catch(writeErr);
}
export function patchMenuItem(id: string, patch: Partial<MenuItem>) { updateDoc(ref('menu', id), patch as DocumentData).catch(writeErr); }
export function deleteMenuItem(id: string) { deleteDoc(ref('menu', id)).catch(writeErr); }
export function saveShop(patch: Partial<ShopSettings>) { setDoc(ref('settings', 'shop'), patch, { merge: true }).catch(writeErr); }

export async function seedDefaultMenu() {
  // Fixed IDs make seeding idempotent: if two devices open a brand-new account at once,
  // they write the same 8 documents instead of creating duplicates.
  const b = writeBatch(db);
  DEFAULT_MENU.forEach(([name, rate], i) => b.set(ref('menu', `default-${i + 1}`), { name, rate, active: true, sort: i + 1 }));
  await b.commit();
}

/** Print station claims an order atomically so two stations never print the same bill. */
export async function claimPrint(id: string): Promise<Order | null> {
  return runTransaction(db, async tx => {
    const r = ref('orders', id); const s = await tx.get(r);
    if (!s.exists()) return null;
    const o = { ...(s.data() as Order), id };
    if (!o.printPending) return null;
    tx.update(r, { printPending: false, printedBy: device.deviceName, printedAt: Date.now(), printError: '' });
    return o;
  });
}

/* --------------------------- print stations ----------------------------- */
export function putStation(id: string, data: Partial<StationDoc>) {
  if (!app.uid) return;
  setDoc(ref('stations', id), data, { merge: true }).catch(onErr);
}
export function removeStation(id: string) {
  if (!app.uid) return Promise.resolve();
  return deleteDoc(ref('stations', id)).catch(onErr);
}

/* ------------------------------ bulk ops -------------------------------- */
async function commitInChunks(items: ((b: WriteBatch) => void)[]) {
  for (let i = 0; i < items.length; i += 400) {
    const b = writeBatch(db); items.slice(i, i + 400).forEach(fn => fn(b)); await b.commit();
  }
}

export async function fetchAll() {
  const [menu, orders] = await Promise.all([getDocs(col('menu')), getDocs(col('orders'))]);
  return {
    exportedAt: new Date().toISOString(), account: app.email, shop: app.shop,
    menu: menu.docs.map(d => ({ ...d.data(), id: d.id })),
    orders: orders.docs.map(d => ({ ...d.data(), id: d.id })),
  };
}

export async function pruneBefore(cutoffDay: string): Promise<number> {
  const snap = await getDocs(query(col('orders'), where('day', '<', cutoffDay)));
  await commitInChunks(snap.docs.map(d => (b: WriteBatch) => b.delete(d.ref)));
  return snap.size;
}

/** One-time upload of the data saved by v1 of the app (localStorage only). */
export interface LegacyState {
  menu: { id: string; name: string; rate: number; active: boolean }[];
  orders: Omit<Order, 'device' | 'deviceName'>[];
  settings: Partial<ShopSettings>;
  lastBill: number;
  token: { day: string; last: number };
}
export async function importLegacy(s: LegacyState, includeMenu: boolean) {
  const ops: ((b: WriteBatch) => void)[] = [];
  if (includeMenu) s.menu.forEach((m, i) => ops.push(b => b.set(ref('menu', m.id), { name: m.name, rate: m.rate, active: m.active, sort: i + 1 })));
  for (const o of s.orders) {
    ops.push(b => b.set(ref('orders', o.id), { ...o, device: deviceId, deviceName: device.deviceName + ' (old data)' }));
  }
  if (includeMenu) {
    const shop: Partial<ShopSettings> = {};
    for (const k of Object.keys(DEFAULT_SHOP) as (keyof ShopSettings)[]) if (s.settings[k] != null) (shop as Record<string, unknown>)[k] = s.settings[k];
    ops.push(b => b.set(ref('settings', 'shop'), shop, { merge: true }));
  }
  await commitInChunks(ops);
  // never move counters backwards
  await runTransaction(db, async tx => {
    const bRef = ref('counters', 'bill'), tRef = ref('counters', s.token.day);
    const b = await tx.get(bRef); const t = await tx.get(tRef);
    const curB = b.exists() ? Number(b.data().n) || 0 : 0, curT = t.exists() ? Number(t.data().n) || 0 : 0;
    if (s.lastBill > curB) tx.set(bRef, { n: s.lastBill, updatedAt: Date.now() });
    if (s.token.last > curT) tx.set(tRef, { n: s.token.last, updatedAt: Date.now() });
  });
}
