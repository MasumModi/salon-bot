# The Barber Shop — AI Receptionist (Luna)

> **Project:** Salon Bot — AI-powered phone receptionist + CRM dashboard
> **Location:** The Barber Shop, 525 Hespeler Rd, Cambridge, ON N1R 6J2
> **Stack:** Node.js · Express · Anthropic Claude Haiku · Twilio Media Streams · Deepgram · ElevenLabs · Turso (LibSQL) · Netlify · Cloudflare Tunnel

---

## System Architecture

The project is split into two independently deployed layers:

```
┌─────────────────────────────────────────────────────────┐
│           NETLIFY  (always-on, no laptop needed)         │
│                                                          │
│   https://legend-barbers-crm.netlify.app                 │
│   ├── public/index.html  (static CRM dashboard)          │
│   └── netlify/functions/bookings.js  (serverless API)    │
│             │                                            │
│             └── Turso (hosted LibSQL cloud DB)           │
│                 libsql://salon-bot-masummodi.turso.io    │
└─────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────┐
│         LOCAL SERVER  (runs on your laptop)              │
│                                                          │
│   node index.js  →  localhost:3000                       │
│   ├── POST /voice         (Twilio TwiML webhook)         │
│   ├── WS   /media-stream  (Twilio Media Streams)         │
│   └── GET  /health                                       │
│                                                          │
│   Cloudflare Tunnel  →  *.trycloudflare.com              │
│   (exposes localhost to Twilio webhooks)                  │
└─────────────────────────────────────────────────────────┘
```

### Voice Call Pipeline

```
Incoming Phone Call
      │
      ▼
  Twilio (voice)
      │  POST /voice → returns <Connect><Stream>
      ▼
  WebSocket /media-stream
      │
      ├──► Deepgram (real-time STT, nova-2-phonecall, mulaw 8kHz)
      │         │ transcript
      │         ▼
      ├──► Claude Haiku (streaming, sentence-by-sentence tokens)
      │         │ text tokens
      │         ▼
      ├──► ElevenLabs (WebSocket streaming, ulaw_8000 direct output)
      │         │ audio chunks
      ▼         ▼
  Twilio ◄── Server ── audio forwarded in real-time
      │
      ├──► On BOOKING_REQUEST: Google Calendar + Turso DB + Twilio SMS
      └──► Hang up via Twilio REST API
```

### CRM Dashboard Data Flow

```
Browser (legend-barbers-crm.netlify.app)
      │  fetch /admin/bookings
      ▼
Netlify Redirect Rule
      │  → /.netlify/functions/bookings
      ▼
netlify/functions/bookings.js  (serverless, Node.js)
      │  @libsql/client/http
      ▼
Turso Cloud DB  (libsql://salon-bot-masummodi.aws-us-east-1.turso.io)
```

---

## File-by-File Overview

| File | Purpose |
|---|---|
| `index.js` | Express server — Twilio voice webhook + WebSocket server wiring |
| `stream.js` | Real-time call handler — Deepgram STT, Claude streaming, ElevenLabs TTS, barge-in, booking |
| `db.js` | Local SQLite layer — used only by the voice server for booking saves during calls |
| `calendar.js` | Google Calendar integration — creates events, checks slot availability |
| `sms.js` | Twilio SMS — sends booking confirmations to customers + owner alerts |
| `seed.js` | Dev seed script for populating test data into the database |
| `netlify.toml` | Netlify config — static publish dir, functions dir, URL redirect rules |
| `netlify/functions/bookings.js` | Serverless API function — GET/POST/PATCH bookings via Turso |
| `public/index.html` | CRM Dashboard — full single-page admin UI for managing bookings |
| `migrate-to-turso.js` | One-time migration script — copies local SQLite data into Turso cloud DB |
| `salon.db` | Local SQLite file used by the voice server (auto-created, not committed) |
| `.env` | Environment secrets (never committed) |

---

## Environment Variables (`.env`)

