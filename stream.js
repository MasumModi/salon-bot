'use strict';
/**
 * stream.js - Real-time bidirectional voice streaming for The Barber Shop bot.
 *
 * Pipeline per call:
 *   Twilio (mulaw 8kHz) -> Deepgram STT -> Claude AI -> ElevenLabs TTS -> Twilio
 */

const WebSocket = require('ws');
const Anthropic = require('@anthropic-ai/sdk');
const { DeepgramClient } = require('@deepgram/sdk');
const twilio = require('twilio');
const { bookAppointment } = require('./calendar');
const { sendConfirmation } = require('./sms');
const { saveBooking } = require('./db');

const anthropic = new Anthropic();
const deepgramClient = new DeepgramClient(process.env.DEEPGRAM_API_KEY);

// --- System Prompt -----------------------------------------------------------
function getSystemPrompt() {
  const currentDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Toronto',
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
  }).format(new Date());

  return `You are Luna, the phone receptionist for The Barber Shop in Cambridge, ON.
PHONE CALL RULES: Plain text only - no emojis or special characters. Max 2 short sentences per reply. Be warm, confident, and natural.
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

BOOKING: Collect these 4 pieces of information. The caller may provide them in ANY order - capture everything they give you upfront and only ask for what is still missing.
Required fields:
  - Name (first name only)
  - Service (if multiple services requested with "and", combine them e.g. "Men's Haircut + Beard Trim"; only ask for clarification if they say "or" or "maybe")
  - Date (convert to YYYY-MM-DD)
  - Time (convert to HH:MM in 24-hour format)

Rules:
  - Never ask for information already provided in this conversation
  - If the caller gives multiple pieces at once (e.g. "haircut today at 5"), capture ALL of them
  - Ask for at most one missing piece per response
  - Once you have all 4 fields, output ONLY this exact line and nothing else:
    BOOKING_REQUEST: name=X, service=X, date=YYYY-MM-DD, time=HH:MM

EDGE CASES:
- Fully booked: suggest the next available day
- Walk-ins: welcome them warmly, offer to book to guarantee their spot
- Angry caller: apologize sincerely, offer to connect them to the owner
- Cannot help: offer to leave a message for the owner
- If caller asks to speak to a human, the owner, or a real person: output exactly "TRANSFER_REQUEST" on its own line and nothing else`.trim();
}

// --- Parse BOOKING_REQUEST ---------------------------------------------------
function parseBookingRequest(text) {
  const bookingLine = text.match(/BOOKING_REQUEST:\s*(.+)/i)?.[1] || '';
  console.log('[Booking] Raw line:', bookingLine.trim());

  const pairs = bookingLine.match(/(name|service|date|time)\s*=\s*([^,\n]+)/gi);
  console.log('[Booking] Pairs found:', pairs ? pairs.length : 0);

  if (!pairs || pairs.length < 4) {
    console.log('[Booking] FAIL: fewer than 4 fields parsed');
    return null;
  }

  const data = {};
  pairs.forEach(pair => {
    const [key, ...rest] = pair.split('=');
    data[key.trim().toLowerCase()] = rest.join('=').trim();
  });

  if (!data.name || !data.service || !data.date || !data.time) {
    console.log('[Booking] FAIL: missing fields -', JSON.stringify(data));
    return null;
  }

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
    name: data.name.trim(),
    service: data.service.trim(),
    dateTime: dateTime.toISOString(),
    phone: 'ai_' + Date.now(), // placeholder — no customer phone collected
    stylist: 'Any available',
  };
}

// --- ElevenLabs WebSocket URL ------------------------------------------------
function getElWsUrl() {
  const voiceId = process.env.ELEVENLABS_VOICE_ID || 'hpp4J3VqNfWAUOO0d1Us';
  return `wss://api.elevenlabs.io/v1/text-to-speech/${voiceId}/stream-input` +
    `?model_id=eleven_flash_v2_5&output_format=ulaw_8000&optimize_streaming_latency=4`;
}

// --- Speak a static text string through ElevenLabs -> Twilio ----------------
// getAborted: optional function — if it returns true, the playback wait is cut short
function speakStatic(text, twilioWs, streamSid, getAborted) {
  return new Promise((resolve) => {
    const ws = new WebSocket(getElWsUrl());
    let totalAudioBytes = 0;
    let firstAudioAt = null;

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
          if (!firstAudioAt) firstAudioAt = Date.now();
          totalAudioBytes += Buffer.from(msg.audio, 'base64').length;
          twilioWs.send(JSON.stringify({
            event: 'media', streamSid,
            media: { payload: msg.audio },
          }));
        }
        if (msg.isFinal) ws.close();
      } catch { /* ignore parse errors */ }
    });

    ws.on('close', () => {
      if (totalAudioBytes === 0) { resolve(); return; }
      // ulaw_8000 = 8000 bytes/sec; wait for the remaining buffer to drain
      const totalDurationMs = (totalAudioBytes / 8000) * 1000;
      const elapsedMs = firstAudioAt ? (Date.now() - firstAudioAt) : 0;
      const waitMs = Math.max(totalDurationMs - elapsedMs + 300, 200);
      console.log(`[EL static] Audio: ${totalDurationMs | 0}ms total, ${elapsedMs | 0}ms elapsed, waiting ${waitMs | 0}ms`);

      // Poll every 100ms — bail out early if barge-in aborted playback
      let waited = 0;
      const timer = setInterval(() => {
        waited += 100;
        if (waited >= waitMs || (getAborted && getAborted())) {
          clearInterval(timer);
          resolve();
        }
      }, 100);
    });

    ws.on('error', err => { console.error('[EL static] Error:', err.message); resolve(); });
  });
}

