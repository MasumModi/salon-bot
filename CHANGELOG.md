# CHANGELOG — The Barber Shop AI Receptionist (Luna)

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
- **Cloudflare Tunnel** (`cloudflared tunnel --url http://localhost:3000`) is the preferred method — generates a public `trycloudflare.com` URL
- **ngrok** was used previously but replaced by Cloudflare for reliability
- The public URL must be set as the **Voice Webhook** in the Twilio console

---

## File-by-File Overview

| File | Purpose |
|---|---|
| `index.js` | Express server — admin API routes + WebSocket server wiring |
| `stream.js` | **[NEW]** Real-time call handler — Deepgram STT, Claude streaming, ElevenLabs TTS, barge-in, booking |
| `db.js` | SQLite database layer — customers + bookings schema, CRUD operations |
| `calendar.js` | Google Calendar integration — creates events, checks slot availability |
| `sms.js` | Twilio SMS — sends booking confirmations to customers + owner alerts |
| `elevenlabs.js` | ElevenLabs TTS helper (legacy `<Play>` approach — no longer used in main flow) |
| `seed.js` | Dev seed script for populating test data into the database |
| `netlify.toml` | **[NEW]** Netlify deployment config — publishes `public/` folder |
| `public/index.html` | CRM Dashboard — full single-page admin UI for managing bookings |
| `salon.db` | SQLite database file (auto-created at runtime) |
| `salon-features.md` | Product overview of features |
| `.env` | Environment secrets (never committed) |
| `salon-bot-489917-def34361bbe2.json` | Google Service Account key for Calendar API |

---

## Environment Variables (`.env`)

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
| `DEEPGRAM_API_KEY` | **[NEW]** Deepgram API key for real-time STT |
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

A single-page admin UI served at `http://localhost:3000`. Features:
- **Live booking table** — fetches from `GET /admin/bookings`
- **Inline edit** — barber assignment, payment status, booking status, notes
- **Walk-in booking form** — creates bookings manually via `POST /admin/bookings`
- **No-show dismissal** — marks bookings as `No-Show` via `PATCH /admin/bookings/:id`
- **Dark theme redesign** — rebuilt with glassmorphism aesthetic, vibrant gradients, micro-animations
- **Status badges** with colour coding (Active / Completed / No-Show / Cancelled)

---

## Changelog

---

### [2026-04-06] — Full WebSocket / Media Streams Rewrite
**Replaced the `<Play>` architecture with a fully streaming real-time pipeline. Target: 500ms–1s time-to-first-audio (down from ~3s).**

- **[NEW] `stream.js`** — Core per-call handler. Deepgram STT → Claude streaming → ElevenLabs WebSocket (ulaw_8000) → Twilio. Supports barge-in, sentence batching, booking detection, and hang-up via Twilio REST API
- **[NEW] `DEEPGRAM_API_KEY`** added to `.env`; installed `ws` + `@deepgram/sdk` v5
- **[MODIFIED] `index.js`** — Stripped down to admin routes + WebSocket server. `/voice` now returns `<Connect><Stream>` TwiML instead of running the full conversation loop
- **Removed:** In-memory `sessions` store, `sayOrPlay()` helper, audio file cleanup interval, `elevenlabs.js` generate+save pattern

| | Old (`<Play>`) | New (WebSocket) |
|---|---|---|
| STT | Twilio `<Gather>` ~400ms | Deepgram real-time ~100ms |
| TTS delivery | Generate MP3 → save → Twilio fetches | Chunks streamed directly to Twilio |
| LLM | Full response then TTS | Sentence-by-sentence streaming |
| Barge-in | Not supported | ✅ Supported |
| Disk I/O | MP3 per response | None |

---

### [2026-04-06] — Rebranded to "The Barber Shop"
**Replaced all occurrences of "The Legend Barbers" with "The Barber Shop" across the whole codebase for pitching to other salons.**

- Used `sed` to globally replace across all `.js`, `.html`, `.md` files
- Updated: `index.js`, `stream.js`, `sms.js`, `db.js`, `elevenlabs.js`, `public/index.html`, `CHANGELOG.md`, `salon-features.md`
- Redeployed CRM dashboard to Netlify

---