| Variable | Used By | Description |
|---|---|---|
| `PORT` | Local server | Server port (default: 3000) |
| `ANTHROPIC_API_KEY` | Local server | Anthropic API key for Claude Haiku |
| `TWILIO_ACCOUNT_SID` | Local server | Twilio account identifier |
| `TWILIO_AUTH_TOKEN` | Local server | Twilio auth token |
| `TWILIO_PHONE_NUMBER` | Local server | Twilio phone number that receives calls |
| `OWNER_PHONE_NUMBER` | Local server | Owner's personal number for transfer + alerts |
| `GOOGLE_CALENDAR_ID` | Local server | Google Calendar ID to write appointments to |
| `GOOGLE_SERVICE_ACCOUNT_KEY` | Local server | Path to service account JSON key file |
| `ELEVENLABS_API_KEY` | Local server | ElevenLabs API key for TTS |
| `ELEVENLABS_VOICE_ID` | Local server | ElevenLabs voice ID (default: Bella premade) |
| `DEEPGRAM_API_KEY` | Local server | Deepgram API key for real-time STT |
| `PUBLIC_URL` | Local server | Cloudflare tunnel URL — used in TwiML `<Stream>` |
| `TURSO_DATABASE_URL` | Netlify + migration | Turso cloud DB URL (`libsql://...`) |
| `TURSO_AUTH_TOKEN` | Netlify + migration | Turso auth token for the cloud DB |

> **Netlify env vars** (`TURSO_DATABASE_URL` + `TURSO_AUTH_TOKEN`) are set directly in the Netlify dashboard / via CLI and do not need to be in `.env` for production.

---

## Call Flow — Step by Step

1. **Customer calls** the Twilio number
2. Twilio sends `POST /voice` → server returns `<Connect><Stream url="wss://.../media-stream">`
3. Twilio opens a **bidirectional WebSocket** (Media Stream) to the server
4. Server initialises **Deepgram** live transcription (mulaw 8kHz, nova-2-phonecall model)
5. Luna greets the caller via **ElevenLabs WebSocket** streaming (ulaw_8000 → Twilio)
6. Caller speaks → audio chunks forwarded to Deepgram → transcript arrives in ~100ms
7. **Barge-in:** if transcript arrives while Luna is speaking → audio buffer cleared instantly
8. Final transcript (`speech_final`) → passed to **Claude Haiku** (streaming mode)
9. Claude tokens arrive and are sentence-batched → each sentence streamed to ElevenLabs immediately
10. ElevenLabs audio chunks arrive → forwarded directly to Twilio WebSocket → caller hears Luna
11. If Claude outputs `BOOKING_REQUEST: name=X, service=X, date=YYYY-MM-DD, time=HH:MM`:
    - Parsed by `parseBookingRequest()` in `stream.js`
    - Google Calendar event created
    - Booking saved to local SQLite (`salon.db`) via `db.js`
    - SMS confirmation sent to customer + owner
    - Confirmation spoken, then call hung up via **Twilio REST API**

---

## Database

### Turso (Cloud — CRM Dashboard)
Hosted LibSQL database at `libsql://salon-bot-masummodi.aws-us-east-1.turso.io`. Used by the Netlify serverless function for all CRM API requests (read/write bookings from the dashboard).

### Local SQLite (`salon.db` — Voice Server)
Used by `db.js` on the local server when the voice bot saves a new booking after a call. For full consistency, bookings created via the voice bot are written to the local SQLite file; the Turso DB stays in sync manually or via the migration script.

> **Note:** In a future improvement, both the voice server and CRM should write to Turso only.

### `customers` table
| Column | Type | Notes |
|---|---|---|
| `id` | INTEGER PK | Auto-increment |
| `name` | TEXT | Customer first name |
| `phone` | TEXT | Unique — upserted on conflict |
| `created_at` | TEXT | Auto-set to `datetime('now')` |

