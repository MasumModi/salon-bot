'use strict';
/**
 * stream.js - Real-time bidirectional voice streaming for The Barber Shop bot.
 *
 * Pipeline per call:
 *   Twilio (mulaw 8kHz) -> Deepgram STT -> Claude AI -> ElevenLabs TTS -> Twilio
 *
 * Key optimisation: Claude tokens are piped sentence-by-sentence to ElevenLabs
 * WebSocket (ulaw_8000 output) and forwarded straight to Twilio -- no disk I/O.
 */

const WebSocket    = require('ws');
const Anthropic    = require('@anthropic-ai/sdk');
const { DeepgramClient } = require('@deepgram/sdk');
const twilio       = require('twilio');
const { bookAppointment }  = require('./calendar');
const { sendConfirmation } = require('./sms');
const { saveBooking }      = require('./db');

const anthropic      = new Anthropic();
const deepgramClient = new DeepgramClient(process.env.DEEPGRAM_API_KEY);

// --- System Prompt -----------------------------------------------------------
function getSystemPrompt() {
  const currentDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Toronto',
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
  }).format(new Date());

  return `You are Luna, the phone receptionist for The Barber Shop in Cambridge, ON.
PHONE CALL RULES: Plain text only - no emojis or special characters. Max 2 sentences per reply. Be warm, confident, and direct.
CURRENT DATE: Today is ${currentDate}.

SHOP INFO:
- Name: The Barber Shop
- Location: 525 Hespeler Rd, Cambridge, ON N1R 6J2
- Phone: +1 437 258 9292
- Hours: Monday-Thursday 9AM-9PM | Friday-Sunday 9AM-10PM

SERVICES:
Men's Haircut $20 | Skin Fade $25 | Scissor Cut $30 | Kids Cut $20
Beard Trim $15 | Beard w/Scissor $20 | Hot Towel Shave $20 | Razor $10 | Lineup $10
Hair Color $35 | Highlights $60 | Hair Perms $130 | Hair Spa $30 | Styling $10
Platinum Package $80 (Head Wash + Haircut + Beard Cut + Facial + Massage)

BOOKING - collect in order:
1. Name (first name only)
2. Service
3. Date (convert to YYYY-MM-DD)
4. Time (convert to HH:MM 24hr)
5. Phone (10 digits, ask for area code if only 7 given)

Once you have all 5, output ONLY this line:
"BOOKING_REQUEST: name=X, service=X, date=YYYY-MM-DD, time=HH:MM, phone=X"

EDGE CASES:
- Fully booked: suggest next available day
- Walk-ins: welcome them, offer to book to guarantee spot
- Angry caller: apologize, offer owner callback
- Cannot help: offer to leave message for owner
- If caller asks to speak to a human, the owner, the shop directly, or a real person: output exactly "TRANSFER_REQUEST" on its own line and nothing else.`.trim();
}

// --- Parse BOOKING_REQUEST ---------------------------------------------------
function parseBookingRequest(text) {
  // Extract just the BOOKING_REQUEST line to avoid false matches in conversation
  const bookingLine = text.match(/BOOKING_REQUEST:\s*(.+)/i)?.[1] || text;

  const pairs = bookingLine.match(/(name|service|date|time|phone)\s*=\s*([^,\n]+)/gi);
  console.log('[Booking] Raw line:', bookingLine.trim());
  console.log('[Booking] Pairs found:', pairs ? pairs.length : 0);

  if (!pairs || pairs.length < 5) {
    console.log('[Booking] FAIL: fewer than 5 fields');
    return null;
  }

  const data = {};
  pairs.forEach(pair => {
    const [key, ...rest] = pair.split('=');
    data[key.trim().toLowerCase()] = rest.join('=').trim();
  });

  if (!data.name || !data.service || !data.date || !data.time || !data.phone) {
    console.log('[Booking] FAIL: missing fields -', JSON.stringify(data));
    return null;
  }

  // Phone: extract digits only, accept 10 or 11 digits (handles country codes)
  let digits = data.phone.replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) digits = digits.slice(1);
  if (digits.length < 10) {
    console.log('[Booking] FAIL: phone too short -', data.phone, '->', digits);
    return null;
  }
  const cleanPhone = digits.slice(0, 10);

  // Date/time parsing - try ISO first, then flexible
  let dateTime;
  try {
    dateTime = new Date(`${data.date}T${data.time}:00`);
    if (isNaN(dateTime.getTime())) dateTime = new Date(`${data.date} ${data.time}`);
    if (isNaN(dateTime.getTime())) {
      console.log('[Booking] FAIL: invalid date/time -', data.date, data.time);
      return null;
    }
  } catch {
    console.log('[Booking] FAIL: date parse error -', data.date, data.time);
    return null;
  }

  return {
    name:     data.name.trim(),
    service:  data.service.trim(),
    dateTime: dateTime.toISOString(),
    phone:    cleanPhone,
    stylist:  'Any available',
  };
}

