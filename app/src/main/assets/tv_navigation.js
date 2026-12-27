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
  var TRUSTED_HOSTS = ['dulo.foo', 'dulo.mov'];
  var currentFocus = null;
  var currentVisualFocusEl = null;
  var focusRingEl = null;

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

  function syncFocusRing() {
    var ring = ensureFocusRingEl();
    if (!currentVisualFocusEl || !document.body.contains(currentVisualFocusEl)) {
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

  function isVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    var r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    if (r.bottom < 0 || r.top > window.innerHeight) return false;
    var st = window.getComputedStyle(el);
    if (st.visibility === 'hidden' || st.display === 'none' || st.opacity === '0') return false;
    return true;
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

  var NATURALLY_INTERACTIVE_TAGS = /^(A|BUTTON|INPUT|SELECT|TEXTAREA)$/;

  function collectFocusables(scopeRoot) {
    var root = scopeRoot || (isTrustedHost() && hasVideo() ? findOpenPlayerDialog() : null) || document;
    var sel =
      'a[href], button, [role="button"], [role="link"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], [role="switch"], [role="tab"], input, select, textarea, [tabindex]';
    var nodes = Array.prototype.slice.call(root.querySelectorAll(sel));
    var out = [];
    nodes.forEach(function (el) {
      if (el.disabled) return;
      if (el.closest('[inert], [aria-hidden="true"]')) return;
      if (!isVisible(el)) return;
      // tabIndex=-1 normally means "skip in spatial nav too" (e.g. our own
      // prepareTabOrder() stashes every other item's tabindex as -1 while one
      // is focused) - but real form controls and ARIA menu/dialog items are
      // routinely given tabIndex=-1 by sites that manage focus programmatically.
      if (
        el.tabIndex === -1 &&
        !NATURALLY_INTERACTIVE_TAGS.test(el.tagName) &&
        !el.getAttribute('role')
      ) return;
      out.push(el);
    });
    return out;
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
    scrollFocusedIntoView(el);
    // Sync after scrollIntoView so the ring reflects the post-scroll
    // position, plus once more next frame in case the scroll (or the site's
    // own layout reaction to a focus/click event) settles a frame later.
    syncFocusRing();
    requestAnimationFrame(syncFocusRing);
    log('focus [' + reason + '] "' + labelOf(el) + '"');
    maybeExpandRow(el);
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
    var target = (contentItems.length ? contentItems : items)[0];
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

  function moveFocus(direction) {
    var items = collectFocusables();
    if (!items.length) return false;

    var active = currentFocus && document.body.contains(currentFocus) ? currentFocus : document.activeElement;
    if (!active || active === document.body || items.indexOf(active) < 0) {
      initialFocus();
      return true;
    }

    var r0 = rect(active);
    var best = null;
    var bestScore = Infinity;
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
        log('scroll-' + direction + ' had no effect; nothing further that way');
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

  function handleEnter() {
    var active = currentFocus || document.activeElement;
    if (!active) return false;
    if (isEditable(active)) return false;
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
      '}';
    document.head.appendChild(s);
  }

  // Dulo's player exposes browser-native concepts (Full screen / Fullscreen,
  // Picture in picture) that don't make sense inside an already-fullscreen TV
  // app with no windowing - hide them. Note: dulo.foo uses "Full screen" (with
  // a space) and natively uses object-contain / object-cover for its Fit picture
  // vs Fill screen toggle, so we only override legacy object-fill classes.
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
      '}';
    document.head.appendChild(s);
  }

  function hasVideo() {
    return !!document.querySelector('video');
  }

  // Dulo's current player (.pl-root > .pl-stage > .pl-layer) manages its own
  // native idle-hide (~5s without pointer activity, toggling .pl-root between
  // cursor-default / cursor-none and removing .pl-layer). Rather than fighting
  // it with inline opacity overrides, stay in sync with it: wake it via
  // synthetic pointermove/mousemove events and clear our focus ring whenever
  // Dulo hides its controls.
  function findPlayerRoot() {
    return (
      document.querySelector('.pl-root, [role="application"][aria-label*="Video player" i]') ||
      (document.querySelector('video') ? document.querySelector('video').parentElement : null)
    );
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

  function clearFocusRing() {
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
      var dItems = collectFocusables(dialog);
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
      var items = collectFocusables(overlay);
      if (items.length) {
        setFocus(items[0], 'player-controls');
        return true;
      }
    }
    return false;
  }

  function syncWithDuloPlayerControls() {
    if (!isTrustedHost() || !hasVideo()) return;
    var dialog = findOpenPlayerDialog();
    if (dialog) {
      if (!currentFocus || !dialog.contains(currentFocus) || !isVisible(currentFocus)) {
        var dItems = collectFocusables(dialog);
        if (dItems.length) setFocus(dItems[0], 'dialog-open');
      }
      return;
    }
    if (!arePlayerControlsVisible()) {
      if (currentFocus || currentVisualFocusEl) {
        clearFocusRing();
      }
      return;
    }
    if (currentFocus && (!document.body.contains(currentFocus) || !isVisible(currentFocus))) {
      clearFocusRing();
    }
  }

  // True once the user has explicitly moved focus onto a button inside Dulo's
  // player controls (via Up/Down) while the controls are visible.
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
    return !currentFocus || !document.body.contains(currentFocus) || !isVisible(currentFocus);
  }

  // Called from MainActivity's onKeyDown BEFORE any WebView-history/Home
  // navigation, so an open Dulo player dialog (Source, Audio & subtitles,
  // Playback speed, Playback settings) or control-browsing mode gets dismissed
  // in place instead of navigating away from the playing video.
  window.__duloTvHandleBack = function () {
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
      clearFocusRing();
      return true;
    }
    return false;
  };

  // Player-synced playback controls:
  //  - If a Dulo player dialog (Source, Audio/Subtitles, Speed, Settings) is
  //    open: D-pad navigates and activates items strictly inside the dialog.
  //  - Default ("seek mode", no control focused): Left/Right directly seek and
  //    Enter toggles play/pause while waking Dulo's own HUD; Up/Down wakes
  //    Dulo's controls and focuses the Play/Pause button to enter browsing mode.
  //  - "Browsing" (focus inside Dulo's visible controls): Up/Down/Left/Right
  //    move across Dulo's buttons (except Left/Right on the Seek slider still
  //    seeks) and Enter clicks the focused Dulo control.
  //  - When Dulo's native auto-hide hides the controls, our focus ring clears
  //    in sync and returns to seek mode automatically.
  window.__duloTvHandleKey = function (direction) {
    var dir = String(direction || '').toLowerCase();

    if (isTrustedHost() && hasVideo()) {
      wakePlayerControls();

      var dialog = findOpenPlayerDialog();
      if (dialog) {
        if (!currentFocus || !dialog.contains(currentFocus) || !isVisible(currentFocus)) {
          var dItems = collectFocusables(dialog);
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
          setTimeout(focusPlayerControls, 80);
          return true;
        }
        return true;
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
      // else: browsing visible Dulo controls - fall through to normal spatial
      // nav below so Up/Down/Left/Right/Enter move between and click them.
    }

    if (dir === 'enter' || dir === 'select') return handleEnter();
    if (dir === 'left' || dir === 'right' || dir === 'up' || dir === 'down') {
      return moveFocus(dir);
    }
    return false;
  };

  window.__duloTvNavRefresh = function (force) {
    log('refresh href=' + location.href + ' force=' + !!force);
    setTimeout(function () {
      if (isTrustedHost() && hasVideo()) {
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

  if (isTrustedHost()) {
    injectDuloPlayerStyles();
  }

  if (document.readyState === 'complete' || document.readyState === 'interactive') {
    setTimeout(function () {
      if (isTrustedHost() && hasVideo()) syncWithDuloPlayerControls();
      else initialFocus();
    }, 400);
  } else {
    document.addEventListener('DOMContentLoaded', function () {
      setTimeout(function () {
        if (isTrustedHost() && hasVideo()) syncWithDuloPlayerControls();
        else initialFocus();
      }, 400);
    });
  }

  window.addEventListener('load', function () {
    setTimeout(function () {
      if (isTrustedHost() && hasVideo()) syncWithDuloPlayerControls();
      else initialFocus();
    }, 600);
  });

  // Re-focus automatically if an SPA route change removes/hides whatever was
  // focused on browse pages, and keep our focus ring strictly in sync with
  // Dulo's native controls visibility / dialogs on watch pages.
  var debounce;
  var playerSyncRaf = null;
  new MutationObserver(function () {
    if (isTrustedHost() && hasVideo()) {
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
      if (isTrustedHost() && hasVideo()) {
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
