// TV page (/tv): a digital pit board on a tablet or screen the manager shows to the driver.
// Overview, or one number filling the screen.
// URL parameters (kept in the address bar so each board can be bookmarked):
//   view    overview | position | lastlap | ahead | behind | stint | race | track
//   kart    our kart number (default: the one set in Race strategy)
//   session Speedhive session id (default: the one last opened on the live timing page)
//   theme   day | night | auto (auto = night from 18:00 to 06:00)
// Keys: 1–8 pick a view, ← → previous / next, N day / night, F full screen. Swipe left / right on a tablet.
(() => {
  const VIEWS = [
    ['overview', 'Overview'], ['position', 'Position'], ['lastlap', 'Last lap'], ['ahead', 'Gap ahead'],
    ['behind', 'Gap behind'], ['stint', 'Stint'], ['race', 'Race time'], ['track', 'On track'],
  ];
  const TITLES = Object.fromEntries(VIEWS);
  const q = new URLSearchParams(location.search);
  const st = {
    view: TITLES[q.get('view')] ? q.get('view') : 'overview',
    our: q.get('kart') || localGet('lt.ourKart') || null,
    id: q.get('session') || localGet('lt.session') || null,
    theme: ['day', 'night', 'auto'].includes(q.get('theme')) ? q.get('theme') : localGet('tv.theme') || 'auto',
    sessions: [], data: null, model: null, strategy: null, skews: [], slots: new Map(),
  };

  // ---------- data ----------
  async function loadSessions() {
    st.sessions = await api('/api/sessions').catch(() => []);
    if (!st.sessions.find((s) => s.id === st.id)) st.id = (st.sessions.find((s) => s.status === 'live') || st.sessions[0])?.id || null;
    const sel = $('#tvSession');
    sel.hidden = st.sessions.length < 2;
    sel.innerHTML = st.sessions.map((s) => `<option value="${esc(s.id)}"${s.id === st.id ? ' selected' : ''}>${esc(s.meta?.title || s.id)}</option>`).join('');
    await loadData(true);
  }
  async function loadData(force) {
    if (!st.id) { st.data = null; return render(); }
    const v = !force && st.data && st.data.id === st.id ? `?v=${st.data.version}` : '';
    const d = await api(`/api/sessions/${encodeURIComponent(st.id)}${v}`).catch(() => null);
    if (!d) return;
    st.data = d;
    st.model = buildModel(d);
    if (d.updatedAt) { st.skews.push(Date.now() - Date.parse(d.updatedAt)); if (st.skews.length > 30) st.skews.shift(); }
    render();
  }
  async function loadStrategy() {
    st.strategy = await api('/api/strategy').catch(() => null);
    render();
  }
  function connectStream() {
    const es = new EventSource('/api/stream');
    es.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id === st.id && (!st.data || m.version !== st.data.version)) loadData(); };
    es.addEventListener('strategy', loadStrategy);
    es.onerror = () => { es.close(); setTimeout(connectStream, 3000); };
  }
  // The server's clock, so positions line up with Speedhive's crossing times.
  function clockNow() {
    const d = st.data;
    if (!d) return Date.now();
    if (d.status !== 'live' && d.status !== 'starting') return Date.parse(d.updatedAt) || Date.now();
    return Date.now() - (st.skews.length ? Math.min(...st.skews) : 0);
  }

  // ---------- theme ----------
  function applyTheme() {
    const h = new Date().getHours();
    const night = st.theme === 'night' || (st.theme === 'auto' && (h >= 18 || h < 6));
    document.documentElement.dataset.theme = night ? 'night' : 'light';
    document.querySelectorAll('#tvTheme button').forEach((b) => b.classList.toggle('active', b.dataset.theme === st.theme));
  }

  function syncUrl() {
    const p = new URLSearchParams({ view: st.view });
    if (st.our) p.set('kart', st.our);
    if (st.id) p.set('session', st.id);
    if (st.theme !== 'auto') p.set('theme', st.theme);
    history.replaceState(null, '', `/tv?${p}`);
    document.title = `${TITLES[st.view]} · Pit board`;
  }

  // ---------- render ----------
  function render() {
    applyTheme();
    $('#tvViews').innerHTML = VIEWS.map(([v, t], i) => `<button type="button" data-view="${v}" class="${v === st.view ? 'active' : ''}" title="Key ${i + 1}">${t}</button>`).join('');
    syncUrl();
    const main = $('#tvMain');
    if (!st.data || !st.model) {
      main.innerHTML = `<div class="tv-empty">${st.id ? 'Loading…' : 'No live timing session yet. Start one on the <a href="/timing.html">live timing page</a>.'}</div>`;
      return;
    }
    const teamNo = String(st.strategy?.state?.cfg?.teamNo || '').trim();
    if (!st.our && teamNo && st.model.byNo[teamNo]) st.our = teamNo;
    const kartSel = $('#tvKart');
    const html = `<option value="">Pick…</option>` + [...st.model.comps].sort((a, b) => (+a.no || 0) - (+b.no || 0))
      .map((c) => `<option value="${esc(c.no)}"${c.no === st.our ? ' selected' : ''}>#${esc(c.no)} ${esc(c.team)}</option>`).join('');
    if (kartSel.dataset.html !== html) { kartSel.innerHTML = html; kartSel.dataset.html = html; }

    const m = PV.build({ data: st.data, model: st.model, our: st.our, strategy: st.strategy, now: clockNow(), slots: st.slots });
    main.className = `tv-main v-${st.view}`;
    if (st.view === 'overview') PV.overview(main, m, clockNow);
    else if (st.view === 'track') {
      main.innerHTML = `<div class="sf"><div class="sf-label"><span>On track</span></div><div class="sf-value"></div></div>`;
      PV.fitText(main.querySelector('.sf-label'), 0.92, 0.78);
      const box = main.querySelector('.sf-value'), size = Math.min(box.clientWidth, box.clientHeight);
      box.innerHTML = `<div class="tv-track" style="width:${size}px;height:${size}px"></div>`;
      PV.ring(box.firstChild, m, { size: 360, key: 'tv-track', clock: clockNow });
    } else PV.statView(main, m, st.view);
  }

  // Times tick every second; the ring animates on its own.
  setInterval(() => { if (st.data && st.model && st.view !== 'track') render(); }, 1000);
  setInterval(applyTheme, 60000);

  // ---------- controls ----------
  function setView(v) { st.view = v; render(); }
  function move(d) { const i = VIEWS.findIndex(([v]) => v === st.view); setView(VIEWS[(i + d + VIEWS.length) % VIEWS.length][0]); }
  $('#tvViews').addEventListener('click', (e) => { const b = e.target.closest('button[data-view]'); if (b) setView(b.dataset.view); });
  $('#tvKart').addEventListener('change', (e) => { st.our = e.target.value || null; localSet('lt.ourKart', st.our || ''); render(); });
  $('#tvSession').addEventListener('change', (e) => { st.id = e.target.value; localSet('lt.session', st.id); st.data = null; loadData(true); });
  $('#tvTheme').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-theme]'); if (!b) return;
    st.theme = b.dataset.theme; localSet('tv.theme', st.theme); render();
  });
  const toggleFull = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {});
  $('#tvFull').addEventListener('click', toggleFull);
  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea, select')) return;
    if (/^[1-9]$/.test(e.key) && VIEWS[+e.key - 1]) setView(VIEWS[+e.key - 1][0]);
    else if (e.key === 'ArrowRight') move(1);
    else if (e.key === 'ArrowLeft') move(-1);
    else if (e.key === 'n' || e.key === 'N') {
      st.theme = document.documentElement.dataset.theme === 'night' ? 'day' : 'night'; localSet('tv.theme', st.theme); render();
    } else if (e.key === 'f' || e.key === 'F') toggleFull();
  });
  // Swipe left / right on the screen to change view.
  let touch = null;
  $('#tvMain').addEventListener('touchstart', (e) => { const t = e.touches[0]; touch = { x: t.clientX, y: t.clientY }; }, { passive: true });
  $('#tvMain').addEventListener('touchend', (e) => {
    if (!touch) return;
    const t = e.changedTouches[0], dx = t.clientX - touch.x, dy = t.clientY - touch.y;
    touch = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > 2 * Math.abs(dy)) move(dx < 0 ? 1 : -1);
  });
  // The control bar hides after a few seconds, so the view has the whole screen.
  let idle;
  const wake = () => { document.body.classList.remove('idle'); clearTimeout(idle); idle = setTimeout(() => document.body.classList.add('idle'), 4000); };
  ['mousemove', 'keydown', 'touchstart'].forEach((ev) => addEventListener(ev, wake, { passive: true }));
  wake();
  let rt;
  addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(render, 150); });
  document.addEventListener('fullscreenchange', () => setTimeout(render, 150));

  applyTheme();
  loadSessions().then(connectStream);
  loadStrategy();
  setInterval(() => loadData(), 5000); // safety net if the event stream drops
  setInterval(loadStrategy, 30000);
})();
