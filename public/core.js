// Shared by the live timing page (app.js + pitwall.js) and the TV page (tv.js):
// formatting helpers, the lap/pit model, net positions, API calls and the tooltip.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SLOW_FACTOR = 1.25;
// Net position: every team is assumed to have made as many pit stops as the team with the most,
// each stop costing the field's measured pit loss (see netPositions). A lap counts as a pit stop when it
// is at least half of PIT_MS slower than the team's typical lap, so yellow-flag and traffic laps don't count.
const PIT_MS = 4 * 60_000;

function localGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function localSet(k, v) { try { localStorage.setItem(k, v); } catch {} }

function fmt(ms) {
  if (ms == null || isNaN(ms)) return '–';
  const m = Math.floor(ms / 60000), s = (ms % 60000) / 1000;
  return m ? `${m}:${s.toFixed(3).padStart(6, '0')}` : s.toFixed(3);
}
function median(a) {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
function std(a) {
  if (a.length < 2) return null;
  const m = avg(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1));
}
function ago(iso) {
  if (!iso) return '';
  const s = Math.max(0, Math.round((Date.now() - new Date(iso)) / 1000));
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : `${Math.floor(s / 3600)}h ago`;
}

// ---------- data model ----------
function buildModel(d) {
  const teams = d.teams || {};
  const comps = Object.values(d.competitors).map((c) => {
    const laps = [...c.laps].sort((a, b) => a.lap - b.lap);
    const times = laps.filter((l) => l.ms != null).map((l) => l.ms);
    const med = median(times);
    const slowCut = med ? med * SLOW_FACTOR : Infinity;
    const isSlow = (l) => l.ms != null && l.ms > slowCut;
    const clean = laps.filter((l) => l.ms != null && !isSlow(l)).map((l) => l.ms);
    const loggedBest = times.length ? Math.min(...times) : null;
    // stints = runs of laps separated by pit / slow laps
    const stints = [];
    let cur = null, stops = 0, prevSlow = false;
    for (const l of laps) {
      if (isSlow(l)) {
        if (!prevSlow) stops++;
        prevSlow = true;
        if (cur) { cur.pitLap = l; stints.push(cur); cur = null; }
        continue;
      }
      prevSlow = false;
      if (!cur) cur = { laps: [] };
      cur.laps.push(l);
    }
    if (cur) stints.push(cur);
    const lapMed = median(clean) ?? med;
    const pitCut = lapMed ? lapMed + PIT_MS / 2 : Infinity;
    let pits = 0, prevPit = false;
    const pitLosses = [];
    for (const l of laps) {
      if (l.ms == null) continue;
      const p = l.ms > pitCut;
      if (p && !prevPit) { pits++; pitLosses.push(l.ms - lapMed); }
      prevPit = p;
    }
    const lastLapAt = laps.length ? Date.parse(laps[laps.length - 1].at) : null;
    return {
      ...c,
      team: teams[c.no] || c.name,
      renamed: !!teams[c.no],
      laps, slowCut, isSlow,
      bestMs: c.bestMs ?? loggedBest,
      loggedBest,
      avgClean: avg(clean),
      last5: avg(clean.slice(-5)),
      prev5: clean.length >= 10 ? avg(clean.slice(-10, -5)) : null,
      consistency: clean.length >= 5 ? std(clean) : null,
      stops,
      stints,
      logged: times.length,
      lapMed, pits, pitLosses, lastLapAt,
    };
  }).sort((a, b) => (a.pos ?? 999) - (b.pos ?? 999));
  const pitLoss = netPositions(comps, d.status === 'live');

  const best = comps.filter((c) => c.bestMs).sort((a, b) => a.bestMs - b.bestMs)[0];
  const lapNums = comps.flatMap((c) => c.laps.map((l) => l.lap));
  return {
    comps,
    pitLoss,
    byNo: Object.fromEntries(comps.map((c) => [c.no, c])),
    fastest: best ? { ms: best.bestMs, comp: best } : null,
    minLap: lapNums.length ? Math.min(...lapNums) : 1,
    maxLap: lapNums.length ? Math.max(...lapNums) : 0,
    totalLogged: comps.reduce((s, c) => s + c.logged, 0),
    since: comps.flatMap((c) => c.laps.map((l) => l.at)).sort()[0],
  };
}

