/**
 * migrate-to-turso.js
 * One-time script: copies existing salon.db data into the Turso cloud database.
 * Run with: node migrate-to-turso.js
 */
require('dotenv').config();
const Database = require('better-sqlite3');
const { createClient } = require('@libsql/client');
const path = require('path');

const TURSO_URL   = process.env.TURSO_DATABASE_URL;
const TURSO_TOKEN = process.env.TURSO_AUTH_TOKEN;

if (!TURSO_URL || !TURSO_TOKEN) {
  console.error('❌  Set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN in .env first');
  process.exit(1);
}

const local  = new Database(path.resolve(__dirname, 'salon.db'), { readonly: true });
const remote = createClient({ url: TURSO_URL, authToken: TURSO_TOKEN });

async function run() {
  console.log('🔧  Creating schema on Turso…');
  await remote.executeMultiple(`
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
  console.log('✅  Schema ready.');

  // ── Migrate customers ────────────────────────────────────────────
  const customers = local.prepare('SELECT * FROM customers').all();
  console.log(`📋  Migrating ${customers.length} customers…`);
  for (const c of customers) {
    await remote.execute({
      sql: `INSERT OR IGNORE INTO customers (id, name, phone, created_at) VALUES (?, ?, ?, ?)`,
      args: [c.id, c.name, c.phone, c.created_at],
    });
  }
  console.log('✅  Customers done.');

  // ── Migrate bookings ─────────────────────────────────────────────
  const bookings = local.prepare('SELECT * FROM bookings').all();
  console.log(`📋  Migrating ${bookings.length} bookings…`);
  for (const b of bookings) {
    await remote.execute({
      sql: `INSERT OR IGNORE INTO bookings
              (id, customer_id, service, barber, date_time, amount, payment_status, status, notes, source, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [b.id, b.customer_id, b.service, b.barber, b.date_time,
             b.amount, b.payment_status, b.status ?? 'Active', b.notes, b.source, b.created_at],
    });
  }
  console.log('✅  Bookings done.');
  console.log('\n🎉  Migration complete! All data is now in Turso.');
}

run().catch(err => { console.error('❌  Migration failed:', err); process.exit(1); });
