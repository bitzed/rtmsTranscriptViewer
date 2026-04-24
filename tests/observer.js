// RTMS reconnection test observer.
//
// Connects to the running index.js SSE stream (/events), tails interesting
// log lines in the terminal with elapsed-time prefixes, and extracts the
// active media WSS host so the pfctl/nft block scripts can pick it up from
// /tmp/rtms-target-host. Block/unblock events written to
// /tmp/rtms-block-events.log by the scripts are also merged into the display.

import http from 'http';
import fs from 'fs';
import path from 'path';

const PORT = Number(process.env.PORT || 3000);
const TARGET_HOST_FILE = '/tmp/rtms-target-host';
const BLOCK_EVENTS_FILE = '/tmp/rtms-block-events.log';

const C = {
  reset: '\x1b[0m',
  dim:   '\x1b[2m',
  red:   '\x1b[31m',
  green: '\x1b[32m',
  yellow:'\x1b[33m',
  blue:  '\x1b[34m',
  magenta:'\x1b[35m',
  cyan:  '\x1b[36m',
  bold:  '\x1b[1m',
};

let tZero = null;              // ms since epoch of first Handshake OK
let lastMediaCloseAt = null;   // ms since epoch of most recent media close
let lastBlockStartAt = null;   // ms since epoch of latest BLOCK_START event
let mediaHost = null;
let transcriptCount = 0;

function fmtElapsed(fromMs) {
  if (fromMs == null) return '  --:--:--';
  const d = Math.max(0, Date.now() - fromMs);
  const s = Math.floor(d / 1000);
  const hh = String(Math.floor(s / 3600)).padStart(2, '0');
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  const ms = String(d % 1000).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

function prefix() {
  const t = fmtElapsed(tZero);
  const since = lastBlockStartAt
    ? ` ${C.magenta}[block+${fmtElapsed(lastBlockStartAt)}]${C.reset}`
    : (lastMediaCloseAt
        ? ` ${C.yellow}[close+${fmtElapsed(lastMediaCloseAt)}]${C.reset}`
        : '');
  return `${C.dim}[T+${t}]${C.reset}${since}`;
}

function out(color, tag, msg) {
  process.stdout.write(`${prefix()} ${color}${tag}${C.reset} ${msg}\n`);
}

function info(msg)  { out(C.cyan,    '[INFO] ', msg); }
function warn(msg)  { out(C.yellow,  '[WARN] ', msg); }
function err(msg)   { out(C.red,     '[ERR ] ', msg); }
function ok(msg)    { out(C.green,   '[ OK ] ', msg); }
function ev(msg)    { out(C.magenta, '[EVT ] ', msg); }
function tr(msg)    { out(C.blue,    '[TRN ] ', msg); }

function writeTargetHost(host) {
  try {
    fs.writeFileSync(TARGET_HOST_FILE, host + '\n', { mode: 0o644 });
  } catch (e) {
    warn(`Failed to write ${TARGET_HOST_FILE}: ${e.message}`);
  }
}

// Classify a log line from the index.js process and update state/display.
function handleLogLine(line) {
  // Handshake OK. Media URL: wss://<host>:<port> (Server: <cc>)
  const m = line.match(/Handshake OK\. Media URL:\s+wss:\/\/([^\s:]+):(\d+)/);
  if (m) {
    const [, host, port] = m;
    const target = `${host}:${port}`;
    if (tZero === null) {
      tZero = Date.now();
      mediaHost = target;
      writeTargetHost(target);
      ok(`T=0 anchored on first media handshake. target=${C.bold}${target}${C.reset}`);
    } else {
      mediaHost = target;
      writeTargetHost(target);
      ok(`Re-handshake OK. target=${C.bold}${target}${C.reset}`);
      lastMediaCloseAt = null; // reconnected, clear close stopwatch
    }
    return;
  }

  if (/socket closed/.test(line)) {
    lastMediaCloseAt = Date.now();
    warn(`Media socket CLOSED detected — ${line.trim()}`);
    return;
  }

  if (/Reconnecting in 3s/.test(line)) {
    ev(`Reconnect scheduled (3s) — ${line.trim()}`);
    return;
  }

  if (/Signaling not ready\. Restarting both sockets/.test(line)) {
    warn(`Signaling ALSO down — full restart — ${line.trim()}`);
    return;
  }

  if (/\[TRANSCRIPT\]/.test(line)) {
    transcriptCount++;
    tr(`#${transcriptCount}  ${line.trim()}`);
    return;
  }

  if (/RTMS Started:/.test(line)) {
    ev(line.trim());
    return;
  }

  if (/RTMS Stopped:/.test(line)) {
    ev(line.trim());
    return;
  }

  // Uncomment to see every log line:
  // process.stdout.write(`${prefix()} ${C.dim}${line.trim()}${C.reset}\n`);
}

function connectSSE() {
  info(`Connecting SSE to http://localhost:${PORT}/events ...`);
  const req = http.get({
    host: '127.0.0.1',
    port: PORT,
    path: '/events',
    headers: { Accept: 'text/event-stream' },
  }, (res) => {
    if (res.statusCode !== 200) {
      err(`SSE HTTP ${res.statusCode}. Is index.js running on port ${PORT}?`);
      res.resume();
      setTimeout(connectSSE, 2000);
      return;
    }
    ok(`SSE connected. Waiting for first media handshake to anchor T=0...`);

    let buf = '';
    res.setEncoding('utf8');
    res.on('data', (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf('\n\n')) !== -1) {
        const frame = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const lines = frame.split('\n');
        let event = 'message';
        const dataLines = [];
        for (const l of lines) {
          if (l.startsWith('event:')) event = l.slice(6).trim();
          else if (l.startsWith('data:')) dataLines.push(l.slice(5).replace(/^ /, ''));
        }
        const data = dataLines.join('\n');
        if (event === 'log') handleLogLine(data);
        // transcript frames also arrive as JSON; the textual [TRANSCRIPT] log
        // line already covers visibility, so we ignore structured transcripts
        // to keep the display single-source.
      }
    });
    res.on('end', () => {
      warn('SSE stream ended. Reconnecting in 2s...');
      setTimeout(connectSSE, 2000);
    });
  });
  req.on('error', (e) => {
    err(`SSE error: ${e.message}. Retrying in 2s...`);
    setTimeout(connectSSE, 2000);
  });
}

