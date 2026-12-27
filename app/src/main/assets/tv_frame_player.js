(function () {
  // Dulo-style remote controls for video players embedded from other sites
  // (dulo.site embeds vidfast.vc / vidstuck.cc frames). Registered by
  // MainActivity via addDocumentStartJavaScript, so it runs inside cross-origin
  // frames the page scripts can't reach. Only acts in sub-frames that have a
  // <video>; it drives that <video> directly (seek/play/pause) and never
  // touches its source.
  //
  // Two modes:
  //  - seek (default): Left/Right seek, Enter toggles play/pause.
  //  - controls: entered with Up/Down. The player's own on-screen buttons
  //    (subtitles, settings, next episode, ...) become D-pad navigable: every
  //    visible element with cursor:pointer is a target, Enter clicks it. Those
  //    players are built for a mouse, so their controls are not focusable and a
  //    TV has no pointer to make them auto-hide - we hide them ourselves.
  //
  // Back: while the controls are visible, Back leaves controls mode / closes an
  // open menu / hides the controls (the page's Back handler forwards it here).
  // With the controls already hidden Back is left to the app, which exits.
  if (window.top === window || window.__duloTvFramePlayer) return;
  window.__duloTvFramePlayer = true;

  (function () {
    function injectBaseStyle() {
      var p = document.head || document.documentElement;
      if (!p) { setTimeout(injectBaseStyle, 25); return; }
      if (document.getElementById('dulo-frame-base-style')) return;
      var st = document.createElement('style');
      st.id = 'dulo-frame-base-style';
      st.textContent =
        'html,body{margin:0!important;background:#000!important;overflow:hidden!important;height:100%!important}' +
        'video{object-fit:contain!important;background:transparent!important;filter:none!important;-webkit-filter:none!important}';
      p.appendChild(st);
    }
    injectBaseStyle();
    document.addEventListener('DOMContentLoaded', injectBaseStyle);
  })();

  var STEPS = [10, 10, 20, 30, 60];   // seconds per press; grows on quick repeats
  var STREAK_MS = 1500, OSD_MS = 1800, IDLE_HIDE_MS = 5000, STATE_MS = 1500;
  var streak = 0, lastDir = 0, lastAt = 0, osd = null, osdTimer = null;
  var mode = 'seek', uiHidden = false, masked = [], focusEl = null;
  var idleTimer = null, styleEl = null;

  function video() {
    var vs = document.querySelectorAll('video'), best = null, area = 0;
    for (var i = 0; i < vs.length; i++) {
      var r = vs[i].getBoundingClientRect();
      if (r.width * r.height > area) { area = r.width * r.height; best = vs[i]; }
    }
    return best;
  }

  function fmt(t) {
    t = Math.max(0, Math.floor(t || 0));
    var h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = t % 60;
    return (h ? h + ':' + (m < 10 ? '0' : '') : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }

  // ---- small toast ("+20s", "Paused", "2x") - the player draws its own bar --
  function showOsd(v, note) {
    if (!osd) {
      osd = document.createElement('div');
      osd.style.cssText =
        'position:fixed;top:12%;left:50%;transform:translateX(-50%);z-index:2147483647;' +
        'pointer-events:none;padding:8px 18px;border-radius:999px;background:rgba(0,0,0,.6);' +
        'font:600 20px/1.3 sans-serif;color:#fff;transition:opacity .2s;opacity:0;white-space:nowrap;';
      (document.body || document.documentElement).appendChild(osd);
    }
    var d = v.duration || 0;
    osd.textContent = (note ? note + '   ' : '') + fmt(v.currentTime) + (d ? ' / ' + fmt(d) : '');
    osd.style.opacity = '1';
    clearTimeout(osdTimer);
    osdTimer = setTimeout(function () { osd.style.opacity = '0'; }, OSD_MS);
  }

  function seek(v, dir) {
    var now = Date.now();
    streak = dir === lastDir && now - lastAt < STREAK_MS ? Math.min(streak + 1, STEPS.length - 1) : 0;
    lastDir = dir; lastAt = now;
    var step = STEPS[streak] * dir;
    var d = v.duration || Infinity;
    v.currentTime = Math.min(Math.max(0, v.currentTime + step), d - 1);
    showOsd(v, (dir > 0 ? '+' : '−') + Math.abs(step) + 's');
  }

  function toggle(v) {
    if (v.paused) { var p = v.play(); if (p && p.catch) p.catch(function () {}); } else v.pause();
  }

  // ---- controls navigation ---------------------------------------------------
  function effOpacity(el) {
    var o = 1;
    for (var n = el; n && n.nodeType === 1; n = n.parentElement) {
      var cs = getComputedStyle(n);
      if (cs.visibility === 'hidden' || cs.display === 'none') return 0;
      o *= parseFloat(cs.opacity);
    }
    return o;
  }

  // Visible clickable things: cursor:pointer, outermost only, big enough to
  // press, on screen. The wide seek bar is left out (Left/Right seek instead).
  function targets() {
    var out = [], all = document.querySelectorAll('body *');
    var vw = window.innerWidth, vh = window.innerHeight;
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (el === osd) continue;
      if (getComputedStyle(el).cursor !== 'pointer') continue;
      var p = el.parentElement;
      if (p && getComputedStyle(p).cursor === 'pointer') continue;
      var r = el.getBoundingClientRect();
      if (r.width < 16 || r.height < 16) continue;
      if (r.width > vw * 0.6 && r.height < 90) continue;   // progress bar
      if (r.right <= 0 || r.bottom <= 0 || r.left >= vw || r.top >= vh) continue;
      if (effOpacity(el) < 0.1) continue;
      out.push(el);
    }
    return out;
  }

  function center(el) {
    var r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }

  function ensureStyle() {
    if (styleEl) return;
    styleEl = document.createElement('style');
    styleEl.textContent =
      '.__dulo-focus{outline:4px solid #f5a623 !important;outline-offset:3px !important;' +
      'border-radius:10px !important;box-shadow:0 0 0 8px rgba(245,166,35,.25) !important;}';
    (document.head || document.documentElement).appendChild(styleEl);
  }

  function setFocus(el) {
    if (focusEl && focusEl.classList) focusEl.classList.remove('__dulo-focus');
    focusEl = el || null;
    if (focusEl) { ensureStyle(); focusEl.classList.add('__dulo-focus'); }
  }

  function defaultTarget(list) {
    var c = { x: window.innerWidth / 2, y: window.innerHeight / 2 }, best = null, bd = Infinity;
    list.forEach(function (el) {
      var p = center(el), d = Math.abs(p.x - c.x) + Math.abs(p.y - c.y);
      if (d < bd) { bd = d; best = el; }
    });
    return best;
  }

  function moveFocus(dir) {
    var list = targets();
    if (!list.length) return;
    if (!focusEl || list.indexOf(focusEl) < 0) { setFocus(defaultTarget(list)); return; }
    var o = center(focusEl), best = null, bs = Infinity, horiz = dir === 'left' || dir === 'right';
    list.forEach(function (el) {
      if (el === focusEl) return;
      var p = center(el), dx = p.x - o.x, dy = p.y - o.y;
      var ok = dir === 'left' ? dx < -4 : dir === 'right' ? dx > 4 : dir === 'up' ? dy < -4 : dy > 4;
      if (!ok) return;
      var prim = horiz ? Math.abs(dx) : Math.abs(dy), perp = horiz ? Math.abs(dy) : Math.abs(dx);
      var score = prim + perp * 2.5;
      if (score < bs) { bs = score; best = el; }
    });
    if (best) setFocus(best);
  }

  function fire(el, type, x, y) {
    var Ctor = type.indexOf('pointer') === 0 && window.PointerEvent ? PointerEvent : MouseEvent;
    try {
      el.dispatchEvent(new Ctor(type, {
        bubbles: true, cancelable: true, view: window, clientX: x, clientY: y,
        button: 0, buttons: /down$/.test(type) ? 1 : 0, pointerType: 'mouse', isPrimary: true
      }));
    } catch (e) { /* ignore */ }
  }

  function activate(el) {
    var before = targets();
    var c = center(el);
    ['pointerover', 'mouseover', 'pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']
      .forEach(function (t) { fire(el, t, c.x, c.y); });
    // A menu usually opens (or the button vanishes): move focus into what is new.
    setTimeout(function () {
      var after = targets();
      var fresh = after.filter(function (e) { return before.indexOf(e) < 0; });
      if (fresh.length) {
        var best = null, bd = Infinity;
        fresh.forEach(function (e) {
          var p = center(e), d = Math.abs(p.x - c.x) + Math.abs(p.y - c.y);
          if (d < bd) { bd = d; best = e; }
        });
        setFocus(best);
      } else if (focusEl && after.indexOf(focusEl) < 0) {
        setFocus(defaultTarget(after));
      }
    }, 250);
  }

  // ---- hide / show the player's own UI ----------------------------------------
  // Hide only the branches that contain a clickable control, leaving the video
  // and any subtitle layer alone. visibility:hidden, so layout doesn't shift.
  function hideUi() {
    if (uiHidden) return;
    var v = video();
    if (!v) return;
    var list = targets(), path = [];
    for (var n = v; n; n = n.parentElement) path.push(n);
    var roots = [];
    list.forEach(function (el) {
      var n = el;
      while (n && n.parentElement && path.indexOf(n.parentElement) < 0) n = n.parentElement;
      if (!n || path.indexOf(n) >= 0 || n === document.body) return;
      if (roots.indexOf(n) < 0) roots.push(n);
    });
    masked = roots.map(function (e) {
      var rec = { el: e, v: e.style.getPropertyValue('visibility'), p: e.style.getPropertyPriority('visibility') };
      e.style.setProperty('visibility', 'hidden', 'important');
      return rec;
    });
    // Title/clock text that sits outside those branches (same layer, not clickable).
    var layer = masked.length ? masked[0].el.parentElement : null;
    if (layer) {
      for (var i = 0; i < layer.children.length; i++) {
        var c = layer.children[i];
        if (c === osd || path.indexOf(c) >= 0 || /^(SCRIPT|STYLE|LINK)$/.test(c.tagName)) continue;
        if (masked.some(function (m) { return m.el === c; })) continue;
        if (c.querySelector && c.querySelector('video')) continue;
        masked.push({ el: c, v: c.style.getPropertyValue('visibility'), p: c.style.getPropertyPriority('visibility') });
        c.style.setProperty('visibility', 'hidden', 'important');
      }
    }
    setFocus(null);
    mode = 'seek';
    uiHidden = true;
    report();
  }

  function showUi() {
    if (uiHidden) {
      masked.forEach(function (m) {
        m.el.style.removeProperty('visibility');
        if (m.v) m.el.style.setProperty('visibility', m.v, m.p);
      });
      masked = [];
      uiHidden = false;
      // Wake the player's own idle logic in case it hid its controls meanwhile.
      var x = window.innerWidth / 2, y = window.innerHeight / 2;
      ['pointermove', 'mousemove'].forEach(function (t) { fire(document.body, t, x, y); });
      report();
    }
    armIdle();
  }

  function armIdle() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(function () {
      var v = video();
      if (v && !v.paused && mode === 'seek') hideUi();
    }, IDLE_HIDE_MS);
  }

  function report() {
    if (!video()) return;       // no player yet: stay silent so the page keeps Up/Down
    try {
      (window.top || window.parent).postMessage({ duloTvFrameState: { hidden: uiHidden, mode: mode } }, '*');
    } catch (e) { /* ignore */ }
  }

  // ---- key handling -------------------------------------------------------------
  function onBack() {
    if (uiHidden) return;                       // the app handles it (exits)
    var sig = function () { return targets().length; };
    var was = sig();
    if (mode === 'controls') {
      // First try to close an open menu the way the player would.
      ['keydown', 'keyup'].forEach(function (t) {
        var ev = { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true };
        (document.activeElement || document.body).dispatchEvent(new KeyboardEvent(t, ev));
        document.dispatchEvent(new KeyboardEvent(t, ev));
      });
      setTimeout(function () {
        if (sig() !== was) {                    // a menu closed - stay in controls
          setFocus(defaultTarget(targets()));
          return;
        }
        mode = 'seek'; setFocus(null); hideUi();
      }, 220);
      return;
    }
    hideUi();
  }

  function handleKey(k) {
    var v = video();
    if (!v) return false;
    if (k === 'back') { onBack(); return true; }

    var wasHidden = uiHidden;
    showUi();                                   // any key brings the controls back

    if (mode === 'controls' && !wasHidden) {
      if (k === 'left' || k === 'right' || k === 'up' || k === 'down') { moveFocus(k); armIdle(); return true; }
      if (k === 'enter') {
        if (focusEl && document.contains(focusEl)) activate(focusEl);
        else setFocus(defaultTarget(targets()));
        return true;
      }
    }

    if (k === 'up' || k === 'down') {
      mode = 'controls';
      setFocus(defaultTarget(targets()));
      report();
      clearTimeout(idleTimer);                  // no auto-hide while browsing controls
      return true;
    }
    if (k === 'left' || k === 'right') { seek(v, k === 'right' ? 1 : -1); return true; }
    if (k === 'enter') { toggle(v); setTimeout(function () { showOsd(v, v.paused ? 'Paused' : ''); }, 60); return true; }
    if (k === 'playpause') { toggle(v); return true; }
    return false;
  }

  // Capture phase on window, so the player's own key handling doesn't also act
  // on the same press (used when focus is inside this frame).
  window.addEventListener('keydown', function (e) {
    var map = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down',
                Enter: 'enter', ' ': 'enter', MediaPlayPause: 'playpause' };
    var k = map[e.key];
    if (!k || !video()) return;
    if (handleKey(k)) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);

  function forwardToChildren(msg) {
    var frames = document.querySelectorAll('iframe');
    for (var i = 0; i < frames.length; i++) {
      try {
        if (frames[i].contentWindow) frames[i].contentWindow.postMessage(msg, '*');
      } catch (e) { /* ignore */ }
    }
  }

  // Remote keys relayed by the app's page script (tv_navigation.js) or an
  // outer wrapper iframe (for multi-level embeds like vidsrc.mov -> vidsrc.sh).
  window.addEventListener('message', function (e) {
    var k = e.data && e.data.duloTvKey;
    if (!k || (e.source !== window.parent && e.source !== window.top)) return;
    if (video()) {
      handleKey(k === 'select' ? 'enter' : k);
    } else {
      forwardToChildren({ duloTvKey: k });
    }
  });

  // Playback speed from the app's menu (relayed the same way).
  window.addEventListener('message', function (e) {
    var rate = e.data && e.data.duloTvRate;
    if (!rate || (e.source !== window.parent && e.source !== window.top)) return;
    wantRate = rate;
    var v = video();
    if (!v) {
      forwardToChildren({ duloTvRate: rate });
      return;
    }
    v.playbackRate = rate;
    showOsd(v, rate === 1 ? 'Normal speed' : rate + 'x');
  });

  // Keep the chosen speed: players reset playbackRate on their own (new
  // source, seek, quality switch) - found live, the speed didn't stick.
  var wantRate = 1;
  ['ratechange', 'loadedmetadata', 'playing'].forEach(function (t) {
    document.addEventListener(t, function (e) {
      var v = e.target;
      if (v.tagName === 'VIDEO' && wantRate !== 1 && Math.abs(v.playbackRate - wantRate) > 0.01) v.playbackRate = wantRate;
    }, true);
  });

  // Paused: keep the controls up. Playing: start the auto-hide countdown.
  document.addEventListener('pause', function (e) {
    if (e.target.tagName !== 'VIDEO') return;
    clearTimeout(idleTimer);
    if (uiHidden) showUi();
  }, true);
  document.addEventListener('play', function (e) {
    if (e.target.tagName === 'VIDEO') armIdle();
  }, true);

  // Tell the page whether our controls are hidden, so it knows whether Back
  // is ours (hide controls) or the app's (leave the title).
  setInterval(function () { if (video()) report(); }, STATE_MS);
  report();
})();
