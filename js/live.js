/*
 * live.js - the model behind the Live view.
 *
 * Takes snapshots in the format described in docs/live-data-format.md and
 * turns them into what the monitor engine expects: machines, a log of
 * recent activity, and the alerts to draw on the next sweep.
 *
 * The trace runs one update behind real time: alerts from the latest
 * snapshot are spread across the next sweep in the order they happened.
 *
 * The log keeps lines for 24 hours ("Activity in last 24 hours"). On first
 * load it is filled from the 15 minutes in /api/latest and then from
 * /api/history (ingestHistory) for the rest of the day.
 */
(function () {
  'use strict';

  function expAt(m, i, N) {
    if (i <= m.expStart) return m.expPrev;
    var p = Math.min(1, (i - m.expStart) / Math.max(1, N - m.expStart));
    var k = p * p * (3 - 2 * p);
    return m.expPrev + (m.expTarget - m.expPrev) * k;
  }

  // The diagnosis for a machine that isn't reporting: plain text only.
  function cleanWhy(w) {
    if (!w || typeof w !== 'object' || !w.cause) return null;
    function list(a) { return Array.isArray(a) ? a.slice(0, 5).map(function (x) { return String(x).slice(0, 200); }) : []; }
    return { cause: String(w.cause).slice(0, 100), detail: w.detail ? String(w.detail).slice(0, 400) : '',
      steps: list(w.steps), checks: list(w.checks) };
  }
  // The alert's own user, program, parent program and file (publishers
  // from 15 Dec 2026 on). Text only, cut short; unknown keys are dropped.
  var DETAIL_KEYS = ['user', 'program', 'parent', 'file'];
  function cleanDetails(d) {
    if (!d || typeof d !== 'object') return null;
    var out = null;
    DETAIL_KEYS.forEach(function (k) {
      if (typeof d[k] === 'string' && d[k]) { out = out || {}; out[k] = d[k].slice(0, 300); }
    });
    return out;
  }

  function lastSeenOf(sm) { var t = Date.parse(sm.last_seen); return isNaN(t) ? null : t; }

  var ANSWERS = { none: 1, watch: 1, act: 1, good: 1 };
  var KEEP_MS = 24 * 60 * 60 * 1000;   // how long a line stays in the log
  var MAX_LOG = 5000;                  // and the most lines it holds
  var KINDS = { activity: 1, exposure: 1, health: 1 };

  function LiveModel() {
    this.groups = [];          // no clusters in the Live view
    this.machines = [];
    this.log = [];
    this.logId = 0;
    this.sweepActivity = [];
    this.tickNo = 0;
    this.lastUpdate = new Date(0);
    this.lastSeq = -1;
    this.firstSeq = null;      // oldest snapshot in the first /api/latest answer
    this.historyDone = false;
    this.lastAt = null;        // time of the newest snapshot received (ms)
    this.interval = 15;
    this.pending = [];
  }

  var P = LiveModel.prototype;

  // The log stays newest first. Live alerts arrive up to one update late,
  // so each goes in at its own time rather than simply at the top.
  // n: how many alerts this line stands for (a combined burst), default 1.
  // info: { title (without "×N"), level } for "About this activity".
  P.addLog = function (m, kind, verdict, text, t, n, info) {
    this.logId += 1;
    var entry = { id: this.logId, t: t || Date.now(), m: m, kind: kind, verdict: verdict, text: text, n: n || 1, info: info || null };
    var i = 0;
    while (i < this.log.length && this.log[i].t > entry.t) i++;
    this.log.splice(i, 0, entry);
    this.prune();
  };

  // Lines older than 24 hours leave the log (and it never holds more
  // than MAX_LOG). The log is newest first, so they're at the end.
  P.prune = function () {
    var cutoff = Date.now() - KEEP_MS;
    while (this.log.length && (this.log.length > MAX_LOG || this.log[this.log.length - 1].t < cutoff)) this.log.pop();
  };

  // Take in /api/history (the last 24 hours of lines), once, after the
  // first /api/latest. Lines from snapshots that /api/latest already gave
  // (seq >= firstSeq) are skipped, so nothing shows twice.
  P.ingestHistory = function (data) {
    var self = this;
    if (this.historyDone || this.firstSeq === null || !data || !Array.isArray(data.items)) return;
    this.historyDone = true;
    var cutoff = Date.now() - KEEP_MS;
    data.items.forEach(function (raw) {
      if (!raw || typeof raw.seq !== 'number' || raw.seq >= self.firstSeq) return;
      var it = clean(raw);
      if (it.t < cutoff) return;
      self.logId += 1;
      self.log.push({ id: self.logId, t: it.t, m: it.m, kind: it.kind, verdict: it.answer, text: it.title,
        n: it.count, info: { title: it.base, level: it.level, vs_level: it.vs, details: it.details } });
    });
    this.log.sort(function (a, b) { return b.t - a.t; });
    this.prune();
  };

  P.machineKey = function () {
    return this.machines.map(function (m) { return m.id; }).join('\n');
  };

  // A line can stand for many identical alerts ("count", from the
  // publisher combining repeats). It shows as "Title ×N", and its spike on
  // the Activity line is taller the bigger the burst.
  function vsOf(item, level) {
    var v = Number(item.vs_level);
    return v >= 1 && v <= 10 ? Math.round(v) : VS.level(level);
  }

  function clean(item) {
    var level = Math.max(0, Math.min(15, Number(item.level) || 0));
    var count = Math.max(1, Math.floor(Number(item.count) || 1));
    var title = String(item.title || 'Activity');
    return {
      t: Date.parse(item.at) || Date.now(),
      m: String(item.machine || ''),
      // "event" is the old name for "activity" (publishers before 10 Dec 2026).
      kind: KINDS[item.kind] ? item.kind : 'activity',
      level: level,
      // VS level 1-10 (js/vs-level.js): sent by newer publishers, else worked out here.
      vs: vsOf(item, level),
      // Spike height on the VS scale: one level higher per doubling of a burst.
      spike: Math.min(VS.MAX, vsOf(item, level) + (count > 1 ? Math.round(4 * Math.log(count) / Math.LN2 / 3) : 0)),
      count: count,
      answer: ANSWERS[item.answer] ? item.answer : 'none',
      base: title,
      details: cleanDetails(item.details),
      title: count > 1 ? title + ' \u00d7' + count.toLocaleString() : title
    };
  }

  // Take in a response from /api/latest. Returns true when the set of
  // machines changed, so the page can redraw its cards.
  P.ingest = function (data) {
    var self = this;
    if (!data || !Array.isArray(data.snapshots)) return false;
    if (data.interval_s) this.interval = Number(data.interval_s) || 15;
    var snaps = data.snapshots
      .filter(function (s) { return s && typeof s.seq === 'number' && s.seq > self.lastSeq; })
      .sort(function (a, b) { return a.seq - b.seq; });
    if (!snaps.length) return false;
    var latest = snaps[snaps.length - 1];
    var before = this.machineKey();

    if (this.lastSeq < 0) {
      this.firstSeq = snaps[0].seq;
      // First load: show the current state straight away, and fill Recent
      // activity from the history so the page doesn't start empty.
      this.machines = (latest.machines || []).map(function (sm) {
        var open = Number(sm.open) || 0;
        return {
          id: String(sm.name), group: '', role: String(sm.role || ''), online: !!sm.online,
          cameBackTick: -99, expPrev: open, expTarget: open, expStart: 0,
          lastSeen: lastSeenOf(sm), why: cleanWhy(sm.why), critical: !!sm.critical
        };
      });
      snaps.forEach(function (s) {
        (s.items || []).forEach(function (raw) {
          var it = clean(raw);
          self.addLog(it.m, it.kind, it.answer, it.title, it.t, it.count, { title: it.base, level: it.level, vs_level: it.vs, details: it.details });
        });
      });
      this.log.sort(function (a, b) { return b.t - a.t; });
      this.lastUpdate = new Date(Date.parse(latest.at) || Date.now());
    } else {
      this.pending = this.pending.concat(snaps);
      // New machines appear at once; their alerts start with the next sweep.
      (latest.machines || []).forEach(function (sm) {
        if (!self.machines.some(function (m) { return m.id === String(sm.name); })) {
          var open = Number(sm.open) || 0;
          self.machines.push({ id: String(sm.name), group: '', role: String(sm.role || ''), online: !!sm.online,
            cameBackTick: -99, expPrev: open, expTarget: open, expStart: 0,
            lastSeen: lastSeenOf(sm), why: cleanWhy(sm.why), critical: !!sm.critical });
        }
      });
    }
    this.lastSeq = latest.seq;
    this.lastAt = Date.parse(latest.at) || Date.now();
    return this.machineKey() !== before;
  };

  // Called by the monitor at the start of every sweep (and mid-sweep is
  // never needed here): apply the snapshots that arrived since last time.
  P.tick = function (start, N) {
    var self = this;
    this.tickNo += 1;
    this.prune();
    this.sweepActivity = this.sweepActivity.filter(function (e) { return start > 0 && e.idx < start; });
    this.machines.forEach(function (m) {
      m.expPrev = expAt(m, start, N);
      m.expStart = start;
    });
    var snaps = this.pending;
    this.pending = [];
    if (!snaps.length) return;
    var latest = snaps[snaps.length - 1];
    this.lastUpdate = new Date(Date.parse(latest.at) || Date.now());

    var byName = {};
    this.machines.forEach(function (m) { byName[m.id] = m; });
    (latest.machines || []).forEach(function (sm) {
      var m = byName[String(sm.name)];
      if (!m) return;
      var online = !!sm.online;
      if (m.online && !online) self.addLog(m.id, 'health', sm.critical ? 'act' : 'watch', 'Stopped reporting', Date.parse(latest.at));
      if (!m.online && online) {
        m.cameBackTick = self.tickNo;
        self.addLog(m.id, 'health', 'good', 'Reporting again', Date.parse(latest.at));
      }
      m.online = online;
      m.lastSeen = lastSeenOf(sm);
      m.why = cleanWhy(sm.why);
      m.critical = !!sm.critical;
      if (sm.role) m.role = String(sm.role);
      m.expTarget = Number(sm.open) || 0;
    });

    // Spread this update's alerts across the sweep in the order they happened.
    var items = [];
    snaps.forEach(function (s) { (s.items || []).forEach(function (raw) { items.push(clean(raw)); }); });
    var t1 = Date.parse(latest.at) || Date.now();
    var t0 = (Date.parse(snaps[0].at) || t1) - this.interval * 1000;
    var span = Math.max(1, t1 - t0);
    var lo = Math.min(start + 6, N - 2), hi = Math.max(lo, N - 8);
    items.sort(function (a, b) { return a.t - b.t; }).forEach(function (it) {
      if (!byName[it.m]) return;
      if (it.kind === 'activity') {
        var f = Math.max(0, Math.min(1, (it.t - t0) / span));
        self.sweepActivity.push({
          m: it.m, idx: Math.round(lo + f * (hi - lo)), level: it.level, vs: it.spike,
          verdict: it.answer === 'good' ? 'none' : it.answer, text: it.title, t: it.t, n: it.count, fired: false,
          info: { title: it.base, level: it.level, vs_level: it.vs, details: it.details }
        });
      } else {
        self.addLog(it.m, it.kind, it.answer, it.title, it.t, it.count, { title: it.base, level: it.level, vs_level: it.vs, details: it.details });
      }
    });
  };

  window.LiveModel = LiveModel;
})();