// --- ElevenLabs WebSocket URL ------------------------------------------------
function getElWsUrl() {
  const voiceId = process.env.ELEVENLABS_VOICE_ID || 'hpp4J3VqNfWAUOO0d1Us';
  return `wss://api.elevenlabs.io/v1/text-to-speech/${voiceId}/stream-input` +
    `?model_id=eleven_flash_v2_5&output_format=ulaw_8000&optimize_streaming_latency=4`;
}

// --- Speak a static text string through ElevenLabs -> Twilio ----------------
function speakStatic(text, twilioWs, streamSid) {
  return new Promise((resolve) => {
    const ws = new WebSocket(getElWsUrl());

    ws.once('open', () => {
      ws.send(JSON.stringify({
        text: ' ',
        xi_api_key: process.env.ELEVENLABS_API_KEY,
        voice_settings: { stability: 0.5, similarity_boost: 0.8 },
      }));
      ws.send(JSON.stringify({ text, flush: true }));
      ws.send(JSON.stringify({ text: '' }));
    });

    ws.on('message', raw => {
      try {
        const msg = JSON.parse(raw);
        if (msg.audio && twilioWs.readyState === WebSocket.OPEN) {
          twilioWs.send(JSON.stringify({
            event: 'media', streamSid,
            media: { payload: msg.audio },
          }));
        }
        if (msg.isFinal) ws.close();
      } catch { /* ignore parse errors */ }
    });

    ws.on('close', resolve);
    ws.on('error', (err) => { console.error('[EL static] Error:', err.message); resolve(); });
  });
}

