// Lap Timers dashboard
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SLOW_FACTOR = 1.25;
const MAX_SERIES = 8;
// Net position: every team is assumed to have made as many pit stops as the team with the most,
// each stop costing PIT_MS. A lap counts as a pit stop when it is at least half a stop slower than the
// team's typical lap, so yellow-flag and traffic laps don't count.
const PIT_MS = 4 * 60_000;

const app = {
  sessions: [],
  id: localGet('lt.session'),
  data: null,
  selected: new Map(), // kart no -> colour slot (1..8); slot sticks to the team while selected
  drawerNo: null,
  model: null,
  renderQueued: false,
};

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
    for (const l of laps) {
      if (l.ms == null) continue;
      const p = l.ms > pitCut;
      if (p && !prevPit) pits++;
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
      lapMed, pits, lastLapAt,
    };
  }).sort((a, b) => (a.pos ?? 999) - (b.pos ?? 999));
  netPositions(comps, d.status === 'live');

  const best = comps.filter((c) => c.bestMs).sort((a, b) => a.bestMs - b.bestMs)[0];
  const lapNums = comps.flatMap((c) => c.laps.map((l) => l.lap));
  return {
    comps,
    byNo: Object.fromEntries(comps.map((c) => [c.no, c])),
    fastest: best ? { ms: best.bestMs, comp: best } : null,
    minLap: lapNums.length ? Math.min(...lapNums) : 1,
    maxLap: lapNums.length ? Math.max(...lapNums) : 0,
    totalLogged: comps.reduce((s, c) => s + c.logged, 0),
    since: comps.flatMap((c) => c.laps.map((l) => l.at)).sort()[0],
  };
}

