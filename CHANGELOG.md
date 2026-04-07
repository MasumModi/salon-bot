# CHANGELOG — The Barber Shop AI Receptionist (Luna)

> For architecture, setup, and API docs see [README.md](./README.md).

---

### [2026-04-07] — CRM Dashboard Fully Deployed to Netlify + Turso
**Moved the CRM dashboard off the local server. It now runs 100% on Netlify with a hosted cloud database — no laptop or tunnel required to access the dashboard.**

#### Database — SQLite → Turso (hosted LibSQL)
- Installed Turso CLI and created a cloud database: `salon-bot` on `aws-us-east-1`
- All existing data migrated (21 customers, 35 bookings) using the new `migrate-to-turso.js` script
- Added `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` to `.env` and Netlify environment variables
- Installed `@libsql/client` — used the `/http` sub-path to avoid native binary issues on Netlify

#### Netlify Serverless API — `netlify/functions/bookings.js` [NEW]
- Replaced the Express `/admin/bookings` routes with a single Netlify serverless function
- Handles `GET` (fetch all), `POST` (walk-in create), and `PATCH` (update by id) via `event.httpMethod`
- CORS headers included for cross-origin browser requests
- Reads `event.path` to extract booking ID from both `/admin/bookings/:id` and `/api/bookings/:id` patterns

#### `netlify.toml` — Updated
- Added `functions = "netlify/functions"`
- Added redirect rules: `/admin/bookings` and `/admin/bookings/:id` → `/.netlify/functions/bookings`

#### `public/index.html` — Updated
- Changed `API_BASE` from the hardcoded Cloudflare tunnel URL to `''` (empty string)
- All `fetch()` calls now use relative paths (`/admin/bookings`) — works on Netlify without any redeployment when the tunnel changes

#### Architecture Impact
- ✅ CRM dashboard at **[legend-barbers-crm.netlify.app](https://legend-barbers-crm.netlify.app)** is always live, even when the local server is off
- 📞 Voice bot (Twilio + Deepgram + Claude + ElevenLabs) still runs locally — tunnel still needed for calls only
- 🗄 Local `salon.db` still used by the voice server to save call bookings; Turso used by the dashboard

---

### [2026-04-07] — Cloudflare Tunnel Helper
**Simplified the tunnel startup workflow.**
- Tunnel now runs via `npx cloudflared tunnel --url http://localhost:3000`
- `PUBLIC_URL` in `.env` must be updated with the new `trycloudflare.com` URL on each restart
- Twilio Voice webhook must also be updated in the Twilio console when URL changes

---

### [2026-04-06] — Human Transfer / Escape Hatch
**Callers can now ask to speak to a human at any point and be transferred live.**

- Added `TRANSFER_REQUEST` signal to the system prompt: Claude outputs it when the caller says *"connect me with the owner"*, *"speak to a real person"*, *"talk to a human"*, etc.
- `stream.js` detects `TRANSFER_REQUEST` in Claude's output, speaks a brief handoff message, then calls `transferToOwner()` which uses the Twilio REST API to redirect the live call to `OWNER_PHONE_NUMBER`
- Same `transferToOwner()` function is reused for the 3-strike booking failure fallback

---

### [2026-04-06] — Booking Reliability Fixes
**Fixed silent booking failures and added a 3-strike fallback to the owner's number.**

- **Phone parsing overhaul:** `parseBookingRequest()` now strips all non-digit characters first before checking length. Accepts 10 or 11 digits (handles `+1` country code prefix). Previously, formats like `(226) 338-6670` would silently fail
- **Debug logging:** Each booking attempt now logs the raw BOOKING_REQUEST line, number of fields found, and exact reason for failure — making future issues easy to diagnose
- **3-strike redirect:** After 3 consecutive booking parse failures, Luna says *"Let me connect you directly to our team"* and transfers the call to `OWNER_PHONE_NUMBER` via Twilio's `<Dial>` verb
- **Better error message:** On parse failure, Luna now specifically says *"I had trouble capturing your phone number — could you say it one digit at a time?"* instead of asking the caller to repeat all booking details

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
| Cloudflare URL changes on restart | Run tunnel, update `PUBLIC_URL` in `.env`, update Twilio webhook — CRM dashboard is unaffected |
| Voice bot writes to local SQLite only | Bookings from calls are saved to `salon.db` locally, not auto-synced to Turso — run `migrate-to-turso.js` to push new records, or update voice server to write to Turso directly |
| No admin authentication | Dashboard and API endpoints are unprotected — add basic auth or API key before sharing publicly |
| No cancellation flow | Luna can note cancellation intent but doesn't delete calendar events |
| ElevenLabs free tier restrictions | Upgrade plan for commercial usage — free tier is for testing only |
| Single location only | Hardcoded to Cambridge, ON — multi-location support would need routing logic |
