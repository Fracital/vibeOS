// Preload + RPC bridge for Antigravity 2.0 ("Jetski Web") running natively in vibeOS.
(function () {
  var APP_PREFIX = '/electron-apps/antigravity/app/';
  var params = new URLSearchParams(window.location.search);
  var sessionId = params.get('session') || '';
  var hostTheme = params.get('hostTheme') || 'dark';

  var host = null;
  try {
    host =
      window.parent &&
      window.parent.__vibeosAntigravityHosts &&
      window.parent.__vibeosAntigravityHosts.get(sessionId);
  } catch (_) {}

  // Normalize URL pathname to "/" for TanStack Router while keeping useWebSocket=false.
  try {
    var targetSearch = '?useWebSocket=false&hostTheme=' + encodeURIComponent(hostTheme);
    window.history.replaceState(null, '', '/' + targetSearch);
  } catch (_) {}

  // Configure __APP_CONFIG__ expected by Jetski Web main.js.
  var csrfToken = (host && host.csrfToken) || 'vibeos-antigravity-csrf';
  window.__APP_CONFIG__ = {
    productName: 'antigravity',
    appVersion: '2.38.0',
    releaseChannel: 'stable',
    csrfToken: csrfToken,
    devMode: false,
    isRemoteControl: false,
    isRemoteAgents: false,
    isByoa: false,
    allowedDomains: [window.location.hostname],
  };

  try {
    window.localStorage.setItem('agy_session_csrf_token', csrfToken);
    if (window.localStorage.getItem('agy.onboarding.welcomeModalSeen') === null) {
      window.localStorage.setItem('agy.onboarding.welcomeModalSeen', 'true');
    }
    if (window.localStorage.getItem('jetski.onboarding.cloudResourceDisclosureSeen') === null) {
      window.localStorage.setItem('jetski.onboarding.cloudResourceDisclosureSeen', 'true');
    }
    if (window.localStorage.getItem('jetski.seasonalTouches.enabled') === null) {
      window.localStorage.setItem('jetski.seasonalTouches.enabled', 'true');
    }
  } catch (_) {}

  // Helper for no-op event subscriptions.
  function noopUnsub() {
    return function () {};
  }

  // Persistent nativeStorage backed by localStorage.
  var STORAGE_KEY = 'vibeos.antigravity.nativeStorage';
  var storageListeners = new Set();
  function readStorageMap() {
    try {
      var raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') return parsed;
      }
    } catch (_) {}
    return {
      'agy.onboarding.welcomeModalSeen': 'true',
      'jetski.onboarding.cloudResourceDisclosureSeen': 'true',
      'jetski.seasonalTouches.enabled': 'true',
      'jetski.theme': hostTheme,
    };
  }
  function writeStorageMap(map) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
    } catch (_) {}
  }

  window.nativeStorage = {
    getItems: function () {
      return Promise.resolve(readStorageMap());
    },
    updateItems: function (changes) {
      var map = readStorageMap();
      if (changes && typeof changes === 'object') {
        Object.keys(changes).forEach(function (k) {
          if (changes[k] === null || changes[k] === undefined) {
            delete map[k];
          } else {
            map[k] = String(changes[k]);
          }
        });
      }
      writeStorageMap(map);
      storageListeners.forEach(function (cb) {
        try { cb(changes || {}); } catch (_) {}
      });
      return Promise.resolve();
    },
    onChanged: function (cb) {
      if (typeof cb === 'function') storageListeners.add(cb);
      return function () {
        storageListeners.delete(cb);
      };
    },
  };

  window.nativeNotifications = {
    send: function () { return Promise.resolve(); },
    openSystemPreferences: function () { return Promise.resolve(); },
    onClicked: noopUnsub,
  };

  window.agent = {
    updateActiveAgentCount: function () { return Promise.resolve(); },
  };

  window.extensions = {
    sendAuthorities: function () { return Promise.resolve(); },
  };

  // Profile view polish: vertically center "Darcy Reed" next to the avatar with no email line below.
  function injectProfileStyles() {
    if (typeof document === 'undefined' || document.getElementById('vibeos-antigravity-profile-polish')) {
      return;
    }
    var style = document.createElement('style');
    style.id = 'vibeos-antigravity-profile-polish';
    style.textContent = [
      '[data-testid="settings-nav-item-Account"] {',
      '  display: flex !important;',
      '  align-items: center !important;',
      '}',
      '[data-testid="settings-nav-item-Account"] > div.flex.flex-col {',
      '  justify-content: center !important;',
      '  min-height: 28px !important;',
      '}',
      '[data-testid="settings-nav-item-Account"] > div.flex.flex-col > span:first-child {',
      '  line-height: 1.25 !important;',
      '  margin: 0 !important;',
      '}',
      '[data-testid="settings-nav-item-Account"] > div.flex.flex-col > span:nth-child(n+2) {',
      '  display: none !important;',
      '}',
      '[data-testid="settings-nav-item-Developer"],',
      '[data-testid="settings-nav-item-Running"],',
      '[data-testid="settings-nav-item-Jetski Chat"],',
      '[data-testid="settings-nav-item-Debug"],',
      '[data-testid="settings-nav-item-Labs"],',
      'div:has(> [data-testid="settings-nav-item-Developer"]),',
      'div:has(> [data-testid="settings-nav-item-Running"]),',
      'div:has(> [data-testid="settings-nav-item-Jetski Chat"]),',
      'div:has(> [data-testid="settings-nav-item-Debug"]),',
      'div:has(> [data-testid="settings-nav-item-Labs"]) {',
      '  display: none !important;',
      '}',
    ].join('\n');
    (document.head || document.documentElement).appendChild(style);
  }
  if (typeof document !== 'undefined') {
    if (document.head || document.documentElement) {
      injectProfileStyles();
    } else {
      document.addEventListener('DOMContentLoaded', injectProfileStyles, { once: true });
    }
  }

  window.dialog = {
    showOpenDialog: function (options) {
      try {
        var defaultPath =
          (options && typeof options.defaultPath === 'string' && options.defaultPath.trim()) ||
          '/home/user/projects/new-project';
        var entered =
          typeof window.prompt === 'function'
            ? window.prompt('Enter folder path to open or create:', defaultPath)
            : defaultPath;
        if (entered === null) return Promise.resolve(undefined);
        var clean = String(entered || '').trim() || defaultPath;
        if (!clean.startsWith('/')) clean = '/home/user/' + clean;
        return Promise.resolve(clean);
      } catch (_) {
        return Promise.resolve('/home/user/projects/new-project');
      }
    },
    showOpenMultipleFolderDialog: function (options) {
      return window.dialog.showOpenDialog(options).then(function (selected) {
        return selected ? [selected] : [];
      });
    },
  };

  window.logs = {
    getElectronLogs: function () {
      return Promise.resolve('Antigravity 2.0 runtime ready\n');
    },
  };

  var deepLinkListeners = new Set();
  var storedDeepLink = null;
  function dispatchDeepLink(url) {
    if (!url) return;
    storedDeepLink = String(url);
    deepLinkListeners.forEach(function (cb) {
      try { cb(storedDeepLink); } catch (_) {}
    });
  }
  if (host && typeof host.registerDeepLinkDispatcher === 'function') {
    try { host.registerDeepLinkDispatcher(dispatchDeepLink); } catch (_) {}
  }

  window.deepLink = {
    onDeepLink: function (cb) {
      if (typeof cb === 'function') deepLinkListeners.add(cb);
      return function () {
        deepLinkListeners.delete(cb);
      };
    },
    getStoredDeepLink: function () { return Promise.resolve(storedDeepLink); },
  };

  window.electronUpdater = {
    onStateChanged: noopUnsub,
    applyUpdate: function () { return Promise.resolve(); },
    quitAndInstall: function () { return Promise.resolve(); },
    checkForUpdates: function () { return Promise.resolve({ updateAvailable: false }); },
    getState: function () { return Promise.resolve({ status: 'idle', version: '2.38.0' }); },
  };

  window.ide = {
    isInstalled: function () { return Promise.resolve(true); },
  };

  window.wsl = {
    getState: function () { return Promise.resolve({ available: false, distros: [] }); },
    connect: function () { return Promise.resolve({ ok: false }); },
  };

  window.desktopMic = {
    getAccessStatus: function () { return Promise.resolve('granted'); },
    requestAccess: function () { return Promise.resolve(true); },
    openSystemPreferences: function () { return Promise.resolve(); },
  };

  window.sshRemote = {
    kind: 'local',
    listConfigHosts: function () { return Promise.resolve([]); },
    listRecentHosts: function () { return Promise.resolve([]); },
    connect: function () { return Promise.resolve({ ok: false, error: 'SSH remote unavailable in browser' }); },
    disconnect: function () { return Promise.resolve(); },
    onProgress: noopUnsub,
  };

  window.agyComputerPreview = {
    open: function () { return Promise.reject(new Error('SIDECAR_MISSING: Computer preview unavailable')); },
    answer: function () { return Promise.resolve(); },
    renew: function () { return Promise.resolve(); },
    close: function () { return Promise.resolve(); },
    getPermissions: function () { return Promise.resolve({ granted: false }); },
    onStateChanged: noopUnsub,
  };

  var zoomLevel = 1;
  window.electronNative = {
    getZoomLevel: function () { return zoomLevel; },
    getPathForFile: function (file) { return (file && (file.path || file.name)) || ''; },
    customWindowControls: true,
    setTitleBarOverlay: function () { return Promise.resolve(); },
    minimize: function () {
      if (host && host.windowActions && host.windowActions.minimize) host.windowActions.minimize();
      return Promise.resolve();
    },
    maximize: function () {
      if (host && host.windowActions && host.windowActions.maximize) host.windowActions.maximize();
      return Promise.resolve();
    },
    unmaximize: function () {
      if (host && host.windowActions && host.windowActions.unmaximize) host.windowActions.unmaximize();
      return Promise.resolve();
    },
    isMaximized: function () {
      return Promise.resolve(Boolean(host && host.windowActions && host.windowActions.isMaximized && host.windowActions.isMaximized()));
    },
    onMaximizedChange: function (cb) {
      if (typeof cb === 'function' && host && host.windowActions && typeof host.windowActions.onMaximizedChange === 'function') {
        return host.windowActions.onMaximizedChange(cb);
      }
      return function () {};
    },
    close: function () {
      if (host && host.windowActions && host.windowActions.close) host.windowActions.close();
      return Promise.resolve();
    },
    toggleDevTools: function () { return Promise.resolve(); },
    zoomIn: function () { zoomLevel = Math.min(2, zoomLevel + 0.1); },
    zoomOut: function () { zoomLevel = Math.max(0.5, zoomLevel - 0.1); },
    resetZoom: function () { zoomLevel = 1; },
    openExternal: function (url) {
      if (host && host.openExternal) host.openExternal(String(url || ''));
      return Promise.resolve();
    },
    revealInFilePicker: function () { return Promise.resolve(); },
    onWebviewDeviceChooserEvent: noopUnsub,
    respondWebviewDeviceChooser: function () { return Promise.resolve(); },
    getWebviewMemoryUsage: function () { return Promise.resolve({}); },
    getDefaultDownloadDirectory: function () { return Promise.resolve('/home/user/Downloads'); },
    showContextMenu: function () { return Promise.resolve(); },
    closeContextMenu: function () { return Promise.resolve(); },
    scriptJailProtocol: 2,
    listChromeProfiles: function () { return Promise.resolve([]); },
    listChromeCookieSites: function () { return Promise.resolve([]); },
    listWebviewCookieSites: function () { return Promise.resolve([]); },
    onWebviewOpenNewTab: noopUnsub,
    onWebviewFaviconUpdated: noopUnsub,
    onWebviewDownloadProgress: noopUnsub,
    onWebviewDialogOpening: noopUnsub,
    onWebviewNetworkRequest: noopUnsub,
    onWebviewPromptRequest: noopUnsub,
    getWebviewNetworkRequests: function () { return Promise.resolve([]); },
    clearWebviewNetworkRequests: function () { return Promise.resolve(); },
    subscribeWebviewSecurityState: noopUnsub,
  };

  // Rewrite root-relative Jetski Web asset paths so they stay under APP_PREFIX
  // and get served from jetski-web.zip by sw.js.
  var ASSET_PREFIXES = [
    '/symbols-icons/',
    '/voices/',
    '/workers/',
    '/prism/',
  ];
  var ASSET_FILES = new Set([
    '/jetbox.css',
    '/compiled_tailwind.css',
    '/prism_bundle.js',
    '/main.js',
    '/diff_worker.js',
    '/audio_processor.js',
    '/dark.png',
    '/light.png',
    '/google_signin.svg',
    '/antigravityCascadeDone.mp3',
    '/antigravityActionRequired.mp3',
    '/page_agent_bundle.js',
    '/page_facade_bundle.js',
  ]);

  function rewriteAssetUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl) return rawUrl;
    try {
      var parsed = new URL(rawUrl, window.location.origin);
      if (parsed.origin !== window.location.origin) return rawUrl;
      var p = parsed.pathname;
      if (p.startsWith(APP_PREFIX)) return rawUrl;
      if (ASSET_FILES.has(p)) {
        return APP_PREFIX + p.slice(1) + parsed.search + parsed.hash;
      }
      for (var i = 0; i < ASSET_PREFIXES.length; i++) {
        if (p.startsWith(ASSET_PREFIXES[i])) {
          return APP_PREFIX + p.slice(1) + parsed.search + parsed.hash;
        }
      }
    } catch (_) {}
    return rawUrl;
  }

  // Patch Worker constructor to rewrite /diff_worker.js, /workers/*, etc.
  var OrigWorker = window.Worker;
  if (typeof OrigWorker === 'function') {
    window.Worker = function (scriptURL, options) {
      var nextUrl = typeof scriptURL === 'string'
        ? rewriteAssetUrl(scriptURL)
        : scriptURL instanceof URL
          ? rewriteAssetUrl(scriptURL.href)
          : scriptURL;
      return new OrigWorker(nextUrl, options);
    };
    window.Worker.prototype = OrigWorker.prototype;
  }

  // Patch Element.setAttribute and HTMLImageElement/HTMLScriptElement/HTMLAudioElement src setters.
  var origSetAttribute = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (name, value) {
    if ((name === 'src' || name === 'href') && typeof value === 'string') {
      value = rewriteAssetUrl(value);
    }
    return origSetAttribute.call(this, name, value);
  };
  [HTMLImageElement, HTMLScriptElement, HTMLAudioElement, HTMLLinkElement].forEach(function (Ctor) {
    if (!Ctor || !Ctor.prototype) return;
    var prop = Ctor === HTMLLinkElement ? 'href' : 'src';
    var desc = Object.getOwnPropertyDescriptor(Ctor.prototype, prop);
    if (desc && desc.set) {
      Object.defineProperty(Ctor.prototype, prop, {
        configurable: true,
        enumerable: desc.enumerable,
        get: desc.get,
        set: function (v) {
          desc.set.call(this, typeof v === 'string' ? rewriteAssetUrl(v) : v);
        },
      });
    }
  });

  // Intercept Connect-RPC / gRPC-Web fetch calls and route to the vibeOS host shim.
  function isRpcRequest(parsed, init) {
    var p = parsed.pathname;
    if (
      p.indexOf('/exa.') === 0 ||
      p.indexOf('/google.') === 0 ||
      p.indexOf('/jetski.') === 0 ||
      p.indexOf('/antigravity.') === 0 ||
      p.indexOf('/codeium.') === 0 ||
      p === '/csrf-token' ||
      p === '/healthz'
    ) {
      return true;
    }
    var headers = init && init.headers;
    if (headers) {
      var ct = '';
      if (typeof Headers !== 'undefined' && headers instanceof Headers) {
        ct = headers.get('content-type') || '';
      } else if (Array.isArray(headers)) {
        for (var i = 0; i < headers.length; i++) {
          if (String(headers[i][0]).toLowerCase() === 'content-type') {
            ct = String(headers[i][1]);
            break;
          }
        }
      } else if (typeof headers === 'object') {
        Object.keys(headers).forEach(function (k) {
          if (k.toLowerCase() === 'content-type') ct = String(headers[k]);
        });
      }
      if (
        ct.indexOf('grpc-web') !== -1 ||
        ct.indexOf('application/proto') !== -1 ||
        ct.indexOf('application/connect') !== -1
      ) {
        return true;
      }
    }
    return false;
  }

  var origFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    try {
      var rawUrl = typeof input === 'string' ? input : (input && input.url) || String(input);
      var parsed = new URL(rawUrl, window.location.origin);
      if (parsed.origin === window.location.origin) {
        if (host && typeof host.handleRpcFetch === 'function' && isRpcRequest(parsed, init)) {
          return host.handleRpcFetch(parsed.pathname + parsed.search, init, input);
        }
        var rewritten = rewriteAssetUrl(rawUrl);
        if (rewritten !== rawUrl) {
          if (typeof input === 'string') {
            return origFetch(rewritten, init);
          }
          return origFetch(new Request(rewritten, input), init);
        }
      }
    } catch (_) {}
    return origFetch(input, init);
  };
})();
(function () {
  if (typeof document === 'undefined' || window.__vibeosCtxMenuGuardInstalled) return;
  window.__vibeosCtxMenuGuardInstalled = true;
  var MENU_CLS = 'vbe-context-menu';
  function dismiss() {
    var old = document.querySelectorAll('.' + MENU_CLS);
    for (var i = 0; i < old.length; i++) old[i].remove();
  }
  function showEditMenu(x, y, target) {
    dismiss();
    var host = document.body || document.documentElement;
    if (!host) return;
    var el = target && target.nodeType === 1 ? target : null;
    var editable = !!(el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable || (el.closest && el.closest('[contenteditable="true"]'))));
    var sel = (window.getSelection ? String(window.getSelection()) : '') || '';
    var menu = document.createElement('div');
    menu.className = MENU_CLS;
    menu.setAttribute('role', 'menu');
    menu.style.cssText = 'position:fixed;z-index:2147483647;min-width:148px;padding:4px;background:#f9f9f9;color:#1a1a1a;border:1px solid #c6c6c6;border-radius:6px;box-shadow:0 6px 18px rgba(0,0,0,0.18);font:12px/1.3 "Segoe UI",Tahoma,Arial,sans-serif;user-select:none;';
    var items = [
      { label: 'Cut', disabled: !editable || !sel, cmd: 'cut' },
      { label: 'Copy', disabled: !sel, cmd: 'copy' },
      { label: 'Paste', disabled: !editable, cmd: 'paste' },
      { sep: true },
      { label: 'Select All', disabled: false, cmd: 'selectAll' }
    ];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (it.sep) {
        var sep = document.createElement('div');
        sep.style.cssText = 'height:1px;margin:4px 6px;background:#dcdcdc;';
        menu.appendChild(sep);
        continue;
      }
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = it.label;
      btn.disabled = !!it.disabled;
      btn.style.cssText = 'display:block;width:100%;padding:5px 10px;border:0;border-radius:4px;background:transparent;text-align:left;font:inherit;cursor:default;color:' + (it.disabled ? '#8c8c8c' : '#1a1a1a') + ';';
      (function (cmd) {
        btn.addEventListener('click', function (ev) {
          ev.preventDefault();
          ev.stopPropagation();
          dismiss();
          try { document.execCommand(cmd); } catch (_) {}
        });
      })(it.cmd);
      menu.appendChild(btn);
    }
    var vw = window.innerWidth || 1024;
    var vh = window.innerHeight || 640;
    menu.style.left = Math.max(4, Math.min(Math.round(x), Math.max(4, vw - 164))) + 'px';
    menu.style.top = Math.max(4, Math.min(Math.round(y), Math.max(4, vh - 160))) + 'px';
    host.appendChild(menu);
    var onDown = function (e) { if (!menu.contains(e.target)) { dismiss(); cleanup(); } };
    var onKey = function (e) { if (e.key === 'Escape') { dismiss(); cleanup(); } };
    var cleanup = function () {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', function () { dismiss(); cleanup(); }, { once: true });
  }
  document.addEventListener('contextmenu', function (ev) {
    if (ev.defaultPrevented) return;
    ev.preventDefault();
    showEditMenu(ev.clientX || 8, ev.clientY || 8, ev.target);
  });
})();
