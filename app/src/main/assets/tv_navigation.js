(function () {
  var firstInstall = !window.__duloTvNavInstalled;
  if (firstInstall) window.__duloTvNavInstalled = true;

  // MainActivity re-injects this asset on every real navigation (Home,
  // Search's retry-after-goHome, etc.), but on an SPA the document itself
  // often never actually reloads between those navigations - so a second
  // injection ran this whole IIFE again in the *same* still-alive DOM.
  // Each run has its own closure-scoped state (currentFocus, focusRingEl,
  // ...) and ensureFocusRingEl() only checked its own local variable before
  // creating a new ring element - never document.getElementById - so every
  // extra injection left its own permanent, independently-positioned
  // #dulo-tv-focus-ring div behind (confirmed live: three simultaneous ring
  // rectangles on screen from three stacked injections), plus a whole
  // second/third set of keydown listeners still processing every press.
  // Skip re-running entirely on any injection after the first; the already-
  // exposed window.__duloTvNavRefresh from that first run is enough to
  // re-sync focus for the new page state.
  if (!firstInstall) {
    if (window.__duloTvNavRefresh) window.__duloTvNavRefresh(true);
    return;
  }

  var SEE_ALL = /see\s*all|view\s*all|show\s*all|\bmore\b/i;
  var SKIP_LINK = /^skip\s*(to\s*)?(the\s*)?(main\s*)?(content|navigation|nav)\b/i;
  var TRUSTED_HOSTS = ['dulo.foo', 'dulo.mov', 'dulo.sx', 'flixat9.org', 'take2flix.st'];
  var currentFocus = null;
  var currentVisualFocusEl = null;
  var focusRingEl = null;
  var lastUserFocusAt = 0;

  // A body-level, position:fixed overlay for the focus ring, positioned via
  // getBoundingClientRect() to match the real focused element - NOT styled
  // in-place on the element itself. Found live: a card's own z-index (even
  // set to the max possible value) stayed invisible behind the site's fixed
  // bottom nav dock, because an intermediate ancestor (<main>, here) creates
  // its own stacking context (position:relative + z-index:10) that traps
  // every descendant z-index inside it - no value escapes to compete with a
  // sibling fixed element outside that stacking context. A fixed overlay
  // appended directly to <html> has no such ancestor, so it always wins.
  function ensureFocusRingEl() {
    if (focusRingEl && document.documentElement.contains(focusRingEl)) return focusRingEl;
    focusRingEl = document.createElement('div');
    focusRingEl.id = 'dulo-tv-focus-ring';
    focusRingEl.style.cssText =
      'position: fixed;' +
      'pointer-events: none;' +
      'z-index: 2147483647;' +
      // Embossed/beveled highlight instead of a flat outline ring: a light
      // inset edge on the top-left (simulated light source) and a dark inset
      // edge on the bottom-right give a raised, pressed-metal look; a hairline
      // outer edge keeps it visible against any background, and a soft drop
      // shadow lifts it off the page slightly.
      'box-shadow:' +
      'inset 2px 2px 2px rgba(255,255,255,0.5),' +
      'inset -2px -2px 2px rgba(0,0,0,0.6),' +
      '0 0 0 1px rgba(255,255,255,0.25),' +
      '0 6px 18px rgba(0,0,0,0.4);' +
      'border-radius: 8px;' +
      'transition: top 0.15s ease-out, left 0.15s ease-out, width 0.15s ease-out,' +
      'height 0.15s ease-out, opacity 0.15s ease-out;' +
      'opacity: 0;';
    document.documentElement.appendChild(focusRingEl);
    return focusRingEl;
  }

  // Set while the player's controls are auto-hidden during playback, so the
  // ring can't linger on top of the video.
  var ringSuppressed = false;

  // A ring around the player itself (or anything wrapping the <video>) just
  // draws a beveled box over the picture - never useful on a TV.
  function wrapsVideo(el) {
    return el.tagName === 'VIDEO' || !!el.querySelector('video');
  }

  function syncFocusRing() {
    var ring = ensureFocusRingEl();
    if (
      ringSuppressed ||
      !currentVisualFocusEl ||
      !document.body.contains(currentVisualFocusEl) ||
      wrapsVideo(currentVisualFocusEl)
    ) {
      ring.style.opacity = '0';
      return;
    }
    if (!isVisible(currentFocus || currentVisualFocusEl)) {
      ring.style.opacity = '0';
      return;
    }
    var r = currentVisualFocusEl.getBoundingClientRect();
    ring.style.opacity = '1';
    ring.style.top = r.top + 'px';
    ring.style.left = r.left + 'px';
    ring.style.width = r.width + 'px';
    ring.style.height = r.height + 'px';
  }

  function log(msg) {
    try {
      if (window.DuloTvBridge && window.DuloTvBridge.log) {
        window.DuloTvBridge.log(String(msg));
      }
    } catch (e) { /* ignore */ }
    if (window.console && console.log) console.log('[DuloTvNav] ' + msg);
  }

  // Auto-clicking ("See all", prepare-to-play buttons, etc.) is scoped to
  // dulo.mov regardless of which hosts get this script injected, so basic
  // D-pad movement still works on whatever site a link leads to without
  // also carrying the click-simulation side effects there.
  function isTrustedHost() {
    var h = (location.hostname || '').toLowerCase();
    for (var i = 0; i < TRUSTED_HOSTS.length; i++) {
      var host = TRUSTED_HOSTS[i];
      if (h === host || h.slice(-(host.length + 1)) === '.' + host) return true;
    }
    return false;
  }

  function labelOf(el) {
    if (!el) return '?';
    return (el.getAttribute('aria-label') || el.textContent || el.tagName || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 56);
  }

  // offscreenY: also accept items scrolled out of view vertically (up to one
  // extra screen), so Up/Down can target the very next row even when it
  // hasn't scrolled into the viewport yet.
  function isVisible(el, offscreenY) {
    if (!el || el.nodeType !== 1) return false;
    var r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    var slack = offscreenY ? window.innerHeight : 0;
    if (r.bottom < -slack || r.top > window.innerHeight + slack) return false;
    if (offscreenY && (r.right <= 0 || r.left >= window.innerWidth)) return false;
    var st = window.getComputedStyle(el);
    if (st.visibility === 'hidden' || st.display === 'none') return false;
    // Opacity is only judged on screen: dulo.mov's lower rows (Continue
    // Watching etc.) sit at opacity 0 until scrolled into view (fade-in), and
    // judging them off screen made Down unable to reach them at all (found live).
    var onScreen = r.bottom > 0 && r.top < window.innerHeight;
    if (!onScreen) return true;
    if (st.opacity === '0') return false;
    // A faded-out ancestor (auto-hidden player controls, closed menus) or
    // something drawn on top (an embedded player covering the page's own
    // buttons) also makes it invisible - focusing those left the ring as an
    // empty embossed rectangle in the middle of nowhere.
    for (var a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      if (window.getComputedStyle(a).opacity === '0') return false;
    }
    // Sample the middle of the on-screen part (found live: dulo.site's Play
    // button ended up half below the edge, under the playing video).
    var vl = Math.max(r.left, 0), vr = Math.min(r.right, window.innerWidth);
    var vt = Math.max(r.top, 0), vb = Math.min(r.bottom, window.innerHeight);
    var cx = (vl + vr) / 2, cy = (vt + vb) / 2;
    if (vr - vl >= 1 && vb - vt >= 1 && el.tagName !== 'IFRAME') {
      var top = document.elementFromPoint(cx, cy);
      if (top && top !== el && !el.contains(top) && !top.contains(el) && coversWithPlayer(top, cx, cy)) return false;
    }
    return true;
  }

  // The thing drawn on top at that point is a video player: the frame/video
  // itself, or a wrapper whose own player frame/video covers that point.
  // Not "any ancestor holds a video" - found live: dulo.mov's home has a
  // trailer <video> in its hero, and that rule wrongly hid every card on the
  // page that shared a section with it (Continue Watching became unreachable).
  function coversWithPlayer(top, x, y) {
    if (top.tagName === 'IFRAME') return isPlayerFrame(top);
    var players = top.querySelectorAll('iframe');
    for (var i = 0; i < players.length; i++) {
      if (!isPlayerFrame(players[i])) continue;
      var r = players[i].getBoundingClientRect();
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom && r.width * r.height > 40000) return true;
    }
    return false;
  }

  function isEditable(el) {
    if (!el) return false;
    var tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || el.isContentEditable;
  }

  function isChrome(el) {
    return !!el.closest(
      'nav, header, aside, [role="navigation"], [role="banner"], [role="complementary"]'
    );
  }

  function isSkipLink(el) {
    return SKIP_LINK.test(labelOf(el));
  }

  function rect(el) {
    var r = el.getBoundingClientRect();
    return {
      left: r.left,
      top: r.top,
      right: r.right,
      bottom: r.bottom,
      cx: (r.left + r.right) / 2,
      cy: (r.top + r.bottom) / 2,
      w: r.width,
      h: r.height,
    };
  }

  var NATURALLY_INTERACTIVE_TAGS = /^(A|BUTTON|INPUT|SELECT|TEXTAREA|IFRAME)$/;

  function collectFocusables(offscreenY, scopeRoot) {
    var root = scopeRoot || (isTrustedHost() && hasPlayerVideo() ? findOpenPlayerDialog() : null) || document;
    var sel =
      'a[href], button, [role="button"], [role="link"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], [role="switch"], [role="tab"], input, select, textarea, [tabindex], iframe';
    var nodes = Array.prototype.slice.call(root.querySelectorAll(sel));
    var out = [];
    var seen = new Set();
    nodes.forEach(function (el) {
      if (el.disabled) return;
      if (el.tagName === 'IFRAME' && !isPlayerFrame(el)) return;
      // dulo.site wraps its player frame in aria-hidden="true" (a screen-reader
      // hint, not real hiddenness) - only inert rules a player frame out.
      if (el.closest(el.tagName === 'IFRAME' ? '[inert]' : '[inert], [aria-hidden="true"]')) return;
      if (!isVisible(el, offscreenY)) return;
      if (
        el.tabIndex === -1 &&
        !NATURALLY_INTERACTIVE_TAGS.test(el.tagName) &&
        !el.getAttribute('role')
      ) return;
      seen.add(el);
      out.push(el);
    });
    // Also pick up clickable PLAY NOW / Watch overlays implemented as plain
    // <div>s with cursor:pointer (found live on take2flix.st / flixat9.org).
    if (isFlixatHost() && !scopeRoot) {
      var divs = root.querySelectorAll('div, span');
      for (var i = 0; i < divs.length; i++) {
        var d = divs[i];
        if (seen.has(d) || d.closest('[inert], [aria-hidden="true"]')) continue;
        var txt = (d.textContent || '').replace(/\s+/g, ' ').trim();
        if (txt.length === 0 || txt.length > 32) continue;
        if (!/^(play\s*now|watch\s*now|play)$/i.test(txt)) continue;
        if (window.getComputedStyle(d).cursor !== 'pointer') continue;
        if (!isVisible(d, offscreenY)) continue;
        if (d.parentElement && seen.has(d.parentElement)) continue;
        seen.add(d);
        out.unshift(d);
      }
    }
    return out;
  }

  // A video player embedded from another site (found live: dulo.site's
  // vidstuck.cc frame) is a cross-origin <iframe> this script can't reach
  // into, so remote keys never got to it. It's focusable here; Enter on it
  // asks MainActivity for a native tap at its center, and from then on
  // MainActivity hands D-pad to the WebView natively until Back.
  // Only a real movie player counts: not a YouTube trailer (dulo.mov's home
  // hero plays one in the background - found live, it swallowed Left/Right),
  // and shown in a fixed layer over the page (dulo.site's player dialog).
  function isFlixatHost() {
    var h = (location.hostname || '').toLowerCase();
    if (
      h === 'flixat9.org' || h.slice(-12) === '.flixat9.org' ||
      /^take\d+(flix|tv|movies)\./i.test(h)
    ) return true;
    // Generic fallback for any future FlixNetwork mirror domain on /watch/ pages.
    if (/\/watch\/(movie|tv)\//i.test(location.pathname) && !isTrustedHost()) {
      return !!document.querySelector('a[href*="flixnetwork" i], iframe[src^="http"]');
    }
    return false;
  }

  function isPlayerFrame(el) {
    var r = el.getBoundingClientRect();
    if (r.width < 300 || r.height < 150) return false;
    if (/youtube(-nocookie)?\.com/.test(el.src || '')) return false;
    if (isFlixatHost()) return true;
    for (var n = el; n && n !== document.documentElement; n = n.parentElement) {
      if (window.getComputedStyle(n).position === 'fixed') return true;
    }
    return false;
  }

  function biggestPlayerFrame(items) {
    var best = null, area = 0;
    items.forEach(function (el) {
      if (el.tagName !== 'IFRAME') return;
      var r = el.getBoundingClientRect();
      if (r.width * r.height > area) { area = r.width * r.height; best = el; }
    });
    return area > window.innerWidth * window.innerHeight * 0.2 ? best : null;
  }

  // Minimalistic fullscreen TV cinema mode for embedded player iframes
  // (e.g. take2flix.st / flixat9.org): once tv_frame_player.js reports a live
  // <video> inside the iframe, expand it cleanly to 100vw x 100vh over a black
  // backdrop so there is zero website chrome cluttering the TV screen.
  var cinemaFrameEl = null;
  var cinemaDismissed = false;

  function enterFrameCinema(frame) {
    if (!frame || cinemaDismissed) return;
    if (cinemaFrameEl === frame && document.documentElement.classList.contains('dulo-tv-frame-cinema')) return;
    exitFrameCinema(false);
    cinemaFrameEl = frame;
    frame.classList.add('dulo-tv-cinema-iframe');
    document.documentElement.classList.add('dulo-tv-frame-cinema');
    currentFocus = null;
    currentVisualFocusEl = null;
    ringSuppressed = true;
    syncFocusRing();
  }

  function exitFrameCinema(markDismissed) {
    if (cinemaFrameEl) {
      cinemaFrameEl.classList.remove('dulo-tv-cinema-iframe');
      cinemaFrameEl = null;
    }
    document.documentElement.classList.remove('dulo-tv-frame-cinema');
    ringSuppressed = false;
    if (markDismissed) cinemaDismissed = true;
    syncFocusRing();
  }

  // State reported by tv_frame_player.js from inside the player frame:
  // { hidden: its on-screen controls are hidden, mode: 'seek'|'controls' }.
  var frameState = null;
  var frameStateSource = null;
  window.addEventListener('message', function (e) {
    var st = e.data && e.data.duloTvFrameState;
    if (!st) return;
    frameState = { hidden: !!st.hidden, mode: st.mode, at: Date.now() };
    frameStateSource = e.source;
    if (isFlixatHost() && !cinemaDismissed) {
      var frames = Array.prototype.slice.call(document.querySelectorAll('iframe')).filter(isPlayerFrame);
      var match = null;
      for (var i = 0; i < frames.length; i++) {
        if (frames[i].contentWindow === e.source) { match = frames[i]; break; }
      }
      if (!match) match = biggestPlayerFrame(frames);
      if (match) enterFrameCinema(match);
    }
  });

  function frameStateFor(frame) {
    if (!frame || !frameState || Date.now() - frameState.at > 5000) return null;
    return frameState;
  }

  // The frame actually drawn at the middle of the screen (dulo.site fixed modal),
  // or an active player frame on flixat9.org / take2flix.st that has reported a live <video>.
  function fullscreenPlayerFrame() {
    if (cinemaFrameEl && document.body.contains(cinemaFrameEl)) return cinemaFrameEl;
    var vw = window.innerWidth, vh = window.innerHeight;
    var top = document.elementFromPoint(vw / 2, vh / 2);
    if (top && top.tagName === 'IFRAME' && isPlayerFrame(top)) {
      var r = top.getBoundingClientRect();
      if (r.width * r.height > vw * vh * 0.6) return top;
      if (frameStateFor(top) && r.width * r.height > vw * vh * 0.25) return top;
    }
    if (isFlixatHost() && frameState && Date.now() - frameState.at <= 5000 && frameStateSource) {
      var frames = document.querySelectorAll('iframe');
      for (var i = 0; i < frames.length; i++) {
        var f = frames[i];
        if (f.contentWindow === frameStateSource && isPlayerFrame(f)) {
          var fr = f.getBoundingClientRect();
          if (fr.width * fr.height > vw * vh * 0.25 && fr.bottom > 0 && fr.top < vh) return f;
        }
      }
    }
    return null;
  }

  function prepareTabOrder(items) {
    items.forEach(function (el) {
      if (el.dataset.duloOrigTab === undefined) {
        el.dataset.duloOrigTab = el.getAttribute('tabindex') != null ? el.getAttribute('tabindex') : '';
      }
      el.tabIndex = -1;
    });
  }

  // Some real, clickable buttons report a 0x0 getBoundingClientRect (found
  // live: dulo.mov's header search icon does this) while their visible icon
  // is actually a differently-sized descendant. Putting the focus ring
  // (box-shadow + scale) on a 0x0 box renders it as a small square detached
  // from the icon instead of around it - use the first adequately-sized
  // descendant for the visual ring in that case, while DOM focus/click
  // handling still target the real element.
  function visualTargetFor(el) {
    var r = el.getBoundingClientRect();
    if (r.width >= 4 && r.height >= 4) return el;
    var descendants = el.querySelectorAll('*');
    for (var i = 0; i < descendants.length; i++) {
      var dr = descendants[i].getBoundingClientRect();
      if (dr.width >= 4 && dr.height >= 4) return descendants[i];
    }
    return el;
  }

  function setFocus(el, reason) {
    if (!el) return;
    var items = collectFocusables();
    prepareTabOrder(items);
    el.tabIndex = 0;
    currentVisualFocusEl = visualTargetFor(el);
    try {
      el.focus({ preventScroll: false });
    } catch (e) {
      try {
        el.focus();
      } catch (e2) { /* ignore */ }
    }
    currentFocus = el;
    if (reason && reason.indexOf('init') !== 0) lastUserFocusAt = Date.now();
    scrollFocusedIntoView(el);
    // Sync after scrollIntoView so the ring reflects the post-scroll
    // position, plus once more next frame in case the scroll (or the site's
    // own layout reaction to a focus/click event) settles a frame later.
    syncFocusRing();
    requestAnimationFrame(syncFocusRing);
    log('focus [' + reason + '] "' + labelOf(el) + '"');
    // maybeExpandRow (auto-clicking a row's "See all") is off: its /more/
    // match also hit "More Like This" / "More Info" and navigated away on its
    // own while the user was only moving focus (found live).
  }

  function findSeeAll(scope) {
    if (!scope) return null;
    var links = scope.querySelectorAll('a, button, [role="button"]');
    for (var i = 0; i < links.length; i++) {
      var t = labelOf(links[i]);
      if (SEE_ALL.test(t)) return links[i];
    }
    return null;
  }

  function rowContainer(el) {
    if (!el) return null;
    // Deliberately excludes generic <section>/<article>: those wrap huge
    // chunks of an ordinary content page (a whole wiki article is often one
    // <article>), which previously made findSeeAll() match some unrelated
    // "Learn more"-style link anywhere on the page instead of a real
    // carousel row's "See all".
    return el.closest(
      '[class*="row"], [class*="Row"], [class*="carousel"], [class*="Carousel"], [class*="slider"], [class*="Shelf"], [class*="rail"], [class*="list"]'
    );
  }

  function maybeExpandRow(focused) {
    if (!isTrustedHost()) return;
    var row = rowContainer(focused);
    if (!row) return;
    if (row.dataset.duloSeeAllDone === '1') return;
    // A real carousel row of poster cards is short; anything this tall is
    // very unlikely to be a single row and is more likely a big content
    // wrapper - skip it rather than risk auto-clicking something unrelated.
    if (rect(row).h > 360) return;
    var seeAll = findSeeAll(row);
    if (!seeAll && row.parentElement) seeAll = findSeeAll(row.parentElement);
    if (seeAll && !seeAll.disabled) {
      row.dataset.duloSeeAllDone = '1';
      log('auto See all "' + labelOf(seeAll) + '"');
      seeAll.click();
    }
  }

  function scrollFocusedIntoView(el) {
    try {
      el.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'auto' });
    } catch (e) {
      try {
        el.scrollIntoView(false);
      } catch (e2) { /* ignore */ }
    }
  }

  // Land on real page content first, not the persistent header/sidebar chrome
  // (and never on an off-screen accessibility skip-link, which only becomes
  // visible once focused and would otherwise look like the "first" item).
  function initialFocus() {
    var items = collectFocusables();
    if (!items.length) return;
    var contentItems = items.filter(function (el) {
      return !isChrome(el) && !isSkipLink(el);
    });
    // A page whose player is an embedded frame starts on the player, so a
    // single Enter reaches it.
    var target = biggestPlayerFrame(items) || (contentItems.length ? contentItems : items)[0];
    setFocus(target, 'init');
  }

  // Geometric ("spatial") nearest-neighbor navigation: for a given direction,
  // only elements genuinely positioned that way are candidates, scored by
  // distance along that axis plus a heavier penalty for misalignment on the
  // other axis. This works across arbitrary layouts (sidebar + topbar +
  // multi-column article) without needing a page-wide "row" model, which
  // breaks down as soon as a sidebar column and the main content share
  // similar Y positions (it was clustering them into the same "row" and
  // trapping focus in the header/sidebar).
  // Require some alignment on the perpendicular axis, not just "anywhere in
  // that general direction" - confirmed live: with no such check, pressing
  // Right from the last button of a search-result card (top ~504) could jump
  // clean across the page to the header's "Clear search" button (top ~97),
  // since it's technically "to the right" with nothing better competing, and
  // isCandidate() alone had no vertical constraint to rule it out. Allow
  // direct overlap, or otherwise cap the perpendicular gap to a small
  // multiple of the elements' own size (a "close enough to the same row/
  // column" band) so a stray element far off in the other axis is rejected
  // as a candidate entirely instead of merely being scored lower.
  function perpendicularAligned(r0, r, axis) {
    var start0 = axis === 'y' ? r0.top : r0.left;
    var end0 = axis === 'y' ? r0.bottom : r0.right;
    var start1 = axis === 'y' ? r.top : r.left;
    var end1 = axis === 'y' ? r.bottom : r.right;
    if (Math.min(end0, end1) - Math.max(start0, start1) > 0) return true; // overlap
    var gap = start1 > end0 ? start1 - end0 : start0 - end1;
    var size = axis === 'y' ? Math.max(r0.height, r.height) : Math.max(r0.width, r.width);
    return gap < size * 2;
  }

  function isCandidate(r0, r, direction) {
    switch (direction) {
      case 'left': return r.right <= r0.left + 1 && perpendicularAligned(r0, r, 'y');
      case 'right': return r.left >= r0.right - 1 && perpendicularAligned(r0, r, 'y');
      case 'up': return r.bottom <= r0.top + 1 && perpendicularAligned(r0, r, 'x');
      case 'down': return r.top >= r0.bottom - 1 && perpendicularAligned(r0, r, 'x');
      default: return false;
    }
  }

  function candidateScore(r0, r, direction) {
    var primary, secondary;
    if (direction === 'left' || direction === 'right') {
      primary = direction === 'left' ? (r0.left - r.right) : (r.left - r0.right);
      secondary = Math.abs(r0.cy - r.cy);
    } else {
      primary = direction === 'up' ? (r0.top - r.bottom) : (r.top - r0.bottom);
      secondary = Math.abs(r0.cx - r.cx);
    }
    return Math.max(primary, 0) + secondary * 2;
  }

  // Up/Down: go to the nearest row first, then the best-aligned item within
  // it. Plain distance+misalignment scoring skipped short rows - found live:
  // from a card on the right of "Showcased", the 2-card "Recently watched"
  // row (cards all on the left) lost to a row further down that happened to
  // have a card directly below, so Down jumped past it entirely. Alignment
  // is therefore not required here; instead, page chrome (nav dock, header)
  // is only used when no content item exists that way.
  function bestVertical(items, active, r0, direction) {
    var down = direction === 'down';
    var activeIsChrome = isChrome(active);
    var cands = [];
    items.forEach(function (el) {
      if (el === active) return;
      var r = rect(el);
      if (down ? r.top < r0.bottom - 1 : r.bottom > r0.top + 1) return;
      cands.push({ el: el, r: r, chrome: isChrome(el) });
    });
    if (!activeIsChrome) {
      var content = cands.filter(function (c) { return !c.chrome; });
      if (content.length) cands = content;
    }
    if (!cands.length) return null;

    var nearest = null;
    cands.forEach(function (c) {
      var d = down ? c.r.top - r0.bottom : r0.top - c.r.bottom;
      if (!nearest || d < nearest.d) nearest = { c: c, d: d };
    });
    var n = nearest.c.r;
    var best = null;
    var bestSecondary = Infinity;
    cands.forEach(function (c) {
      var inRow = down ? c.r.top < n.bottom : c.r.bottom > n.top;
      if (!inRow) return;
      var secondary = Math.abs(r0.cx - c.r.cx);
      if (secondary < bestSecondary) {
        bestSecondary = secondary;
        best = c.el;
      }
    });
    return best;
  }

  function moveFocus(direction) {
    var vertical = direction === 'up' || direction === 'down';
    var items = collectFocusables(vertical);
    if (!items.length) return false;

    var active = currentFocus && document.body.contains(currentFocus) ? currentFocus : document.activeElement;
    if (!active || active === document.body || items.indexOf(active) < 0) {
      initialFocus();
      return true;
    }

    var r0 = rect(active);
    var best = null;
    var bestScore = Infinity;
    if (vertical) {
      best = bestVertical(items, active, r0, direction);
    } else {
      items.forEach(function (el) {
        if (el === active) return;
        var r = rect(el);
        if (!isCandidate(r0, r, direction)) return;
        var score = candidateScore(r0, r, direction);
        if (score < bestScore) {
          bestScore = score;
          best = el;
        }
      });
    }

    if (best) {
      setFocus(best, 'move-' + direction);
      return true;
    }
    // No candidate currently rendered in that direction - the real content
    // (e.g. a "Channels & Apps" row) may simply be further down the page
    // than what's laid out in the viewport right now, especially behind a
    // fixed/sticky bottom bar that has nothing "below" it geometrically even
    // once new content scrolls into view above it. Scroll and retry instead
    // of just refusing to move - a TV remote has no scrollbar to fall back on.
    return scrollAndRetryFocus(direction, active);
  }

  function isDocumentScroller(node) {
    return node === document.scrollingElement || node === document.documentElement || node === document.body;
  }

  function findScrollParent(el, axis) {
    var node = el ? el.parentElement : null;
    while (node && node !== document.documentElement) {
      var style = window.getComputedStyle(node);
      if (axis === 'y') {
        var oy = style.overflowY;
        if ((oy === 'auto' || oy === 'scroll') && node.scrollHeight > node.clientHeight + 1) return node;
      } else {
        var ox = style.overflowX;
        if ((ox === 'auto' || ox === 'scroll') && node.scrollWidth > node.clientWidth + 1) return node;
      }
      node = node.parentElement;
    }
    return document.scrollingElement || document.documentElement;
  }

  function getScrollPos(container, axis) {
    if (isDocumentScroller(container)) return axis === 'y' ? window.scrollY : window.scrollX;
    return axis === 'y' ? container.scrollTop : container.scrollLeft;
  }

  function scrollContainerBy(container, axis, delta) {
    if (isDocumentScroller(container)) {
      window.scrollBy({ top: axis === 'y' ? delta : 0, left: axis === 'x' ? delta : 0, behavior: 'auto' });
    } else if (axis === 'y') {
      container.scrollTop += delta;
    } else {
      container.scrollLeft += delta;
    }
  }

  function scrollAndRetryFocus(direction, active) {
    var axis = direction === 'up' || direction === 'down' ? 'y' : 'x';
    var sign = direction === 'down' || direction === 'right' ? 1 : -1;
    var container = findScrollParent(active, axis);
    var before = getScrollPos(container, axis);
    var step = Math.round((axis === 'y' ? window.innerHeight : window.innerWidth) * 0.6) * sign;
    scrollContainerBy(container, axis, step);

    setTimeout(function () {
      var after = getScrollPos(container, axis);
      if (Math.abs(after - before) < 1) {
        wrapFocus(direction, active);
        return;
      }

      var items = collectFocusables();
      if (!items.length) return;

      // Pick whichever now-visible focusable sits nearest the edge we
      // scrolled toward, rather than insisting on a strict spatial
      // relationship to the old focus: a fixed/sticky bar (e.g. a bottom tab
      // dock) has nothing "below" it geometrically even once new content is
      // revealed above it, so the direction-relative candidate search above
      // would still find nothing.
      var edge = direction === 'down' || direction === 'right' ? 0 : (axis === 'y' ? window.innerHeight : window.innerWidth);
      var best = null;
      var bestDist = Infinity;
      items.forEach(function (el) {
        if (el === active) return;
        var r = rect(el);
        var pos = axis === 'y' ? r.top : r.left;
        var dist = Math.abs(pos - edge);
        if (dist < bestDist) {
          bestDist = dist;
          best = el;
        }
      });
      if (best) setFocus(best, 'scroll-' + direction);
    }, 220);

    return true;
  }

  // At the edge, wrap around: Right on the last item of a row goes to its
  // first item (and Left vice versa); Down at the very bottom goes back to the
  // top of the page, Up at the very top to the bottom.
  function wrapFocus(direction, active) {
    var r0 = rect(active);
    var target = null;
    if (direction === 'left' || direction === 'right') {
      var row = collectFocusables().filter(function (el) {
        return el !== active && perpendicularAligned(r0, rect(el), 'y');
      });
      row.forEach(function (el) {
        var r = rect(el);
        if (!target ||
            (direction === 'right' ? r.left < rect(target).left : r.right > rect(target).right)) target = el;
      });
      if (target) {
        var sc = findScrollParent(target, 'x');
        if (!isDocumentScroller(sc)) sc.scrollLeft = direction === 'right' ? 0 : sc.scrollWidth;
        setFocus(target, 'wrap-' + direction);
      }
      return;
    }
    window.scrollTo(0, direction === 'down' ? 0 : document.documentElement.scrollHeight);
    setTimeout(function () {
      var items = collectFocusables().filter(function (el) { return !isSkipLink(el); });
      items.forEach(function (el) {
        var r = rect(el);
        if (!target || (direction === 'down' ? r.top < rect(target).top : r.bottom > rect(target).bottom)) target = el;
      });
      if (target) setFocus(target, 'wrap-' + direction);
    }, 220);
  }

  function handleEnter() {
    var active = currentFocus || document.activeElement;
    if (!active) return false;
    if (isEditable(active)) return false;
    cinemaDismissed = false;
    if (active.tagName === 'IFRAME') {
      if (frameStateFor(active) && active.contentWindow) {
        log('enter relay to IFRAME');
        if (isFlixatHost()) enterFrameCinema(active);
        active.contentWindow.postMessage({ duloTvKey: 'enter' }, '*');
        return true;
      }
      var r = active.getBoundingClientRect();
      var rx = (r.left + r.width / 2) / Math.max(window.innerWidth, 1);
      var ry = (r.top + r.height / 2) / Math.max(window.innerHeight, 1);
      log('enter native-tap IFRAME ' + rx.toFixed(3) + ',' + ry.toFixed(3));
      return 'tap:' + rx.toFixed(4) + ',' + ry.toFixed(4);
    }
    log('enter activate "' + labelOf(active) + '"');
    active.click();
    return true;
  }

  var SEARCH_LABEL = /search/i;
  var SEARCH_INPUT_SEL =
    'input[type="search"], input[aria-label*="search" i], input[placeholder*="search" i], [role="searchbox"]';

  function focusSearchInput() {
    var input = document.querySelector(SEARCH_INPUT_SEL);
    if (!input || !isClickable(input)) return false;
    setFocus(input, 'search-input');
    try {
      input.focus();
    } catch (e) { /* ignore */ }
    return true;
  }

  // Not hidden/inert, but deliberately does NOT require real width/height
  // like isVisible() does (that's meant for spatial-nav focus candidates).
  // dulo.mov's own header Search button was found live to report a 0x0
  // bounding rect (likely a WebView-specific icon-sizing quirk) despite
  // being a real, clickable, on-screen button - confirmed by clicking it
  // directly and seeing it correctly reveal the search input.
  function isClickable(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.closest('[inert], [aria-hidden="true"]')) return false;
    var st = window.getComputedStyle(el);
    return st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0';
  }

  // No fixed selector for dulo.mov's search trigger is known ahead of time,
  // so this looks generically for an input already on the page, then for an
  // icon/button labeled "search" to reveal one.
  window.__duloTvOpenSearch = function () {
    log('open search requested');
    try {
      window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    } catch (e) { /* ignore */ }

    if (focusSearchInput()) return true;

    var candidates = document.querySelectorAll('button, [role="button"], a, [role="link"]');
    for (var i = 0; i < candidates.length; i++) {
      var el = candidates[i];
      var label = el.getAttribute('aria-label') || el.getAttribute('title') || labelOf(el) || '';
      if (SEARCH_LABEL.test(label) && isClickable(el)) {
        try {
          el.click();
        } catch (e) {
          continue;
        }
        log('clicked search trigger "' + label + '"');
        setTimeout(focusSearchInput, 300);
        return true;
      }
    }
    log('no search control found on page');
    return false;
  };

  // The visual ring itself is drawn by the fixed, body-level overlay
  // (syncFocusRing/ensureFocusRingEl) instead of an in-place style, since an
  // in-place z-index can be trapped by an ancestor's own stacking context
  // (found live: a card inside dulo.mov's <main>, which sets its own
  // position:relative + z-index:10, stayed behind the site's fixed bottom
  // nav dock no matter how high its own z-index went). Just suppress the
  // native focus outline here, so it doesn't show in addition to our ring.
  function injectStyles() {
    if (document.getElementById('dulo-tv-nav-style')) return;
    var s = document.createElement('style');
    s.id = 'dulo-tv-nav-style';
    s.textContent =
      'a:focus, button:focus, [role="button"]:focus, [tabindex]:focus {' +
      'outline: none !important;' +
      '}' +
      'html.dulo-tv-frame-cinema, html.dulo-tv-frame-cinema body {' +
      'overflow: hidden !important; background: #000 !important;' +
      '}' +
      'iframe.dulo-tv-cinema-iframe {' +
      'position: fixed !important; inset: 0 !important; left: 0 !important; top: 0 !important;' +
      'width: 100vw !important; height: 100vh !important; max-width: none !important; max-height: none !important;' +
      'z-index: 2147483640 !important; border: 0 !important; background: #000 !important;' +
      '}';
    document.head.appendChild(s);
  }

  function injectDuloPlayerStyles() {
    if (document.getElementById('dulo-tv-player-style')) return;
    var s = document.createElement('style');
    s.id = 'dulo-tv-player-style';
    s.textContent =
      'button[aria-label="Fullscreen"], button[aria-label="Full screen"], button[aria-label="Picture in picture"] {' +
      'display: none !important;' +
      '}' +
      'video.object-fill, video[class*="object-fill"] {' +
      'object-fit: contain !important;' +
      '}' +
      // Invert the site's Fit/Fill meaning so our default is Fill screen.
      'video.dulo-caption-video.object-contain {' +
      'object-fit: cover !important;' +
      '}' +
      '.settings-ratio .settings-tile-value[data-dulo-shown] { visibility: hidden; position: relative; }' +
      '.settings-ratio .settings-tile-value[data-dulo-shown]::after {' +
      'content: attr(data-dulo-shown); visibility: visible; position: absolute; right: 0; top: 0; white-space: nowrap;' +
      '}' +
      'video.dulo-caption-video.object-cover {' +
      'object-fit: contain !important;' +
      '}';
    document.head.appendChild(s);
  }

  var RATIO_SWAP = { 'Fit picture': 'Fill screen', 'Fill screen': 'Fit picture' };

  function setupRatioLabelInverter() {
    new MutationObserver(function () {
      var spans = document.querySelectorAll('.settings-ratio .settings-tile-value');
      for (var i = 0; i < spans.length; i++) {
        var shown = RATIO_SWAP[(spans[i].textContent || '').trim()];
        if (!shown || spans[i].getAttribute('data-dulo-shown') === shown) continue;
        spans[i].setAttribute('data-dulo-shown', shown);
      }
    }).observe(document.documentElement, { characterData: true, childList: true, subtree: true });
  }

  // Only treat a real Dulo watch player as active (not a background hero trailer
  // <video> on the home page).
  function findPlayerRoot() {
    return document.querySelector('.pl-root, [role="application"][aria-label*="Video player" i]');
  }

  function hasPlayerVideo() {
    if (findPlayerRoot()) return true;
    return /\/watch\//i.test(location.pathname) && !!document.querySelector('video');
  }

  function findOpenPlayerDialog() {
    var dialogs = document.querySelectorAll(
      '[role="dialog"], [aria-modal="true"], .pl-sheet, .player-settings'
    );
    for (var i = dialogs.length - 1; i >= 0; i--) {
      if (isVisible(dialogs[i])) return dialogs[i];
    }
    return null;
  }

  function findPlayerControlsOverlay() {
    var layer = document.querySelector('.pl-root .pl-layer, .pl-stage .pl-layer');
    if (layer) return layer;
    var anchor = document.querySelector('button[aria-label="Pause"], button[aria-label="Play"]');
    if (!anchor) return null;
    return (
      anchor.closest('.pl-layer') ||
      anchor.closest('[class*="transition-opacity"]') ||
      anchor.closest('.pl-root') ||
      anchor.parentElement
    );
  }

  function arePlayerControlsVisible() {
    if (findOpenPlayerDialog()) return true;
    var root = findPlayerRoot();
    if (root && root.classList && root.classList.contains('cursor-none')) {
      return false;
    }
    var anchor = document.querySelector('button[aria-label="Pause"], button[aria-label="Play"]');
    if (anchor) return isVisible(anchor);
    var overlay = findPlayerControlsOverlay();
    return !!(overlay && isVisible(overlay));
  }

  var wakeToggle = 0;
  function wakePlayerControls() {
    var target =
      document.querySelector('.pl-stage') ||
      findPlayerRoot() ||
      document.querySelector('video');
    if (!target) return;
    var r = target.getBoundingClientRect();
    wakeToggle = (wakeToggle + 1) % 2;
    var cx = Math.round(r.left + r.width / 2) + (wakeToggle ? 2 : -2);
    var cy = Math.round(r.top + r.height / 2) + (wakeToggle ? 2 : -2);
    try {
      if (typeof PointerEvent === 'function') {
        target.dispatchEvent(new PointerEvent('pointermove', {
          bubbles: true,
          cancelable: true,
          clientX: cx,
          clientY: cy,
          pointerType: 'mouse',
        }));
      }
    } catch (e) { /* ignore */ }
    try {
      target.dispatchEvent(new MouseEvent('mousemove', {
        bubbles: true,
        cancelable: true,
        clientX: cx,
        clientY: cy,
      }));
    } catch (e) { /* ignore */ }
  }

  window.__duloTvWakePlayerControls = wakePlayerControls;

  function clearPlayerFocusRing() {
    var overlay = findPlayerControlsOverlay();
    if (
      document.activeElement &&
      document.activeElement !== document.body &&
      (!overlay || overlay.contains(document.activeElement))
    ) {
      try { document.activeElement.blur(); } catch (e) { /* ignore */ }
    }
    currentFocus = null;
    currentVisualFocusEl = null;
    syncFocusRing();
  }

  function focusPlayerControls() {
    var dialog = findOpenPlayerDialog();
    if (dialog) {
      var dItems = collectFocusables(false, dialog);
      if (dItems.length) {
        setFocus(dItems[0], 'player-dialog');
        return true;
      }
    }
    var playBtn = document.querySelector(
      '.pl-root button[aria-label="Pause"], .pl-root button[aria-label="Play"], button[aria-label="Pause"], button[aria-label="Play"]'
    );
    if (playBtn && isVisible(playBtn)) {
      setFocus(playBtn, 'player-controls');
      return true;
    }
    var overlay = findPlayerControlsOverlay();
    if (overlay) {
      var items = collectFocusables(false, overlay);
      if (items.length) {
        setFocus(items[0], 'player-controls');
        return true;
      }
    }
    return false;
  }

  function syncWithDuloPlayerControls() {
    if (!isTrustedHost() || !hasPlayerVideo()) return;
    var dialog = findOpenPlayerDialog();
    if (dialog) {
      if (ringSuppressed) ringSuppressed = false;
      if (!currentFocus || !dialog.contains(currentFocus) || !isVisible(currentFocus)) {
        var dItems = collectFocusables(false, dialog);
        if (dItems.length) setFocus(dItems[0], 'dialog-open');
      }
      return;
    }
    if (!arePlayerControlsVisible()) {
      ringSuppressed = true;
      if (currentFocus || currentVisualFocusEl) {
        clearPlayerFocusRing();
      } else {
        syncFocusRing();
      }
      return;
    }
    if (ringSuppressed) {
      ringSuppressed = false;
      syncFocusRing();
    }
    if (currentFocus && (!document.body.contains(currentFocus) || !isVisible(currentFocus))) {
      clearPlayerFocusRing();
    }
  }

  function isBrowsingControls() {
    if (!arePlayerControlsVisible()) return false;
    var overlay = findPlayerControlsOverlay();
    return !!(
      overlay &&
      currentFocus &&
      document.body.contains(currentFocus) &&
      isVisible(currentFocus) &&
      overlay.contains(currentFocus)
    );
  }

  function focusIsStale() {
    if (Date.now() - lastUserFocusAt < 1500 && currentFocus && document.body.contains(currentFocus)) {
      return false;
    }
    return !currentFocus || !document.body.contains(currentFocus) || !isVisible(currentFocus);
  }

  window.__duloTvHandleBack = function () {
    var pframe = fullscreenPlayerFrame();
    var pst = frameStateFor(pframe);
    // Only let the embedded player swallow Back when the user is actively
    // browsing its controls/menus. In seek mode (or on a stalled/black video),
    // Back immediately exits cinema mode or navigates back to the previous screen.
    if (pst && pst.mode === 'controls' && !pst.hidden && pframe && pframe.contentWindow) {
      pframe.contentWindow.postMessage({ duloTvKey: 'back' }, '*');
      return true;
    }
    if (cinemaFrameEl) {
      exitFrameCinema(true);
      setTimeout(initialFocus, 100);
      return true;
    }
    var dialog = findOpenPlayerDialog();
    if (dialog) {
      var esc = new KeyboardEvent('keydown', {
        key: 'Escape',
        code: 'Escape',
        keyCode: 27,
        which: 27,
        bubbles: true,
        cancelable: true,
      });
      (document.activeElement || dialog).dispatchEvent(esc);
      document.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Escape',
        code: 'Escape',
        keyCode: 27,
        which: 27,
        bubbles: true,
        cancelable: true,
      }));
      setTimeout(syncWithDuloPlayerControls, 80);
      return true;
    }
    if (isTrustedHost() && isBrowsingControls()) {
      clearPlayerFocusRing();
      return true;
    }
    return false;
  };

  window.__duloTvHandleKey = function (direction) {
    var dir = String(direction || '').toLowerCase();

    // An embedded player (dulo.site or flixat9.org) gets remote keys relayed
    // to tv_frame_player.js for Dulo-style seek/play-pause/controls navigation.
    if (dir === 'left' || dir === 'right' || dir === 'enter' || dir === 'select' ||
        dir === 'up' || dir === 'down') {
      var frame = fullscreenPlayerFrame();
      var vertical = dir === 'up' || dir === 'down';
      if (frame && frame.contentWindow && (!vertical || frameStateFor(frame))) {
        frame.contentWindow.postMessage({ duloTvKey: dir === 'select' ? 'enter' : dir }, '*');
        return true;
      }
    }

    if (isTrustedHost() && hasPlayerVideo()) {
      wakePlayerControls();

      var dialog = findOpenPlayerDialog();
      if (dialog) {
        if (ringSuppressed) ringSuppressed = false;
        if (!currentFocus || !dialog.contains(currentFocus) || !isVisible(currentFocus)) {
          var dItems = collectFocusables(false, dialog);
          if (dItems.length) {
            setFocus(dItems[0], 'dialog-focus');
            if (dir !== 'enter' && dir !== 'select') return true;
          }
        }
        if (dir === 'enter' || dir === 'select') return handleEnter();
        if (dir === 'left' || dir === 'right' || dir === 'up' || dir === 'down') {
          return moveFocus(dir);
        }
        return false;
      }

      var controlsVisible = arePlayerControlsVisible();
      if (!controlsVisible) {
        if ((dir === 'left' || dir === 'right') && window.__duloTvSeek) {
          return window.__duloTvSeek(dir);
        }
        if ((dir === 'enter' || dir === 'select') && window.__duloTvTogglePlayPause) {
          return window.__duloTvTogglePlayPause();
        }
        if (dir === 'up' || dir === 'down') {
          ringSuppressed = false;
          setTimeout(focusPlayerControls, 80);
          return true;
        }
        return true;
      }

      if (ringSuppressed) {
        ringSuppressed = false;
        syncFocusRing();
      }

      if (!isBrowsingControls()) {
        if ((dir === 'left' || dir === 'right') && window.__duloTvSeek) {
          return window.__duloTvSeek(dir);
        }
        if ((dir === 'enter' || dir === 'select') && window.__duloTvTogglePlayPause) {
          return window.__duloTvTogglePlayPause();
        }
        if (dir === 'up' || dir === 'down') {
          return focusPlayerControls();
        }
      } else if (
        currentFocus &&
        currentFocus.getAttribute('role') === 'slider' &&
        (dir === 'left' || dir === 'right') &&
        window.__duloTvSeek
      ) {
        return window.__duloTvSeek(dir);
      }
    }

    if (dir === 'enter' || dir === 'select') {
      return handleEnter();
    }
    if (dir === 'left' || dir === 'right' || dir === 'up' || dir === 'down') {
      return moveFocus(dir);
    }
    return false;
  };

  // Hold Up / hold Down on the remote (MainActivity): jump straight to the
  // page's top bar (menu, search) or bottom bar (Home/Movies/Live/...), which
  // row-by-row navigation only reaches at the very top/bottom of a long page.
  // Lets MainActivity reach an embedded player (menu Speed on dulo.site).
  window.__duloTvPlayerFrame = function () { return fullscreenPlayerFrame(); };

  window.__duloTvJumpChrome = function (direction) {
    var down = direction === 'down';
    var cx = currentFocus ? rect(currentFocus).cx : window.innerWidth / 2;
    var best = null, bestD = Infinity;
    collectFocusables().forEach(function (el) {
      if (!isChrome(el) || isSkipLink(el)) return;
      var r = rect(el);
      if (down ? r.top < window.innerHeight * 0.6 : r.bottom > window.innerHeight * 0.3) return;
      var d = Math.abs(r.cx - cx);
      if (d < bestD) { bestD = d; best = el; }
    });
    if (best) setFocus(best, 'jump-' + direction);
    return !!best;
  };

  window.__duloTvNavRefresh = function (force) {
    log('refresh href=' + location.href + ' force=' + !!force);
    setTimeout(function () {
      if (isTrustedHost() && hasPlayerVideo()) {
        syncWithDuloPlayerControls();
        return;
      }
      if (force || focusIsStale()) initialFocus();
    }, 300);
  };

  function onKeyDown(e) {
    if (isEditable(e.target)) return;
    var key = e.key || '';
    var map = {
      ArrowLeft: 'left',
      ArrowRight: 'right',
      ArrowUp: 'up',
      ArrowDown: 'down',
      Enter: 'enter',
    };
    var dir = map[key];
    if (!dir) return;
    e.preventDefault();
    e.stopPropagation();
    window.__duloTvHandleKey(dir);
  }

  if (!firstInstall) {
    window.__duloTvNavRefresh();
    return;
  }

  document.addEventListener('keydown', onKeyDown, true);
  injectStyles();

  // Keep the fixed focus-ring overlay tracking its target through any
  // scrolling (capture:true so this also fires for scrolls on an inner
  // scrollable container, not just the document) or layout/viewport change.
  window.addEventListener('scroll', syncFocusRing, true);
  window.addEventListener('resize', syncFocusRing);
  setInterval(function () {
    if (isTrustedHost() && hasPlayerVideo()) {
      syncWithDuloPlayerControls();
      syncFocusRing();
      return;
    }
    if (focusIsStale()) initialFocus();
    syncFocusRing();
  }, 1000);

  if (isTrustedHost()) {
    injectDuloPlayerStyles();
    setupRatioLabelInverter();
  }

  if (document.readyState === 'complete' || document.readyState === 'interactive') {
    setTimeout(function () {
      if (isTrustedHost() && hasPlayerVideo()) syncWithDuloPlayerControls();
      else initialFocus();
    }, 400);
  } else {
    document.addEventListener('DOMContentLoaded', function () {
      setTimeout(function () {
        if (isTrustedHost() && hasPlayerVideo()) syncWithDuloPlayerControls();
        else initialFocus();
      }, 400);
    });
  }

  window.addEventListener('load', function () {
    setTimeout(function () {
      if (isTrustedHost() && hasPlayerVideo()) syncWithDuloPlayerControls();
      else initialFocus();
    }, 600);
  });

  var debounce;
  var playerSyncRaf = null;
  new MutationObserver(function () {
    if (isTrustedHost() && hasPlayerVideo()) {
      if (!playerSyncRaf) {
        playerSyncRaf = requestAnimationFrame(function () {
          playerSyncRaf = null;
          syncWithDuloPlayerControls();
        });
      }
      return;
    }
    clearTimeout(debounce);
    debounce = setTimeout(function () {
      if (isTrustedHost() && hasPlayerVideo()) {
        syncWithDuloPlayerControls();
        return;
      }
      if (focusIsStale()) initialFocus();
    }, 500);
  }).observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class'],
  });

  log('spatial tv_navigation ready');
})();