### `bookings` table
| Column | Type | Notes |
|---|---|---|
| `id` | INTEGER PK | Auto-increment |
| `customer_id` | INTEGER FK | References `customers.id` |
| `service` | TEXT | e.g. "Skin Fade", "Platinum Package" |
| `barber` | TEXT | Default: `'Unassigned'` |
| `date_time` | TEXT | ISO string |
| `amount` | REAL | Auto-looked up from service price map |
| `payment_status` | TEXT | `'Unpaid'` / `'Paid'` |
| `status` | TEXT | `'Active'` / `'No Show'` |
| `notes` | TEXT | Free-form notes from the dashboard |
| `source` | TEXT | `'Phone'` (AI) or `'Walk-in'` (dashboard) |
| `created_at` | TEXT | Auto-set to `datetime('now')` |

---

## API Endpoints

### Local Server (`localhost:3000` / Cloudflare tunnel)

| Method | Route | Description |
|---|---|---|
| `POST` | `/voice` | Twilio webhook — returns `<Connect><Stream>` TwiML |
| `GET` | `/health` | Server health check (`{ status: 'ok', uptime: N }`) |
| `WS` | `/media-stream` | Twilio Media Streams WebSocket endpoint |

### Netlify Serverless (`legend-barbers-crm.netlify.app`)

| Method | Route | Redirects to | Description |
|---|---|---|---|
| `GET` | `/admin/bookings` | `/.netlify/functions/bookings` | Fetch all bookings with customer info |
| `POST` | `/admin/bookings` | `/.netlify/functions/bookings` | Create a manual walk-in booking |
| `PATCH` | `/admin/bookings/:id` | `/.netlify/functions/bookings` | Update barber, amount, payment_status, status, notes |

---

## CRM Dashboard (`public/index.html`)

Deployed permanently at **[legend-barbers-crm.netlify.app](https://legend-barbers-crm.netlify.app)** — no laptop or tunnel needed.

Features:
- **Live booking table** — auto-refreshes every 30 seconds from Turso via Netlify function
- **Stats bar** — Total Bookings, Paid, Unpaid, Revenue Collected, No Shows
- **Inline edit** — barber assignment, payment status toggle, amount edit
- **Walk-in booking form** — creates bookings manually with service price auto-fill
- **No-show dismissal** — marks bookings as `No Show` with strikethrough styling
- **Dark theme** — glassmorphism aesthetic, vibrant gradients, micro-animations

---

## Running Locally (Voice Bot)

```bash
# 1. Install dependencies
npm install

# 2. Create .env and fill in your keys
cp .env.example .env

# 3. Start the Express + WebSocket server
node index.js

# 4. Start Cloudflare tunnel (separate terminal)
npx cloudflared tunnel --url http://localhost:3000

# 5. Copy the *.trycloudflare.com URL and:
#    a) Update PUBLIC_URL in .env
#    b) Set it as your Twilio Voice webhook:
#       Twilio Console → Phone Numbers → Your Number → Voice → Webhook
#       URL: https://YOUR-URL.trycloudflare.com/voice  (HTTP POST)
```

## Deploying the CRM Dashboard

```bash
# Deploy to Netlify (already linked to legend-barbers-crm.netlify.app)
npx netlify-cli deploy --prod

# The CRM dashboard at https://legend-barbers-crm.netlify.app is always live
# and does NOT need the local server or tunnel to be running.
```

## Migrating Local Data to Turso

```bash
# One-time: copy all data from local salon.db → Turso cloud
node migrate-to-turso.js
```

---

## Known Limitations & Future Improvements

| Item | Notes |
|---|---|
| Cloudflare URL changes on restart | Run tunnel, update `PUBLIC_URL` in `.env`, update Twilio webhook |
| Voice bot writes to local SQLite only | New bookings from calls are not automatically synced to Turso — run `migrate-to-turso.js` or update voice server to write to Turso directly |
| No admin authentication | Dashboard and API endpoints are unprotected — add basic auth or API key before sharing publicly |
| No cancellation flow | Luna can note cancellation intent but doesn't delete calendar events |
| ElevenLabs free tier | Free tier is for testing only — upgrade for commercial use |
| Single location only | Hardcoded to Cambridge, ON — multi-location support would need routing logic |
