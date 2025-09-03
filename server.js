import 'dotenv/config';
import express from 'express';
import fetch from 'node-fetch';
import crypto from 'crypto';

const app = express();

// Keep raw body so we can verify or inspect if needed
app.use((req, res, next) => {
  let data = [];
  req.on('data', (c) => data.push(c));
  req.on('end', () => {
    req.rawBody = Buffer.concat(data);
    next();
  });
});
app.use(express.json({ limit: '2mb' }));

// ----- ENV -----
const { RECALL_API_KEY, RECALL_REGION, PUBLIC_BASE_URL, RECALL_WEBHOOK_SECRET } =
  process.env;

if (!RECALL_API_KEY || !RECALL_REGION || !PUBLIC_BASE_URL) {
  console.error('Missing RECALL_API_KEY, RECALL_REGION, or PUBLIC_BASE_URL in .env');
  process.exit(1);
}
if (!RECALL_WEBHOOK_SECRET) {
  console.warn('RECALL_WEBHOOK_SECRET is empty. Generate one with: npm run gen-secret');
}

const RECALL_API_BASE = `https://${RECALL_REGION}.recall.ai/api/v1`;
const RECALL_AUTH_HDR = { Authorization: `Bearer ${RECALL_API_KEY}` };

// ----- HEALTH -----
app.get('/healthz', (_req, res) => res.status(200).json({ ok: true }));

// ----- REAL-TIME WEBHOOK (low-latency transcripts) -----
// We protect it with a shared secret in the query string.
// Example final URL you’ll send to Recall on bot creation:
//   https://your-domain.com/webhooks/recall-rt?token=<RECALL_WEBHOOK_SECRET>
app.post('/webhooks/recall-rt', (req, res) => {
  const token = req.query.token || '';
  if (!RECALL_WEBHOOK_SECRET || token !== RECALL_WEBHOOK_SECRET) {
    return res.status(401).send('invalid token');
  }

  const { event, data } = req.body || {};
  if (!event) {
    return res.status(200).send('noop');
  }

  // Handle transcripts
  if (event === 'transcript.data' || event === 'transcript.partial_data') {
    const words = data?.data?.words || [];
    const text = words.map((w) => w.text).join(' ').trim();
    const isFinal = event === 'transcript.data';
    if (text) {
      console.log(`[RT][${isFinal ? 'final' : 'partial'}] ${text}`);
      if (isFinal) {
        // TODO: call your LLM + speak back (Output Media/Audio). For now, just log.
      }
    }
  }

  // Handle participant events if you subscribe to them
  if (event?.startsWith('participant_events.')) {
    console.log('[RT][participant]', event, data?.data?.participant?.name);
  }

  res.status(200).send('ok');
});

// ----- JOIN ENDPOINT -----
// Call this from your app to create a bot that joins a meeting and streams
// real-time transcripts to the webhook above.
app.post('/bots/join', async (req, res) => {
  try {
    const { meeting_url, language_code = 'en', lowLatency = true, subscribeChat = false } =
      req.body || {};
    if (!meeting_url) return res.status(400).json({ error: 'missing meeting_url' });

    const events = [
      'transcript.data',
      'transcript.partial_data',
      'participant_events.join',
      'participant_events.leave',
      'participant_events.speech_on'
    ];
    if (subscribeChat) events.push('participant_events.chat_message');

    const body = {
      meeting_url,
      recording_config: {
        transcript: {
          provider: {
            recallai_streaming: lowLatency
              ? { mode: 'prioritize_low_latency', language_code }
              : { language_code }
          }
        },
        realtime_endpoints: [
          {
            type: 'webhook',
            url: `${PUBLIC_BASE_URL}/webhooks/recall-rt?token=${encodeURIComponent(
              RECALL_WEBHOOK_SECRET
            )}`,
            events
          }
        ]
      }
    };

    const r = await fetch(`${RECALL_API_BASE}/bot/`, {
      method: 'POST',
      headers: {
        ...RECALL_AUTH_HDR,
        accept: 'application/json',
        'content-type': 'application/json'
      },
      body: JSON.stringify(body)
    });

    const json = await r.json();
    if (!r.ok) {
      console.error('Recall create bot failed:', r.status, json);
      return res.status(r.status).json(json);
    }

    // Respond with the bot id and status so your UI can show it joined.
    return res.status(200).json({
      bot_id: json.id,
      status: json.status,
      meeting_url: json.meeting_url
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'failed_to_create_bot' });
  }
});

// ----- OPTIONAL: DASHBOARD WEBHOOK (non-real-time) -----
// If you also create a dashboard webhook in Recall (e.g., bot.status_change),
// set RECALL_DASH_WEBHOOK_SECRET in .env and verify here.
// NOTE: The exact header name/format can change; consult your dashboard page and adapt.
app.post('/webhooks/recall-dashboard', (req, res) => {
  // Example skeleton (replace with the signature scheme shown in the UI)
  // const sig = req.get('x-recall-signature-256') || '';
  // const expected = 'sha256=' + crypto.createHmac('sha256', process.env.RECALL_DASH_WEBHOOK_SECRET)
  //   .update(req.rawBody)
  //   .digest('base64');
  // if (sig !== expected) return res.status(401).send('invalid signature');

  console.log('[DASH]', req.body?.event);
  return res.status(200).send('ok');
});

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => console.log(`Webhook server listening on :${PORT}`));
