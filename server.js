// Lap Timers: log every lap of a Speedhive live-timing session and serve a dashboard.
// Usage: npm start   (then open http://localhost:3000)
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { Tracker, sessionIdFromUrl } = require('./src/tracker');

const PORT = +process.env.PORT || 3000;
const DATA_DIR = path.join(__dirname, 'data');
const PUBLIC_DIR = path.join(__dirname, 'public');
fs.mkdirSync(DATA_DIR, { recursive: true });

const trackers = new Map();
const sseClients = new Set();
let browser;

function notify(t) {
  const msg = `data: ${JSON.stringify({ id: t.id, version: t.state.version, status: t.state.status })}\n\n`;
  for (const res of sseClients) res.write(msg);
}

function loadSaved() {
  for (const f of fs.readdirSync(DATA_DIR).filter((f) => f.endsWith('.json'))) {
    try {
      const s = JSON.parse(fs.readFileSync(path.join(DATA_DIR, f), 'utf8'));
      const t = new Tracker({ url: s.url, browser, dataDir: DATA_DIR, onChange: notify });
      trackers.set(t.id, t);
      // Sessions that were logging when the app shut down (or crashed) carry on automatically.
      if (s.status === 'live' || s.status === 'starting') {
        console.log('Resuming', t.id);
        t.start();
      } else {
        t.state.status = s.status === 'finished' ? 'finished' : 'stopped';
      }
    } catch (e) {
      console.warn('Skipping', f, e.message);
    }
  }
}

function parseTeams(input) {
  if (!input) return {};
  if (typeof input === 'object') return input;
  const teams = {};
  for (const line of String(input).split(/\r?\n/)) {
    const m = line.match(/^\s*#?([A-Za-z0-9]+)\s*[=,:\t;-]\s*(.+?)\s*$/);
    if (m) teams[m[1]] = m[2];
  }
  return teams;
}

function json(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let d = '';
    req.on('data', (c) => { d += c; if (d.length > 1e6) req.destroy(); });
    req.on('end', () => { try { resolve(d ? JSON.parse(d) : {}); } catch (e) { reject(e); } });
  });
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

async function handle(req, res) {
  const u = new URL(req.url, 'http://x');
  const parts = u.pathname.split('/').filter(Boolean);

  if (parts[0] !== 'api') {
    const file = path.join(PUBLIC_DIR, u.pathname === '/' ? 'index.html' : path.normalize(u.pathname));
    if (!file.startsWith(PUBLIC_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404); return res.end('Not found');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    return fs.createReadStream(file).pipe(res);
  }

  // /api/stream - server-sent "something changed" notifications
  if (parts[1] === 'stream') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    res.write(': hi\n\n');
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
    return;
  }

  if (parts[1] !== 'sessions') return json(res, 404, { error: 'Unknown endpoint' });
  const id = parts[2];
  const action = parts[3];

  if (!id) {
    if (req.method === 'GET') return json(res, 200, [...trackers.values()].map((t) => t.summary()));
    if (req.method === 'POST') {
      const body = await readBody(req);
      const url = String(body.url || '').trim();
      const sid = sessionIdFromUrl(url);
      if (!sid) return json(res, 400, { error: 'Paste a Speedhive live timing session link, e.g. https://speedhive.mylaps.com/livetiming/<event>/sessions/<session>' });
      let t = trackers.get(sid);
      if (!t) {
        t = new Tracker({ url, teams: parseTeams(body.teams), browser, dataDir: DATA_DIR, onChange: notify });
        trackers.set(sid, t);
      } else if (body.teams) {
        t.setTeams(parseTeams(body.teams));
      }
      t.start();
      return json(res, 200, t.summary());
    }
  }

  const t = trackers.get(id);
  if (!t) return json(res, 404, { error: 'No such session' });

  if (!action && req.method === 'GET') {
    if (u.searchParams.get('v') && +u.searchParams.get('v') === t.state.version) { res.writeHead(204); return res.end(); }
    return json(res, 200, t.state);
  }
  if (!action && req.method === 'DELETE') {
    await t.stop();
    trackers.delete(id);
    fs.rmSync(t.file, { force: true });
    return json(res, 200, { ok: true });
  }
  if (action === 'teams' && req.method === 'PUT') {
    const body = await readBody(req);
    t.setTeams(parseTeams(body.teams));
    return json(res, 200, { ok: true, teams: t.state.teams });
  }
  if (action === 'start' && req.method === 'POST') { t.start(); return json(res, 200, t.summary()); }
  if (action === 'stop' && req.method === 'POST') { await t.stop(); return json(res, 200, t.summary()); }
  if (action === 'csv') {
    res.writeHead(200, { 'Content-Type': 'text/csv', 'Content-Disposition': `attachment; filename="${id}-laps.csv"` });
    return res.end(t.csv());
  }
  return json(res, 404, { error: 'Unknown endpoint' });
}

(async () => {
  browser = await chromium.launch();
  const server = http.createServer((req, res) => handle(req, res).catch((e) => json(res, 500, { error: e.message })));
  server.on('error', async (e) => {
    if (e.code === 'EADDRINUSE') {
      console.error(`Port ${PORT} is already in use - Lap Timers is probably already running at http://localhost:${PORT}.`);
      console.error('Close the other window, or run on another port:  $env:PORT=3001; npm start   (PowerShell)');
    } else console.error(e);
    for (const t of trackers.values()) await t.stop(t.state.status);
    await browser.close();
    process.exit(1);
  });
  server.listen(PORT, () => {
    console.log(`Lap Timers dashboard: http://localhost:${PORT}`);
    loadSaved(); // only once we own the port, so two copies never write the same data file
    const startUrl = process.argv[2];
    if (startUrl) {
      const t = trackers.get(sessionIdFromUrl(startUrl)) || new Tracker({ url: startUrl, browser, dataDir: DATA_DIR, onChange: notify });
      trackers.set(t.id, t);
      t.start();
      console.log('Tracking', startUrl);
    }
  });
  // Keep each session's status on disk so live sessions resume on the next start.
  const shutdown = async () => { for (const t of trackers.values()) await t.stop(t.state.status); await browser.close(); process.exit(0); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
})();
