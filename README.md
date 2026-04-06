# The Barber Shop — AI Receptionist (Luna)

> **Project:** Salon Bot — AI-powered phone receptionist + CRM dashboard
> **Location:** The Barber Shop, 525 Hespeler Rd, Cambridge, ON N1R 6J2
> **Stack:** Node.js · Express · Anthropic Claude Haiku · Twilio Media Streams · Deepgram · ElevenLabs · SQLite · Cloudflare Tunnel

---

## How The Project Works

### System Architecture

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
      ├──► On BOOKING_REQUEST: Google Calendar + SQLite + Twilio SMS
      └──► Hang up via Twilio REST API
```

### Public Tunnel (Cloudflare)
Since the server runs locally (`localhost:3000`), a tunnel is required to expose it to Twilio's webhooks:
- **Cloudflare Tunnel** (`cloudflared tunnel --url http://localhost:3000`) generates a public `trycloudflare.com` URL
- The public URL must be set as the **Voice Webhook** in the Twilio console

---

## File-by-File Overview

| File | Purpose |
|---|---|
| `index.js` | Express server — admin API routes + WebSocket server wiring |
| `stream.js` | Real-time call handler — Deepgram STT, Claude streaming, ElevenLabs TTS, barge-in, booking |
| `db.js` | SQLite database layer — customers + bookings schema, CRUD operations |
| `calendar.js` | Google Calendar integration — creates events, checks slot availability |
| `sms.js` | Twilio SMS — sends booking confirmations to customers + owner alerts |
| `seed.js` | Dev seed script for populating test data into the database |
| `netlify.toml` | Netlify deployment config — publishes `public/` folder |
| `public/index.html` | CRM Dashboard — full single-page admin UI for managing bookings |
| `salon.db` | SQLite database file (auto-created at runtime, not committed) |
| `.env` | Environment secrets (never committed) |

---

## Environment Variables (`.env`)

Create a `.env` file in the root with the following:

| Variable | Description |
|---|---|
| `PORT` | Server port (default: 3000) |
| `ANTHROPIC_API_KEY` | Anthropic API key for Claude Haiku |
| `TWILIO_ACCOUNT_SID` | Twilio account identifier |
| `TWILIO_AUTH_TOKEN` | Twilio auth token |
| `TWILIO_PHONE_NUMBER` | Twilio phone number that receives calls |
| `OWNER_PHONE_NUMBER` | Owner's personal number for booking alerts |
| `GOOGLE_CALENDAR_ID` | Google Calendar ID to write appointments to |
| `GOOGLE_SERVICE_ACCOUNT_KEY` | Path to service account JSON key file |
| `ELEVENLABS_API_KEY` | ElevenLabs API key for TTS |
| `ELEVENLABS_VOICE_ID` | ElevenLabs voice ID (default: Bella premade) |
| `DEEPGRAM_API_KEY` | Deepgram API key for real-time STT |
| `PUBLIC_URL` | Public tunnel URL — used by Netlify CRM to reach backend API |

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
11. If Claude outputs `BOOKING_REQUEST: name=X, service=X, date=YYYY-MM-DD, time=HH:MM, phone=X`:
    - Parsed by `parseBookingRequest()` in `stream.js`
    - Google Calendar event created
    - Booking saved to SQLite
    - SMS confirmation sent to customer + owner
    - Confirmation spoken, then call hung up via **Twilio REST API**

---

## Database Schema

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
| `payment_status` | TEXT | `'Unpaid'` / `'Paid'` / `'Waived'` |
| `status` | TEXT | `'Active'` / `'Completed'` / `'No-Show'` / `'Cancelled'` |
| `notes` | TEXT | Free-form notes from the dashboard |
| `source` | TEXT | `'Phone'` (AI) or `'Walk-in'` (dashboard) |
| `created_at` | TEXT | Auto-set to `datetime('now')` |

---

## Admin API Endpoints

| Method | Route | Description |
|---|---|---|
| `POST` | `/voice` | Twilio webhook — returns `<Connect><Stream>` TwiML |
| `GET` | `/admin/bookings` | Fetch all bookings with customer info |
| `PATCH` | `/admin/bookings/:id` | Update barber, amount, payment_status, status, notes |
| `POST` | `/admin/bookings` | Create a manual walk-in booking |
| `GET` | `/health` | Server health check (`{ status: 'ok', uptime: N }`) |
| `WS` | `/media-stream` | Twilio Media Streams WebSocket endpoint |

---

## CRM Dashboard (`public/index.html`)

A single-page admin UI served at `http://localhost:3000`. Also deployed at [legend-barbers-crm.netlify.app](https://legend-barbers-crm.netlify.app). Features:
- **Live booking table** — auto-refreshes every 30 seconds
- **Inline edit** — barber assignment, payment status, booking status, notes
- **Walk-in booking form** — creates bookings manually with service price auto-fill
- **No-show dismissal** — marks bookings as `No-Show` with strikethrough styling
- **Dark theme** — glassmorphism aesthetic, vibrant gradients, micro-animations

---

## Running Locally

```bash
# 1. Install dependencies
npm install

# 2. Create .env and fill in your keys
cp .env.example .env

# 3. Start the server
node index.js

# 4. Start Cloudflare tunnel (separate terminal)
cloudflared tunnel --url http://localhost:3000

# 5. Set the tunnel URL as your Twilio Voice webhook:
#    Twilio Console → Phone Numbers → Your Number → Voice → Webhook
#    URL: https://YOUR-URL.trycloudflare.com/voice  (HTTP POST)

# 6. (Optional) Seed the database with demo data
node seed.js
```

---

## Known Limitations

| Item | Notes |
|---|---|
| Cloudflare URL changes on restart | Set up a named tunnel or move backend to Railway/Render for a permanent URL |
| Netlify CRM needs manual redeploy | Update `API_BASE` in `public/index.html` when the tunnel URL changes |
| No admin authentication | Dashboard endpoints are unprotected — add auth before sharing publicly |
| No cancellation flow | Luna can note cancellation intent but doesn't delete calendar events |
| SQLite → Postgres | `db.js` is designed to be swappable for production scale |
| ElevenLabs free tier | Free tier is for testing only — upgrade for commercial use |