// Projects when each team will finish the leader's next lap, then charges every team PIT_MS for each
// stop it is behind the team with the most stops. Sorting by that time gives the net order.
function netPositions(comps, live) {
  const now = Date.now();
  for (const c of comps) {
    // No crossing for well over a lap while logging live: treat the team as in the pits now.
    c.inPit = !!(live && c.lastLapAt && c.lapMed && now - c.lastLapAt > c.lapMed + PIT_MS / 2);
    c.pitsNet = c.pits + (c.inPit ? 1 : 0);
  }
  const ranked = comps.filter((c) => c.lapCount > 0 && c.lastLapAt && c.lapMed);
  const maxPits = Math.max(0, ...ranked.map((c) => c.pitsNet));
  const maxLaps = Math.max(0, ...ranked.map((c) => c.lapCount));
  for (const c of comps) { c.netPos = null; c.netGapMs = null; c.owed = maxPits - c.pitsNet; }
  for (const c of ranked) {
    let next = c.lastLapAt + c.lapMed + (c.inPit ? PIT_MS : 0);
    if (live) next = Math.max(next, now); // it can't have crossed the line yet
    c.netMs = next + (maxLaps - c.lapCount) * c.lapMed + c.owed * PIT_MS;
  }
  ranked.sort((a, b) => a.netMs - b.netMs).forEach((c, i) => { c.netPos = i + 1; c.netGapMs = c.netMs - ranked[0].netMs; });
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

async function loadSessions() {
  app.sessions = await api('/api/sessions');
  if (!app.sessions.find((s) => s.id === app.id)) app.id = app.sessions[0]?.id || null;
  renderTabs();
  await loadData(true);
}

async function loadData(force) {
  if (!app.id) { app.data = null; return render(); }
  const v = !force && app.data && app.data.id === app.id ? `?v=${app.data.version}` : '';
  const d = await api(`/api/sessions/${encodeURIComponent(app.id)}${v}`).catch(() => null);
  if (d) {
    const first = !app.data || app.data.id !== d.id;
    app.data = d;
    app.model = buildModel(d);
    if (first) { app.selected.clear(); app.model.comps.slice(0, 5).forEach((c) => toggleSel(c.no, true)); }
    queueRender();
  }
}

function connectStream() {
  const es = new EventSource('/api/stream');
  es.onmessage = (e) => {
    const m = JSON.parse(e.data);
    const s = app.sessions.find((x) => x.id === m.id);
    if (!s) return loadSessions();
    if (s.status !== m.status) { s.status = m.status; renderTabs(); }
    if (m.id === app.id && (!app.data || m.version !== app.data.version)) loadData();
  };
  es.onerror = () => { es.close(); setTimeout(connectStream, 3000); };
}

// ---------- selection ----------
function toggleSel(no, on) {
  const has = app.selected.has(no);
  if (on === undefined) on = !has;
  if (on && !has) {
    if (app.selected.size >= MAX_SERIES) return false;
    const used = new Set(app.selected.values());
    let slot = 1; while (used.has(slot)) slot++;
    app.selected.set(no, slot);
  } else if (!on && has) app.selected.delete(no);
  return true;
}
const colorOf = (no) => (app.selected.has(no) ? `var(--s${app.selected.get(no)})` : null);

// ---------- rendering ----------
function queueRender() {
  if (app.renderQueued) return;
  app.renderQueued = true;
  requestAnimationFrame(() => { app.renderQueued = false; render(); });
}

function render() {
  const has = !!(app.data && app.model);
  $('#emptyState').hidden = has;
  $('#sessionView').hidden = !has;
  if (!has) return;
  renderHead();
  renderKpis();
  renderStandings();
  renderChart();
  renderGrid();
  renderDrawer();
}

function renderTabs() {
  $('#sessionTabs').innerHTML = app.sessions.map((s) => {
    const label = s.meta?.title || s.id;
    const live = s.status === 'live' ? ' ●' : '';
    return `<button data-id="${esc(s.id)}" class="${s.id === app.id ? 'active' : ''}">${esc(label)}${live}</button>`;
  }).join('');
}

const FLAGS = {
  green: ['good', 'Green flag'], yellow: ['warn', 'Yellow flag'], red: ['bad', 'Red flag'],
  finish: ['', 'Finished'], chequered: ['', 'Finished'], checkered: ['', 'Finished'], white: ['', 'Last lap'],
};
const STATUS = {
  live: ['good live', 'Logging'], starting: ['warn', 'Connecting…'], stopped: ['', 'Not logging'],
  finished: ['', 'Session over'], error: ['bad', 'Error'], idle: ['', 'Idle'],
};

function renderHead() {
  const d = app.data, m = d.meta || {};
  $('#eventName').textContent = m.eventName || 'Speedhive live timing';
  $('#sessionTitle').textContent = m.title || d.id;
  const [fc, fl] = FLAGS[m.flag] || ['', m.flag ? m.flag + ' flag' : 'No flag'];
  $('#flagPill').className = 'pill ' + fc;
  $('#flagPill').innerHTML = `<span class="dot"></span>${esc(fl)}`;
  const [sc, sl] = STATUS[d.status] || ['', d.status];
  $('#statusPill').className = 'pill ' + sc;
  $('#statusPill').innerHTML = `<span class="dot"></span>${esc(sl)}`;
  $('#statusPill').title = d.error || '';
  $('#updatedAgo').textContent = d.updatedAt ? `Updated ${ago(d.updatedAt)}` : '';
  $('#raceStats').innerHTML = Object.entries(m.stats || {}).filter(([, v]) => v)
    .map(([k, v]) => `<div class="stat-mini"><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div></div>`).join('');
  $('#csvLink').href = `/api/sessions/${encodeURIComponent(d.id)}/csv`;
  $('#sourceLink').href = d.url;
  const running = d.status === 'live' || d.status === 'starting';
  $('#startStop').textContent = running ? 'Stop logging' : 'Resume logging';
  $('#startStop').dataset.action = running ? 'stop' : 'start';
}

function renderKpis() {
  const M = app.model;
  const leader = M.comps[0];
  const consistent = M.comps.filter((c) => c.consistency != null).sort((a, b) => a.consistency - b.consistency)[0];
  const fastest5 = M.comps.filter((c) => c.last5).sort((a, b) => a.last5 - b.last5)[0];
  const k = (key, v, s) => `<div class="kpi"><div class="k">${key}</div><div class="v">${v}</div><div class="s">${s || '&nbsp;'}</div></div>`;
  $('#kpis').innerHTML = [
    k('Leader', leader ? esc(leader.team) : '–', leader ? `#${esc(leader.no)} · ${leader.lapCount} laps` : ''),
    k('Fastest lap', M.fastest ? fmt(M.fastest.ms) : '–', M.fastest ? `${esc(M.fastest.comp.team)} #${esc(M.fastest.comp.no)}` : ''),
    k('Quickest right now', fastest5 ? fmt(fastest5.last5) : '–', fastest5 ? `avg of last 5 clean laps · ${esc(fastest5.team)} #${esc(fastest5.no)}` : ''),
    k('Most consistent', consistent ? `±${(consistent.consistency / 1000).toFixed(2)}s` : '–', consistent ? `${esc(consistent.team)} #${esc(consistent.no)}` : 'needs 5 clean laps'),
    k('Laps logged', M.totalLogged.toLocaleString(), M.since ? `${M.comps.length} teams · since ${new Date(M.since).toLocaleTimeString()}` : ''),
  ].join('');
}

function renderStandings() {
  const M = app.model;
  const rows = M.comps.map((c) => {
    const col = colorOf(c.no);
    let trend = '';
    if (c.last5 && c.prev5) {
      const d = (c.last5 - c.prev5) / 1000;
      trend = `<span class="${d < 0 ? 'trend-up' : 'trend-down'}" title="Last 5 clean laps vs the 5 before">${d < 0 ? '▲' : '▼'} ${Math.abs(d).toFixed(2)}</span>`;
    }
    let net = '–';
    if (c.netPos) {
      const moved = c.pos ? c.pos - c.netPos : 0;
      const tip = `${c.pitsNet} pit stop${c.pitsNet === 1 ? '' : 's'}${c.inPit ? ' (in the pits now)' : ''}`
        + (c.owed ? `, ${c.owed} still to make (+${fmtGap(c.owed * PIT_MS)})` : ', no stops owed')
        + (c.netPos > 1 ? `. Net gap to net leader: +${fmtGap(c.netGapMs)}` : '. Net leader');
      net = `<span title="${esc(tip)}">${c.netPos}${moved ? ` <span class="${moved > 0 ? 'trend-up' : 'trend-down'}">${moved > 0 ? '▲' : '▼'}${Math.abs(moved)}</span>` : ''}</span>`;
    }
    return `<tr data-no="${esc(c.no)}" class="${col ? 'sel' : ''}" style="${col ? `--row-color:${col}` : ''}">
      <td>${c.pos ?? ''}</td>
      <td>${net}</td>
      <td class="l"><span class="kart">${esc(c.no)}</span></td>
      <td class="l"><div class="team-cell"><span class="chip" style="${col ? `background:${col};border-color:${col}` : ''}"></span>${esc(c.team)}${c.renamed ? ` <span class="orig">${esc(c.name)}</span>` : ''}</div></td>
      <td>${c.lapCount}</td>
      <td>${esc(c.lastLap || '–')}</td>
      <td class="${M.fastest && c.bestMs === M.fastest.ms ? 'fast' : ''}">${fmt(c.bestMs)}</td>
      <td>${fmt(c.avgClean)}</td>
      <td>${fmt(c.last5)}</td>
      <td>${trend}</td>
      <td>${esc(c.gap || '–')}</td>
      <td>${esc(c.diff || '–')}</td>
      <td>${c.pits}${c.inPit ? ' <span class="muted" title="No lap for well over a lap: probably in the pits">+1?</span>' : ''}</td>
      <td>${c.logged}</td>
    </tr>`;
  }).join('');
  $('#standings').innerHTML = `<thead><tr>
    <th>Pos</th><th title="Position if every team had made as many ${PIT_MS / 60000}-minute pit stops as the team with the most. Hover a value for details.">Net</th><th class="l">Kart</th><th class="l">Team</th><th>Laps</th><th>Last lap</th><th>Best</th>
    <th title="Average excluding pit / slow laps">Avg (clean)</th><th>Last 5 avg</th><th>Trend</th><th>Gap</th><th>Diff</th>
    <th title="Pit stops detected from lap times: a lap at least ${PIT_MS / 120000} min slower than the team's typical lap. Only counts laps this app has logged.">Pits</th><th title="Laps captured by this app">Logged</th>
  </tr></thead><tbody>${rows}</tbody>`;
}

// ---------- chart ----------
function renderChart() {
  const M = app.model, el = $('#chart');
  const hideSlow = $('#hideSlow').checked;
  const series = [...app.selected.keys()].map((no) => M.byNo[no]).filter(Boolean).map((c) => ({
    c, color: colorOf(c.no),
    pts: c.laps.map((l) => ({ lap: l.lap, ms: l.ms == null || (hideSlow && c.isSlow(l)) ? null : l.ms, raw: l })),
  }));
  $('#legend').innerHTML = series.length >= 2 ? series.map((s) =>
    `<span data-no="${esc(s.c.no)}" title="Click to remove"><i style="background:${s.color}"></i>${esc(s.c.team)} #${esc(s.c.no)}</span>`).join('') : '';

  const W = el.clientWidth || 800, H = el.clientHeight || 340;
  const pad = { l: 64, r: series.length && series.length <= 4 ? 130 : 16, t: 12, b: 32 };
  const all = series.flatMap((s) => s.pts.filter((p) => p.ms != null));
  if (!all.length) {
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}"><text class="hint" x="${W / 2}" y="${H / 2}" text-anchor="middle">${series.length ? 'Waiting for laps…' : 'Pick teams in the standings table to compare lap times'}</text></svg>`;
    el.onmousemove = el.onmouseleave = null;
    return;
  }
  const x0 = Math.min(...all.map((p) => p.lap)), x1 = Math.max(...all.map((p) => p.lap), x0 + 1);
  let y0 = Math.min(...all.map((p) => p.ms)), y1 = Math.max(...all.map((p) => p.ms));
  const span = Math.max(y1 - y0, 1000);
  y0 -= span * 0.08; y1 += span * 0.08;
  const X = (v) => pad.l + ((v - x0) / (x1 - x0)) * (W - pad.l - pad.r);
  const Y = (v) => pad.t + (1 - (v - y0) / (y1 - y0)) * (H - pad.t - pad.b);

  // ticks
  const yStep = niceStep((y1 - y0) / 5);
  const yt = []; for (let v = Math.ceil(y0 / yStep) * yStep; v <= y1; v += yStep) yt.push(v);
  const xStep = Math.max(1, niceStep((x1 - x0) / 8));
  const xt = []; for (let v = Math.ceil(x0 / xStep) * xStep; v <= x1; v += xStep) xt.push(v);

  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Lap time per lap for selected teams">`;
  svg += `<g class="axis">`;
  for (const v of yt) svg += `<line class="gridline" x1="${pad.l}" x2="${W - pad.r}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${pad.l - 8}" y="${Y(v) + 4}" text-anchor="end">${yStep >= 1000 ? fmt(v).replace(/\.000$/, '') : fmt(v)}</text>`;
  for (const v of xt) svg += `<text x="${X(v)}" y="${H - 10}" text-anchor="middle">${v}</text>`;
  svg += `</g>`;
  for (const s of series) {
    let d = '', pen = false;
    for (const p of s.pts) {
      if (p.ms == null) { pen = false; continue; }
      d += `${pen ? 'L' : 'M'}${X(p.lap).toFixed(1)},${Y(p.ms).toFixed(1)}`;
      pen = true;
    }
    svg += `<path class="series" d="${d}" stroke="${s.color}"/>`;
    // single points that have no neighbours would be invisible as a path
    s.pts.forEach((p, i) => {
      if (p.ms != null && s.pts[i - 1]?.ms == null && s.pts[i + 1]?.ms == null)
        svg += `<circle cx="${X(p.lap)}" cy="${Y(p.ms)}" r="3" fill="${s.color}"/>`;
    });
  }
  // direct labels at line ends for up to 4 series, nudged apart
  if (series.length <= 4) {
    const ends = series.map((s) => {
      const last = [...s.pts].reverse().find((p) => p.ms != null);
      return last ? { s, x: X(last.lap), y: Y(last.ms) } : null;
    }).filter(Boolean).sort((a, b) => a.y - b.y);
    for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 14) ends[i].y = ends[i - 1].y + 14;
    for (const e of ends) {
      const name = e.s.c.team.length > 14 ? e.s.c.team.slice(0, 13) + '…' : e.s.c.team;
      svg += `<circle cx="${e.x}" cy="${e.y}" r="4" fill="${e.s.color}" stroke="var(--surface)" stroke-width="2"/><text x="${W - pad.r + 8}" y="${e.y + 4}" fill="var(--text-2)" font-size="11">#${esc(e.s.c.no)} ${esc(name)}</text>`;
    }
  }
  svg += `<line class="crosshair" id="xh" y1="${pad.t}" y2="${H - pad.b}" x1="-10" x2="-10"/><g id="xhDots"></g></svg>`;
  el.innerHTML = svg;

  el.onmousemove = (ev) => {
    const r = el.getBoundingClientRect();
    const px = ((ev.clientX - r.left) / r.width) * W;
    const lap = Math.round(x0 + ((px - pad.l) / (W - pad.l - pad.r)) * (x1 - x0));
    if (lap < x0 || lap > x1) return hideTip();
    const rows = series.map((s) => ({ s, p: s.pts.find((p) => p.lap === lap) })).filter((r) => r.p && r.p.raw.ms != null)
      .sort((a, b) => a.p.raw.ms - b.p.raw.ms);
    const xh = el.querySelector('#xh');
    xh.setAttribute('x1', X(lap)); xh.setAttribute('x2', X(lap));
    el.querySelector('#xhDots').innerHTML = rows.filter((r) => r.p.ms != null)
      .map((r) => `<circle cx="${X(lap)}" cy="${Y(r.p.ms)}" r="4" fill="${r.s.color}" stroke="var(--surface)" stroke-width="2"/>`).join('');
    if (!rows.length) return hideTip(true);
    showTip(ev, `<div class="tt-h">Lap ${lap}</div>` + rows.map((r) =>
      `<div class="tt-r"><span><i style="background:${r.s.color}"></i>#${esc(r.s.c.no)} ${esc(r.s.c.team)}</span><b>${fmt(r.p.raw.ms)}${r.s.c.isSlow(r.p.raw) ? ' (slow)' : ''}</b></div>`).join(''));
  };
  el.onmouseleave = () => { hideTip(); const xh = el.querySelector('#xh'); if (xh) { xh.setAttribute('x1', -10); xh.setAttribute('x2', -10); el.querySelector('#xhDots').innerHTML = ''; } };
}
function fmtGap(ms) {
  const s = Math.round(ms / 100) / 10;
  return s >= 60 ? `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}` : `${s.toFixed(1)}s`;
}
function niceStep(raw) {
  const p = 10 ** Math.floor(Math.log10(raw)), n = raw / p;
  return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * p;
}

