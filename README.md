[English](README.md) | [فارسی](README.fa.md)

# NobatYar (نوبت‌یار) 📅

Online appointment booking for small businesses — barbershops, beauty salons, clinics, repair shops, and anyone who still takes bookings by phone.

Customers open one link, pick a service, choose a day and time, and book in under a minute. The owner manages everything from a simple admin panel. It runs entirely on the **Cloudflare free plan** (Workers + D1): no server, no monthly bill, no build step, zero dependencies.

## Features

- **Persian RTL booking page** with Jalali (Shamsi) dates, mobile-first
- **Services with Toman prices** — add, edit, deactivate, or delete from the admin panel
- **Configurable working hours**, slot length, booking window (default 14 days), and closed weekdays (Friday closed by default)
- **No double-booking** — enforced by a database unique index, so two customers can never take the same slot, even at the same moment
- **Booking codes** shown to the customer after a successful reservation
- **Admin panel** at `/admin`, protected by a password secret and an HttpOnly session cookie
  - See upcoming bookings, cancel any booking (the slot becomes free again)
  - Manage services and prices
  - Change business name, hours, slot length, and closed days
- **Iranian mobile validation** (`09xxxxxxxxx`, Persian digits accepted, `+98` normalized)
- Input sanitization and HTML escaping throughout

## Screenshots

> _Booking page: service chips, Jalali day picker for the next two weeks, time-slot grid with taken slots crossed out, then name + mobile._
>
> _Admin panel: upcoming bookings table with cancel buttons, service editor, and working-hours settings._

(Add your own screenshots here after deploying.)

## Deploy (Cloudflare free plan)

You need a free [Cloudflare account](https://dash.cloudflare.com/sign-up) and Node.js 18+.

```bash
git clone https://github.com/<your-username>/nobatyar.git
cd nobatyar
npm install
npx wrangler login

# 1. Create the database
npx wrangler d1 create nobatyar-db
# Copy the printed database_id into wrangler.toml:
cp wrangler.toml.example wrangler.toml
# ...then edit wrangler.toml and paste your database_id

# 2. Create tables and seed data
npm run db:init

# 3. Set the admin password (stored as a Worker secret, never in code)
npx wrangler secret put ADMIN_PASSWORD

# 4. Deploy
npm run deploy
```

Your booking page is now live at `https://nobatyar.<your-subdomain>.workers.dev` and the admin panel at `/admin`. Share the link on Instagram, Telegram, or print it as a QR code for the shop window.

### Local development

```bash
npm run db:init:local
echo 'ADMIN_PASSWORD=dev-password' > .dev.vars
npm run dev
```

## API

| Method | Route | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/` | — | Public booking page (Persian RTL) |
| `GET` | `/api/services` | — | Active services with prices |
| `GET` | `/api/dates` | — | Bookable days (Jalali labels rendered client-side) |
| `GET` | `/api/slots?date=YYYY-MM-DD` | — | Time slots with availability |
| `POST` | `/api/book` | — | Create a booking, returns a booking code |
| `GET` | `/admin` | cookie | Admin panel (login form when signed out) |
| `POST` | `/admin/login` | — | Log in with `ADMIN_PASSWORD` |
| `POST` | `/admin/logout` | cookie | Log out |
| `GET` | `/admin/api/bookings` | cookie | Upcoming bookings |
| `POST` | `/admin/api/bookings/:id/cancel` | cookie | Cancel a booking, freeing the slot |
| `GET/POST` | `/admin/api/services` | cookie | List / create services |
| `PUT/DELETE` | `/admin/api/services/:id` | cookie | Update / delete a service |
| `GET/PUT` | `/admin/api/config` | cookie | Read / update settings |

Dates are stored canonically as Gregorian `YYYY-MM-DD` and displayed in Jalali via `Intl.DateTimeFormat("fa-IR")`, so no date library is needed.

## How double-booking is prevented

```sql
CREATE UNIQUE INDEX idx_bookings_active_slot
  ON bookings (date, time) WHERE status = 'active';
```

The database itself rejects a second active booking for the same slot; the API returns `409` and asks the customer to pick another time. Cancelling a booking flips its status, which frees the slot instantly.

## Project structure

```
nobatyar/
├── src/index.js          # the whole Worker: pages, API, admin
├── schema.sql            # tables, unique index, seed services & config
├── wrangler.toml.example # copy to wrangler.toml and add your D1 id
└── package.json          # dev / deploy / db:init scripts
```

## Roadmap ideas

- SMS or Telegram reminders before the appointment
- Online payment deposit (Zarinpal / IDPay) to reduce no-shows
- Multiple staff members, each with their own calendar
- Customer self-cancellation with booking code + mobile

## License

MIT — free to use, modify, and sell services with. See [LICENSE](LICENSE).
