/*
 * sample-feed.js - made-up data in the live format, for previewing the
 * Live view before the real feed is connected (and for testing).
 *
 * It behaves like /api/latest: fetchLatest() resolves to the same JSON,
 * with a new snapshot every 15 seconds. The page labels it "Sample data"
 * whenever it is in use.
 */
(function () {
  'use strict';

  var MACHINES = [
    { name: 'Server 1', role: 'Security server (Linux)', open: 14 },
    { name: 'Server 2', role: 'Windows Server', open: 22 },
    { name: 'Test PC 1', role: 'Windows Server test machine', open: 31 },
    { name: 'Test PC 2', role: 'Windows 11 test machine', open: 27 },
    { name: 'Front desk PC', role: 'Windows 10 PC', open: 19 }
  ];

  var ROUTINE = {
    linux: [['Sign-in attempt for a user that doesn’t exist (routine scan)', 5], ['Software list refreshed', 3]],
    windows: [['Successful Windows sign-in', 3], ['Windows service started', 3], ['Scheduled task ran', 3], ['User signed out', 3]]
  };

  function SampleFeed(intervalS) {
    this.interval = intervalS || 15;
    this.machines = MACHINES.map(function (m) { return { name: m.name, role: m.role, online: true, open: m.open, downFor: 0 }; });
    this.snapshots = [];
    this.seq = 1000;
    // Fifteen minutes of history, so the page starts full.
    var now = Date.now();
    for (var k = 59; k >= 1; k--) this.make(now - k * this.interval * 1000);
    this.nextAt = now;
  }

  var P = SampleFeed.prototype;

  P.make = function (at) {
    var R = Math.random, iv = this.interval * 1000, items = [];
    function item(m, kind, level, answer, title, count) {
      var it = { at: new Date(at - Math.floor(R() * iv)).toISOString(), machine: m.name, kind: kind, level: level, answer: answer, title: title };
      if (count > 1) it.count = count;
      items.push(it);
    }
    this.machines.forEach(function (m) {
      // Occasionally a test machine stops reporting for about a minute.
      if (m.downFor > 0) { m.downFor -= 1; if (m.downFor === 0) m.online = true; }
      else if (/^Test PC/.test(m.name) && R() < 0.004) { m.online = false; m.downFor = 4; m.downAt = at; }
      if (!m.online) return;
      var pool = m.name === 'Server 1' ? ROUTINE.linux : ROUTINE.windows;
      if (R() < 0.35) { var r = pool[Math.floor(R() * pool.length)]; item(m, 'activity', r[1], 'none', r[0]); }
      if (R() < 0.04) item(m, 'activity', 7, 'watch', 'Several failed sign-ins in a row');
      if (R() < 0.02) item(m, 'activity', 8, 'watch', 'Program started from an unusual folder');
      if (R() < 0.006) item(m, 'activity', 10, 'act', 'Failed sign-ins from outside your network');
      // Now and then a machine catches up after being away: a burst of
      // routine alerts arriving together, combined into one line.
      if (R() < 0.004) item(m, 'activity', 3, 'none', 'A program started', 120 + Math.floor(R() * 600));
      if (R() < 0.01) { m.open += 1; item(m, 'exposure', 7, 'watch', 'Security check failed: a weak setting was found'); }
      else if (R() < 0.01 && m.open > 3) { m.open -= 1; item(m, 'exposure', 3, 'good', 'An out-of-date program was updated'); }
    });
    this.seq += 1;
    this.snapshots.push({
      seq: this.seq,
      at: new Date(at).toISOString(),
      machines: this.machines.map(function (m) {
        var out = { name: m.name, role: m.role, online: m.online, open: m.open };
        if (!m.online) {
          out.last_seen = new Date(m.downAt || at).toISOString();
          out.why = {
            cause: 'Probably off, restarting, or stuck',
            detail: 'The virtual machine went quiet without saying goodbye. Lab machines usually do that when they’re powered off, restarting, or frozen.',
            steps: ['Check its power state in the ESXi Host Client; power it on if it’s off.',
              'If it’s on, open its console to see whether it’s stuck or installing updates.',
              'If it’s running normally, restart its Wazuh agent.'],
            checks: ['It went quiet without a ‘stopping’ message.']
          };
        }
        return out;
      }),
      items: items
    });
    if (this.snapshots.length > 60) this.snapshots.shift();
  };

  P.fetchLatest = function () {
    var now = Date.now();
    while (this.nextAt <= now) { this.make(this.nextAt); this.nextAt += this.interval * 1000; }
    return Promise.resolve({ v: 1, interval_s: this.interval, snapshots: this.snapshots.slice() });
  };

  window.SampleFeed = SampleFeed;
})();
