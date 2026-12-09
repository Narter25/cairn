// Runs in <head> before the app's scripts have even finished downloading: starts the two calls every start needs, so their
// answers are already on the way when the app asks (request() in api.js takes them over). Answers nobody asks for are dropped.
(function () {
  try {
    if (!window.fetch) return;
    var headers = { 'X-Cairn': '1', Accept: 'application/json' };
    var start = function (url) { var p = fetch(url, { headers: headers, credentials: 'same-origin' }); p.catch(function () {}); return { p: p, at: Date.now() }; };
    window.__cairnEarly = { '/api/session': start('/api/session'), '/api/chats': start('/api/chats') };
  } catch (e) { /* the app makes the calls itself */ }
})();
