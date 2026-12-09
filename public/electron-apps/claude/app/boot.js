// Preload boot script injected into the official Claude Desktop 3P SPA (ion-dist).
// Sets up the root route (/new), disables external telemetry, and bridges /api/...
// and /v1/messages calls to the parent vibeOS claudeDesktopShim host.
(function () {
  'use strict';

  // Virtualize document.cookie with an in-memory jar so cross-site iframes
  // (e.g. isolated runner origin inside the desktop host in Firefox) never reject cookies
  // and ion-dist can freely read/write org, sidebar, and theme preferences.
  (function installVirtualCookieJar() {
    var jar = new Map();
    jar.set('lastActiveOrg', '00000000-0000-4000-8000-0000000000a1');
    jar.set('user-sidebar-visible-on-load', 'true');
    jar.set('user-sidebar-pinned', 'true');
    jar.set('CH-prefers-color-scheme', 'dark');

    function readJar() {
      var parts = [];
      jar.forEach(function (v, k) {
        parts.push(k + '=' + v);
      });
      return parts.join('; ');
    }

    function writeJar(raw) {
      var str = String(raw == null ? '' : raw);
      var segments = str.split(';');
      var pair = (segments[0] || '').trim();
      var eq = pair.indexOf('=');
      if (eq <= 0) return;
      var name = pair.slice(0, eq).trim();
      var value = pair.slice(eq + 1).trim();
      var expired = false;
      for (var i = 1; i < segments.length; i++) {
        var attr = segments[i].trim();
        var lower = attr.toLowerCase();
        if (lower.indexOf('max-age=') === 0) {
          var maxAge = parseInt(attr.slice(8), 10);
          if (!isNaN(maxAge) && maxAge <= 0) expired = true;
        } else if (lower.indexOf('expires=') === 0) {
          var ts = Date.parse(attr.slice(8));
          if (!isNaN(ts) && ts <= Date.now()) expired = true;
        }
      }
      if (expired || value === '[removed]') {
        jar.delete(name);
      } else {
        jar.set(name, value);
      }
    }

    var desc = {
      configurable: true,
      enumerable: true,
      get: readJar,
      set: writeJar,
    };
    try {
      Object.defineProperty(Document.prototype, 'cookie', desc);
    } catch (_) {
      try {
        Object.defineProperty(document, 'cookie', desc);
      } catch (__) {}
    }
  })();

  var params = new URLSearchParams(location.search);
  var sessionId = params.get('session') || '';
  var host = null;
  try {
    host =
      window.parent &&
      window.parent.__vibeosClaudeHosts &&
      window.parent.__vibeosClaudeHosts.get(sessionId);
  } catch (_) {}

  // Rewrite pathname from /electron-apps/claude/app/index.html to /new so
  // ion-dist's router immediately mounts the Claude chat NewChatRoute while
  // keeping the iframe controlled by /electron-apps/claude/app/sw.js.
  try {
    if (location.pathname.indexOf('/electron-apps/claude/app') === 0) {
      history.replaceState(null, '', '/new');
    }
  } catch (_) {}

  // Disable crash/telemetry probes and mark managed desktop config with Darcy Reed (Ultra)
  // so the 3P sidebar footer profile button renders the user name and plan badge cleanly.
  window.desktopManagedConfig = {
    disableEssentialTelemetry: true,
    disableTelemetry: true,
    isThirdParty: true,
    deploymentDisplayName: 'Darcy Reed',
    deploymentDisplaySubtitle: 'Ultra',
    typedArtifactListOffered: true,
    userContentFrameAllowed: true,
    extensionsEnabled: true,
  };

  // Expose bridged host window controls for Claude Desktop globals.
  var hostWinControl = null;
  try {
    hostWinControl =
      window.parent &&
      window.parent.__vibeosIdeHostBridge &&
      window.parent.__vibeosIdeHostBridge.windowControl;
  } catch (_) {}

  var claudeWindowControls = {
    minimize: function () {
      if (hostWinControl && hostWinControl.minimize) return hostWinControl.minimize();
      return Promise.resolve();
    },
    maximize: function () {
      if (hostWinControl && hostWinControl.maximize) return hostWinControl.maximize();
      return Promise.resolve();
    },
    unmaximize: function () {
      if (hostWinControl && hostWinControl.unmaximize) return hostWinControl.unmaximize();
      return Promise.resolve();
    },
    toggleMaximize: function () {
      if (hostWinControl && hostWinControl.toggleMaximize) return hostWinControl.toggleMaximize();
      return Promise.resolve(false);
    },
    isMaximized: function () {
      return Boolean(hostWinControl && hostWinControl.isMaximized && hostWinControl.isMaximized());
    },
    close: function () {
      if (hostWinControl && hostWinControl.close) return hostWinControl.close();
      return Promise.resolve();
    },
    focus: function () {
      if (hostWinControl && hostWinControl.focus) return hostWinControl.focus();
      return Promise.resolve();
    },
    show: function () {
      if (hostWinControl && hostWinControl.focus) return hostWinControl.focus();
      return Promise.resolve();
    },
    onStateChange: function (cb) {
      if (typeof cb === 'function' && hostWinControl && typeof hostWinControl.onStateChange === 'function') {
        return hostWinControl.onStateChange(cb);
      }
      return function () {};
    },
  };
  window.claudeWindowControls = claudeWindowControls;
  window.electronWindowControl = Object.assign({}, window.electronWindowControl || {}, claudeWindowControls);

  // Expose minimal Electron / Claude Desktop globals checked by ion-dist.
  if (!window['claude.web']) {
    window['claude.web'] = {
      WindowControl: claudeWindowControls,
      WindowState: {
        deviceLinkStore: {
          getStateSync: function () { return { connected: false, devices: [] }; },
          onStateChange: function () { return function () {}; },
        },
      },
    };
  } else if (!window['claude.web'].WindowControl) {
    window['claude.web'].WindowControl = claudeWindowControls;
  }

  // Silence analytics beacons so no external telemetry requests leak.
  if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
    navigator.sendBeacon = function () { return true; };
  }

  // Prevent ion-dist's legacy SW cleanup from unregistering our same-origin
  // Claude ASAR Service Worker (/electron-apps/claude/app/sw.js).
  try {
    if (typeof navigator !== 'undefined' && navigator.serviceWorker) {
      var origGetRegs = navigator.serviceWorker.getRegistrations;
      if (typeof origGetRegs === 'function') {
        navigator.serviceWorker.getRegistrations = function () {
          return Promise.resolve([]);
        };
      }
      var origGetReg = navigator.serviceWorker.getRegistration;
      if (typeof origGetReg === 'function') {
        navigator.serviceWorker.getRegistration = function () {
          return Promise.resolve(undefined);
        };
      }
    }
  } catch (_) {}

  function isTelemetryHost(hostname) {
    var h = (hostname || '').toLowerCase();
    return (
      h.indexOf('datadog') !== -1 ||
      h.indexOf('sentry') !== -1 ||
      h.indexOf('statsig') !== -1 ||
      h.indexOf('segment.') !== -1 ||
      h.indexOf('intercom') !== -1 ||
      h.indexOf('launchdarkly') !== -1 ||
      h.indexOf('amplitude') !== -1 ||
      h.indexOf('honeycomb') !== -1 ||
      h === 'a-api.anthropic.com' ||
      h === 'servd-anthropic-website.b-cdn.net'
    );
  }

  function isClaudeApiPath(pathname) {
    return (
      pathname.indexOf('/api/') === 0 ||
      pathname === '/api' ||
      pathname.indexOf('/edge-api/') === 0 ||
      pathname.indexOf('/v1/') === 0 ||
      pathname.indexOf('/claudeai-rpc/') === 0 ||
      pathname.indexOf('/cdn-cgi/') === 0
    );
  }

  function isClaudeExternalHost(hostname) {
    var h = (hostname || '').toLowerCase();
    return (
      h === 'claude.ai' ||
      h.endsWith('.claude.ai') ||
      h === 'claude.com' ||
      h.endsWith('.claude.com') ||
      h === 'api.anthropic.com'
    );
  }

  var origFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    try {
      var urlStr =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input && typeof input === 'object' && 'url' in input
              ? String(input.url)
              : String(input);
      var parsed = new URL(urlStr, location.href);

      if (isTelemetryHost(parsed.hostname)) {
        return Promise.resolve(
          new Response('{}', {
            status: 200,
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
          })
        );
      }

      var shouldIntercept =
        (parsed.origin === location.origin && isClaudeApiPath(parsed.pathname)) ||
        isClaudeExternalHost(parsed.hostname);

      if (shouldIntercept && host && typeof host.handleApiFetch === 'function') {
        var effectiveInit = init;
        if (!effectiveInit && typeof Request !== 'undefined' && input instanceof Request) {
          var cloned = input.clone();
          if (cloned.method !== 'GET' && cloned.method !== 'HEAD') {
            return cloned.text().then(function (bodyText) {
              return host.handleApiFetch(parsed.href, {
                method: cloned.method,
                headers: cloned.headers,
                body: bodyText,
              });
            });
          }
          effectiveInit = {
            method: cloned.method,
            headers: cloned.headers,
          };
        }
        return host.handleApiFetch(parsed.href, effectiveInit);
      }
    } catch (_) {}
    return origFetch(input, init);
  };
})();
