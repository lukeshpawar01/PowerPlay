/* Powerplay dashboard frontend.
   Filters (dates, region, RSM, ASM, state, distributor) are sent to the backend, which returns
   the filtered aggregates; every chart is redrawn from that answer. */
(function () {
  const fmt0 = d3.format(',');
  const fmt = (v) => (v == null ? '—' : fmt0(v));
  const pct = (v) => (v == null ? '—' : d3.format('.0%')(v));
  const dec = (v) => (v == null ? '—' : d3.format('.1f')(v));
  const dayFmt = d3.utcFormat('%d %b');
  const parse = d3.utcParse('%Y-%m-%d');
  const day = (s) => (s ? dayFmt(parse(s)) : '—');
  const txt = (v) => (v == null ? '—' : String(v));
  const C = { s1: 'var(--s1)', s2: 'var(--s2)', s3: 'var(--s3)', s4: 'var(--s4)', good: 'var(--good)', warn: 'var(--warn)', bad: 'var(--bad)', muted: 'var(--muted)' };
  const SERIES = [C.s1, C.s2, C.s3, C.s4];
  const FORMATS = { pct, dec, day, txt, num: fmt };
  const API = window.API_BASE || '';

  let DATA = null, OPT = null, ctrl = null;
  const F = { start: '', end: '', region: [], rsm: [], asm: [], state: [], distributor: [] };

  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const addDays = (s, n) => { const d = parse(s); d.setUTCDate(d.getUTCDate() + n); return d3.utcFormat('%Y-%m-%d')(d); };
  const toggle = (arr, v) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);

  // ================================================================ filters
  const PRESETS = {
    all: () => ['', ''],
    w1: () => ['2026-12-02', '2026-12-08'],
    w2: () => ['2026-12-09', '2026-12-13'],
    w3: () => ['2026-12-14', '2026-12-20'],
    w4: () => ['2026-12-21', '2026-12-27'],
    last7: () => [addDays(OPT.reg_date_max, -6), OPT.reg_date_max],
    branding: () => ['2026-12-08', '2026-12-18'],
  };

  function presetFor(start, end) {
    for (const [k, fn] of Object.entries(PRESETS)) { const [s, e] = fn(); if (s === start && e === end) return k; }
    return 'custom';
  }

  // territory helpers
  const rsmOfState = (s) => (OPT.states.find((x) => x.state === s) || {}).rsm;
  const regionOf = (s) => (OPT.states.find((x) => x.state === s) || {}).region || 'Other';
  // distributors chosen in the filter -> their states / ASMs / RSMs (null = no distributor chosen)
  const selDists = () => (F.distributor.length ? OPT.distributors.filter((d) => F.distributor.includes(d.distributor)) : null);
  const distStates = () => { const s = selDists(); return s && new Set(s.flatMap((d) => d.states)); };
  const distAsms = () => { const s = selDists(); const a = s && s.flatMap((d) => d.asms); return a && a.length ? new Set(a) : null; };
  const distRsms = () => { const s = selDists(); return s && new Set(s.flatMap((d) => d.rsms)); };
  function distItems() {
    return OPT.distributors
      .filter((d) => !F.rsm.length || d.rsms.some((r) => F.rsm.includes(r)))
      .filter((d) => !F.region.length || d.states.some((s) => F.region.includes(regionOf(s))))
      .filter((d) => !F.state.length || d.states.some((s) => F.state.includes(s)))
      .filter((d) => !F.asm.length || !d.asms.length || d.asms.some((a) => F.asm.includes(a)))
      .map((d) => ({ value: d.distributor, label: d.distributor,
        sub: d.distributor === 'Unassigned' ? 'no store or state link' : (d.home_states.length ? d.home_states : d.states).join(', ') }));
  }
  function asmItems() {
    const da = distAsms();
    return OPT.asms
      .filter((a) => !da || da.has(a.asm))
      .filter((a) => !F.rsm.length || F.rsm.includes(a.rsm))
      .filter((a) => !F.region.length || F.region.includes(regionOf(a.state)))
      .filter((a) => !F.state.length || F.state.includes(a.state))
      .map((a) => ({ value: a.asm, label: a.asm, sub: a.state === 'Unknown' ? a.rsm : `${a.rsm} · ${a.state}` }));
  }
  function stateItems() {
    const ds = distStates();
    return OPT.states
      .filter((s) => !ds || ds.has(s.state))
      .filter((s) => !F.rsm.length || F.rsm.includes(s.rsm))
      .filter((s) => !F.region.length || F.region.includes(s.region))
      .map((s) => ({ value: s.state, label: s.state, sub: s.rsm }));
  }
  const rsmItems = () => OPT.rsms.filter((r) => { const dr = distRsms(); return !dr || dr.has(r); }).map((r) => ({ value: r, label: r, sub: OPT.states.filter((s) => s.rsm === r).length + ' states' }));
  const regionItems = () => OPT.regions.map((r) => ({ value: r, label: r, sub: OPT.states.filter((s) => s.region === r).length + ' states' }));
  const ITEMS = { region: regionItems, rsm: rsmItems, asm: asmItems, state: stateItems, distributor: distItems };

  // ----- multi-select dropdown -----
  const MS = {};
  function makeMS(box) {
    const name = box.dataset.name;
    const btn = el('button', 'pp-ms-btn'); btn.type = 'button'; btn.setAttribute('aria-haspopup', 'listbox');
    const panel = el('div', 'pp-ms-panel'); panel.hidden = true;
    const search = box.dataset.search ? el('input', 'pp-input') : null;
    if (search) { search.type = 'search'; search.placeholder = 'Search…'; panel.append(search); }
    const list = el('div', 'pp-ms-list');
    const foot = el('div', 'pp-ms-foot');
    const clear = el('button', 'pp-link', 'Clear'); clear.type = 'button';
    const done = el('button', 'pp-link', 'Done'); done.type = 'button';
    foot.append(clear, done); panel.append(list, foot); box.append(btn, panel);

    function drawList() {
      const q = search ? search.value.trim().toLowerCase() : '';
      const items = ITEMS[name]().filter((i) => !q || i.label.toLowerCase().includes(q) || (i.sub || '').toLowerCase().includes(q));
      list.replaceChildren(...items.map((i) => {
        const lab = el('label'); const cb = el('input'); cb.type = 'checkbox'; cb.checked = F[name].includes(i.value);
        cb.addEventListener('change', () => { F[name] = toggle(F[name], i.value); changed(); });
        lab.append(cb, el('span', null, i.label)); if (i.sub) lab.append(el('small', null, i.sub));
        return lab;
      }));
      if (!items.length) list.append(el('div', 'pp-empty', 'No matches'));
    }
    function sync() {
      const sel = F[name];
      btn.textContent = !sel.length ? box.dataset.all : sel.length === 1 ? sel[0] : `${sel.length} selected`;
      btn.classList.toggle('on', sel.length > 0);
      if (!panel.hidden) drawList();
    }
    btn.addEventListener('click', () => {
      const open = panel.hidden;
      Object.values(MS).forEach((m) => m.close());
      if (open) { panel.hidden = false; btn.setAttribute('aria-expanded', 'true'); drawList(); if (search) search.focus(); }
    });
    if (search) search.addEventListener('input', drawList);
    clear.addEventListener('click', () => { F[name] = []; changed(); });
    done.addEventListener('click', () => MS[name].close());
    MS[name] = { sync, close() { panel.hidden = true; btn.setAttribute('aria-expanded', 'false'); if (search) search.value = ''; }, box };
  }
  document.addEventListener('click', (e) => { Object.values(MS).forEach((m) => { if (!m.box.contains(e.target)) m.close(); }); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') Object.values(MS).forEach((m) => m.close()); });

  // drop selections that the other filters made impossible (e.g. an ASM outside the chosen RSM)
  function prune() {
    const asms = new Set(asmItems().map((i) => i.value));
    F.asm = F.asm.filter((a) => asms.has(a));
    const states = new Set(stateItems().map((i) => i.value));
    F.state = F.state.filter((s) => states.has(s));
    const rsms = new Set(rsmItems().map((i) => i.value));
    F.rsm = F.rsm.filter((r) => rsms.has(r));
    const dists = new Set(distItems().map((i) => i.value));
    F.distributor = F.distributor.filter((d) => dists.has(d));
  }

  function syncControls() {
    $('f-preset').value = presetFor(F.start, F.end);
    $('f-start').value = F.start || ''; $('f-end').value = F.end || '';
    Object.values(MS).forEach((m) => m.sync());
    drawChips();
  }

  function drawChips() {
    const chips = [];
    const chip = (label, onRemove) => { const c = el('span', 'pp-chip', label); const x = el('button', null, '×'); x.type = 'button'; x.setAttribute('aria-label', 'Remove ' + label); x.addEventListener('click', onRemove); c.append(x); chips.push(c); };
    if (F.start || F.end) chip(`Dates: ${F.start ? day(F.start) : 'start'} – ${F.end ? day(F.end) : 'end'}`, () => { F.start = F.end = ''; changed(); });
    F.region.forEach((v) => chip('Region: ' + v, () => { F.region = F.region.filter((x) => x !== v); changed(); }));
    F.rsm.forEach((v) => chip('RSM: ' + v, () => { F.rsm = F.rsm.filter((x) => x !== v); changed(); }));
    F.asm.forEach((v) => chip('ASM: ' + v, () => { F.asm = F.asm.filter((x) => x !== v); changed(); }));
    F.state.forEach((v) => chip('State: ' + v, () => { F.state = F.state.filter((x) => x !== v); changed(); }));
    F.distributor.forEach((v) => chip('Distributor: ' + v, () => { F.distributor = F.distributor.filter((x) => x !== v); changed(); }));
    $('f-chips').replaceChildren(...chips);
    // 14-20 Dec come from the Jio / pending lists: approved and pending customers only
    const pd = OPT.partial_days || [], note = $('f-partial');
    const hit = pd.filter((d) => (!F.start || d >= F.start) && (!F.end || d <= F.end));
    note.hidden = !hit.length;
    if (hit.length) note.textContent = `${day(hit[0])} – ${day(hit[hit.length - 1])}: partial data. Only approved and pending customers (one row each, from the Jio and pending lists in “Powerplay data.xlsx”); rejected and incomplete entries and SKU counts are missing, so completion and approval rates for those days are too high.`;
  }

  function query() {
    const p = new URLSearchParams();
    if (F.start) p.set('start', F.start);
    if (F.end) p.set('end', F.end);
    for (const k of ['region', 'rsm', 'asm', 'state', 'distributor']) if (F[k].length) p.set(k, F[k].join(','));
    return p.toString();
  }

  let debounce;
  function changed() {
    prune();
    syncControls();
    const q = query();
    history.replaceState(null, '', (q ? '?' + q : location.pathname) + location.hash);
    clearTimeout(debounce);
    debounce = setTimeout(load, 200);
  }

  function initFilters() {
    const p = new URLSearchParams(location.search);
    F.start = p.get('start') || ''; F.end = p.get('end') || '';
    for (const k of ['region', 'rsm', 'asm', 'state', 'distributor']) F[k] = (p.get(k) || '').split(',').filter(Boolean);

    for (const id of ['f-start', 'f-end']) { $(id).min = OPT.date_min; $(id).max = OPT.date_max; }
    $('f-preset').addEventListener('change', (e) => {
      if (e.target.value === 'custom') { $('f-start').focus(); return; }
      [F.start, F.end] = PRESETS[e.target.value](); changed();
    });
    $('f-start').addEventListener('change', (e) => { F.start = e.target.value; if (F.end && F.start > F.end) F.end = F.start; changed(); });
    $('f-end').addEventListener('change', (e) => { F.end = e.target.value; if (F.start && F.end < F.start) F.start = F.end; changed(); });
    document.querySelectorAll('.pp-ms').forEach(makeMS);
    $('f-reset').addEventListener('click', () => { Object.assign(F, { start: '', end: '', region: [], rsm: [], asm: [], state: [], distributor: [] }); changed(); });
    prune();
    syncControls();
  }

  // ================================================================ drawing helpers
  function tip(box) {
    const t = el('div', 'pp-tip'); box.append(t);
    return {
      show(ev, title, lines) {
        t.replaceChildren(el('b', null, title), ...lines.map((l) => el('div', null, l)));
        t.style.opacity = 1;
        const r = box.getBoundingClientRect();
        let x = ev.clientX - r.left + 12;
        const y = ev.clientY - r.top + 12;
        if (x + t.offsetWidth > box.clientWidth) x = Math.max(0, ev.clientX - r.left - t.offsetWidth - 12);
        t.style.left = x + 'px'; t.style.top = y + 'px';
      },
      hide() { t.style.opacity = 0; }
    };
  }
  function empty(box, msg) { box.replaceChildren(el('div', 'pp-empty', msg || 'No data for these filters.')); }
  function barPath(x0, w, yTop, yBase) {
    const h = yBase - yTop, r = Math.max(0, Math.min(4, w / 2, h));
    return `M${x0},${yBase}V${yTop + r}Q${x0},${yTop} ${x0 + r},${yTop}H${x0 + w - r}Q${x0 + w},${yTop} ${x0 + w},${yTop + r}V${yBase}Z`;
  }
  const pickDay = (d) => { if (F.start === d && F.end === d) { F.start = F.end = ''; } else { F.start = F.end = d; } changed(); };

  // ================================================================ sections
  function fillValues() {
    document.querySelectorAll('[data-k]').forEach((n) => { n.textContent = FORMATS[n.dataset.f || 'num'](DATA.kpis[n.dataset.k]); });
    document.querySelectorAll('[data-r]').forEach((n) => { n.textContent = FORMATS[n.dataset.f || 'num'](DATA.rates[n.dataset.r]); });
    if (DATA.loaded_at) $('loaded-at').textContent = 'data loaded ' + DATA.loaded_at;
  }

  function drawTarget() {
    const t = DATA.retailer_target; if (!t) return;
    const set = (id, v) => { $(id).textContent = v; };
    set('ov-t-target', fmt(t.delivered_not_activated)); set('ov-t-drate', pct(t.delivered_rate));
    set('ov-t-not', fmt(t.not_activated)); set('ov-t-kits', fmt(t.kits)); set('ov-t-rate', pct(t.rate));
    set('ov-t-way', fmt(t.na_on_way)); set('ov-t-transit', fmt(t.na_in_transit)); set('ov-t-out', fmt(t.na_out));
    set('ov-t-rto', fmt(t.na_rto));
    const bars = (box, items, label, attrs) => {
      const max = d3.max(items, (x) => x.target) || 1;
      if (!items.length) { $(box).replaceChildren(el('p', 'pp-empty', 'No retailers to call for these filters.')); return; }
      $(box).replaceChildren(...items.map((x) => {
        const a = el('a', 'pp-hub pp-tbar'); a.href = '#activation';
        Object.assign(a.dataset, { goto: 'ra-list', raAct: 'Not activated', raKit: 'delivered' }, attrs(x));
        a.title = `${x[label]}: ${fmt(x.target)} retailers got the kit and are not activated — click to open the list`;
        const bar = el('div', 'pp-stack'); const seg = el('div'); seg.style.width = `${(x.target / max) * 100}%`; seg.style.background = 'var(--bad)';
        bar.append(seg);
        a.append(el('span', 'pp-tname', x[label]), bar, el('span', 'pp-num', fmt(x.target)));
        return a;
      }));
    };
    bars('ov-t-states', t.states, 'state', (x) => ({ state: x.state }));
    bars('ov-t-hubs', t.hubs, 'hub', (x) => ({ hub: x.hub }));
  }

  function drawFunnel() {
    const box = $('funnel'), k = DATA.kpis;
    if (!k.registrations) return empty(box, 'No registrations for these filters.');
    const steps = [['Registered', k.registrations, C.s1], ['Bill uploaded', k.completed, C.s1], ['Approved', k.approved, C.good]];
    box.replaceChildren();
    for (const [label, v, color] of steps) {
      const row = el('div', 'pp-frow');
      const bar = el('div', 'pp-fbar', fmt(v));
      bar.style.width = (100 * v / k.registrations) + '%'; bar.style.background = color;
      row.append(el('div', null, label), bar); box.append(row);
    }
    box.append(el('p', 'pp-sub', `Lost along the way: ${fmt(k.not_completed)} never uploaded a bill, ${fmt(k.pending)} are still pending and ${fmt(k.rejected)} were rejected.`));
  }

  function vbars(box, data, xKey, yKey, xLabel, tipFn, opts = {}) {
    if (!data.length) return empty(box);
    box.replaceChildren();
    const W = box.clientWidth || 320, H = 200, m = { t: 18, r: 4, b: 26, l: 40 };
    const x = d3.scaleBand().domain(data.map((d) => d[xKey])).range([m.l, W - m.r]).padding(0.25);
    const y = d3.scaleLinear().domain([0, d3.max(data, (d) => d[yKey]) || 1]).nice().range([H - m.b, m.t]);
    const svg = d3.select(box).append('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('height', H);
    svg.append('g').attr('transform', `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(4).tickSize(-(W - m.l - m.r)).tickFormat(d3.format('~s'))).call((g) => g.select('.domain').remove());
    const every = Math.max(1, Math.ceil(data.length * 46 / (W - m.l)));
    svg.append('g').attr('transform', `translate(0,${H - m.b})`).call(d3.axisBottom(x).tickSize(0).tickPadding(8).tickFormat((d, i) => (i % every ? '' : xLabel(d))));
    const tp = tip(box);
    const bars = svg.append('g').selectAll('path').data(data).join('path')
      .attr('d', (d) => barPath(x(d[xKey]), x.bandwidth(), y(d[yKey]), y(0)))
      .style('fill', C.s1)
      .on('pointermove', (ev, d) => tp.show(ev, ...tipFn(d)))
      .on('pointerleave', () => tp.hide());
    if (opts.onClick) bars.attr('class', 'pp-clickable').on('click', (ev, d) => opts.onClick(d));
    if (opts.labels && x.bandwidth() > 22) svg.append('g').selectAll('text').data(data).join('text')
      .attr('x', (d) => x(d[xKey]) + x.bandwidth() / 2).attr('y', (d) => y(d[yKey]) - 4).attr('text-anchor', 'middle').text((d) => fmt(d[yKey]));
  }

  function drawDaily() {
    const box = $('daily');
    const data = DATA.daily.filter((d) => d.registrations != null);
    if (!data.length) return empty(box, `No registrations in this date range (customer data covers ${day(OPT.reg_date_min)} – ${day(OPT.reg_date_max)}).`);
    box.replaceChildren();
    const keys = [['approved', 'Approved', C.good], ['pending', 'Pending', C.warn], ['rejected', 'Rejected', C.bad], ['not_completed', 'No bill uploaded', C.muted]];
    const W = box.clientWidth || 600, H = 250, m = { t: 10, r: 4, b: 26, l: 40 };
    const x = d3.scaleBand().domain(data.map((d) => d.day)).range([m.l, W - m.r]).padding(0.2);
    const y = d3.scaleLinear().domain([0, d3.max(data, (d) => d.registrations) || 1]).nice().range([H - m.b, m.t]);
    const svg = d3.select(box).append('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('height', H);
    svg.append('g').attr('transform', `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(5).tickSize(-(W - m.l - m.r))).call((g) => g.select('.domain').remove());
    const every = Math.max(1, Math.ceil(data.length * 52 / (W - m.l)));
    svg.append('g').attr('transform', `translate(0,${H - m.b})`).call(d3.axisBottom(x).tickSize(0).tickPadding(8).tickFormat((d, i) => (i % every ? '' : day(d))));
    const stack = d3.stack().keys(keys.map((k) => k[0]))(data);
    stack.forEach((layer, i) => {
      svg.append('g').selectAll('rect').data(layer).join('rect')
        .attr('x', (d) => x(d.data.day)).attr('width', x.bandwidth())
        .attr('y', (d) => y(d[1])).attr('height', (d) => Math.max(0, y(d[0]) - y(d[1]) - (d[1] > d[0] ? 2 : 0)))
        .attr('rx', i === stack.length - 1 ? 3 : 0).style('fill', keys[i][2]);
    });
    const tp = tip(box);
    svg.append('g').selectAll('rect').data(data).join('rect')
      .attr('class', 'pp-clickable')
      .attr('x', (d) => x(d.day) - x.step() * x.padding() / 2).attr('width', x.step()).attr('y', m.t).attr('height', H - m.t - m.b)
      .style('fill', 'transparent')
      .on('pointermove', (ev, d) => tp.show(ev, `${day(d.day)} · ${fmt(d.registrations)} registrations`, [...keys.map((k) => `${k[1]}: ${fmt(d[k[0]])}`), 'Click to filter to this day']))
      .on('pointerleave', () => tp.hide())
      .on('click', (ev, d) => pickDay(d.day));
  }

  const cell = (v, cls) => el('td', cls, v);
  function barCell(v, max, width) {
    const td = el('td'); const b = el('i', 'pp-inbar');
    b.style.width = Math.max(2, width * v / (max || 1)) + 'px'; b.style.background = C.s1;
    td.append(b, fmt(v)); return td;
  }
  function emptyRow(tb, cols) { const tr = el('tr'); const td = el('td', 'pp-empty', 'No data for these filters.'); td.colSpan = cols; tr.append(td); tb.replaceChildren(tr); }

  function drawStates() {
    const tb = $('states');
    if (!DATA.states.length) return emptyRow(tb, 6);
    const max = d3.max(DATA.states, (d) => d.registrations);
    tb.replaceChildren(...DATA.states.map((d) => {
      const tr = el('tr', 'pp-clickable' + (F.state.includes(d.state) ? ' pp-sel' : ''));
      tr.title = 'Click to filter by ' + d.state;
      tr.append(cell(d.state), cell(fmt(d.stores), 'r'), barCell(d.registrations, max, 80), cell(dec(d.regs_per_store), 'r'), cell(pct(d.completion_rate), 'r'), cell(fmt(d.approved), 'r'));
      tr.addEventListener('click', () => { F.state = toggle(F.state, d.state); changed(); });
      return tr;
    }));
  }

  // All-stores table: search, sort and page on the client (the API returns every store for the filters).
  const ST = { q: '', key: 'registrations', asc: false, shown: 100, PAGE: 100, mode: 'all', n: 10, by: 'registrations' };
  const STORE_COLS = ['rank', 'store', 'city', 'state', 'registrations', 'completed', 'not_completed', 'approved', 'pending', 'rejected', 'completion_rate'];
  const STORE_HEAD = ['#', 'Store', 'City', 'State', 'Registrations', 'Bill uploaded', 'No bill', 'Approved', 'Pending', 'Rejected', 'Upload rate'];
  const STORE_BY = { registrations: 'registrations', completed: 'bill uploaded', not_completed: 'no bill', approved: 'approved',
    pending: 'pending', rejected: 'rejected', completion_rate: 'upload rate' };
  function storeRows() {
    const q = ST.q.trim().toLowerCase();
    let rows = DATA.stores;
    if (q) rows = rows.filter((d) => `${d.store} ${d.city} ${d.state}`.toLowerCase().includes(q));
    if (ST.mode !== 'all') {
      // Top N = highest values of the chosen measure, Bottom N = lowest; ties broken by overall rank.
      const b = ST.by, top = ST.mode === 'top';
      rows = rows.slice().sort((x, y) => (top ? (y[b] ?? -1) - (x[b] ?? -1) : (x[b] ?? -1) - (y[b] ?? -1)) || (top ? x.rank - y.rank : y.rank - x.rank))
        .slice(0, ST.n);
    }
    const k = ST.key, dir = ST.asc ? 1 : -1;
    return rows.slice().sort((a, b) => {
      const x = a[k], y = b[k];
      const c = typeof x === 'string' || typeof y === 'string' ? String(x ?? '').localeCompare(String(y ?? '')) : (x ?? -1) - (y ?? -1);
      return c * dir || a.rank - b.rank;
    });
  }
  function drawStores() {
    const tb = $('stores');
    document.querySelectorAll('#stores-head th[data-sort]').forEach((th) => {
      th.classList.toggle('pp-sorted', th.dataset.sort === ST.key);
      th.classList.toggle('asc', th.dataset.sort === ST.key && ST.asc);
    });
    const rows = storeRows();
    const total = DATA.stores.length;
    $('store-count').textContent = ST.mode !== 'all'
      ? `${ST.mode === 'top' ? 'Top' : 'Bottom'} ${fmt(rows.length)} by ${STORE_BY[ST.by]} · out of ${fmt(total)} stores`
      : rows.length === total ? `${fmt(total)} stores` : `${fmt(rows.length)} of ${fmt(total)} stores`;
    const more = $('store-more');
    if (!rows.length) { more.hidden = true; return emptyRow(tb, 11); }
    const page = rows.slice(0, ST.shown);
    tb.replaceChildren(...page.map((d) => {
      const tr = el('tr');
      const stc = el('td'); const sb = el('button', 'pp-link pp-storelink', d.store); sb.type = 'button';
      sb.title = `Show the ${d.registrations} customer registration(s) of this store`;
      sb.addEventListener('click', () => openStoreCustomers(d.store_key, `${d.store}, ${d.city} (${String(d.store_key).split('|').pop()})`));
      stc.append(sb);
      tr.append(cell(d.rank, 'r'), stc, cell(d.city), cell(d.state), cell(fmt(d.registrations), 'r'), cell(fmt(d.completed), 'r'),
        cell(fmt(d.not_completed), 'r'), cell(fmt(d.approved), 'r'), cell(fmt(d.pending), 'r'), cell(fmt(d.rejected), 'r'), cell(pct(d.completion_rate), 'r'));
      return tr;
    }));
    more.hidden = rows.length <= ST.shown;
    more.textContent = `Show more (${fmt(Math.min(ST.PAGE, rows.length - ST.shown))} of ${fmt(rows.length - ST.shown)} remaining)`;
  }
  function storeCsv() {
    const esc = (v) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const lines = [STORE_HEAD.join(',')].concat(storeRows().map((d) => STORE_COLS.map((c) => esc(d[c])).join(',')));
    const url = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    const a = el('a'); a.href = url; a.download = 'powerplay_stores.csv'; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function initStores() {
    let t;
    $('store-q').addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => { ST.q = e.target.value; ST.shown = Math.max(ST.PAGE, ST.mode === 'all' ? 0 : ST.n); if (DATA) drawStores(); }, 150); });
    document.querySelectorAll('#stores-head th[data-sort]').forEach((th) => th.addEventListener('click', () => {
      const k = th.dataset.sort;
      if (ST.key === k) ST.asc = !ST.asc; else { ST.key = k; ST.asc = ['store', 'city', 'state', 'rank'].includes(k); }
      ST.shown = ST.PAGE; if (DATA) drawStores();
    }));
    $('store-more').addEventListener('click', () => { ST.shown += ST.PAGE; drawStores(); });
    const rankChanged = () => {
      ST.mode = $('store-mode').value; ST.by = $('store-by').value;
      ST.n = Math.max(1, Math.floor(+$('store-n').value || 10));
      $('store-n').disabled = ST.mode === 'all';
      if (ST.mode !== 'all') { ST.key = ST.by; ST.asc = ST.mode === 'bottom'; }   // show the ranking in its own order
      ST.shown = Math.max(ST.PAGE, ST.mode === 'all' ? 0 : ST.n);
      if (DATA) drawStores();
    };
    ['store-mode', 'store-by'].forEach((id) => $(id).addEventListener('change', rankChanged));
    let nt; $('store-n').addEventListener('input', () => { clearTimeout(nt); nt = setTimeout(rankChanged, 250); });
    $('store-csv').addEventListener('click', () => { if (DATA) storeCsv(); });
  }

  function drawDist() {
    const tb = $('dist');
    if (!DATA.distributors.length) return emptyRow(tb, 4);
    const max = d3.max(DATA.distributors, (d) => d.audits);
    tb.replaceChildren(...DATA.distributors.map((d) => {
      const tr = el('tr');
      tr.append(cell(d.distributor), cell(d.rsm), barCell(d.audits, max, 70), cell(d.asms, 'r'));
      return tr;
    }));
  }

  function drawDistSummary() {
    const tb = $('dist-sum'), rows = DATA.dist_summary || [];
    if (!rows.length) return emptyRow(tb, 9);
    const max = d3.max(rows, (d) => d.registrations) || 1;
    tb.replaceChildren(...rows.map((d) => {
      const un = d.distributor === 'Unassigned';
      const tr = el('tr', 'pp-clickable' + (F.distributor.includes(d.distributor) ? ' pp-sel' : '') + (un ? ' pp-muted' : ''));
      tr.title = un ? 'Registrations and kits that no store link or one-distributor state ties to a distributor · click to filter'
        : `${d.distributor} · ${d.states || '—'} · RSM ${d.rsms || '—'}\n${fmt(d.registrations)} registrations: ${fmt(d.by_store)} via the store's kit, ${fmt(d.by_bo)} via the BO retailer list, the rest by state · click to filter`;
      const nm = el('td'); nm.append(el('div', null, d.distributor)); nm.append(el('small', 'pp-sub', un ? 'not linked' : (d.states || '')));
      tr.append(nm, cell(d.rsms || '—'), barCell(d.registrations, max, 70), cell(fmt(d.customers), 'r'), cell(fmt(d.stores), 'r'),
        cell(pct(d.approval_rate), 'r'), cell(fmt(d.kits), 'r'), cell(pct(d.delivery_rate), 'r'), cell(fmt(d.audits), 'r'));
      tr.addEventListener('click', () => { F.distributor = toggle(F.distributor, d.distributor); changed(); });
      return tr;
    }));
  }

  function drawDepth() {
    const box = $('depth'), data = DATA.store_depth;
    if (!d3.sum(data, (d) => d.stores)) return empty(box);
    box.replaceChildren();
    const W = box.clientWidth || 320, row = 44, m = { t: 4, r: 44, b: 4, l: 104 };
    const H = m.t + m.b + row * data.length;
    const y = d3.scaleBand().domain(data.map((d) => d.bucket)).range([m.t, H - m.b]).padding(0.18);
    const x = d3.scaleLinear().domain([0, d3.max(data, (d) => Math.max(d.store_share, d.reg_share)) || 1]).range([m.l, W - m.r]);
    const svg = d3.select(box).append('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('height', H);
    svg.append('g').attr('transform', `translate(${m.l},0)`).call(d3.axisLeft(y).tickSize(0).tickPadding(8)).call((g) => g.select('.domain').remove());
    const hb = y.bandwidth() / 2 - 1;
    const tp = tip(box);
    for (const [k, color, off] of [['store_share', C.muted, 0], ['reg_share', C.s1, hb + 2]]) {
      const g = svg.append('g');
      g.selectAll('rect').data(data).join('rect')
        .attr('x', m.l).attr('y', (d) => y(d.bucket) + off).attr('height', hb).attr('width', (d) => Math.max(1, x(d[k]) - m.l)).attr('rx', 3)
        .style('fill', color)
        .on('pointermove', (ev, d) => tp.show(ev, d.bucket === '1 registration' ? 'Stores with 1 registration' : `Stores with ${d.bucket} registrations`,
          [`${fmt(d.stores)} stores (${pct(d.store_share)})`, `${fmt(d.registrations)} registrations (${pct(d.reg_share)})`]))
        .on('pointerleave', () => tp.hide());
      g.selectAll('text').data(data).join('text').attr('x', (d) => x(d[k]) + 4).attr('y', (d) => y(d.bucket) + off + hb / 2).attr('dy', '0.35em').text((d) => pct(d[k]));
    }
  }

  // Kit delivery: one stacked bar per hub, state or district.
  const KIT = { view: 'hub', sort: 'shipped', q: '' };
  const KIT_SEGS = [['delivered', 'Delivered', 'good'], ['out_for_delivery', 'Out for delivery', 's1'], ['in_transit', 'In transit', 'warn'], ['failed_rto', 'RTO / not delivered', 'bad'], ['no_status', 'No status', 'muted']];
  const KIT_TEXT = {
    hub: ['Promo kit delivery by courier hub', 'Share of kits shipped from each hub, by latest courier status · click a hub to list its retailers · right column is the share delivered'],
    state: ['Promo kit delivery by state', 'Kits placed in the retailer’s state by pincode · click a state to list its retailers · right column is the share delivered'],
    district: ['Promo kit delivery by district', 'Kits placed in the retailer’s district by pincode · click a district to list its retailers · right column is the share delivered'],
  };
  function kitRows() {
    let rows = KIT.view === 'hub' ? DATA.dispatch : KIT.view === 'state' ? DATA.dispatch_state : DATA.dispatch_district;
    const q = KIT.q.trim().toLowerCase();
    if (q && KIT.view !== 'hub') rows = rows.filter((r) => `${r.state} ${r.district || ''} ${r.hubs || ''}`.toLowerCase().includes(q));
    const name = (r) => KIT.view === 'hub' ? r.hub : KIT.view === 'state' ? r.state : `${r.district} ${r.state}`;
    const by = {
      shipped: (a, b) => b.shipped - a.shipped,
      delivery_rate: (a, b) => a.delivery_rate - b.delivery_rate || b.shipped - a.shipped,
      failed_rto: (a, b) => b.failed_rto - a.failed_rto || b.shipped - a.shipped,
      in_transit: (a, b) => (b.in_transit + b.out_for_delivery) - (a.in_transit + a.out_for_delivery) || b.shipped - a.shipped,
      name: (a, b) => name(a).localeCompare(name(b)),
    }[KIT.sort];
    return rows.slice().sort(by);
  }
  function drawDispatch() {
    const box = $('dispatch');
    $('kit-title').textContent = KIT_TEXT[KIT.view][0]; $('kit-sub').textContent = KIT_TEXT[KIT.view][1];
    document.querySelectorAll('[data-kv]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.kv === KIT.view));
    $('kit-q').hidden = KIT.view === 'hub';
    const loc = DATA.dispatch_located || {};
    const lbl = { pincode: 'pincode', 'pincode prefix': 'pincode prefix', address: 'address', 'shop name': 'shop name', hub: 'hub home state', unknown: 'not placed (Unknown)' };
    $('kit-located').textContent = Object.keys(lbl).filter((k) => loc[k]).map((k) => k === 'unknown' ? `${fmt(loc[k])} ${lbl[k]}` : `${fmt(loc[k])} by ${lbl[k]}`).join(' · ') || '—';
    const rows = kitRows();
    $('kit-count').textContent = KIT.view === 'hub' ? '' : `${fmt(rows.length)} ${KIT.view === 'state' ? 'states' : 'districts'}`;
    if (!rows.length) return empty(box, 'No kits shipped to the selected states.');
    box.replaceChildren();
    box.classList.toggle('pp-kitscroll', KIT.view === 'district');
    const tp = tip(box);
    for (const d of rows) {
      const label = KIT.view === 'hub' ? d.hub : KIT.view === 'state' ? d.state : d.district;
      const kits = `${fmt(d.shipped)} kit${d.shipped === 1 ? '' : 's'}`;
      const sub = KIT.view === 'hub' ? kits : KIT.view === 'state' ? `${kits} · ${d.hubs}` : `${d.state} · ${kits}`;
      const sel = kdIsSel(d);
      const row = el('div', 'pp-hub pp-clickable' + (sel ? ' pp-sel' : ''));
      row.tabIndex = 0; row.setAttribute('role', 'button');
      const lab = el('div', 'pp-kitlab'); lab.append(el('div', null, label), el('div', 'pp-sub', sub));
      const st = el('div', 'pp-stack');
      for (const [k, name, color] of KIT_SEGS) {
        if (!d[k]) continue;
        const s = el('div'); s.style.flex = String(d[k]); s.style.background = `var(--${color})`;
        s.addEventListener('pointermove', (ev) => tp.show(ev, `${label} · ${name}`, [`${fmt(d[k])} of ${fmt(d.shipped)} kits (${pct(d[k] / d.shipped)})`, ...(d.hubs ? ['Hub: ' + d.hubs] : []), 'Click to list these retailers']));
        s.addEventListener('pointerleave', () => tp.hide());
        s.addEventListener('click', (ev) => { ev.stopPropagation(); kdSelect(d, k); });
        if (sel && KD.status === k) s.classList.add('pp-seg-on');
        st.append(s);
      }
      row.append(lab, st, el('div', 'pp-num', pct(d.delivery_rate)));
      row.title = `Click to list the retailers in ${label} · click a colored part to see only that status`;
      row.addEventListener('click', () => kdSelect(d, null));
      row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); kdSelect(d, null); } });
      box.append(row);
    }
  }
  // ---- kit detail: retailers behind the selected hub / state / district (and status)
  const KD = { sel: null, status: null, q: '', key: 'retailer', asc: true, shown: 100, rows: null, qkey: null, ctrl: null };
  const kdKey = (d, view) => view === 'hub' ? { hub: d.hub } : view === 'state' ? { state: d.state } : { state: d.state, district: d.district };
  function kdIsSel(d) {
    if (!KD.sel || KD.sel.view !== KIT.view) return false;
    return Object.entries(kdKey(d, KIT.view)).every(([k, v]) => KD.sel.key[k] === v);
  }
  function kdSelect(d, status) {
    const same = kdIsSel(d) && KD.status === status;
    if (same) return kdClear();
    KD.sel = { view: KIT.view, key: kdKey(d, KIT.view), label: KIT.view === 'hub' ? `${d.hub} hub` : KIT.view === 'state' ? d.state : `${d.district}, ${d.state}` };
    KD.status = status; KD.q = ''; $('kd-q').value = ''; KD.shown = 100;
    drawDispatch(); kdLoad(true);
  }
  function kdClear() { KD.sel = null; KD.status = null; drawDispatch(); kdDraw(); }
  function kdLoad(scroll) {
    if (!KD.sel) return kdDraw();
    const q = query();
    if (KD.rows && KD.qkey === q) { kdDraw(); if (scroll) $('kit-detail').scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
    if (KD.ctrl) KD.ctrl.abort();
    KD.ctrl = new AbortController();
    $('kd-count').textContent = 'Loading…';
    fetch(`${API}/api/retailers${q ? '?' + q : ''}`, { signal: KD.ctrl.signal })
      .then((r) => { if (!r.ok) throw new Error('API returned ' + r.status); return r.json(); })
      .then((d) => { KD.rows = d.rows; KD.qkey = q; kdDraw(); if (scroll) $('kit-detail').scrollIntoView({ behavior: 'smooth', block: 'start' }); })
      .catch((e) => { if (e.name !== 'AbortError') showError('Could not load retailers: ' + e.message); });
  }
  function kdBase() {   // rows of the selected group (all statuses), after search
    const q = KD.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (KD.rows || []).filter((r) => Object.entries(KD.sel.key).every(([k, v]) => (r[k] || 'Unknown') === v) &&
      (!q.length || q.every((w) => [r.retailer, r.address, r.city, r.pincode, r.district, r.awb, r.branding_asm, r.distributor].join(' ').toLowerCase().includes(w))));
  }
  function kdDraw() {
    const on = !!KD.sel;
    $('kd-body').hidden = !on; $('kd-close').hidden = !on;
    $('kd-filter').hidden = !on || !KD.sel.key.state || KD.sel.key.state === 'Unknown';
    if (!on) {
      $('kd-title').textContent = 'Retailers';
      $('kd-sub').textContent = 'Click a hub, state or district above to see its retailers · click a colored part of a bar to see only that status';
      return;
    }
    const statusName = KD.status ? KIT_SEGS.find((x) => x[0] === KD.status)[1] : null;
    $('kd-title').textContent = `Retailers in ${KD.sel.label}` + (statusName ? ` · ${statusName}` : '');
    $('kd-sub').textContent = 'Every retailer sent a kit, with its courier status and whether its customers have registered · click a name to see its customers';
    if (KD.sel.key.state) $('kd-filter').textContent = `Filter dashboard to ${KD.sel.key.state}`;
    if (!KD.rows) return;
    const base = kdBase();
    const chip = (label, n, active, fn, color) => {
      const b = el('button', 'pp-schip' + (active ? ' on' : '')); b.type = 'button'; b.setAttribute('aria-pressed', active);
      if (color) { const dot = el('i'); dot.style.background = `var(--${color})`; b.append(dot); }
      b.append(label, el('small', null, fmt(n))); b.addEventListener('click', fn); return b;
    };
    $('kd-chips').replaceChildren(chip('All', base.length, !KD.status, () => { KD.status = null; KD.shown = 100; drawDispatch(); kdDraw(); }),
      ...KIT_SEGS.map(([k, name, color]) => [k, name, color, base.filter((r) => r.status === k).length]).filter((x) => x[3])
        .map(([k, name, color, n]) => chip(name, n, KD.status === k, () => { KD.status = KD.status === k ? null : k; KD.shown = 100; drawDispatch(); kdDraw(); }, color)));
    document.querySelectorAll('#kd-head th[data-sort]').forEach((th) => {
      th.classList.toggle('pp-sorted', th.dataset.sort === KD.key); th.classList.toggle('asc', th.dataset.sort === KD.key && KD.asc);
    });
    const rows = kdRows();
    $('kd-count').textContent = `${fmt(rows.length)} retailer${rows.length === 1 ? '' : 's'}`;
    const tb = $('kd-rows'), more = $('kd-more');
    if (!rows.length) { more.hidden = true; return emptyRow(tb, 10); }
    tb.replaceChildren(...rows.slice(0, KD.shown).map((r) => {
      const tr = el('tr');
      const nm = el('td');
      if (r.store_key && r.registrations) {
        const b = el('button', 'pp-link pp-storelink', r.retailer); b.type = 'button'; b.title = "Show this retailer's customers";
        b.addEventListener('click', () => openStoreCustomers(r.store_key, `${r.retailer} (${r.pincode || r.state})`));
        nm.append(b);
      } else nm.textContent = r.retailer;
      const ad = el('td', 'pp-addr', r.address || r.city || '—'); ad.title = r.address || '';
      const ks = el('td'); const t1 = el('span', 'pp-stag'); const d1 = el('i');
      d1.style.background = `var(--${(KIT_SEGS.find((x) => x[0] === r.status) || [0, 0, 'muted'])[2]})`; t1.append(d1, r.kit_status || KIT_LABEL[r.status]); ks.append(t1);
      const ac = el('td'); const t2 = el('span', 'pp-stag'); const d2 = el('i');
      d2.style.background = `var(--${(RA_ACT.find((x) => x[0] === r.activation) || [0, 'muted'])[1]})`; t2.append(d2, r.activation); ac.append(t2);
      tr.append(nm, ad, cell(r.pincode || '—', 'r'), cell(r.district || 'Unknown'), cell(r.state), cell(r.hub), cell(r.awb), ks, ac, cell(fmt(r.registrations), 'r'));
      return tr;
    }));
    more.hidden = rows.length <= KD.shown;
    more.textContent = `Show more (${fmt(Math.min(100, rows.length - KD.shown))} of ${fmt(rows.length - KD.shown)} remaining)`;
  }
  function kdRows() {
    const k = KD.key, dir = KD.asc ? 1 : -1;
    return kdBase().filter((r) => !KD.status || r.status === KD.status).sort((a, b) => {
      const x = a[k], y = b[k];
      return (typeof x === 'number' || typeof y === 'number' ? (x ?? -1) - (y ?? -1) : String(x ?? '').localeCompare(String(y ?? ''))) * dir;
    });
  }
  function kdCsv() {
    const cols = [['retailer', 'Retailer'], ['address', 'Address'], ['pincode', 'Pincode'], ['district', 'District'], ['state', 'State'], ['rsm', 'RSM'],
      ['hub', 'Hub'], ['awb', 'AWB'], ['kit_status', 'Kit status'], ['activation', 'Activation'], ['registrations', 'Registrations'],
      ['branding_asm', 'Branding ASM'], ['distributor', 'Distributor']];
    const esc = (v) => { const t = v == null ? '' : String(v); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
    const lines = [cols.map((c) => c[1]).join(',')].concat(kdRows().map((r) => cols.map(([c]) => esc(c === 'awb' || c === 'pincode' ? (r[c] ? '="' + r[c] + '"' : '') : r[c])).join(',')));
    const url = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    const name = KD.sel.label.replace(/[^A-Za-z0-9]+/g, '_') + (KD.status ? '_' + KD.status : '');
    const a = el('a'); a.href = url; a.download = `powerplay_kits_${name}.csv`; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function initKitDetail() {
    let t;
    $('kd-q').addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => { KD.q = e.target.value; KD.shown = 100; kdDraw(); }, 200); });
    document.querySelectorAll('#kd-head th[data-sort]').forEach((th) => th.addEventListener('click', () => {
      const k = th.dataset.sort;
      if (KD.key === k) KD.asc = !KD.asc; else { KD.key = k; KD.asc = k !== 'registrations'; }
      KD.shown = 100; kdDraw();
    }));
    $('kd-more').addEventListener('click', () => { KD.shown += 100; kdDraw(); });
    $('kd-csv').addEventListener('click', () => { if (KD.rows && KD.sel) kdCsv(); });
    $('kd-close').addEventListener('click', kdClear);
    $('kd-filter').addEventListener('click', () => { const st = KD.sel.key.state; if (!F.state.includes(st)) { F.state = [...F.state, st]; changed(); } });
  }

  function kitCsv() {
    const keyCols = KIT.view === 'hub' ? [['hub', 'Hub']] : KIT.view === 'state' ? [['state', 'State'], ['hubs', 'Hubs']] : [['district', 'District'], ['state', 'State'], ['hubs', 'Hubs']];
    const cols = [...keyCols, ['shipped', 'Kits shipped'], ['delivered', 'Delivered'], ['out_for_delivery', 'Out for delivery'], ['in_transit', 'In transit'], ['failed_rto', 'RTO / not delivered'], ['no_status', 'No status'], ['delivery_rate', 'Delivered %']];
    const esc = (v) => { const t = v == null ? '' : String(v); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
    const lines = [cols.map((c) => c[1]).join(',')].concat(kitRows().map((r) => cols.map(([k]) => esc(k === 'delivery_rate' ? Math.round(r[k] * 1000) / 10 : r[k])).join(',')));
    const url = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    const a = el('a'); a.href = url; a.download = `powerplay_kits_by_${KIT.view}.csv`; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function initKits() {
    document.querySelectorAll('[data-kv]').forEach((b) => b.addEventListener('click', () => { KIT.view = b.dataset.kv; if (DATA) drawDispatch(); }));
    $('kit-sort').addEventListener('change', (e) => { KIT.sort = e.target.value; if (DATA) drawDispatch(); });
    let t; $('kit-q').addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => { KIT.q = e.target.value; if (DATA) drawDispatch(); }, 150); });
    $('kit-csv').addEventListener('click', () => { if (DATA) kitCsv(); });
  }

  const rsmColor = (rsm) => SERIES[Math.max(0, DATA.rsm_order.indexOf(rsm)) % SERIES.length];
  function drawRsm() {
    const box = $('rsm');
    if (!DATA.rsm.length) return box.replaceChildren();
    box.replaceChildren(...DATA.rsm.map((d) => {
      const b = el('div', 'pp-clickable' + (F.rsm.includes(d.rsm) ? ' pp-sel' : ''));
      b.title = 'Click to filter by RSM ' + d.rsm; b.tabIndex = 0; b.setAttribute('role', 'button');
      const n = el('div'); const sw = el('i', 'pp-sw');
      sw.style.background = rsmColor(d.rsm); sw.style.marginRight = '6px';
      n.append(sw, d.rsm);
      b.append(n, el('div', 'v', fmt(d.audits)), el('div', 'pp-sub', d.asms + ' ASMs'));
      const go = () => { F.rsm = toggle(F.rsm, d.rsm); changed(); };
      b.addEventListener('click', go);
      b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
      return b;
    }));
  }

  function drawAsm() {
    const box = $('asm'), data = DATA.asm;
    if (!data.length) return empty(box, 'No branding audits for these filters.');
    box.replaceChildren();
    const W = box.clientWidth || 340, row = 20, m = { t: 2, r: 30, b: 2, l: 150 };
    const H = m.t + m.b + row * data.length;
    const y = d3.scaleBand().domain(data.map((d) => d.asm)).range([m.t, H - m.b]).padding(0.2);
    const x = d3.scaleLinear().domain([0, d3.max(data, (d) => d.audits) || 1]).range([m.l, W - m.r]);
    const svg = d3.select(box).append('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('height', H);
    svg.append('g').attr('transform', `translate(${m.l},0)`).call(d3.axisLeft(y).tickSize(0).tickPadding(6).tickFormat((d) => (d.length > 22 ? d.slice(0, 21) + '…' : d))).call((g) => g.select('.domain').remove());
    const tp = tip(box);
    svg.append('g').selectAll('rect').data(data).join('rect')
      .attr('class', 'pp-clickable')
      .attr('x', m.l).attr('y', (d) => y(d.asm)).attr('height', y.bandwidth()).attr('width', (d) => Math.max(1, x(d.audits) - m.l)).attr('rx', 3)
      .style('fill', (d) => rsmColor(d.rsm))
      .style('opacity', (d) => (F.asm.length && !F.asm.includes(d.asm) ? 0.3 : 1))
      .on('pointermove', (ev, d) => tp.show(ev, d.asm, [`RSM: ${d.rsm}`, `Home state: ${d.state}`, `${fmt(d.audits)} audits over ${d.active_days} days`, `${d.distributors} distributor${d.distributors > 1 ? 's' : ''}`, 'Click to filter by this ASM']))
      .on('pointerleave', () => tp.hide())
      .on('click', (ev, d) => { F.asm = toggle(F.asm, d.asm); changed(); });
    svg.append('g').selectAll('text').data(data).join('text').attr('x', (d) => x(d.audits) + 4).attr('y', (d) => y(d.asm) + y.bandwidth() / 2).attr('dy', '0.35em').text((d) => d.audits);
  }

  function render() {
    if (!DATA) return;
    fillValues();
    drawTarget();
    drawFunnel();
    vbars($('basket'), DATA.basket, 'skus_per_bill', 'registrations', String, (d) => [`${d.skus_per_bill} SKUs on the bill`, [`${fmt(d.registrations)} registrations`]]);
    drawDaily();
    drawStates();
    drawDistSummary();
    drawDepth();
    drawStores();
    drawDispatch();
    vbars($('audits'), DATA.daily.filter((d) => d.branding_audits > 0), 'day', 'branding_audits', day,
      (d) => [day(d.day), [`${fmt(d.branding_audits)} audits filed`, 'Click to filter to this day']], { labels: true, onClick: (d) => pickDay(d.day) });
    drawRsm();
    drawAsm();
    drawDist();
  }

  // ================================================================ loading
  function showError(msg) { const n = $('load-error'); n.hidden = !msg; n.textContent = msg || ''; }

  function load() {
    if (ctrl) ctrl.abort();
    ctrl = new AbortController();
    document.body.classList.add('is-loading');
    const q = query();
    fetch(`${API}/api/dashboard${q ? '?' + q : ''}`, { signal: ctrl.signal })
      .then((r) => { if (!r.ok) throw new Error('API returned ' + r.status); return r.json(); })
      .then((d) => { CU.page = 1; loadCustomers(); loadRetailers(); loadRewards(); if (KD.sel && !$('m-kits').hidden) kdLoad(false); DATA = d; ST.shown = Math.max(ST.PAGE, ST.mode === 'all' ? 0 : ST.n); showError(''); render(); document.body.classList.remove('is-loading'); })
      .catch((e) => { if (e.name !== 'AbortError') { showError('Could not load data from the API: ' + e.message); document.body.classList.remove('is-loading'); } });
  }

  // ================================================================ customers module
  // Searched, sorted and paged on the server, so the browser only ever holds one page of personal data.
  const CU = { q: '', store: null, status: [], sort: 'date', desc: true, page: 1, size: 50, ctrl: null, counts: null };
  const CU_STATUS = [['Approved', 'good'], ['Pending', 'warn'], ['Rejected', 'bad'], ['No bill', 'muted']];
  const custVisible = () => !$('m-customers').hidden;
  function custQuery(paged) {
    const p = new URLSearchParams(query());
    if (CU.q.trim()) p.set('q', CU.q.trim());
    if (CU.store) p.set('store', CU.store.key);
    if (CU.status.length) p.set('status', CU.status.join(','));
    p.set('sort', CU.sort); p.set('desc', CU.desc);
    if (paged) { p.set('page', CU.page); p.set('size', CU.size); }
    return p.toString();
  }
  function loadCustomers() {
    if (!custVisible()) return;
    if (CU.ctrl) CU.ctrl.abort();
    CU.ctrl = new AbortController();
    $('cust').classList.add('pp-dim');
    fetch(`${API}/api/customers?${custQuery(true)}`, { signal: CU.ctrl.signal })
      .then((r) => { if (!r.ok) throw new Error('API returned ' + r.status); return r.json(); })
      .then((d) => { $('cust').classList.remove('pp-dim'); drawCustomers(d); })
      .catch((e) => { if (e.name !== 'AbortError') { $('cust').classList.remove('pp-dim'); showError('Could not load customers: ' + e.message); } });
  }
  function statusTag(s) {
    const k = (CU_STATUS.find((x) => x[0] === s) || [s, 'muted'])[1];
    const t = el('span', 'pp-stag'); const dot = el('i'); dot.style.background = `var(--${k})`; t.append(dot, s); return t;
  }
  function drawCustomers(d) {
    CU.page = d.page;
    // status chips with counts (counts ignore the status choice, so every chip shows what you'd get)
    const sb = $('cust-status');
    const all = d3.sum(Object.values(d.status_counts));
    const chip = (label, n, on, fn, key) => {
      const b = el('button', 'pp-schip' + (on ? ' on' : '')); b.type = 'button'; b.setAttribute('aria-pressed', on);
      if (key) { const dot = el('i'); dot.style.background = `var(--${key})`; b.append(dot); }
      b.append(label, el('small', null, fmt(n))); b.addEventListener('click', fn); return b;
    };
    sb.replaceChildren(chip('All', all, !CU.status.length, () => { CU.status = []; CU.page = 1; loadCustomers(); }),
      ...CU_STATUS.map(([s, k]) => chip(s, d.status_counts[s], CU.status.includes(s), () => { CU.status = toggle(CU.status, s); CU.page = 1; loadCustomers(); }, k)));
    const sc = $('cust-store');
    sc.replaceChildren();
    if (CU.store) {
      const c = el('span', 'pp-chip'); c.append(`Store: ${CU.store.label}`);
      const x = el('button', null, '×'); x.type = 'button'; x.title = 'Show all stores again';
      x.addEventListener('click', () => { CU.store = null; CU.page = 1; loadCustomers(); });
      c.append(x); sc.append(c);
    }
    const from = d.total ? (d.page - 1) * d.size + 1 : 0, to = Math.min(d.total, d.page * d.size);
    $('cust-count').textContent = d.total ? `Showing ${fmt(from)}–${fmt(to)} of ${fmt(d.total)} registrations` : '';
    $('cust-page').textContent = `Page ${fmt(d.page)} of ${fmt(d.pages)}`;
    $('cust-prev').disabled = d.page <= 1; $('cust-next').disabled = d.page >= d.pages;
    document.querySelectorAll('#cust-head th[data-sort]').forEach((th) => {
      th.classList.toggle('pp-sorted', th.dataset.sort === CU.sort);
      th.classList.toggle('asc', th.dataset.sort === CU.sort && !CU.desc);
    });
    const tb = $('cust');
    if (!d.rows.length) { const tr = el('tr'); const td = el('td', 'pp-empty', CU.q ? `No customers match “${CU.q}”.` : 'No customers for these filters.'); td.colSpan = 12; tr.append(td); return tb.replaceChildren(tr); }
    tb.replaceChildren(...d.rows.map((r) => {
      const tr = el('tr');
      const mob = el('td'); const a = el('a', 'pp-tel', String(r.mobile ?? '')); a.href = 'tel:' + r.mobile; mob.append(a);
      const st = el('td'); st.append(statusTag(r.status));
      const en = el('td', 'r');
      if (r.entries > 1) {
        const b = el('button', 'pp-link', `${r.entries} ›`); b.type = 'button'; b.title = 'Show every registration by this mobile';
        b.addEventListener('click', () => { $('cust-q').value = String(r.mobile); CU.q = String(r.mobile); CU.status = []; CU.page = 1; loadCustomers(); });
        en.append(b);
      } else en.textContent = fmt(r.entries);
      const stc = el('td'); const sb2 = el('button', 'pp-link pp-storelink', r.store || '(no name)'); sb2.type = 'button';
      sb2.title = 'Show every customer of this store';
      sb2.addEventListener('click', () => openStoreCustomers(r.store_key, `${r.store || '(no name)'}, ${r.city} (${r.pincode})`));
      stc.append(sb2);
      tr.append(cell(day(r.date)), cell(r.name), mob, cell(r.email, 'pp-mail'), stc, cell(r.city), cell(r.state),
        cell(r.pincode, 'r'), cell(fmt(r.skus), 'r'), st, cell(r.bill_at || '—'), en);
      return tr;
    }));
    $('cust').closest('.pp-tablewrap').scrollTop = 0;
  }
  // Jump from any store to the Customers module, showing only that store's customers.
  function openStoreCustomers(key, label) {
    CU.store = { key, label }; CU.q = ''; CU.status = []; CU.page = 1;
    $('cust-q').value = '';
    if (location.hash === '#customers') loadCustomers(); else location.hash = 'customers';
  }
  function initCustomers() {
    let t;
    $('cust-q').addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => { CU.q = e.target.value; CU.page = 1; loadCustomers(); }, 250); });
    document.querySelectorAll('#cust-head th[data-sort]').forEach((th) => th.addEventListener('click', () => {
      const k = th.dataset.sort;
      if (CU.sort === k) CU.desc = !CU.desc; else { CU.sort = k; CU.desc = ['date', 'skus', 'entries', 'bill_at'].includes(k); }
      CU.page = 1; loadCustomers();
    }));
    $('cust-prev').addEventListener('click', () => { CU.page -= 1; loadCustomers(); });
    $('cust-next').addEventListener('click', () => { CU.page += 1; loadCustomers(); });
    $('cust-size').addEventListener('change', (e) => { CU.size = +e.target.value; CU.page = 1; loadCustomers(); });
    $('cust-csv').addEventListener('click', () => { window.location.href = `${API}/api/customers.csv?${custQuery(false)}`; });
  }

  // ================================================================ retailer activation module
  const RA = { data: null, act: ['Not activated'], kit: 'delivered', hub: '', q: '', key: 'retailer', asc: true, shown: 100, ctrl: null };
  const RA_ACT = [['Not activated', 'bad'], ['Likely activated', 's3'], ['Activated', 'good'], ["Can't check", 'muted']];
  const KIT_LABEL = { delivered: 'Delivered', out_for_delivery: 'Out for delivery', in_transit: 'In transit', failed_rto: 'RTO / not delivered', no_status: 'No status' };
  function loadRetailers() {
    if ($('m-activation').hidden) return;
    if (RA.ctrl) RA.ctrl.abort();
    RA.ctrl = new AbortController();
    $('ra-rows').classList.add('pp-dim');
    const q = query();
    fetch(`${API}/api/retailers${q ? '?' + q : ''}`, { signal: RA.ctrl.signal })
      .then((r) => { if (!r.ok) throw new Error('API returned ' + r.status); return r.json(); })
      .then((d) => { RA.data = d; RA.shown = 100; $('ra-rows').classList.remove('pp-dim'); drawActivation(); })
      .catch((e) => { if (e.name !== 'AbortError') { $('ra-rows').classList.remove('pp-dim'); showError('Could not load retailers: ' + e.message); } });
  }
  function raBase() {   // rows after kit status + search, before the activation choice
    const q = RA.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return RA.data.rows.filter((r) => (!RA.kit || r.status === RA.kit || (RA.kit === 'on_way' && (r.status === 'in_transit' || r.status === 'out_for_delivery'))) && (!RA.hub || r.hub === RA.hub) &&
      (!q.length || q.every((w) => [r.retailer, r.address, r.city, r.pincode, r.state, r.hub, r.awb, r.branding_asm, r.distributor].join(' ').toLowerCase().includes(w))));
  }
  function raRows() {
    const k = RA.key, dir = RA.asc ? 1 : -1;
    return raBase().filter((r) => !RA.act.length || RA.act.includes(r.activation)).sort((a, b) => {
      const x = a[k], y = b[k];
      const c = typeof x === 'number' || typeof y === 'number' ? (x ?? -1) - (y ?? -1) : String(x ?? '').localeCompare(String(y ?? ''));
      return c * dir;
    });
  }
  function drawActivation() {
    const d = RA.data; if (!d) return;
    const s = d.summary;
    $('ra-kits').textContent = fmt(s.kits); $('ra-delivered').textContent = fmt(s.delivered);
    $('ra-act').textContent = fmt(s.activated); $('ra-rate').textContent = pct(s.rate);
    $('ra-not').textContent = fmt(s.not_activated); $('ra-target').textContent = fmt(s.delivered_not_activated);
    $('ra-cant').textContent = fmt(s.cant_check);
    // hub stacked bars
    const hubs = $('ra-hubs');
    if (!d.by_hub.length) hubs.replaceChildren(el('p', 'pp-empty', 'No data for these filters.'));
    else hubs.replaceChildren(...d.by_hub.map((h) => {
      const rows = d.rows.filter((r) => r.hub === h.hub);
      const n = (a) => rows.filter((r) => r.activation === a).length;
      const parts = [['Activated', 'good'], ['Likely activated', 's3'], ['Not activated', 'bad'], ["Can't check", 'muted']].map(([a, c]) => [a, c, n(a)]);
      const row = el('div', 'pp-hub');
      const st = el('div', 'pp-stack');
      parts.filter((p) => p[2]).forEach(([a, c, v]) => {
        const seg = el('div'); seg.style.flex = v; seg.style.background = `var(--${c})`; seg.title = `${h.hub}: ${a} ${fmt(v)} of ${fmt(h.kits)}`; st.append(seg);
      });
      row.append(el('div', null, h.hub), st, el('div', 'pp-num', h.rate == null ? '—' : pct(h.rate)));
      row.title = `${h.hub}: ${fmt(h.kits)} kits · ${fmt(h.activated)} activated · ${fmt(h.delivered_not_activated)} delivered but not activated`;
      return row;
    }));
    // state table
    const tb = $('ra-states');
    const states = d.by_state.slice().sort((a, b) => b.delivered_not_activated - a.delivered_not_activated || b.kits - a.kits);
    if (!states.length) emptyRow(tb, 5);
    else tb.replaceChildren(...states.map((r) => {
      const tr = el('tr', 'pp-clickable' + (F.state.includes(r.state) ? ' pp-sel' : ''));
      tr.title = 'Click to filter by ' + r.state;
      tr.append(cell(r.state), cell(fmt(r.kits), 'r'), cell(fmt(r.activated), 'r'), cell(r.rate == null ? '—' : pct(r.rate), 'r'), cell(fmt(r.delivered_not_activated), 'r'));
      tr.addEventListener('click', () => { F.state = toggle(F.state, r.state); changed(); });
      return tr;
    }));
    drawRetailerList();
  }
  function drawRetailerList() {
    const base = raBase();
    const cnt = (a) => base.filter((r) => r.activation === a).length;
    const chip = (label, n, on, fn, key) => {
      const b = el('button', 'pp-schip' + (on ? ' on' : '')); b.type = 'button'; b.setAttribute('aria-pressed', on);
      if (key) { const dot = el('i'); dot.style.background = `var(--${key})`; b.append(dot); }
      b.append(label, el('small', null, fmt(n))); b.addEventListener('click', fn); return b;
    };
    $('ra-chips').replaceChildren(chip('All', base.length, !RA.act.length, () => { RA.act = []; RA.shown = 100; drawRetailerList(); }),
      ...RA_ACT.map(([a, k]) => chip(a, cnt(a), RA.act.includes(a), () => { RA.act = toggle(RA.act, a); RA.shown = 100; drawRetailerList(); }, k)));
    document.querySelectorAll('#ra-head th[data-sort]').forEach((th) => {
      th.classList.toggle('pp-sorted', th.dataset.sort === RA.key);
      th.classList.toggle('asc', th.dataset.sort === RA.key && RA.asc);
    });
    const rows = raRows();
    $('ra-count').textContent = `${fmt(rows.length)} retailers` + (RA.hub ? ` in ${RA.hub} hub` : '');
    const ht = $('ra-hubtag'); ht.hidden = !RA.hub; ht.textContent = `Hub: ${RA.hub} ✕`;
    const tb = $('ra-rows'), more = $('ra-more');
    if (!rows.length) { more.hidden = true; return emptyRow(tb, 12); }
    tb.replaceChildren(...rows.slice(0, RA.shown).map((r) => {
      const tr = el('tr');
      const nm = el('td');
      if (r.store_key && r.registrations) {
        const b = el('button', 'pp-link pp-storelink', r.retailer); b.type = 'button'; b.title = "Show this retailer's customers";
        b.addEventListener('click', () => openStoreCustomers(r.store_key, `${r.retailer} (${r.pincode || r.state})`));
        nm.append(b);
      } else nm.textContent = r.retailer;
      const ad = el('td', 'pp-addr', r.city || r.address || '—'); ad.title = r.address || '';
      const ac = el('td'); const t = el('span', 'pp-stag'); const dot = el('i');
      dot.style.background = `var(--${(RA_ACT.find((x) => x[0] === r.activation) || [0, 'muted'])[1]})`; t.append(dot, r.activation); ac.append(t);
      tr.append(nm, ad, cell(r.pincode || '—', 'r'), cell(r.state), cell(r.rsm), cell(r.hub), cell(r.awb), cell(r.kit_status || KIT_LABEL[r.status]),
        cell(r.branding_asm || '—'), cell(r.distributor || '—'), cell(fmt(r.registrations), 'r'), ac);
      return tr;
    }));
    more.hidden = rows.length <= RA.shown;
    more.textContent = `Show more (${fmt(Math.min(100, rows.length - RA.shown))} of ${fmt(rows.length - RA.shown)} remaining)`;
  }
  function raCsv() {
    const cols = [['retailer', 'Retailer'], ['address', 'Address'], ['city', 'City'], ['pincode', 'Pincode'], ['state', 'State'], ['region', 'Region'],
      ['rsm', 'RSM'], ['hub', 'Hub'], ['awb', 'AWB'], ['kit_status', 'Kit status'], ['branding_asm', 'Branding ASM'],
      ['distributor', 'Distributor'], ['registrations', 'Registrations'], ['approved', 'Approved'], ['activation', 'Activation']];
    const esc = (v) => { const t = v == null ? '' : String(v); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
    const lines = [cols.map((c) => c[1]).join(',')].concat(raRows().map((r) => cols.map((c) => esc(c[0] === 'awb' || c[0] === 'pincode' ? (r[c[0]] ? '="' + r[c[0]] + '"' : '') : r[c[0]])).join(',')));
    const url = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    const a = el('a'); a.href = url; a.download = 'powerplay_retailer_activation.csv'; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function initActivation() {
    let t;
    $('ra-q').addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => { RA.q = e.target.value; RA.shown = 100; if (RA.data) drawRetailerList(); }, 200); });
    $('ra-hubtag').addEventListener('click', () => { RA.hub = ''; RA.shown = 100; if (RA.data) drawRetailerList(); });
    $('ra-kit').addEventListener('change', (e) => { RA.kit = e.target.value; RA.shown = 100; if (RA.data) drawRetailerList(); });
    document.querySelectorAll('#ra-head th[data-sort]').forEach((th) => th.addEventListener('click', () => {
      const k = th.dataset.sort;
      if (RA.key === k) RA.asc = !RA.asc; else { RA.key = k; RA.asc = k !== 'registrations'; }
      RA.shown = 100; if (RA.data) drawRetailerList();
    }));
    $('ra-more').addEventListener('click', () => { RA.shown += 100; drawRetailerList(); });
    $('ra-csv').addEventListener('click', () => { if (RA.data) raCsv(); });
  }

  // ================================================================ rewards & Jio Hotstar module
  const RW = { data: null, prize: '', pool: '', check: '', hcheck: '', week: '', q: '', hq: '', hshown: 100, ctrl: null };
  const RW_PRIZES = [['Noise earbuds', 'Earbuds'], ['Noise smart watch', 'Smart watch'], ['MMT voucher', 'MMT voucher']];
  const RW_STEP_TINT = { 'Won': 20, 'SMS sent': 40, 'Details received': 60, 'Verified': 80, 'Delivered': 100 };
  const stepColor = (s) => `color-mix(in srgb, var(--s1) ${RW_STEP_TINT[s] || 20}%, var(--bg))`;
  const RW_CHECKS = {
    not_approved: ['Bill not approved', (r) => r.bill_check === 'Not approved'],
    not_in_file: ['Not in customer file', (r) => r.bill_check === 'Not in customer file'],
    multi_store: ['Store with 2+ winners', (r) => r.store_winners > 1],
    tn_no_answer: ['TN without skill answer', (r) => r.pool === 'TN' && !r.skill_answer],
  };
  function loadRewards() {
    if ($('m-rewards').hidden) return;
    if (RW.ctrl) RW.ctrl.abort();
    RW.ctrl = new AbortController();
    const q = query();
    $('rw-xlsx').href = `${API}/api/rewards.xlsx${q ? '?' + q : ''}`;
    $('rw-win').classList.add('pp-dim'); $('hs-rows').classList.add('pp-dim');
    fetch(`${API}/api/rewards${q ? '?' + q : ''}`, { signal: RW.ctrl.signal })
      .then((r) => { if (!r.ok) throw new Error('API returned ' + r.status); return r.json(); })
      .then((d) => { RW.data = d; RW.hshown = 100; $('rw-win').classList.remove('pp-dim'); $('hs-rows').classList.remove('pp-dim'); drawRewards(); })
      .catch((e) => { if (e.name !== 'AbortError') showError('Could not load rewards: ' + e.message); });
  }
  function drawRewards() {
    const d = RW.data; if (!d) return;
    const s = d.summary;
    if (!d.file_found) showError('Reward file "Technosport_Reward Details (3).xlsx" was not found in the data folder.');
    $('rw-awarded').textContent = fmt(s.awarded); $('rw-planned').textContent = fmt(s.planned);
    const mmt = d.prizes.filter((p) => p.prize === 'MMT voucher');
    const sum = (arr, k) => arr.reduce((a, p) => a + p[k], 0);
    $('rw-mmt').textContent = fmt(sum(mmt, 'awarded')); $('rw-mmt-plan').textContent = fmt(sum(mmt, 'planned'));
    $('rw-mmt-sent').textContent = fmt(sum(mmt, 'Delivered'));
    $('rw-delivered').textContent = fmt(s.delivered); $('rw-verified').textContent = fmt(sum(d.prizes, 'Verified'));
    $('rw-hotstar').textContent = fmt(s.hotstar); $('rw-approved').textContent = fmt(s.approved_customers);
    // warnings
    const f = d.flags, lines = [];
    const flag = (key, n, text) => {
      const li = el('li');
      if (!n) { li.append(el('span', 'pp-sub', '✓ ' + text.replace('{n}', 'No'))); return li; }
      const a = el('a', null, text.replace('{n}', fmt(n))); a.href = '#rewards';
      a.addEventListener('click', (e) => { e.preventDefault(); RW.check = key; RW.prize = ''; RW.week = ''; drawWinners(); $('rw-win-card').scrollIntoView({ behavior: 'smooth' }); });
      li.append(el('b', null, '⚠ '), a); return li;
    };
    lines.push(flag('not_approved', f.not_approved, '{n} winners whose bill is not approved in the customer file (still Pending) — approve or reject the bill before sending the prize'));
    lines.push(flag('not_in_file', f.not_in_file, `{n} winners drawn after ${f.customer_file_last_day} are not in the customer file yet — load a newer export to check their bills`));
    lines.push(flag('multi_store', f.multi_store, '{n} stores have 2 or more winners — check the entries are genuine customers'));
    lines.push(flag('tn_no_answer', f.tn_no_answer, '{n} Tamil Nadu winners without a skill answer'));
    const hsFlag = (key, n, text) => {
      const li = el('li');
      if (!n) { li.append(el('span', 'pp-sub', '✓ ' + text.replace('{n}', 'No'))); return li; }
      const a = el('a', null, text.replace('{n}', fmt(n))); a.href = '#rewards';
      a.addEventListener('click', (e) => { e.preventDefault(); RW.hcheck = key; RW.hshown = 100; drawHotstar(); $('rw-hs-card').scrollIntoView({ behavior: 'smooth' }); });
      li.append(el('b', null, '⚠ '), a); return li;
    };
    lines.push(hsFlag('Email domain looks mistyped', f.hs_email, 'Jio Hotstar list: {n} customers have a mistyped email (gamil.com, gmail.con…) — send their code by SMS'));
    $('rw-flags').replaceChildren(...lines);
    // plan table
    $('rw-legend').replaceChildren(...d.steps.map((st) => { const sp = el('span'); const i = el('i', 'pp-sw'); i.style.background = stepColor(st); sp.append(i, st); return sp; }));
    $('rw-plan').replaceChildren(...d.prizes.map((p) => {
      const tr = el('tr'); tr.className = 'pp-click';
      const st = el('div', 'pp-stack');
      d.steps.forEach((k) => { if (p[k]) { const seg = el('div'); seg.style.flex = p[k]; seg.style.background = stepColor(k); seg.title = `${k}: ${fmt(p[k])}`; st.append(seg); } });
      if (!p.awarded) st.append(el('span', 'pp-sub', 'none yet'));
      const td = el('td'); td.append(st);
      tr.append(el('td', null, p.prize), el('td', null, p.pool), el('td', null, p.draw), el('td', 'r', fmt(p.planned)), el('td', 'r', fmt(p.awarded)), el('td', 'r', fmt(p.planned - p.awarded)), td);
      tr.title = 'Click to list these winners';
      tr.addEventListener('click', () => { RW.prize = p.prize; RW.check = ''; RW.week = ''; RW.pool = p.pool; drawWinners(); $('rw-win-card').scrollIntoView({ behavior: 'smooth' }); });
      return tr;
    }));
    $('rw-weeks').replaceChildren(...d.weeks.map((w) => {
      const tr = el('tr'); tr.className = 'pp-click';
      tr.append(el('td', null, w.week), ...RW_PRIZES.map(([p]) => {
        const v = w[p]; const td = el('td', 'r', v.planned ? `${fmt(v.awarded)} / ${fmt(v.planned)}` : '—');
        if (v.planned && v.awarded >= v.planned) td.classList.add('pp-done');
        return td;
      }));
      tr.addEventListener('click', () => { RW.week = RW.week === w.week ? '' : w.week; RW.check = ''; RW.pool = ''; drawWinners(); $('rw-win-card').scrollIntoView({ behavior: 'smooth' }); });
      return tr;
    }));
    drawWinners(); drawHotstar();
  }
  function rwRows() {
    const q = RW.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return RW.data.winners.filter((r) => (!RW.prize || r.prize === RW.prize) && (!RW.pool || r.pool === RW.pool) && (!RW.week || r.week_label === RW.week) &&
      (!RW.check || RW_CHECKS[RW.check][1](r)) &&
      (!q.length || q.every((w) => [r.name, r.mobile, r.email, r.store, r.store_city, r.state, r.rsm, r.prize].join(' ').toLowerCase().includes(w))));
  }
  function drawWinners() {
    if (!RW.data) return;
    const all = RW.data.winners;
    const chip = (label, n, on, fn) => {
      const b = el('button', 'pp-schip' + (on ? ' on' : '')); b.type = 'button'; b.setAttribute('aria-pressed', on);
      b.append(label, el('small', null, fmt(n))); b.addEventListener('click', fn); return b;
    };
    $('rw-prize').replaceChildren(chip('All prizes', all.length, !RW.prize, () => { RW.prize = ''; RW.pool = ''; drawWinners(); }),
      ...RW_PRIZES.map(([p, lab]) => chip(lab, all.filter((r) => r.prize === p).length, RW.prize === p, () => { RW.prize = RW.prize === p ? '' : p; RW.pool = ''; drawWinners(); })),
      ...['ROI', 'TN'].map((pl) => chip(pl === 'TN' ? 'TN pool' : 'ROI pool', all.filter((r) => r.pool === pl && (!RW.prize || r.prize === RW.prize)).length, RW.pool === pl, () => { RW.pool = RW.pool === pl ? '' : pl; drawWinners(); })));
    $('rw-check').replaceChildren(chip('Any check', all.length, !RW.check, () => { RW.check = ''; drawWinners(); }),
      ...Object.entries(RW_CHECKS).map(([k, [lab, fn]]) => chip(lab, all.filter(fn).length, RW.check === k, () => { RW.check = RW.check === k ? '' : k; drawWinners(); })),
      ...(RW.week ? [chip(`${RW.week} ✕`, all.filter((r) => r.week_label === RW.week).length, true, () => { RW.week = ''; drawWinners(); })] : []));
    const rows = rwRows();
    $('rw-count').textContent = `${fmt(rows.length)} winners`;
    const tb = $('rw-win');
    if (!rows.length) { tb.replaceChildren(el('tr', null)); tb.firstChild.append(Object.assign(el('td', 'pp-empty', 'No winners for this selection.'), { colSpan: 12 })); return; }
    tb.replaceChildren(...rows.map((r) => {
      const tr = el('tr');
      const bc = el('td'); const t = el('span', 'pp-stag'); const i = el('i');
      i.style.background = r.bill_check === 'Approved' ? 'var(--good)' : r.bill_check === 'Not approved' ? 'var(--bad)' : 'var(--muted)';
      t.append(i, r.bill_check === 'Approved' ? 'Approved' : r.bill_check === 'Not approved' ? `Not approved (${r.statuses})` : 'Not in file yet'); bc.append(t);
      const sg = el('td'); const t2 = el('span', 'pp-stag'); const i2 = el('i'); i2.style.background = stepColor(r.fulfilment); i2.style.outline = '1px solid var(--line)';
      t2.append(i2, r.fulfilment + (r.delivery_status ? ` · ${r.delivery_status}` : '') + (r.voucher_status ? ` · ${r.voucher_status}` : '')); sg.append(t2);
      const store = el('td', null, r.store || '—'); if (r.store_winners > 1) store.append(el('small', 'pp-sub', ` · ${r.store_winners} winners`));
      const ans = el('td', 'pp-wrap', r.skill_answer || (r.pool === 'TN' ? 'missing' : '—'));
      tr.append(el('td', null, r.draw_label), el('td', null, (r.week_label || '').split(' · ')[0]), el('td', null, r.prize), el('td', null, r.pool),
        el('td', null, r.name || '—'), el('td', null, r.mobile || '—'), store, el('td', null, r.state), el('td', null, r.rsm), bc, sg, ans);
      return tr;
    }));
  }
  function hsRows() {
    const q = RW.hq.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return RW.data.hotstar.filter((r) => (!RW.hcheck || r.check === RW.hcheck) && (!q.length || q.every((w) => [r.name, r.mobile, r.email, r.store, r.city, r.state, r.rsm].join(' ').toLowerCase().includes(w))));
  }
  function miniBars(box, items) {
    const max = d3.max(items, (x) => x.n) || 1;
    if (!items.length) { $(box).replaceChildren(el('p', 'pp-empty', 'Nobody for these filters.')); return; }
    $(box).replaceChildren(...items.map((x) => {
      const row = el('div', 'pp-hub pp-tbar'); const bar = el('div', 'pp-stack'); const seg = el('div');
      seg.style.width = `${(x.n / max) * 100}%`; seg.style.background = 'var(--s1)'; bar.append(seg);
      row.append(el('span', 'pp-tname', x.label), bar, el('span', 'pp-num', fmt(x.n))); return row;
    }));
  }
  function drawHotstar() {
    const d = RW.data; if (!d) return;
    miniBars('rw-hs-states', d.hotstar_by_state.map((x) => ({ label: x.state, n: x.count })));
    const wk = d3.rollups(d.hotstar, (v) => v.length, (r) => r.week).sort((a, b) => String(a[0]).localeCompare(String(b[0]), undefined, { numeric: true }));
    miniBars('rw-hs-weeks', wk.map(([k, n]) => ({ label: String(k).replace(' · ', ' (') + (String(k).includes(' · ') ? ')' : ''), n })));
    const rows = hsRows();
    $('hs-count').textContent = `${fmt(rows.length)} customers get Jio Hotstar`;
    const ht = $('hs-checktag'); ht.hidden = !RW.hcheck; ht.textContent = `${RW.hcheck} ✕`;
    $('hs-rows').replaceChildren(...rows.slice(0, RW.hshown).map((r) => {
      const tr = el('tr');
      tr.append(el('td', null, r.first_approved), el('td', null, r.name || '—'), el('td', null, r.mobile), el('td', null, r.email || '—'), el('td', null, r.store || '—'),
        el('td', null, r.city || '—'), el('td', null, r.state), el('td', null, r.rsm), el('td', 'r', fmt(r.approved_entries)));
      const ck = el('td'); if (r.check) { const t = el('span', 'pp-stag'); const i = el('i'); i.style.background = 'var(--warn)'; t.append(i, r.check); ck.append(t); } else ck.textContent = '—';
      tr.append(ck);
      return tr;
    }));
    const more = $('hs-more'); more.hidden = rows.length <= RW.hshown;
    more.textContent = `Show more (${fmt(Math.min(100, rows.length - RW.hshown))} of ${fmt(rows.length - RW.hshown)} remaining)`;
  }
  function csvDownload(name, cols, rows) {
    const esc = (v) => { const t = v == null ? '' : String(v); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
    const lines = [cols.map((c) => c[1]).join(',')].concat(rows.map((r) => cols.map((c) => esc(c[0] === 'mobile' && r.mobile ? '="' + r.mobile + '"' : r[c[0]])).join(',')));
    const url = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    const a = el('a'); a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function initRewards() {
    let t1, t2;
    $('rw-q').addEventListener('input', (e) => { clearTimeout(t1); t1 = setTimeout(() => { RW.q = e.target.value; if (RW.data) drawWinners(); }, 200); });
    $('hs-q').addEventListener('input', (e) => { clearTimeout(t2); t2 = setTimeout(() => { RW.hq = e.target.value; RW.hshown = 100; if (RW.data) drawHotstar(); }, 200); });
    $('hs-more').addEventListener('click', () => { RW.hshown += 100; drawHotstar(); });
    $('hs-checktag').addEventListener('click', () => { RW.hcheck = ''; RW.hshown = 100; drawHotstar(); });
    $('rw-csv').addEventListener('click', () => RW.data && csvDownload('powerplay_reward_winners.csv', [['draw_label', 'Draw date'], ['week_label', 'Week'], ['prize', 'Prize'], ['pool', 'Pool'],
      ['name', 'Name'], ['mobile', 'Mobile'], ['email', 'Email'], ['store', 'Store'], ['store_city', 'Store city'], ['state', 'State'], ['rsm', 'RSM'], ['distributor', 'Distributor'], ['bill_check', 'Bill check'],
      ['statuses', 'Statuses in customer file'], ['fulfilment', 'Stage'], ['delivery_status', 'Delivery status'], ['voucher_status', 'Voucher email'], ['address', 'Address'], ['skill_answer', 'Skill answer (TN)']], rwRows()));
    $('hs-csv').addEventListener('click', () => RW.data && csvDownload('powerplay_jio_hotstar.csv', [['first_approved', 'First approved bill'], ['name', 'Name'], ['mobile', 'Mobile'], ['email', 'Email'],
      ['store', 'Store'], ['city', 'City'], ['state', 'State'], ['region', 'Region'], ['rsm', 'RSM'], ['distributor', 'Distributor'], ['approved_entries', 'Approved bills'], ['week', 'Week'], ['check', 'Check']], hsRows().map((r) => ({ ...r, reward: 'Jio Hotstar' }))));
  }

  // ================================================================ light / dark theme
  function setTheme(t) {
    if (t === 'light' || t === 'dark') { document.documentElement.dataset.theme = t; localStorage.setItem('pp-theme', t); }
    else { delete document.documentElement.dataset.theme; localStorage.removeItem('pp-theme'); t = 'auto'; }
    document.querySelectorAll('[data-theme-set]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.themeSet === t));
  }
  document.querySelectorAll('[data-theme-set]').forEach((b) => b.addEventListener('click', () => setTheme(b.dataset.themeSet)));
  setTheme(localStorage.getItem('pp-theme') || 'auto');

  // ================================================================ modules (left nav)
  // One module is shown at a time; the URL hash remembers it (#funnel, #geo, ...). Filters live in the query string.
  const MODULES = [...document.querySelectorAll('.pp-module')].map((m) => m.id.slice(2));
  function showModule(push) {
    const id = MODULES.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'overview';
    document.querySelectorAll('.pp-module').forEach((m) => { m.hidden = m.id !== 'm-' + id; });
    document.querySelectorAll('#nav a').forEach((a) => {
      if (a.dataset.m === id) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    const mod = $('m-' + id);
    $('m-title').textContent = mod.dataset.title;
    $('crumb').textContent = mod.dataset.group;
    document.title = mod.dataset.title + ' · Powerplay promo command center';
    if (push) window.scrollTo(0, 0);
    render();   // charts measure their container, so draw them once the module is visible
    if (id === 'customers') loadCustomers();
    if (id === 'activation') loadRetailers();
    if (id === 'rewards') loadRewards();
    if (id === 'kits' && KD.sel) kdLoad(false);
    flushScroll();
  }
  window.addEventListener('hashchange', () => showModule(true));

  // Overview "Retailer target list": a click presets the activation list, then opens that module at the right card
  let pendingScroll = null;
  function goTarget(ds) {
    RA.act = ds.raAct ? [ds.raAct] : [];
    RA.kit = ds.raKit || ''; $('ra-kit').value = RA.kit;
    RA.hub = ds.hub || ''; RA.q = ''; $('ra-q').value = ''; RA.shown = 100;
    if (ds.state && !F.state.includes(ds.state)) { F.state = [...F.state, ds.state]; changed(); }
    if (RA.data) drawRetailerList();
    pendingScroll = ds.goto;
    if (location.hash === '#activation') showModule(false); else location.hash = '#activation';
  }
  document.addEventListener('click', (e) => {
    const a = e.target.closest('[data-goto]');
    if (!a || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault(); goTarget(a.dataset);
  });
  function flushScroll() {
    if (!pendingScroll) return;
    const card = $(pendingScroll); pendingScroll = null;
    requestAnimationFrame(() => {
      card.scrollIntoView({ behavior: 'smooth', block: 'start' });
      card.classList.remove('pp-flash'); void card.offsetWidth; card.classList.add('pp-flash');
    });
  }
  initStores(); initCustomers(); initActivation(); initKits(); initKitDetail(); initRewards();   // controls work even while the server is still loading data
  showModule(false);

  let resizeTimer;
  window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(render, 150); });

  fetch(`${API}/api/options`)
    .then((r) => { if (!r.ok) throw new Error('API returned ' + r.status); return r.json(); })
    .then((o) => { OPT = o; initFilters(); load(); })
    .catch((e) => showError('Could not load filter options from the API: ' + e.message));
})();
