import { RTMSManager } from './RTMSManager.js';
import WebhookManager from './WebhookManager.js';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import http from 'http';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.join(__dirname, '.env') });

const { MEDIA_PARAMS } = RTMSManager;

const appConfig = {
  port: process.env.PORT || 3000,
};

const rtmsConfig = {
  logging: 'info',
  mediaTypes: RTMSManager.MEDIA.TRANSCRIPT,
  credentials: {
    meeting: {
      clientId: process.env.ZOOM_CLIENT_ID,
      clientSecret: process.env.ZOOM_CLIENT_SECRET,
      zoomSecretToken: process.env.ZOOM_SECRET_TOKEN,
    }
  },
  mediaParams: {
    transcript: {
      contentType: MEDIA_PARAMS.MEDIA_CONTENT_TYPE_TEXT,
      language: MEDIA_PARAMS.LANGUAGE_ID_JAPANESE,
      // language: MEDIA_PARAMS.LANGUAGE_ID_HEBREW,
      // enable_lid: false で自動言語検出(LID)を無効化し、language(src_language) を強制する
      enableLid: false,
    }
  }
};

console.log('[save_transcript] App Configuration:', appConfig);
console.log('[save_transcript] RTMS Configuration:', RTMSManager.redactSecrets(rtmsConfig));

const app = express();
const server = http.createServer(app);

await RTMSManager.init(rtmsConfig);

// --- SSE: transcript + ログをブラウザにリアルタイム配信 ---
const sseClients = new Set();

app.get('/events', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  sseClients.add(res);
  req.on('close', () => sseClients.delete(res));
});

function broadcastTranscript(data) {
  const msg = `event: transcript\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of sseClients) client.write(msg);
}

function broadcastLog(line) {
  const msg = `event: log\ndata: ${line}\n\n`;
  for (const client of sseClients) client.write(msg);
}

// Intercept console output to broadcast logs to browser
const origLog = console.log.bind(console);
const origWarn = console.warn.bind(console);
const origError = console.error.bind(console);

function formatArgs(args) {
  return args.map(a => typeof a === 'object' ? JSON.stringify(a) : String(a)).join(' ');
}

console.log = (...args) => { origLog(...args); broadcastLog(formatArgs(args)); };
console.warn = (...args) => { origWarn(...args); broadcastLog('[WARN] ' + formatArgs(args)); };
console.error = (...args) => { origError(...args); broadcastLog('[ERROR] ' + formatArgs(args)); };

// --- Static HTML UI ---
app.use(express.static(path.join(__dirname, 'public')));

// --- Webhook ---
const webhookManager = new WebhookManager({
  config: {
    webhookPath: process.env.WEBHOOK_PATH || '/webhook',
    zoomSecretToken: rtmsConfig.credentials.meeting.zoomSecretToken,
  },
  app: app
});

webhookManager.on('event', (event, payload) => {
  console.log('[save_transcript] Webhook Event:', event);
  RTMSManager.handleEvent(event, payload);
});

webhookManager.setup();

// --- RTMS Events ---
RTMSManager.on('transcript', (payload) => {
  const { text, userName, startTime } = payload;
  const ts = new Date(startTime).toLocaleTimeString();
  console.log(`[TRANSCRIPT] ${ts}  ${userName}: ${text}`);
  broadcastTranscript({ text, userName, startTime });
});

RTMSManager.on('meeting.rtms_started', (payload) => {
  console.log('[save_transcript] RTMS Started:', payload.meeting_uuid);
});

RTMSManager.on('meeting.rtms_stopped', (payload) => {
  console.log('[save_transcript] RTMS Stopped:', payload.meeting_uuid);
});

server.listen(appConfig.port, () => {
  console.log(`[save_transcript] Server listening on port ${appConfig.port}`);
  console.log(`[save_transcript] Transcript UI: http://localhost:${appConfig.port}`);
  console.log(`[save_transcript] Webhook endpoint: http://localhost:${appConfig.port}${process.env.WEBHOOK_PATH || '/webhook'}`);
});

process.on('SIGINT', async () => {
  console.log('[save_transcript] Shutting down...');
  server.close();
  await RTMSManager.stop();
  process.exit(0);
});