// Tail /tmp/rtms-block-events.log for BLOCK_START / BLOCK_END written by the
// test shell scripts. The file may not exist yet; handle create + append.
function tailBlockEvents() {
  let pos = 0;
  try {
    if (fs.existsSync(BLOCK_EVENTS_FILE)) {
      pos = fs.statSync(BLOCK_EVENTS_FILE).size;
    } else {
      fs.writeFileSync(BLOCK_EVENTS_FILE, '', { mode: 0o644 });
    }
  } catch (e) {
    warn(`Cannot access ${BLOCK_EVENTS_FILE}: ${e.message}`);
  }

  setInterval(() => {
    let st;
    try { st = fs.statSync(BLOCK_EVENTS_FILE); } catch { return; }
    if (st.size < pos) pos = 0; // file truncated
    if (st.size === pos) return;
    const fd = fs.openSync(BLOCK_EVENTS_FILE, 'r');
    const buf = Buffer.alloc(st.size - pos);
    fs.readSync(fd, buf, 0, buf.length, pos);
    fs.closeSync(fd);
    pos = st.size;
    const text = buf.toString('utf8');
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      handleBlockEvent(line);
    }
  }, 200);
}

function handleBlockEvent(line) {
  // Format: <ISO> BLOCK_START <label> <seconds>s host=<h:p> ips=<csv>
  //         <ISO> BLOCK_END   <label>
  const parts = line.split(/\s+/);
  const [iso, kind, label, ...rest] = parts;
  if (kind === 'BLOCK_START') {
    lastBlockStartAt = Date.parse(iso) || Date.now();
    out(C.red + C.bold, '[BLK▶]', `${label} START  ${rest.join(' ')}`);
  } else if (kind === 'BLOCK_END') {
    const dur = lastBlockStartAt ? fmtElapsed(lastBlockStartAt) : '?';
    out(C.green + C.bold, '[BLK■]', `${label} END    held=${dur}`);
    lastBlockStartAt = null;
  } else {
    out(C.dim, '[BLK?]', line);
  }
}

// Periodic heartbeat so the tail is obviously live even when idle.
function heartbeat() {
  setInterval(() => {
    if (tZero == null) return;
    out(C.dim, '[beat]',
      `tx=${transcriptCount}  target=${mediaHost ?? '?'}  ` +
      `lastClose=${lastMediaCloseAt ? fmtElapsed(lastMediaCloseAt) : '—'}  ` +
      `lastBlock=${lastBlockStartAt ? fmtElapsed(lastBlockStartAt) : '—'}`);
  }, 5000);
}

process.on('SIGINT', () => {
  info('observer.js shutting down');
  process.exit(0);
});

info(`Observer starting. PORT=${PORT}`);
info(`Target host will be written to ${TARGET_HOST_FILE}`);
info(`Block events will be tailed from ${BLOCK_EVENTS_FILE}`);
connectSSE();
tailBlockEvents();
heartbeat();
