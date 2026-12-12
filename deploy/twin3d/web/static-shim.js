// static-shim.js - injected only into the exported static site (tools/export_site.py).
// The online copy is read-only: writes to /api/* and the live websocket need server.py.
(function () {
  window.__STATIC_SITE = true;
  var MSG = 'This is the read-only online demo. Uploading drawings, daily updates and editing work in the installed version.';
  function toast() {
    var t = document.getElementById('static-toast');
    if (!t) {
      t = document.createElement('div'); t.id = 'static-toast';
      t.style.cssText = 'position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:99999;background:#11141a;color:#fff;' +
        'padding:11px 18px;border-radius:10px;font:500 13px system-ui,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.3);max-width:90vw;text-align:center';
      (document.body || document.documentElement).appendChild(t);
    }
    t.textContent = MSG; t.style.display = 'block';
    clearTimeout(t._h); t._h = setTimeout(function () { t.style.display = 'none'; }, 4200);
  }
  function isApiWrite(url, method) {
    method = String(method || 'GET').toUpperCase();
    if (method === 'GET' || method === 'HEAD') return false;
    try { return new URL(url, location.href).pathname.indexOf('/api/') === 0; } catch (e) { return false; }
  }
  var f0 = window.fetch;
  window.fetch = function (input, init) {
    var url = typeof input === 'string' ? input : (input && input.url) || String(input);
    var method = (init && init.method) || (input && input.method) || 'GET';
    if (isApiWrite(url, method)) {
      toast();
      return Promise.resolve(new Response(JSON.stringify({ detail: MSG }), { status: 403, statusText: 'Read-only demo', headers: { 'Content-Type': 'application/json' } }));
    }
    return f0.apply(this, arguments);
  };
  var open0 = XMLHttpRequest.prototype.open, send0 = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url) { this.__ro = isApiWrite(url, method); return open0.apply(this, arguments); };
  XMLHttpRequest.prototype.send = function () {
    if (!this.__ro) return send0.apply(this, arguments);
    toast(); var x = this; setTimeout(function () { x.dispatchEvent(new Event('error')); if (x.onerror) x.onerror(new Event('error')); }, 0);
  };
  var WS0 = window.WebSocket;
  window.WebSocket = function (url, protocols) {
    if (/\/ws\//.test(String(url))) {   // no websocket on a static host: an inert socket that never opens
      return { readyState: 3, send: function () {}, close: function () {}, addEventListener: function () {}, removeEventListener: function () {} };
    }
    return protocols === undefined ? new WS0(url) : new WS0(url, protocols);
  };
  window.WebSocket.prototype = WS0.prototype;
  ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'].forEach(function (k) { window.WebSocket[k] = WS0[k]; });
})();
