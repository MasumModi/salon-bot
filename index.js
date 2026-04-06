require('dotenv').config();
const http    = require('http');
const express = require('express');
const cors    = require('cors');
const twilio  = require('twilio');
const { WebSocketServer }                         = require('ws');
const { createBooking, getAllBookings, updateBooking } = require('./db');
const { handleMediaStream }                       = require('./stream');

const app = express();
app.use(cors());
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(express.static('public'));

// ─── Voice Webhook — tells Twilio to open a Media Stream WebSocket ────────────
app.post('/voice', (req, res) => {
  const wssUrl = (process.env.PUBLIC_URL || `http://localhost:${process.env.PORT}`)
    .replace('https://', 'wss://')
    .replace('http://',  'ws://');

  const twiml   = new twilio.twiml.VoiceResponse();
  const connect = twiml.connect();
  connect.stream({ url: `${wssUrl}/media-stream` });

  res.type('text/xml');
  res.send(twiml.toString());
});

// ─── Health check ─────────────────────────────────────────────────────────────
app.get('/health', (req, res) => {
  res.json({ status: 'ok', uptime: process.uptime() });
});

// ─── Admin API ────────────────────────────────────────────────────────────────

// GET /admin/bookings
app.get('/admin/bookings', (req, res) => {
  try {
    res.json({ success: true, bookings: getAllBookings() });
  } catch (err) {
    console.error('Admin GET error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// PATCH /admin/bookings/:id
app.patch('/admin/bookings/:id', (req, res) => {
  const id = parseInt(req.params.id, 10);
  const { barber, amount, payment_status, status, notes } = req.body;
  try {
    updateBooking(id, {
      barber,
      amount:        amount        !== undefined ? parseFloat(amount) : undefined,
      paymentStatus: payment_status,
      status,
      notes,
    });
    res.json({ success: true });
  } catch (err) {
    console.error('Admin PATCH error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /admin/bookings  (walk-in)
app.post('/admin/bookings', (req, res) => {
  const { name, phone, service, barber, date_time, amount, payment_status } = req.body;
  if (!name || !phone || !service || !date_time) {
    return res.status(400).json({ success: false, error: 'name, phone, service, and date_time are required' });
  }
  try {
    createBooking({
      name, phone, service,
      barber:        barber || 'Unassigned',
      dateTime:      date_time,
      amount:        amount !== undefined ? parseFloat(amount) : undefined,
      paymentStatus: payment_status || 'Unpaid',
    });
    res.json({ success: true });
  } catch (err) {
    console.error('Admin POST error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ─── HTTP + WebSocket server ───────────────────────────────────────────────────
const server = http.createServer(app);

// WebSocket server for Twilio Media Streams
const wss = new WebSocketServer({ server, path: '/media-stream' });
wss.on('connection', handleMediaStream);

server.listen(process.env.PORT, () => {
  console.log(`Salon bot running on port ${process.env.PORT}`);
  console.log(`WebSocket listening at ws://localhost:${process.env.PORT}/media-stream`);
});
