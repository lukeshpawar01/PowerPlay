/* Powerplay dashboard frontend.
   Filters (dates, region, RSM, ASM, state) are sent to the backend, which returns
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
  const F = { start: '', end: '', region: [], rsm: [], asm: [], state: [] };

  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const addDays = (s, n) => { const d = parse(s); d.setUTCDate(d.getUTCDate() + n); return d3.utcFormat('%Y-%m-%d')(d); };
  const toggle = (arr, v) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);

  // ================================================================ filters
  const PRESETS = {
    all: () => ['', ''],
    w1: () => ['2026-12-02', '2026-12-08'],
    w2: () => ['2026-12-09', '2026-12-13'],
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
  function asmItems() {
    return OPT.asms
      .filter((a) => !F.rsm.length || F.rsm.includes(a.rsm))
      .filter((a) => !F.region.length || F.region.includes(regionOf(a.state)))
      .filter((a) => !F.state.length || F.state.includes(a.state))
      .map((a) => ({ value: a.asm, label: a.asm, sub: a.state === 'Unknown' ? a.rsm : `${a.rsm} · ${a.state}` }));
  }
  function stateItems() {
    return OPT.states
      .filter((s) => !F.rsm.length || F.rsm.includes(s.rsm))
      .filter((s) => !F.region.length || F.region.includes(s.region))
      .map((s) => ({ value: s.state, label: s.state, sub: s.rsm }));
  }
  const rsmItems = () => OPT.rsms.map((r) => ({ value: r, label: r, sub: OPT.states.filter((s) => s.rsm === r).length + ' states' }));
  const regionItems = () => OPT.regions.map((r) => ({ value: r, label: r, sub: OPT.states.filter((s) => s.region === r).length + ' states' }));
  const ITEMS = { region: regionItems, rsm: rsmItems, asm: asmItems, state: stateItems };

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
    $('f-chips').replaceChildren(...chips);
  }

  function query() {
    const p = new URLSearchParams();
    if (F.start) p.set('start', F.start);
    if (F.end) p.set('end', F.end);
    for (const k of ['region', 'rsm', 'asm', 'state']) if (F[k].length) p.set(k, F[k].join(','));
    return p.toString();
  }

  let debounce;
  function changed() {
    prune();
    syncControls();
    const q = query();
    history.replaceState(null, '', q ? '?' + q : location.pathname);
    clearTimeout(debounce);
    debounce = setTimeout(load, 200);
  }

  function initFilters() {
    const p = new URLSearchParams(location.search);
    F.start = p.get('start') || ''; F.end = p.get('end') || '';
    for (const k of ['region', 'rsm', 'asm', 'state']) F[k] = (p.get(k) || '').split(',').filter(Boolean);

    for (const id of ['f-start', 'f-end']) { $(id).min = OPT.date_min; $(id).max = OPT.date_max; }
    $('f-preset').addEventListener('change', (e) => {
      if (e.target.value === 'custom') { $('f-start').focus(); return; }
      [F.start, F.end] = PRESETS[e.target.value](); changed();
    });
    $('f-start').addEventListener('change', (e) => { F.start = e.target.value; if (F.end && F.start > F.end) F.end = F.start; changed(); });
    $('f-end').addEventListener('change', (e) => { F.end = e.target.value; if (F.start && F.end < F.start) F.start = F.end; changed(); });
    document.querySelectorAll('.pp-ms').forEach(makeMS);
    $('f-reset').addEventListener('click', () => { Object.assign(F, { start: '', end: '', region: [], rsm: [], asm: [], state: [] }); changed(); });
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
    if (!data.length) return empty(box, 'No registrations in this date range (the customer file covers 2–13 Dec).');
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

  function drawStores() {
    const tb = $('stores');
    if (!DATA.stores.length) return emptyRow(tb, 9);
    tb.replaceChildren(...DATA.stores.map((d) => {
      const tr = el('tr');
      tr.append(cell(d.rank, 'r'), cell(d.store), cell(d.city), cell(d.state), cell(fmt(d.registrations), 'r'), cell(fmt(d.completed), 'r'), cell(fmt(d.approved), 'r'), cell(fmt(d.pending), 'r'), cell(pct(d.completion_rate), 'r'));
      return tr;
    }));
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

  function drawDispatch() {
    const box = $('dispatch');
    if (!DATA.dispatch.length) return empty(box, 'No kits shipped to the selected states.');
    box.replaceChildren();
    const segs = [['delivered', 'Delivered', C.good], ['out_for_delivery', 'Out for delivery', C.s1], ['in_transit', 'In transit', C.warn], ['failed_rto', 'RTO / not delivered', C.bad], ['no_status', 'No status', C.muted]];
    const tp = tip(box);
    for (const d of DATA.dispatch) {
      const row = el('div', 'pp-hub');
      const lab = el('div'); lab.append(el('div', null, d.hub), el('div', 'pp-sub', fmt(d.shipped) + ' kits'));
      const st = el('div', 'pp-stack');
      for (const [k, label, color] of segs) {
        if (!d[k]) continue;
        const s = el('div'); s.style.flex = String(d[k]); s.style.background = color;
        s.addEventListener('pointermove', (ev) => tp.show(ev, `${d.hub} · ${label}`, [`${fmt(d[k])} of ${fmt(d.shipped)} kits (${pct(d[k] / d.shipped)})`]));
        s.addEventListener('pointerleave', () => tp.hide());
        st.append(s);
      }
      const v = el('div', 'pp-num', pct(d.delivery_rate));
      if (d.delivery_rate < 0.7) v.style.color = C.bad;
      row.append(lab, st, v); box.append(row);
    }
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
    drawFunnel();
    vbars($('basket'), DATA.basket, 'skus_per_bill', 'registrations', String, (d) => [`${d.skus_per_bill} SKUs on the bill`, [`${fmt(d.registrations)} registrations`]]);
    drawDaily();
    drawStates();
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
      .then((d) => { DATA = d; showError(''); render(); document.body.classList.remove('is-loading'); })
      .catch((e) => { if (e.name !== 'AbortError') { showError('Could not load data from the API: ' + e.message); document.body.classList.remove('is-loading'); } });
  }

  let resizeTimer;
  window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(render, 150); });

  fetch(`${API}/api/options`)
    .then((r) => { if (!r.ok) throw new Error('API returned ' + r.status); return r.json(); })
    .then((o) => { OPT = o; initFilters(); load(); })
    .catch((e) => showError('Could not load filter options from the API: ' + e.message));
})();
