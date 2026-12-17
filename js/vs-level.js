/* Vital Signs (VS) activity levels: Wazuh rates rules 0-15, Vital Signs
   uses 1-10. The same mapping as vs_level.py in the middleware:
     Wazuh  15  14  13  12  10-11  8-9  6-7  4-5  1-3  0
     VS     10   9   8   7    6     5    4    3    2   1
   The page shows both and draws spike heights from the VS level. */
(function () {
  var TABLE = [1, 2, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 8, 9, 10];
  function level(wazuh) {
    var l = Number(wazuh);
    if (wazuh === null || wazuh === undefined || wazuh === '' || isNaN(l)) return null;
    return TABLE[Math.max(0, Math.min(15, Math.round(l)))];
  }
  // "VS 7 · Wazuh level 12"
  function label(wazuh, vs) {
    var v = vs != null ? vs : level(wazuh);
    return v == null ? '' : 'VS ' + v + ' · Wazuh level ' + wazuh;
  }
  window.VS = { level: level, label: label, MAX: 10 };
})();
