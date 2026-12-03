import { DEFAULT_SHOP, type MenuItem, type Order, type ShopSettings, type StationDoc } from './types';

/** In-memory mirror of the cloud data for the signed-in shop. Filled by cloud.ts listeners. */
export const app = {
  uid: '',
  email: '',
  menu: [] as MenuItem[],
  menuLoaded: false,
  shop: { ...DEFAULT_SHOP } as ShopSettings,
  days: new Map<string, Order[]>(),
  /** Last token number issued on the shared counter (for "Next token" preview); null = unknown. */
  counter: null as number | null,
  /** Writes made on this device that have not reached the server yet. */
  pendingWrites: 0,
  /** Print stations, with heardAt = this device's clock when it last heard from each one. */
  stations: [] as (StationDoc & { heardAt: number })[],
};

export type ChangeKind = 'menu' | 'orders' | 'shop' | 'counter' | 'sync' | 'stations' | 'menuEmptyOnServer';
type Listener = (kind: ChangeKind) => void;
const listeners: Listener[] = [];
export const onChange = (fn: Listener) => { listeners.push(fn); };
export const notify = (kind: ChangeKind) => { for (const fn of listeners) fn(kind); };

export const ordersFor = (day: string): Order[] => app.days.get(day) ?? [];
