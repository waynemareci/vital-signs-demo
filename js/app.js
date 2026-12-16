/*
 * app.js - the Mockup | Live switch, and the Live view's data feed.
 *
 * #mockup (default): the monitor fed by the simulator, Activity and Exposure.
 * #live: the monitor fed by /api/latest, Activity, Exposure and Health, one
 *        card per machine. If the feed isn't there yet, the page says so and
 *        offers a clearly labelled preview with sample data.
 *
 * Address options: ?sweep=5 speeds up the mockup; ?feed=sample opens the
 * Live view with sample data straight away.
 */
(function () {
  'use strict';

  var params = new URLSearchParams(location.search);
  var sweep = Number(params.get('sweep')) || 15;
  var POLL_MS = 5000;

  // ---- Mockup ----------------------------------------------------------
  var mockup = new VitalMonitor(document.getElementById('mockup-monitor'), new Simulator(), {
    lanes: ['activity', 'exposure'],
    sweepSeconds: sweep
  });

  // ---- Live --------------------------------------------------------------
  var el = {
    mode: document.getElementById('live-mode'),
    label: document.getElementById('live-mode-label'),
    status: document.getElementById('live-status'),
    offline: document.getElementById('live-offline'),
    root: document.getElementById('live-monitor'),
    sampleBtn: document.getElementById('live-sample')
  };

  var live = {
    source: null,      // 'real' | 'sample' | 'offline'
    feed: null,        // object with fetchLatest()
    model: null,
    monitor: null,
    timer: null,
    shown: false
  };

  var realFeed = {
    fetchLatest: function () {
      return fetch('/api/latest', { cache: 'no-store' }).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      }).then(function (d) {
        if (!d || !Array.isArray(d.snapshots)) throw new Error('not live data');
        return d;
      });
    },
    // The last 24 hours of Activity lines, fetched once when the view opens.
    fetchHistory: function () {
      return fetch('/api/history').then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      });
    }
  };

  function timeText(ms) {
    return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
  }

  function setMode(cls, label, text) {
    el.mode.className = 'mode ' + cls;
    el.label.textContent = label;
    el.status.textContent = text;
  }

  function updateStatus() {
    if (live.source === 'offline') {
      setMode('mode-offline', 'Live', 'Not connected yet.');
      return;
    }
    if (live.source === 'sample') {
      setMode('mode-sample', 'Sample data',
        'A preview of the live view using made-up data in the live format. Nothing here comes from our lab.');
      return;
    }
    var m = live.model;
    if (!m || !m.lastAt) { setMode('mode-offline', 'Live', 'Connecting to the live feed…'); return; }
    var age = Date.now() - m.lastAt;
    if (age > 3 * m.interval * 1000) {
      setMode('mode-paused', 'Live feed paused', 'No update from our lab since ' + timeText(m.lastAt) +
        '. The monitor shows the last data received.');
    } else {
      setMode('mode-live', 'Live', 'Real data from our test lab, updated every ' + m.interval +
        ' seconds, about one update behind real time. Pick a machine that isn’t reporting to see why.');
    }
  }

  function buildMonitor() {
    if (live.monitor) live.monitor.destroy();
    live.monitor = new VitalMonitor(el.root, live.model, {
      lanes: ['activity', 'exposure', 'health'],
      sweepSeconds: live.model.interval
    });
    if (live.shown) live.monitor.start();
  }

  function poll() {
    if (!live.feed) return;
    live.feed.fetchLatest().then(function (data) {
      var model = live.model;
      var changed = model.ingest(data);
      if (!live.monitor || changed) {
        if (model.machines.length) buildMonitor();
      }
      updateStatus();
      // After the first update: fill the list with the rest of the last
      // 24 hours. Without it (sample data, or an older server) the list
      // simply starts with the last 15 minutes.
      if (live.feed.fetchHistory && !model.historyAsked && model.firstSeq !== null) {
        model.historyAsked = true;
        live.feed.fetchHistory().then(function (h) { model.ingestHistory(h); }, function () {});
      }
    }).catch(function () {
      updateStatus();   // keeps showing the last data; status turns to "paused"
    });
  }

  function startFeed(source, feed) {
    live.source = source;
    live.feed = feed;
    live.model = new LiveModel();
    el.offline.hidden = true;
    clearInterval(live.timer);
    live.timer = setInterval(function () { if (live.shown) poll(); }, POLL_MS);
    poll();
  }

  function showOffline() {
    live.source = 'offline';
    el.offline.hidden = false;
    updateStatus();
  }

  function connect() {
    if (params.get('feed') === 'sample') { startFeed('sample', new SampleFeed(15)); return; }
    realFeed.fetchLatest().then(function () { startFeed('real', realFeed); }, showOffline);
  }

  el.sampleBtn.addEventListener('click', function () { startFeed('sample', new SampleFeed(15)); });

  // ---- Switching views -----------------------------------------------------
  var connected = false;
  var views = {
    mockup: { section: document.getElementById('view-mockup'), tab: document.getElementById('tab-mockup') },
    live: { section: document.getElementById('view-live'), tab: document.getElementById('tab-live') }
  };

  function show() {
    var name = location.hash.replace('#', '');
    if (!views[name]) name = 'mockup';
    Object.keys(views).forEach(function (k) {
      var v = views[k], on = k === name;
      v.section.hidden = !on;
      if (on) v.tab.setAttribute('aria-current', 'page'); else v.tab.removeAttribute('aria-current');
    });
    if (name === 'mockup') mockup.start(); else mockup.stop();
    live.shown = name === 'live';
    if (live.shown) {
      if (!connected) { connected = true; connect(); }
      else if (live.monitor) { live.monitor.start(); poll(); }
    } else if (live.monitor) {
      live.monitor.stop();
    }
    document.title = (name === 'live' ? 'Live' : 'Mockup') + ' · Security vital signs';
  }

  setInterval(function () { if (live.shown) updateStatus(); }, 1000);
  window.addEventListener('hashchange', show);
  show();
})();
