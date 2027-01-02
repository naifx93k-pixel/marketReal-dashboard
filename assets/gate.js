/* Password gate for the published dashboard (built by cloud/build_site.py).
   The figures are in data/dashboard-data.enc, encrypted with AES-256-GCM. This script asks for the password,
   derives the key in the browser (PBKDF2-SHA256), decrypts, and only then starts the dashboard (assets/app.js).
   The dashboard reads data/dashboard-data.json as usual: requests for that file are answered here, from the
   decrypted copy, so its hourly "new data?" check keeps working. The password never leaves the browser.
   "Remember on this device" keeps the derived key (not the password) in this browser's local storage. */
(function () {
  "use strict";
  var STORE = "uae-re-dashboard-key";
  var DATA = "data/dashboard-data.json";
  var ENC = "data/dashboard-data.enc";
  var origFetch = window.fetch.bind(window);
  var KEY = null, KID = null;

  function bytes(b64) { var s = atob(b64), a = new Uint8Array(s.length); for (var i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); return a; }
  function toB64(buf) { var a = new Uint8Array(buf), s = ""; for (var i = 0; i < a.length; i++) s += String.fromCharCode(a[i]); return btoa(s); }
  function hex(buf) { return Array.prototype.map.call(new Uint8Array(buf), function (x) { return ("0" + x.toString(16)).slice(-2); }).join(""); }

  function getEnv() {
    return origFetch(ENC + "?v=" + Date.now(), { cache: "no-store", credentials: "same-origin" }).then(function (r) {
      if (!r.ok) throw new Error("The encrypted data file could not be loaded (" + r.status + ").");
      return r.json();
    });
  }
  function kidOf(raw) {
    var pre = new TextEncoder().encode("kid|"), all = new Uint8Array(pre.length + raw.byteLength);
    all.set(pre, 0); all.set(new Uint8Array(raw), pre.length);
    return crypto.subtle.digest("SHA-256", all).then(function (h) { return hex(h).slice(0, 16); });
  }
  function importRaw(raw) { return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, true, ["decrypt"]); }
  function derive(pw, env) {
    return crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveBits"]).then(function (km) {
      return crypto.subtle.deriveBits({ name: "PBKDF2", salt: bytes(env.salt), iterations: env.iter, hash: "SHA-256" }, km, 256);
    });
  }
  function decrypt(env) {
    return crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes(env.iv) }, KEY, bytes(env.ct)).then(function (pt) {
      return new TextDecoder().decode(pt);
    });
  }
  function useRaw(raw) {
    return Promise.all([importRaw(raw), kidOf(raw)]).then(function (r) { KEY = r[0]; KID = r[1]; return raw; });
  }

  // Answer the dashboard's requests for the readable data file from the encrypted one.
  window.fetch = function (url, opts) {
    var u = typeof url === "string" ? url : (url && url.url) || "";
    if (KEY && u.indexOf(DATA) === 0) {
      return getEnv().then(function (env) {
        if (env.kid !== KID) { lock(true); throw new Error("The password has changed. Sign in again."); }
        return decrypt(env);
      }).then(function (txt) { return new Response(txt, { status: 200, headers: { "Content-Type": "application/json" } }); });
    }
    return origFetch(url, opts);
  };

  function startDashboard() {
    var b = document.createElement("button");
    b.type = "button"; b.className = "gate-lock"; b.textContent = "Sign out";
    b.addEventListener("click", function () { lock(false); });
    document.body.appendChild(b);
    var s = document.createElement("script"); s.src = "assets/app.js?v=0d1c61eaeb"; document.body.appendChild(s);
  }
  function lock(changed) {
    try { localStorage.removeItem(STORE); sessionStorage.removeItem(STORE); } catch (e) { /* storage off */ }
    location.hash = ""; location.reload();
  }

  function showForm(msg) {
    var wrap = document.createElement("div"); wrap.className = "gate-wrap";
    wrap.innerHTML = '<form class="gate-card" autocomplete="on">' +
      '<h1>UAE Real Estate Intelligence</h1><p>Private management dashboard. Enter the password to open it.</p>' +
      '<input type="text" name="username" value="dashboard" autocomplete="username" hidden>' +
      '<label for="gate-pw">Password</label><input id="gate-pw" type="password" autocomplete="current-password" required>' +
      '<div class="gate-row"><input id="gate-remember" type="checkbox"><label for="gate-remember" style="margin:0">Remember on this device</label></div>' +
      '<button type="submit">Open dashboard</button><div class="gate-err" role="alert"></div></form>';
    document.body.appendChild(wrap);
    var form = wrap.querySelector("form"), err = wrap.querySelector(".gate-err"), btn = wrap.querySelector("button");
    if (msg) err.textContent = msg;
    wrap.querySelector("#gate-pw").focus();
    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      btn.disabled = true; err.textContent = "Checking…";
      var pw = wrap.querySelector("#gate-pw").value, remember = wrap.querySelector("#gate-remember").checked;
      getEnv().then(function (env) {
        return derive(pw, env).then(useRaw).then(function (raw) {
          return decrypt(env).then(function () { return raw; });
        });
      }).then(function (raw) {
        try { (remember ? localStorage : sessionStorage).setItem(STORE, toB64(raw)); } catch (e) { /* storage off */ }
        wrap.remove(); startDashboard();
      }).catch(function (e) {
        KEY = null; btn.disabled = false;
        err.textContent = (e && e.name === "OperationError") ? "That password is not right." : String(e && e.message || e);
      });
    });
  }

  if (!(window.crypto && crypto.subtle)) {
    document.addEventListener("DOMContentLoaded", function () { showForm("This browser cannot decrypt the dashboard. Open it over https in an up-to-date browser."); });
    return;
  }
  var saved = null;
  try { saved = localStorage.getItem(STORE) || sessionStorage.getItem(STORE); } catch (e) { /* storage off */ }
  function boot() {
    if (!saved) return showForm();
    useRaw(bytes(saved)).then(getEnv).then(function (env) {
      if (env.kid !== KID) throw new Error("changed");
      return decrypt(env);
    }).then(startDashboard).catch(function () {
      try { localStorage.removeItem(STORE); sessionStorage.removeItem(STORE); } catch (e) { /* storage off */ }
      KEY = null; showForm("Please sign in again.");
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot); else boot();
})();