// ---------- lap-by-lap grid ----------
function renderGrid() {
  const M = app.model, wrap = $('#gridWrap');
  const atRight = wrap.scrollLeft + wrap.clientWidth >= wrap.scrollWidth - 40;
  const lapsRange = [];
  for (let l = M.minLap; l <= M.maxLap; l++) lapsRange.push(l);
  const fastestMs = M.fastest?.ms;
  let html = `<thead><tr><th class="team">Team</th>${lapsRange.map((l) => `<th>L${l}</th>`).join('')}</tr></thead><tbody>`;
  for (const c of M.comps) {
    const byLap = new Map(c.laps.map((l) => [l.lap, l]));
    html += `<tr data-no="${esc(c.no)}"><td class="team" title="${esc(c.team)}"><span class="kart">${esc(c.no)}</span> ${esc(c.team)}</td>`;
    for (const n of lapsRange) {
      const l = byLap.get(n);
      if (!l) { html += '<td></td>'; continue; }
      const cls = cellClass(c, l, fastestMs) + (l.derived ? ' c-derived' : '');
      const tip = l.missed ? 'Not captured' : l.derived ? 'Worked out from total time (poll missed)' : l.pos ? `P${l.pos}` : '';
      html += `<td class="${cls}" title="${esc(tip)}">${l.ms == null ? '?' : fmt(l.ms)}</td>`;
    }
    html += '</tr>';
  }
  $('#lapGrid').innerHTML = html + '</tbody>';
  if (atRight) wrap.scrollLeft = wrap.scrollWidth;
}

