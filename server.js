// Lap Timers: log every lap of a Speedhive live-timing session and serve a dashboard.
// Usage: npm start   (then open http://localhost:3000)
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { Tracker, sessionIdFromUrl } = require('./src/tracker');
const autopilot = require('./src/autopilot');

const PORT = +process.env.PORT || 3000;
const DATA_DIR = path.join(__dirname, 'data');
const PUBLIC_DIR = path.join(__dirname, 'public');
const STRATEGY_DIR = path.join(DATA_DIR, 'strategy'); // a folder, so loadSaved() never mistakes it for a session
const STRATEGY_FILE = path.join(STRATEGY_DIR, 'state.json');
fs.mkdirSync(STRATEGY_DIR, { recursive: true });

// Race strategy (stint plan + race-day log). Stored on this machine and shared with every
// browser that opens the app, so the pit wall and the team see the same plan.
let strategy = null;
try { strategy = JSON.parse(fs.readFileSync(STRATEGY_FILE, 'utf8')); } catch { strategy = null; }
function saveStrategy(body) {
  strategy = { state: body.state, rev: String(body.rev || Date.now()), at: Date.now() };
  const tmp = STRATEGY_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(strategy));
  fs.renameSync(tmp, STRATEGY_FILE);
  const msg = `event: strategy\ndata: ${JSON.stringify({ rev: strategy.rev })}\n\n`;
  for (const res of sseClients) res.write(msg);
}

const trackers = new Map();
const sseClients = new Set();
let browser;

function notify(t) {
  const msg = `data: ${JSON.stringify({ id: t.id, version: t.state.version, status: t.state.status })}\n\n`;
  for (const res of sseClients) res.write(msg);
  runAutopilot();
}

// Automatic race control runs here rather than in the browsers, so it works with no page open
// and two phones can't record the same pit stop twice.
function runAutopilot() {
  const S = strategy && strategy.state;
  if (!S || !S.cfg || !S.cfg.sh) return;
  try {
    if (autopilot.step(S, trackers.get(S.cfg.sh), Date.now())) saveStrategy({ state: S, rev: 'auto-' + Date.now() });
  } catch (e) {
    console.error('Automatic race control:', e);
  }
}
setInterval(runAutopilot, 5000);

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
    const page = { '/': 'strategy.html', '/timing': 'timing.html', '/tv': 'tv.html' }[u.pathname];
    const file = path.join(PUBLIC_DIR, page || path.normalize(u.pathname));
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

  if (parts[1] === 'strategy') {
    if (req.method === 'GET') return json(res, 200, strategy || { state: null, rev: null });
    if (req.method === 'PUT') {
      const body = await readBody(req);
      if (!body || typeof body.state !== 'object') return json(res, 400, { error: 'Missing state' });
      saveStrategy(body);
      return json(res, 200, { ok: true, rev: strategy.rev });
    }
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
  // One kart's laps plus a light field summary, for the strategy page (the full state can be MBs late in a 24h race).
  if (action === 'kart' && req.method === 'GET') {
    const s = t.state;
    const no = String(parts[4] || '');
    const comps = Object.values(s.competitors);
    const leader = comps.reduce((a, c) => (c.pos && (!a || c.pos < a.pos) ? c : a), null);
    const brief = (c) => c && { no: c.no, name: s.teams[c.no] || c.name, pos: c.pos, lapCount: c.lapCount, lastLap: c.lastLap, best: c.best, bestMs: c.bestMs, gap: c.gap, diff: c.diff, seenAt: c.seenAt };
    const fastest = comps.filter((c) => c.bestMs).sort((a, b) => a.bestMs - b.bestMs)[0];
    return json(res, 200, {
      id: s.id, url: s.url, status: s.status, error: s.error, meta: s.meta, version: s.version, updatedAt: s.updatedAt,
      field: comps.length, leader: brief(leader), fastest: brief(fastest),
      kart: s.competitors[no] ? { ...brief(s.competitors[no]), laps: s.competitors[no].laps } : null,
      karts: comps.map((c) => c.no).sort((a, b) => (+a || 0) - (+b || 0)),
    });
  }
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
    console.log(`Race strategy:  http://localhost:${PORT}`);
    console.log(`Live timing:    http://localhost:${PORT}/timing.html`);
    console.log(`Pit wall TV:    http://localhost:${PORT}/tv`);
    const lan = Object.values(require('os').networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
    for (const ip of lan) console.log(`On the same Wi-Fi: http://${ip}:${PORT}`);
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
