// Pit wall views, shared by the live timing page (pitwall.js) and the TV page (tv.js).
// Each renderer draws into the element it is given, so any view can fill a TV screen on its own.
// Uses the helpers in core.js (esc, fmt, median, avg, std, fmtGap, niceStep, showTip, hideTip, PIT_MS).
//
// Gaps are measured at the line from Speedhive's total time, so they are exact to the timing system
// (within a poll for laps the app had to work out). "Pit-adjusted" gaps add the field's measured pit
// loss for every stop one team has made more than the other, the same rule as the Net column.
const PV = (() => {
  // ---------- small helpers ----------
  const pad2 = (n) => String(n).padStart(2, '0');
  const clockOf = (t) => { const d = new Date(t); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
  function raceTime(t, R) {
    const m = Math.max(0, Math.floor((t - R.start) / 60000));
    return `${Math.floor(m / 60)}:${pad2(m % 60)}`;
  }
  function dur(ms) {
    const m = Math.round(Math.abs(ms) / 60000);
    return m >= 60 ? `${Math.floor(m / 60)}h ${pad2(m % 60)}m` : `${m} min`;
  }
  const mmss = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${pad2(s % 60)}`; };
  const secs = (ms, dp = 2) => (ms / 1000).toFixed(dp);
  const signed = (ms, dp = 2) => (ms > 0 ? '+' : ms < 0 ? '−' : '±') + Math.abs(ms / 1000).toFixed(dp);
  const posTxt = (c) => (c.netPos ? `Net P${c.netPos}` : c.pos ? `P${c.pos}` : '');
  const chip = (col) => `<span class="chip" style="${col ? `background:${col};border-color:${col}` : ''}"></span>`;

  // ---------- model ----------
  // opts: { data, model, our, strategy, now, slots (Map kart -> colour slot, kept by the caller) }
  function build({ data, model: M, our, strategy, now, slots }) {
    // Wall-clock time of the race start, from Speedhive's per-kart total time, so crossing times are
    // exact rather than "when we polled".
    const offs = [];
    for (const c of M.comps) for (const l of c.laps) if (l.totalMs != null && l.at && !l.derived) offs.push(Date.parse(l.at) - l.totalMs);
    const off = offs.length ? median(offs) : null;
    const tOf = (l) => (l.totalMs != null && off != null ? off + l.totalMs : Date.parse(l.at));
    const S = strategy?.state;
    const first = Math.min(...M.comps.flatMap((c) => c.laps.slice(0, 1).map(tOf)), now);
    const start = off ?? S?.race?.startAt ?? first;
    // Time a stop costs: the same measured value the Net column uses (core.js netPositions).
    const R = { start, end: start + (+(S?.cfg?.dur) || 1440) * 60000, now, pitLoss: M.pitLoss || PIT_MS };

    const K = M.comps.map((c) => {
      const cross = c.laps.filter((l) => l.totalMs != null || (l.ms != null && !l.missed)).map((l) => ({ lap: l.lap, t: tOf(l), ms: l.ms, l }));
      const pitCut = c.lapMed ? c.lapMed + PIT_MS / 2 : Infinity;
      const pits = [];
      let prev = false;
      for (const x of cross) {
        const p = x.ms != null && x.ms > pitCut;
        if (p && !prev) pits.push({ lap: x.lap, t: x.t, ms: x.ms, loss: x.ms - c.lapMed });
        prev = p;
      }
      const last = cross[cross.length - 1];
      return {
        c, no: c.no, cross, pits, pitCut, pitLoss: R.pitLoss,
        byLap: new Map(cross.map((x) => [x.lap, x.t])),
        pace: c.last5 || c.lapMed || null,
        ringPace: c.avgClean || c.lapMed || null,
        lastT: last?.t ?? null, lastLap: last?.lap ?? 0,
        clean: cross.filter((x) => x.ms != null && !c.isSlow(x.l) && x.ms <= pitCut),
      };
    });
    const byNo = Object.fromEntries(K.map((k) => [k.no, k]));
    const U = byNo[our] || null;
    for (const k of K) k.where = trackPos(k, now);

    const order = K.filter((k) => k.c.lapCount > 0).sort((a, b) => (a.c.netPos ?? 999) - (b.c.netPos ?? 999) || (a.c.pos ?? 999) - (b.c.pos ?? 999));
    let rivals;
    if (U) {
      const i = order.indexOf(U);
      rivals = order.slice(Math.max(0, i - 2), i + 3).filter((k) => k !== U);
      if (order[0] && order[0] !== U && !rivals.includes(order[0])) rivals.unshift(order[0]);
    } else rivals = order.slice(0, 5);
    assignSlots(slots, rivals.map((k) => k.no));

    const m = { R, K, byNo, U, order, rivals, now, strategy, data, model: M, our };
    m.color = (no) => (no === our ? 'var(--text)' : slots.has(no) ? `var(--s${slots.get(no)})` : null);
    if (U) for (const k of rivals) k.vs = versus(k, U, m);
    m.alerts = buildAlerts(m);
    return m;
  }

  // Colours follow the team, not its place: a team keeps its colour while it stays a rival.
  function assignSlots(slots, nos) {
    for (const no of [...slots.keys()]) if (!nos.includes(no)) slots.delete(no);
    for (const no of nos) {
      if (slots.has(no)) continue;
      const used = new Set(slots.values());
      let s = 1; while (used.has(s)) s++;
      slots.set(no, s);
    }
  }

  // Where kart k is now: a fraction of the lap since its last crossing, or stopped in the pit lane.
  // The pit lane runs across the start/finish line (entry before it, exit after it), so a pitting kart
  // crosses the timing line in the pit lane and stops just after it: the stop lands in its next lap.
  // A kart is taken to be in the pits once that lap is 25% overdue (or the Net column already thinks
  // so); it then stands still in the pit boxes after the line, stopped since it crossed the line.
  // Positions use the kart's average clean lap, which moves steadily; a kart running a little late
  // carries on past the line rather than waiting there.
  function trackPos(k, now) {
    if (!k.lastT || !k.ringPace) return null;
    const f = (now - k.lastT) / k.ringPace;
    if (k.c.inPit || f > 1.25) return { pit: true, since: now - k.lastT };
    return { pit: false, f };
  }
  const onTrack = (k) => k.where && !k.where.pit;
  const inPits = (k) => !!(k.where && k.where.pit);

  // Time kart k crosses the line at the end of lap n; future laps projected at its current pace.
  function tAt(k, n, now) {
    const t = k.byLap.get(n);
    if (t != null) return t;
    if (!k.lastT || !k.pace) return null;
    if (n < k.lastLap) {
      // a lap the app didn't capture (e.g. it wasn't running): spread the time between the laps around it
      let a = null, b = null;
      for (const x of k.cross) { if (x.lap < n) a = x; else if (x.lap > n) { b = x; break; } }
      return a && b ? a.t + (b.t - a.t) * (n - a.lap) / (b.lap - a.lap) : null;
    }
    const next = Math.max(k.lastT + k.pace + (inPits(k) ? k.pitLoss : 0), now);
    return next + (n - k.lastLap - 1) * k.pace;
  }
  const stopsByLap = (k, n) => k.pits.reduce((s, p) => s + (p.lap <= n ? 1 : 0), 0);
  function paceMed(k, from, to) {
    const a = k.clean.filter((x) => x.t > from && x.t <= to).map((x) => x.ms);
    return a.length >= 3 ? median(a) : null;
  }

  // Everything about rival R relative to us. Positive gaps mean R is ahead.
  function versus(R, U, m) {
    const { now } = m;
    const n = U.lastLap;
    const tu = tAt(U, n, now), tr = tAt(R, n, now);
    const raw = tu != null && tr != null ? tu - tr : null;
    const stopsR = R.lastLap >= n ? stopsByLap(R, n) : R.pits.length + (inPits(R) ? 1 : 0);
    const adj = raw == null ? null : raw + (stopsR - stopsByLap(U, n)) * m.R.pitLoss;
    const pace = {};
    for (const w of [10, 30, 60]) {
      const a = paceMed(R, now - w * 60000, now), b = paceMed(U, now - w * 60000, now);
      pace[w] = a != null && b != null ? a - b : null; // >0: R is slower, we gain per lap
    }
    const delta = pace[30] ?? pace[60] ?? pace[10];
    let outlook = null;
    if (adj != null && delta != null && U.pace) {
      const left = m.R.end - now;
      if (Math.abs(delta) < 50) outlook = { kind: 'hold', text: 'Holding station' };
      else if ((adj > 0) === (delta > 0)) {
        const ms = (Math.abs(adj) / Math.abs(delta)) * U.pace;
        const who = adj > 0 ? 'We catch them' : 'They catch us';
        outlook = { kind: adj > 0 ? 'good' : 'bad', ms, text: ms > left ? `${who} after the flag (${dur(ms)})` : `${who} in ~${dur(ms)}` };
      } else outlook = { kind: adj > 0 ? 'bad' : 'good', text: adj > 0 ? 'Pulling away from us' : 'We are pulling away' };
    }
    return { raw, adj, stopsR, pace, delta, outlook };
  }

  // Gap history at every lap both karts completed: value = how far R is ahead of us.
  function gapSeries(R, U, adj, from, loss) {
    const pts = [];
    for (const x of U.cross) {
      const tr = R.byLap.get(x.lap);
      if (tr == null) continue;
      const t = Math.max(tr, x.t);
      if (t < from) continue;
      let v = x.t - tr;
      if (adj) v += (stopsByLap(R, x.lap) - stopsByLap(U, x.lap)) * loss;
      pts.push({ t, v });
    }
    return pts;
  }

  // ---------- alerts ----------
  function buildAlerts(m) {
    const { U, rivals, now } = m;
    const out = [];
    if (!U) return out;
    const name = (k) => `#${k.no} ${k.c.team}`;
    const nowItems = [];
    if (inPits(U)) nowItems.push({ kind: 'us', text: `We are in the pits (about ${mmss(U.where.since)} so far).` });
    for (const k of rivals) {
      if (inPits(k)) nowItems.push({ kind: 'info', text: `${name(k)} (${posTxt(k.c)}) is in the pits, about ${mmss(k.where.since)} so far.` });
      const p10 = paceMed(k, now - 10 * 60000, now), p60 = paceMed(k, now - 60 * 60000, now - 10 * 60000);
      if (p10 && p60 && Math.abs(p10 - p60) >= 500)
        nowItems.push({ kind: p10 > p60 ? 'good' : 'bad', text: `${name(k)} (${posTxt(k.c)}) is ${secs(Math.abs(p10 - p60), 1)} s/lap ${p10 > p60 ? 'slower' : 'quicker'} in the last 10 min than the hour before${p10 > p60 ? ': driver change or a problem?' : '.'}` });
      const o = k.vs?.outlook;
      if (o?.ms && o.ms < 20 * 60000 && o.ms < m.R.end - now)
        nowItems.push({ kind: o.kind, text: o.kind === 'good' ? `We catch ${name(k)} (${posTxt(k.c)}) in ~${dur(o.ms)} at this pace.` : `${name(k)} (${posTxt(k.c)}) catches us in ~${dur(o.ms)} at this pace.` });
    }
    const ours = U.clean.slice(-3);
    const lastPit = U.pits[U.pits.length - 1];
    const stintClean = U.clean.filter((x) => !lastPit || x.t > lastPit.t);
    if (ours.length === 3 && stintClean.length >= 8 && ours[2].t > now - 3 * U.pace) {
      const d = avg(ours.map((x) => x.ms)) - median(stintClean.map((x) => x.ms));
      if (d >= 700) nowItems.push({ kind: 'bad', text: `Our last 3 laps are ${secs(d, 1)} s off this stint's median.` });
    }
    if (onTrack(U)) {
      const fu = U.where.f;
      const traffic = m.K.filter((k) => k !== U && onTrack(k)).filter((k) => {
        let rel = k.where.f - fu; if (rel < -0.5) rel += 1; if (rel > 0.5) rel -= 1;
        return rel > 0 && rel * U.pace < 5000 && U.c.lapCount + fu - (k.c.lapCount + k.where.f) > 0.5;
      });
      if (traffic.length) nowItems.push({ kind: 'info', text: `Traffic: ${traffic.length} lapped kart${traffic.length > 1 ? 's' : ''} within 5 s ahead on track (${traffic.map((k) => '#' + k.no).join(', ')}).` });
    }
    nowItems.forEach((a) => (a.now = true));

    for (const k of rivals) for (const p of k.pits) out.push({ t: p.t, kind: 'info', text: `${name(k)} pitted on lap ${p.lap}, lap time ${fmt(p.ms)} (lost ~${fmtGap(p.loss)}).` });
    for (const p of U.pits) out.push({ t: p.t, kind: 'us', text: `We pitted on lap ${p.lap}, lap time ${fmt(p.ms)} (lost ~${fmtGap(p.loss)}).` });
    let prev = null;
    for (const x of U.cross) {
      const pos = x.l.pos;
      if (pos && prev && pos !== prev) out.push({ t: x.t, kind: pos < prev ? 'good' : 'bad', text: `${pos < prev ? 'Up' : 'Down'} to P${pos} (was P${prev}) on lap ${x.lap}.` });
      if (pos) prev = pos;
    }
    out.sort((a, b) => b.t - a.t);
    return [...nowItems, ...out.slice(0, 40)];
  }

  // ---------- generic time-series chart ----------
  // o.scale enlarges the margins for TV screens (font sizes come from CSS).
  function lineChart(el, o) {
    const sc = o.scale || 1;
    const W = el.clientWidth || 600, H = o.height || 240;
    const series = o.series.filter((s) => s.pts.length);
    const direct = series.length && series.length <= 5 && !o.noLabels;
    const pad = { l: 58 * sc, r: direct ? 118 * sc : 14, t: 10 * sc, b: 26 * sc };
    if (!series.length) {
      el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" style="height:${H}px"><text class="hint" x="${W / 2}" y="${H / 2}" text-anchor="middle">${esc(o.empty || 'No data yet')}</text></svg>`;
      el.onmousemove = el.onmouseleave = null;
      return;
    }
    const x0 = o.x0, x1 = Math.max(o.x1, o.x0 + 60000);
    const vals = series.flatMap((s) => s.pts.map((p) => p.v));
    let y0 = Math.min(...vals, o.zero ? 0 : Infinity), y1 = Math.max(...vals, o.zero ? 0 : -Infinity);
    const span = Math.max(y1 - y0, o.minSpan || 1000);
    y0 -= span * 0.08; y1 += span * 0.08;
    const X = (t) => pad.l + ((t - x0) / (x1 - x0)) * (W - pad.l - pad.r);
    const Y = (v) => pad.t + (1 - (v - y0) / (y1 - y0)) * (H - pad.t - pad.b);
    const yStep = niceStep((y1 - y0) / 5);
    let svg = `<svg viewBox="0 0 ${W} ${H}" style="height:${H}px" role="img" aria-label="${esc(o.aria || '')}"><g class="axis">`;
    for (let v = Math.ceil(y0 / yStep) * yStep; v <= y1; v += yStep)
      svg += `<line class="gridline" x1="${pad.l}" x2="${W - pad.r}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${pad.l - 8}" y="${Y(v) + 4 * sc}" text-anchor="end">${o.yFmt(v, yStep)}</text>`;
    const stepMin = [5, 10, 15, 30, 60, 120, 180, 240, 360].find((s) => (x1 - x0) / 60000 / s <= 7) || 720;
    const first = o.R.start + Math.ceil((x0 - o.R.start) / (stepMin * 60000)) * stepMin * 60000;
    for (let t = first; t <= x1; t += stepMin * 60000) svg += `<text x="${X(t)}" y="${H - 8 * sc}" text-anchor="middle">${raceTime(t, o.R)}</text>`;
    svg += `</g>`;
    if (o.zero && y0 < 0 && y1 > 0) svg += `<line class="zeroline" x1="${pad.l}" x2="${W - pad.r}" y1="${Y(0)}" y2="${Y(0)}"/>`;
    if (o.zeroLabels && y0 < 0 && y1 > 0) svg += `<text class="zlab" x="${W - pad.r - 4}" y="${Y(0) - 6 * sc}" text-anchor="end">${esc(o.zeroLabels[0])}</text><text class="zlab" x="${W - pad.r - 4}" y="${Y(0) + 14 * sc}" text-anchor="end">${esc(o.zeroLabels[1])}</text>`;
    for (const s of series) {
      const d = s.pts.map((p, i) => `${i ? 'L' : 'M'}${X(p.t).toFixed(1)},${Y(p.v).toFixed(1)}`).join('');
      svg += `<path class="series${s.dash ? ' dash' : ''}" d="${d}" stroke="${s.color}" style="stroke-width:${(s.width || 2) * Math.sqrt(sc)}px"/>`;
      for (const mk of s.marks || []) {
        if (mk.t < x0 || mk.t > x1) continue;
        const p = s.pts.reduce((a, b) => (Math.abs(b.t - mk.t) < Math.abs(a.t - mk.t) ? b : a));
        const cx = X(mk.t), cy = Y(p.v), z = 5 * sc;
        svg += `<path d="M${cx - z},${cy - 2.2 * z}h${2 * z}l${-z},${1.4 * z}z" fill="${s.color}" stroke="var(--surface)" stroke-width="1.5"><title>${esc(mk.label)}</title></path>`;
      }
    }
    if (direct) {
      const gapY = 14 * sc;
      const ends = series.map((s) => { const p = s.pts[s.pts.length - 1]; return { s, x: X(p.t), y: Y(p.v) }; }).sort((a, b) => a.y - b.y);
      for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < gapY) ends[i].y = ends[i - 1].y + gapY;
      for (const e of ends) svg += `<circle cx="${e.x}" cy="${e.y}" r="${4 * sc}" fill="${e.s.color}" stroke="var(--surface)" stroke-width="2"/><text x="${W - pad.r + 8 * sc}" y="${e.y + 4 * sc}" class="dlabel">${esc(e.s.short || e.s.label)}</text>`;
    }
    svg += `<line class="crosshair" y1="${pad.t}" y2="${H - pad.b}" x1="-10" x2="-10"/><g class="xhdots"></g></svg>`;
    el.innerHTML = svg;
    const xh = el.querySelector('.crosshair'), dots = el.querySelector('.xhdots');
    el.onmousemove = (ev) => {
      const r = el.getBoundingClientRect();
      const px = ((ev.clientX - r.left) / r.width) * W;
      const t = x0 + ((px - pad.l) / (W - pad.l - pad.r)) * (x1 - x0);
      if (t < x0 || t > x1) return el.onmouseleave();
      const tol = (x1 - x0) / 40;
      const rows = series.map((s) => {
        let best = null;
        for (const p of s.pts) if (!best || Math.abs(p.t - t) < Math.abs(best.t - t)) best = p;
        return best && Math.abs(best.t - t) <= tol ? { s, p: best } : null;
      }).filter(Boolean).sort((a, b) => b.p.v - a.p.v);
      if (!rows.length) return el.onmouseleave();
      xh.setAttribute('x1', X(t)); xh.setAttribute('x2', X(t));
      dots.innerHTML = rows.map((r) => `<circle cx="${X(r.p.t)}" cy="${Y(r.p.v)}" r="${4 * sc}" fill="${r.s.color}" stroke="var(--surface)" stroke-width="2"/>`).join('');
      showTip(ev, `<div class="tt-h">${clockOf(t)} · race ${raceTime(t, o.R)}</div>` + rows.map((r) =>
        `<div class="tt-r"><span><i style="background:${r.s.color}"></i>${esc(r.s.label)}</span><b>${o.tipFmt(r.p.v)}</b></div>`).join(''));
    };
    el.onmouseleave = () => { hideTip(); xh.setAttribute('x1', -10); xh.setAttribute('x2', -10); dots.innerHTML = ''; };
  }

  function sparkline(pts, col, from, to) {
    const W = 120, H = 30;
    if (pts.length < 2) return `<svg class="spark" viewBox="0 0 ${W} ${H}"></svg>`;
    const vs = pts.map((p) => p.v);
    let lo = Math.min(...vs, 0), hi = Math.max(...vs, 0);
    if (hi - lo < 2000) { const c = (hi + lo) / 2; lo = c - 1000; hi = c + 1000; }
    const X = (t) => 2 + ((t - from) / (to - from)) * (W - 6), Y = (v) => 3 + (1 - (v - lo) / (hi - lo)) * (H - 6);
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p.t).toFixed(1)},${Y(p.v).toFixed(1)}`).join('');
    const e = pts[pts.length - 1];
    return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><line x1="0" x2="${W}" y1="${Y(0)}" y2="${Y(0)}" class="zeroline"/><path d="${d}" stroke="${col}" fill="none" stroke-width="1.75" vector-effect="non-scaling-stroke"/><circle cx="${X(e.t)}" cy="${Y(e.v)}" r="2.5" fill="${col}"/></svg>`;
  }

  // ---------- our numbers (KPI tiles) ----------
  function ourNow(m) {
    const U = m.U;
    const lastPit = U.pits[U.pits.length - 1];
    const stint = U.clean.filter((x) => !lastPit || x.t > lastPit.t);
    const lastLap = U.cross[U.cross.length - 1];
    const stintMed = stint.length >= 3 ? median(stint.map((x) => x.ms)) : null;
    const dl = lastLap?.ms != null && stintMed ? lastLap.ms - stintMed : null;
    const S = m.strategy?.state;
    const curSt = S && String(S.cfg?.teamNo || '').trim() === U.no ? (S.race?.stints || []).find((s) => s.in == null) : null;
    const driver = curSt ? S.drivers?.find((d) => d.id === curSt.d)?.name : null;
    const onStint = curSt ? m.now - curSt.out : m.now - (lastPit ? lastPit.t : m.R.start);
    return { lastPit, stint, lastLap, stintMed, dl, driver, onStint, maxStint: (+S?.cfg?.maxStint || 90) * 60000 };
  }

  function kpis(el, m) {
    const U = m.U;
    if (!U) { el.innerHTML = ''; return; }
    const c = U.c, o = ourNow(m);
    const k = (key, v, s) => `<div class="kpi"><div class="k">${key}</div><div class="v">${v}</div><div class="s">${s || '&nbsp;'}</div></div>`;
    el.innerHTML = [
      k('Position', c.pos ? `P${c.pos}<span class="of">/${m.K.length}</span>` : '–', c.netPos ? `Net P${c.netPos}${c.owed ? ` · ${c.owed} stop${c.owed > 1 ? 's' : ''} owed` : ''}` : ''),
      k('Laps', c.lapCount, `${c.pitsNet} stop${c.pitsNet === 1 ? '' : 's'} made${inPits(U) ? ' · in pits now' : ''}`),
      k('Last lap', o.lastLap?.ms != null ? fmt(o.lastLap.ms) : '–', o.dl != null ? `<span class="${o.dl <= 0 ? 'trend-up' : 'trend-down'}">${signed(o.dl)}</span> vs stint median ${fmt(o.stintMed)}` : 'stint median after 3 laps'),
      k(`On this stint${o.driver ? ' · ' + esc(o.driver) : ''}`, dur(o.onStint), `${o.stint.length} clean laps${o.lastPit ? ` · out at ${clockOf(o.lastPit.t)}` : ''}`),
      k('Race time', raceTime(m.now, m.R), `${dur(Math.max(0, m.R.end - m.now))} to go`),
    ].join('');
  }

  // ---------- rivals ----------
  function rivals(el, m) {
    const { U } = m;
    if (!U) { el.innerHTML = `<p class="muted pad">Pick our kart to compare against the teams around us.</p>`; return; }
    const rows = [...m.rivals, U].sort((a, b) => (a.c.netPos ?? 999) - (b.c.netPos ?? 999) || (a.c.pos ?? 999) - (b.c.pos ?? 999));
    const paceCell = (v) => v == null ? '<td class="n muted">–</td>'
      : Math.abs(v) < 50 ? `<td class="n">${signed(v)}</td>`
      : `<td class="n"><span class="${v > 0 ? 'trend-up' : 'trend-down'}" title="${v > 0 ? 'We are quicker: gaining' : 'They are quicker: losing'}">${v > 0 ? '▲' : '▼'} ${secs(Math.abs(v))}</span></td>`;
    const from = m.now - 60 * 60000;
    const body = rows.map((k) => {
      const c = k.c, col = m.color(k.no);
      if (k === U) {
        return `<tr class="us"><td>${c.netPos ?? '–'}</td><td>${c.pos ?? '–'}</td><td class="l"><div class="team-cell">${chip(col)}<span class="kart">${esc(c.no)}</span> <b>${esc(c.team)}</b> <span class="tag">us</span>${inPits(k) ? ' <span class="tag warn">in pits</span>' : ''}</div></td>
          <td class="n" colspan="2">${c.pitsNet} stops</td><td class="n" colspan="3">last 5: ${fmt(c.last5)}</td><td class="l muted">Pace: ▲ = we are quicker</td><td></td></tr>`;
      }
      const v = k.vs, a = v.adj;
      const gapTxt = a == null ? '–' : `${fmtGap(Math.abs(a))} <span class="muted">${a >= 0 ? 'ahead' : 'behind'}</span>`;
      const raw = v.raw == null ? '' : `${fmtGap(Math.abs(v.raw))} ${v.raw >= 0 ? 'ahead' : 'behind'}${U.pace && Math.abs(v.raw) >= U.pace ? ` · ${Math.floor(Math.abs(v.raw) / U.pace)}L` : ''}`;
      const o = v.outlook;
      const stopsDiff = v.stopsR - (U.pits.length + (inPits(U) ? 1 : 0));
      return `<tr data-no="${esc(k.no)}">
        <td>${c.netPos ?? '–'}</td><td>${c.pos ?? '–'}</td>
        <td class="l"><div class="team-cell">${chip(col)}<span class="kart">${esc(c.no)}</span> ${esc(c.team)}${inPits(k) ? ' <span class="tag warn">in pits</span>' : ''}</div></td>
        <td class="n big">${gapTxt}</td>
        <td class="n muted" title="Gap on the road, without pit adjustment. ${stopsDiff ? `They have made ${Math.abs(stopsDiff)} ${stopsDiff > 0 ? 'more' : 'fewer'} stop${Math.abs(stopsDiff) > 1 ? 's' : ''} than us.` : 'Same number of stops.'}">${raw}${stopsDiff ? ` <span class="tag">${Math.abs(stopsDiff)} ${stopsDiff > 0 ? 'more' : 'fewer'} stop${Math.abs(stopsDiff) > 1 ? 's' : ''}</span>` : ''}</td>
        ${paceCell(v.pace[10])}${paceCell(v.pace[30])}${paceCell(v.pace[60])}
        <td class="l outlook ${o?.kind || ''}">${o ? esc(o.text) : '<span class="muted">needs a few laps</span>'}</td>
        <td>${sparkline(gapSeries(k, U, true, from, m.R.pitLoss), col, from, m.now)}</td>
      </tr>`;
    }).join('');
    el.innerHTML = `<table class="rivals"><thead><tr>
      <th title="Net position (pit-adjusted)">Net</th><th>Pos</th><th class="l">Team</th>
      <th class="n" title="Pit-adjusted gap: road gap plus ${fmtGap(m.R.pitLoss)} (the field's median pit-stop loss) for each stop one team has made more than the other">Gap (pit-adj.)</th>
      <th class="n" title="Gap on the road at the line, and laps">On road</th>
      <th class="n" title="Their median clean lap minus ours over the last 10 minutes. ▲ = we are quicker">10 min</th>
      <th class="n" title="Same over 30 minutes">30 min</th><th class="n" title="Same over 60 minutes">60 min</th>
      <th class="l" title="Uses the pit-adjusted gap and the 30-minute pace difference">Outlook</th>
      <th title="Pit-adjusted gap over the last hour. Up = they are further ahead">Last hour</th>
    </tr></thead><tbody>${body}</tbody></table>`;
  }

  // ---------- track ring ----------
  // The lap as a circle, our kart at the top. Each kart moves at its average clean lap, animated every
  // frame; when its real crossing comes in, it eases to the corrected spot instead of jumping.
  // Karts in the pits stand still in the pit lane, an inner lane that leaves the track before the
  // start/finish line and rejoins after it, in the boxes after the line (longest stopped nearest the exit).
  const PIT_FROM = 0.93, PIT_TO = 1.075, BOX_FROM = 1.008, BOX_TO = 1.055;
  const EASE_MS = 600; // how quickly a dot settles on a corrected position
  const rings = new Map(); // key -> live ring state (kept across re-renders so motion stays continuous)
  let loop = null;

  // ring(el, m, { size, compact, key, clock }) draws the ring into el and keeps it moving.
  function ring(el, m, opts) {
    const size = opts.size || 360, compact = !!opts.compact;
    const r = size / 2 - (compact ? 18 : 46), rp = r - (compact ? 13 : 24), cx = size / 2, cy = size / 2;
    const st = rings.get(opts.key) || { disp: new Map() };
    Object.assign(st, { el, m, opts, size, compact, r, rp, cx, cy });
    rings.set(opts.key, st);
    const P = (f, rad) => { const a = (f * 360 - 90) * Math.PI / 180; return [cx + rad * Math.cos(a), cy + rad * Math.sin(a)]; };
    // Track, pit lane and line are drawn in track coordinates inside a group that is rotated so our
    // kart stays at the top.
    const [ax, ay] = P(PIT_FROM, rp), [bx, by] = P(PIT_TO, rp), [ex, ey] = P(PIT_FROM - 0.02, r), [fx, fy] = P(PIT_TO + 0.02, r);
    const [s1x, s1y] = P(0, rp - 8), [s2x, s2y] = P(0, r + 10);
    let svg = `<svg viewBox="0 0 ${size} ${size}" class="ring" role="img" aria-label="Estimated position of every kart on the lap; karts in the pits stand still in the pit lane"><g class="rot">
      <circle cx="${cx}" cy="${cy}" r="${r}" class="track"/>
      <path d="M${ex},${ey}L${ax},${ay}A${rp},${rp} 0 0 1 ${bx},${by}L${fx},${fy}" class="pitlane"/>
      <line x1="${s1x}" y1="${s1y}" x2="${s2x}" y2="${s2y}" class="sfline"/>`;
    const dots = m.K.filter((k) => k.lastT && k.ringPace)
      .map((k) => ({ k, important: k === m.U || m.color(k.no) != null }))
      .sort((a, b) => a.important - b.important || (a.k === m.U) - (b.k === m.U));
    for (const { k, important } of dots) {
      const rad = k === m.U ? (compact ? 8 : 11) : important ? (compact ? 6 : 8) : (compact ? 4 : 5);
      svg += `<circle data-no="${esc(k.no)}" r="${rad}" fill="${m.color(k.no) || 'var(--ring-other)'}" stroke="var(--surface)" stroke-width="2"><title></title></circle>`;
    }
    svg += `</g>`;
    if (!compact) {
      svg += `<text class="sflabel" text-anchor="middle">S/F</text><text class="pitlabel" text-anchor="middle">PIT</text><g class="labels">`;
      for (const { k, important } of [...dots].reverse()) if (important) svg += `<text data-no="${esc(k.no)}" class="ringlabel${k === m.U ? ' us' : ''}">${k === m.U ? 'US' : '#' + esc(k.no)}</text>`;
      svg += `</g><text x="${cx}" y="${cy - 6}" text-anchor="middle" class="ringcenter"></text><text x="${cx}" y="${cy + 14}" text-anchor="middle" class="ringsub"></text>`;
    }
    el.innerHTML = svg + '</svg>';
    const q = (s) => el.querySelector(s);
    st.rot = q('.rot');
    st.circles = new Map([...el.querySelectorAll('circle[data-no]')].map((c) => [c.dataset.no, c]));
    st.labels = [...el.querySelectorAll('.labels text')].map((t) => ({ t, no: t.dataset.no }));
    st.center = q('.ringcenter'); st.sub = q('.ringsub'); st.sf = q('.sflabel'); st.pitl = q('.pitlabel');
    st.dots = dots;
    step(st, performance.now());
    if (!loop) loop = requestAnimationFrame(tick);
  }

  function tick(ts) {
    for (const [key, st] of rings) {
      if (!st.el.isConnected) { if (ts - (st.lastTs || 0) > 60000) rings.delete(key); continue; }
      step(st, ts);
    }
    loop = rings.size ? requestAnimationFrame(tick) : null;
  }

  function step(st, ts) {
    const { m, disp, r, rp, cx, cy } = st;
    const now = st.opts.clock ? st.opts.clock() : m.now;
    const dt = st.lastTs ? Math.min(ts - st.lastTs, 1000) : 1e9;
    st.lastTs = ts;
    const a = 1 - Math.exp(-dt / EASE_MS);
    // targets
    const where = new Map();
    for (const { k } of st.dots) where.set(k, trackPos(k, now));
    const pitted = st.dots.map((d) => d.k).filter((k) => where.get(k)?.pit).sort((x, y) => where.get(y).since - where.get(x).since);
    const n = pitted.length, gap = n > 1 ? Math.min(0.03, (BOX_TO - BOX_FROM) / (n - 1)) : 0;
    pitted.forEach((k, i) => (where.get(k).box = BOX_TO - i * gap));
    for (const { k } of st.dots) {
      const w = where.get(k);
      const tf = (w.pit ? w.box : w.f) % 1, trad = w.pit ? rp : r;
      let d = disp.get(k.no);
      if (!d) { disp.set(k.no, { f: tf, rad: trad }); continue; }
      let df = tf - d.f; df -= Math.round(df); // shortest way round
      d.f = (d.f + df * a + 1) % 1;
      d.rad += (trad - d.rad) * a;
    }
    // rotate the track so our kart is at the top
    const base = m.U && disp.get(m.U.no) ? disp.get(m.U.no).f : 0;
    st.rot.setAttribute('transform', `rotate(${(-base * 360).toFixed(2)} ${cx} ${cy})`);
    for (const { k } of st.dots) {
      const d = disp.get(k.no), c = st.circles.get(k.no), w = where.get(k);
      const an = (d.f * 360 - 90) * Math.PI / 180;
      c.setAttribute('cx', (cx + d.rad * Math.cos(an)).toFixed(1));
      c.setAttribute('cy', (cy + d.rad * Math.sin(an)).toFixed(1));
      c.classList.toggle('stopped', !!w.pit);
      const tip = `#${k.no} ${k.c.team} · ${posTxt(k.c)}${w.pit ? ` · in the pits, about ${mmss(w.since)}` : ''}`;
      if (c.firstChild.textContent !== tip) c.firstChild.textContent = tip;
    }
    if (st.compact) return;
    // labels in screen coordinates, ours first, rivals slid along the track until clear
    const scr = (f, rad) => { const an = ((f - base) * 360 - 90) * Math.PI / 180; return [cx + rad * Math.cos(an), cy + rad * Math.sin(an), an]; };
    const placed = [];
    for (const { t, no } of st.labels) {
      const d = disp.get(no); if (!d) continue;
      const pit = d.rad < (r + rp) / 2, out = pit ? -1 : 1;
      const [bx0, by0, an] = scr(d.f, pit ? d.rad - 20 : d.rad + 24);
      let lx = bx0, ly = by0;
      for (const j of [0, 1, -1, 2, -2, 3, -3, 4, -4]) {
        lx = bx0 - Math.sin(an) * j * 16 * out; ly = by0 + Math.cos(an) * j * 16 * out;
        if (!placed.some((p) => Math.abs(p.x - lx) < 30 && Math.abs(p.y - ly) < 15)) break;
      }
      placed.push({ x: lx, y: ly });
      const cs = Math.cos(an) * out;
      t.setAttribute('x', lx.toFixed(1)); t.setAttribute('y', (ly + 4).toFixed(1));
      t.setAttribute('text-anchor', cs > 0.3 ? 'start' : cs < -0.3 ? 'end' : 'middle');
    }
    const [sx, sy] = scr(0.025, r + 24); st.sf.setAttribute('x', sx.toFixed(1)); st.sf.setAttribute('y', (sy + 4).toFixed(1));
    const [px, py] = scr(PIT_FROM + 0.012, rp - 18); st.pitl.setAttribute('x', px.toFixed(1)); st.pitl.setAttribute('y', (py + 4).toFixed(1));
    const U = m.U, wu = U && where.get(U);
    const head = !U ? 'Pick our kart' : !wu ? 'Waiting for laps' : wu.pit ? `In the pits ${mmss(wu.since)}` : `Lap ${U.c.lapCount + 1}`;
    if (st.center.textContent !== head) st.center.textContent = head;
    const sub = n ? `${n} in the pits` : 'Nobody in the pits';
    if (st.sub.textContent !== sub) st.sub.textContent = sub;
  }

  function neighbours(m) {
    const { U } = m;
    const pitList = m.K.filter(inPits).sort((a, b) => b.where.since - a.where.since);
    const pitHtml = pitList.length ? `<div class="pitlist"><span class="muted">In the pits:</span> ${pitList.map((k) => `<span class="pitk${k === U ? ' us' : ''}">${chip(m.color(k.no))}#${esc(k.no)} <b>${mmss(k.where.since)}</b></span>`).join('')}</div>` : '';
    if (!U || !onTrack(U)) return pitHtml + (U ? '<p class="muted">On-track neighbours return once we are back on track.</p>' : '');
    const fu = U.where.f;
    const list = m.K.filter((k) => k !== U && onTrack(k)).map((k) => {
      let rel = k.where.f - fu; if (rel > 0.5) rel -= 1; if (rel <= -0.5) rel += 1;
      const secsOnTrack = rel * U.pace;
      const lapDiff = Math.round((k.c.lapCount + k.where.f) - (U.c.lapCount + fu) - rel);
      return { k, secsOnTrack, lapDiff };
    }).filter((x) => Math.abs(x.secsOnTrack) <= 10000).sort((a, b) => b.secsOnTrack - a.secsOnTrack);
    if (!list.length) return pitHtml + '<p class="muted">Nobody within 10 s of us on track.</p>';
    return pitHtml + `<table class="nb">${list.map(({ k, secsOnTrack, lapDiff }) => {
      const rel = lapDiff === 0 ? 'same lap' : lapDiff > 0 ? `${lapDiff} lap${lapDiff > 1 ? 's' : ''} up on us` : `${-lapDiff} lap${lapDiff < -1 ? 's' : ''} down`;
      const what = lapDiff < 0 ? (secsOnTrack > 0 ? 'traffic to pass' : 'lapped, behind us') : lapDiff > 0 ? (secsOnTrack < 0 ? 'coming up to lap us' : 'already past us') : (secsOnTrack > 0 ? 'racing ahead' : 'racing behind');
      return `<tr><td class="n">${secsOnTrack > 0 ? '+' : '−'}${secs(Math.abs(secsOnTrack), 1)} s</td><td class="l">${chip(m.color(k.no))}<span class="kart">${esc(k.no)}</span> ${esc(k.c.team)}</td><td class="l muted">${posTxt(k.c)} · ${rel}</td><td class="l ${lapDiff === 0 ? 'hot' : 'muted'}">${what}</td></tr>`;
    }).join('')}</table>`;
  }

  // ---------- gap chart ----------
  function gapChart(el, m, o = {}) {
    const { U } = m;
    if (!U) { lineChart(el, { series: [], empty: 'Pick our kart to see gaps', R: m.R, x0: m.now, x1: m.now, height: o.height }); return; }
    const adjOn = o.adj !== false;
    const from = o.win ? m.now - o.win * 60000 : m.R.start;
    const series = m.rivals.map((k) => {
      const pts = gapSeries(k, U, adjOn, from, m.R.pitLoss);
      const nowV = k.vs?.[adjOn ? 'adj' : 'raw'];
      if (nowV != null) pts.push({ t: m.now, v: nowV });
      return { label: `#${k.no} ${k.c.team} (${posTxt(k.c)})`, short: `#${k.no} ${k.c.team}`, color: m.color(k.no), pts,
        marks: adjOn ? [] : k.pits.map((p) => ({ t: p.t, label: `#${k.no} pitted (lap ${p.lap})` })) };
    });
    lineChart(el, {
      series, R: m.R, x0: from, x1: m.now, zero: true, minSpan: 4000, height: o.height || 280, scale: o.scale,
      zeroLabels: ['▲ ahead of us', '▼ behind us'],
      yFmt: (v) => (v === 0 ? '0' : (v > 0 ? '+' : '−') + fmtGap(Math.abs(v)).replace(/\.0(s?)$/, '$1')),
      tipFmt: (v) => `${fmtGap(Math.abs(v))} ${v >= 0 ? 'ahead' : 'behind'}`,
      aria: 'Gap of each rival to our kart over time', empty: 'Waiting for laps…',
    });
  }

  // ---------- alerts ----------
  function alerts(el, m, o = {}) {
    if (!m.U) { el.innerHTML = '<p class="muted pad">Pick our kart to get alerts.</p>'; return; }
    const fresh = m.now - 3 * 60000;
    const list = o.limit ? m.alerts.slice(0, o.limit) : m.alerts;
    el.innerHTML = list.length ? `<ul class="alerts">${list.map((a) => `<li class="${a.kind}${a.now ? ' now' : ''}${!a.now && a.t > fresh ? ' fresh' : ''}">
      <span class="when">${a.now ? 'Now' : clockOf(a.t)}</span><span class="ico" aria-hidden="true">${{ good: '▲', bad: '▼', us: '●', info: '•' }[a.kind] || '•'}</span><span>${esc(a.text)}</span></li>`).join('')}</ul>` : '<p class="muted pad">Nothing yet.</p>';
  }

  // ---------- stints and pit stops ----------
  function timeline(el, m, o = {}) {
    const { R, now } = m;
    const x0 = R.start, x1 = o.full ? R.end : Math.min(R.end, now + 2 * 3600e3);
    const X = (t) => (Math.max(x0, Math.min(t, x1)) - x0) / (x1 - x0) * 1000;
    const rows = m.order.map((k) => {
      const c = k.c, col = m.color(k.no);
      const stints = [];
      let from = R.start;
      for (const p of k.pits) {
        stints.push({ a: from, b: p.t - (p.ms - (c.lapMed || 0)) }); // roughly when it went into the pit lane
        from = p.t;
      }
      const cur = { a: from, b: inPits(k) ? k.lastT : now, cur: true };
      const lens = stints.map((s) => s.b - s.a);
      const avgStint = lens.length ? avg(lens.slice(-4)) : null;
      const lastOut = k.pits.length ? k.pits[k.pits.length - 1].t : R.start;
      const next = avgStint && !inPits(k) ? lastOut + avgStint : null;
      const losses = k.pits.map((p) => p.loss);
      let svg = '';
      stints.concat([cur]).forEach((s, i) => {
        const w = X(s.b) - X(s.a);
        if (w <= 0) return;
        svg += `<rect x="${X(s.a).toFixed(1)}" y="3" width="${Math.max(1, w - 1.5).toFixed(1)}" height="12" rx="2" class="${col ? '' : 'other'}" style="${col ? `fill:${col}` : ''}${s.cur ? ';opacity:.55' : ''}"><title>${esc(`#${k.no} ${c.team} · stint ${i + 1}: ${clockOf(s.a)}–${s.cur ? 'now' : clockOf(s.b)} (${dur(s.b - s.a)})`)}</title></rect>`;
      });
      if (next && next < x1) svg += `<path d="M${X(next)},2l5,7l-5,7l-5,-7z" class="nextstop"><title>${esc(`Next stop expected around ${clockOf(next)} (their average stint ${dur(avgStint)})`)}</title></path>`;
      svg += `<line x1="${X(now)}" x2="${X(now)}" y1="0" y2="18" class="nowline"/>`;
      return `<tr class="${k === m.U ? 'us' : ''}"><td>${c.netPos ?? c.pos ?? '–'}</td><td class="l"><span class="kart">${esc(c.no)}</span> ${esc(c.team)}</td>
        <td class="tl"><svg viewBox="0 0 1000 18" preserveAspectRatio="none">${svg}</svg></td>
        <td class="n">${c.pitsNet}</td><td class="n">${avgStint ? dur(avgStint) : '–'}</td><td class="n">${losses.length ? fmtGap(median(losses)) : '–'}</td>
        <td class="n">${inPits(k) ? `<span class="tag warn">in pits ${mmss(k.where.since)}</span>` : dur(now - lastOut)}</td><td class="n">${next ? (next < now ? '<span class="tag warn">overdue</span>' : clockOf(next)) : '–'}</td></tr>`;
    }).join('');
    let ticks = '';
    const stepH = (x1 - x0) > 12 * 3600e3 ? 3 : (x1 - x0) > 5 * 3600e3 ? 1 : 0.5;
    for (let t = x0; t <= x1; t += stepH * 3600e3) ticks += `<span style="left:${X(t) / 10}%">${raceTime(t, R)}</span>`;
    el.innerHTML = `<table class="timeline"><thead><tr><th title="Net position">Net</th><th class="l">Team</th><th class="tl"><div class="ticks">${ticks}</div></th>
      <th class="n" title="Stops made">Stops</th><th class="n" title="Average of their last 4 stints">Avg stint</th><th class="n" title="Median time lost per stop vs their typical lap">Pit loss</th><th class="n">Since stop</th><th class="n" title="Last stop + their average stint">Next stop</th></tr></thead><tbody>${rows}</tbody></table>`;
  }

  // ---------- our drivers ----------
  // From the stints pressed on the Race strategy page (Pit in / Pit out).
  function drivers(el, m) {
    const S = m.strategy?.state;
    const U = m.U;
    if (!U) { el.innerHTML = '<p class="muted pad">Pick our kart first.</p>'; return; }
    const stints = (S?.race?.stints || []).filter((s) => s.out);
    if (!S || String(S.cfg?.teamNo || '').trim() !== U.no || !stints.length) {
      el.innerHTML = `<p class="muted pad">Driver stats come from the stints logged on the <a href="/">Race strategy</a> page (Pit in / Pit out). ${S && String(S.cfg?.teamNo || '').trim() !== U.no ? `That page is set to kart ${esc(S.cfg?.teamNo || '?')}, not #${esc(U.no)}.` : 'No stints logged yet.'}</p>`;
      return;
    }
    const night = (t) => { const h = new Date(t).getHours(); return h >= 18 || h < 7; };
    const by = new Map();
    for (const s of stints) {
      const end = s.in ?? m.now;
      const laps = U.clean.filter((x) => x.t > s.out && x.t <= end);
      const all = U.cross.filter((x) => x.t > s.out && x.t <= end);
      const d = by.get(s.d) || { id: s.d, stints: 0, ms: 0, laps: 0, clean: [], fades: [], day: [], night: [], cur: false };
      d.stints++; d.ms += end - s.out; d.laps += all.length; d.cur = d.cur || s.in == null;
      d.clean.push(...laps.map((x) => x.ms));
      for (const x of laps) (night(x.t) ? d.night : d.day).push(x.ms);
      if (laps.length >= 12) d.fades.push(median(laps.slice(-5).map((x) => x.ms)) - median(laps.slice(2, 7).map((x) => x.ms)));
      by.set(s.d, d);
    }
    const name = (id) => S.drivers?.find((d) => d.id === id)?.name || id;
    const list = [...by.values()].map((d) => ({ ...d, med: d.clean.length >= 3 ? median(d.clean) : null })).sort((a, b) => (a.med ?? 1e12) - (b.med ?? 1e12));
    const best = list.find((d) => d.med)?.med;
    const worst = Math.max(...list.filter((d) => d.med).map((d) => d.med));
    el.innerHTML = `<table class="drivers"><thead><tr><th class="l">Driver</th><th class="n">Stints</th><th class="n">Driven</th><th class="n">Laps</th>
      <th class="n" title="Median clean lap">Median</th><th class="l" style="width:22%">vs quickest</th><th class="n">Best</th><th class="n" title="Standard deviation of clean laps">Spread</th>
      <th class="n" title="Median of the last 5 laps of a stint minus laps 3–7, averaged over stints of 12+ laps. + = slows down">Fade / stint</th><th class="n" title="Median clean lap 07:00–18:00">Day</th><th class="n" title="Median clean lap 18:00–07:00">Night</th></tr></thead><tbody>
      ${list.map((d) => {
        const w = d.med && worst > best ? 8 + 92 * (d.med - best) / (worst - best) : 8;
        return `<tr><td class="l"><b>${esc(name(d.id))}</b>${d.cur ? ' <span class="tag">driving</span>' : ''}</td><td class="n">${d.stints}</td><td class="n">${dur(d.ms)}</td><td class="n">${d.laps}</td>
        <td class="n">${fmt(d.med)}</td><td class="l">${d.med ? `<span class="dbar" style="width:${(w / 100 * 6).toFixed(2)}em"></span> <span class="muted">${d.med === best ? 'quickest' : signed(d.med - best)}</span>` : ''}</td>
        <td class="n">${d.clean.length ? fmt(Math.min(...d.clean)) : '–'}</td><td class="n">${d.clean.length >= 5 ? '±' + secs(std(d.clean)) : '–'}</td>
        <td class="n">${d.fades.length ? signed(avg(d.fades)) : '–'}</td><td class="n">${d.day.length >= 3 ? fmt(median(d.day)) : '–'}</td><td class="n">${d.night.length >= 3 ? fmt(median(d.night)) : '–'}</td></tr>`;
      }).join('')}</tbody></table>`;
  }

  // ---------- track conditions ----------
  function conditions(elField, elDelta, m, o = {}) {
    const { R, now, U } = m;
    const sc = o.scale || 1;
    const B = 10 * 60000;
    const buckets = [];
    for (let t = R.start; t < now; t += B) buckets.push({ a: t, b: t + B, field: [], us: [] });
    for (const k of m.K) for (const x of k.clean) {
      const i = Math.floor((x.t - R.start) / B);
      if (buckets[i]) (k === U ? buckets[i].us : buckets[i].field).push(x.ms);
    }
    const mid = (b) => Math.min(b.b, now) - (Math.min(b.b, now) - b.a) / 2;
    const field = buckets.filter((b) => b.field.length >= 5).map((b) => ({ t: mid(b), v: median(b.field) }));
    const ours = U ? buckets.filter((b) => b.us.length >= 3).map((b) => ({ t: mid(b), v: median(b.us) })) : [];
    lineChart(elField, {
      series: [{ label: 'Field median (other teams)', short: 'Field', color: 'var(--muted)', pts: field, dash: true }]
        .concat(U ? [{ label: `Us (#${U.no})`, short: 'Us', color: 'var(--text)', pts: ours }] : []),
      R, x0: R.start, x1: now, height: o.fieldHeight || 200, minSpan: 2000, scale: sc,
      yFmt: (v, step) => (step >= 1000 ? fmt(v).replace(/\.000$/, '') : fmt(v)), tipFmt: (v) => fmt(v),
      aria: 'Median clean lap time of the field and of our kart, per 10 minutes', empty: 'Waiting for laps…',
    });
    // Our pace relative to the field, per 10 minutes: bars below zero are quicker.
    const el = elDelta;
    const deltas = U ? buckets.filter((b) => b.us.length >= 3 && b.field.length >= 5).map((b) => ({ b, v: median(b.us) - median(b.field) })) : [];
    const W = el.clientWidth || 600, H = o.deltaHeight || 130, pad = { l: 58 * sc, r: 118 * sc, t: 8 * sc, b: 22 * sc };
    if (!deltas.length) { el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" style="height:${H}px"><text class="hint" x="${W / 2}" y="${H / 2}" text-anchor="middle">${U ? 'Waiting for laps…' : 'Pick our kart'}</text></svg>`; return; }
    const lim = Math.max(1000, ...deltas.map((d) => Math.abs(d.v))) * 1.1;
    const X = (t) => pad.l + ((t - R.start) / Math.max(now - R.start, 60000)) * (W - pad.l - pad.r);
    const Y = (v) => pad.t + (1 - (v + lim) / (2 * lim)) * (H - pad.t - pad.b);
    const step = niceStep(lim / 2);
    let svg = `<svg viewBox="0 0 ${W} ${H}" style="height:${H}px" role="img" aria-label="Our median lap minus the field median, per 10 minutes"><g class="axis">`;
    for (let v = -Math.floor(lim / step) * step; v <= lim; v += step) svg += `<line class="gridline" x1="${pad.l}" x2="${W - pad.r}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${pad.l - 8}" y="${Y(v) + 4 * sc}" text-anchor="end">${v === 0 ? '0' : signed(v, 1)}</text>`;
    svg += `</g><line class="zeroline" x1="${pad.l}" x2="${W - pad.r}" y1="${Y(0)}" y2="${Y(0)}"/>`;
    const bw = Math.max(2, (X(R.start + B) - X(R.start)) - 2);
    deltas.forEach((d, i) => {
      const x = X(d.b.a) + 1, y = Math.min(Y(0), Y(d.v)), h = Math.max(1, Math.abs(Y(d.v) - Y(0)));
      svg += `<rect data-i="${i}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="1.5" class="${d.v <= 0 ? 'quick' : 'slow'}"/>`;
    });
    svg += `<text class="zlab" x="${W - pad.r + 8 * sc}" y="${pad.t + 10 * sc}">▲ we are slower</text><text class="zlab" x="${W - pad.r + 8 * sc}" y="${H - pad.b - 4 * sc}">▼ we are quicker</text></svg>`;
    el.innerHTML = svg;
    el.onmousemove = (ev) => {
      const r = ev.target.closest('rect[data-i]');
      if (!r) return hideTip();
      const d = deltas[+r.dataset.i];
      showTip(ev, `<div class="tt-h">${clockOf(d.b.a)}–${clockOf(d.b.b)} · race ${raceTime(d.b.a, R)}</div><div class="tt-r"><span>Us vs field</span><b>${signed(d.v)} s</b></div><div class="tt-r"><span>Our median</span><b>${fmt(median(d.b.us))}</b></div><div class="tt-r"><span>Field median</span><b>${fmt(median(d.b.field))}</b></div>`);
    };
    el.onmouseleave = hideTip;
  }

  // ---------- pit board (TV page) ----------
  // Lap times for the driver: seconds and tenths only (1:10.855 -> "10.8", 1:01.32 -> "01.3"),
  // truncated like a timing screen. Pit and other long laps keep their minutes so they can't be mistaken for a quick lap.
  function shortLap(ms, k) {
    if (ms == null) return '–';
    const tenths = Math.floor(ms / 100);
    if (k?.c.lapMed && ms > k.c.lapMed * 1.25) return mmss(ms);
    return ((tenths % 600) / 10).toFixed(1).padStart(4, '0');
  }
  const shortGap = (ms) => (ms == null ? '–' : Math.abs(ms) >= 60000 ? mmss(Math.abs(ms)) : (Math.floor(Math.abs(ms) / 100) / 10).toFixed(1));
  const shortDelta = (ms) => (ms > 0 ? '+' : ms < 0 ? '−' : '±') + (Math.floor(Math.abs(ms) / 100) / 10).toFixed(1);

  // One number for the driver: { label (the banner word), detail (who / which lap), value, sub (html), tone }
  function stat(m, which) {
    const U = m.U;
    if (!U) return { label: 'Pick our kart', detail: '', value: '–', sub: '' };
    const c = U.c, o = ourNow(m);
    const rival = (k, word) => {
      if (!k) return { label: `Gap ${word}`, detail: '', value: '–', sub: word === 'ahead' ? 'Leading on net' : 'Last on net' };
      const v = k.vs || versus(k, U, m), d = v.delta;
      const trend = d == null || Math.abs(d) < 50 ? '' : `<span class="${d > 0 ? 'trend-up' : 'trend-down'}">${d > 0 ? '▲ gaining' : '▼ losing'} ${(Math.abs(d) / 1000).toFixed(1)}/lap</span>`;
      return { label: `Gap ${word}`, detail: `#${esc(k.no)} · ${posTxt(k.c)}`, value: shortGap(v.adj), sub: `${esc(k.c.team)}${inPits(k) ? ' · <span class="warn">in pits</span>' : ''}${trend ? ' · ' + trend : ''}` };
    };
    switch (which) {
      case 'position':
        return { label: 'Position', detail: '', value: `P${c.pos ?? '–'}`, sub: `Net P${c.netPos ?? '–'} · ${c.lapCount} laps` };
      case 'lastlap': {
        const ms = o.lastLap?.ms, long = ms != null && c.lapMed && ms > c.lapMed * 1.25;
        return { label: 'Last lap', detail: `lap ${o.lastLap?.lap ?? '–'}`, value: shortLap(ms, U),
          sub: long ? 'Pit / slow lap' : o.dl == null ? '' : `<span class="${o.dl <= 0 ? 'trend-up' : 'trend-down'}">${shortDelta(o.dl)}</span> vs stint average`, tone: long ? 'warn' : '' };
      }
      case 'ahead': return rival(m.order[m.order.indexOf(U) - 1], 'ahead');
      case 'behind': return rival(m.order[m.order.indexOf(U) + 1], 'behind');
      case 'stint': {
        const left = o.maxStint - o.onStint;
        return { label: 'Stint time', detail: o.driver ? esc(o.driver) : '', value: mmss(o.onStint),
          sub: left >= 0 ? `${dur(left)} left of ${dur(o.maxStint)}` : `<span class="warn">${dur(-left)} over the ${dur(o.maxStint)} max</span>`, tone: left < 10 * 60000 ? 'warn' : '' };
      }
      case 'race':
        return { label: 'Race time', detail: '', value: raceTime(m.now, m.R), sub: `${dur(Math.max(0, m.R.end - m.now))} to go` };
    }
    return { label: '', value: '', sub: '' };
  }

  // Draws one stat filling el, the number as large as the box allows.
  function statView(el, m, which) {
    const s = stat(m, which);
    const sub = [s.detail, s.sub].filter(Boolean).join(' · ');
    el.innerHTML = `<div class="sf ${s.tone || ''}"><div class="sf-label"><span>${s.label}</span></div><div class="sf-value"><span>${s.value}</span></div><div class="sf-sub">${sub || '&nbsp;'}</div></div>`;
    fitText(el.querySelector('.sf-label'), 0.92, 0.78);
    fitText(el.querySelector('.sf-value'), 0.96, 0.98);
  }
  // Largest font that keeps box.firstChild inside the box (width share w, height share h).
  function fitText(box, w, h) {
    const span = box.firstChild;
    span.style.fontSize = '100px';
    const k = Math.min(box.clientWidth * w / span.offsetWidth, box.clientHeight * h / span.offsetHeight);
    span.style.fontSize = Math.max(20, 100 * k) + 'px';
  }

  // ---------- TV overview ----------
  function overview(el, m, clock) {
    const { U } = m;
    if (!U) { el.innerHTML = `<div class="tv-empty">Pick our kart (top bar).</div>`; return; }
    const pos = stat(m, 'position'), last = stat(m, 'lastlap'), stint = stat(m, 'stint'), race = stat(m, 'race');
    const ahead = stat(m, 'ahead'), behind = stat(m, 'behind');
    const alert = m.alerts[0];
    const lbl = (s) => [s.label, s.detail].filter(Boolean).join(' · ');
    const side = (s) => `<div class="tv-side"><div class="tv-k">${lbl(s)}</div><div class="tv-big">${s.value}</div><div class="tv-sub">${s.sub}</div></div>`;
    el.innerHTML = `<div class="tv-ov">
      <div class="tv-top">
        <div><div class="tv-k">${lbl(pos)}</div><div class="tv-huge">${pos.value}<span class="of">/${m.K.length}</span></div><div class="tv-sub">${pos.sub}${inPits(U) ? ` · <b class="warn">in pits ${mmss(U.where.since)}</b>` : ''}</div></div>
        <div class="tv-ring"></div>
        <div class="r"><div class="tv-k">${race.label}</div><div class="tv-huge">${race.value}</div><div class="tv-sub">${race.sub} · ${clockOf(m.now)}</div></div>
      </div>
      <div class="tv-mid">${side(ahead)}${side(behind)}</div>
      <div class="tv-bottom">
        <div class="${last.tone || ''}"><div class="tv-k">${lbl(last)}</div><div class="tv-big">${last.value}</div><div class="tv-sub">${last.sub}</div></div>
        <div class="${stint.tone || ''}"><div class="tv-k">${lbl(stint)}</div><div class="tv-big">${stint.value}</div><div class="tv-sub">${stint.sub}</div></div>
        <div class="tv-alert ${alert?.kind || ''}"><div class="tv-k">${alert ? (alert.now ? 'Now' : clockOf(alert.t)) : 'Alerts'}</div><div>${alert ? esc(alert.text) : 'Nothing yet.'}</div></div>
      </div></div>`;
    ring(el.querySelector('.tv-ring'), m, { size: 240, compact: true, key: 'tv-overview', clock });
  }

  return { build, fitText, kpis, rivals, ring, neighbours, gapChart, alerts, timeline, drivers, conditions, stat, statView, overview, clockOf, raceTime, dur, mmss, inPits };
})();