// ---------- team drawer ----------
function renderDrawer() {
  const c = app.drawerNo && app.model?.byNo[app.drawerNo];
  $('#drawer').hidden = !c;
  if (!c) return;
  const fastestMs = app.model.fastest?.ms;
  $('#drawerKart').textContent = `Kart #${c.no} · P${c.pos ?? '–'} · ${c.lapCount} laps`;
  $('#drawerTeam').textContent = c.team;
  const k = (key, v) => `<div class="kpi"><div class="k">${key}</div><div class="v">${v}</div></div>`;
  let html = `<div class="kpis">${k('Best lap', fmt(c.bestMs))}${k('Avg (clean)', fmt(c.avgClean))}${k('Last 5 avg', fmt(c.last5))}${k('Pit stops', c.pits)}${k('Net position', c.netPos ?? '–')}</div>`;
  const stints = [...c.stints].reverse();
  stints.forEach((s, i) => {
    const times = s.laps.filter((l) => l.ms != null).map((l) => l.ms);
    const n = stints.length - i;
    const lo = Math.min(...times), hi = Math.max(...times);
    html += `<div class="stint"><h3><span>Stint ${n} · laps ${s.laps[0].lap}–${s.laps[s.laps.length - 1].lap}</span><span>avg ${fmt(avg(times))} · best ${fmt(times.length ? lo : null)}</span></h3>
      <table class="laps-table"><thead><tr><th>Lap</th><th>Time</th><th>Pos</th><th style="width:40%"></th></tr></thead><tbody>`;
    for (const l of [...s.laps].reverse()) {
      const w = l.ms == null || hi === lo ? 0 : 15 + 85 * (1 - (l.ms - lo) / (hi - lo));
      html += `<tr><td>${l.lap}</td><td class="${cellClass(c, l, fastestMs)}">${l.ms == null ? 'not captured' : fmt(l.ms)}</td><td>${l.pos ? 'P' + l.pos : ''}</td><td><span class="bar" style="width:${w}%" title="Longer bar = quicker lap"></span></td></tr>`;
    }
    html += `</tbody></table>${s.pitLap ? `<div class="muted">Pit / slow lap ${s.pitLap.lap}: ${fmt(s.pitLap.ms)}</div>` : ''}</div>`;
  });
  if (!c.stints.length) html += '<p class="muted">No laps captured yet.</p>';
  $('#drawerBody').innerHTML = html;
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

// ---------- teams text ----------
function teamsToText(t) { return Object.entries(t || {}).map(([k, v]) => `${k} = ${v}`).join('\n'); }

// ---------- events ----------
$('#trackForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const s = await api('/api/sessions', { method: 'POST', body: JSON.stringify({ url: $('#urlInput').value, teams: $('#teamsInput').value }) });
    app.id = s.id; localSet('lt.session', s.id);
    $('#urlInput').value = '';
    await loadSessions();
  } catch (err) { alert(err.message); }
});
$('#teamsToggle').addEventListener('click', () => {
  const p = $('#teamsPanel'); p.hidden = !p.hidden;
  $('#teamsToggle').setAttribute('aria-expanded', String(!p.hidden));
  if (!p.hidden && app.data) $('#teamsInput').value = teamsToText(app.data.teams);
});
$('#teamsSave').addEventListener('click', async () => {
  if (!app.id) { $('#teamsMsg').textContent = 'Start tracking a session first — names entered here are sent with Track.'; return; }
  await api(`/api/sessions/${encodeURIComponent(app.id)}/teams`, { method: 'PUT', body: JSON.stringify({ teams: $('#teamsInput').value }) });
  $('#teamsMsg').textContent = 'Saved.';
  setTimeout(() => ($('#teamsMsg').textContent = ''), 2000);
  loadData(true);
});
$('#sessionTabs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-id]'); if (!b) return;
  app.id = b.dataset.id; localSet('lt.session', app.id); app.drawerNo = null;
  renderTabs(); loadData(true);
});
$('#startStop').addEventListener('click', async (e) => {
  await api(`/api/sessions/${encodeURIComponent(app.id)}/${e.target.dataset.action}`, { method: 'POST' });
  loadData(true);
});
function onTeamClick(no) {
  toggleSel(no, true); // ignored if the chart already has 8 teams; the drawer still opens
  app.drawerNo = no;
  render();
}
$('#standings').addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-no]'); if (!tr) return;
  const no = tr.dataset.no;
  if (app.selected.has(no) && app.drawerNo === no) { toggleSel(no, false); app.drawerNo = null; render(); return; }
  onTeamClick(no);
});
$('#lapGrid').addEventListener('click', (e) => { const tr = e.target.closest('tr[data-no]'); if (tr) onTeamClick(tr.dataset.no); });
$('#legend').addEventListener('click', (e) => { const s = e.target.closest('[data-no]'); if (s) { toggleSel(s.dataset.no, false); render(); } });
$('#hideSlow').addEventListener('change', renderChart);
$('#topFive').addEventListener('click', () => { app.selected.clear(); app.model.comps.slice(0, 5).forEach((c) => toggleSel(c.no, true)); render(); });
$('#clearSel').addEventListener('click', () => { app.selected.clear(); render(); });
$('#drawerClose').addEventListener('click', () => { app.drawerNo = null; renderDrawer(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { app.drawerNo = null; renderDrawer(); } });
addEventListener('resize', () => app.model && renderChart());
setInterval(() => { if (app.data) $('#updatedAgo').textContent = `Updated ${ago(app.data.updatedAt)}`; }, 1000);
setInterval(() => loadData(), 5000); // safety net if the event stream drops

loadSessions().then(connectStream);
