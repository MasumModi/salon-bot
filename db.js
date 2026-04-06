/**
 * db.js — SQLite database layer for The Barber Shop salon bot.
 * Uses better-sqlite3 (synchronous, zero-config).
 * Designed so the query interface can be swapped to Postgres later
 * by replacing this module while keeping the same exported functions.
 */

const Database = require('better-sqlite3');
const path = require('path');

const DB_PATH = path.resolve(__dirname, 'salon.db');
const db = new Database(DB_PATH);

// Enable WAL mode for better concurrent read performance
db.pragma('journal_mode = WAL');

// ─── Schema Setup ────────────────────────────────────────────────────────────

db.exec(`
  CREATE TABLE IF NOT EXISTS customers (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT    NOT NULL,
    phone      TEXT    NOT NULL,
    created_at TEXT    NOT NULL DEFAULT (datetime('now'))
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone);

  CREATE TABLE IF NOT EXISTS bookings (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id    INTEGER NOT NULL REFERENCES customers(id),
    service        TEXT    NOT NULL,
    barber         TEXT    NOT NULL DEFAULT 'Unassigned',
    date_time      TEXT    NOT NULL,
    amount         REAL,
    payment_status TEXT    NOT NULL DEFAULT 'Unpaid',
    status         TEXT    NOT NULL DEFAULT 'Active',
    notes          TEXT,
    source         TEXT    NOT NULL DEFAULT 'Phone',
    created_at     TEXT    NOT NULL DEFAULT (datetime('now'))
  );
`);

// Migration: add status column to existing DBs that predate this field
try {
  db.exec(`ALTER TABLE bookings ADD COLUMN status TEXT NOT NULL DEFAULT 'Active'`);
} catch (e) {
  // Column already exists — safe to ignore
}

// ─── Price Lookup Map ─────────────────────────────────────────────────────────
// Maps service name keywords → default price (can be overridden by owner)
const SERVICE_PRICES = {
  "platinum": 80,
  "highlights": 60,
  "hair perm": 130,
  "beard curl": 120,
  "mustache": 35,
  "men's facial": 60,
  "facial": 60,
  "scissor cut": 30,
  "skin fade": 25,
  "men's haircut": 20,
  "kids cut": 20,
  "beard w/scissor": 20,
  "hot towel shave": 20,
  "beard trim": 15,
  "hair color": 35,
  "hair spa": 30,
  "head wash": 5,
  "beard color": 15,
  "neck razor": 5,
  "razor": 10,
  "lineup": 10,
  "styling": 10,
  "threading": 10,
  "wax": 10,
  "head massage": 10,
};

function lookupPrice(service) {
  if (!service) return null;
  const lower = service.toLowerCase();
  for (const [keyword, price] of Object.entries(SERVICE_PRICES)) {
    if (lower.includes(keyword)) return price;
  }
  return null;
}

// ─── Statements ───────────────────────────────────────────────────────────────

const stmtInsertCustomer = db.prepare(`
  INSERT INTO customers (name, phone)
  VALUES (@name, @phone)
  ON CONFLICT(phone) DO UPDATE SET name = excluded.name
  RETURNING id
`);

const stmtGetCustomerByPhone = db.prepare(`
  SELECT id FROM customers WHERE phone = ?
`);

const stmtInsertBooking = db.prepare(`
  INSERT INTO bookings (customer_id, service, barber, date_time, amount, payment_status, status, source)
  VALUES (@customerId, @service, @barber, @dateTime, @amount, @paymentStatus, @status, @source)
`);

const stmtGetAllBookings = db.prepare(`
  SELECT
    b.id,
    c.name        AS customer_name,
    c.phone       AS customer_phone,
    b.service,
    b.barber,
    b.date_time,
    b.amount,
    b.payment_status,
    b.status,
    b.notes,
    b.source,
    b.created_at,
    b.customer_id
  FROM bookings b
  JOIN customers c ON c.id = b.customer_id
  ORDER BY b.date_time DESC
`);

const stmtUpdateBooking = db.prepare(`
  UPDATE bookings
  SET
    barber         = COALESCE(@barber, barber),
    amount         = COALESCE(@amount, amount),
    payment_status = COALESCE(@paymentStatus, payment_status),
    status         = COALESCE(@status, status),
    notes          = COALESCE(@notes, notes)
  WHERE id = @id
`);

// ─── Exported Functions ───────────────────────────────────────────────────────

/**
 * Upsert a customer by phone number (returns their ID).
 */
function upsertCustomer({ name, phone }) {
  let row = stmtGetCustomerByPhone.get(phone);
  if (!row) {
    row = stmtInsertCustomer.get({ name, phone });
  }
  return row.id;
}

/**
 * Save a booking after a confirmed appointment.
 * bookingData: { name, phone, service, dateTime, stylist }
 */
function saveBooking(bookingData) {
  const customerId = upsertCustomer({
    name: bookingData.name,
    phone: bookingData.phone,
  });

  const amount = lookupPrice(bookingData.service);

  stmtInsertBooking.run({
    customerId,
    service: bookingData.service,
    barber: bookingData.stylist || 'Unassigned',
    dateTime: bookingData.dateTime,
    amount: amount,
    paymentStatus: 'Unpaid',
    status: 'Active',
    source: 'Phone',
  });

  console.log(`[DB] Booking saved — ${bookingData.name} | ${bookingData.service}`);
}

/**
 * Create a manual walk-in booking from the dashboard.
 * { name, phone, service, barber, dateTime, amount, paymentStatus }
 */
function createBooking({ name, phone, service, barber, dateTime, amount, paymentStatus }) {
  const customerId = upsertCustomer({ name, phone });
  const finalAmount = amount != null ? amount : lookupPrice(service);

  stmtInsertBooking.run({
    customerId,
    service,
    barber: barber || 'Unassigned',
    dateTime,
    amount: finalAmount,
    paymentStatus: paymentStatus || 'Unpaid',
    status: 'Active',
    source: 'Walk-in',
  });

  console.log(`[DB] Walk-in created — ${name} | ${service}`);
}

/**
 * Return all bookings with customer info for the dashboard.
 */
function getAllBookings() {
  return stmtGetAllBookings.all();
}

/**
 * Update a booking's barber, amount, payment_status, or notes.
 * Only provided fields are updated (others stay unchanged).
 */
function updateBooking(id, { barber, amount, paymentStatus, status, notes } = {}) {
  stmtUpdateBooking.run({
    id,
    barber:        barber        ?? null,
    amount:        amount        ?? null,
    paymentStatus: paymentStatus ?? null,
    status:        status        ?? null,
    notes:         notes         ?? null,
  });
}

module.exports = { saveBooking, createBooking, getAllBookings, updateBooking, lookupPrice };
