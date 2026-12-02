// Runs before the first paint (classic script, CSP-safe): applies the last known theme / glass / performance /
// language to <html> so a dark-mode user never sees a light flash. state.js remembers these keys after every change.
(function () {
  try {
    var get = function (k, d) { var v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); };
    var r = document.documentElement;
    var theme = get('cairn.theme', 'auto');
    if (theme === 'light' || theme === 'dark') r.setAttribute('data-theme', theme);
    r.setAttribute('data-glass', get('cairn.glass', true) === false ? 'off' : 'on');
    var perf = get('cairn.perf', 'auto');
    if (perf === 'on' || (perf === 'auto' && get('cairn.slow', false) === true)) r.setAttribute('data-perf', 'low');
    if (get('cairn.font', 'serif') === 'sans') r.setAttribute('data-font', 'sans');
    r.lang = get('cairn.lang', 'en') === 'ru' ? 'ru' : 'en';
  } catch (e) { /* storage blocked: defaults apply */ }
})();
