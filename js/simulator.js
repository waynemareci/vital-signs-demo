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

  var ROUTINE = ['Routine sign-in', 'Windows service started', 'Scheduled task ran',
    'Software list refreshed', 'User signed out'];

  function Simulator() {
    this.groups = [
      { id: 'servers', name: 'Servers' },
      { id: 'lab', name: 'Test lab' },
      { id: 'office', name: 'Office' }
    ];
    var base = [
      ['Server 1', 'servers', 'Security server', 14],
      ['Server 2', 'servers', 'Windows server', 22],
      ['Test PC 1', 'lab', 'Windows Server test machine', 31],
      ['Test PC 2', 'lab', 'Windows 11 test machine', 27],
      ['Front desk PC', 'office', 'Windows 10 PC', 19]
    ];
    this.machines = base.map(function (b) {
      return {
        id: b[0], group: b[1], role: b[2], online: true, cameBackTick: -99,
        expPrev: b[3], expTarget: b[3], expStart: 0
      };
    });
    this.scenarios = [
      { id: 'quiet', label: 'Normal day', desc: 'Routine activity, every machine reporting.' },
      { id: 'logins', label: 'Password guessing', desc: 'Repeated failed sign-ins on Server 2, some from outside the network.' },
      { id: 'offline', label: 'Machine goes silent', desc: 'Test PC 1 stops reporting.' },
      { id: 'malware', label: 'Harmful program', desc: 'A known harmful program is found on Test PC 2.' },
      { id: 'patch', label: 'Patch day', desc: 'Updates close open issues on every machine.' }
    ];
    this.scenario = 'quiet';
    this.malwareFired = false;
    this.log = [];
    this.logId = 0;
    this.sweepEvents = [];
    this.tickNo = 0;
    this.lastUpdate = new Date();
  }

  var P = Simulator.prototype;

  P.addLog = function (m, kind, verdict, text) {
    this.logId += 1;
    this.log.unshift({ id: this.logId, t: Date.now(), m: m, kind: kind, verdict: verdict, text: text });
    if (this.log.length > 400) this.log.pop();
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
    this.sweepEvents = this.sweepEvents.filter(function (e) { return start > 0 && e.idx < start; });
    var s = this.scenario;
    var lo = start + 6, hi = N - 8;
    function add(m, level, verdict, text) {
      if (hi <= lo) return;
      self.sweepEvents.push({ m: m, idx: lo + Math.floor(R() * (hi - lo)), level: level, verdict: verdict, text: text, fired: false });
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
      } else if (start === 0 && R() < 0.05) {
        target = Math.round(cur) + 1;
        self.addLog(m.id, 'exposure', 'watch', 'New scan found a weak setting');
      }
      m.expTarget = target;
      if (!m.online) return;
      if (R() < 0.5) add(m.id, 3, 'none', routine());
      if (R() < 0.15) add(m.id, 3, 'none', routine());
      if (s === 'logins' && m.id === 'Server 2') {
        var n = 3 + Math.floor(R() * 4);
        for (var i = 0; i < n; i++) add(m.id, 5, 'watch', 'Failed sign-in (wrong password)');
        if (R() < 0.6) add(m.id, 10, 'act', 'Failed sign-ins from outside your network');
      }
      if (s === 'malware' && m.id === 'Test PC 2') {
        if (!self.malwareFired) { add(m.id, 12, 'act', 'Known harmful program found'); self.malwareFired = true; }
        else if (R() < 0.5) add(m.id, 8, 'watch', 'Unusual PowerShell command');
      }
    });
  };

  P.setScenario = function (id) {
    var self = this;
    this.scenario = id;
    this.malwareFired = false;
    this.machines.forEach(function (m) {
      if (id === 'offline' && m.id === 'Test PC 1') {
        if (m.online) { m.online = false; self.addLog(m.id, 'health', 'act', 'Stopped reporting'); }
      } else if (!m.online) {
        m.online = true;
        m.cameBackTick = self.tickNo + 1;
        self.addLog(m.id, 'health', 'good', 'Reporting again');
      }
    });
  };

  window.Simulator = Simulator;
})();
