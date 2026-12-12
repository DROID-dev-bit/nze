/*
 * View-only protection for embedded plans and the 3D model.
 * A browser cannot truly stop a screenshot or a phone camera; this makes copying deliberate and traceable:
 * no right-click / drag / select, save + print + devtools shortcuts swallowed, printing blanked,
 * the view veiled whenever the window loses focus (snipping tools take focus), and a tiled watermark.
 */
(function () {
  if (window.__protected) return; window.__protected = true;
  var d = document, stamp = new Date().toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  var who = ''; try { var a = JSON.parse(localStorage.getItem('pmc.auth') || 'null'), u = a && a.user; who = u && (u.displayName || u.userName) || ''; } catch (e) {}
  var text = 'B-SMILE · IOC Rotary Flyover · View only' + (who ? ' · ' + who : '') + ' · ' + stamp;

  var css = d.createElement('style');
  css.textContent =
    'html,body{-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}' +
    'img,canvas,video{-webkit-user-drag:none;user-drag:none}' +
    '.pv-wm{position:fixed;inset:0;z-index:2147483646;pointer-events:none;opacity:.13;' +
    'background-image:url("data:image/svg+xml;utf8,' + encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="460" height="230"><text x="20" y="130" transform="rotate(-24 230 115)" ' +
      'font-family="Inter,Segoe UI,Arial" font-size="15" font-weight="600" fill="#0a2a52">' + text.replace(/&/g, '&amp;').replace(/</g, '&lt;') + '</text></svg>') + '")}' +
    '.pv-veil{position:fixed;inset:0;z-index:2147483647;display:none;place-items:center;background:rgba(10,42,82,.55);' +
    'backdrop-filter:blur(26px);-webkit-backdrop-filter:blur(26px);color:#fff;font:600 15px Inter,Segoe UI,Arial;letter-spacing:.02em;text-align:center}' +
    'body.pv-off .pv-veil{display:grid}' +
    '@media print{body *{display:none!important}body:after{content:"Printing is disabled for this drawing.";display:block;padding:40px;font:16px Arial}}';
  d.head.appendChild(css);

  function mount() {
    var wm = d.createElement('div'); wm.className = 'pv-wm'; wm.setAttribute('aria-hidden', 'true');
    var veil = d.createElement('div'); veil.className = 'pv-veil'; veil.innerHTML = '<div>View only<br><small style="font-weight:400;opacity:.8">Click here to continue</small></div>';
    d.body.appendChild(wm); d.body.appendChild(veil);
  }
  if (d.body) mount(); else d.addEventListener('DOMContentLoaded', mount);

  function focused() { try { return window.top.document.hasFocus(); } catch (e) { return d.hasFocus(); } }
  function check() { setTimeout(function () { d.body && d.body.classList.toggle('pv-off', !focused()); }, 60); }
  window.addEventListener('blur', check); window.addEventListener('focus', check);
  d.addEventListener('visibilitychange', check);
  try { if (window.top !== window) { window.top.addEventListener('blur', check); window.top.addEventListener('focus', check); } } catch (e) {}

  d.addEventListener('contextmenu', function (e) { e.preventDefault(); }, true);
  d.addEventListener('dragstart', function (e) { e.preventDefault(); }, true);
  d.addEventListener('copy', function (e) { e.preventDefault(); }, true);
  function keys(e) {
    var k = (e.key || '').toLowerCase(), mod = e.ctrlKey || e.metaKey;
    if (k === 'printscreen' || e.code === 'PrintScreen') {
      d.body.classList.add('pv-off'); try { navigator.clipboard && navigator.clipboard.writeText(''); } catch (x) {}
      setTimeout(function () { d.body.classList.remove('pv-off'); }, 1500);
    }
    if ((mod && /^(s|p|u)$/.test(k)) || k === 'f12' || (mod && e.shiftKey && /^(i|j|c|s)$/.test(k)) || (e.metaKey && e.shiftKey && /^[345]$/.test(k))) {
      e.preventDefault(); e.stopPropagation();
      if (e.metaKey && e.shiftKey) d.body.classList.add('pv-off');
    }
  }
  window.addEventListener('keydown', keys, true); window.addEventListener('keyup', keys, true);
  window.addEventListener('beforeprint', function () { d.body.classList.add('pv-off'); });
  window.addEventListener('afterprint', check);
})();