### [2026-04-06] — CRM Dashboard Deployed to Netlify
**Hosted the static CRM frontend on Netlify while keeping the Express backend local.**

- Created `netlify.toml` (`publish = "public"`)
- Added `cors` middleware to Express for cross-origin requests from Netlify
- Set `API_BASE` in `public/index.html` to the Cloudflare tunnel URL
- Live at **[legend-barbers-crm.netlify.app](https://legend-barbers-crm.netlify.app)**
- Note: `API_BASE` must be updated and Netlify redeployed when the tunnel URL changes

---

### [2026-04-06] — Greeting & Hangup Tweaks
- Removed `"your virtual assistant"` from Luna's greeting
- Call now hangs up automatically after a successful booking confirmation

---

### [2026-03-31] — ElevenLabs TTS Integration (Legacy — superseded by WebSocket rewrite)
**Added ElevenLabs as the voice for Luna. Later replaced by the streaming WebSocket approach.**

- Added `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID`, `PUBLIC_URL` to `.env`
- Created `elevenlabs.js` — generates MP3 via API, saves to `public/audio/`, returns URL for Twilio `<Play>`
- Added `sayOrPlay()` helper in `index.js` — tried ElevenLabs first, fell back to `Polly.Joanna-Neural`
- Fixed `stream.pipe is not a function` error (ElevenLabs SDK returns Web ReadableStream, not Node stream; fixed to use `.getReader()` + Buffer)
- Voice changed from Bella → **Luna** so callers can confirm the new code is live

---

### [2026-03-31] — Model Upgraded to Claude Haiku 4.5
**Speed optimization for phone call latency.**

- **Changed** `claude-sonnet-4-6` → `claude-haiku-4-5` in `index.js` (line 158)
- Haiku is Anthropic's fastest model — target response time under 1 second vs 2–4s for Sonnet
- No quality trade-off for Bella's use case (short, rule-based 2-sentence responses)
- Server restarted to apply changes

---

### [2026-03-31] — Tunnel Migration: ngrok → Cloudflare
**Replaced ngrok with Cloudflare Tunnel for public URL exposure.**

- Switched from `ngrok http 3000` to `cloudflared tunnel --url http://localhost:3000`
- Cloudflare provides a `trycloudflare.com` URL with no rate limits on free tier
- **Note:** Quick (account-less) tunnels generate a new URL on each restart — Twilio webhook must be updated each time
- Future improvement: set up a named Cloudflare tunnel for a persistent URL

---

### [2026-03-21] — Dark Theme CRM Dashboard
**Full redesign of the CRM frontend to a dark glassmorphism aesthetic.**

- Rewrote `public/index.html` with dark theme, gradients, and glassmorphism card styles
- Added micro-animations and hover effects for interactive elements
- Added status badge colour coding for Active / Completed / No-Show / Cancelled states
- Replaced plain table rows with styled card-like rows

---

### [2026-03-20] — Walk-in & No-Show Support
**Added manual walk-in booking creation and no-show dismissal from the dashboard.**

- **DB:** Added `status` column to `bookings` table (values: `Active`, `Completed`, `No-Show`, `Cancelled`)
- **DB:** Added `source` column to distinguish `'Phone'` (AI call) vs `'Walk-in'` (manual)
- **Migration:** Added graceful `ALTER TABLE` migration for existing databases that predate the `status` field
- **API:** Added `POST /admin/bookings` endpoint for manual walk-in booking creation
- **API:** `PATCH /admin/bookings/:id` extended to support `status` field updates
- **Dashboard:** Added walk-in booking form with name, phone, service, barber, date/time, amount, payment status fields
- **Dashboard:** Added "No-Show" dismiss button per booking row

---

### [2026-03-17] — Automated Feedback SMS
**Added optional post-visit SMS feedback trigger.**

- Added checkbox to the service visit log form in the dashboard
- When checked and visit is saved, triggers an SMS to the customer with a feedback URL
- SMS message is short, polite, and includes a thank you

---

### [2026-03-13] — Twilio Voice Upgraded to Polly.Joanna-Neural
**Improved TTS voice quality.**

- Changed Twilio voice from default to `Polly.Joanna-Neural` across all `<Say>` elements in `index.js`
- Applied to: main conversation responses, error fallback message, booking confirmation, hang-up scenarios
- Joanna-Neural is Amazon's neural TTS — significantly more natural-sounding than standard voices

---

### [2026-03-12] — Speech Recognition Tuning
**Reduced response latency by tightening Twilio speech detection.**

- Changed `speechTimeout` from `'auto'` (~3–5s wait) to `1` second
- Added `speechModel: 'phone_call'` — optimized for telephony audio
- Added `enhanced: true` — better transcription accuracy, fewer misheard words
- Net result: Bella responds significantly faster after the customer finishes speaking

---

### [2026-03-12] — Claude API Retry Logic
**Added 3-attempt retry loop for transient Claude API failures.**

- Wrapped `client.messages.create()` in a `for` loop (max 3 attempts)
- Waits 1 second between retries
- On total failure, returns graceful error TwiML and hangs up instead of crashing
- Error message directs caller to the shop's direct number: `437-258-9292`

---

### [2026-03-12] — Emoji Stripping Post-Processing
**Prevented emojis from being read aloud by TTS.**

- Added regex strip of all Unicode emoji ranges from Claude's response before passing to Twilio
- Covers all major emoji blocks (faces, objects, flags, symbols, etc.)
- Reinforced in the system prompt: "NEVER use emojis" with explicit TTS rationale

---

### [2026-03-12] — Session Management
**Added per-call in-memory conversation history.**

- `sessions` object keyed by Twilio `CallSid` maintains full message history per call
- Enables multi-turn conversations (Claude remembers what was said earlier in the call)
- Periodic cleanup job runs every 30 minutes, purging sessions older than 1 hour

---

### [2026-03-11] — Initial Project Setup
**Built the core salon bot from scratch.**

- Set up Express server with Twilio voice webhook at `POST /voice`
- Integrated Anthropic Claude with a detailed system prompt (Bella persona)
- System prompt includes: shop info, services + pricing, booking collection rules, edge cases
- Implemented `BOOKING_REQUEST:` structured output parsing from Claude's natural language
- Connected Google Calendar API via service account for real-time event creation
- Connected Twilio SMS for customer confirmation + owner notification
- Created SQLite database with `customers` and `bookings` tables via `better-sqlite3`
- Auto price lookup from `SERVICE_PRICES` map in `db.js`
- Deployed with ngrok for initial Twilio webhook tunneling

---

## Running the Project Locally

```bash
# 1. Install dependencies
npm install

# 2. Set up .env (copy and fill in your keys)
cp .env.example .env

# 3. Start the server
node index.js

# 4. Start Cloudflare tunnel (in a separate terminal)
cloudflared tunnel --url http://localhost:3000

# 5. Copy the trycloudflare.com URL and:
#    a) Set it as your Twilio webhook:
#       Twilio Console → Phone Numbers → Your Number → Voice → Webhook URL
#       Set to: https://YOUR-URL.trycloudflare.com/voice (HTTP POST)
#    b) Update PUBLIC_URL in .env (for Netlify CRM to reach the backend)

# 6. Access the CRM dashboard locally at:
#    http://localhost:3000
#    Or via Netlify (after updating API_BASE and redeploying):
#    https://legend-barbers-crm.netlify.app

# 7. Redeploy Netlify CRM after tunnel URL changes:
npx netlify-cli deploy --dir public --prod
```

---

## Known Limitations & Future Improvements

| Item | Notes |
|---|---|
| Cloudflare URL changes on restart | Set up a named tunnel with a permanent subdomain or move backend to Railway/Render |
| Netlify CRM needs manual redeploy | `API_BASE` in `index.html` is hardcoded to the current tunnel URL — update + redeploy when it changes |
| Single location only | System is hardcoded to Cambridge — multi-location support would need routing logic |
| No authentication on admin API | Dashboard and API endpoints are unprotected — add basic auth or API key |
| No cancellation flow | Luna can collect cancellation intent but there's no automated calendar deletion |
| SQLite → Postgres | `db.js` is designed to be swappable; migrate to Postgres for production scale |
| ElevenLabs free tier restrictions | Upgrade plan for commercial usage — free tier is for testing only |