// Reads a Speedhive gap cell: a time ("3.886", "1:02.345", "+0.415") or laps ("1 Lap", "2 Laps", "1 Vuelta").
// Returns milliseconds, converting laps with the team's typical lap, or null if it can't be read.
function gapMs(s, lapMs) {
  s = String(s || '').trim().replace(/^\+/, '');
  let m = s.match(/^(?:(\d+):)?(\d+(?:\.\d+)?)$/);
  if (m) return Math.round(((+m[1] || 0) * 60 + +m[2]) * 1000);
  m = s.match(/^(\d+)\s*[^\d\s.:]/);
  if (m && lapMs) return +m[1] * lapMs;
  return null;
}

// Net order: each team's real time behind the leader (Speedhive's own gap, so equal stops always give
// the real order), plus one pit stop's worth of time for every stop it is behind the team with the most.
// Crossing timestamps aren't used for the order: they're only as exact as the 1 s poll, which is enough
// to swap karts running close together. A stop is charged at the field's median measured pit loss (lap
// time lost on a pit lap), or PIT_MS until at least 3 stops have been seen. Returns the pit loss used.
function netPositions(comps, live) {
  const now = Date.now();
  const losses = comps.flatMap((c) => c.pitLosses).filter((x) => x > 0);
  const loss = losses.length >= 3 ? median(losses) : PIT_MS;
  for (const c of comps) {
    // No crossing for well over a lap while logging live: treat the team as in the pits now.
    c.inPit = !!(live && c.lastLapAt && c.lapMed && now - c.lastLapAt > c.lapMed + PIT_MS / 2);
    c.pitsNet = c.pits + (c.inPit ? 1 : 0);
  }
  const ranked = comps.filter((c) => c.pos != null && c.lapCount > 0).sort((a, b) => a.pos - b.pos);
  const maxPits = Math.max(0, ...ranked.map((c) => c.pitsNet));
  for (const c of comps) { c.netPos = null; c.netGapMs = null; c.owed = maxPits - c.pitsNet; }
  let prev = 0;
  ranked.forEach((c, i) => {
    let behind = 0;
    if (i > 0) {
      // Gap to the leader if Speedhive gives it, else build it from the gap to the kart ahead.
      const toLeader = gapMs(c.diff, c.lapMed);
      const toAhead = gapMs(c.gap, c.lapMed);
      behind = toLeader ?? (toAhead != null ? prev + toAhead : prev);
      behind = Math.max(behind, prev); // never ahead of the kart Speedhive places in front
    }
    prev = behind;
    // A team in the pits right now hasn't lost the stop time on the timing table yet.
    c.netMs = behind + (c.inPit ? loss : 0) + c.owed * loss;
  });
  ranked.sort((a, b) => a.netMs - b.netMs || a.pos - b.pos)
    .forEach((c, i) => { c.netPos = i + 1; c.netGapMs = c.netMs - ranked[0].netMs; });
  return loss;
}

function cellClass(c, l, fastestMs) {
  if (l.ms == null) return 'c-miss';
  if (fastestMs && l.ms === fastestMs) return 'c-fast';
  if (c.isSlow(l)) return 'c-slow';
  if (l.ms === c.loggedBest) return 'c-pb';
  return '';
}

// ---------- networking ----------
async function api(path, opts = {}) {
  const r = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...opts });
  if (r.status === 204) return null;
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || r.statusText);
  return body;
}


function fmtGap(ms) {
  const s = Math.round(ms / 100) / 10;
  return s >= 60 ? `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}` : `${s.toFixed(1)}s`;
}
function niceStep(raw) {
  const p = 10 ** Math.floor(Math.log10(raw)), n = raw / p;
  return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * p;
}


// ---------- tooltip ----------
function showTip(ev, html) {
  const t = $('#tooltip');
  t.innerHTML = html; t.hidden = false;
  const r = t.getBoundingClientRect();
  let x = ev.clientX + 14, y = ev.clientY + 14;
  if (x + r.width > innerWidth - 8) x = ev.clientX - r.width - 14;
  if (y + r.height > innerHeight - 8) y = ev.clientY - r.height - 14;
  t.style.left = x + 'px'; t.style.top = y + 'px';
}
function hideTip() { $('#tooltip').hidden = true; }
