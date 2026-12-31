-- NobatYar database schema (Cloudflare D1 / SQLite)

CREATE TABLE IF NOT EXISTS services (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  price_toman INTEGER NOT NULL DEFAULT 0,
  duration_minutes INTEGER NOT NULL DEFAULT 30,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS bookings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  service_id INTEGER NOT NULL REFERENCES services(id),
  customer_name TEXT NOT NULL,
  mobile TEXT NOT NULL,
  date TEXT NOT NULL,          -- YYYY-MM-DD (Gregorian, stored canonically)
  time TEXT NOT NULL,          -- HH:MM (24h)
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One active booking per slot. Cancelled bookings do not block the slot.
CREATE UNIQUE INDEX IF NOT EXISTS idx_bookings_active_slot
  ON bookings (date, time) WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_bookings_date ON bookings (date, status);

CREATE TABLE IF NOT EXISTS config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

INSERT OR IGNORE INTO config (key, value) VALUES
  ('business_name', 'آرایشگاه نمونه'),
  ('open_time', '09:00'),
  ('close_time', '21:00'),
  ('slot_minutes', '30'),
  ('closed_weekdays', '5'),   -- JS weekday numbers, comma separated. 5 = Friday
  ('booking_days', '14');

INSERT INTO services (name, price_toman, duration_minutes) VALUES
  ('اصلاح مو', 250000, 30),
  ('اصلاح صورت', 150000, 20),
  ('اصلاح مو و صورت', 350000, 45),
  ('رنگ مو', 600000, 60),
  ('پاک‌سازی پوست', 450000, 45);
