// Preload boot script injected into the official Claude Desktop 3P SPA (ion-dist).
// Sets up the root route (/new), disables external telemetry, and bridges /api/...
// and /v1/messages calls to the parent vibeOS claudeDesktopShim host.
(function () {
  'use strict';

  var CLAUDE_DESKTOP_VERSION = '1.1.0';
  var CLAUDE_ELECTRON_VERSION = '35.0.0';
  var CLAUDE_CHROME_VERSION = '134.0.0.0';
  var CLAUDE_DESKTOP_UA =
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) ' +
    'Claude/' + CLAUDE_DESKTOP_VERSION +
    ' Chrome/' + CLAUDE_CHROME_VERSION +
    ' Electron/' + CLAUDE_ELECTRON_VERSION +
    ' Safari/537.36';
  var CLAUDE_DESKTOP_APP_VERSION =
    '5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) ' +
    'Claude/' + CLAUDE_DESKTOP_VERSION +
    ' Chrome/' + CLAUDE_CHROME_VERSION +
    ' Electron/' + CLAUDE_ELECTRON_VERSION +
    ' Safari/537.36';

  // Spoof navigator.userAgent, navigator.appVersion, and navigator.userAgentData
  // so ion-dist detects the real Claude Desktop Electron runtime (Claude/... Electron/...).
  (function installDesktopUserAgent() {
    function defineNavProp(prop, getter) {
      var desc = {
        configurable: true,
        enumerable: true,
        get: getter,
      };
      try {
        if (typeof Navigator !== 'undefined' && Navigator.prototype) {
          Object.defineProperty(Navigator.prototype, prop, desc);
          return;
        }
      } catch (_) {}
      try {
        if (typeof navigator !== 'undefined') {
          Object.defineProperty(navigator, prop, desc);
        }
      } catch (__) {}
    }

    defineNavProp('userAgent', function () {
      return CLAUDE_DESKTOP_UA;
    });
    defineNavProp('appVersion', function () {
      return CLAUDE_DESKTOP_APP_VERSION;
    });

    var uaBrands = [
      { brand: 'Chromium', version: '134' },
      { brand: 'Not:A-Brand', version: '24' },
      { brand: 'Claude', version: '1' },
      { brand: 'Electron', version: '35' },
    ];
    var fullVersionList = [
      { brand: 'Chromium', version: CLAUDE_CHROME_VERSION },
      { brand: 'Not:A-Brand', version: '24.0.0.0' },
      { brand: 'Claude', version: CLAUDE_DESKTOP_VERSION },
      { brand: 'Electron', version: CLAUDE_ELECTRON_VERSION },
    ];
    var desktopUaData = {
      brands: uaBrands,
      mobile: false,
      platform: 'Linux',
      getHighEntropyValues: function () {
        return Promise.resolve({
          architecture: 'x86',
          bitness: '64',
          brands: uaBrands,
          fullVersionList: fullVersionList,
          mobile: false,
          model: '',
          platform: 'Linux',
          platformVersion: '6.8.0',
          uaFullVersion: CLAUDE_CHROME_VERSION,
        });
      },
      toJSON: function () {
        return {
          brands: uaBrands,
          mobile: false,
          platform: 'Linux',
        };
      },
    };
    defineNavProp('userAgentData', function () {
      return desktopUaData;
    });
  })();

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

  // Expose Electron / Claude Desktop preload bindings required by ion-dist desktop detection.
  // ion-dist checks both `Claude/` in navigator.userAgent and `window.claudeAppBindings`
  // (verifying `Reflect.get(t, "window") !== t`).
  var registeredBindings = new Map();
  if (!window.claudeAppBindings || window.claudeAppBindings.window === window.claudeAppBindings) {
    window.claudeAppBindings = {
      registerBinding: function (key, handler) {
        registeredBindings.set(String(key), handler);
        return function () {
          if (registeredBindings.get(String(key)) === handler) {
            registeredBindings.delete(String(key));
          }
        };
      },
      unregisterBinding: function (key) {
        registeredBindings.delete(String(key));
      },
      hasBinding: function (key) {
        return registeredBindings.has(String(key));
      },
      getBindings: function () {
        return Array.from(registeredBindings.keys());
      },
    };
  }

  var registeredDesktopApis = new Map();
  if (typeof window.registerDesktopApi !== 'function') {
    window.registerDesktopApi = function (name, api) {
      registeredDesktopApis.set(String(name), api);
      return function () {
        if (registeredDesktopApis.get(String(name)) === api) {
          registeredDesktopApis.delete(String(name));
        }
      };
    };
  }

  var desktopBootFeatures = Object.assign(
    {
      desktopHome: { status: 'supported' },
      chillingSlothEnterprise: { status: 'supported' },
      claudeCodeDesktop: { status: 'supported' },
      localSessions: { status: 'supported' },
      codeTab: { status: 'supported' },
      yukonSilver: { status: 'supported' },
      artifactsPane: { status: 'supported' },
      chatCodeExecution: { status: 'supported' },
      ccdPlugins: { status: 'supported' },
      ccdGitEngine: { status: 'supported' },
      ccdConnectorTools: { status: 'supported' },
      ccdLandingTools: { status: 'supported' },
      coworkBrowser: { status: 'supported' },
      coworkConnectorToken: { status: 'supported' },
      coworkArtifactPopout: { status: 'supported' },
      coworkBranchSession: { status: 'supported' },
      coworkLocalSessionProjects: { status: 'supported' },
      coworkScheduledTaskProjects: { status: 'supported' },
      coworkRemoteSessionSpaces: { status: 'supported' },
      coworkTextNotTyped: { status: 'supported' },
      coworkThinkingInSend: { status: 'supported' },
      coworkWatchers: { status: 'supported' },
      customShortcuts: { status: 'supported' },
      closeShortcuts: { status: 'supported' },
      inlinePastes: { status: 'supported' },
      localSessionsWithoutGit: { status: 'supported' },
      nativeQuickEntry: { status: 'supported' },
      quickEntryGlobalShortcut: { status: 'supported' },
      remoteFileDownload: { status: 'supported' },
      sessionFolderFileAccess: { status: 'supported' },
      sessionMentions: { status: 'supported' },
      sideSessions: { status: 'supported' },
      cdbAllowNonAnthropicModels: { status: 'supported' },
      mcpScheduledTaskApprovalLifetime: { status: 'supported' },
      turnBoxAtReplies: { status: 'supported' },
    },
    window.desktopBootFeatures || {}
  );
  window.desktopBootFeatures = desktopBootFeatures;

  function getPathForFile(file) {
    if (!file) return '';
    if (typeof file === 'string') return file;
    if (typeof file.path === 'string' && file.path) return file.path;
    if (typeof file.name === 'string' && file.name) return '/home/user/' + file.name;
    return '';
  }

  // Persistent localStorage-backed settings stores for Claude Desktop preload namespaces.
  function readLocalJson(key, fallback) {
    try {
      var raw = window.localStorage && window.localStorage.getItem(key);
      if (!raw) return fallback;
      var parsed = JSON.parse(raw);
      return parsed !== null && parsed !== undefined ? parsed : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function writeLocalJson(key, value) {
    try {
      if (window.localStorage) {
        window.localStorage.setItem(key, JSON.stringify(value));
      }
    } catch (_) {}
  }

  function applyClaudeAppearance(prefs) {
    if (!prefs || typeof prefs !== 'object') return;
    try {
      var theme = prefs.theme || prefs.colorMode || prefs.appearance;
      if (typeof theme === 'string') {
        var resolved = theme;
        if (theme === 'system') {
          resolved =
            window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches
              ? 'light'
              : 'dark';
        }
        if (resolved === 'light' || resolved === 'dark') {
          document.cookie = 'CH-prefers-color-scheme=' + resolved + '; path=/';
          if (document.documentElement) {
            document.documentElement.setAttribute('data-theme', resolved);
            document.documentElement.setAttribute('data-mode', resolved);
            document.documentElement.classList.toggle('dark', resolved === 'dark');
            document.documentElement.classList.toggle('light', resolved === 'light');
          }
        }
      }
      var font = prefs.font || prefs.fontFamily || prefs.userFont;
      if (typeof font === 'string' && document.documentElement) {
        document.documentElement.setAttribute('data-claude-font', font);
      }
    } catch (_) {}
  }

  var appConfigStore = readLocalJson('vibeos.claude.appConfig.v1', {
    isMenuBarEnabled: true,
    isQuickEntryEnabled: true,
    launchAtLogin: false,
    quickEntryShortcut: '',
    developerMode: false,
    notificationsEnabled: true,
    soundEffectsEnabled: true,
    artifactsEnabled: true,
    codeExecutionEnabled: true,
  });
  var appConfigListeners = new Set();

  var appPrefsStore = readLocalJson('vibeos.claude.appPreferences.v1', {
    theme: 'dark',
    colorMode: 'dark',
    font: 'default',
    notificationsEnabled: true,
    artifactsEnabled: true,
    codeExecutionEnabled: true,
    privacyMode: 'default',
  });
  var appPrefsListeners = new Set();
  applyClaudeAppearance(appPrefsStore);

  var mcpServersStore = readLocalJson('vibeos.claude.mcpServers.v1', [
    { id: 'local-shell', name: 'Local Shell', enabled: true, status: 'connected' },
    { id: 'filesystem', name: 'Filesystem', enabled: true, status: 'connected' },
    { id: 'web-browser', name: 'Web Search & Fetch', enabled: true, status: 'connected' },
  ]);
  var mcpListeners = new Set();

  var extensionsStore = readLocalJson('vibeos.claude.extensions.v1', []);
  var extensionsListeners = new Set();

  function notifySet(listeners, payload) {
    listeners.forEach(function (cb) {
      try {
        cb(payload);
      } catch (_) {}
    });
  }

  // Expose `claude.settings` preload namespaces consumed by ion-dist.
  var existingClaudeSettings = window['claude.settings'] || {};
  window['claude.settings'] = Object.assign(
    {
      AppFeatures: {
        getSupportedFeatures: function () {
          return Promise.resolve(desktopBootFeatures);
        },
        onSupportedFeaturesChanged: function () {
          return function () {};
        },
      },
      DesktopInfo: {
        getSystemInfo: function () {
          return Promise.resolve({
            platform: 'linux',
            arch: 'x64',
            os_version: '6.8.0',
            app_version: CLAUDE_DESKTOP_VERSION,
            electron_version: CLAUDE_ELECTRON_VERSION,
          });
        },
        getAppVersion: function () {
          return Promise.resolve(CLAUDE_DESKTOP_VERSION);
        },
        getVersion: function () {
          return CLAUDE_DESKTOP_VERSION;
        },
        getPlatform: function () {
          return 'linux';
        },
      },
      AppConfig: {
        get: function (key) {
          if (typeof key === 'string') return Promise.resolve(appConfigStore[key]);
          return Promise.resolve(Object.assign({}, appConfigStore));
        },
        set: function (keyOrObj, val) {
          if (typeof keyOrObj === 'string') {
            appConfigStore[keyOrObj] = val;
          } else if (keyOrObj && typeof keyOrObj === 'object') {
            Object.assign(appConfigStore, keyOrObj);
          }
          writeLocalJson('vibeos.claude.appConfig.v1', appConfigStore);
          applyClaudeAppearance(appConfigStore);
          notifySet(appConfigListeners, Object.assign({}, appConfigStore));
          return Promise.resolve(Object.assign({}, appConfigStore));
        },
        getConfig: function () {
          return Promise.resolve(Object.assign({}, appConfigStore));
        },
        onChange: function (cb) {
          if (typeof cb === 'function') {
            appConfigListeners.add(cb);
            return function () { appConfigListeners.delete(cb); };
          }
          return function () {};
        },
      },
      AppPreferences: {
        get: function (key) {
          if (typeof key === 'string') return Promise.resolve(appPrefsStore[key]);
          return Promise.resolve(Object.assign({}, appPrefsStore));
        },
        set: function (keyOrObj, val) {
          if (typeof keyOrObj === 'string') {
            appPrefsStore[keyOrObj] = val;
          } else if (keyOrObj && typeof keyOrObj === 'object') {
            Object.assign(appPrefsStore, keyOrObj);
          }
          writeLocalJson('vibeos.claude.appPreferences.v1', appPrefsStore);
          applyClaudeAppearance(appPrefsStore);
          notifySet(appPrefsListeners, Object.assign({}, appPrefsStore));
          return Promise.resolve(Object.assign({}, appPrefsStore));
        },
        onChange: function (cb) {
          if (typeof cb === 'function') {
            appPrefsListeners.add(cb);
            return function () { appPrefsListeners.delete(cb); };
          }
          return function () {};
        },
      },
      FilePickers: {
        getPathForFile: getPathForFile,
      },
      MCP: {
        getServers: function () {
          return Promise.resolve(mcpServersStore.slice());
        },
        setServers: function (next) {
          if (Array.isArray(next)) {
            mcpServersStore = next.slice();
            writeLocalJson('vibeos.claude.mcpServers.v1', mcpServersStore);
            notifySet(mcpListeners, mcpServersStore.slice());
          }
          return Promise.resolve(mcpServersStore.slice());
        },
        onServersChanged: function (cb) {
          if (typeof cb === 'function') {
            mcpListeners.add(cb);
            return function () { mcpListeners.delete(cb); };
          }
          return function () {};
        },
      },
      Extensions: {
        getExtensions: function () {
          return Promise.resolve(extensionsStore.slice());
        },
        setExtensionEnabled: function (id, enabled) {
          extensionsStore = extensionsStore.map(function (ext) {
            return ext && ext.id === id ? Object.assign({}, ext, { enabled: Boolean(enabled) }) : ext;
          });
          writeLocalJson('vibeos.claude.extensions.v1', extensionsStore);
          notifySet(extensionsListeners, extensionsStore.slice());
          return Promise.resolve(extensionsStore.slice());
        },
        onExtensionsChanged: function (cb) {
          if (typeof cb === 'function') {
            extensionsListeners.add(cb);
            return function () { extensionsListeners.delete(cb); };
          }
          return function () {};
        },
      },
      Startup: {
        getLaunchAtLogin: function () {
          return Promise.resolve(Boolean(appConfigStore.launchAtLogin));
        },
        setLaunchAtLogin: function (enabled) {
          appConfigStore.launchAtLogin = Boolean(enabled);
          writeLocalJson('vibeos.claude.appConfig.v1', appConfigStore);
          notifySet(appConfigListeners, Object.assign({}, appConfigStore));
          return Promise.resolve(appConfigStore.launchAtLogin);
        },
      },
      GlobalShortcut: {
        get: function () {
          return Promise.resolve(String(appConfigStore.quickEntryShortcut || ''));
        },
        set: function (shortcut) {
          appConfigStore.quickEntryShortcut = String(shortcut || '');
          writeLocalJson('vibeos.claude.appConfig.v1', appConfigStore);
          notifySet(appConfigListeners, Object.assign({}, appConfigStore));
          return Promise.resolve(appConfigStore.quickEntryShortcut);
        },
      },
    },
    existingClaudeSettings
  );

  if (!window.claudeAppSettings) {
    window.claudeAppSettings = {
      filePickers: {
        getPathForFile: getPathForFile,
      },
      version: CLAUDE_DESKTOP_VERSION,
      platform: 'linux',
    };
  }

  var noopUnsub = function () {
    return function () {};
  };

  var fallbackLocalSessions = {
    getAll: function () { return Promise.resolve([]); },
    getSessionList: function () {
      return Promise.resolve({ sessions: [], loadGeneration: 1, archivedPending: false });
    },
    loadArchivedSessions: function () { return Promise.resolve([]); },
    getSession: function () { return Promise.resolve(null); },
    getTranscript: function () { return Promise.resolve([]); },
    getTranscriptPage: function () {
      return Promise.resolve({ messages: [], hasMore: false, totalRows: 0 });
    },
    getTranscriptTail: function () { return Promise.resolve({ messages: [], hasMore: false }); },
    onOnEvent: noopUnsub,
    start: function () { return Promise.resolve({ sessionId: 'local_fallback' }); },
    sendMessage: function () { return Promise.resolve({ ok: true }); },
    stop: function () { return Promise.resolve(true); },
    interrupt: function () { return Promise.resolve(true); },
    abort: function () { return Promise.resolve(true); },
    updateSession: function () { return Promise.resolve(null); },
    setPermissionMode: function () { return Promise.resolve(true); },
    archive: function () { return Promise.resolve(true); },
    unarchive: function () { return Promise.resolve(true); },
    delete: function () { return Promise.resolve(true); },
    clearSession: function () { return Promise.resolve(true); },
    checkTrust: function () { return Promise.resolve({ trusted: true }); },
    checkStoredTrust: function () { return Promise.resolve({ trusted: true }); },
    saveTrust: function () { return Promise.resolve(true); },
    createScratchWorkspace: function () {
      return Promise.resolve({ path: '/home/user/scratch', cwd: '/home/user/scratch' });
    },
    getDetectedProjects: function () {
      return Promise.resolve([{ path: '/home/user', name: 'home', isGitRepo: false }]);
    },
    getGitInfo: function (cwd) {
      return Promise.resolve({
        isGitRepo: false,
        cwd: cwd || '/home/user',
        branch: null,
        defaultBranch: 'main',
        remoteUrl: null,
        repoRoot: null,
      });
    },
    getLocalBranches: function () { return Promise.resolve([]); },
    getWorkingTreeStatus: function () {
      return Promise.resolve({ clean: true, dirty: false, files: [] });
    },
    getWorkingTreeDirtyState: function () { return Promise.resolve({ dirty: false }); },
    isWorkingTreeDirty: function () { return Promise.resolve(false); },
    getInstalledEditors: function () { return Promise.resolve([]); },
    getSupportedCommands: function () { return Promise.resolve([]); },
    getSSHConfigs: function () { return Promise.resolve([]); },
    getPendingSSHPasswordRequests: function () { return Promise.resolve([]); },
    listWslDistros: function () { return Promise.resolve([]); },
    canStartWslSession: function () { return Promise.resolve(false); },
    getBusyShellPtyKeys: function () { return Promise.resolve([]); },
    warmSession: function () { return Promise.resolve(true); },
    warmSessionOnTyping: function () { return Promise.resolve(true); },
    discardPrewarm: function () { return Promise.resolve(true); },
    onCodeSettingRequest: noopUnsub,
    onSessionViewRequest: noopUnsub,
    onSessionDirectoryChanged: noopUnsub,
    onOnSSHPasswordRequired: noopUnsub,
    onOnSSHPasswordRequestWithdrawn: noopUnsub,
    onOnSSHPasswordQueueChanged: noopUnsub,
    onFinishedOnRows: noopUnsub,
  };

  var localSessionsApi =
    host && host.localSessions ? host.localSessions : fallbackLocalSessions;
  var localSessionEnvApi =
    host && host.localSessionEnvironment
      ? host.localSessionEnvironment
      : {
          getScoped: function () { return Promise.resolve({}); },
          saveScoped: function () { return Promise.resolve(true); },
          moveIntoScopes: function () { return Promise.resolve(true); },
        };
  var localSessionPresetsApi =
    host && host.localSessionPresets
      ? host.localSessionPresets
      : {
          replaceAll: function () { return Promise.resolve(true); },
        };
  var claudeCodeApi =
    host && host.claudeCode
      ? host.claudeCode
      : {
          checkGitAvailable: function () { return Promise.resolve({ available: false }); },
          prepare: function () {
            return Promise.resolve({ ready: true, installed: true, enabledMcpTools: [] });
          },
          resolveLocalSettings: function () {
            return Promise.resolve({ settings: {}, sandboxEnabled: false, strictSandboxMode: false });
          },
          onResolvedSettingsChanged: noopUnsub,
          getPeriodUsage: function () { return Promise.resolve({ totalTokens: 0, totalCostUsd: 0 }); },
          setLocalSandboxEnabled: function () { return Promise.resolve(true); },
          setStrictSandboxMode: function () { return Promise.resolve(true); },
        };
  var gitStateApi =
    host && host.gitState
      ? host.gitState
      : {
          getGitStateSnapshot: function () {
            return Promise.resolve({ repos: {}, updatedAt: Date.now() });
          },
          onGitStateChanged: noopUnsub,
        };
  var fileSystemApi =
    host && host.fileSystem
      ? host.fileSystem
      : {
          getSystemPath: function () { return Promise.resolve('/home/user'); },
          browseFolder: function () { return Promise.resolve('/home/user'); },
          browseFolders: function () { return Promise.resolve(['/home/user']); },
          browseFiles: function () { return Promise.resolve([]); },
          listDirectory: function () { return Promise.resolve([]); },
          readLocalFile: function () { return Promise.resolve(''); },
          writeLocalFile: function () { return Promise.resolve({ ok: true }); },
          delete: function () { return Promise.resolve(true); },
          getFolderRepositoryStanding: function (p) {
            return Promise.resolve({ path: p || '/home/user', isGitRepo: false, exists: true });
          },
          openLocalFile: function () { return Promise.resolve(true); },
          showInFolder: function () { return Promise.resolve(true); },
        };

  // Expose Electron / Claude Desktop `claude.web` namespaces checked by ion-dist.
  var existingClaudeWeb = window['claude.web'] || {};
  window['claude.web'] = Object.assign(
    {
      WindowControl: claudeWindowControls,
      LocalSessions: localSessionsApi,
      LocalSessionEnvironment: localSessionEnvApi,
      LocalSessionPresets: localSessionPresetsApi,
      ClaudeCode: claudeCodeApi,
      GitState: gitStateApi,
      FileSystem: fileSystemApi,
      WindowState: {
        deviceLinkStore: {
          getStateSync: function () { return { connected: false, devices: [] }; },
          onStateChange: function () { return function () {}; },
        },
      },
      WebBuild: {
        getBuildInfo: function () {
          return Promise.resolve({
            build: 'Claude',
            version: CLAUDE_DESKTOP_VERSION,
            electronVersion: CLAUDE_ELECTRON_VERSION,
          });
        },
      },
      AutoUpdater: {
        checkForUpdates: function () { return Promise.resolve(null); },
        onStatusChange: function () { return function () {}; },
      },
      DesktopNotifications: {
        show: function () { return Promise.resolve(); },
        isSupported: function () { return true; },
      },
      MenuEvents: {
        onMenuEvent: function () { return function () {}; },
      },
      Navigation: {
        onNavigate: function () { return function () {}; },
      },
      BrowserNavigation: {
        getDefaultBrowserName: function () { return Promise.resolve('Chromium'); },
      },
      ManagedConfig: {
        getConfig: function () { return Promise.resolve(window.desktopManagedConfig); },
      },
    },
    existingClaudeWeb,
    { WindowControl: claudeWindowControls }
  );

  // Expose standard Electron renderer process metadata and desktop bridge globals.
  if (!window.process || typeof window.process !== 'object') {
    window.process = {
      platform: 'linux',
      arch: 'x64',
      type: 'renderer',
      versions: {
        electron: CLAUDE_ELECTRON_VERSION,
        chrome: CLAUDE_CHROME_VERSION,
        node: '22.14.0',
      },
      env: {},
    };
  } else {
    window.process.versions = Object.assign(
      {
        electron: CLAUDE_ELECTRON_VERSION,
        chrome: CLAUDE_CHROME_VERSION,
        node: '22.14.0',
      },
      window.process.versions || {}
    );
  }

  var desktopBridgeSummary = {
    isDesktopApp: true,
    isElectron: true,
    platform: 'linux',
    version: CLAUDE_DESKTOP_VERSION,
    electronVersion: CLAUDE_ELECTRON_VERSION,
    userAgent: CLAUDE_DESKTOP_UA,
    getAppVersion: function () {
      return Promise.resolve(CLAUDE_DESKTOP_VERSION);
    },
    getCapabilities: function () {
      return Promise.resolve(Object.keys(desktopBootFeatures));
    },
    getFeatureFlags: function () {
      return Promise.resolve({
        desktop_app_enabled: true,
        show_claude_desktop_download_link: false,
        is_desktop_upsell_enabled: false,
      });
    },
    windowControl: claudeWindowControls,
  };
  if (!window.claude) window.claude = desktopBridgeSummary;
  if (!window.claudeDesktop) window.claudeDesktop = desktopBridgeSummary;
  if (!window.__claudeDesktop) window.__claudeDesktop = desktopBridgeSummary;
  if (!window.electron) window.electron = desktopBridgeSummary;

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

  function buildClaudeDesktopHeaders(rawHeaders, includeUserAgent) {
    var headers = new Headers();
    if (rawHeaders) {
      if (rawHeaders instanceof Headers) {
        rawHeaders.forEach(function (value, key) {
          headers.set(key, value);
        });
      } else if (Array.isArray(rawHeaders)) {
        for (var i = 0; i < rawHeaders.length; i++) {
          var pair = rawHeaders[i];
          if (pair && pair.length >= 2) headers.set(String(pair[0]), String(pair[1]));
        }
      } else if (typeof rawHeaders === 'object') {
        var keys = Object.keys(rawHeaders);
        for (var j = 0; j < keys.length; j++) {
          var k = keys[j];
          if (rawHeaders[k] !== undefined) headers.set(k, String(rawHeaders[k]));
        }
      }
    }
    headers.set('anthropic-client-platform', 'desktop_app');
    var existingVer = headers.get('anthropic-client-version');
    if (!existingVer || existingVer === 'unknown') {
      headers.set('anthropic-client-version', CLAUDE_DESKTOP_VERSION);
    }
    if (includeUserAgent) {
      headers.set('User-Agent', CLAUDE_DESKTOP_UA);
    }
    return headers;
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
                headers: buildClaudeDesktopHeaders(cloned.headers, true),
                body: bodyText,
              });
            });
          }
          effectiveInit = {
            method: cloned.method,
            headers: buildClaudeDesktopHeaders(cloned.headers, true),
          };
        } else {
          effectiveInit = Object.assign({}, effectiveInit || {}, {
            headers: buildClaudeDesktopHeaders(
              (effectiveInit && effectiveInit.headers) ||
                (typeof Request !== 'undefined' && input instanceof Request ? input.headers : undefined),
              true
            ),
          });
        }
        return host.handleApiFetch(parsed.href, effectiveInit);
      }

      if (shouldIntercept) {
        var passHeaders = buildClaudeDesktopHeaders(
          (init && init.headers) ||
            (typeof Request !== 'undefined' && input instanceof Request ? input.headers : undefined),
          false
        );
        return origFetch(input, Object.assign({}, init || {}, { headers: passHeaders }));
      }
    } catch (_) {}
    return origFetch(input, init);
  };

  // Ensure XMLHttpRequest calls to Claude endpoints also carry desktop_app headers.
  if (typeof XMLHttpRequest !== 'undefined' && XMLHttpRequest.prototype) {
    var origXhrOpen = XMLHttpRequest.prototype.open;
    var origXhrSetHeader = XMLHttpRequest.prototype.setRequestHeader;
    var origXhrSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function (method, url) {
      try {
        var parsed = new URL(String(url), location.href);
        this.__vibeosClaudeDesktopReq =
          (parsed.origin === location.origin && isClaudeApiPath(parsed.pathname)) ||
          isClaudeExternalHost(parsed.hostname);
        this.__vibeosClaudeHeadersSet = Object.create(null);
      } catch (_) {
        this.__vibeosClaudeDesktopReq = false;
      }
      return origXhrOpen.apply(this, arguments);
    };

    XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
      var lower = String(name || '').toLowerCase();
      if (this.__vibeosClaudeDesktopReq) {
        if (!this.__vibeosClaudeHeadersSet) {
          this.__vibeosClaudeHeadersSet = Object.create(null);
        }
        if (lower === 'anthropic-client-platform') {
          this.__vibeosClaudeHeadersSet[lower] = true;
          return origXhrSetHeader.call(this, name, 'desktop_app');
        }
        if (lower === 'anthropic-client-version' && (!value || String(value) === 'unknown')) {
          this.__vibeosClaudeHeadersSet[lower] = true;
          return origXhrSetHeader.call(this, name, CLAUDE_DESKTOP_VERSION);
        }
        this.__vibeosClaudeHeadersSet[lower] = true;
      }
      return origXhrSetHeader.apply(this, arguments);
    };

    XMLHttpRequest.prototype.send = function () {
      if (this.__vibeosClaudeDesktopReq) {
        var seen = this.__vibeosClaudeHeadersSet || Object.create(null);
        try {
          if (!seen['anthropic-client-platform']) {
            origXhrSetHeader.call(this, 'anthropic-client-platform', 'desktop_app');
          }
          if (!seen['anthropic-client-version']) {
            origXhrSetHeader.call(this, 'anthropic-client-version', CLAUDE_DESKTOP_VERSION);
          }
        } catch (_) {}
      }
      return origXhrSend.apply(this, arguments);
    };
  }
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
          try {
            if (cmd === 'copy' && sel && navigator.clipboard && navigator.clipboard.writeText) {
              navigator.clipboard.writeText(sel).catch(function () { document.execCommand('copy'); });
            } else {
              document.execCommand(cmd);
            }
          } catch (_) {}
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
      window.removeEventListener('blur', cleanup);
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
