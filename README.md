# Benne Bandi Billing

Billing and token app for a mini hotel. Devices share data through a company login, billing keeps working offline, and bills print directly to Bluetooth thermal (ESC/POS) printers.

**Live app:** https://trishulnaik.github.io/benne-bandi-billing/

## Stack
- **Frontend:** Vite + TypeScript, plain DOM (no framework). Installable PWA.
- **Backend:** Firebase Auth (email/password) + Cloud Firestore with an offline persistent cache (free Spark plan, region asia-south1).
- **Hosting:** GitHub Pages, deployed by `.github/workflows/deploy.yml` on every push to `main`.

## Data model (`firestore.rules`: only the signed-in company account can access its shop)
```
shops/{uid}/menu/{itemId}        name, rate, active, sort
shops/{uid}/orders/{orderId}     token, bill, day, ts, items[], totals, pay, status, device, print-station fields
shops/{uid}/counters/{day|all}   n  (token counter, issued through a transaction)
shops/{uid}/counters/bill        n  (bill number counter)
shops/{uid}/settings/shop        shop name, address, footer, tokenReset
```
Printer and role settings are per device (localStorage). Offline devices issue tokens from their own letter series (K1, K2…), so tokens never collide.

## First-time setup
1. Open `…/benne-bandi-billing/#setup` and create the company account (one email and password shared by all devices).
2. On every tablet or phone, open the link and sign in. The menu, orders and reports sync automatically.

## Develop
```
npm install
npm run dev          # http://localhost:5173
npm run build        # type-check + production build into dist/
firebase deploy --only firestore:rules   # after editing firestore.rules
```
