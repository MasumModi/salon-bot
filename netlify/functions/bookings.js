/**
 * netlify/functions/bookings.js
 * Serverless function replacing the Express /admin/bookings API.
 * Routes:
 *   GET    /api/bookings        -> all bookings
 *   POST   /api/bookings        -> create walk-in
 *   PATCH  /api/bookings/:id    -> update booking
 */
const { createClient } = require('@libsql/client/http');

function getDb() {
  return createClient({
    url:       process.env.TURSO_DATABASE_URL,
    authToken: process.env.TURSO_AUTH_TOKEN,
  });
}

const SERVICE_PRICES = {
  "platinum": 80, "highlights": 60, "hair perm": 130, "beard curl": 120,
  "mustache": 35, "men's facial": 60, "facial": 60, "scissor cut": 30,
  "skin fade": 25, "men's haircut": 20, "kids cut": 20, "beard w/scissor": 20,
  "hot towel shave": 20, "beard trim": 15, "hair color": 35, "hair spa": 30,
  "head wash": 5, "beard color": 15, "neck razor": 5, "razor": 10,
  "lineup": 10, "styling": 10, "threading": 10, "wax": 10, "head massage": 10,
};

function lookupPrice(service) {
  if (!service) return null;
  const lower = service.toLowerCase();
  for (const [keyword, price] of Object.entries(SERVICE_PRICES)) {
    if (lower.includes(keyword)) return price;
  }
  return null;
}

const headers = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Methods': 'GET,POST,PATCH,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Content-Type': 'application/json',
};

exports.handler = async (event) => {
  // CORS preflight
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers, body: '' };
  }

  // Parse path: strip /admin/bookings or /api/bookings prefix, extract optional :id
  const rawPath = event.path || '';
  const idMatch = rawPath.match(/\/(?:admin|api)\/bookings\/(\d+)/);
  const id = idMatch ? parseInt(idMatch[1], 10) : null;

  try {
    const db = getDb();

    // ── GET /api/bookings ─────────────────────────────────────────
    if (event.httpMethod === 'GET' && !id) {
      const result = await db.execute(`
        SELECT
          b.id, c.name AS customer_name, c.phone AS customer_phone,
          b.service, b.barber, b.date_time, b.amount,
          b.payment_status, b.status, b.notes, b.source, b.created_at, b.customer_id
        FROM bookings b
        JOIN customers c ON c.id = b.customer_id
        ORDER BY b.date_time DESC
      `);
      return {
        statusCode: 200, headers,
        body: JSON.stringify({ success: true, bookings: result.rows }),
      };
    }

    // ── POST /api/bookings ────────────────────────────────────────
    if (event.httpMethod === 'POST' && !id) {
      const body = JSON.parse(event.body || '{}');
      const { name, phone, service, barber, date_time, amount, payment_status } = body;

      if (!name || !phone || !service || !date_time) {
        return {
          statusCode: 400, headers,
          body: JSON.stringify({ success: false, error: 'name, phone, service, and date_time are required' }),
        };
      }

      // Upsert customer
      await db.execute({
        sql: `INSERT INTO customers (name, phone) VALUES (?, ?)
              ON CONFLICT(phone) DO UPDATE SET name = excluded.name`,
        args: [name, phone],
      });
      const custRow = await db.execute({ sql: `SELECT id FROM customers WHERE phone = ?`, args: [phone] });
      const customerId = custRow.rows[0].id;

      const finalAmount = amount != null ? parseFloat(amount) : lookupPrice(service);
      await db.execute({
        sql: `INSERT INTO bookings (customer_id, service, barber, date_time, amount, payment_status, status, source)
              VALUES (?, ?, ?, ?, ?, ?, 'Active', 'Walk-in')`,
        args: [customerId, service, barber || 'Unassigned', date_time, finalAmount, payment_status || 'Unpaid'],
      });

      return { statusCode: 200, headers, body: JSON.stringify({ success: true }) };
    }

    // ── PATCH /api/bookings/:id ───────────────────────────────────
    if (event.httpMethod === 'PATCH' && id) {
      const body = JSON.parse(event.body || '{}');
      const { barber, amount, payment_status, status, notes } = body;

      await db.execute({
        sql: `UPDATE bookings SET
                barber         = COALESCE(?, barber),
                amount         = COALESCE(?, amount),
                payment_status = COALESCE(?, payment_status),
                status         = COALESCE(?, status),
                notes          = COALESCE(?, notes)
              WHERE id = ?`,
        args: [barber ?? null, amount != null ? parseFloat(amount) : null,
               payment_status ?? null, status ?? null, notes ?? null, id],
      });

      return { statusCode: 200, headers, body: JSON.stringify({ success: true }) };
    }

    return { statusCode: 404, headers, body: JSON.stringify({ success: false, error: 'Not found' }) };

  } catch (err) {
    console.error('Function error:', err);
    return {
      statusCode: 500, headers,
      body: JSON.stringify({ success: false, error: err.message }),
    };
  }
};
