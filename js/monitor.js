/*
 * monitor.js - the "bedside monitor" engine.
 *
 * Draws up to three traces (Activity, Exposure, Health) that sweep across the
 * screen like a patient monitor, plus the alarm banner, machine cards, recent
 * activity and (for the mockup) the situation buttons.
 *
 * The engine knows nothing about where data comes from. It is handed a
 * "model" object that holds machines, groups, a log and the activity planned
 * for the current sweep. The mockup's model is the simulator (simulator.js);
 * the live view will get a model fed by real data.
 *
 * One sweep across the screen = one update (15 seconds by default). When the
 * sweep starts again the engine asks the model for the next update.
 */
(function () {
  'use strict';

  var N = 600;          // samples across the screen
  var GAP = 14;         // blank gap ahead of the sweep, like a real monitor
  var FRAME_MS = 50;    // 20 frames a second
  var PANEL_MS = 250;   // how often the text panels refresh
  var ACT_LABEL = 'Activity in last 24 hours';
  var DAY_MS = 24 * 60 * 60 * 1000;
  var MAX_ROWS = 500;   // most lines the activity list shows at once
  var SVGNS = 'http://www.w3.org/2000/svg';

  var COLORS = { act: '#FF5D73', watch: '#F5B841', good: '#3DDC97' };

  var LANE_DEFS = {
    activity: {
      name: 'ACTIVITY', color: '#DCE6F2', unit: 'activity in the last 15 min',
      desc: 'Something happened. Spike height shows how serious.'
    },
    exposure: {
      name: 'EXPOSURE', color: '#B9A3FF', unit: 'open issues',
      desc: 'Openings that stay until fixed.'
    },
    health: {
      name: 'HEALTH', color: '#62C6FF', unit: 'machines reporting',
      desc: 'Is monitoring working? One beat per check-in.'
    }
  };

  var SPIKE = [0.25, 0.7, 1, 0.55, -0.2, -0.05];
  var RANK = { none: 0, watch: 1, act: 2 };
  var ORDER = { act: 3, watch: 2, good: 1, calm: 0 };

  // ---- small DOM helpers ------------------------------------------------
  function h(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function s(tag, attrs) {
    var e = document.createElementNS(SVGNS, tag);
    for (var k in attrs) e.setAttribute(k, attrs[k]);
    return e;
  }
  function colorOf(state) { return COLORS[state] || null; }
  // Today: 3:04:05 PM. Earlier (the list goes back 24 hours): Tue 3:04 PM.
  function timeText(t) {
    var d = new Date(t);
    if (d.toDateString() !== new Date().toDateString()) {
      return d.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
    }
    return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
  }

  function shortTime(t) {
    var d = new Date(t), now = new Date();
    var opts = { hour: 'numeric', minute: '2-digit' };
    if (d.toDateString() !== now.toDateString()) opts.weekday = 'short';
    return d.toLocaleString([], opts);
  }
  function agoText(t) {
    var m = Math.max(0, Math.round((Date.now() - t) / 60000));
    if (m < 1) return 'just now';
    if (m < 60) return m + ' min ago';
    var hr = Math.floor(m / 60); m = m % 60;
    if (hr < 24) return hr + ' h' + (m ? ' ' + m + ' min' : '') + ' ago';
    var d = Math.floor(hr / 24); hr = hr % 24;
    return d + (d === 1 ? ' day' : ' days') + (hr ? ' ' + hr + ' h' : '') + ' ago';
  }
  function lowerFirst(x) { return x ? x.charAt(0).toLowerCase() + x.slice(1) : x; }
  // Fill a list only when its items change, so it doesn't flicker.
  function setList(el, items) {
    var key = JSON.stringify(items || []);
    if (el._key === key) return;
    el._key = key;
    el.textContent = '';
    (items || []).forEach(function (t) { el.appendChild(h('li', null, t)); });
  }

  function hash(n) { var x = Math.sin(n * 12.9898) * 43758.5453; return x - Math.floor(x); }

  function ecg(p) {
    if (p < 5) return 0.12 * Math.sin(Math.PI * p / 5);
    if (p === 6) return -0.1;
    if (p === 7) return 0.95;
    if (p === 8) return -0.28;
    if (p >= 12 && p < 20) return 0.22 * Math.sin(Math.PI * (p - 12) / 8);
    return 0;
  }

  // Exposure count for one machine at sample i: glides from its previous
  // value to its new one over the rest of the sweep.
  function expAt(m, i) {
    if (i <= m.expStart) return m.expPrev;
    var p = Math.min(1, (i - m.expStart) / Math.max(1, N - m.expStart));
    var k = p * p * (3 - 2 * p);
    return m.expPrev + (m.expTarget - m.expPrev) * k;
  }

  function VitalMonitor(root, model, opts) {
    opts = opts || {};
    this.root = root;
    this.model = model;
    this.lanes = opts.lanes || ['activity', 'exposure', 'health'];
    this.sweep = Math.min(60, Math.max(5, Number(opts.sweepSeconds) || 15));
    this.view = { type: 'all' };
    this.selected = null;   // id of the Recent-activity line shown in "About this activity"
    this.cursor = 0;
    this.acc = 0;
    this.buf = { activity: new Array(N), exposure: new Array(N), health: new Array(N) };
    this.timers = [];
    // No clusters (the Live view): show every machine's card directly.
    this.flat = !model.groups || model.groups.length === 0;
    model.tick(0, N);
    this.build();
    this.prefill();
    this.renderCrumbs();
    this.draw();
    this.updatePanels();
  }

  var P = VitalMonitor.prototype;

  P.windowMs = function () { return 4 * this.sweep * 1000; };

  P.scopeMachines = function () {
    var v = this.view, ms = this.model.machines;
    if (v.type === 'group') return ms.filter(function (m) { return m.group === v.id; });
    if (v.type === 'machine') return ms.filter(function (m) { return m.id === v.id; });
    return ms;
  };

  P.backOnline = function (m) { return this.model.tickNo - m.cameBackTick <= 2; };

  // ---- the traces -------------------------------------------------------
  P.sample = function (i, prefill) {
    var self = this, model = this.model;
    var ms = this.scopeMachines();
    var ids = {};
    ms.forEach(function (m) { ids[m.id] = true; });
    var nz = function () { return (Math.random() - 0.5) * 0.035; };

    // Health: one heartbeat per second; beats drop out for machines that
    // stopped reporting; a flat line when none report.
    var total = ms.length;
    var rep = ms.filter(function (m) { return m.online; }).length;
    // Red only when a critical machine is silent; amber when the silent
    // ones are machines that may simply be asleep or switched off.
    var critOff = ms.some(function (m) { return !m.online && m.critical; });
    var hs;
    if (rep === 0) {
      hs = { v: nz() * 0.5, c: critOff ? 'act' : 'watch' };
    } else {
      var frac = (total - rep) / total;
      var k = Math.floor(i / 40);
      var dropped = frac > 0 && hash(k * 7 + model.tickNo * 131) < frac;
      var back = ms.some(function (m) { return self.backOnline(m); });
      hs = { v: (dropped ? 0 : ecg(i % 40)) + nz(), c: frac > 0 ? (critOff ? 'act' : 'watch') : (back ? 'good' : 'base') };
    }

    // Activity: a spike per alert; height = Wazuh level, colour = answer.
    var ev = nz() * 0.6, best = 0;
    model.sweepActivity.forEach(function (e) {
      if (!ids[e.m]) return;
      if (prefill && e.idx >= self.cursor) return;
      var d = i - e.idx;
      if (d >= 0 && d < SPIKE.length) {
        var val = SPIKE[d] * e.level / 15;
        if (Math.abs(val) > Math.abs(ev)) ev = val;
        if (RANK[e.verdict] > best) best = RANK[e.verdict];
      }
    });

    // Exposure: a slow wave whose height follows the open-issue count.
    var tot = 0, trend = 0;
    ms.forEach(function (m) { tot += expAt(m, i); trend += m.expTarget - m.expPrev; });
    var lvl = Math.min(1, tot / (34 * Math.max(1, ms.length)));
    var ph = (i % 60) / 60;
    var pl = Math.pow(Math.max(0, Math.sin(2 * Math.PI * ph)), 1.6) + 0.18 * Math.max(0, Math.sin(4 * Math.PI * ph - 1));

    return {
      health: hs,
      activity: { v: ev, c: ['base', 'watch', 'act'][best] },
      exposure: { v: 0.08 + lvl * 0.55 + 0.22 * pl + nz() * 0.3, c: trend < -0.01 ? 'good' : (trend > 0.01 ? 'watch' : 'base') }
    };
  };

  P.store = function (i, smp) {
    this.buf.health[i] = smp.health;
    this.buf.activity[i] = smp.activity;
    this.buf.exposure[i] = smp.exposure;
  };

  P.writeSample = function (i) {
    var model = this.model;
    model.sweepActivity.forEach(function (e) {
      if (!e.fired && e.idx <= i) { e.fired = true; model.addLog(e.m, 'activity', e.verdict, e.text, e.t, e.n, e.info || { level: e.level }); }
    });
    this.store(i, this.sample(i, false));
  };

  // Fill the whole screen at once (on start and when the view changes), so
  // a new view never starts blank.
  P.prefill = function () {
    for (var i = 0; i < N; i++) this.store(i, this.sample(i, true));
  };

  P.frame = function () {
    this.acc += N / (this.sweep * 1000 / FRAME_MS);
    while (this.acc >= 1) {
      this.acc -= 1;
      this.writeSample(this.cursor);
      this.cursor += 1;
      if (this.cursor >= N) {
        this.cursor = 0;
        this.model.machines.forEach(function (m) { m.expPrev = m.expTarget; m.expStart = 0; });
        this.model.tick(0, N);
      }
    }
    this.draw();
  };

  P.buildPath = function (arr, key) {
    var c = this.cursor;
    var map = key === 'health' ? function (v) { return 68 - v * 58; }
      : key === 'activity' ? function (v) { return 84 - v * 72; }
      : function (v) { return 94 - v * 84; };
    var d = { base: '', watch: '', act: '', good: '' };
    var prev = null;
    for (var i = 0; i < N; i++) {
      var inGap = ((i - c + N) % N) < GAP;
      var smp = arr[i];
      if (inGap || !smp) { prev = null; continue; }
      var y = map(smp.v).toFixed(1);
      if (prev && prev.c === smp.c) d[smp.c] += ' L' + i + ' ' + y;
      else if (prev) d[smp.c] += ' M' + (i - 1) + ' ' + prev.y + ' L' + i + ' ' + y;
      else d[smp.c] += ' M' + i + ' ' + y;
      prev = { c: smp.c, y: y };
    }
    return d;
  };

  P.draw = function () {
    var self = this;
    this.lanes.forEach(function (key) {
      var L = self.dom.lanes[key];
      var d = self.buildPath(self.buf[key], key);
      ['base', 'good', 'watch', 'act'].forEach(function (c) { L.paths[c].setAttribute('d', d[c] || 'M0 -10'); });
      L.cur.setAttribute('x1', self.cursor);
      L.cur.setAttribute('x2', self.cursor);
    });
  };

  // ---- statuses -------------------------------------------------------------
  P.mStatus = function (m) {
    if (!m.online) return m.critical ? 'act' : 'watch';
    var now = Date.now(), W = this.windowMs(), worst = 'calm';
    var log = this.model.log;
    for (var j = 0; j < log.length; j++) {
      var l = log[j];
      if (now - l.t >= W) break;
      if (l.m !== m.id || l.kind === 'health') continue;
      if (l.verdict === 'act') return 'act';
      if (l.verdict === 'watch') worst = 'watch';
    }
    if (worst === 'watch') return 'watch';
    if (m.expTarget < m.expPrev - 0.01 || this.backOnline(m)) return 'good';
    return 'calm';
  };

  // ---- building the page ----------------------------------------------------
  P.build = function () {
    var self = this, model = this.model, dom = this.dom = {};
    var root = this.root;
    root.textContent = '';
    var wrap = h('div', 'monitor');

    // Header: scope title, breadcrumbs, last update
    var head = h('header', 'mon-head');
    var left = h('div');
    var h1 = h('h1');
    dom.title = h('span');
    dom.sub = h('span', 'sub');
    h1.append(dom.title, ' ', dom.sub);
    dom.crumbs = h('nav', 'crumbs');
    dom.crumbs.setAttribute('aria-label', 'Where you are');
    left.append(h1, dom.crumbs);
    dom.updated = h('div', 'mon-meta mono');
    head.append(left, dom.updated);

    // Alarm banner
    dom.banner = h('div', 'banner');
    dom.banner.setAttribute('role', 'status');
    dom.bannerLabel = h('span', 'banner-label');
    dom.bannerText = h('span', 'banner-text');
    dom.bannerGo = h('button', 'banner-go');
    dom.bannerGo.type = 'button';
    dom.bannerGo.addEventListener('click', function () {
      if (dom.bannerGo.dataset.m) self.setView({ type: 'machine', id: dom.bannerGo.dataset.m });
    });
    dom.banner.append(dom.bannerLabel, dom.bannerText, dom.bannerGo);

    // "Why isn't it reporting?" - shown when one machine is on the monitor
    // and it isn't reporting. Filled from the machine's diagnosis (live
    // data) or pretend data (mockup).
    dom.why = h('section', 'why');
    dom.why.setAttribute('aria-live', 'polite');
    dom.why.hidden = true;
    var wh = h('div', 'why-head');
    dom.whyTitle = h('h2');
    wh.appendChild(dom.whyTitle);
    dom.whyCrit = h('span', 'why-crit', 'Critical machine');
    wh.appendChild(dom.whyCrit);
    if (model.simulated) wh.appendChild(h('span', 'why-sim', 'Simulated diagnosis'));
    dom.whyLast = h('p', 'why-last');
    dom.whyCause = h('p', 'why-cause');
    dom.whyDetail = h('p', 'why-detail');
    var cols = h('div', 'why-cols');
    var c1 = h('div'), c2 = h('div');
    dom.whySteps = h('ol');
    dom.whyChecks = h('ul');
    dom.whyChecksBox = c2;
    c1.append(h('h3', null, 'What to try'), dom.whySteps);
    c2.append(h('h3', null, 'What the monitor checked'), dom.whyChecks);
    cols.append(c1, c2);
    dom.why.append(wh, dom.whyLast, dom.whyCause, dom.whyDetail, cols);

    // "About this alert" - the knowledge base's explanation of the last
    // simulated alert, shown on that machine's screen (Mockup only)
    if (model.kb && model.kb.length) {
      var ep = dom.evp = h('section', 'why evp');
      ep.setAttribute('aria-live', 'polite');
      ep.hidden = true;
      var eh = h('div', 'why-head');
      eh.appendChild(h('h2', null, 'About this alert'));
      dom.evpRule = h('span', 'evp-tag mono');
      dom.evpKind = h('span', 'evp-tag');
      var sim = h('span', 'why-sim', 'Simulated alert');
      var x = h('button', 'evp-close', 'Close');
      x.type = 'button';
      x.addEventListener('click', function () { if (model.simAlert) model.simAlert.closed = true; self.updatePanels(); });
      var tags = h('div', 'evp-tags');
      tags.append(dom.evpRule, dom.evpKind, sim, x);
      eh.appendChild(tags);
      dom.evpWhen = h('p', 'why-last');
      // Is the private AI's answer the same as the knowledge base's?
      dom.evpVerdict = h('p', 'evp-verdict');

      // Side by side: the knowledge base's message (what the dashboard shows
      // today) and the private AI's own answer to the same alert (js/ai-demo.js,
      // made without seeing the knowledge base). One row per part, so the two
      // can be read across.
      var A = window.AI_DEMO;
      var cmp = h('div', 'cmp');
      var cmpHead = h('div', 'cmp-row cmp-heads');
      var kh = h('div', 'cmp-cell');
      kh.append(h('b', null, 'Knowledge base'), h('span', 'cmp-sub', 'the message the dashboard shows today'));
      var ahd = h('div', 'cmp-cell ai');
      ahd.appendChild(h('b', null, 'Private AI'));
      var RT = window.VITALS_LAB && window.VITALS_LAB.realTimeAI;
      dom.aiSub = h('span', 'cmp-sub', RT ? RT.model + (RT.think ? ' · reasoning ' + RT.think : '') + ' · real-time answers'
        : A ? A.model + (A.think ? ' · reasoning ' + A.think : '')
        : 'no answers generated yet');
      ahd.appendChild(dom.aiSub);
      cmpHead.append(kh, ahd);
      cmp.appendChild(cmpHead);
      dom.cmp = {};
      [['answer', ''], ['why', 'Why this answer'], ['meaning', 'What it means'],
       ['check', 'What to check'], ['todo', 'What to do']].forEach(function (r) {
        var row = h('div', 'cmp-row');
        var cells = {};
        ['kb', 'ai'].forEach(function (side) {
          var cell = h('div', 'cmp-cell' + (side === 'ai' ? ' ai' : ''));
          if (r[1]) cell.appendChild(h('h3', null, r[1]));
          var c = { cell: cell };
          if (r[0] === 'answer') {
            c.title = h('h3', 'evp-name');
            c.answer = h('span', 'evp-answer');
            var t = h('div', 'evp-title');
            t.append(c.title, c.answer);
            cell.appendChild(t);
          } else if (r[0] === 'check' || r[0] === 'todo') {
            c.list = h('ol');
            cell.appendChild(c.list);
          } else {
            c.text = h('p', r[0] === 'why' ? 'evp-reason' : 'why-detail');
            cell.appendChild(c.text);
          }
          row.appendChild(cell);
          cells[side] = c;
        });
        cells.row = row;
        dom.cmp[r[0]] = cells;
        cmp.appendChild(row);
      });
      dom.evpNote = h('p', 'evp-note');

      // What the AI was shown, and how it answered
      dom.aiFoot = h('div', 'cmp-foot');
      dom.aiShown = h('details', 'evp-shown');
      dom.aiShown.appendChild(h('summary', null, 'What the private AI was shown'));
      dom.aiShownNote = h('p', 'evp-note');
      dom.aiShownBody = h('dl');
      dom.aiShown.append(dom.aiShownNote, dom.aiShownBody);
      dom.aiFootNote = h('p', 'evp-note');
      dom.aiFoot.append(dom.aiShown, dom.aiFootNote);

      // The rest of the knowledge base's entry (the AI has no equivalent)
      var more = h('details', 'evp-more');
      more.appendChild(h('summary', null, 'More from the knowledge base'));
      var ec = h('div', 'why-cols');
      dom.evpBoxes = {};
      [['harmless', 'Often harmless because'], ['routine', 'No action needed when…'], ['warn', 'Act now if…']]
        .forEach(function (b) {
          var box = h('div');
          var list = h('ul');
          box.append(h('h3', null, b[1]), list);
          ec.appendChild(box);
          dom.evpBoxes[b[0]] = { box: box, list: list };
        });
      more.appendChild(ec);
      ep.append(eh, dom.evpWhen, dom.evpVerdict, cmp, dom.evpNote, dom.aiFoot, more);
    }

    // "About this activity" - opens in place of the "Activity in last 24
    // hours" card when one of its lines is clicked; "Back to..." returns.
    // The knowledge base's explanation, found by the line's title
    // (js/kb-explain.js). Live alerts carry only that title, so the page
    // explains the kind of alert, never this alert's own names or files.
    var ab = dom.about = h('section', 'why evp about activity');
    ab.setAttribute('aria-live', 'polite');
    ab.hidden = true;
    var abh = h('div', 'why-head');
    abh.appendChild(h('h2', null, 'About this activity'));
    dom.aboutKind = h('span', 'evp-tag');
    var abx = h('button', 'evp-close', '← Back to ' + ACT_LABEL);
    abx.type = 'button';
    abx.addEventListener('click', function () { self.selected = null; self.updatePanels(); });
    var abt = h('div', 'evp-tags');
    abt.append(dom.aboutKind, abx);
    abh.appendChild(abt);
    dom.aboutWhen = h('p', 'why-last');
    var abTitle = h('div', 'evp-title');
    dom.aboutTitle = h('h3', 'evp-name');
    dom.aboutAnswer = h('span', 'evp-answer');
    abTitle.append(dom.aboutTitle, dom.aboutAnswer);
    dom.aboutExtra = h('p', 'evp-reason');
    dom.aboutMeaning = h('p', 'why-detail');
    // This alert's own details, as Wazuh recorded them (live data only)
    dom.aboutOwn = h('div', 'about-own');
    dom.aboutOwnHead = h('h3');
    dom.aboutOwnBody = h('dl');
    dom.aboutOwn.append(dom.aboutOwnHead, dom.aboutOwnBody);
    var abCols = h('div', 'why-cols');
    dom.aboutBoxes = {};
    [['check', 'What to check', 'ol'], ['todo', 'What to do', 'ol'], ['harmless', 'Often harmless because', 'ul'],
     ['routine', 'No action needed when…', 'ul'], ['warn', 'Act now if…', 'ul']].forEach(function (b) {
      var box = h('div');
      var list = h(b[2]);
      box.append(h('h3', null, b[1]), list);
      abCols.appendChild(box);
      dom.aboutBoxes[b[0]] = { box: box, list: list };
    });
    dom.aboutNote = h('p', 'evp-note');
    ab.append(abh, dom.aboutWhen, abTitle, dom.aboutExtra, dom.aboutOwn, dom.aboutMeaning, abCols, dom.aboutNote);

    // The monitor screen
    var screen = h('section', 'screen');
    screen.setAttribute('aria-label', 'Vital signs');
    dom.lanes = {};
    this.lanes.forEach(function (key) {
      var def = LANE_DEFS[key];
      var row = h('div', 'lane');
      var lab = h('div', 'lane-label');
      var nm = h('div', 'lane-name', def.name);
      nm.style.color = def.color;
      lab.append(nm, h('div', 'lane-desc', def.desc));
      var tr = h('div', 'trace');
      var svg = s('svg', { viewBox: '0 0 600 100', preserveAspectRatio: 'none', role: 'img' });
      var cur = s('line', { x1: 0, x2: 0, y1: 0, y2: 100, 'class': 'cursor' });
      svg.appendChild(cur);
      var paths = {};
      ['base', 'good', 'watch', 'act'].forEach(function (c) {
        var p = s('path', { 'class': 'p-' + c, d: 'M0 -10' });
        if (c === 'base') p.style.stroke = def.color;
        paths[c] = p;
        svg.appendChild(p);
      });
      tr.appendChild(svg);
      var ro = h('div', 'readout');
      var value = h('div', 'value');
      var state = h('div', 'state');
      ro.append(value, h('div', 'unit', def.unit), state);
      row.append(lab, tr, ro);
      screen.appendChild(row);
      dom.lanes[key] = { svg: svg, cur: cur, paths: paths, value: value, state: state };
    });
    var legend = h('div', 'legend');
    [['Normal', LANE_DEFS.activity.color], ['Improving or back to normal', COLORS.good],
     ['Keep an eye on it', COLORS.watch], ['Act now', COLORS.act]].forEach(function (x) {
      var sp = h('span'); var i = h('i'); i.style.background = x[1]; sp.append(i, x[0]); legend.appendChild(sp);
    });
    legend.appendChild(h('span', 'note', 'One sweep across the screen = one ' + this.sweep + '-second update'));
    screen.appendChild(legend);

    // Machines, grouped
    var bottom = h('div', 'bottom');
    // Clusters: one tile each at the top level. Selecting a cluster opens
    // its machine cards underneath.
    var mach = h('section', 'machines');
    mach.setAttribute('aria-label', this.flat ? 'Machines' : 'Clusters');
    var mh = h('div', 'sec-head');
    mh.append(h('h2', null, this.flat ? 'Machines' : 'Clusters'),
      h('span', null, this.flat ? 'Pick a machine to put it on the monitor, or to see why it isn’t reporting' : 'Pick a cluster to see its machines'));
    var tiles = h('div', 'clusters');
    dom.groups = {};
    model.groups.forEach(function (g) {
      var count = model.machines.filter(function (m) { return m.group === g.id; }).length;
      var t = h('button', 'cluster');
      t.type = 'button';
      var st = h('span', 'card-status');
      var label = h('span');
      st.append(h('span', 'dot'), label);
      var stats = h('span', 'cluster-stats');
      var stats2 = h('span', 'cluster-stats');
      t.append(h('b', 'cluster-name', g.name), st, stats, stats2);
      t.addEventListener('click', function () { self.setView({ type: 'group', id: g.id }); });
      tiles.appendChild(t);
      dom.groups[g.id] = { btn: t, status: st, label: label, stats: stats, stats2: stats2, count: count };
    });

    var detail = h('div', this.flat ? 'detail flat' : 'detail');
    var dh = h('div', 'sec-head');
    dom.detailTitle = h('h2');
    var close = h('button', 'link-btn', 'Back to all clusters');
    close.type = 'button';
    close.addEventListener('click', function () { self.setView({ type: 'all' }); });
    if (!this.flat) dh.append(dom.detailTitle, close);
    var cards = h('div', 'cards');
    dom.cards = {};
    model.machines.forEach(function (m) {
      var c = h('button', 'card');
      c.type = 'button';
      var st = h('span', 'card-status');
      var label = h('span');
      st.append(h('span', 'dot'), label);
      var stats = h('span', 'card-stats');
      c.append(h('span', 'card-name', m.id), st, h('span', 'card-role', m.role), stats);
      c.addEventListener('click', function () { self.setView({ type: 'machine', id: m.id }); });
      cards.appendChild(c);
      dom.cards[m.id] = { btn: c, status: st, label: label, stats: stats };
    });
    if (this.flat) detail.append(cards);
    else detail.append(dh, cards);
    dom.detail = detail;
    if (this.flat) mach.append(mh, detail);
    else mach.append(mh, tiles, detail);

    // Activity in last 24 hours: compact rows, two columns on wide screens,
    // in a box that scrolls. Rows are made as they're needed.
    var act = dom.act = h('section', 'panel activity');
    act.setAttribute('aria-label', ACT_LABEL);
    var actHead = h('div', 'act-head');
    actHead.append(h('h2', null, ACT_LABEL));
    dom.actCount = h('span', 'act-count');
    actHead.append(dom.actCount);
    act.appendChild(actHead);
    dom.noActivity = h('p', null, 'Nothing in the last 24 hours in this view. New items appear as the trace draws them.');
    act.appendChild(dom.noActivity);
    dom.rows = [];
    var rowBox = dom.rowBox = h('div', 'rows');
    act.appendChild(rowBox);
    // Clicking a line puts its machine on the monitor and opens
    // "About this activity" for that line.
    function rowClick() {
      if (!this.dataset.m) return;
      self.selected = Number(this.dataset.id);
      if (model.simAlert) model.simAlert.closed = true;
      self.setView({ type: 'machine', id: this.dataset.m });
      var p = self.dom.about;
      if (p && !p.hidden && p.scrollIntoView) p.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
    dom.addRow = function () {
      var row = h('button', 'row');
      row.type = 'button';
      row.title = 'Show details';
      var parts = { t: h('span', 't'), x: h('span', 'x'), m: h('span', 'm'), b: h('span', 'badge') };
      var body = h('span', 'body');
      body.append(parts.x, parts.m);
      row.append(parts.t, body, parts.b);
      row.addEventListener('click', rowClick);
      rowBox.appendChild(row);
      var r = { btn: row, parts: parts, shown: null };
      dom.rows.push(r);
      return r;
    };
    for (var r = 0; r < 6; r++) dom.addRow();

    // Situations (mockup only): a strip just above the monitor, so the
    // button and its effect sit together
    var situations = null;
    if (model.scenarios && model.scenarios.length) {
      situations = h('section', 'situations');
      situations.setAttribute('aria-label', 'Try a situation');
      var intro = h('div', 'sit-intro');
      intro.append(h('h2', null, 'Try a situation'),
        h('p', null, 'Pick one and watch the monitor react.'));
      var btns = h('div', 'sit-buttons');
      if (model.kb && model.kb.length) {
        var sb = dom.simBtn = h('button', 'scen sim');
        sb.type = 'button';
        dom.simCount = h('span');
        dom.simNext = h('span', 'sim-next');
        sb.append(h('b', null, 'Simulate an alert'), dom.simCount, dom.simNext);
        var RTS = window.VITALS_LAB && window.VITALS_LAB.realTimeAI;
        if (RTS) {
          sb.appendChild(h('span', 'sim-ai', 'Private AI (' + RTS.model + ') is asked in real time for each alert'));
        } else if (window.AI_DEMO) {
          var AD = window.AI_DEMO;
          sb.appendChild(h('span', 'sim-ai', 'With private AI answers (' + AD.model + '): same answer as the knowledge base for ' +
            AD.agree + ' of ' + AD.count + ' alerts'));
        }
        sb.addEventListener('click', function () { self.simulateAlert(); });
        btns.appendChild(sb);
      }
      dom.scen = {};
      model.scenarios.forEach(function (x) {
        var b = h('button', 'scen');
        b.type = 'button';
        b.append(h('b', null, x.label), h('span', null, x.desc));
        b.addEventListener('click', function () { self.setScenario(x.id); });
        btns.appendChild(b);
        dom.scen[x.id] = b;
      });
      situations.append(intro, btns);
    }

    bottom.append(mach, act, dom.about);
    wrap.appendChild(head);
    if (situations) wrap.appendChild(situations);
    wrap.append(dom.banner, dom.why);
    if (dom.evp) wrap.appendChild(dom.evp);
    wrap.append(screen, bottom);
    root.appendChild(wrap);
  };

  P.renderCrumbs = function () {
    var self = this, v = this.view, model = this.model, nav = this.dom.crumbs;
    nav.textContent = '';
    var ms = this.scopeMachines();
    var grp = null;
    if (v.type === 'group') grp = model.groups.filter(function (g) { return g.id === v.id; })[0];
    if (v.type === 'machine') grp = model.groups.filter(function (g) { return g.id === ms[0].group; })[0];
    var items = [{ label: 'All machines', view: { type: 'all' }, here: v.type === 'all' }];
    if (grp) items.push({ label: grp.name, view: { type: 'group', id: grp.id }, here: v.type === 'group' });
    if (v.type === 'machine') items.push({ label: ms[0].id, here: true });
    items.forEach(function (it, n) {
      if (n > 0) { var sp = h('span', 'sep', '›'); sp.setAttribute('aria-hidden', 'true'); nav.appendChild(sp); }
      if (it.here) {
        var cur = h('span', 'here', it.label); cur.setAttribute('aria-current', 'location'); nav.appendChild(cur);
      } else {
        var b = h('button', null, it.label); b.type = 'button';
        b.addEventListener('click', function () { self.setView(it.view); });
        nav.appendChild(b);
      }
    });
    if (v.type === 'all') { this.dom.title.textContent = 'Whole network'; this.dom.sub.textContent = '· ' + ms.length + ' machines'; }
    if (v.type === 'group') { this.dom.title.textContent = grp.name; this.dom.sub.textContent = '· ' + ms.length + (ms.length === 1 ? ' machine' : ' machines'); }
    if (v.type === 'machine') { this.dom.title.textContent = ms[0].id; this.dom.sub.textContent = '· ' + ms[0].role; }
  };

  // ---- text panels ------------------------------------------------------------
  P.updatePanels = function () {
    var self = this, model = this.model, dom = this.dom;
    var kindName = { activity: 'Activity', health: 'Health', exposure: 'Exposure' };
    var ms = this.scopeMachines();
    var ids = {};
    ms.forEach(function (m) { ids[m.id] = true; });
    var now = Date.now(), W = this.windowMs();
    var recent = model.log.filter(function (l) { return ids[l.m] && now - l.t < W && l.kind !== 'health'; });

    dom.updated.textContent = 'Updated ' + timeText(model.lastUpdate) + ' · next in ' +
      Math.max(0, Math.ceil((N - this.cursor) / (N / this.sweep))) + ' s';

    // Lane readouts
    var off = ms.filter(function (m) { return !m.online; });
    var total = ms.length, rep = total - off.length;
    var readouts = {};
    var hState = 'calm', hLabel = 'Steady rhythm';
    var critOff = off.some(function (m) { return m.critical; });
    if (rep === 0) { hState = critOff ? 'act' : 'watch'; hLabel = 'Flatline: not reporting'; }
    else if (off.length) { hState = critOff ? 'act' : 'watch'; hLabel = off.length === 1 ? off[0].id + ' not reporting' : off.length + ' not reporting'; }
    else if (ms.some(function (m) { return self.backOnline(m); })) { hState = 'good'; hLabel = 'Back to normal'; }
    readouts.health = { value: rep + '/' + total, state: hState, label: hLabel };

    var evRecent = recent.filter(function (l) { return l.kind === 'activity'; });
    var eState = evRecent.some(function (l) { return l.verdict === 'act'; }) ? 'act'
      : evRecent.some(function (l) { return l.verdict === 'watch'; }) ? 'watch' : 'calm';
    // A combined line counts as the number of alerts it stands for.
    var ev15 = model.log.reduce(function (sum, l) {
      return sum + (l.kind === 'activity' && ids[l.m] && now - l.t < 900000 ? (l.n || 1) : 0);
    }, 0);
    readouts.activity = { value: String(ev15), state: eState, label: { act: 'Act now', watch: 'Keep an eye on it', calm: 'Quiet' }[eState] };

    var expTot = 0, trend = 0;
    ms.forEach(function (m) { expTot += m.expTarget; trend += m.expTarget - m.expPrev; });
    var xState = trend < -0.01 ? 'good' : (trend > 0.01 ? 'watch' : 'calm');
    readouts.exposure = {
      value: String(Math.round(expTot)), state: xState,
      label: xState === 'good' ? 'Improving: ' + Math.round(-trend) + ' fixed'
        : xState === 'watch' ? 'Rising: ' + Math.round(trend) + ' new' : 'Steady'
    };

    this.lanes.forEach(function (key) {
      var L = dom.lanes[key], r = readouts[key];
      L.value.textContent = r.value;
      L.value.style.color = colorOf(r.state) || '';
      L.state.textContent = r.label;
      L.state.style.color = colorOf(r.state) || '';
      L.svg.setAttribute('aria-label', LANE_DEFS[key].name.toLowerCase() + ' trace: ' + r.label);
    });

    // Alarm banner: the most recent, most serious thing in view
    var alarms = [];
    off.forEach(function (m) {
      var cause = m.why && m.why.cause;
      alarms.push({ m: m.id, sev: m.critical ? 2 : 1, t: now, text: (m.critical ? 'Critical machine ' : '') + m.id + ' stopped reporting' +
        (cause ? ': ' + lowerFirst(cause) + '.' : '. Check the machine is switched on and connected.') });
    });
    recent.forEach(function (l) {
      if (l.verdict === 'act') alarms.push({ m: l.m, sev: 2, t: l.t, text: l.m + ': ' + l.text });
      else if (l.verdict === 'watch') alarms.push({ m: l.m, sev: 1, t: l.t, text: l.m + ': ' + l.text });
    });
    alarms.sort(function (a, b) { return b.sev - a.sev || b.t - a.t; });
    var top = alarms[0];
    if (!top) {
      dom.banner.className = 'banner';
      dom.bannerLabel.textContent = 'All clear';
      dom.bannerText.textContent = 'Nothing in this view needs attention right now.';
      dom.bannerGo.hidden = true;
      dom.bannerGo.dataset.m = '';
    } else {
      var act = top.sev === 2;
      dom.banner.className = 'banner ' + (act ? 'act pulse' : 'watch');
      dom.bannerLabel.textContent = act ? 'Act now' : 'Keep an eye on it';
      dom.bannerText.textContent = top.text;
      var here = this.view.type === 'machine' && this.view.id === top.m;
      dom.bannerGo.hidden = here;
      dom.bannerGo.textContent = 'Show ' + top.m;
      dom.bannerGo.dataset.m = top.m;
    }

    // Why isn't it reporting?
    var one = this.view.type === 'machine' ? ms[0] : null;
    if (one && !one.online) {
      var why = one.why || {};
      dom.why.hidden = false;
      dom.why.className = 'why' + (one.critical ? '' : ' calm');
      dom.whyCrit.hidden = !one.critical;
      dom.whyTitle.textContent = 'Why isn’t ' + one.id + ' reporting?';
      dom.whyLast.textContent = one.lastSeen
        ? 'Last heard from ' + shortTime(one.lastSeen) + ' · ' + agoText(one.lastSeen)
        : 'Last check-in time not known';
      dom.whyCause.textContent = 'Most likely: ' + (why.cause || 'not known yet');
      dom.whyDetail.textContent = why.detail || 'The monitor has no more detail about this machine yet.';
      setList(dom.whySteps, (why.steps && why.steps.length) ? why.steps
        : ['Check the machine is switched on and connected.', 'If it is, restart its Wazuh agent.']);
      setList(dom.whyChecks, why.checks || []);
      dom.whyChecksBox.hidden = !(why.checks && why.checks.length);
    } else {
      dom.why.hidden = true;
    }

    // Clusters and (for the selected cluster) machine cards
    var groupText = { act: 'Act now', watch: 'Keep an eye on it', good: 'Improving', calm: 'Normal' };
    var openGroup = this.flat ? '' : (this.view.type === 'all' ? null : ms[0].group);
    var evCount = {};
    model.log.forEach(function (l) {
      if (l.kind === 'activity' && now - l.t < 900000) evCount[l.m] = (evCount[l.m] || 0) + (l.n || 1);
    });
    var agg = {};
    model.groups.forEach(function (g) { agg[g.id] = { worst: 'calm', rep: 0, ev: 0, open: 0, counts: { act: 0, watch: 0, good: 0, calm: 0 } }; });
    var flatAgg = { worst: 'calm', rep: 0, ev: 0, open: 0, counts: { act: 0, watch: 0, good: 0, calm: 0 } };
    model.machines.forEach(function (m) {
      var st = self.mStatus(m), a = agg[m.group] || flatAgg;
      if (ORDER[st] > ORDER[a.worst]) a.worst = st;
      if (m.online) a.rep += 1;
      a.counts[st] += 1;
      a.ev += evCount[m.id] || 0;
      a.open += Math.round(m.expTarget);
      var c = dom.cards[m.id];
      var visible = m.group === openGroup;
      c.btn.hidden = !visible;
      if (!visible) return;
      var sel = self.view.type === 'machine' && self.view.id === m.id;
      c.btn.className = 'card' + (sel ? ' sel' : '') + (st === 'act' && !sel ? ' alarm' : '') + (st === 'act' ? ' pulse' : '');
      c.label.textContent = !m.online ? (m.critical ? 'Critical: not reporting' : 'Not reporting')
        : st === 'act' ? 'Act now'
        : st === 'watch' ? 'Keep an eye on it'
        : st === 'good' ? (self.backOnline(m) ? 'Back to normal' : 'Improving') : 'Normal';
      c.status.style.color = colorOf(st) || LANE_DEFS.health.color;
      var evc = evCount[m.id] || 0;
      if (!m.online && (m.lastSeen || m.why)) {
        c.stats.textContent = (m.lastSeen ? 'Last heard ' + agoText(m.lastSeen) : '') +
          (m.lastSeen && m.why && m.why.cause ? ' · ' : '') + (m.why && m.why.cause ? m.why.cause : '');
      } else {
        c.stats.textContent = evc + ' activity · ' + Math.round(m.expTarget) + ' open';
      }
    });
    model.groups.forEach(function (g) {
      var G = dom.groups[g.id], a = agg[g.id], st = a.worst;
      var total = G.count;
      var open = g.id === openGroup;
      G.btn.className = 'cluster' + (open ? ' sel' : '') + (st === 'act' ? ' alarm pulse' : '');
      G.btn.setAttribute('aria-pressed', open ? 'true' : 'false');
      // e.g. "Act now (2)" when two machines in the cluster need action
      G.label.textContent = (st === 'act' || st === 'watch') && a.counts[st] > 1 ? groupText[st] + ' (' + a.counts[st] + ')' : groupText[st];
      G.status.style.color = colorOf(st) || LANE_DEFS.health.color;
      G.stats.textContent = total + ' machines · ' + (a.rep === total ? 'all reporting' : a.rep + ' reporting');
      G.stats2.textContent = a.ev + ' activity · ' + a.open + ' open';
    });
    dom.detail.hidden = openGroup === null;
    if (openGroup) {
      var og = model.groups.filter(function (g) { return g.id === openGroup; })[0];
      dom.detailTitle.textContent = og.name + ' · ' + model.machines.filter(function (m) { return m.group === openGroup; }).length + ' machines';
    }

    // Activity in last 24 hours (the log drops older lines; this also
    // hides any that are about to go)
    var items = model.log.filter(function (l) { return ids[l.m] && now - l.t < DAY_MS; });
    var actTotal = items.length;
    items = items.slice(0, MAX_ROWS);
    dom.noActivity.hidden = actTotal > 0;
    dom.actCount.textContent = actTotal ? (actTotal > MAX_ROWS ? 'newest ' + MAX_ROWS.toLocaleString() + ' of ' : '') +
      actTotal.toLocaleString() + (actTotal === 1 ? ' line' : ' lines') : '';
    while (dom.rows.length < items.length) dom.addRow();
    dom.rows.forEach(function (row, n) {
      var l = items[n];
      if (!l) { row.btn.hidden = true; row.btn.dataset.m = ''; row.btn.dataset.id = ''; row.shown = null; return; }
      row.btn.hidden = false;
      row.btn.classList.toggle('sel', l.id === self.selected);
      // A row's text only changes when a different line moves into it
      // (or the day changes, which the time shows).
      var key = l.id + '|' + new Date().toDateString();
      if (row.shown === key) return;
      row.shown = key;
      row.btn.dataset.m = l.m;
      row.btn.dataset.id = l.id;
      var answer = l.verdict === 'act' ? 'Act now' : l.verdict === 'watch' ? 'Keep an eye on it'
        : l.verdict === 'good' ? (l.kind === 'health' ? 'Back to normal' : 'Improving') : 'No action needed';
      row.parts.t.textContent = timeText(l.t);
      row.parts.x.textContent = l.text;
      row.parts.m.textContent = l.m;
      row.parts.b.textContent = kindName[l.kind] + ' – ' + answer;
      row.parts.b.style.color = colorOf(l.verdict) || '';
    });

    // Simulate an alert: the card and the detail panel
    if (dom.simBtn) {
      var nx = model.simNext();
      var done = nx ? nx.done : 0, total = nx ? nx.total : 0;
      dom.simCount.textContent = done + ' of ' + total + ' simulated · ' + (total - done) + ' to go' +
        (nx && nx.round ? ' (round ' + (nx.round + 1) + ')' : '');
      dom.simNext.textContent = nx && nx.machine ? 'Next: rule ' + nx.entry.rule + ' on ' + nx.machine
        : 'Every machine is offline';
      dom.simBtn.disabled = !(nx && nx.machine);
    }
    var se = model.simAlert;
    if (dom.evp) {
      var showEv = se && !se.closed && this.view.type === 'machine' && this.view.id === se.m;
      dom.evp.hidden = !showEv;
      if (showEv) {
        var e = se.entry;
        var ans = { act: 'Act now', watch: 'Keep an eye on it', none: 'No action needed' }[se.answer];
        dom.evp.className = 'why evp ' + (se.answer === 'act' ? 'ev-act' : se.answer === 'watch' ? 'ev-watch' : 'ev-none');
        dom.evpRule.textContent = 'Rule ' + e.rule;
        dom.evpKind.textContent = kindName[e.kind] + ' · level ' + e.level;
        dom.evpWhen.textContent = 'On ' + se.m + ' at ' + shortTime(se.t) + ' · alert ' + se.n + ' of ' + se.total;
        var K = dom.cmp;
        K.answer.kb.title.textContent = e.title;
        K.answer.kb.answer.textContent = ans;
        K.answer.kb.answer.style.color = colorOf(se.answer === 'none' ? 'good' : se.answer) || '';
        K.why.kb.text.textContent = se.reason ? se.reason
          : 'This is the knowledge base’s usual answer for this alert.';
        K.meaning.kb.text.textContent = e.meaning;
        setList(K.check.kb.list, e.check || []);
        setList(K.todo.kb.list, e.todo || []);
        dom.evpNote.hidden = e.kind !== 'health';
        dom.evpNote.textContent = 'A Health signal: the Mockup has no Health line, so it’s listed under Activity in last 24 hours but not drawn.';
        var lists = {
          harmless: e.harmless,
          routine: e.cases.filter(function (c) { return c.answer === 'none'; }).map(function (c) { return c.reason; }),
          warn: e.cases.filter(function (c) { return c.answer === 'act'; }).map(function (c) { return c.reason; })
        };
        Object.keys(dom.evpBoxes).forEach(function (k) {
          var b = dom.evpBoxes[k];
          b.box.hidden = !(lists[k] && lists[k].length);
          setList(b.list, lists[k] || []);
        });
        this.fillAI(se, ans);
      }
    }

    this.fillAbout(kindName);

    // Situation buttons
    if (dom.scen) {
      Object.keys(dom.scen).forEach(function (id) {
        dom.scen[id].setAttribute('aria-pressed', model.scenario === id ? 'true' : 'false');
      });
    }
  };

  // The knowledge base's explanation for a line's title. A title can end
  // in a signature-check result ("… · signed by Microsoft", or
  // "File signature check: not signed"), which isn't part of the KB title.
  function explainFor(title) {
    var X = window.KB_EXPLAIN || {};
    title = String(title || '');
    if (X[title]) return { e: X[title], title: title, extra: '' };
    var seps = [' \u00b7 ', ': '];
    for (var k = 0; k < seps.length; k++) {
      var i = title.lastIndexOf(seps[k]);
      if (i > 0 && X[title.slice(0, i)]) {
        return { e: X[title.slice(0, i)], title: title.slice(0, i), extra: title.slice(i + seps[k].length) };
      }
    }
    return { e: null, title: title, extra: '' };
  }

  // "passed", "failed" or "needs review" for a check result phrase from the
  // publisher (demo_publisher.py SIGNATURE_PHRASES); "" when the check gave
  // no verdict (the file was gone, or no answer). "started by another
  // program" needs review: an older program's installer and malware both
  // look like that.
  var CHECK_PASSED = ['signed by Microsoft', 'signed by another company',
    "Windows' own routine, checked", 'started by a Microsoft program'];
  var CHECK_FAILED = ['not signed', 'changed after signing', 'untrusted signature',
    'not a genuine Windows program', "database outside Windows' folder"];
  function checkOutcome(phrase) {
    if (CHECK_PASSED.indexOf(phrase) >= 0) return 'passed';
    if (CHECK_FAILED.indexOf(phrase) >= 0) return 'failed';
    if (phrase === 'started by another program') return 'needs review';
    return '';
  }

  // "About this activity" for the clicked Recent-activity line. Shown
  // while that line's machine is on the monitor.
  P.fillAbout = function (kindName) {
    var dom = this.dom, self = this;
    var l = this.selected == null ? null
      : this.model.log.filter(function (x) { return x.id === self.selected; })[0];
    var show = !!l && this.view.type === 'machine' && this.view.id === l.m;
    dom.about.hidden = !show;
    dom.act.hidden = show;
    if (!show) return;
    var info = l.info || {};
    var found = explainFor(info.title || l.text), e = found.e;
    var answer = l.verdict === 'act' ? 'Act now' : l.verdict === 'watch' ? 'Keep an eye on it'
      : l.verdict === 'good' ? (l.kind === 'health' ? 'Back to normal' : 'Improving') : 'No action needed';
    dom.about.className = 'why evp about activity ' + (l.verdict === 'act' ? 'ev-act' : l.verdict === 'watch' ? 'ev-watch' : 'ev-none');
    dom.aboutKind.textContent = kindName[l.kind] + (typeof info.level === 'number' ? ' · level ' + info.level : '');
    dom.aboutWhen.textContent = 'On ' + l.m + ' at ' + shortTime(l.t) + ' · ' + agoText(l.t) +
      (l.n > 1 ? ' · ' + l.n.toLocaleString() + ' identical alerts within 15 seconds, shown as one line' : '');
    dom.aboutTitle.textContent = found.title;
    dom.aboutAnswer.textContent = answer;
    dom.aboutAnswer.style.color = colorOf(l.verdict === 'none' ? 'good' : l.verdict) || '';
    var extra = [];
    if (found.extra) {
      var outcome = checkOutcome(found.extra);
      extra.push('Signature check' + (outcome ? ' ' + outcome : '') + ': ' + found.extra + '.');
    }
    if (info.reason) extra.push('Why this answer: ' + info.reason);
    dom.aboutExtra.hidden = !extra.length;
    dom.aboutExtra.textContent = extra.join(' ');
    var own = info.details;
    dom.aboutOwn.hidden = !own;
    dom.aboutOwnBody.textContent = '';
    if (own) {
      dom.aboutOwnHead.textContent = l.n > 1 ? 'This alert (the first of ' + l.n.toLocaleString() + ')' : 'This alert';
      [['user', 'User'], ['program', 'Program'], ['parent', 'Started by'], ['file', 'File'],
       ['signer', 'Signed by'], ['fix_file', 'Fix file']].forEach(function (r) {
        if (own[r[0]]) dom.aboutOwnBody.append(h('dt', null, r[1]), h('dd', 'mono', own[r[0]]));
      });
    }
    var lists = e ? e : {};
    dom.aboutMeaning.textContent = e ? e.meaning
      : l.text === 'Stopped reporting' ? 'This machine stopped checking in with the monitor. Click its card to see why.'
      : l.text === 'Reporting again' ? 'This machine is checking in with the monitor again.'
      : 'The knowledge base has no explanation for this one yet.';
    Object.keys(dom.aboutBoxes).forEach(function (k) {
      var b = dom.aboutBoxes[k];
      var items = lists[k] || [];
      b.box.hidden = !items.length;
      setList(b.list, items);
    });
    dom.aboutNote.hidden = !e;
    dom.aboutNote.textContent = !e ? '' : (e.source === 'category'
      ? 'The knowledge base has no entry for this exact alert yet, so this is its general explanation for alerts of this type. '
      : (this.model.simulated ? 'From the knowledge base’s entry for this alert.' : 'The explanation is the knowledge base’s entry for alerts like this.'));
  };

  // The private AI's side of the comparison in "About this alert".
  P.fillAI = function (se, kbAns) {
    var dom = this.dom, K = dom.cmp, a = se.ai;
    var names = { act: 'Act now', watch: 'Keep an eye on it', none: 'No action needed' };
    var has = !!a && !a.pending && !a.error;
    dom.aiFoot.hidden = !has;
    ['answer', 'why', 'meaning', 'check', 'todo'].forEach(function (k) {
      K[k].ai.cell.classList.toggle('empty', !has);
    });
    if (!has) {
      var note = '';
      if (a && a.pending) {
        K.answer.ai.title.textContent = 'Asking the private AI…';
        note = 'Waiting for its answer: ' + Math.round((Date.now() - a.started) / 1000) +
          ' s so far (usually about 25 s; the first one after a quiet spell can take a few minutes while the AI loads).';
      } else if (a && a.error) {
        K.answer.ai.title.textContent = 'No answer from the private AI';
        note = a.error;
      } else {
        K.answer.ai.title.textContent = window.AI_DEMO ? 'No private AI answer for this alert'
          : 'No private AI answers yet';
      }
      K.answer.ai.answer.textContent = '';
      K.why.ai.text.textContent = note;
      K.meaning.ai.text.textContent = '';
      setList(K.check.ai.list, []);
      setList(K.todo.ai.list, []);
      dom.evpVerdict.hidden = true;
      K.answer.ai.cell.classList.remove('differs');
      return;
    }
    var same = a.answer === se.answer;
    dom.evpVerdict.hidden = false;
    dom.evpVerdict.className = 'evp-verdict ' + (same ? 'same' : 'differs');
    // The AI's own risk rating, 1-10, where the answer has one
    var risk = (typeof a.risk === 'number') ? 'risk ' + a.risk + ' of 10' : '';
    dom.evpVerdict.textContent = same
      ? '✓ Same answer: both say ' + kbAns + (risk ? ' (the private AI says ' + risk + ')' : '')
      : '≠ Different answers: the knowledge base says ' + kbAns + ', the private AI says ' + names[a.answer] +
        (risk ? ', ' + risk : '');
    K.answer.ai.cell.classList.toggle('differs', !same);
    K.answer.ai.title.textContent = a.title;
    K.answer.ai.answer.textContent = names[a.answer];
    K.answer.ai.answer.style.color = colorOf(a.answer === 'none' ? 'good' : a.answer) || '';
    K.why.ai.text.textContent = a.why;
    K.meaning.ai.text.textContent = a.meaning;
    setList(K.check.ai.list, a.check || []);
    setList(K.todo.ai.list, a.todo || []);
    var sh = a.shown || {};
    dom.aiShown.hidden = !sh.description;
    dom.aiShownNote.textContent = (a.origin === 'real' ? 'A real alert from our test lab'
      : 'A real alert from our test lab, changed to fit this situation') +
      ', with every name and address replaced by a stand-in. Its time and machine differ from this simulated one.';
    dom.aiShownBody.textContent = '';
    var rows = [['Wazuh’s description', sh.description], ['Wazuh level', sh.level], ['Machine', sh.machine]];
    Object.keys(sh.details || {}).forEach(function (k) { rows.push([k.replace(/_/g, ' '), sh.details[k]]); });
    rows.forEach(function (r) {
      if (r[1] === undefined || r[1] === null || r[1] === '') return;
      dom.aiShownBody.append(h('dt', null, r[0]), h('dd', 'mono', String(r[1])));
    });
    dom.aiFootNote.textContent = 'The private AI answered ' + (a.realtime ? 'just now, ' : '') + 'in ' +
      Math.round(a.seconds) + ' s' + (a.confidence ? ', with ' + a.confidence + ' confidence' : '') +
      '. It judged the alert on its own, without seeing the knowledge base. ' + (a.realtime
        ? 'This answer was produced in real time on our private server and is not saved.'
        : 'Answers were made ahead of time on our private server, not in real time.');
  };

  // ---- actions --------------------------------------------------------------
  P.setView = function (v) {
    this.view = v;
    this.prefill();
    this.renderCrumbs();
    this.draw();
    this.updatePanels();
  };

  // Fire the next knowledge-base entry and open that machine's screen.
  P.simulateAlert = function () {
    this.selected = null;
    var ev = this.model.simulate(this.cursor, N);
    if (!ev) return;
    this.setView({ type: 'machine', id: ev.m });
    var root = this.dom.evp;
    if (root && root.scrollIntoView) root.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  P.setScenario = function (id) {
    this.model.setScenario(id);
    this.model.tick(this.cursor, N);
    this.updatePanels();
  };

  P.start = function () {
    if (this.timers.length) return;
    var self = this;
    this.timers.push(setInterval(function () { self.frame(); }, FRAME_MS));
    this.timers.push(setInterval(function () { self.updatePanels(); }, PANEL_MS));
  };

  P.stop = function () {
    this.timers.forEach(clearInterval);
    this.timers = [];
  };

  P.destroy = function () {
    this.stop();
    this.root.textContent = '';
  };

  window.VitalMonitor = VitalMonitor;
})();
