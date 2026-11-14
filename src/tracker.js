// Watches one Speedhive live-timing page in a headless browser and records
// every lap of every competitor as it happens.
const fs = require('fs');
const path = require('path');

const POLL_MS = 1000;
const STALE_RELOAD_MS = 90_000;   // no table change for this long while racing -> reload page
const EMPTY_RELOAD_MS = 20_000;   // table missing for this long -> reload page
const FINISHED_IDLE_MS = 180_000; // chequered + no change for this long -> stop watching

function parseTime(s) {
  if (!s) return null;
  s = String(s).trim();
  const m = s.match(/^(?:(\d+):)?(?:(\d+):)?(\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const parts = s.split(':').map(Number);
  if (parts.some(isNaN)) return null;
  let sec = 0;
  for (const p of parts) sec = sec * 60 + p;
  return Math.round(sec * 1000);
}

function sessionIdFromUrl(url) {
  const s = url.match(/\/sessions\/([A-Za-z0-9]+-\d+-\d+)/);
  if (s) return s[1];
  const a = url.match(/\/livetiming\/([A-Za-z0-9]+-\d+)\/active/);
  if (a) return a[1] + '-active';
  return null;
}

// Runs inside the Speedhive page.
function extractFromPage() {
  const txt = (el) => (el ? el.innerText.trim() : '');
  const pane = document.querySelector('[id$="tab-all-results-pane"]') || document;
  const table = pane.querySelector('.leaderboard-table') || document.querySelector('.leaderboard-table');
  const rows = table ? [...table.querySelectorAll('.datatable-row')] : [];
  const cell = (r, n) => txt(r.querySelector('.datatable-cell-' + n));
  const flagEl = document.querySelector('.header i[class*="ico-flag-"]');
  const flagM = flagEl && flagEl.className.match(/ico-flag-([a-z]+)/);
  const stats = {};
  document.querySelectorAll('.stats-container .header').forEach((h) => {
    const v = h.parentElement.querySelector('.value');
    if (v) stats[txt(h).toLowerCase()] = txt(v);
  });
  const crumbs = [...document.querySelectorAll('.breadcrumb-item')].map(txt);
  return {
    title: txt(document.querySelector('h1.title')),
    eventName: crumbs[2] || '',
    sessionName: crumbs[3] || '',
    flag: flagM ? flagM[1] : '',
    stats,
    rows: rows.map((r) => ({
      pos: cell(r, 'position'),
      no: cell(r, 'display-number'),
      name: cell(r, 'competitor'),
      laps: cell(r, 'laps'),
      lastLap: cell(r, 'last-lap-time'),
      diff: cell(r, 'difference'),
      gap: cell(r, 'gap'),
      total: cell(r, 'total-time'),
      best: cell(r, 'best-lap-time'),
    })),
  };
}

class Tracker {
  constructor({ url, teams, browser, dataDir, onChange }) {
    this.id = sessionIdFromUrl(url);
    if (!this.id) throw new Error('Not a Speedhive live timing session URL');
    this.browser = browser;
    this.file = path.join(dataDir, this.id + '.json');
    this.onChange = onChange || (() => {});
    this.page = null;
    this.timer = null;
    this.lastChangeAt = Date.now();
    this.emptySince = null;
    this.lastSig = '';
    this.state = fs.existsSync(this.file)
      ? JSON.parse(fs.readFileSync(this.file, 'utf8'))
      : { id: this.id, url, teams: {}, meta: {}, competitors: {}, version: 0, createdAt: new Date().toISOString() };
    this.state.url = url;
    if (teams && Object.keys(teams).length) this.state.teams = teams;
    this.state.status = 'idle';
    this.state.error = null;
  }

  async start() {
    if (this.page) return;
    this.setStatus('starting');
    try {
      const ctx = await this.browser.newContext({ viewport: { width: 1600, height: 1200 } });
      this.page = await ctx.newPage();
      await this.page.goto(this.state.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
      this.setStatus('live');
      this.lastChangeAt = Date.now();
      this.schedule();
    } catch (e) {
      this.state.error = 'Could not open page: ' + e.message;
      await this.stop('error');
    }
  }

  schedule() {
    this.timer = setTimeout(() => this.poll().finally(() => { if (this.page) this.schedule(); }), POLL_MS);
  }

  async stop(status = 'stopped') {
    clearTimeout(this.timer);
    this.timer = null;
    const p = this.page;
    this.page = null;
    if (p) await p.context().close().catch(() => {});
    this.setStatus(status);
  }

  setStatus(s) {
    this.state.status = s;
    this.bump();
  }

  setTeams(teams) {
    this.state.teams = teams || {};
    this.bump();
  }

  bump() {
    this.state.version++;
    this.state.updatedAt = new Date().toISOString();
    this.save();
    this.onChange(this);
  }

  save() {
    fs.writeFileSync(this.file, JSON.stringify(this.state));
  }

  async reload(reason) {
    console.log(`[${this.id}] reloading page: ${reason}`);
    this.lastChangeAt = Date.now();
    this.emptySince = null;
    await this.page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  }

  async poll() {
    if (!this.page) return;
    let snap;
    try {
      snap = await this.page.evaluate(extractFromPage);
    } catch (e) {
      return this.reload('evaluate failed: ' + e.message);
    }
    const now = Date.now();
    if (!snap.rows.length) {
      this.emptySince = this.emptySince || now;
      if (now - this.emptySince > EMPTY_RELOAD_MS) await this.reload('no timing table');
      return;
    }
    this.emptySince = null;

    const sig = JSON.stringify(snap);
    if (sig === this.lastSig) {
      const idle = now - this.lastChangeAt;
      if (/finish|chequer|checker/.test(snap.flag) && idle > FINISHED_IDLE_MS) return this.stop('finished');
      if (idle > STALE_RELOAD_MS && !/finish|chequer|checker/.test(snap.flag)) await this.reload('no updates');
      return;
    }
    this.lastSig = sig;
    this.lastChangeAt = now;
    this.ingest(snap, now);
  }

  ingest(snap, now) {
    const st = this.state;
    st.meta = { title: snap.title, eventName: snap.eventName, sessionName: snap.sessionName, flag: snap.flag, stats: snap.stats };
    const at = new Date(now).toISOString();
    for (const r of snap.rows) {
      if (!r.no) continue;
      const laps = parseInt(r.laps, 10);
      const lastMs = parseTime(r.lastLap);
      const totalMs = parseTime(r.total);
      let c = st.competitors[r.no];
      if (!c) {
        c = st.competitors[r.no] = { no: r.no, name: r.name, laps: [], lapCount: 0, totalMs: null, firstSeenLap: isNaN(laps) ? 0 : laps };
        if (laps > 0 && lastMs) c.laps.push({ lap: laps, ms: lastMs, totalMs, pos: +r.pos || null, at, firstSeen: true });
      } else if (!isNaN(laps) && laps > c.lapCount) {
        const jump = laps - c.lapCount;
        const totalDelta = c.totalMs != null && totalMs != null ? totalMs - c.totalMs : null;
        if (jump === 1) {
          // Total-time delta is the exact lap time; fall back to the displayed last lap.
          const ms = totalDelta && totalDelta > 0 ? totalDelta : lastMs;
          c.laps.push({ lap: laps, ms, totalMs, pos: +r.pos || null, at });
        } else {
          // Missed one or more polls: the gap between the totals covers the skipped laps.
          const missedMs = totalDelta != null && lastMs ? totalDelta - lastMs : null;
          if (jump === 2 && missedMs > 0) {
            c.laps.push({ lap: laps - 1, ms: missedMs, totalMs: totalMs - lastMs, pos: null, at, derived: true });
          } else {
            for (let l = c.lapCount + 1; l < laps; l++) c.laps.push({ lap: l, ms: null, pos: null, at, missed: true });
          }
          c.laps.push({ lap: laps, ms: lastMs, totalMs, pos: +r.pos || null, at });
        }
      } else if (!isNaN(laps) && laps < c.lapCount) {
        // Timing correction from race control: drop laps that no longer exist.
        c.laps = c.laps.filter((l) => l.lap <= laps);
      }
      Object.assign(c, {
        name: r.name, pos: +r.pos || null, lapCount: isNaN(laps) ? c.lapCount : laps,
        lastLap: r.lastLap, diff: r.diff, gap: r.gap, total: r.total, totalMs: totalMs ?? c.totalMs,
        best: r.best, bestMs: parseTime(r.best), seenAt: at,
      });
    }
    this.bump();
  }

  summary() {
    const s = this.state;
    return {
      id: s.id, url: s.url, status: s.status, error: s.error, meta: s.meta, version: s.version,
      updatedAt: s.updatedAt, competitors: Object.keys(s.competitors).length,
    };
  }

  csv() {
    const s = this.state;
    const lines = ['kart,team,lap,lap_time,lap_ms,total_time_ms,position,recorded_at,note'];
    const fmt = (ms) => (ms == null ? '' : formatMs(ms));
    for (const c of Object.values(s.competitors)) {
      const team = (s.teams[c.no] || c.name).replace(/"/g, '""');
      for (const l of c.laps) {
        const note = l.missed ? 'not captured' : l.derived ? 'derived from total time' : l.firstSeen ? 'first lap seen' : '';
        lines.push([c.no, `"${team}"`, l.lap, fmt(l.ms), l.ms ?? '', l.totalMs ?? '', l.pos ?? '', l.at, note].join(','));
      }
    }
    return lines.join('\n');
  }
}

function formatMs(ms) {
  const m = Math.floor(ms / 60000), s = (ms % 60000) / 1000;
  return m ? `${m}:${s.toFixed(3).padStart(6, '0')}` : s.toFixed(3);
}

module.exports = { Tracker, sessionIdFromUrl, parseTime };
