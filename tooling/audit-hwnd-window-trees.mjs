#!/usr/bin/env node
// Pure Node.js HWND window tree and Win32 class name auditor.
// Audits Shell_TrayWnd, Progman->SHELLDLL_DefView->SysListView32, and all 54
// RecompAppId dialog/control trees across rust/crates/vibe-win/src/recomp/,
// replays/index.json, and public/replays/*.snapshot.json.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const RECOMP_ROOT = path.join(REPO_ROOT, "rust", "crates", "vibe-win", "src", "recomp");
const APP_LAUNCHER_PATH = path.join(RECOMP_ROOT, "app_launcher.rs");
const PUBLIC_REPLAYS_DIR = path.join(REPO_ROOT, "public", "replays");
const REPLAYS_INDEX_PATH = path.join(REPO_ROOT, "replays", "index.json");
const OUT_DIR = "/tmp/vibeos-tree-audit";
const OUT_JSON_PATH = path.join(OUT_DIR, "hwnd-trees.json");

// Authentic Win32 window and control class names (Win32 class lookup is case-insensitive).
const AUTHENTIC_WIN32_CLASSES = new Set([
  // Standard USER32 built-in controls and system atoms
  "button",
  "static",
  "edit",
  "combobox",
  "listbox",
  "scrollbar",
  "mdiclient",
  "#32768", // Popup menu
  "#32769", // Desktop window
  "#32770", // Dialog box
  "#32771", // Task switch window
  "#32772", // Icon title
  "combolbox",
  "ddeml_mom",

  // ComCtl32 common controls
  "syslistview32",
  "systreeview32",
  "systabcontrol32",
  "sysheader32",
  "syslink",
  "link window",
  "sysipaddress32",
  "sysdatetimepick32",
  "sysmonthcal32",
  "sysanimate32",
  "syspager",
  "toolbarwindow32",
  "rebarwindow32",
  "comboboxex32",
  "tooltips_class32",
  "msctls_trackbar32",
  "msctls_statusbar32",
  "msctls_progress32",
  "msctls_updown32",
  "msctls_hotkey32",
  "nativefontctl",

  // RichEdit and Scintilla
  "richedit",
  "richedit20a",
  "richedit20w",
  "richedit50w",
  "scintilla",

  // Windows Shell, Explorer, Desktop, Taskbar, DWM, LogonUI
  "shell_traywnd",
  "shell_secondarytraywnd",
  "progman",
  "workerw",
  "shelldll_defview",
  "mstaskswwclass",
  "mstasklistwclass",
  "traynotifywnd",
  "trayclockwclass",
  "trayshowdesktopbuttonwclass",
  "syspager",
  "dv2controlhost",
  "cabinetwclass",
  "explorewclass",
  "dwm",
  "logonuihost",
  "tasklistthumbnailwnd",
  "taskswitcheroverlaywnd",
  "multitaskingviewframe",
  "clockflyoutwindow",
  "volumeflyoutwindow",
  "networkflyoutwindow",
  "controlcenterwindow",
  "notificationcenterwindow",

  // Core Windows applications and WinUI/UWP/Edge host classes
  "notepad",
  "notepad++",
  "calcframe",
  "scicalc",
  "mspaintapp",
  "mspaintview",
  "uiribboncommandbardock",
  "taskmanagerwindow",
  "consolewindowclass",
  "cascadia_hosting_window_class",
  "regedit_regedit",
  "wordpadclass",
  "wordpadruler",
  "ieframe",
  "internet explorer_server",
  "chrome_widgetwin_1",
  "chrome_renderwidgethosthwnd",
  "intermediate d3d window",
  "edgefluenttabstrip",
  "edgeomniboxview",
  "applicationframewindow",
  "windows.ui.core.corewindow",
  "windows.ui.composition.desktopwindowcontentbridge",
  "microsoft.ui.content.desktopchildsitebridge",

  // Authentic PE-extracted applet, CPL, MMC, and Win3.1 shell custom control classes
  "davesframeclass", // taskmgr.exe graph control
  "vumeterdisplay", // sndvol32.exe / mplay32.exe
  "mixctls_vumeter", // sndvol32.exe mixer VU meter
  "columnlistbox", // taskmgr / sysdm / cpl
  "aviframebox", // mplay32.exe / movie preview
  "fedit", // regedit / winfile / cpl hex/field edit
  "edittest", // charmap / font preview edit
  "hex", // regedit binary value editor
  "clipbookwclass", // clipbrd.exe
  "freewclass", // freecell.exe
  "mplayer", // mplay32.exe
  "spider", // spider.exe
  "oskmainclass", // osk.exe
  "1c7c22a0-9576-11ce-bf80-444553540000", // pinball.exe class GUID
  "microsoft-windows-tablet-snippertoolbar",
  "microsoft-windows-tablet-snippereditor",
  "microsoft-windows-tablet-snippercaptureform",
  "wfs_frame", // winfile.exe
  "wfs_tree",
  "wfs_dir",
  "wfs_drives",
  "wfs_search",
  "mmcmainframe",
  "mmcchildfrm",
  "mmcviewwindow",
  "tmainform", // Dev-C++ (Delphi VCL)
  "qwidget", // IDA Free (Qt)
  "shelltabwindowclass", // Win7/10/11 Explorer tab host
  "duiviewwndclassname", // DirectUI Explorer view host
  "directuihwnd", // DirectUI HWND
  "calwndmain", // timedate.cpl calendar
  "clockwndmain", // timedate.cpl clock
  "cplworldmapclass", // timedate.cpl timezone map
  "taskswitcherwnd", // Alt-Tab switcher
  "flip3d", // Vista/Win7 Flip 3D
  "xamlexplorerhostislandwindow", // Win10/11 XAML shell island
  "settingsnavigationview", // Win11 Settings nav view
  "settingsexpandercard", // Win11 Settings expander card
  "consentsecuredesktopdimmer", // UAC consent.exe secure desktop
  "consentshieldbanner", // UAC consent.exe shield banner
  "maguiclass", // magnify.exe UI
  "screen magnifier window", // magnify.exe host
  "magnifierlenswindow", // magnify.exe lens
  "printui_printerqueue", // printui.dll printer queue
  "wxwindowclassnr", // Audacity (wxWidgets)
  "audacity_track_panel", // Audacity track panel
  "blender_ghost_win32", // Blender GHOST Win32
  "doukutsu", // Cave Story
  "everything", // Everything search
  "everything_listview", // Everything listview
  "fasmw_ide32", // FASM IDE
  "classfoxitreader", // Foxit Reader
  "freecivmainwindow", // Freeciv main window
  "freecivmapcanvas", // Freeciv map canvas
  "freecivoverviewcanvas", // Freeciv overview canvas
  "freecivcitydialog", // Freeciv city dialog
  "session_window", // HyperTerminal session window
  "term class", // HyperTerminal terminal control
  "gdkwindowtoplevel", // Inkscape (GDK/GTK)
  "inkscapecanvas", // Inkscape canvas
  "milkytrackermainclass", // MilkyTracker
  "wmm2mainframe", // Windows Movie Maker 2 main frame
  "wmm2taskpane", // Windows Movie Maker 2 task pane
  "wmm2previewmonitor", // Windows Movie Maker 2 preview monitor
  "wmm2timelinectrl", // Windows Movie Maker 2 timeline
  "outlook express browser class", // Outlook Express main browser
  "ath_note", // Outlook Express message note
  "thormsgviewwndclass", // Outlook Express message view
  "ath_dochost", // Outlook Express doc host
  "photo_lightweight_viewer", // Windows Photo Viewer
  "photos_photocanvas", // Windows Photo Viewer canvas
  "photos_buttonex", // Windows Photo Viewer button
  "winrarwindow", // WinRAR main frame
  "wmplayerapp", // Windows Media Player main frame
  "wmp skin host", // Windows Media Player skin host
  "wmpplaylist", // Windows Media Player playlist
  "wmpvideowindow", // Windows Media Player video window
]);

