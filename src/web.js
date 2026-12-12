import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { mediaKind } from './files.js';

const HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>TeleCode</title>
<style>
  :root {
    color-scheme: dark;
    --bg: #0b0f14;
    --panel: #121821;
    --panel-2: #18212c;
    --line: #243041;
    --text: #e6edf3;
    --muted: #8b9bb0;
    --blue: #2f81f7;
    --green: #3fb950;
    --red: #f85149;
    --amber: #d29922;
    --violet: #a371f7;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: radial-gradient(1000px 500px at 20% -10%, #162335 0%, var(--bg) 55%);
    color: var(--text);
    font: 14px/1.55 "Segoe UI", system-ui, -apple-system, sans-serif;
    min-height: 100vh;
  }
  header {
    position: sticky; top: 0; z-index: 5;
    backdrop-filter: blur(12px);
    background: rgba(11,15,20,.82);
    border-bottom: 1px solid var(--line);
    padding: 14px 20px 12px;
  }
  .top { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
  .logo { font-size: 18px; font-weight: 700; letter-spacing: .2px; }
  .logo span { color: var(--blue); }
  .dot { width: 9px; height: 9px; border-radius: 50%; background: var(--green); box-shadow: 0 0 10px var(--green); }
  .dot.off { background: var(--red); box-shadow: 0 0 10px var(--red); }
  .chips { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 12px; }
  .chip {
    background: var(--panel); border: 1px solid var(--line); color: var(--muted);
    border-radius: 999px; padding: 5px 11px; font-size: 12px; white-space: nowrap;
  }
  .chip b { color: var(--text); font-weight: 600; }
  .btn {
    background: var(--panel); border: 1px solid var(--line); color: var(--text);
    border-radius: 8px; padding: 6px 12px; font: inherit; font-size: 12px; cursor: pointer;
    transition: background .15s, border-color .15s, opacity .15s;
  }
  .btn:hover:not(:disabled) { background: var(--panel-2); border-color: #33475f; }
  .btn:disabled { opacity: .5; cursor: default; }
  .btn.danger { color: #ffb4ae; border-color: #5c2b28; background: #26181a; }
  .btn.danger:hover:not(:disabled) { background: #3a2220; border-color: #7d3a35; }
  main { max-width: 980px; margin: 0 auto; padding: 20px 16px 80px; }
  .live {
    display: none; background: linear-gradient(180deg, #142033, #111923);
    border: 1px solid #23405f; border-radius: 14px; padding: 14px 16px; margin-bottom: 20px;
  }
  .live.on { display: block; }
  .live .row { display: flex; gap: 10px; align-items: center; color: var(--muted); font-size: 12px; }
  .pulse { width: 8px; height: 8px; border-radius: 50%; background: var(--amber); animation: pulse 1.2s infinite; }
  @keyframes pulse { 50% { opacity: .25; } }
  .live .task { margin-top: 8px; font-weight: 600; }
  .live .activity { color: var(--amber); margin-top: 2px; }
  .live .preview {
    margin-top: 10px; padding-top: 10px; border-top: 1px dashed var(--line);
    color: #c7d3e1; white-space: pre-wrap; word-break: break-word; max-height: 220px; overflow: auto;
  }
  .messages { display: flex; flex-direction: column; gap: 12px; }
  .msg { display: flex; flex-direction: column; max-width: 86%; }
  .msg.user { align-self: flex-end; align-items: flex-end; }
  .msg.assistant, .msg.bridge, .msg.file { align-self: flex-start; align-items: flex-start; }
  .msg.system { align-self: center; align-items: center; max-width: 94%; }
  .label { font-size: 11px; color: var(--muted); margin: 0 6px 4px; text-transform: uppercase; letter-spacing: .08em; }
  .bubble {
    background: var(--panel); border: 1px solid var(--line); border-radius: 14px;
    padding: 10px 14px; white-space: pre-wrap; word-break: break-word; overflow-wrap: anywhere;
  }
  .user .bubble { background: #1c3d6e; border-color: #2b5a9e; }
  .bridge .bubble { background: var(--panel-2); }
  .system .bubble { background: transparent; border: 0; color: var(--muted); font-size: 12px; padding: 2px 8px; text-align: center; }
  .file .bubble { background: #1d2a1f; border-color: #2f5136; }
  /* Source separation: blue rail = Telegram, violet rail = OpenCode TUI. */
  .msg.src-telegram .bubble { box-shadow: inset 3px 0 0 var(--blue); }
  .msg.src-opencode .bubble {
    background: #1d1833; border-color: #4f3d91; box-shadow: inset 3px 0 0 var(--violet);
  }
  .msg.src-opencode.user .bubble { background: #2a2147; border-color: #5b46a8; }
  .msg.src-opencode.assistant .bubble { background: #1d1833; }
  .msg.src-bridge .bubble { box-shadow: inset 3px 0 0 #3d4b60; }
  .label .via { color: var(--muted); font-weight: 400; letter-spacing: 0; text-transform: none; }
  .msg.src-opencode .label .via { color: var(--violet); }
  .msg.src-telegram .label .via { color: #6ea8fe; }
  .legend .key { display: inline-block; width: 8px; height: 8px; border-radius: 2px; margin: 0 5px 0 9px; vertical-align: middle; }
  .legend .key.tg { background: var(--blue); margin-left: 0; }
  .legend .key.oc { background: var(--violet); }
  .time { font-size: 10px; color: #5f7186; margin: 4px 6px 0; }
  .empty { text-align: center; color: var(--muted); padding: 60px 10px; }
  .banner {
    display: none; background: #3a1d1d; border: 1px solid #6b2b2b; color: #ffd7d7;
    border-radius: 10px; padding: 10px 14px; margin-bottom: 16px;
  }
  .banner.on { display: block; }
  .files { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
  .filetag { font-size: 11px; color: #9fd0a8; background: #14251a; border: 1px solid #2b4a33; border-radius: 8px; padding: 3px 8px; }
  .media { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; width: 100%; }
  .media img, .media video {
    display: block; max-width: 100%; max-height: 360px; border-radius: 10px;
    border: 1px solid var(--line); background: #060a0e; object-fit: contain;
  }
  .media img { cursor: zoom-in; }
  .media audio { width: 100%; max-width: 420px; }
  .media .caption { font-size: 11px; color: var(--muted); margin-top: -3px; }
  footer { position: fixed; bottom: 0; left: 0; right: 0; text-align: center; padding: 8px; font-size: 11px; color: #5f7186; background: rgba(11,15,20,.9); border-top: 1px solid var(--line); }
  footer a { color: #6ea8fe; text-decoration: none; }
  footer a:hover { text-decoration: underline; }
  @media (max-width: 640px) { .msg { max-width: 94%; } main { padding: 14px 10px 70px; } }
</style>
</head>
<body>
<header>
  <div class="top">
    <span class="dot" id="conn"></span>
    <div class="logo">Tele<span>Code</span></div>
    <div style="flex:1"></div>
    <button class="btn danger" id="clearChat" type="button" title="Clear every message from this panel">Clear chat</button>
    <div class="chip" id="clock">--:--:--</div>
  </div>
  <div class="chips">
    <div class="chip">State: <b id="state">…</b></div>
    <div class="chip">Queue: <b id="queue">0</b></div>
    <div class="chip">Session: <b id="session">new</b></div>
    <div class="chip">Model: <b id="model">default</b></div>
    <div class="chip">Thinking: <b id="variant">default</b></div>
    <div class="chip">Uptime: <b id="uptime">0s</b></div>
    <div class="chip">Usage: <b id="usage">—</b></div>
    <div class="chip">PID: <b id="pid">—</b></div>
    <div class="chip legend"><span class="key tg"></span>Telegram<span class="key oc"></span>OpenCode TUI</div>
  </div>
</header>
<main>
  <div class="banner" id="banner">Cannot reach the bridge. Is it running?</div>
  <section class="live" id="live">
    <div class="row"><span class="pulse"></span><span id="liveState">Working…</span><span id="liveElapsed"></span></div>
    <div class="task" id="liveTask"></div>
    <div class="activity" id="liveActivity"></div>
    <div class="preview" id="livePreview"></div>
  </section>
  <div class="messages" id="messages"><div class="empty">No messages yet.</div></div>
</main>
<footer id="footer">TeleCode · Telegram ⇄ OpenCode · made with <span style="color:#3fb950">💚</span> by <a href="https://www.youtube.com/@gilgeekify" target="_blank" rel="noopener noreferrer" style="color:#00ffbb;text-decoration:none">gilgeekify programming</a></footer>
<script>
(function () {
  var token = new URLSearchParams(location.search).get('token') || '';
  function api(path) {
    var url = new URL(path, location.origin);
    if (token) url.searchParams.set('token', token);
    return url.toString();
  }
  var conn = document.getElementById('conn');
  var banner = document.getElementById('banner');
  var messagesEl = document.getElementById('messages');
  var lastSignature = '';
  var lastState = null;
  var firstRender = true;

  function setText(id, value) {
    var el = document.getElementById(id);
    if (el) el.textContent = value;
  }

  function fmtDuration(ms) {
    var total = Math.max(0, Math.floor(ms / 1000));
    var h = Math.floor(total / 3600);
    var m = Math.floor((total % 3600) / 60);
    var s = total % 60;
    if (h) return h + 'h ' + m + 'm';
    if (m) return m + 'm ' + s + 's';
    return s + 's';
  }

  function fmtTokens(count) {
    var value = Number(count) || 0;
    if (value < 1000) return String(value);
    if (value < 1000000) {
      var scaled = value / 1000;
      return (scaled >= 100 ? scaled.toFixed(0) : scaled.toFixed(1)) + 'k';
    }
    return (value / 1000000).toFixed(2) + 'M';
  }

  function fmtUsage(usage) {
    if (!usage) return '—';
    var parts = [];
    if (Number(usage.cost) > 0) parts.push('$' + Number(usage.cost).toFixed(4));
    var tokens = usage.tokens;
    if (tokens && (Number(tokens.input) || Number(tokens.output))) {
      parts.push(fmtTokens(tokens.input) + ' in / ' + fmtTokens(tokens.output) + ' out');
    }
    return parts.length ? parts.join(' · ') : '—';
  }

  function shortSession(id) {
    if (!id) return 'new';
    return id.length > 16 ? id.slice(0, 12) + '…' : id;
  }

  function applyState(state) {
    lastState = state;
    conn.classList.remove('off');
    banner.classList.remove('on');
    setText('state', state.busy ? 'working' : 'idle');
    setText('queue', String(state.queue));
    setText('session', shortSession(state.session));
    setText('model', state.modelName || state.model || 'default');
    var modelEl = document.getElementById('model');
    if (modelEl) modelEl.title = state.model || '';
    setText('variant', state.variant || 'default');
    setText('uptime', fmtDuration(state.uptimeMs));
    setText('usage', fmtUsage(state.lastUsage));
    setText('pid', String(state.pid));
    document.title = (state.busy ? 'Working · ' : '') + 'TeleCode';

    var live = document.getElementById('live');
    var show = state.busy || (state.preview && state.preview.length);
    live.classList.toggle('on', !!show);
    if (show) {
      setText('liveState', state.busy ? 'Working…' : 'Last output');
      setText('liveElapsed', state.taskStartedAt ? ' · ' + fmtDuration(Date.now() - state.taskStartedAt) : '');
      setText('liveTask', state.task || '');
      setText('liveActivity', state.activity || '');
      setText('livePreview', state.preview || '');
    }
  }

  function sourceOf(role, entry) {
    if (entry.source === 'opencode-tui') return 'opencode';
    if (entry.source === 'telegram') return 'telegram';
    if (entry.source === 'bridge') return 'bridge';
    // Older transcript entries have no source; their role is the best hint.
    return role === 'user' || role === 'assistant' ? 'telegram' : 'bridge';
  }

  function inferredKind(name) {
    var ext = String(name || '').split('.').pop().toLowerCase();
    if (['jpg','jpeg','png','gif','webp','bmp','avif'].indexOf(ext) >= 0) return 'image';
    if (['mp3','ogg','oga','m4a','wav','flac','aac','opus'].indexOf(ext) >= 0) return 'audio';
    if (['mp4','m4v','mov','webm','mkv','avi'].indexOf(ext) >= 0) return 'video';
    return null;
  }

  function bubble(role, entry) {
    var wrap = document.createElement('div');
    var source = sourceOf(role, entry);
    wrap.className = 'msg ' + role + ' src-' + source;
    var label = document.createElement('div');
    label.className = 'label';
    var base = role === 'user' ? 'You' : role === 'assistant' ? 'OpenCode' : role === 'file' ? 'File' : role === 'system' ? '' : 'Bridge';
    var via = source === 'opencode' ? 'OpenCode TUI' : source === 'telegram' ? 'Telegram' : '';
    if (base && via) {
      label.textContent = base + ' · ';
      var viaEl = document.createElement('span');
      viaEl.className = 'via';
      viaEl.textContent = via;
      label.appendChild(viaEl);
    } else {
      label.textContent = base;
    }
    if (base) wrap.appendChild(label);
    var b = document.createElement('div');
    b.className = 'bubble';
    b.textContent = entry.text || '';
    wrap.appendChild(b);
    var media = Array.isArray(entry.media) ? entry.media.filter(function (m) { return m && m.name && m.kind; }) : [];
    if (!media.length && Array.isArray(entry.files)) {
      // Older transcript entries only stored filenames; infer previews from them.
      media = entry.files.map(function (f) {
        var kind = inferredKind(f);
        return kind ? { name: f, kind: kind } : null;
      }).filter(Boolean);
    }
    if (media.length) {
      var gallery = document.createElement('div');
      gallery.className = 'media';
      media.forEach(function (m) {
        var url = api('/api/media?name=' + encodeURIComponent(m.name));
        var el;
        if (m.kind === 'image') {
          el = document.createElement('img');
          el.loading = 'lazy';
          el.alt = m.name;
          el.src = url;
          el.addEventListener('click', function () { window.open(url, '_blank', 'noopener'); });
        } else if (m.kind === 'video') {
          el = document.createElement('video');
          el.controls = true;
          el.preload = 'metadata';
          el.src = url;
        } else if (m.kind === 'audio') {
          el = document.createElement('audio');
          el.controls = true;
          el.preload = 'metadata';
          el.src = url;
        } else {
          return;
        }
        el.addEventListener('error', function () { el.style.display = 'none'; });
        gallery.appendChild(el);
      });
      wrap.appendChild(gallery);
    }
    if (Array.isArray(entry.files) && entry.files.length) {
      var shown = {};
      media.forEach(function (m) { shown[m.name] = true; });
      var remaining = entry.files.filter(function (f) { return !shown[f]; });
      if (remaining.length) {
        var files = document.createElement('div');
        files.className = 'files';
        remaining.forEach(function (f) {
          var tag = document.createElement('span');
          tag.className = 'filetag';
          tag.textContent = '📎 ' + f;
          files.appendChild(tag);
        });
        wrap.appendChild(files);
      }
    }
    var time = document.createElement('div');
    time.className = 'time';
    var d = new Date(entry.ts);
    time.textContent = isNaN(d.getTime()) ? '' : d.toLocaleTimeString();
    wrap.appendChild(time);
    return wrap;
  }

  function renderMessages(list) {
    var signature = list.length + ':' + (list.length ? list[list.length - 1].id : 0);
    if (signature === lastSignature) return;
    lastSignature = signature;
    var nearBottom = window.innerHeight + window.scrollY >= document.body.offsetHeight - 160;
    messagesEl.textContent = '';
    if (!list.length) {
      var empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = 'No messages yet.';
      messagesEl.appendChild(empty);
      return;
    }
    list.forEach(function (entry) {
      var role = entry.role === 'user' || entry.role === 'assistant' || entry.role === 'system' || entry.role === 'file' ? entry.role : 'bridge';
      messagesEl.appendChild(bubble(role, entry));
    });
    if (firstRender || nearBottom) {
      var instant = firstRender;
      firstRender = false;
      requestAnimationFrame(function () {
        window.scrollTo({ top: document.body.scrollHeight, behavior: instant ? 'auto' : 'smooth' });
      });
    }
  }

  function offline() {
    conn.classList.add('off');
    banner.classList.add('on');
  }

  async function tick() {
    try {
      var responses = await Promise.all([
        fetch(api('/api/state'), { cache: 'no-store' }),
        fetch(api('/api/messages?limit=300'), { cache: 'no-store' })
      ]);
      if (!responses[0].ok || !responses[1].ok) throw new Error('http ' + responses[0].status);
      var state = await responses[0].json();
      var messages = await responses[1].json();
      applyState(state);
      renderMessages(messages);
    } catch (error) {
      offline();
    }
  }

  var clearBtn = document.getElementById('clearChat');
  if (clearBtn) {
    clearBtn.addEventListener('click', async function () {
      if (!window.confirm('Clear every message from this panel? This cannot be undone.')) return;
      clearBtn.disabled = true;
      clearBtn.textContent = 'Clearing…';
      try {
        var res = await fetch(api('/api/messages/clear'), {
          method: 'POST',
          headers: { 'x-requested-with': 'telecode' }
        });
        if (!res.ok) throw new Error('http ' + res.status);
        lastSignature = '';
        messagesEl.textContent = '';
        var empty = document.createElement('div');
        empty.className = 'empty';
        empty.textContent = 'No messages yet.';
        messagesEl.appendChild(empty);
        await tick();
      } catch (error) {
        window.alert('Could not clear the chat. Is the bridge running?');
      } finally {
        clearBtn.disabled = false;
        clearBtn.textContent = 'Clear chat';
      }
    });
  }

  setInterval(function () {
    var now = new Date();
    setText('clock', now.toLocaleTimeString());
    if (lastState && lastState.taskStartedAt && lastState.busy) {
      setText('liveElapsed', ' · ' + fmtDuration(Date.now() - lastState.taskStartedAt));
    }
  }, 1000);
  setInterval(tick, 1500);
  tick();
})();
</script>
</body>
</html>`;

export function resolveWebUrl(host, port) {
  if (host === '0.0.0.0' || host === '::' || host === '[::]') {
    const interfaces = Object.values(os.networkInterfaces()).flat();
    const lan = interfaces.find(
      (item) => item && item.family === 'IPv4' && !item.internal,
    )?.address;
    return `http://${lan || '127.0.0.1'}:${port}`;
  }
  const normalized = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return `http://${normalized}:${port}`;
}

function authorized(request, url, token) {
  if (!token) return true;
  const provided = url.searchParams.get('token') || request.headers['x-bridge-token'];
  return typeof provided === 'string' && provided === token;
}

const MEDIA_TYPES = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  avif: 'image/avif',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  flac: 'audio/flac',
  aac: 'audio/aac',
  opus: 'audio/ogg',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
};

function mediaContentType(name) {
  return MEDIA_TYPES[path.extname(name).slice(1).toLowerCase()] || 'application/octet-stream';
}

/**
 * Serve an uploaded image, audio or video file by its (unique) basename.
 * Only direct children of the uploads folder with a media extension are
 * reachable; documents and path traversal attempts get a 404.
 */
async function serveMedia(request, response, mediaDir, name) {
  const notFound = () => {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('Not found');
  };
  if (!mediaDir || typeof name !== 'string' || !name || name !== path.basename(name)) {
    notFound();
    return;
  }
  if (!mediaKind('', name) || name.startsWith('.')) {
    notFound();
    return;
  }

  const root = path.resolve(mediaDir);
  const target = path.resolve(root, name);
  const relative = path.relative(root, target);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    notFound();
    return;
  }

  let stat;
  try {
    stat = await fs.promises.stat(target);
  } catch {
    notFound();
    return;
  }
  if (!stat.isFile()) {
    notFound();
    return;
  }

  const type = mediaContentType(name);
  const headers = {
    'content-type': type,
    'accept-ranges': 'bytes',
    'cache-control': 'private, max-age=3600',
    'x-content-type-options': 'nosniff',
  };

  let start = 0;
  let end = stat.size - 1;
  let status = 200;
  const range = request.headers.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
    if (!match) {
      response.writeHead(416, { 'content-range': `bytes */${stat.size}` });
      response.end();
      return;
    }
    if (match[1]) start = Number(match[1]);
    if (match[2]) end = Number(match[2]);
    if (!match[1] && match[2]) {
      start = Math.max(0, stat.size - Number(match[2]));
      end = stat.size - 1;
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= stat.size) {
      response.writeHead(416, { 'content-range': `bytes */${stat.size}` });
      response.end();
      return;
    }
    end = Math.min(end, stat.size - 1);
    status = 206;
    headers['content-range'] = `bytes ${start}-${end}/${stat.size}`;
  }

  headers['content-length'] = String(end - start + 1);
  response.writeHead(status, headers);
  if (request.method === 'HEAD') {
    response.end();
    return;
  }
  const stream = fs.createReadStream(target, { start, end });
  stream.on('error', () => response.destroy());
  stream.pipe(response);
}

/**
 * HTTP panel: live state plus the Telegram/OpenCode transcript. The only
 * mutating action is `POST /api/messages/clear`, which empties the transcript
 * shown here; it never sends commands to the bridge or OpenCode. Media previews
 * serve only uploaded images/audio/video from the uploads folder by exact
 * basename.
 */
export function createWebServer({ host, port, token, getState, transcript, logger, mediaDir }) {
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url || '/', 'http://localhost');

    if (!authorized(request, url, token)) {
      response.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('Unauthorized. Add ?token=<TELEGRAM_WEB_TOKEN> to the URL.');
      return;
    }

    if (url.pathname === '/' || url.pathname === '/index.html') {
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      });
      response.end(HTML);
      return;
    }

    if (url.pathname === '/api/state') {
      let body;
      try {
        body = JSON.stringify(getState());
      } catch (error) {
        logger?.warn('Web state failed.', { error: error.message });
        response.writeHead(500, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ ok: false, error: 'state_failed' }));
        return;
      }
      response.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
      response.end(body);
      return;
    }

    if (url.pathname === '/api/messages/clear') {
      // Destructive: require POST plus a custom header. The header forces a
      // CORS preflight for cross-site requests, which this server never answers,
      // so a random web page cannot wipe the transcript.
      if (request.method !== 'POST' || request.headers['x-requested-with'] !== 'telecode') {
        response.writeHead(405, { 'content-type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify({ ok: false, error: 'method_not_allowed' }));
        return;
      }
      try {
        transcript.clear();
      } catch (error) {
        logger?.warn('Web clear transcript failed.', { error: error.message });
        response.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify({ ok: false, error: 'clear_failed' }));
        return;
      }
      response.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
      response.end(JSON.stringify({ ok: true }));
      return;
    }

    if (url.pathname === '/api/messages') {
      const limit = Number(url.searchParams.get('limit')) || 200;
      response.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
      response.end(JSON.stringify(transcript.list(limit)));
      return;
    }

    if (url.pathname === '/api/media') {
      await serveMedia(request, response, mediaDir, url.searchParams.get('name'));
      return;
    }

    if (url.pathname === '/healthz') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true }));
      return;
    }

    if (url.pathname === '/favicon.ico') {
      response.writeHead(204);
      response.end();
      return;
    }

    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('Not found');
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      resolve(server);
    });
  });
}
