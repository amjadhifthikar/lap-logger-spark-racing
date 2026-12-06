// Automatic race control: works out Green flag, Pit in, Pit out, red flags and the chequered flag
// for our kart from the Speedhive lap log, and writes them into the strategy state exactly as the
// Race day buttons would. If live timing looks unreliable it pauses and the buttons take over.
//
// Pit times are estimated from line crossings: pit-in is when the kart would next have crossed the
// line, pit-out is the crossing that ends the long lap. Each can be off by up to about one lap.

const PIT_LOST_MS = 120_000; // a lap at least this much slower than usual is a pit stop
const OVERDUE_MS = 75_000;   // no crossing for a typical lap plus this long: the kart has pitted
const STALE_MS = 45_000;     // no Speedhive update for this long during the race: feed is down
const FINISH_FLAGS = /finish|chequer|checker/;

const uid = () => Math.random().toString(36).slice(2, 10);
const clone = (v) => JSON.parse(JSON.stringify(v));
const median = (a) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const clock = (ms) => new Date(ms).toTimeString().slice(0, 8);

function phase(r) {
  if (!r.startAt || !r.stints.length) return 'pre';
  if (r.done) return 'done';
  return r.stints[r.stints.length - 1].in == null ? 'drive' : 'pits';
}
const curStint = (r) => r.stints[r.stints.length - 1];
const redActive = (r) => r.red.length > 0 && r.red[r.red.length - 1].e == null;
function redOverlap(r, a, b) {
  let t = 0;
  for (const x of r.red) t += Math.max(0, Math.min(b, x.e ?? b) - Math.max(a, x.s));
  return t;
}

// Median of the kart's clean laps; before there are enough, the planned driver's lap or 90 s.
function typicalLap(laps, S, driverId) {
  const t = laps.filter((l) => l.ms != null).map((l) => l.ms);
  if (t.length >= 3) {
    const m = median(t);
    return median(t.filter((x) => x <= m * 1.25));
  }
  const d = S.drivers.find((x) => x.id === driverId);
  const l = parseFloat(d && d.lap);
  return l > 0 ? l * 1000 : 90_000;
}

function setHealth(a, health, why) {
  a.health = health;
  a.why = why || '';
}

function startRace(S, start) {
  const r = S.race, f = S.plan[0] || { len: +S.cfg.target, flex: false };
  const d = f.d || (S.drivers[0] && S.drivers[0].id) || '';
  r.startAt = start;
  r.baseline = clone(S.plan);
  r.stints = [{ id: uid(), d, kart: '', rating: '', out: start, in: null, planLen: +f.len, flex: !!f.flex, autoDriver: true, src: { out: 'auto' } }];
  r.next = clone(S.plan.slice(1));
  r.red = [];
  r.done = false;
}

function pitIn(r, at, provisional) {
  const cur = curStint(r);
  cur.in = Math.max(at, cur.out + 1000);
  cur.src = Object.assign({}, cur.src, { in: provisional ? 'auto?' : 'auto' });
}

function pitOut(S, at) {
  const r = S.race, cur = curStint(r);
  if (cur.src && cur.src.in === 'auto?') cur.src.in = 'auto';
  const nx = r.next.shift() || { len: +S.cfg.target, flex: false };
  // The planned driver, unless that would be back-to-back (an 8-lap penalty).
  const d = nx.d && nx.d !== cur.d ? nx.d : ((S.drivers.find((x) => x.id !== cur.d) || {}).id || nx.d || '');
  r.stints.push({ id: uid(), d, kart: '', rating: '', out: at, in: null, planLen: +nx.len, flex: !!nx.flex, autoDriver: !nx.picked, src: { out: 'auto' } });
}

function finish(r, at) {
  const cur = curStint(r);
  if (cur.in == null) { cur.in = at; cur.src = Object.assign({}, cur.src, { in: 'auto' }); }
  if (redActive(r)) r.red[r.red.length - 1].e = at;
  r.done = true;
}

