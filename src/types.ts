export type Status = 'pending' | 'served' | 'cancelled';

export interface MenuItem {
  id: string;
  name: string;
  rate: number;
  active: boolean;
  sort: number;
}

export interface OrderItem {
  id: string;
  name: string;
  rate: number;
  qty: number;
  amount: number;
}

export interface Order {
  id: string;
  /** Number when issued online (shared counter); "K3"-style string when issued offline on device K. */
  token: number | string;
  bill: number | string;
  offline?: boolean;
  ts: number;
  day: string;
  items: OrderItem[];
  sub: number;
  disc: number;
  total: number;
  pay: string;
  customer: string;
  note: string;
  status: Status;
  device?: string;
  deviceName?: string;
  cancelledAt?: number;
  /* print-station workflow */
  printPending?: boolean;
  printDup?: boolean;
  printReqAt?: number;
  printedBy?: string;
  printedAt?: number;
  printError?: string;
}

export interface ShopSettings {
  shopName: string;
  tagline: string;
  address: string;
  phone: string;
  gstin: string;
  footer: string;
  tokenReset: 'daily' | 'never';
}

export const DEFAULT_SHOP: ShopSettings = {
  shopName: 'BENNE BANDI',
  tagline: 'Mini Hotel',
  address: '',
  phone: '',
  gstin: '',
  footer: 'Thank you! Visit again.',
  tokenReset: 'daily',
};

export const DEFAULT_MENU: [string, number][] = [
  ['Benne Dosa', 80], ['Benne Masala Dosa', 90], ['Ghee Roast Dosa', 90], ['Ghee Idli', 55],
  ['Ghee Podi Idli', 65], ['Paramannam (Extra)', 20], ['Water (500ml)', 10], ['Plain idli', 50],
];
