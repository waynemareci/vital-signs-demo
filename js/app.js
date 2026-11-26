/*
 * app.js - the Mockup | Live switch.
 *
 * #mockup (default) shows the monitor fed by the simulator, without the
 * Health line. #live will show the monitor fed by real data; for now it is a
 * placeholder. Add ?sweep=5 to the address for a faster demo.
 */
(function () {
  'use strict';

  var params = new URLSearchParams(location.search);
  var sweep = Number(params.get('sweep')) || 15;

  var mockup = new VitalMonitor(document.getElementById('mockup-monitor'), new Simulator(), {
    lanes: ['events', 'exposure'],
    sweepSeconds: sweep
  });

  var views = {
    mockup: { section: document.getElementById('view-mockup'), tab: document.getElementById('tab-mockup'), monitor: mockup },
    live: { section: document.getElementById('view-live'), tab: document.getElementById('tab-live'), monitor: null }
  };

  function show() {
    var name = location.hash.replace('#', '');
    if (!views[name]) name = 'mockup';
    Object.keys(views).forEach(function (k) {
      var v = views[k], on = k === name;
      v.section.hidden = !on;
      if (on) v.tab.setAttribute('aria-current', 'page'); else v.tab.removeAttribute('aria-current');
      if (v.monitor) { if (on) v.monitor.start(); else v.monitor.stop(); }
    });
    document.title = (name === 'live' ? 'Live' : 'Mockup') + ' · Security vital signs';
  }

  window.addEventListener('hashchange', show);
  show();
})();