// Updates S (the strategy state) from tracker t. Returns true if anything changed.
function step(S, t, now = Date.now()) {
  if (!S || !S.cfg || !S.race) return false;
  const r = S.race, cfg = S.cfg;
  const before = JSON.stringify(r);
  const a = r.auto = r.auto || { cursor: null, health: '', why: '', note: '', gapFrom: null };

  const no = String(cfg.teamNo || '').trim();
  const c = no && t && t.state.competitors[no];
  // Under a red flag nobody crosses the line, so a quiet feed is expected then.
  const redNow = t && t.state.meta && t.state.meta.flag === 'red';
  if (cfg.auto === false || !cfg.sh) setHealth(a, 'off');
  else if (r.done) setHealth(a, 'ok');
  else if (!t) setHealth(a, 'down', 'The linked Speedhive session isn’t being logged');
  else if (!no) setHealth(a, 'nokart', 'Enter our kart number in Setup');
  else if (t.state.status !== 'live') setHealth(a, 'down', `Speedhive logging is ${t.state.status === 'starting' ? 'connecting' : t.state.status}`);
  else if (r.startAt && !redNow && now - Date.parse(t.state.updatedAt) > STALE_MS) setHealth(a, 'down', `No update from Speedhive for ${Math.round((now - Date.parse(t.state.updatedAt)) / 1000)} s`);
  else if (!c) setHealth(a, 'nokart', `Kart ${no} isn’t on the Speedhive timing table`);
  else setHealth(a, 'ok');

  if (a.health !== 'ok' || r.done) {
    if (a.health !== 'off' && r.startAt && !r.done && a.gapFrom == null) a.gapFrom = now;
    return JSON.stringify(r) !== before;
  }

  const flag = String((t.state.meta && t.state.meta.flag) || '');
  const laps = [...c.laps].sort((x, y) => x.lap - y.lap);
  // First run: if the race is already under way (started by hand), only look at laps from now on.
  if (a.cursor == null) a.cursor = r.startAt ? c.lapCount : 0;

  // Back from a feed outage: laps we couldn't time aren't guessed at.
  let gapLaps = false;
  const fresh = laps.filter((l) => l.lap > a.cursor);
  if (a.gapFrom != null) {
    if (fresh.some((l) => l.ms == null)) gapLaps = true;
    if (gapLaps) a.note = `Live timing was down from ${clock(a.gapFrom)} to ${clock(now)}. Check the stint log for a stop that wasn’t picked up.`;
    a.gapFrom = null;
  }

  // Red flag follows Speedhive's flag; only red periods we started are ended automatically.
  if (r.startAt) {
    if (flag === 'red' && !redActive(r)) r.red.push({ s: now, e: null, auto: true });
    else if (flag !== 'red' && redActive(r) && r.red[r.red.length - 1].auto) r.red[r.red.length - 1].e = now;
  }

  for (const l of fresh) {
    a.cursor = l.lap;
    if (l.ms == null) continue; // not captured: nothing reliable to go on
    const at = Date.parse(l.at), ph = phase(r);
    const med = typicalLap(laps.filter((x) => x.lap <= l.lap), S, ph === 'pre' ? (S.plan[0] || {}).d : curStint(r).d);
    const lapStart = at - l.ms;

    if (ph === 'pre') {
      if (FINISH_FLAGS.test(flag)) continue; // an old session, not our race starting
      if (l.lap > 1) {
        startRace(S, lapStart - (l.lap - 1) * med);
        a.note = `Logging started after the green flag, so the start time (${clock(r.startAt)}) is estimated. Correct stint 1’s out time in the stint log if you know it.`;
      } else startRace(S, lapStart);
    } else if (ph === 'drive') {
      // A long lap with no red flag in it is a stop the live check below didn't catch (e.g. a short outage).
      if (l.ms - med >= PIT_LOST_MS && !redOverlap(r, lapStart, at) && lapStart + med > curStint(r).out) {
        pitIn(r, lapStart + med, false);
        pitOut(S, at);
      }
    } else if (ph === 'pits') {
      const cur = curStint(r), provisional = cur.src && cur.src.in === 'auto?';
      if (l.ms - med >= PIT_LOST_MS || (!provisional && at - cur.in >= (+cfg.minPit || 4) * 60_000)) pitOut(S, at);
      else if (provisional) { cur.in = null; delete cur.src.in; } // just a slow lap
      else a.note = `Kart ${no} crossed the line at ${clock(at)} on a normal lap after Pit in. If it’s back on track, press Pit out and correct the time.`;
    }
    if (r.startAt && !r.done && FINISH_FLAGS.test(flag) && phase(r) === 'drive' && at > curStint(r).out) finish(r, at);
  }

  // Live pit-in: no crossing for well over a lap (red-flag time doesn't count).
  if (phase(r) === 'drive' && !redActive(r)) {
    const cur = curStint(r);
    const crossings = laps.map((l) => Date.parse(l.at)).filter((x) => x > cur.out);
    const last = Math.max(cur.out, ...crossings);
    const med = typicalLap(laps, S, cur.d);
    if (now - last - redOverlap(r, last, now) > med + OVERDUE_MS) pitIn(r, last + med, true);
  }

  return JSON.stringify(r) !== before;
}

module.exports = { step, PIT_LOST_MS, OVERDUE_MS, STALE_MS };
