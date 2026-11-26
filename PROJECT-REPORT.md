# Metrivo — Final Project Report

**Date:** 2026-11-02
**Overall completion (estimated):** Development ~95% · Production-readiness ~60%

---

## 1. What is Metrivo

A multi-tenant SaaS for retail shops (cafes, stores) built with:
- **Frontend:** React 19 + TypeScript + Vite (Arabic RTL / English LTR)
- **Backend:** NestJS 11 + Prisma + PostgreSQL 18
- **Deployment:** Docker Compose (dev + prod stacks), nginx reverse proxy

Core domains: multi-tenant shops with branches, role-based permissions, cashier POS,
inventory & transfers, procurement with supplier payments, expenses, cash shifts,
recipes/production, customers, reports, subscription plans managed by a platform owner.

---

## 2. Verified working right now

| Area | Status |
|---|---|
| TypeScript compile (`tsc -b`) | ✅ 0 errors |
| ESLint | ✅ clean |
| Production build (`vite build`) | ✅ ~371 kB gzip 104 kB |
| API build (`nest build`) | ✅ |
| Unit tests | ✅ 174 passed |
| PostgreSQL integration tests | ✅ 26 passed |
| Dev stack running locally | ✅ API :3000 + web :5173 |
| Full store cycle (procure → stock → sell → refund → expense → close shift) | ✅ tested |
| Auth | ✅ Argon2 hashing, JWT with issuer/audience, login rate-limit (5/min) |
| Multi-tenant isolation | ✅ every query scoped by tenantId |
| Roles & permissions | ✅ role → permission keys, enforced in API guards |
| Payment methods | ✅ Cash / Card / InstaPay / Wallet / Fawry / Bank transfer |
| Multi-invoice POS tabs | ✅ several customers at once |
| Barcode + SKU search | ✅ always-armed scanner field + code-search modal |
| Arabic/English i18n | ✅ full RTL/LTR, instant switch, encoding verified clean |
| Backup/restore scripts | ✅ scripts/backup-db.sh + restore-db.sh |
| Production compose + Dockerfiles | ✅ compose.prod.yml, api/web Dockerfiles, nginx config |

---

## 3. What was built in this session

1. **Unified login gate** — nothing opens before sign-in; session in sessionStorage.
2. **Role-based home screen** — cards filtered by the user's permission keys
   (owner sees all; cashier with "cashier + returns" sees only those two).
3. **Full-screen POS** — 4-column layout: categories (left, vertical cards) ·
   product grid 5×10 · cart card (highlighted) · right panel (barcode, code
   search, open invoices, customer name). Independent scroll per column.
4. **Multi-tab invoicing** — فاتورة ١/٢/٣… one per waiting customer.
5. **Barcode scanner** — always armed, SKU + Enter drops the item in cart.
6. **Code-search mini modal** + full product-search modal (centered).
7. **Payment chooser modal** — كاش / انستاباي / محفظة / مكان فوري / كارت / تحويل
   بنكي, opens on "اكمل البيع", confirms with the amount.
8. **Quick discounts** — 10% / 20% / 5 ج / 10 ج one-tap buttons.
9. **Dedicated shift screen** — open with float, close with counted cash,
   automatic difference calculation.
10. **Tabbed module screens** — Expenses & Procurement split into
    View/Print · Add · Edit · Delete (no more "everything crammed in one page").
11. **Settings screen** — invite user with role+branch (invitation code),
    change own password (verifies current, 12+ chars), language switcher,
    roles overview. Backed by new endpoints:
    `POST /api/auth/change-password`, `GET /api/auth/permissions`,
    `GET /api/auth/tenant-roles`.
12. **CORS** — explicit allow-list via `CORS_ALLOWED_ORIGINS`.
13. **Seed data** — 23 cafe products (espresso, latte, drinks, desserts, food)
    with 60 units stock each, plus the original Test Cola.
14. **i18n completion** — full Arabic/English for every screen including POS,
    shift, settings, modals; encoding verified (no mojibake).

---

## 4. Known gaps — what YOU still need to do