// --- Main WebSocket Handler (called once per inbound call) -------------------
function handleMediaStream(twilioWs) {
  let streamSid        = null;
  let callSid          = null;
  let messages         = [];      // Claude conversation history
  let dgConn           = null;    // Deepgram live connection
  let isSpeaking       = false;   // Is Luna currently speaking?
  let abortFlag        = false;   // Signal to abort current turn
  let keepAlive        = null;    // Deepgram keepalive interval
  let bookingFailCount = 0;       // Consecutive booking parse failures

  // -- Helpers ----------------------------------------------------------------

  function sendAudio(base64) {
    if (twilioWs.readyState === WebSocket.OPEN && streamSid) {
      twilioWs.send(JSON.stringify({
        event: 'media', streamSid,
        media: { payload: base64 },
      }));
    }
  }

  function clearBuffer() {
    if (twilioWs.readyState === WebSocket.OPEN && streamSid) {
      twilioWs.send(JSON.stringify({ event: 'clear', streamSid }));
    }
  }

  function hangUp() {
    if (!callSid) return;
    const tc = twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);
    tc.calls(callSid).update({ status: 'completed' }).catch(err =>
      console.error('[Stream] Hangup error:', err.message)
    );
  }

  function transferToOwner() {
    if (!callSid) return;
    const tc = twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);
    tc.calls(callSid).update({
      twiml: `<Response><Dial>${process.env.OWNER_PHONE_NUMBER}</Dial></Response>`,
    }).catch(e => console.error('[Booking] Transfer error:', e.message));
  }

  // -- Stream Claude response to ElevenLabs sentence-by-sentence -------------
  async function processUserTurn(transcript) {
    console.log(`[STT] "${transcript}"`);
    abortFlag  = false;
    isSpeaking = true;

    messages.push({ role: 'user', content: transcript });

    // Open ElevenLabs WebSocket immediately (in parallel with Claude)
    const elWs        = new WebSocket(getElWsUrl());
    let   elReady     = false;
    let   tokenBuffer = [];
    let   bosSent     = false;
    let   fullText    = '';
    let   sentBuf     = '';

    const elAudioDone = new Promise(resolve => {
      elWs.on('close', resolve);
      elWs.on('error', (err) => {
        console.error('[EL stream] Error:', err.message);
        resolve();
      });
    });

    elWs.on('open', () => {
      elReady = true;
      elWs.send(JSON.stringify({
        text: ' ',
        xi_api_key: process.env.ELEVENLABS_API_KEY,
        voice_settings: { stability: 0.5, similarity_boost: 0.8 },
        generation_config: { chunk_length_schedule: [50, 120, 200] },
      }));
      bosSent = true;
      for (const t of tokenBuffer) {
        elWs.send(JSON.stringify({ text: t }));
      }
      tokenBuffer = [];
    });

    elWs.on('message', raw => {
      try {
        const msg = JSON.parse(raw);
        if (msg.audio && !abortFlag) sendAudio(msg.audio);
        if (msg.isFinal) elWs.close();
      } catch { /* ignore */ }
    });

    function sendToEL(text) {
      if (abortFlag) return;
      if (elReady && bosSent) {
        elWs.send(JSON.stringify({ text }));
      } else {
        tokenBuffer.push(text);
      }
    }

    function flushSentBuffer() {
      if (sentBuf.trim().length > 0) {
        sendToEL(sentBuf);
        sentBuf = '';
      }
    }

    // -- Stream Claude --------------------------------------------------------
    const t0     = Date.now();
    let firstTok = true;

    try {
      const stream = anthropic.messages.stream({
        model:      'claude-haiku-4-5',
        max_tokens: 200,
        system:     getSystemPrompt(),
        messages,
      });

      for await (const event of stream) {
        if (abortFlag) break;
        if (event.type !== 'content_block_delta') continue;
        if (event.delta.type !== 'text_delta') continue;

        const tok = event.delta.text;
        fullText += tok;
        sentBuf  += tok;

        if (firstTok) {
          console.log(`[Claude] First token: ${Date.now() - t0}ms`);
          firstTok = false;
        }

        // Stop streaming to EL if we hit a special command
        if (fullText.includes('BOOKING_REQUEST:') || fullText.includes('TRANSFER_REQUEST')) {
          if (elWs.readyState === WebSocket.OPEN) elWs.close();
          break;
        }

        // Flush complete sentences to EL immediately
        const m = sentBuf.match(/^(.*?[.!?]+\s+)/s);
        if (m && m[1].length > 5) {
          sendToEL(m[1]);
          sentBuf = sentBuf.slice(m[1].length);
        }
      }

      // Flush remaining buffer (not a booking)
      if (!fullText.includes('BOOKING_REQUEST:') && !abortFlag) {
        flushSentBuffer();
        if (elWs.readyState === WebSocket.OPEN) {
          elWs.send(JSON.stringify({ text: '' })); // EOS
        }
        messages.push({ role: 'assistant', content: fullText });
      }

    } catch (err) {
      if (!abortFlag) console.error('[Claude] Error:', err.message);
      if (elWs.readyState === WebSocket.OPEN) elWs.close();
    }

    // Wait for EL audio to finish
    if (!abortFlag && !fullText.includes('BOOKING_REQUEST:') && !fullText.includes('TRANSFER_REQUEST')) {
      await elAudioDone;
    } else {
      if (elWs.readyState === WebSocket.OPEN) elWs.close();
    }

    // -- Handle transfer request ---------------------------------------------
    if (fullText.includes('TRANSFER_REQUEST') && !abortFlag) {
      console.log('[Transfer] Caller requested human - transferring to owner');
      await speakStatic(
        'Of course! Let me connect you directly to the shop right now. Please hold.',
        twilioWs, streamSid
      );
      transferToOwner();
    }

    // -- Handle booking -------------------------------------------------------
    if (fullText.includes('BOOKING_REQUEST:') && !abortFlag) {
      const booking = parseBookingRequest(fullText);

      if (booking) {
        bookingFailCount = 0;
        console.log('[Booking]', JSON.stringify(booking));

        try { await bookAppointment(booking); } catch (e) {
          console.error('[Booking] Calendar error (non-fatal):', e.message);
        }
        try { saveBooking(booking); } catch (e) {
          console.error('[Booking] DB error (non-fatal):', e.message);
        }
        sendConfirmation(booking).catch(e =>
          console.error('[Booking] SMS error (non-fatal):', e.message)
        );

        const confirm = `Perfect! I have booked your ${booking.service} appointment. You will get a text confirmation shortly. See you then!`;
        await speakStatic(confirm, twilioWs, streamSid);
        setTimeout(hangUp, 800);

      } else {
        bookingFailCount++;
        console.log(`[Booking] Parse failed (attempt ${bookingFailCount}/3)`);

        if (bookingFailCount >= 3) {
          // 3 strikes - transfer to owner's real number
          console.log('[Booking] 3 failures - transferring to owner');
          await speakStatic(
            'I am so sorry about the trouble. Let me connect you directly to our team right now.',
            twilioWs, streamSid
          );
          transferToOwner();
        } else {
          await speakStatic(
            'I am sorry, I had trouble capturing your phone number. Could you please say it slowly, one digit at a time?',
            twilioWs, streamSid
          );
        }
      }
    }

    isSpeaking = false;
    console.log(`[Turn] Complete in ${Date.now() - t0}ms`);
  }

  // -- Deepgram setup --------------------------------------------------------
  async function initDeepgram() {
    // Step 1: create connection object (does NOT open the WebSocket yet)
    dgConn = await deepgramClient.listen.v1.connect({
      model:            'nova-2-phonecall',
      language:         'en-US',
      encoding:         'mulaw',
      sample_rate:      8000,
      channels:         1,
      endpointing:      300,
      interim_results:  true,
      smart_format:     true,
      utterance_end_ms: 1000,
    });

    // Step 2: register event handlers BEFORE connecting
    dgConn.on('message', async data => {
      if (data.type !== 'Results') return;
      const transcript = data.channel?.alternatives?.[0]?.transcript?.trim();
      if (!transcript) return;

      // Barge-in
      if (isSpeaking && data.is_final) {
        console.log('[Barge-in] Interrupting');
        abortFlag  = true;
        isSpeaking = false;
        clearBuffer();
      }

      // End of utterance -> Claude
      if (data.speech_final && !isSpeaking) {
        await processUserTurn(transcript);
      }
    });

    dgConn.on('error', err => console.error('[Deepgram] Error:', err));

    // Step 3: actually initiate the WebSocket connection
    dgConn.connect();

    // Step 4: wait for the connection to open
    await new Promise((resolve, reject) => {
      dgConn.on('open', resolve);
      setTimeout(() => reject(new Error('Deepgram connection timeout')), 10_000);
    });

    console.log('[Deepgram] Connected');

    // KeepAlive every 10s
    keepAlive = setInterval(() => {
      try {
        if (dgConn && dgConn.socket && dgConn.socket.readyState === 1) {
          dgConn.socket.send(JSON.stringify({ type: 'KeepAlive' }));
        }
      } catch {}
    }, 10_000);
  }

  // -- Cleanup ---------------------------------------------------------------
  function cleanup() {
    clearInterval(keepAlive);
    if (dgConn && dgConn.socket) { try { dgConn.socket.close(); } catch {} dgConn = null; }
    abortFlag = true;
    console.log(`[Stream] Call ${callSid} ended`);
  }

  // -- Twilio WebSocket events -----------------------------------------------
  twilioWs.on('message', async rawData => {
    let msg;
    try { msg = JSON.parse(rawData); } catch { return; }

    switch (msg.event) {
      case 'connected':
        console.log('[Stream] Twilio WebSocket connected');
        break;

      case 'start':
        streamSid = msg.start.streamSid;
        callSid   = msg.start.callSid;
        console.log(`[Stream] Call started - ${callSid}`);
        initDeepgram().then(async () => {
          isSpeaking = true;
          await speakStatic(
            'Hey! Thanks for calling The Barber Shop. I am Luna. How can I help you today?',
            twilioWs, streamSid
          );
          isSpeaking = false;
        }).catch(err => console.error('[Stream] Init error:', err.message));
        break;

      case 'media':
        if (dgConn && dgConn.socket && dgConn.socket.readyState === 1 && msg.media && msg.media.payload) {
          dgConn.socket.send(Buffer.from(msg.media.payload, 'base64'));
        }
        break;

      case 'stop':
        cleanup();
        break;
    }
  });

  twilioWs.on('close', cleanup);
  twilioWs.on('error', err => console.error('[Stream] WS error:', err.message));
}

module.exports = { handleMediaStream };