// --- Main WebSocket Handler (called once per inbound call) -------------------
function handleMediaStream(twilioWs) {
  let streamSid = null;
  let callSid = null;
  let messages = [];      // Claude conversation history
  let dgConn = null;    // Deepgram live connection
  let isSpeaking = false;   // Is Luna currently playing audio?
  let abortFlag = false;   // Signal streaming loop to stop
  let keepAlive = null;    // Deepgram keepalive interval
  let turnLock = false;   // Prevents concurrent processUserTurn calls
  let bookingFailCount = 0;       // Consecutive booking parse failures

  // -- Helpers ----------------------------------------------------------------

  function sendAudio(base64) {
    if (twilioWs.readyState === WebSocket.OPEN && streamSid) {
      twilioWs.send(JSON.stringify({ event: 'media', streamSid, media: { payload: base64 } }));
    }
  }

  function clearBuffer() {
    if (twilioWs.readyState === WebSocket.OPEN && streamSid) {
      twilioWs.send(JSON.stringify({ event: 'clear', streamSid }));
    }
  }

  function hangUp() {
    if (!callSid) return;
    twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN)
      .calls(callSid)
      .update({ status: 'completed' })
      .catch(err => console.error('[Stream] Hangup error:', err.message));
  }

  function transferToOwner() {
    if (!callSid) return;
    twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN)
      .calls(callSid)
      .update({ twiml: `<Response><Dial>${process.env.OWNER_PHONE_NUMBER}</Dial></Response>` })
      .catch(e => console.error('[Transfer] Error:', e.message));
  }

  // -- Main turn handler: STT transcript -> Claude -> ElevenLabs -> Twilio ---
  async function processUserTurn(transcript) {
    // Prevent concurrent turns
    if (turnLock) {
      console.log('[Turn] Skipped (already processing):', transcript.slice(0, 40));
      return;
    }
    turnLock = true;
    abortFlag = false;
    isSpeaking = true;

    const t0 = Date.now();
    console.log(`[STT] "${transcript}"`);

    messages.push({ role: 'user', content: transcript });

    // Open ElevenLabs WebSocket immediately (in parallel with Claude)
    const elWs = new WebSocket(getElWsUrl());
    let elReady = false;
    let bosSent = false;
    let tokenBuffer = [];
    let fullText = '';
    let sentBuf = '';

    // Resolves when EL closes (audio fully delivered to Twilio pipeline)
    const elAudioDone = new Promise(resolve => {
      elWs.on('close', resolve);
      elWs.on('error', () => resolve());
      setTimeout(resolve, 30_000); // safety net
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
      for (const t of tokenBuffer) elWs.send(JSON.stringify({ text: t }));
      tokenBuffer = [];
    });

    elWs.on('message', raw => {
      try {
        const msg = JSON.parse(raw);
        if (msg.audio && !abortFlag) sendAudio(msg.audio);
        if (msg.isFinal) elWs.close();
      } catch { /* ignore */ }
    });

    function sendToEL(chunk) {
      if (abortFlag) return;
      if (elReady && bosSent) elWs.send(JSON.stringify({ text: chunk }));
      else tokenBuffer.push(chunk);
    }

    function flushSentBuffer() {
      if (sentBuf.trim()) { sendToEL(sentBuf); sentBuf = ''; }
    }

    // -- Stream Claude -> ElevenLabs ------------------------------------------
    let firstTok = true;
    let specialDetected = false;

    try {
      const stream = anthropic.messages.stream({
        model: 'claude-haiku-4-5',
        max_tokens: 400,
        system: getSystemPrompt(),
        messages,
      });

      for await (const event of stream) {
        if (abortFlag) break;
        if (event.type !== 'content_block_delta') continue;
        if (event.delta.type !== 'text_delta') continue;

        const tok = event.delta.text;
        fullText += tok;
        sentBuf += tok;

        if (firstTok) {
          console.log(`[Claude] First token: ${Date.now() - t0}ms`);
          firstTok = false;
        }

        // Detected a special command — close EL but keep consuming so Claude
        // can finish writing the full line before we parse it
        if (!specialDetected && (fullText.includes('BOOKING_REQUEST:') || fullText.includes('TRANSFER_REQUEST'))) {
          specialDetected = true;
          if (elWs.readyState === WebSocket.OPEN) elWs.close();
        }

        // Only pipe to EL while no special command has been detected
        if (!specialDetected) {
          const m = sentBuf.match(/^(.*?[.!?]+\s+)/s);
          if (m && m[1].length > 5) {
            sendToEL(m[1]);
            sentBuf = sentBuf.slice(m[1].length);
          }
        }
      }

      // Flush remainder and close EL normally (no special command)
      if (!specialDetected && !abortFlag) {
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

    // Wait for EL audio to finish draining (skip for special commands)
    if (!abortFlag && !specialDetected) {
      await elAudioDone;
    } else {
      if (elWs.readyState === WebSocket.OPEN) elWs.close();
    }

    // -- Handle transfer request ----------------------------------------------
    if (fullText.includes('TRANSFER_REQUEST') && !abortFlag) {
      console.log('[Transfer] Caller requested human');
      await speakStatic('Of course! Let me connect you to the shop right now. Please hold.', twilioWs, streamSid);
      transferToOwner();
    }

    // -- Handle booking -------------------------------------------------------
    if (fullText.includes('BOOKING_REQUEST:') && !abortFlag) {
      const booking = parseBookingRequest(fullText);

      if (booking) {
        bookingFailCount = 0;
        console.log('[Booking] Success:', JSON.stringify(booking));

        try { await bookAppointment(booking); } catch (e) {
          console.error('[Booking] Calendar error (non-fatal):', e.message);
        }
        try { saveBooking(booking); } catch (e) {
          console.error('[Booking] DB error (non-fatal):', e.message);
        }
        sendConfirmation(booking).catch(e =>
          console.error('[Booking] SMS error (non-fatal):', e.message)
        );

        await speakStatic(
          `Perfect! Your ${booking.service} appointment is all booked. We look forward to seeing you!`,
          twilioWs, streamSid
        );
        setTimeout(hangUp, 400);

      } else {
        bookingFailCount++;
        console.log(`[Booking] Parse failed (attempt ${bookingFailCount}/3)`);

        // Save whatever Claude collected so it doesn't repeat those questions
        const ctxLine = fullText.replace(/BOOKING_REQUEST:[^\n]*/i, '').trim();
        if (ctxLine) messages.push({ role: 'assistant', content: ctxLine });

        if (bookingFailCount >= 3) {
          console.log('[Booking] 3 failures - transferring to owner');
          await speakStatic(
            'I am so sorry about the trouble. Let me connect you to our team right now.',
            twilioWs, streamSid
          );
          transferToOwner();
        } else {
          await speakStatic(
            'I am sorry, I did not catch all the details. Could you repeat your name, the service, and when you would like to come in?',
            twilioWs, streamSid
          );
        }
      }
    }

    isSpeaking = false;
    turnLock = false;
    console.log(`[Turn] Complete in ${Date.now() - t0}ms`);
  }

  // -- Deepgram setup --------------------------------------------------------
  async function initDeepgram() {
    dgConn = await deepgramClient.listen.v1.connect({
      model: 'nova-2-phonecall',
      language: 'en-US',
      encoding: 'mulaw',
      sample_rate: 8000,
      channels: 1,
      endpointing: 300,
      interim_results: true,
      smart_format: true,
      utterance_end_ms: 1000,
    });

    dgConn.on('message', async data => {
      if (data.type !== 'Results') return;
      const transcript = data.channel?.alternatives?.[0]?.transcript?.trim();
      if (!transcript) return;

      // Barge-in: caller spoke while Luna was playing audio
      if (isSpeaking && data.is_final) {
        console.log('[Barge-in] Interrupting');
        abortFlag = true;
        isSpeaking = false;
        clearBuffer();
      }

      // End of utterance -> start a Claude turn (guarded by turnLock)
      if (data.speech_final && !isSpeaking && !turnLock) {
        await processUserTurn(transcript);
      }
    });

    dgConn.on('error', err => console.error('[Deepgram] Error:', err));

    dgConn.connect();

    await new Promise((resolve, reject) => {
      dgConn.on('open', resolve);
      setTimeout(() => reject(new Error('Deepgram connection timeout')), 10_000);
    });

    console.log('[Deepgram] Connected');

    keepAlive = setInterval(() => {
      try {
        if (dgConn?.socket?.readyState === 1) {
          dgConn.socket.send(JSON.stringify({ type: 'KeepAlive' }));
        }
      } catch { /* ignore */ }
    }, 10_000);
  }

  // -- Cleanup ---------------------------------------------------------------
  function cleanup() {
    clearInterval(keepAlive);
    if (dgConn?.socket) { try { dgConn.socket.close(); } catch { } dgConn = null; }
    abortFlag = true;
    turnLock = false;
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
        callSid = msg.start.callSid;
        console.log(`[Stream] Call started - ${callSid}`);
        initDeepgram().then(async () => {
          isSpeaking = true;
          await speakStatic(
            'The Barber Shop, Luna speaking. How can I help you?',
            twilioWs, streamSid, () => abortFlag
          );
          // Only reset isSpeaking if no turn is currently processing
          if (!turnLock) isSpeaking = false;
        }).catch(err => console.error('[Stream] Init error:', err.message));
        break;

      case 'media':
        if (dgConn?.socket?.readyState === 1 && msg.media?.payload) {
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