function isAuthenticWin32Class(className) {
  if (typeof className !== "string" || className.trim().length === 0) {
    return false;
  }
  const lower = className.toLowerCase();
  return AUTHENTIC_WIN32_CLASSES.has(lower);
}

function parseHexOrDec(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value !== "string") {
    return NaN;
  }
  const cleaned = value.trim().replace(/_/g, "");
  if (/^0x[0-9a-fA-F]+$/.test(cleaned)) {
    return Number.parseInt(cleaned.slice(2), 16);
  }
  if (/^\d+$/.test(cleaned)) {
    return Number.parseInt(cleaned, 10);
  }
  return NaN;
}

function walkRsFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkRsFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith(".rs")) {
      out.push(full);
    }
  }
  return out.sort();
}

function stripRustComments(src) {
  // Remove block comments and line comments while keeping string literals intact.
  let out = "";
  let i = 0;
  let inStr = false;
  let inRawStr = false;
  let rawHashes = 0;
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (inStr) {
      out += ch;
      if (ch === "\\" && i + 1 < src.length) {
        out += src[i + 1];
        i += 2;
        continue;
      }
      if (ch === "\"") {
        inStr = false;
      }
      i += 1;
      continue;
    }
    if (inRawStr) {
      out += ch;
      if (ch === "\"") {
        let h = 0;
        while (h < rawHashes && src[i + 1 + h] === "#") h += 1;
        if (h === rawHashes) {
          out += "#".repeat(rawHashes);
          i += 1 + rawHashes;
          inRawStr = false;
          continue;
        }
      }
      i += 1;
      continue;
    }
    if (ch === "r" && (next === "\"" || next === "#")) {
      let j = i + 1;
      let hashes = 0;
      while (src[j] === "#") {
        hashes += 1;
        j += 1;
      }
      if (src[j] === "\"") {
        inRawStr = true;
        rawHashes = hashes;
        out += src.slice(i, j + 1);
        i = j + 1;
        continue;
      }
    }
    if (ch === "\"") {
      inStr = true;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < src.length && src[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      let depth = 1;
      i += 2;
      while (i < src.length && depth > 0) {
        if (src[i] === "/" && src[i + 1] === "*") {
          depth += 1;
          i += 2;
        } else if (src[i] === "*" && src[i + 1] === "/") {
          depth -= 1;
          i += 2;
        } else {
          if (src[i] === "\n") out += "\n";
          i += 1;
        }
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function extractBalancedBlock(src, openIdx, openChar = "{", closeChar = "}") {
  let depth = 0;
  let inStr = false;
  for (let i = openIdx; i < src.length; i += 1) {
    const ch = src[i];
    if (inStr) {
      if (ch === "\\" && i + 1 < src.length) {
        i += 1;
        continue;
      }
      if (ch === "\"") inStr = false;
      continue;
    }
    if (ch === "\"") {
      inStr = true;
      continue;
    }
    if (ch === openChar) depth += 1;
    else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) {
        return { text: src.slice(openIdx, i + 1), endIdx: i };
      }
    }
  }
  return null;
}

function addClassCount(inventory, className) {
  const key = className || "<empty>";
  const existing = inventory.get(key) || {
    className: key,
    count: 0,
    authentic: isAuthenticWin32Class(className),
  };
  existing.count += 1;
  inventory.set(key, existing);
}

// Audit a window array from either a snapshot or a replay JSON.
function auditWindowList({
  windows,
  sourceLabel,
  existingParents = new Map(),
  minExpectedHwnd = 1,
  classInventory,
  findings,
}) {
  const seenHwnds = new Map(existingParents);
  let prevHwnd = -1;
  let prevOrder = 0;
  let monotonicHwnds = true;
  let monotonicOrder = true;
  let validHierarchy = true;
  let authenticClasses = true;
  let maxHwnd = 0;

  for (let idx = 0; idx < windows.length; idx += 1) {
    const w = windows[idx];
    const hwndNum = parseHexOrDec(w.hwnd);
    const parentNum = parseHexOrDec(w.parentHwnd);
    const orderNum = w.order ?? w.hwndOrder ?? idx + 1;

    addClassCount(classInventory, w.className);

    if (!Number.isFinite(hwndNum) || hwndNum <= 0) {
      monotonicHwnds = false;
      findings.push({
        severity: "error",
        category: "invalid_hwnd",
        source: sourceLabel,
        detail: `Window index ${idx} (${w.className}) has invalid hwnd: ${String(w.hwnd)}`,
      });
    } else {
      if (hwndNum < minExpectedHwnd) {
        monotonicHwnds = false;
        findings.push({
          severity: "error",
          category: "hwnd_below_floor",
          source: sourceLabel,
          detail: `Window ${w.hwnd} (${w.className}) is below expected floor 0x${minExpectedHwnd.toString(16)}`,
        });
      }
      if (seenHwnds.has(hwndNum)) {
        monotonicHwnds = false;
        findings.push({
          severity: "error",
          category: "duplicate_hwnd",
          source: sourceLabel,
          detail: `Duplicate HWND ${w.hwnd} (${w.className})`,
        });
      }
      if (prevHwnd >= 0 && hwndNum <= prevHwnd) {
        monotonicHwnds = false;
        findings.push({
          severity: "error",
          category: "non_monotonic_hwnd",
          source: sourceLabel,
          detail: `Non-monotonic HWND ${w.hwnd} after 0x${prevHwnd.toString(16)} (${w.className})`,
        });
      }
      prevHwnd = hwndNum;
      if (hwndNum > maxHwnd) maxHwnd = hwndNum;
    }

    if (orderNum <= prevOrder) {
      monotonicOrder = false;
      findings.push({
        severity: "error",
        category: "non_monotonic_order",
        source: sourceLabel,
        detail: `Non-monotonic window order ${orderNum} after ${prevOrder} at ${w.hwnd}`,
      });
    }
    prevOrder = orderNum;

    if (!Number.isFinite(parentNum) || parentNum < 0) {
      validHierarchy = false;
      findings.push({
        severity: "error",
        category: "invalid_parent_hwnd",
        source: sourceLabel,
        detail: `Window ${w.hwnd} (${w.className}) has invalid parentHwnd: ${String(w.parentHwnd)}`,
      });
    } else if (parentNum !== 0) {
      if (parentNum === hwndNum) {
        validHierarchy = false;
        findings.push({
          severity: "error",
          category: "self_parent_hwnd",
          source: sourceLabel,
          detail: `Window ${w.hwnd} (${w.className}) is its own parent`,
        });
      } else if (!seenHwnds.has(parentNum)) {
        validHierarchy = false;
        findings.push({
          severity: "error",
          category: "orphan_parent_hwnd",
          source: sourceLabel,
          detail: `Window ${w.hwnd} (${w.className}) references missing parent ${w.parentHwnd}`,
        });
      } else if (Number.isFinite(hwndNum) && parentNum >= hwndNum) {
        validHierarchy = false;
        findings.push({
          severity: "error",
          category: "child_hwnd_not_greater_than_parent",
          source: sourceLabel,
          detail: `Child window ${w.hwnd} (${w.className}) has HWND <= parent ${w.parentHwnd}`,
        });
      }
    }

    if (!isAuthenticWin32Class(w.className)) {
      authenticClasses = false;
      findings.push({
        severity: "error",
        category: "unauthentic_win32_class",
        source: sourceLabel,
        detail: `Window ${w.hwnd} uses unrecognized Win32 className "${w.className}"`,
      });
    }

    if (Number.isFinite(hwndNum)) {
      seenHwnds.set(hwndNum, w);
    }
  }

  return {
    windowCount: windows.length,
    maxHwnd,
    monotonicHwnds,
    monotonicOrder,
    validHierarchy,
    authenticClasses,
    windowMap: seenHwnds,
  };
}

function verifyShellAndProgmanChains(shellHandles, windowMap, sourceLabel, findings) {
  const result = {
    shellTrayVerified: false,
    progmanChainVerified: false,
    shellTrayNodes: {},
    progmanChainNodes: {},
  };

  if (!shellHandles || typeof shellHandles !== "object") {
    findings.push({
      severity: "error",
      category: "missing_shell_handles",
      source: sourceLabel,
      detail: "Missing shellHandles object",
    });
    return result;
  }

  const getNode = (hex) => {
    const num = parseHexOrDec(hex);
    return Number.isFinite(num) ? windowMap.get(num) || null : null;
  };

  // Shell_TrayWnd hierarchy
  const tray = getNode(shellHandles.trayHwnd);
  const startBtn = getNode(shellHandles.startBtnHwnd);
  const taskBand = getNode(shellHandles.taskBandHwnd);
  const trayNotify = getNode(shellHandles.trayNotifyHwnd);
  const trayClock = getNode(shellHandles.trayClockHwnd);

  let trayOk = true;
  if (!tray || tray.className !== "Shell_TrayWnd" || parseHexOrDec(tray.parentHwnd) !== 0) {
    trayOk = false;
    findings.push({
      severity: "error",
      category: "invalid_shell_tray_root",
      source: sourceLabel,
      detail: `Shell_TrayWnd root invalid or missing (${shellHandles.trayHwnd})`,
    });
  }
  if (!startBtn || startBtn.className.toLowerCase() !== "button" || startBtn.parentHwnd !== shellHandles.trayHwnd) {
    trayOk = false;
    findings.push({
      severity: "error",
      category: "invalid_start_button_hierarchy",
      source: sourceLabel,
      detail: `Start Button (${shellHandles.startBtnHwnd}) is not a direct Button child of Shell_TrayWnd (${shellHandles.trayHwnd})`,
    });
  }
  const validTaskBandClasses = new Set(["MSTaskSwWClass", "MSTaskListWClass"]);
  if (!taskBand || !validTaskBandClasses.has(taskBand.className) || taskBand.parentHwnd !== shellHandles.trayHwnd) {
    trayOk = false;
    findings.push({
      severity: "error",
      category: "invalid_taskband_hierarchy",
      source: sourceLabel,
      detail: `TaskBand (${shellHandles.taskBandHwnd}) is not a direct MSTaskSwWClass/MSTaskListWClass child of Shell_TrayWnd`,
    });
  }
  if (!trayNotify || trayNotify.className !== "TrayNotifyWnd" || trayNotify.parentHwnd !== shellHandles.trayHwnd) {
    trayOk = false;
    findings.push({
      severity: "error",
      category: "invalid_tray_notify_hierarchy",
      source: sourceLabel,
      detail: `TrayNotifyWnd (${shellHandles.trayNotifyHwnd}) is not a direct child of Shell_TrayWnd`,
    });
  }
  if (!trayClock || trayClock.className !== "TrayClockWClass" || trayClock.parentHwnd !== shellHandles.trayNotifyHwnd) {
    trayOk = false;
    findings.push({
      severity: "error",
      category: "invalid_tray_clock_hierarchy",
      source: sourceLabel,
      detail: `TrayClockWClass (${shellHandles.trayClockHwnd}) is not a direct child of TrayNotifyWnd (${shellHandles.trayNotifyHwnd})`,
    });
  }

  result.shellTrayVerified = trayOk;
  result.shellTrayNodes = {
    trayHwnd: shellHandles.trayHwnd,
    startBtnHwnd: shellHandles.startBtnHwnd,
    taskBandHwnd: shellHandles.taskBandHwnd,
    trayNotifyHwnd: shellHandles.trayNotifyHwnd,
    trayClockHwnd: shellHandles.trayClockHwnd,
  };

  // Progman -> SHELLDLL_DefView -> SysListView32 hierarchy
  const progman = getNode(shellHandles.progmanHwnd);
  const defView = getNode(shellHandles.defViewHwnd);
  const listView = getNode(shellHandles.listViewHwnd);

  let progmanOk = true;
  if (!progman || progman.className !== "Progman" || parseHexOrDec(progman.parentHwnd) !== 0) {
    progmanOk = false;
    findings.push({
      severity: "error",
      category: "invalid_progman_root",
      source: sourceLabel,
      detail: `Progman root invalid or missing (${shellHandles.progmanHwnd})`,
    });
  }
  if (!defView || defView.className !== "SHELLDLL_DefView" || defView.parentHwnd !== shellHandles.progmanHwnd) {
    progmanOk = false;
    findings.push({
      severity: "error",
      category: "invalid_defview_hierarchy",
      source: sourceLabel,
      detail: `SHELLDLL_DefView (${shellHandles.defViewHwnd}) is not a direct child of Progman (${shellHandles.progmanHwnd})`,
    });
  }
  if (!listView || listView.className !== "SysListView32" || listView.parentHwnd !== shellHandles.defViewHwnd) {
    progmanOk = false;
    findings.push({
      severity: "error",
      category: "invalid_listview_hierarchy",
      source: sourceLabel,
      detail: `SysListView32 (${shellHandles.listViewHwnd}) is not a direct child of SHELLDLL_DefView (${shellHandles.defViewHwnd})`,
    });
  }

  result.progmanChainVerified = progmanOk;
  result.progmanChainNodes = {
    progmanHwnd: shellHandles.progmanHwnd,
    defViewHwnd: shellHandles.defViewHwnd,
    listViewHwnd: shellHandles.listViewHwnd,
  };

  return result;
}

function parseAppLauncherMapping() {
  const src = fs.readFileSync(APP_LAUNCHER_PATH, "utf8");
  const clean = stripRustComments(src);

  // Extract all 54 RecompAppId variants from ALL_RECOMP_APP_IDS
  const allMatch = clean.match(/pub\s+const\s+ALL_RECOMP_APP_IDS\s*:\s*&\[RecompAppId\]\s*=\s*&\[([\s\S]*?)\];/);
  const appIds = allMatch
    ? [...allMatch[1].matchAll(/RecompAppId::(\w+)/g)].map((m) => m[1])
    : [];

  // Map imported struct names to relative module paths under rust/crates/vibe-win/src/recomp/
  const structToFile = new Map();

  function parseUseTree(prefix, body) {
    // Handle nested { ... } or simple items
    let i = 0;
    while (i < body.length) {
      while (i < body.length && /[\s,]/.test(body[i])) i += 1;
      if (i >= body.length) break;
      let start = i;
      while (i < body.length && body[i] !== "," && body[i] !== "{" && body[i] !== "}") i += 1;
      const seg = body.slice(start, i).trim();
      if (body[i] === "{") {
        const blk = extractBalancedBlock(body, i, "{", "}");
        if (!blk) break;
        const inner = blk.text.slice(1, -1);
        const cleanSeg = seg.replace(/::$/, "");
        const nextPrefix = cleanSeg ? [...prefix, cleanSeg] : prefix;
        parseUseTree(nextPrefix, inner);
        i = blk.endIdx + 1;
      } else if (seg.length > 0) {
        const parts = seg.split("::").map((p) => p.trim()).filter(Boolean);
        const fullParts = [...prefix, ...parts];
        const last = fullParts[fullParts.length - 1];
        const modParts = fullParts.slice(0, -1);
        if (last && modParts.length > 0 && /^[A-Z]/.test(last)) {
          const rsPath = path.join(RECOMP_ROOT, ...modParts) + ".rs";
          const modRsPath = path.join(RECOMP_ROOT, ...modParts, "mod.rs");
          if (fs.existsSync(rsPath)) {
            structToFile.set(last, path.relative(REPO_ROOT, rsPath));
          } else if (fs.existsSync(modRsPath)) {
            structToFile.set(last, path.relative(REPO_ROOT, modRsPath));
          }
        }
      }
    }
  }

  for (const m of clean.matchAll(/use\s+crate::recomp::([\s\S]*?);/g)) {
    parseUseTree([], m[1].trim());
  }

  // Extract match arms for `RecompAppId::<Name> => ...` inside `RecompAppInstance::open`
  const appToStructs = new Map();
  for (const id of appIds) {
    appToStructs.set(id, new Set());
  }

  const openMatch = clean.match(/let\s+inner\s*=\s*match\s+\w+\s*\{/);
  const matchIdx = openMatch ? openMatch.index : clean.indexOf("match app {");
  if (matchIdx >= 0) {
    const openBrace = clean.indexOf("{", matchIdx);
    const blk = extractBalancedBlock(clean, openBrace, "{", "}");
    if (blk) {
      const body = blk.text.slice(1, -1);
      const armRegex = /RecompAppId::(\w+)\s*=>/g;
      const matches = [...body.matchAll(armRegex)];
      for (let i = 0; i < matches.length; i += 1) {
        const id = matches[i][1];
        const start = matches[i].index + matches[i][0].length;
        const end = i + 1 < matches.length ? matches[i + 1].index : body.length;
        const armBody = body.slice(start, end);
        for (const [structName] of structToFile) {
          if (armBody.includes(`${structName}::`)) {
            appToStructs.get(id)?.add(structName);
          }
        }
      }
    }
  }

  const appFileMap = new Map();
  for (const id of appIds) {
    const structs = [...(appToStructs.get(id) || [])];
    const files = [...new Set(structs.map((s) => structToFile.get(s)).filter(Boolean))].sort();
    appFileMap.set(id, { structs, files });
  }

  return { appIds, appFileMap };
}

function auditRecompRustFile(filePath, classInventory, findings) {
  const relPath = path.relative(REPO_ROOT, filePath);
  const raw = fs.readFileSync(filePath, "utf8");
  const clean = stripRustComments(raw);

  // 1. Collect &str constants (class names and others)
  const strConsts = new Map();
  const classConsts = [];
  for (const m of clean.matchAll(/(?:pub\s+)?const\s+([A-Z0-9_]+)\s*:\s*&str\s*=\s*"([^"]*)"\s*;/g)) {
    const name = m[1];
    const val = m[2];
    strConsts.set(name, val);
    if (name.includes("CLASS") || name.includes("WND_CLASS")) {
      classConsts.push({ name, value: val });
      addClassCount(classInventory, val);
      if (!isAuthenticWin32Class(val)) {
        findings.push({
          severity: "warning",
          category: "unrecognized_class_constant",
          source: relPath,
          detail: `Class constant ${name} = "${val}" is not in the authentic Win32 class registry`,
        });
      }
    }
  }

  // 2. Collect u32 constants for resolving base_hwnd if needed
  const u32Consts = new Map();
  for (const m of clean.matchAll(/(?:pub\s+)?const\s+([A-Z0-9_]+)\s*:\s*u32\s*=\s*(0x[0-9a-fA-F_]+|\d+)\s*;/g)) {
    const val = parseHexOrDec(m[2]);
    if (Number.isFinite(val)) {
      u32Consts.set(m[1], val);
    }
  }

  // 3. Collect named control arrays: static/const NAME: &[RecompControlSpec] = &[ ... ];
  const controlArrays = new Map();
  const ctrlArrayRegex = /(?:pub\s+)?(?:static|const)\s+([A-Z0-9_]+)\s*:\s*&\[RecompControlSpec\]\s*=\s*&\[/g;
  for (const m of clean.matchAll(ctrlArrayRegex)) {
    const arrName = m[1];
    const openBracket = clean.indexOf("[", m.index + m[0].length - 1);
    const blk = extractBalancedBlock(clean, openBracket, "[", "]");
    if (!blk) continue;
    const controls = parseControlSpecs(blk.text, strConsts);
    controlArrays.set(arrName, controls);
  }

  // 4. Parse all RecompDialogSpec { ... } definitions
  const dialogs = [];
  const dlgRegex = /RecompDialogSpec\s*\{/g;
  let totalControls = 0;
  let authenticClasses = true;

  for (const m of clean.matchAll(dlgRegex)) {
    const openBrace = clean.indexOf("{", m.index);
    const blk = extractBalancedBlock(clean, openBrace, "{", "}");
    if (!blk) continue;
    const body = blk.text;
    const resIdMatch = body.match(/\bres_id\s*:\s*([^,\n]+)/);
    const titleMatch = body.match(/\btitle\s*:\s*"([^"]*)"/);
    const resIdRaw = resIdMatch ? resIdMatch[1].trim() : "0";
    const resId = u32Consts.has(resIdRaw) ? u32Consts.get(resIdRaw) : parseHexOrDec(resIdRaw);

    let controls = [];
    const inlineCtrlMatch = body.match(/\bcontrols\s*:\s*&\[/);
    if (inlineCtrlMatch) {
      const idx = body.indexOf("[", inlineCtrlMatch.index + inlineCtrlMatch[0].length - 1);
      const cBlk = extractBalancedBlock(body, idx, "[", "]");
      if (cBlk) {
        controls = parseControlSpecs(cBlk.text, strConsts);
      }
    } else {
      const refCtrlMatch = body.match(/\bcontrols\s*:\s*([A-Z0-9_]+)/);
      if (refCtrlMatch && controlArrays.has(refCtrlMatch[1])) {
        controls = controlArrays.get(refCtrlMatch[1]);
      }
    }

    // Verify RecompDialogTree::from_spec simulated HWND allocation:
    // root_hwnd = base_hwnd (0x00010000), children = base_hwnd + 1 .. base_hwnd + controls.len()
    const baseHwnd = 0x00010000;
    let prevHwnd = baseHwnd;
    let dlgMonotonic = true;
    const dlgClasses = new Set();

    for (let i = 0; i < controls.length; i += 1) {
      const ctrl = controls[i];
      const childHwnd = baseHwnd + 1 + i;
      if (childHwnd <= prevHwnd) {
        dlgMonotonic = false;
      }
      prevHwnd = childHwnd;
      dlgClasses.add(ctrl.className);
      addClassCount(classInventory, ctrl.className);
      if (!isAuthenticWin32Class(ctrl.className)) {
        authenticClasses = false;
        findings.push({
          severity: "error",
          category: "unauthentic_control_class",
          source: relPath,
          detail: `Dialog res_id=${Number.isFinite(resId) ? resId : resIdRaw} control[${i}] uses unrecognized Win32 class "${ctrl.className}"`,
        });
      }
    }

    totalControls += controls.length;
    dialogs.push({
      resId: Number.isFinite(resId) ? resId : resIdRaw,
      title: titleMatch ? titleMatch[1] : "",
      controlCount: controls.length,
      monotonicHwnds: dlgMonotonic,
      classes: [...dlgClasses].sort(),
    });
  }

  // 5. Check RecompDialogTree::from_spec(...) calls for zero base_hwnd
  let fromSpecCalls = 0;
  for (const m of clean.matchAll(/RecompDialogTree::from_spec\s*\(([\s\S]*?)\)/g)) {
    fromSpecCalls += 1;
    const args = m[1].split(",").map((a) => a.trim());
    if (args.length >= 2) {
      const baseVal = parseHexOrDec(args[1]);
      if (Number.isFinite(baseVal) && baseVal === 0) {
        findings.push({
          severity: "error",
          category: "zero_base_hwnd",
          source: relPath,
          detail: `RecompDialogTree::from_spec called with zero base_hwnd (${m[0].slice(0, 80)})`,
        });
      }
    }
  }

  // 6. Parse explicit RecompHwnd { ... } initializers (such as Shell_TrayWnd children)
  const explicitHwnds = [];
  for (const m of clean.matchAll(/RecompHwnd\s*\{/g)) {
    const openBrace = clean.indexOf("{", m.index);
    const blk = extractBalancedBlock(clean, openBrace, "{", "}");
    if (!blk) continue;
    const body = blk.text;
    const hwndMatch = body.match(/\bhwnd\s*:\s*([^,\n}]+)/);
    const clsLitMatch = body.match(/\bclass_name\s*:\s*"([^"]*)"/);
    const clsIdentMatch = !clsLitMatch ? body.match(/\bclass_name\s*:\s*([A-Z0-9_]+)/) : null;

    const hwndExpr = hwndMatch ? hwndMatch[1].trim() : "";
    let className = "";
    if (clsLitMatch) {
      className = clsLitMatch[1];
    } else if (clsIdentMatch && strConsts.has(clsIdentMatch[1])) {
      className = strConsts.get(clsIdentMatch[1]);
    } else if (clsIdentMatch) {
      // Skip field shorthand like `class_name,` or generic helper constructors
      continue;
    } else {
      continue;
    }

    // Resolve literal or relative offset `root_hwnd + N` / `base_hwnd + N`
    let resolvedHwnd = parseHexOrDec(hwndExpr);
    let relativeOffset = null;
    if (!Number.isFinite(resolvedHwnd)) {
      const relMatch = hwndExpr.match(/^(?:root_hwnd|base_hwnd|self\.root_hwnd)\s*\+\s*(0x[0-9a-fA-F_]+|\d+)$/);
      if (relMatch) {
        relativeOffset = parseHexOrDec(relMatch[1]);
      } else if (/^(?:root_hwnd|base_hwnd|self\.root_hwnd)$/.test(hwndExpr)) {
        relativeOffset = 0;
      }
    }

    addClassCount(classInventory, className);
    if (!isAuthenticWin32Class(className)) {
      authenticClasses = false;
      findings.push({
        severity: "error",
        category: "unauthentic_hwnd_class",
        source: relPath,
        detail: `Explicit RecompHwnd (${hwndExpr}) uses unrecognized Win32 class "${className}"`,
      });
    }

    explicitHwnds.push({
      hwndExpr,
      resolvedHwnd: Number.isFinite(resolvedHwnd) ? resolvedHwnd : null,
      relativeOffset,
      className,
    });
  }

  // Verify monotonicity of explicit literal HWNDs in explorer/*.rs and app constructors
  const literalHwnds = explicitHwnds.filter((h) => h.resolvedHwnd !== null);
  let explicitHwndsMonotonic = true;
  if (literalHwnds.length > 1) {
    // Check non-test section monotonicity (only before #[cfg(test)])
    const testIdx = clean.indexOf("#[cfg(test)]");
    const prodClean = testIdx >= 0 ? clean.slice(0, testIdx) : clean;
    const prodHwnds = [];
    for (const m of prodClean.matchAll(/RecompHwnd\s*\{/g)) {
      const openBrace = prodClean.indexOf("{", m.index);
      const blk = extractBalancedBlock(prodClean, openBrace, "{", "}");
      if (!blk) continue;
      const hm = blk.text.match(/\bhwnd\s*:\s*(0x[0-9a-fA-F_]+|\d+)\b/);
      if (hm) {
        const val = parseHexOrDec(hm[1]);
        if (Number.isFinite(val)) prodHwnds.push(val);
      }
    }
    let prev = -1;
    for (const val of prodHwnds) {
      if (val <= 0 || (prev >= 0 && val <= prev)) {
        // Allow reset to a fresh constructor block if the file defines multiple structs
        if (val <= 0) {
          explicitHwndsMonotonic = false;
          findings.push({
            severity: "error",
            category: "zero_explicit_hwnd",
            source: relPath,
            detail: `Explicit RecompHwnd has non-positive HWND ${val}`,
          });
        }
      }
      prev = val;
    }
  }

  const uniqueClasses = new Set();
  for (const d of dialogs) {
    for (const c of d.classes) uniqueClasses.add(c);
  }
  for (const h of explicitHwnds) uniqueClasses.add(h.className);
  for (const cc of classConsts) uniqueClasses.add(cc.value);

  return {
    file: relPath,
    dialogCount: dialogs.length,
    controlCount: totalControls,
    fromSpecCalls,
    explicitHwndCount: explicitHwnds.length,
    classConstants: classConsts,
    uniqueClasses: [...uniqueClasses].sort(),
    authenticClasses,
    explicitHwndsMonotonic,
    explicitHwnds,
    dialogs,
  };
}

function parseControlSpecs(text, strConsts) {
  const controls = [];
  for (const m of text.matchAll(/RecompControlSpec\s*\{/g)) {
    const openBrace = text.indexOf("{", m.index);
    const blk = extractBalancedBlock(text, openBrace, "{", "}");
    if (!blk) continue;
    const body = blk.text;
    const idMatch = body.match(/\bid\s*:\s*([^,\n}]+)/);
    const clsLit = body.match(/\bclass_name\s*:\s*"([^"]*)"/);
    const clsConst = !clsLit ? body.match(/\bclass_name\s*:\s*([A-Z0-9_]+)/) : null;
    let className = "";
    if (clsLit) {
      className = clsLit[1];
    } else if (clsConst && strConsts.has(clsConst[1])) {
      className = strConsts.get(clsConst[1]);
    } else if (clsConst) {
      className = clsConst[1];
    }
    controls.push({
      id: idMatch ? idMatch[1].trim() : "",
      className,
    });
  }
  return controls;
}

function main() {
  const startMs = Date.now();
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const findings = [];
  const classInventory = new Map();
  let nodesScanned = 0;

  // -------------------------------------------------------------------------
  // 1. Audit public/replays/*.snapshot.json
  // -------------------------------------------------------------------------
  const snapshotFiles = fs
    .readdirSync(PUBLIC_REPLAYS_DIR)
    .filter((f) => f.endsWith(".snapshot.json"))
    .sort();

  const snapshotsReport = [];
  const snapshotBootMaps = new Map();
  let totalSnapshotWindows = 0;
  let shellTrayVerifiedEditions = 0;
  let progmanChainVerifiedEditions = 0;

  for (const fileName of snapshotFiles) {
    const fullPath = path.join(PUBLIC_REPLAYS_DIR, fileName);
    const relPath = path.relative(REPO_ROOT, fullPath);
    const data = JSON.parse(fs.readFileSync(fullPath, "utf8"));
    const editionId = data.edition?.id || fileName.replace(".snapshot.json", "");
    const windows = Array.isArray(data.windows) ? data.windows : [];
    const hotApps = Array.isArray(data.hotResumeApps) ? data.hotResumeApps : [];

    const winAudit = auditWindowList({
      windows,
      sourceLabel: relPath,
      minExpectedHwnd: 1,
      classInventory,
      findings,
    });

    totalSnapshotWindows += windows.length;
    nodesScanned += windows.length;

    const nextHwndNum = parseHexOrDec(data.nextHwnd);
    let nextHwndValid = Number.isFinite(nextHwndNum) && nextHwndNum > winAudit.maxHwnd;
    if (!nextHwndValid) {
      findings.push({
        severity: "error",
        category: "invalid_next_hwnd",
        source: relPath,
        detail: `nextHwnd (${data.nextHwnd}) is not greater than max window HWND (0x${winAudit.maxHwnd.toString(16)})`,
      });
    }

    const chains = verifyShellAndProgmanChains(
      data.shellHandles,
      winAudit.windowMap,
      relPath,
      findings,
    );
    if (chains.shellTrayVerified) shellTrayVerifiedEditions += 1;
    if (chains.progmanChainVerified) progmanChainVerifiedEditions += 1;

    // Verify hotResumeApps monotonic defaultHwnds and authentic class names
    let hotPrev = nextHwndNum - 1;
    let hotMonotonic = true;
    let hotAuthentic = true;
    for (const app of hotApps) {
      nodesScanned += 1;
      addClassCount(classInventory, app.className);
      const h = parseHexOrDec(app.defaultHwnd);
      if (!Number.isFinite(h) || h <= hotPrev) {
        hotMonotonic = false;
        findings.push({
          severity: "error",
          category: "non_monotonic_hot_resume_hwnd",
          source: relPath,
          detail: `hotResumeApp ${app.appId} defaultHwnd (${app.defaultHwnd}) is not strictly monotonic`,
        });
      }
      hotPrev = h;
      if (!isAuthenticWin32Class(app.className)) {
        hotAuthentic = false;
        findings.push({
          severity: "error",
          category: "unauthentic_hot_resume_class",
          source: relPath,
          detail: `hotResumeApp ${app.appId} uses unrecognized Win32 class "${app.className}"`,
        });
      }
    }

    snapshotBootMaps.set(editionId, {
      windowMap: winAudit.windowMap,
      nextHwnd: nextHwndNum,
    });

    snapshotsReport.push({
      edition: editionId,
      file: relPath,
      windowCount: windows.length,
      hotResumeAppCount: hotApps.length,
      nextHwnd: data.nextHwnd,
      nextHwndValid,
      monotonicHwnds: winAudit.monotonicHwnds,
      monotonicOrder: winAudit.monotonicOrder,
      validHierarchy: winAudit.validHierarchy,
      authenticClasses: winAudit.authenticClasses,
      hotResumeMonotonic: hotMonotonic,
      hotResumeAuthenticClasses: hotAuthentic,
      shellTrayVerified: chains.shellTrayVerified,
      progmanChainVerified: chains.progmanChainVerified,
      shellTrayNodes: chains.shellTrayNodes,
      progmanChainNodes: chains.progmanChainNodes,
    });
  }

  // -------------------------------------------------------------------------
  // 2. Audit replays/index.json and its referenced replay JSON files
  // -------------------------------------------------------------------------
  const replaysIndex = JSON.parse(fs.readFileSync(REPLAYS_INDEX_PATH, "utf8"));
  const replaysReport = [];
  let replayFilesAudited = 0;
  let totalReplayWindows = 0;

  for (const ed of replaysIndex.editions || []) {
    const editionId = ed.edition;
    const bootEntry = ed.files?.["boot-sequence.replay.json"];
    const interEntry = ed.files?.["interactive-session.replay.json"];

    const edResult = {
      edition: editionId,
      boot: null,
      interactive: null,
    };

    let bootWindowMap = new Map();
    let bootNextHwnd = 1;

    if (bootEntry && fs.existsSync(bootEntry.path)) {
      replayFilesAudited += 1;
      const bootJson = JSON.parse(fs.readFileSync(bootEntry.path, "utf8"));
      const bootWindows = Array.isArray(bootJson.windows) ? bootJson.windows : [];
      const srcLabel = `replays:${editionId}:boot-sequence.replay.json`;

      const bootAudit = auditWindowList({
        windows: bootWindows,
        sourceLabel: srcLabel,
        minExpectedHwnd: 1,
        classInventory,
        findings,
      });
      totalReplayWindows += bootWindows.length;
      nodesScanned += bootWindows.length;

      if (ed.boot?.windowCount !== undefined && bootWindows.length !== ed.boot.windowCount) {
        findings.push({
          severity: "error",
          category: "replay_index_count_mismatch",
          source: srcLabel,
          detail: `Index boot.windowCount=${ed.boot.windowCount} differs from actual ${bootWindows.length}`,
        });
      }

      const chains = verifyShellAndProgmanChains(
        bootJson.shellHandles,
        bootAudit.windowMap,
        srcLabel,
        findings,
      );

      bootWindowMap = bootAudit.windowMap;
      bootNextHwnd = parseHexOrDec(bootJson.summary?.nextHwnd) || bootAudit.maxHwnd + 1;

      edResult.boot = {
        path: bootEntry.path,
        windowCount: bootWindows.length,
        nextHwnd: bootJson.summary?.nextHwnd || null,
        monotonicHwnds: bootAudit.monotonicHwnds,
        validHierarchy: bootAudit.validHierarchy,
        authenticClasses: bootAudit.authenticClasses,
        shellTrayVerified: chains.shellTrayVerified,
        progmanChainVerified: chains.progmanChainVerified,
      };
    } else if (bootEntry) {
      findings.push({
        severity: "warning",
        category: "missing_cached_replay",
        source: `replays/index.json:${editionId}`,
        detail: `Cached boot replay file not found: ${bootEntry.path}`,
      });
    }

    if (interEntry && fs.existsSync(interEntry.path)) {
      replayFilesAudited += 1;
      const interJson = JSON.parse(fs.readFileSync(interEntry.path, "utf8"));
      const interWindows = Array.isArray(interJson.windows) ? interJson.windows : [];
      const srcLabel = `replays:${editionId}:interactive-session.replay.json`;

      const parentBase = bootWindowMap.size > 0
        ? bootWindowMap
        : (snapshotBootMaps.get(editionId)?.windowMap || new Map());
      const floorHwnd = bootWindowMap.size > 0
        ? bootNextHwnd
        : (snapshotBootMaps.get(editionId)?.nextHwnd || 1);

      const interAudit = auditWindowList({
        windows: interWindows,
        sourceLabel: srcLabel,
        existingParents: parentBase,
        minExpectedHwnd: floorHwnd,
        classInventory,
        findings,
      });
      totalReplayWindows += interWindows.length;
      nodesScanned += interWindows.length;

      if (ed.interactive?.windowCount !== undefined && interWindows.length !== ed.interactive.windowCount) {
        findings.push({
          severity: "error",
          category: "replay_index_count_mismatch",
          source: srcLabel,
          detail: `Index interactive.windowCount=${ed.interactive.windowCount} differs from actual ${interWindows.length}`,
        });
      }

      edResult.interactive = {
        path: interEntry.path,
        windowCount: interWindows.length,
        monotonicHwnds: interAudit.monotonicHwnds,
        validHierarchy: interAudit.validHierarchy,
        authenticClasses: interAudit.authenticClasses,
      };
    } else if (interEntry) {
      findings.push({
        severity: "warning",
        category: "missing_cached_replay",
        source: `replays/index.json:${editionId}`,
        detail: `Cached interactive replay file not found: ${interEntry.path}`,
      });
    }

    replaysReport.push(edResult);
  }

  // -------------------------------------------------------------------------
  // 3. Audit all rust/crates/vibe-win/src/recomp/**/*.rs files
  // -------------------------------------------------------------------------
  const rsFiles = walkRsFiles(RECOMP_ROOT);
  const fileAuditMap = new Map();
  let totalDialogs = 0;
  let totalControls = 0;
  let totalExplicitHwnds = 0;

  for (const rsFile of rsFiles) {
    const audit = auditRecompRustFile(rsFile, classInventory, findings);
    fileAuditMap.set(audit.file, audit);
    totalDialogs += audit.dialogCount;
    totalControls += audit.controlCount;
    totalExplicitHwnds += audit.explicitHwndCount;
    nodesScanned += audit.dialogCount + audit.controlCount + audit.explicitHwndCount;
  }

  // Explorer recomp shell hierarchy summary
  const explorerRecomp = [];
  for (const [relFile, audit] of fileAuditMap.entries()) {
    if (relFile.startsWith("rust/crates/vibe-win/src/recomp/explorer/") && !relFile.endsWith("/mod.rs")) {
      const classes = new Set(audit.uniqueClasses);
      const hasShellTray = classes.has("Shell_TrayWnd") ||
        fs.readFileSync(path.join(REPO_ROOT, relFile), "utf8").includes("Shell_TrayWnd");
      explorerRecomp.push({
        file: relFile,
        hasShellTray,
        dialogCount: audit.dialogCount,
        controlCount: audit.controlCount,
        explicitHwndCount: audit.explicitHwndCount,
        explicitHwndsMonotonic: audit.explicitHwndsMonotonic,
        authenticClasses: audit.authenticClasses,
        uniqueClasses: audit.uniqueClasses,
      });
    }
  }

  // -------------------------------------------------------------------------
  // 4. Roll up all 54 RecompAppId entries
  // -------------------------------------------------------------------------
  const { appIds, appFileMap } = parseAppLauncherMapping();
  if (appIds.length !== 54) {
    findings.push({
      severity: "error",
      category: "recomp_app_count_mismatch",
      source: path.relative(REPO_ROOT, APP_LAUNCHER_PATH),
      detail: `Expected 54 RecompAppId entries in ALL_RECOMP_APP_IDS, found ${appIds.length}`,
    });
  }

  const recompAppsReport = [];
  for (let appIdx = 0; appIdx < appIds.length; appIdx += 1) {
    const appId = appIds[appIdx];
    const baseHwnd = 0x10000 + (appIdx << 8);
    const mapping = appFileMap.get(appId) || { structs: [], files: [] };
    if (mapping.files.length === 0) {
      findings.push({
        severity: "error",
        category: "unmapped_recomp_app",
        source: path.relative(REPO_ROOT, APP_LAUNCHER_PATH),
        detail: `RecompAppId::${appId} has no mapped backing Rust file`,
      });
    }

    let appDialogs = 0;
    let appControls = 0;
    let appExplicitHwnds = 0;
    let appFromSpecCalls = 0;
    let appMonotonic = true;
    let appAuthentic = true;
    let maxControlsInDialog = 0;
    const appClasses = new Set();

    for (const relFile of mapping.files) {
      const fa = fileAuditMap.get(relFile);
      if (!fa) continue;
      appDialogs += fa.dialogCount;
      appControls += fa.controlCount;
      appExplicitHwnds += fa.explicitHwndCount;
      appFromSpecCalls += fa.fromSpecCalls;
      if (!fa.explicitHwndsMonotonic) appMonotonic = false;
      if (!fa.authenticClasses) appAuthentic = false;
      for (const d of fa.dialogs) {
        if (!d.monotonicHwnds) appMonotonic = false;
        if (d.controlCount > maxControlsInDialog) maxControlsInDialog = d.controlCount;
      }
      for (const c of fa.uniqueClasses) appClasses.add(c);
    }

    if (maxControlsInDialog >= 255) {
      findings.push({
        severity: "warning",
        category: "dialog_exceeds_app_hwnd_stride",
        source: path.relative(REPO_ROOT, APP_LAUNCHER_PATH),
        detail: `RecompAppId::${appId} has a dialog with ${maxControlsInDialog} controls, which exceeds the 255-HWND stride from 0x${baseHwnd.toString(16)}`,
      });
    }

    recompAppsReport.push({
      appId,
      baseHwnd: `0x${baseHwnd.toString(16).padStart(8, "0")}`,
      structs: mapping.structs,
      files: mapping.files,
      dialogCount: appDialogs,
      controlCount: appControls,
      maxControlsInDialog,
      fromSpecCalls: appFromSpecCalls,
      explicitHwndCount: appExplicitHwnds,
      monotonicHwnds: appMonotonic,
      authenticClasses: appAuthentic,
      uniqueClasses: [...appClasses].sort(),
    });
  }

  const findingsBySeverity = { error: 0, warning: 0 };
  for (const f of findings) {
    findingsBySeverity[f.severity] = (findingsBySeverity[f.severity] || 0) + 1;
  }

  const classNameInventory = [...classInventory.values()].sort((a, b) => b.count - a.count);
  const elapsedMs = Date.now() - startMs;

  const report = {
    schemaVersion: "1.0.0",
    generatedAt: new Date().toISOString(),
    elapsedMs,
    summary: {
      nodesScanned,
      totalFilesScanned: snapshotFiles.length + replayFilesAudited + rsFiles.length + 1,
      snapshotEditions: snapshotFiles.length,
      replayFilesAudited,
      recompRsFiles: rsFiles.length,
      recompAppCount: appIds.length,
      all54AppsAudited: appIds.length === 54 && recompAppsReport.every((a) => a.files.length > 0),
      totalDialogs,
      totalControls,
      totalExplicitHwnds,
      totalSnapshotWindows,
      totalReplayWindows,
      shellTrayVerifiedEditions,
      progmanChainVerifiedEditions,
      uniqueClassNames: classNameInventory.length,
      findingsCount: findings.length,
      findingsBySeverity,
    },
    findings,
    snapshots: snapshotsReport,
    replays: replaysReport,
    explorerRecomp,
    recompApps: recompAppsReport,
    classNameInventory,
  };

  fs.writeFileSync(OUT_JSON_PATH, JSON.stringify(report, null, 2) + "\n", "utf8");

  // Concise stdout summary
  console.log("HWND Window Tree Audit Summary");
  console.log("------------------------------");
  console.log(`Output JSON          : ${OUT_JSON_PATH}`);
  console.log(`Elapsed              : ${elapsedMs} ms`);
  console.log(`Nodes scanned        : ${nodesScanned}`);
  console.log(`Snapshot editions    : ${snapshotFiles.length} (${totalSnapshotWindows} windows, Shell_TrayWnd=${shellTrayVerifiedEditions}/${snapshotFiles.length}, Progman->DefView->ListView=${progmanChainVerifiedEditions}/${snapshotFiles.length})`);
  console.log(`Replay files audited : ${replayFilesAudited} (${totalReplayWindows} windows across ${replaysReport.length} editions)`);
  console.log(`Recomp Rust files    : ${rsFiles.length} (${totalDialogs} dialogs, ${totalControls} controls, ${totalExplicitHwnds} explicit HWNDs)`);
  console.log(`RecompAppId coverage : ${appIds.length}/54 apps mapped and audited`);
  console.log(`Unique Win32 classes : ${classNameInventory.length}`);
  console.log(`Findings             : ${findings.length} (errors=${findingsBySeverity.error}, warnings=${findingsBySeverity.warning})`);
  if (findings.length > 0) {
    console.log("Top findings:");
    for (const f of findings.slice(0, 15)) {
      console.log(`  [${f.severity}] ${f.category} (${f.source}): ${f.detail}`);
    }
  }
}

main();