### A. Required before real production use
| # | Item | Where |
|---|---|---|
| 1 | **HTTPS/TLS** — no certificate handling yet. Put nginx + Let's Encrypt in front, or use Cloudflare. | deployment |
| 2 | **Domain + DNS** — point a real domain at the server. | deployment |
| 3 | **Change all dev credentials** — DB password (`metrivo_dev_password_change_me`), JWT secret, bootstrap admin email/password. Generate fresh 48-byte secrets. | `.env.production` |
| 4 | **Real backup schedule** — the scripts exist but nothing runs them automatically. Add a cron/Task Scheduler job hitting `scripts/backup-db.sh` daily, and store copies OFF the server. | ops |
| 5 | **Server provisioning** — a VPS (e.g. Hetzner/DigitalOcean), Docker installed, firewall (only 80/443 open), then `docker compose -f compose.prod.yml up -d`. | deployment |
| 6 | **Bootstrap the first platform owner on the server** — run the bootstrap script once with a strong password. | `scripts/bootstrap-local-admin.ts` equivalent |

### B. Strongly recommended (not blocking)
| # | Item | Notes |
|---|---|---|
| 7 | **Structured logging** — currently console logs; add pino/winston with request IDs for debugging in production. | API |
| 8 | **Monitoring/uptime** — even a free UptimeRobot ping on `/api/health`. | ops |
| 9 | **Receipt printer integration** — the print button opens the browser print dialog; a thermal-printer ESC/POS path would be nicer for the cashier. | POS |
| 10 | **Stock alerts** — low-stock notification exists on dashboard; a nightly report would help. | reports |
| 11 | **Customer display / order screen** — a second screen showing the running total for the customer. | POS |
| 12 | **Offline mode** — POS currently requires the API; a local queue for network outages would make it resilient. | POS |
| 13 | **Audit log UI** — the DB tracks platform actions; an admin page to view them is missing. | platform |
| 14 | **Role editor UI** — roles are readable in Settings but creating/editing roles + their permissions is API-only. | settings |
| 15 | **Multi-branch stock transfer UI** — the data model supports it; the screen is a stub. | inventory |
| 16 | **VAT/tax line on invoices** — Egyptian tax receipts (e-receipt) compliance if you need it officially. | invoice |
| 17 | **Data export** — CSV/Excel export for sales, expenses, stock. | reports |
| 18 | **Password reset flow** — "forgot password" email link (needs an SMTP provider). | auth |

### C. Small polish ideas
- Print CSS for the invoice (thermal 58/80mm width styling exists but could be tuned).
- Keyboard shortcuts in POS (F2 = search, F4 = pay, etc.).
- Dark mode.
- Product images/categories management screen.
- Supplier statement (per-supplier balance history).

---

## 5. Architecture / file map (key files)

```
src/
  app/App.tsx              — routing, session gate, module switcher
  features/
    auth/LoginPage.tsx     — unified sign-in screen
    home/HomePage.tsx      — permission-filtered card grid
    sales/PosPage.tsx      — full-screen POS (tabs, barcode, payments)
    finance/ShiftPage.tsx  — dedicated shift open/close
    finance/ExpensesPage   — tabbed expenses
    suppliers/Procurement… — tabbed suppliers/purchases
    settings/SettingsPage  — invite/password/language/roles
    platform/PlatformPage  — platform-owner console
apps/api/src/
  auth/                    — login, JWT, permissions, change-password
  sales.controller         — POS endpoints
  cash-management          — shifts, movements, refunds
  procurement, expense …   — other domains
  invitation               — tenant onboarding invitations
prisma/migrations/         — 16 migrations, guarded owner roles
deploy/nginx.conf          — reverse proxy + SPA
compose.prod.yml           — db + db-init + api + web
scripts/                   — backup/restore/bootstrap/POS helpers
```

---

## 6. Daily operation cheat-sheet

```powershell
# start everything (dev)
docker compose -f compose.dev.yml up -d
powershell -File scripts\start-api.ps1
npm run dev          # open http://localhost:5173

# stop
docker compose -f compose.dev.yml stop

# backup
bash scripts/backup-db.sh
```

**Sign-ins (local dev):**
- Platform owner: `owner@metrivo.local`
- Shop owner: `shopowner@metrivo.local`

Passwords are in your local `.env` / bootstrap notes — never commit them.

---

## 7. Health signals to watch

- `GET /api/health` → `{"status":"ok","database":"connected"}`
- Browser console: zero errors
- Login rate-limit active (429 after 5 tries/min)
- Shift chip on POS: green = selling allowed, red = open a shift first
