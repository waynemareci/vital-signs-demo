/*
 * simulator.js - made-up data for the Mockup view.
 *
 * Plays the part the live data feed will play later: it holds the machines
 * and their groups, plans the alerts for each 15-second sweep, and moves the
 * open-issue counts. The "Try a situation" buttons switch between scenarios.
 * All names are demo names; nothing here comes from a real network.
 */
(function () {
  'use strict';

  // Pretend diagnoses for the "goes silent" situations, in the same words
  // the real monitor uses (machine_health.py in the middleware).
  var SILENT = {
    offline: {
      id: 'Server 3', minutesAgo: 2,
      why: {
        cause: 'Probably off, restarting, or stuck',
        detail: 'The server went quiet without saying goodbye. Servers usually do that when they’re powered off, restarting, or frozen. It’s marked critical, so this needs attention now.',
        steps: ['Check its power state; power it on if it’s off.',
          'If it’s on, open its console to see whether it’s stuck or installing updates.',
          'If it’s running normally, restart its Wazuh agent.'],
        checks: ['Last check-in: 2 min ago.', 'It went quiet without a ‘stopping’ message.',
          'Raised at once, without waiting, because it’s marked critical.']
      }
    },
    asleep: {
      id: 'Admin 2', minutesAgo: 40,
      why: {
        cause: 'Looks asleep or switched off',
        detail: 'The laptop went quiet without saying goodbye, and the network can’t see it either. That’s what sleep, a closed lid, a power cut or a lost internet connection look like.',
        steps: ['Wake the laptop or switch it on.', 'Check it’s connected to the internet.',
          'It should report again within a couple of minutes, with no other action.'],
        checks: ['Last check-in: 40 min ago.', 'It went quiet without a ‘stopping’ message.',
          'Its network link to the office can’t see it either.', 'Tried to reach it just now: no answer.',
          'Waited 15 minutes before raising it, because laptops often sleep.']
      }
    }
  };

  var ROUTINE = ['Routine sign-in', 'Windows service started', 'Scheduled task ran',
    'Software list refreshed', 'User signed out'];

  function Simulator() {
    // Six clusters, 35 machines. Each cluster: id, name, machine name
    // prefix, how many machines, and the kinds of machine in it.
    var clusters = [
      ['servers', 'Servers', 'Server', 3, ['Security server', 'File server', 'Windows server']],
      ['lab', 'Test lab', 'Test PC', 5, ['Windows Server test machine', 'Windows 11 test machine', 'Windows 10 test machine']],
      ['admin', 'Administration', 'Admin', 5, ['Windows 11 PC', 'Windows 11 laptop']],
      ['front', 'Front office', 'Front office', 10, ['Windows 11 PC', 'Windows 10 PC', 'Check-in kiosk']],
      ['billing', 'Billing', 'Billing', 5, ['Windows 11 PC', 'Windows 10 PC']],
      ['back', 'Back office', 'Back office', 7, ['Windows 11 PC', 'Windows 10 PC', 'Windows 11 laptop']]
    ];
    var self = this;
    this.groups = [];
    this.machines = [];
    var n = 0;
    clusters.forEach(function (c) {
      self.groups.push({ id: c[0], name: c[1] });
      for (var i = 1; i <= c[3]; i++) {
        var exp = 8 + ((n * 7 + i * 3) % 24);   // a steady, varied starting count
        self.machines.push({
          id: c[2] + ' ' + i, group: c[0], role: c[4][(i - 1) % c[4].length], critical: c[0] === 'servers',
          online: true, cameBackTick: -99, expPrev: exp, expTarget: exp, expStart: 0
        });
        n += 1;
      }
    });
    this.simulated = true;
    this.scenarios = [
      { id: 'quiet', label: 'Normal day', desc: 'Routine activity, every machine reporting.' },
      { id: 'logins', label: 'Password guessing', desc: 'Repeated failed sign-ins on Server 2, some from outside the network.' },
      { id: 'offline', label: 'Server goes silent', desc: 'Server 3, marked critical, stops reporting. Open its card to see why.' },
      { id: 'asleep', label: 'Laptop asleep', desc: 'Admin 2, a laptop, goes quiet. Open its card to see why.' },
      { id: 'malware', label: 'Harmful program', desc: 'A known harmful program is found on Billing 2.' },
      { id: 'patch', label: 'Patch day', desc: 'Updates close open issues on every machine.' }
    ];
    this.scenario = 'quiet';
    this.malwareFired = false;
    // "Simulate an alert": walks through every knowledge-base entry
    // (js/kb-demo.js) once per round, in an order shuffled once per visit,
    // each on a machine picked at random.
    this.kb = (window.KB_DEMO || []).slice();
    for (var k = this.kb.length - 1; k > 0; k--) {
      var j = Math.floor(Math.random() * (k + 1)), tmp = this.kb[k];
      this.kb[k] = this.kb[j]; this.kb[j] = tmp;
    }
    this.simDone = 0;
    this.simAlert = null;            // the last simulated alert, for its detail panel
    this.simNextMachine = null;
    this.log = [];
    this.logId = 0;
    this.sweepActivity = [];
    this.tickNo = 0;
    this.lastUpdate = new Date();
  }

  var P = Simulator.prototype;

  P.addLog = function (m, kind, verdict, text, t, n, info) {
    this.logId += 1;
    this.log.unshift({ id: this.logId, t: Date.now(), m: m, kind: kind, verdict: verdict, text: text, info: info || null });
    // Lines stay for 24 hours ("Activity in last 24 hours"), at most 5000.
    var cutoff = Date.now() - 24 * 60 * 60 * 1000;
    while (this.log.length && (this.log.length > 5000 || this.log[this.log.length - 1].t < cutoff)) this.log.pop();
  };

  // Current exposure count for machine m at sample i (same glide the
  // monitor uses).
  P.expAt = function (m, i, N) {
    if (i <= m.expStart) return m.expPrev;
    var p = Math.min(1, (i - m.expStart) / Math.max(1, N - m.expStart));
    var k = p * p * (3 - 2 * p);
    return m.expPrev + (m.expTarget - m.expPrev) * k;
  };

  // Plan the next update. start = the sample the sweep is at (0 at the
  // start of a new sweep, or mid-sweep when a situation button is pressed).
  P.tick = function (start, N) {
    var self = this, R = Math.random;
    this.tickNo += 1;
    this.lastUpdate = new Date();
    this.sweepActivity = this.sweepActivity.filter(function (e) { return start > 0 && e.idx < start; });
    var s = this.scenario;
    var lo = start + 6, hi = N - 8;
    function add(m, level, verdict, text) {
      if (hi <= lo) return;
      self.sweepActivity.push({ m: m, idx: lo + Math.floor(R() * (hi - lo)), level: level, verdict: verdict, text: text, fired: false });
    }
    function routine() { return ROUTINE[Math.floor(R() * ROUTINE.length)]; }

    this.machines.forEach(function (m) {
      var cur = self.expAt(m, start, N);
      m.expPrev = cur;
      m.expStart = start;
      var target = cur;
      if (s === 'patch') {
        target = Math.max(2, Math.round(cur * 0.8));
        var fixed = Math.round(cur - target);
        if (fixed >= 1) self.addLog(m.id, 'exposure', 'good', fixed + (fixed === 1 ? ' out-of-date program updated' : ' out-of-date programs updated'));
      } else if (start === 0 && R() < 0.015) {
        target = Math.round(cur) + 1;
        self.addLog(m.id, 'exposure', 'watch', 'New scan found a weak setting');
      }
      m.expTarget = target;
      if (!m.online) return;
      // Routine activity, kept sparse so 35 machines don't crowd the trace
      if (R() < 0.18) add(m.id, 3, 'none', routine());
      if (R() < 0.04) add(m.id, 3, 'none', routine());
      if (s === 'logins' && m.id === 'Server 2') {
        var n = 3 + Math.floor(R() * 4);
        for (var i = 0; i < n; i++) add(m.id, 5, 'watch', 'Failed sign-in (wrong password)');
        if (R() < 0.6) add(m.id, 10, 'act', 'Failed sign-ins from outside your network');
      }
      if (s === 'malware' && m.id === 'Billing 2') {
        if (!self.malwareFired) { add(m.id, 12, 'act', 'Known harmful program found'); self.malwareFired = true; }
        else if (R() < 0.5) add(m.id, 8, 'watch', 'Unusual PowerShell command');
      }
    });
  };

  // ---- Simulate an alert ----------------------------------------------------
  P.simNext = function () {
    if (!this.kb.length) return null;
    if (!this.simNextMachine || !this.machineById(this.simNextMachine).online) this.pickSimMachine();
    return { entry: this.kb[this.simDone % this.kb.length], machine: this.simNextMachine,
             done: this.simDone % this.kb.length, total: this.kb.length, round: Math.floor(this.simDone / this.kb.length) };
  };

  P.machineById = function (id) {
    return this.machines.filter(function (m) { return m.id === id; })[0] || {};
  };

  P.pickSimMachine = function () {
    var up = this.machines.filter(function (m) { return m.online; });
    this.simNextMachine = up.length ? up[Math.floor(Math.random() * up.length)].id : null;
  };

  // Fire the next entry. start = where the sweep is now. One of the entry's
  // cases is picked at random: its usual answer, or one of the situations
  // its "routine" / "act now" patterns recognise.
  // Real-time AI response for one simulated alert (lab copy only). The server
  // picks the test alert itself; only the rule number and case are sent.
  // The answer replaces ev.ai when it arrives; the panel redraws by itself.
  function askRealTime(ev, rule, caseIdx) {
    ev.ai = { pending: true, started: Date.now() };
    var ctl = window.AbortController ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 630000) : null;
    fetch('/api/ai/ask', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rule: String(rule), 'case': caseIdx }),
      signal: ctl ? ctl.signal : undefined
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        ev.ai = r.ok ? d : { error: d.error || ('The server answered ' + r.status + '.') };
      });
    }).catch(function () {
      ev.ai = { error: 'Couldn’t reach the server, or the private AI took too long.' };
    }).then(function () { if (timer) clearTimeout(timer); });
  }

  P.simulate = function (start, N) {
    var next = this.simNext();
    if (!next || !next.machine) return null;
    var e = next.entry, m = this.machineById(next.machine);
    var options = [{ answer: e.answer, reason: null }].concat(e.cases);
    var pickIdx = Math.floor(Math.random() * options.length), pick = options[pickIdx];
    var ev = { entry: e, m: m.id, answer: pick.answer, reason: pick.reason, t: Date.now(),
               n: next.done + 1, total: next.total };
    // The private AI's answer to this same alert, if one was generated (js/ai-demo.js).
    var ai = window.AI_DEMO && window.AI_DEMO.items;
    ev.ai = ai ? ai[e.rule + ':' + (pickIdx - 1)] || null : undefined;
    // On the lab copy (served by wazuh_middleware's vitals_server.py, which
    // sets window.VITALS_LAB), ask the private AI about this alert in real
    // time instead. The public site never has VITALS_LAB, so nothing changes there.
    if (window.VITALS_LAB && window.VITALS_LAB.realTimeAI) askRealTime(ev, e.rule, pickIdx - 1);
    var shown = e.title;
    // For "About this activity" when its Recent-activity line is clicked
    var info = { title: e.title, level: e.level, reason: pick.reason };
    if (e.kind === 'activity') {
      // A spike just ahead of the sweep; its Recent-activity line appears as it's drawn.
      this.sweepActivity.push({ m: m.id, idx: Math.min(N - 1, start + 4), level: e.level,
                              verdict: pick.answer, text: shown, fired: false, info: info });
    } else if (e.kind === 'exposure') {
      // An opening found (or, for "no action needed", one closed).
      var cur = this.expAt(m, start, N);
      m.expPrev = cur; m.expStart = start;
      m.expTarget = Math.max(0, Math.round(cur) + (pick.answer === 'none' ? -1 : 1));
      this.addLog(m.id, 'exposure', pick.answer === 'none' ? 'good' : pick.answer, shown, null, 1, info);
    } else {
      // Health: no Health line in the Mockup, so it's listed and explained only.
      this.addLog(m.id, 'health', pick.answer === 'none' ? 'none' : pick.answer, shown, null, 1, info);
    }
    this.simAlert = ev;
    this.simDone += 1;
    this.pickSimMachine();
    return ev;
  };

  P.setScenario = function (id) {
    var self = this;
    this.scenario = id;
    this.malwareFired = false;
    var silent = SILENT[id];
    this.machines.forEach(function (m) {
      if (silent && m.id === silent.id) {
        if (m.online) {
          m.online = false;
          m.lastSeen = Date.now() - silent.minutesAgo * 60000;
          m.why = silent.why;
          self.addLog(m.id, 'health', m.critical ? 'act' : 'watch', 'Stopped reporting');
        }
      } else if (!m.online) {
        m.online = true;
        m.why = null;
        m.lastSeen = null;
        m.cameBackTick = self.tickNo + 1;
        self.addLog(m.id, 'health', 'good', 'Reporting again');
      }
    });
  };

  window.Simulator = Simulator;
})();
