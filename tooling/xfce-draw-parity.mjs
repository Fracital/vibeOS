#!/usr/bin/env node
// XFCE Draw-Call & Geometry Parity (%) Scorer
// Audits XFCE 4.18 / GTK3 components in src/xfce/, src/vgtk/, and src/dom/
// against upstream draw-call, widget hierarchy, geometry/CSS, input/menu,
// and PORT_STATUS.md tracking invariants.
//
// Usage:
//   node tooling/xfce-draw-parity.mjs [--out /tmp/xfce-parity-scorecard.json] [--component <id>] [--json]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

// Dimension weights (sum = 100)
const WEIGHTS = {
  draw: 25,
  widget: 30,
  geometry: 20,
  input: 15,
  status: 10,
};

// ---------------------------------------------------------------------------
// File system & scanning helpers
// ---------------------------------------------------------------------------

const fileCache = new Map();

function readText(relPath) {
  if (fileCache.has(relPath)) return fileCache.get(relPath);
  const full = path.join(ROOT, relPath);
  if (!fs.existsSync(full)) {
    fileCache.set(relPath, null);
    return null;
  }
  const text = fs.readFileSync(full, 'utf8');
  fileCache.set(relPath, text);
  return text;
}

function exists(relPath) {
  return fs.existsSync(path.join(ROOT, relPath));
}

function listSourceFiles(relDirs, { includeTests = false, extensions = ['.ts', '.css', '.mjs'] } = {}) {
  const results = [];
  const visited = new Set();

  function walk(relDir) {
    const full = path.join(ROOT, relDir);
    if (!fs.existsSync(full)) return;
    const stat = fs.statSync(full);
    if (stat.isFile()) {
      if (!visited.has(relDir)) {
        visited.add(relDir);
        results.push(relDir);
      }
      return;
    }
    for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
      const childRel = path.join(relDir, entry.name);
      if (entry.isDirectory()) {
        if (!includeTests && (entry.name === 'tests' || entry.name === 'fixtures' || entry.name === 'node_modules')) {
          continue;
        }
        walk(childRel);
      } else {
        if (!extensions.some((ext) => entry.name.endsWith(ext))) continue;
        if (!includeTests && (entry.name.includes('.test.') || entry.name.endsWith('.spec.ts'))) continue;
        if (!visited.has(childRel)) {
          visited.add(childRel);
          results.push(childRel);
        }
      }
    }
  }

  for (const d of relDirs) walk(d);
  return results.sort();
}

function scanFiles(files, regex) {
  const hits = [];
  for (const f of files) {
    const text = readText(f);
    if (!text) continue;
    if (regex.test(text)) hits.push(f);
  }
  return hits;
}

function checkAllExist(relPaths) {
  const missing = relPaths.filter((p) => !exists(p));
  return {
    passed: missing.length === 0,
    detail: missing.length === 0 ? `${relPaths.length}/${relPaths.length} files present` : `Missing: ${missing.join(', ')}`,
  };
}

function checkRegexInFiles(files, regex, minFiles = 1, label = '') {
  const hits = scanFiles(files, regex);
  const passed = hits.length >= minFiles;
  return {
    passed,
    detail: passed
      ? `${hits.length} file(s) matched (${hits.slice(0, 2).join(', ')})`
      : `0/${minFiles} files matched${label ? ` for ${label}` : ''}`,
  };
}

function checkNoInventedBranding(files) {
  // Look for user-visible non-XFCE branding in UI strings (labels, titles, textContent, placeholders).
  // Deliberately ignores comments and internal syscall/API identifiers like vibeosProc*.
  const uiStringRe = /(?:textContent|innerText|set_text|set_label|set_title|title\s*:|label\s*:|placeholder\s*:)\s*[=:]?\s*['"`][^'"`]*\b(?:vibeOS|VibeOS|Start Menu)\b[^'"`]*['"`]/;
  const bad = [];
  for (const f of files) {
    if (f.includes('/busybox/') || f.includes('/fastfetch/') || f.includes('/about/')) continue;
    const text = readText(f);
    if (!text) continue;
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s*\/\//.test(line) || /^\s*\*/.test(line)) continue;
      if (uiStringRe.test(line)) {
        bad.push(`${f}:${i + 1}`);
        break;
      }
    }
  }
  return {
    passed: bad.length === 0,
    detail: bad.length === 0 ? 'No non-XFCE branding in UI strings' : `Branding leak in ${bad.slice(0, 3).join(', ')}`,
  };
}

// ---------------------------------------------------------------------------
// PORT_STATUS.md parser (supports checkboxes, markdown tables, narrative notes)
// ---------------------------------------------------------------------------

function sanitizeAscii(str) {
  return String(str)
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2026/g, '...');
}

function parsePortStatus(relPath, options = {}) {
  const text = readText(relPath);
  if (!text) {
    return {
      found: false,
      file: relPath,
      done: 0,
      open: 0,
      excluded: 0,
      pct: 0,
      openItems: [`Missing ${relPath}`],
    };
  }

  const lines = text.split('\n');
  let done = 0;
  let open = 0;
  let excluded = 0;
  const openItems = [];

  // 1. Checkbox items: - [x], - [ ], - [-] / - [~]
  const cbDone = [];
  const cbOpen = [];
  const cbExcl = [];
  for (const line of lines) {
    if (/^\s*[-*]\s*\[[xX]\]/.test(line)) {
      cbDone.push(line.trim());
    } else if (/^\s*[-*]\s*\[\s\]/.test(line)) {
      cbOpen.push(line.trim());
    } else if (/^\s*[-*]\s*\[[-\/~]\]/.test(line)) {
      cbExcl.push(line.trim());
    }
  }

  // 2. Markdown table rows with DONE / not done / BLOCKED / Partial / FAIL
  let tblDone = 0;
  let tblOpen = 0;
  const tblOpenItems = [];
  for (const line of lines) {
    if (!line.startsWith('|')) continue;
    if (/^\|[\s:-]+\|/.test(line)) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length < 2) continue;
    const excludedCell = cells.find((c) =>
      /\((?:out of scope|excluded)\)/i.test(c) || /^EXCLUDED\b/i.test(c)
    );
    const statusCell = cells.find((c) =>
      /^(DONE|done|yes|PASS|translated|Equivalent)\b/i.test(c)
    );
    const openCell = !excludedCell && cells.find((c) =>
      /^(not done|NOT DONE|no|TODO|missing|Partial|open|FAIL|BLOCKED)\b/i.test(c) &&
      !/^no\s+(?:idle\s+|runtime\s+)/i.test(c)
    );
    if (excludedCell) {
      excluded++;
    } else if (openCell) {
      tblOpen++;
      const name = sanitizeAscii(cells[0] || cells[1] || 'item');
      const note = sanitizeAscii(cells[cells.length - 1] || openCell);
      tblOpenItems.push(`${name}: ${sanitizeAscii(openCell)} (${note.slice(0, 72)})`);
    } else if (statusCell) {
      tblDone++;
    }
  }

  // Choose primary structured count mode
  if (options.preferTable && (tblDone + tblOpen > 0)) {
    done = tblDone;
    open = tblOpen;
    openItems.push(...tblOpenItems);
  } else if (cbDone.length + cbOpen.length > 0 && !(options.ignoreLargeUnchecked && cbDone.length === 0 && tblDone + tblOpen > 0)) {
    done = cbDone.length;
    open = cbOpen.length;
    excluded = cbExcl.length;
    for (const row of cbOpen) {
      if (options.skipWrapperRows && /wrapper\//.test(row)) continue;
      const cleaned = row.replace(/^[-*]\s*\[\s\]\s*/, '').slice(0, 90);
      openItems.push(cleaned);
    }
  } else if (tblDone + tblOpen > 0) {
    done = tblDone;
    open = tblOpen;
    openItems.push(...tblOpenItems);
  } else {
    // 3. Narrative status file (e.g. thunar, mousepad, terminal, notifyd)
    // Count milestone/slice/stage headings as verified work, and explicit open/pending/not-equivalent lines as gaps.
    const verifiedRe = /^(?:###\s+(?:Stage|Milestone)|-\s+(?:Translated|Node:\s+\d+\/\d+\s+passed|All\s+\d+|.*slice:))/i;
    const gapRe = /\b(?:remain(?:s)?\s+open|still\s+pending|Not\s+equivalent|browser\s+gate\s+pending|not\s+provided|not\s+yet\s+implemented|Missing:|pixel\s+pair.*not\s+passed|FAIL,)\b/i;

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (verifiedRe.test(trimmed)) done++;
      if (gapRe.test(trimmed)) {
        open++;
        openItems.push(sanitizeAscii(trimmed.replace(/^[-*#]+\s*/, '').slice(0, 96)));
      }
    }
    // Ensure a sensible baseline if file exists with narrative documentation
    if (done === 0 && open === 0) {
      done = 1;
    }
  }

  // Also check explicit "No real-session pixel pair has passed" or "Not equivalent" callouts
  if (/No real-session pixel pair has passed/i.test(text) && !openItems.some((i) => /pixel/i.test(i))) {
    openItems.push('Real-session pixel pair gate not yet passed');
  }

  const total = done + open;
  const pct = total > 0 ? (done / total) * 100 : 0;

  return {
    found: true,
    file: relPath,
    done,
    open,
    excluded,
    pct,
    openItems: openItems.slice(0, 8),
  };
}

// ---------------------------------------------------------------------------
// Component audit definitions (11 XFCE 4.18 / GTK3 components)
// ---------------------------------------------------------------------------

function auditComponents() {
  const components = [];

  // 1. XFCE Panel (xfce4-panel)
  {
    const files = listSourceFiles([
      'src/xfce/panel',
      'src/dom/panelBuiltins.ts',
      'src/dom/panelPlugins.ts',
      'src/dom/panelContextMenu.ts',
      'src/dom/panelDialogs.ts',
      'src/dom/desktop.css',
      'src/dom/panelPlugins.css',
      'src/dom/panelContextMenu.css',
    ]);
    const desktopCss = readText('src/dom/desktop.css') || '';
    const status = parsePortStatus('src/xfce/panel/PORT_STATUS.md', { skipWrapperRows: true });

    components.push({
      id: 'panel',
      name: 'XFCE Panel (xfce4-panel)',
      status,
      checks: {
        draw: [
          {
            name: 'Cairo/vGTK panel surface & itembar rendering',
            ...checkAllExist(['src/xfce/panel/panel-itembar.ts', 'src/xfce/panel/panel-base-window.ts', 'src/xfce/panel/panel-window.ts']),
            hammer: 'Complete panel-itembar / panel-window Cairo allocation & draw-call parity',
          },
          {
            name: 'Panel autohide & strut geometry transitions',
            ...checkAllExist(['src/xfce/panel/panel-autohide.ts']),
            hammer: 'Implement panel autohide animation and strut reservation',
          },
          {
            name: 'Window buttons (tasklist) active/minimized visual states',
            ...checkRegexInFiles(files, /tasklist|vo-task-entry|active|minimized/i, 2),
            hammer: 'Render active/minimized/urgent tasklist button states in panel',
          },
          {
            name: 'Real-session pixel pair verification gate',
            passed: !/No real-session pixel pair has passed/i.test(readText('src/xfce/panel/PORT_STATUS.md') || ''),
            detail: /No real-session pixel pair has passed/i.test(readText('src/xfce/panel/PORT_STATUS.md') || '')
              ? 'PORT_STATUS.md records no real-session pixel pair passed yet'
              : 'Real-session pixel pair verified',
            hammer: 'Pass real-session 1x/2x pixel pair gate for xfce4-panel (src/xfce/panel/PORT_STATUS.md)',
          },
        ],
        widget: [
          {
            name: 'Whisker Menu & Applications Menu plugins present',
            ...checkAllExist(['src/xfce/panel/plugins/whiskermenu/whiskermenu.ts', 'src/xfce/panel/plugins/applicationsmenu']),
            hammer: 'Wire whiskermenu and applicationsmenu plugins in src/xfce/panel/plugins/',
          },
          {
            name: 'Window Buttons (tasklist) & Pager plugins present',
            ...checkAllExist(['src/xfce/panel/plugins/tasklist', 'src/xfce/panel/plugins/pager']),
            hammer: 'Implement tasklist and pager panel plugins',
          },
          {
            name: 'Systray (StatusNotifier) plugin present',
            ...checkAllExist(['src/xfce/panel/plugins/systray']),
            hammer: 'Implement systray StatusNotifier plugin',
          },
          {
            name: 'Clock plugin present',
            ...checkAllExist(['src/xfce/panel/plugins/clock']),
            hammer: 'Implement clock plugin with digital/analog/fuzzy modes',
          },
          {
            name: 'Separator, Launcher, and Action Buttons plugins present',
            ...checkAllExist(['src/xfce/panel/plugins/separator', 'src/xfce/panel/plugins/launcher', 'src/xfce/panel/plugins/actions']),
            hammer: 'Implement separator, launcher, and actions plugins',
          },
          {
            name: 'Panel preferences & Add New Items dialogs',
            ...checkAllExist(['src/xfce/panel/panel-dialogs.view.ts', 'src/xfce/panel/panel-item-dialog.view.ts']),
            hammer: 'Wire panel preferences and add-items dialogs',
          },
        ],
        geometry: [
          {
            name: '26px canonical panel height invariant (.vo-panel)',
            passed: /\.vo-panel\s*\{[^}]*height:\s*26px/s.test(desktopCss),
            detail: /\.vo-panel\s*\{[^}]*height:\s*26px/s.test(desktopCss) ? '.vo-panel height: 26px' : 'Missing 26px .vo-panel height in src/dom/desktop.css',
            hammer: 'Enforce 26px height on .vo-panel in src/dom/desktop.css',
          },
          {
            name: 'Hover and focus-visible states on panel buttons & clock',
            passed: /\.vo-applications:hover/.test(desktopCss) && /\.vo-clock:focus-visible/.test(desktopCss) && /\.vo-task-entry:hover/.test(desktopCss),
            detail: 'Checked .vo-applications:hover, .vo-clock:focus-visible, .vo-task-entry:hover',
            hammer: 'Add missing :hover and :focus-visible rules for panel items',
          },
          {
            name: 'Workspace naming seam (Workspace 0 vs Workspace 1 fallback)',
            passed: !/Workspace naming:.*Browser verification pending/is.test(readText('src/xfce/panel/PORT_STATUS.md') || ''),
            detail: /Workspace naming:.*Browser verification pending/is.test(readText('src/xfce/panel/PORT_STATUS.md') || '')
              ? 'PORT_STATUS.md lists workspace naming integration gap (browser verification pending)'
              : 'Workspace naming verified',
            hammer: 'Verify single-workspace naming projection in panel pager seam (src/xfce/panel/PORT_STATUS.md)',
          },
          {
            name: 'No invented non-XFCE branding in panel UI strings',
            ...checkNoInventedBranding(listSourceFiles(['src/xfce/panel'])),
            hammer: 'Remove non-XFCE UI branding strings from src/xfce/panel/',
          },
        ],
        input: [
          {
            name: 'Panel right-click context menu (Properties, Move, Remove, Panel Prefs)',
            ...checkRegexInFiles(files, /contextmenu|panel-context-menu|Panel Preferences|Add New Items/i, 2),
            hammer: 'Wire complete XFCE panel right-click context menu',
          },
          {
            name: 'Plugin drag/reorder & launcher menu keyboard navigation',
            ...checkRegexInFiles(files, /ArrowDown|ArrowUp|Escape|drag|reorder/i, 3),
            hammer: 'Implement keyboard navigation and plugin reorder in panel',
          },
          {
            name: 'POSIX signal & XSMP session client handling',
            passed: !/`panel_signal_handler` open:/.test(readText('src/xfce/panel/PORT_STATUS.md') || ''),
            detail: /`panel_signal_handler` open:/.test(readText('src/xfce/panel/PORT_STATUS.md') || '')
              ? 'panel_signal_handler / panel_sm_client_* still open in PORT_STATUS.md'
              : 'Signal and session client handlers complete',
            hammer: 'Implement SIGTERM/SIGINT/SIGUSR1 catch disposition and XfceSessionClient for panel',
          },
        ],
      },
    });
  }

  // 2. Whisker Menu (xfce4-whiskermenu-plugin)
  {
    const files = listSourceFiles(['src/xfce/panel/plugins/whiskermenu']);
    const featText = readText('src/xfce/panel/features/whiskermenu.md') || '';
    const panelStatusText = readText('src/xfce/panel/PORT_STATUS.md') || '';
    const whiskerSectionMatch = panelStatusText.match(/##\s+.*whiskermenu[\s\S]*?(?=\n##\s+|$)/i);
    let whiskerDone = 0;
    let whiskerOpen = 0;
    const whiskerOpenItems = [];
    if (whiskerSectionMatch) {
      for (const line of whiskerSectionMatch[0].split('\n')) {
        if (/^\s*-\s*\[[xX]\]/.test(line)) whiskerDone++;
        else if (/^\s*-\s*\[\s\]/.test(line)) {
          whiskerOpen++;
          whiskerOpenItems.push(line.replace(/^\s*-\s*\[\s\]\s*/, '').slice(0, 90));
        }
      }
    }
    // Fallback to counting translated whisker modules if section header differs
    if (whiskerDone + whiskerOpen === 0) {
      whiskerDone = files.length;
      whiskerOpen = 0;
    }
    const status = {
      found: true,
      file: 'src/xfce/panel/features/whiskermenu.md',
      done: whiskerDone,
      open: whiskerOpen,
      excluded: 0,
      pct: whiskerDone + whiskerOpen > 0 ? (whiskerDone / (whiskerDone + whiskerOpen)) * 100 : 100,
      openItems: whiskerOpenItems,
    };

    components.push({
      id: 'whiskermenu',
      name: 'Whisker Menu (whiskermenu-plugin)',
      status,
      checks: {
        draw: [
          {
            name: 'Popup window, launcher list & icon-size renderer',
            ...checkAllExist([
              'src/xfce/panel/plugins/whiskermenu/window.view.ts',
              'src/xfce/panel/plugins/whiskermenu/launcher-view.view.ts',
              'src/xfce/panel/plugins/whiskermenu/icon-size.ts',
            ]),
            hammer: 'Implement Whisker Menu popup window and launcher view drawing',
          },
          {
            name: 'Category & launcher icon sizing presets (16px-64px)',
            ...checkRegexInFiles(files, /icon.?size|Very Small|Smaller|Small|Normal|Large/i, 2),
            hammer: 'Support upstream Whisker Menu icon-size presets',
          },
          {
            name: 'Panel button view (icon/title/both layout)',
            ...checkAllExist(['src/xfce/panel/plugins/whiskermenu/whiskermenu.view.ts', 'src/xfce/panel/plugins/whiskermenu/popup-whiskermenu.ts']),
            hammer: 'Implement Whisker Menu panel button icon+title layout',
          },
        ],
        widget: [
          {
            name: 'Search bar & live query matching (search-page, query, search-action)',
            ...checkAllExist([
              'src/xfce/panel/plugins/whiskermenu/search-page.ts',
              'src/xfce/panel/plugins/whiskermenu/query.ts',
              'src/xfce/panel/plugins/whiskermenu/search-action.ts',
            ]),
            hammer: 'Wire Whisker Menu search bar, query matcher, and search actions',
          },
          {
            name: 'Categories list & Applications page',
            ...checkAllExist([
              'src/xfce/panel/plugins/whiskermenu/category.ts',
              'src/xfce/panel/plugins/whiskermenu/applications-page.ts',
            ]),
            hammer: 'Implement Whisker Menu categories sidebar and applications page',
          },
          {
            name: 'Favorites & Recently Used pages',
            ...checkRegexInFiles(files, /favorites|recent/i, 3),
            hammer: 'Implement Whisker Menu Favorites and Recently Used tabs',
          },
          {
            name: 'Session command buttons (Lock, Switch User, Log Out, Restart, Shut Down)',
            ...checkAllExist(['src/xfce/panel/plugins/whiskermenu/command.ts']),
            hammer: 'Implement Whisker Menu session command buttons',
          },
          {
            name: 'Whisker Menu properties/settings dialog',
            ...checkAllExist(['src/xfce/panel/plugins/whiskermenu/settings-dialog.view.ts', 'src/xfce/panel/plugins/whiskermenu/settings.ts']),
            hammer: 'Implement Whisker Menu settings dialog',
          },
        ],
        geometry: [
          {
            name: 'Resizable popup geometry & position persistence (menu-width/height)',
            ...checkRegexInFiles(files, /menu_width|menuWidth|menu_height|menuHeight|position/i, 2),
            hammer: 'Persist Whisker Menu popup width/height and panel-edge alignment',
          },
          {
            name: 'Hover-switch-category & layout orientation options',
            ...checkRegexInFiles(files, /hover[-_]switch[-_]category|categoryHoverActivate|positionCategoriesAlternate|positionSearchAlternate/i, 2),
            hammer: 'Support hover-switch-category and alternate search/category placement',
          },
          {
            name: 'No invented non-XFCE branding in Whisker Menu UI',
            ...checkNoInventedBranding(files),
            hammer: 'Remove non-XFCE branding from Whisker Menu',
          },
        ],
        input: [
          {
            name: 'Keyboard navigation (Arrow keys, Enter, Escape, type-to-search)',
            ...checkRegexInFiles(files, /ArrowDown|ArrowUp|Escape|Return|Enter|key.?press|GDK_KEY/i, 2),
            hammer: 'Implement full keyboard navigation in Whisker Menu',
          },
          {
            name: 'Launcher context menu (Add to Favorites, Add to Panel/Desktop, Edit Application)',
            ...checkRegexInFiles(files, /Add to Favorites|Remove from Favorites|Add to Desktop|Add to Panel|Edit Application/i, 1),
            hammer: 'Implement launcher right-click context menu in Whisker Menu',
          },
        ],
      },
    });
  }

  // 3. Thunar File Manager
  {
    const files = listSourceFiles(['src/xfce/thunar']);
    const status = parsePortStatus('src/xfce/thunar/PORT_STATUS.md');

    components.push({
      id: 'thunar',
      name: 'Thunar File Manager',
      status,
      checks: {
        draw: [
          {
            name: 'Icon, Compact, and Details view renderers',
            ...checkAllExist([
              'src/xfce/thunar/thunar-icon-view.view.ts',
              'src/xfce/thunar/thunar-compact-view.view.ts',
              'src/xfce/thunar/thunar-details-view.view.ts',
              'src/xfce/thunar/thunar-abstract-icon-view.view.ts',
            ]),
            hammer: 'Complete Icon, Compact, and Details view renderers',
          },
          {
            name: 'Application CSS rules & CSD window styling',
            ...checkAllExist(['src/xfce/thunar/thunar-application-css.ts', 'src/xfce/thunar/thunar-window-csd.ts']),
            hammer: 'Wire Thunar application CSS tokens and window chrome',
          },
          {
            name: 'Thumbnailer & emblem state machine',
            ...checkAllExist(['src/xfce/thunar/thunar-thumbnailer.ts']),
            hammer: 'Connect live thumbnail generator and emblem icon compositor in Thunar',
          },
          {
            name: 'Live thumbnail bitmap & guest metadata persistence',
            passed: !/Guest metadata writer, actual thumbnail path\/generator and icon compositor are not provided/i.test(readText('src/xfce/thunar/PORT_STATUS.md') || ''),
            detail: 'PORT_STATUS.md notes guest metadata writer, thumbnail generator, and icon compositor not yet wired to live adapter',
            hammer: 'Wire guest metadata writer, thumbnail generator, and emblem compositor in Thunar',
          },
        ],
        widget: [
          {
            name: 'Menubar, toolbar, and tabbed notebook window',
            ...checkAllExist([
              'src/xfce/thunar/thunar-window.ts',
              'src/xfce/thunar/thunar-window.view.ts',
              'src/xfce/thunar/thunar-window-tabs.ts',
            ]),
            hammer: 'Complete Thunar menubar, toolbar, and tab strip',
          },
          {
            name: 'Pathbar (location-buttons) and Location Entry with completion',
            ...checkAllExist([
              'src/xfce/thunar/thunar-location-buttons.view.ts',
              'src/xfce/thunar/thunar-location-entry.ts',
              'src/xfce/thunar/thunar-path-entry.view.ts',
              'src/xfce/thunar/thunar-path-completion.view.ts',
            ]),
            hammer: 'Complete Thunar pathbar buttons and path-entry completion',
          },
          {
            name: 'Shortcuts sidebar & tree view model',
            ...checkAllExist([
              'src/xfce/thunar/thunar-shortcuts-model.ts',
              'src/xfce/thunar/thunar-sidepane-layout.ts',
              'src/xfce/thunar/thunar-tree-view-model.ts',
            ]),
            hammer: 'Complete Thunar shortcuts and tree sidepanes',
          },
          {
            name: 'Interactive type-ahead search popup',
            ...checkAllExist(['src/xfce/thunar/thunar-typeahead.ts']),
            hammer: 'Wire interactive type-ahead search popup across all Thunar views',
          },
          {
            name: 'Properties dialog & permissions chooser',
            ...checkAllExist([
              'src/xfce/thunar/thunar-properties-dialog.view.ts',
              'src/xfce/thunar/thunar-permissions-chooser.view.ts',
            ]),
            hammer: 'Complete Thunar properties and permissions dialogs',
          },
          {
            name: 'Bulk Renamer dialog & SBR plugins (case, date, insert, number, remove, replace)',
            ...checkAllExist([
              'src/xfce/thunar/thunar-renamer-dialog.view.ts',
              'src/xfce/thunar/thunar-sbr-case-renamer.ts',
              'src/xfce/thunar/thunar-sbr-date-renamer.ts',
              'src/xfce/thunar/thunar-sbr-insert-renamer.ts',
              'src/xfce/thunar/thunar-sbr-number-renamer.ts',
              'src/xfce/thunar/thunar-sbr-remove-renamer.ts',
              'src/xfce/thunar/thunar-sbr-replace-renamer.ts',
            ]),
            hammer: 'Complete Thunar Bulk Renamer dialog and all 6 SBR plugins',
          },
          {
            name: 'Statusbar & selection summary',
            ...checkRegexInFiles(files, /statusbar|selected|items.*free/i, 2),
            hammer: 'Wire Thunar statusbar selection count and free-space statfs',
          },
        ],
        geometry: [
          {
            name: 'Exact menubar/toolbar/statusbar/entry allocation & row metrics',
            passed: !/Exact menubar\/toolbar\/statusbar\/entry allocation.*still pending/i.test(readText('src/xfce/thunar/PORT_STATUS.md') || ''),
            detail: 'PORT_STATUS.md notes exact menubar/toolbar/statusbar/entry allocation and row/header metrics still pending',
            hammer: 'Match exact GTK3 menubar/toolbar/statusbar/entry and Details row/header metrics in Thunar',
          },
          {
            name: 'Column order model & zoom level sizing',
            ...checkAllExist(['src/xfce/thunar/thunar-column-model.ts']),
            hammer: 'Implement Thunar column model and zoom-level geometry',
          },
          {
            name: 'No invented non-XFCE branding in Thunar UI',
            ...checkNoInventedBranding(files),
            hammer: 'Remove non-XFCE branding from Thunar',
          },
        ],
        input: [
          {
            name: 'Context menus (file/folder/empty-area) & action entries',
            ...checkAllExist(['src/xfce/thunar/thunar-context-menus.ts', 'src/xfce/thunar/thunar-action-entries.ts', 'src/xfce/thunar/thunar-menu.view.ts']),
            hammer: 'Implement Thunar context menus and action entries',
          },
          {
            name: 'Clipboard cut/copy/paste & history navigation shortcuts',
            ...checkAllExist(['src/xfce/thunar/thunar-clipboard-manager.ts', 'src/xfce/thunar/thunar-history.ts']),
            hammer: 'Wire Thunar clipboard manager and Back/Forward/Up shortcuts',
          },
          {
            name: 'Drag-and-drop controller & GAppInfo execution wiring',
            passed: !/Actual drag controller, GAppInfo execution and MIME policy integration pending/i.test(readText('src/xfce/thunar/PORT_STATUS.md') || ''),
            detail: 'PORT_STATUS.md notes drag controller, GAppInfo execution, and MIME policy integration pending',
            hammer: 'Wire live DnD controller, GAppInfo launcher execution, and MIME policy in Thunar',
          },
        ],
      },
    });
  }

  // 4. Xfwm4 Window Chrome & Compositor
  {
    const files = listSourceFiles([
      'src/dom/desktop.ts',
      'src/dom/desktop.css',
      'src/dom/xfwmTheme.ts',
      'src/dom/xfwmTheme.css',
      'src/dom/xfwmCompositor.ts',
      'src/dom/xfwmBehavior.ts',
      'src/dom/xfwmBridge.ts',
      'src/dom/xfwmClientPaint.ts',
      'src/dom/xfwmFrameInput.ts',
      'src/dom/xfwmFullscreen.ts',
      'src/dom/xfwmGeometry.ts',
      'src/dom/xfwmKeyboardGrab.ts',
      'src/dom/xfwmShortcuts.ts',
      'src/dom/windowContextMenu.ts',
      'src/dom/windowContextMenu.css',
      'src/dom/windowMoveResize.ts',
      'src/xfce/xfwm4-settings',
    ]);
    const desktopCss = readText('src/dom/desktop.css') || '';
    const xfwmThemeCss = readText('src/dom/xfwmTheme.css') || '';
    const xfwmThemeTs = readText('src/dom/xfwmTheme.ts') || '';
    const winCtxTs = readText('src/dom/windowContextMenu.ts') || '';
    const status = parsePortStatus('src/xfce/xfwm4-settings/PORT_STATUS.md', { preferTable: true });

    components.push({
      id: 'xfwm4',
      name: 'Xfwm4 Window Chrome & Compositor',
      status,
      checks: {
        draw: [
          {
            name: 'Xfwm4 theme engine & compositor shadows',
            ...checkAllExist(['src/dom/xfwmTheme.ts', 'src/dom/xfwmTheme.css', 'src/dom/xfwmCompositor.ts', 'src/dom/xfwmClientPaint.ts']),
            hammer: 'Complete Xfwm4 theme painter and compositor shadow rendering',
          },
          {
            name: 'Active and inactive window titlebar & border states',
            passed: /\.vo-window\.vo-active\s*>\s*\.vo-titlebar/.test(desktopCss) && /inactive/.test(xfwmThemeCss),
            detail: 'Checked .vo-window.vo-active > .vo-titlebar and inactive frame rules',
            hammer: 'Implement active and inactive titlebar/border states in xfwmTheme.css',
          },
          {
            name: 'Button idle, hover, pressed, and toggled sprite states',
            passed: /close_idle\.png/.test(xfwmThemeTs) && /close_hover\.png/.test(xfwmThemeTs) && /close_press\.png/.test(xfwmThemeTs) && /toggled/.test(xfwmThemeTs),
            detail: 'Checked idle/hover/press/toggled button sprites in src/dom/xfwmTheme.ts',
            hammer: 'Add idle/hover/press/toggled sprites for all Xfwm4 titlebar buttons',
          },
        ],
        widget: [
          {
            name: 'All 6 Xfwm4 titlebar buttons (menu, stick, shade, hide, maximize, close)',
            passed: ['menu', 'stick', 'shade', 'hide', 'maximize', 'close'].every((b) => new RegExp(`'${b}'`).test(xfwmThemeTs)),
            detail: 'Verified O/T/S/H/M/C button_layout mapping in src/dom/xfwmTheme.ts',
            hammer: 'Support all 6 Xfwm4 titlebar buttons (O/T/S/H/M/C)',
          },
          {
            name: 'Borderless & titleless maximize support',
            passed: /borderless_maximize/.test(xfwmThemeTs) && /titleless_maximize/.test(xfwmThemeTs),
            detail: 'Verified borderless_maximize and titleless_maximize xfconf bindings',
            hammer: 'Wire borderless_maximize and titleless_maximize properties',
          },
          {
            name: 'Window shade (Roll Up/Down) & sticky workspace modes',
            passed: /\.vo-shaded/.test(desktopCss) && /vo-sticky/.test(xfwmThemeTs),
            detail: 'Verified .vo-shaded and vo-sticky window states',
            hammer: 'Support shaded and sticky window states',
          },
          {
            name: 'Xfwm4 Settings, Tweaks, and Workspaces dialogs',
            ...checkAllExist([
              'src/xfce/xfwm4-settings/xfwm4-settings.view.ts',
              'src/xfce/xfwm4-settings/tweaks-settings.view.ts',
              'src/xfce/xfwm4-settings/workspace-settings.view.ts',
            ]),
            hammer: 'Complete xfwm4-settings, tweaks, and workspace dialogs',
          },
        ],
        geometry: [
          {
            name: '30px canonical titlebar height invariant (.vo-titlebar)',
            passed: /\.vo-titlebar\s*\{[^}]*height:\s*30px/s.test(desktopCss),
            detail: /\.vo-titlebar\s*\{[^}]*height:\s*30px/s.test(desktopCss) ? '.vo-titlebar height: 30px' : 'Missing 30px .vo-titlebar height in src/dom/desktop.css',
            hammer: 'Enforce 30px canonical titlebar height in src/dom/desktop.css',
          },
          {
            name: '8-direction resize handles & frame border geometry',
            ...checkAllExist(['src/dom/xfwmGeometry.ts', 'src/dom/windowMoveResize.ts', 'src/dom/xfwmFrameInput.ts']),
            hammer: 'Implement 8-edge resize handles and frame border geometry',
          },
          {
            name: 'Fullscreen geometry & panel stacking order',
            ...checkAllExist(['src/dom/xfwmFullscreen.ts']),
            hammer: 'Implement fullscreen geometry and stacking in xfwmFullscreen.ts',
          },
        ],
        input: [
          {
            name: 'Window context menu (Maximize, Move, Resize, Shade, Sticky, Workspaces, Close)',
            passed: /Ma_ximize/.test(winCtxTs) && /_Move/.test(winCtxTs) && /_Resize/.test(winCtxTs) && /Roll Window Up/.test(winCtxTs) && /_Close/.test(winCtxTs),
            detail: 'Verified XFCE window context menu actions and mnemonics in src/dom/windowContextMenu.ts',
            hammer: 'Complete XFCE window context menu entries in src/dom/windowContextMenu.ts',
          },
          {
            name: 'Always on Top / Always Below window menu entries',
            passed: /Always on _Top|Always _Below/i.test(winCtxTs),
            detail: /Always on _Top|Always _Below/i.test(winCtxTs)
              ? 'Always on Top / Always Below present'
              : 'Always on Top / Always Below omitted from src/dom/windowContextMenu.ts',
            hammer: 'Add Always on Top and Always Below stacking toggles to src/dom/windowContextMenu.ts',
          },
          {
            name: 'Xfwm4 keyboard shortcuts & Alt-Tab / keyboard grab',
            ...checkAllExist(['src/dom/xfwmShortcuts.ts', 'src/dom/xfwmKeyboardGrab.ts']),
            hammer: 'Wire xfwm4 keyboard shortcuts and grab handling',
          },
        ],
      },
    });
  }

  // 5. XFCE Terminal (xfce4-terminal + VTE)
  {
    const files = listSourceFiles(['src/xfce/terminal']);
    const status = parsePortStatus('src/xfce/terminal/PORT_STATUS.md');

    components.push({
      id: 'terminal',
      name: 'XFCE Terminal (xfce4-terminal + VTE)',
      status,
      checks: {
        draw: [
          {
            name: 'VTE Cairo cell grid & PangoCairo font renderer',
            ...checkAllExist([
              'src/xfce/terminal/vte/drawing-cairo.ts',
              'src/xfce/terminal/vte/paint.ts',
              'src/xfce/terminal/vte/fonts-pangocairo.ts',
              'src/xfce/terminal/vte/minifont.ts',
            ]),
            hammer: 'Complete VTE Cairo cell grid, PangoCairo font, and box-drawing minifont renderer',
          },
          {
            name: '256-color and 24-bit truecolor palette support',
            ...checkAllExist(['src/xfce/terminal/vte/palette.ts', 'src/xfce/terminal/vte/color-triple.ts']),
            hammer: 'Implement 256-color and truecolor palette in VTE',
          },
          {
            name: 'DECSCUSR cursor shapes (block, ibeam, underline, hollow unfocused)',
            ...checkRegexInFiles(files, /DECSCUSR|cursor_shape|cursorShape|CURSOR_SHAPE_IBEAM|CURSOR_SHAPE_UNDERLINE/i, 3),
            hammer: 'Implement DECSCUSR block/ibeam/underline and unfocused hollow cursor',
          },
          {
            name: 'BiDi & wide/combining Unicode cell rendering',
            ...checkAllExist(['src/xfce/terminal/vte/bidi.ts', 'src/xfce/terminal/vte/unicode-width.ts', 'src/xfce/terminal/vte/vteunistr.ts']),
            hammer: 'Implement BiDi and wide/combining glyph cell rendering',
          },
        ],
        widget: [
          {
            name: 'Window with tabs, menubar, and scrollbar',
            ...checkAllExist([
              'src/xfce/terminal/window.ts',
              'src/xfce/terminal/window.view.ts',
              'src/xfce/terminal/screen.view.ts',
              'src/xfce/terminal/vte/scroll-adjustment.ts',
            ]),
            hammer: 'Complete terminal window tabs, menubar, and scrollbar',
          },
          {
            name: 'Scrollback ring buffer & resize reflow',
            ...checkAllExist(['src/xfce/terminal/vte/ring.ts', 'src/xfce/terminal/vte/ringview.ts', 'src/xfce/terminal/vte/vtestream.ts']),
            hammer: 'Complete VTE scrollback ring and reflow',
          },
          {
            name: 'Find/Search dialog & regex matching',
            ...checkAllExist(['src/xfce/terminal/search-dialog.view.ts', 'src/xfce/terminal/vte/regex.ts']),
            hammer: 'Implement terminal search dialog and regex engine',
          },
          {
            name: 'Preferences dialog & Dropdown terminal mode',
            ...checkAllExist(['src/xfce/terminal/preferences-dialog.view.ts', 'src/xfce/terminal/window-dropdown.view.ts']),
            hammer: 'Complete terminal Preferences dialog and dropdown mode',
          },
        ],
        geometry: [
          {
            name: 'Character cell grid geometry hints (cols x rows)',
            ...checkAllExist(['src/xfce/terminal/screen-geometry.ts', 'src/xfce/terminal/vte/widget-grid.ts']),
            hammer: 'Implement character-cell grid resize geometry hints',
          },
          {
            name: 'Preferences dialog pixel/layout parity (657x715, notebook frame, window-close icon)',
            passed: !/Preferences dialog differs in layout/i.test(readText('src/xfce/terminal/PORT_STATUS.md') || ''),
            detail: 'PORT_STATUS.md records Preferences dialog layout/icon differences (643x701 vs 657x715, missing window-close icon)',
            hammer: 'Fix Terminal Preferences dialog layout (657x715, notebook frame, window-close icon)',
          },
          {
            name: 'No invented non-XFCE branding in Terminal UI',
            ...checkNoInventedBranding(files),
            hammer: 'Remove non-XFCE branding from xfce4-terminal',
          },
        ],
        input: [
          {
            name: 'VTE keymap, PTY signal delivery (Ctrl+C -> 0x03), and mouse reporting',
            ...checkAllExist(['src/xfce/terminal/vte/keymap.ts', 'src/xfce/terminal/vte/pty.ts', 'src/xfce/terminal/vte/mouse.ts']),
            hammer: 'Complete VTE keymap, PTY signal, and mouse reporting',
          },
          {
            name: 'Selection, bracketed paste, and copy/paste clipboard',
            ...checkAllExist(['src/xfce/terminal/vte/selection.ts', 'src/xfce/terminal/vte/pastify.ts']),
            hammer: 'Complete VTE selection and bracketed paste',
          },
        ],
      },
    });
  }

  // 6. Mousepad Text Editor (+ GtkSourceView)
  {
    const files = listSourceFiles(['src/xfce/mousepad']);
    const status = parsePortStatus('src/xfce/mousepad/PORT_STATUS.md');

    components.push({
      id: 'mousepad',
      name: 'Mousepad Text Editor',
      status,
      checks: {
        draw: [
          {
            name: 'GtkSourceView buffer, style scheme & syntax highlighter',
            ...checkAllExist([
              'src/xfce/mousepad/gtksourceview/gtksourcebuffer.ts',
              'src/xfce/mousepad/gtksourceview/gtksourcelanguage.ts',
              'src/xfce/mousepad/gtksourceview/gtksourcestylescheme.ts',
              'src/xfce/mousepad/mousepad-highlight.ts',
            ]),
            hammer: 'Complete GtkSourceView buffer, style scheme, and syntax highlighter',
          },
          {
            name: 'Line numbers gutter & current-line highlight',
            ...checkRegexInFiles(files, /show.?line.?numbers|highlight.?current.?line|gutter/i, 3),
            hammer: 'Render line numbers gutter and current-line highlight in Mousepad',
          },
          {
            name: 'Search match highlight & bracket matching',
            ...checkAllExist(['src/xfce/mousepad/gtksourceview/gtksourcesearchcontext.ts']),
            hammer: 'Wire GtkSourceSearchContext match highlight',
          },
        ],
        widget: [
          {
            name: 'Menubar, toolbar, and tabbed documents',
            ...checkAllExist([
              'src/xfce/mousepad/mousepad-window.ts',
              'src/xfce/mousepad/mousepad-window-bars.view.ts',
              'src/xfce/mousepad/mousepad-document.ts',
            ]),
            hammer: 'Complete Mousepad menubar, toolbar, and document tabs',
          },
          {
            name: 'Search bar & Find/Replace dialog',
            ...checkAllExist([
              'src/xfce/mousepad/mousepad-search-bar.view.ts',
              'src/xfce/mousepad/mousepad-replace-dialog.view.ts',
              'src/xfce/mousepad/mousepad-window-search.view.ts',
            ]),
            hammer: 'Complete Mousepad search bar and replace dialog',
          },
          {
            name: 'Statusbar (line/column, overwrite, encoding, filetype)',
            ...checkAllExist(['src/xfce/mousepad/mousepad-statusbar.view.ts']),
            hammer: 'Wire Mousepad statusbar indicators',
          },
          {
            name: 'Preferences, Encoding, and Save confirmation dialogs',
            ...checkAllExist([
              'src/xfce/mousepad/mousepad-prefs-dialog.view.ts',
              'src/xfce/mousepad/mousepad-encoding-dialog.view.ts',
              'src/xfce/mousepad/mousepad-save-dialog.view.ts',
            ]),
            hammer: 'Complete Mousepad preferences, encoding, and save dialogs',
          },
        ],
        geometry: [
          {
            name: 'Word wrap, tab width, and monospace font metrics',
            ...checkRegexInFiles(files, /word.?wrap|tab.?width|font.?name/i, 3),
            hammer: 'Wire word wrap, tab width, and font preferences in Mousepad',
          },
          {
            name: 'No invented non-XFCE branding in Mousepad UI',
            ...checkNoInventedBranding(files),
            hammer: 'Remove non-XFCE branding from Mousepad',
          },
        ],
        input: [
          {
            name: 'Undo/Redo manager & edit operations (cut/copy/paste/duplicate/indent)',
            ...checkAllExist([
              'src/xfce/mousepad/gtksourceview/gtksourceundomanagerdefault.ts',
              'src/xfce/mousepad/mousepad-edit.ts',
            ]),
            hammer: 'Complete Mousepad undo/redo and edit operations',
          },
          {
            name: 'Keyboard shortcuts (Ctrl+F, Ctrl+H, Ctrl+S, Ctrl+G, Ctrl+W)',
            ...checkRegexInFiles(files, /<Primary>|<Control>|accel|shortcut/i, 3),
            hammer: 'Wire all upstream Mousepad keyboard accelerators',
          },
        ],
      },
    });
  }

  // 7. XFCE Task Manager (xfce4-taskmanager)
  {
    const files = listSourceFiles(['src/xfce/taskmanager']);
    const status = parsePortStatus('src/xfce/taskmanager/PORT_STATUS.md', { preferTable: true });

    components.push({
      id: 'taskmanager',
      name: 'XFCE Task Manager (xfce4-taskmanager)',
      status,
      checks: {
        draw: [
          {
            name: 'CPU & Memory history graph Cairo renderer (process-monitor.ts)',
            ...checkAllExist(['src/xfce/taskmanager/process-monitor.ts']),
            hammer: 'Complete CPU/MEM Cairo graph rendering in process-monitor.ts',
          },
          {
            name: 'Dark-mode luminance inversion & process state colors',
            ...checkRegexInFiles(files, /widgetIsDarkMode|state.?color|starting|changing|stopping/i, 2),
            hammer: 'Support dark-mode graph inversion and process state row colors',
          },
          {
            name: 'Live frame settle rate parity (<400ms settle, 4 frames)',
            passed: !/FAIL,\s*20\s*frames/i.test(readText('src/xfce/taskmanager/PORT_STATUS.md') || ''),
            detail: 'PORT_STATUS.md records native settle FAIL (17-20 frames, 700-1800ms vs 4 frames, 360ms ref)',
            hammer: 'Fix Task Manager render interval/settle latency (src/xfce/taskmanager/PORT_STATUS.md)',
          },
        ],
        widget: [
          {
            name: 'Process tree/list view & sortable columns',
            ...checkAllExist([
              'src/xfce/taskmanager/process-tree-view.ts',
              'src/xfce/taskmanager/process-tree-model.ts',
              'src/xfce/taskmanager/tree-projection.ts',
            ]),
            hammer: 'Complete process tree view and sortable columns',
          },
          {
            name: 'Toolbar icons, filter entry, statusbar & settings dialog',
            ...checkAllExist([
              'src/xfce/taskmanager/toolbar-icons.ts',
              'src/xfce/taskmanager/process-statusbar.ts',
              'src/xfce/taskmanager/settings-dialog.ts',
              'src/xfce/taskmanager/taskmanager.view.ts',
            ]),
            hammer: 'Complete Task Manager toolbar, filter, statusbar, and settings dialog',
          },
          {
            name: 'Linux /proc reader & system CPU/MEM/Swap telemetry',
            ...checkAllExist(['src/xfce/taskmanager/task-manager-linux.ts', 'src/xfce/taskmanager/task-manager.ts']),
            hammer: 'Complete /proc task telemetry reader',
          },
        ],
        geometry: [
          {
            name: 'TreeView header 25px height & right-aligned numeric columns',
            ...checkRegexInFiles(files, /xalign|END|header|column/i, 2),
            hammer: 'Match 25px TreeView header height and right-aligned numeric columns',
          },
          {
            name: 'Scroll position stickiness across periodic refreshes',
            ...checkAllExist(['src/xfce/taskmanager/scroll-stick.ts']),
            hammer: 'Preserve scroll position across tasklist refreshes',
          },
          {
            name: 'No invented non-XFCE branding in Task Manager UI',
            ...checkNoInventedBranding(files),
            hammer: 'Remove non-XFCE branding from Task Manager',
          },
        ],
        input: [
          {
            name: 'Right-click process context menu (Terminate, Kill, Stop, Continue, Priority)',
            ...checkAllExist(['src/xfce/taskmanager/process-actions.ts']),
            hammer: 'Wire right-click process actions menu',
          },
          {
            name: 'Kernel STOP/CONT signal & setpriority (nice) backend support',
            passed: !/`send_signal_to_pid`\s*\|\s*BLOCKED/.test(readText('src/xfce/taskmanager/PORT_STATUS.md') || ''),
            detail: 'PORT_STATUS.md marks send_signal_to_pid (STOP/CONT) and set_priority_to_pid as BLOCKED (np2)',
            hammer: 'Implement kernel STOP/CONT and setpriority(2) support for Task Manager',
          },
        ],
      },
    });
  }

  // 8. XFCE Appfinder (xfce4-appfinder)
  {
    const files = listSourceFiles(['src/xfce/appfinder']);
    const status = parsePortStatus('src/xfce/appfinder/PORT_STATUS.md', { preferTable: true });

    components.push({
      id: 'appfinder',
      name: 'Application Finder (xfce4-appfinder)',
      status,
      checks: {
        draw: [
          {
            name: 'Appfinder window & icon/row rendering',
            ...checkAllExist(['src/xfce/appfinder/appfinder.view.ts', 'src/xfce/appfinder/appfinder-window-ui.ts']),
            hammer: 'Complete Appfinder window and launcher row rendering',
          },
          {
            name: 'Entry icon state/focus & single-paragraph markup rendering',
            ...checkRegexInFiles(files, /markup|icon|entry/i, 3),
            hammer: 'Match GTK3 entry icon and Pango markup row layout',
          },
        ],
        widget: [
          {
            name: 'Collapsed (xfrun4) and Expanded mode toggle',
            ...checkRegexInFiles(files, /collapsed|expanded/i, 3),
            hammer: 'Support collapsed and expanded Appfinder modes',
          },
          {
            name: 'Category sidebar model & filtering',
            ...checkAllExist(['src/xfce/appfinder/appfinder-category-model.ts', 'src/xfce/appfinder/appfinder-model.ts']),
            hammer: 'Wire Appfinder category model and filter',
          },
          {
            name: 'Launcher list model, custom regex actions & preferences dialog',
            ...checkAllExist([
              'src/xfce/appfinder/appfinder-row-model.ts',
              'src/xfce/appfinder/appfinder-actions.ts',
              'src/xfce/appfinder/appfinder-preferences.view.ts',
            ]),
            hammer: 'Complete Appfinder row model, custom actions, and preferences dialog',
          },
        ],
        geometry: [
          {
            name: 'Window geometry persistence & paned divider position',
            ...checkRegexInFiles(files, /last.?window.?width|last.?window.?height|paned.?position/i, 2),
            hammer: 'Persist Appfinder window dimensions and paned divider position',
          },
          {
            name: 'No invented non-XFCE branding in Appfinder UI',
            ...checkNoInventedBranding(files),
            hammer: 'Remove non-XFCE branding from Appfinder',
          },
        ],
        input: [
          {
            name: 'Keyboard navigation (Up/Down/Enter/Escape/Tab) & entry completion',
            ...checkRegexInFiles(files, /ArrowDown|ArrowUp|Escape|Return|completion/i, 2),
            hammer: 'Complete keyboard navigation and inline entry completion in Appfinder',
          },
          {
            name: 'Launcher context menu (Execute, Edit, Hide, Bookmark)',
            ...checkRegexInFiles(files, /bookmark|context|menu|Execute|Hide/i, 2),
            hammer: 'Wire launcher context menu (Bookmark/Edit/Hide) in Appfinder',
          },
        ],
      },
    });
  }

  // 9. Xfdesktop (Desktop Icons & Backdrop)
  {
    const files = listSourceFiles([
      'src/xfce/xfdesktop',
      'src/xfce/xfdesktop-settings',
      'src/dom/desktopIcons.ts',
      'src/dom/desktopIcons.css',
      'src/dom/desktopContextMenu.ts',
    ]);
    const status = parsePortStatus('src/xfce/xfdesktop/PORT_STATUS.md', { preferTable: true });

    components.push({
      id: 'xfdesktop',
      name: 'Xfdesktop (Icons & Backdrop)',
      status,
      checks: {
        draw: [
          {
            name: 'Icon rasterizer, label geometry & cell renderer',
            ...checkAllExist([
              'src/xfce/xfdesktop/icon-raster.ts',
              'src/xfce/xfdesktop/icon-label-geometry.ts',
              'src/xfce/xfdesktop/xfdesktop-cell-renderer-icon-label.ts',
            ]),
            hammer: 'Complete xfdesktop icon rasterizer and label geometry',
          },
          {
            name: 'Backdrop renderer (centered, tiled, stretched, scaled, zoomed, spanned)',
            ...checkAllExist([
              'src/xfce/xfdesktop/backdrop/xfdesktop-backdrop-renderer.ts',
              'src/xfce/xfdesktop/backdrop/xfdesktop-backdrop-manager.ts',
              'src/xfce/xfdesktop/backdrop/xfdesktop-backdrop-cycler.ts',
            ]),
            hammer: 'Complete xfdesktop backdrop renderer and cycler',
          },
          {
            name: 'Rubberband selection & active/selected icon outline rendering',
            ...checkAllExist(['src/xfce/xfdesktop/icon-selection.ts']),
            hammer: 'Render rubberband box and selected icon outlines in xfdesktop',
          },
        ],
        widget: [
          {
            name: 'Desktop icon view & YAML icon position persistence',
            ...checkAllExist([
              'src/xfce/xfdesktop/xfdesktop-icon-view.view.ts',
              'src/xfce/xfdesktop/icon-positions.ts',
              'src/xfce/xfdesktop/icon-position-yaml.ts',
            ]),
            hammer: 'Complete desktop icon grid and YAML position store',
          },
          {
            name: 'File icons (Home, Filesystem, Trash, Regular) & Window icon manager',
            ...checkAllExist([
              'src/xfce/xfdesktop/file-icons/xfdesktop-special-file-icon.ts',
              'src/xfce/xfdesktop/file-icons/xfdesktop-regular-file-icon.ts',
              'src/xfce/xfdesktop/xfdesktop-window-icon-manager.ts',
            ]),
            hammer: 'Complete special/regular file icons and window icons',
          },
          {
            name: 'Wallpaper & Desktop Settings dialog (xfdesktop-settings)',
            ...checkAllExist(['src/xfce/xfdesktop-settings/PORT_STATUS.md']),
            hammer: 'Complete xfdesktop-settings wallpaper/menus/icons dialog',
          },
        ],
        geometry: [
          {
            name: 'Grid cell sizing, icon spacing & multi-line label wrapping',
            ...checkRegexInFiles(files, /cell.?size|text.?width|label.?width|grid/i, 3),
            hammer: 'Match xfdesktop icon grid cell sizing and label wrapping',
          },
          {
            name: 'Two-stage thumbnail scaling & symbolic icon compositing',
            passed: !/exact thumbnail two-stage scaling, symbolic icons.*still open/i.test(readText('src/xfce/xfdesktop/PORT_STATUS.md') || ''),
            detail: 'PORT_STATUS.md notes two-stage thumbnail scaling, symbolic icons, and browser composite parity still open',
            hammer: 'Finish two-stage thumbnail scaling and symbolic icon compositing in xfdesktop',
          },
          {
            name: 'No invented non-XFCE branding in Xfdesktop UI',
            ...checkNoInventedBranding(listSourceFiles(['src/xfce/xfdesktop', 'src/xfce/xfdesktop-settings'])),
            hammer: 'Remove non-XFCE branding from xfdesktop',
          },
        ],
        input: [
          {
            name: 'Desktop right-click context menu & Windowlist middle-click menu',
            ...checkAllExist([
              'src/xfce/xfdesktop/xfdesktop-file-icon-manager-menu.ts',
              'src/xfce/xfdesktop/menu.ts',
              'src/xfce/xfdesktop/windowlist.ts',
            ]),
            hammer: 'Complete desktop right-click and windowlist menus',
          },
          {
            name: 'Drag-and-drop & keyboard shortcut handling',
            ...checkAllExist([
              'src/xfce/xfdesktop/file-icons/drop-action.ts',
              'src/xfce/xfdesktop/common/xfdesktop-keyboard-shortcuts.ts',
            ]),
            hammer: 'Complete xfdesktop DnD and keyboard shortcuts',
          },
        ],
      },
    });
  }

  // 10. Notifyd (xfce4-notifyd)
  {
    const files = listSourceFiles(['src/xfce/notifyd']);
    const status = parsePortStatus('src/xfce/notifyd/STATUS.md');

    components.push({
      id: 'notifyd',
      name: 'Notification Daemon (xfce4-notifyd)',
      status,
      checks: {
        draw: [
          {
            name: 'Notification toast window & theme CSS engine',
            ...checkAllExist(['src/xfce/notifyd/xfce-notify-window.ts', 'src/xfce/notifyd/notifyd-theme.ts', 'src/xfce/notifyd/notifyd.view.ts']),
            hammer: 'Complete notifyd toast window and theme engine',
          },
          {
            name: 'Settings dialog 4-page pixel parity (General, Appearance, Applications, Log)',
            passed: !/\| General \|\s*93869/.test(readText('src/xfce/notifyd/STATUS.md') || ''),
            detail: 'STATUS.md records residual pixel diffs on General/Appearance/Applications/Log settings pages',
            hammer: 'Close residual label/combo pixel diffs on xfce4-notifyd-config pages',
          },
        ],
        widget: [
          {
            name: 'Icon, summary, body, and action buttons on toast',
            ...checkRegexInFiles(files, /summary|body|action|icon/i, 4),
            hammer: 'Render icon, summary, body, and action buttons on notifyd toast',
          },
          {
            name: 'Auto-dismiss expire timeout & Do Not Disturb mode',
            ...checkRegexInFiles(files, /expire.?timeout|do.?not.?disturb|setTimeout/i, 3),
            hammer: 'Wire auto-dismiss timeout and Do Not Disturb mode',
          },
          {
            name: 'Notification log (SQLite/IDB), sound & notify-send CLI',
            ...checkAllExist([
              'src/xfce/notifyd/xfce-notify-log.ts',
              'src/xfce/notifyd/sqlite-log.ts',
              'src/xfce/notifyd/notifyd-sound.ts',
              'src/xfce/notifyd/notify-send.ts',
            ]),
            hammer: 'Complete notifyd SQLite log, sound playback, and notify-send CLI',
          },
          {
            name: 'Config dialog (xfce4-notifyd-config)',
            ...checkAllExist(['src/xfce/notifyd/config/config.view.ts', 'src/xfce/notifyd/config/model.ts']),
            hammer: 'Complete xfce4-notifyd-config dialog',
          },
        ],
        geometry: [
          {
            name: 'Toast corner positioning & 16px workarea spacing invariant',
            ...checkRegexInFiles(files, /workarea|notify.?location|16|corner|top.?right|bottom.?right/i, 3),
            hammer: 'Enforce 16px workarea inset and corner placement on notifyd toasts',
          },
          {
            name: 'No invented non-XFCE branding in Notifyd UI',
            ...checkNoInventedBranding(files),
            hammer: 'Remove non-XFCE branding from notifyd',
          },
        ],
        input: [
          {
            name: 'Action button click -> ActionInvoked D-Bus signal & dismiss',
            ...checkRegexInFiles(files, /ActionInvoked|NotificationClosed|dismiss|click/i, 3),
            hammer: 'Wire ActionInvoked and NotificationClosed signals on toast click',
          },
          {
            name: 'Hyperlink activation via platform launcher',
            ...checkRegexInFiles(files, /activate.?link|open.?uri|launcher/i, 1),
            hammer: 'Route toast body links through platform launcher',
          },
        ],
      },
    });
  }

  // 11. vGTK3 Shared Chrome & Cairo Rasterizer
  {
    const files = listSourceFiles(['src/vgtk']);
    const status = parsePortStatus('src/vgtk/PORT_STATUS.md', { preferTable: true, ignoreLargeUnchecked: true });

    components.push({
      id: 'vgtk',
      name: 'vGTK3 Shared Chrome & Cairo',
      status,
      checks: {
        draw: [
          {
            name: 'Cairo/Pixman TS rasterizer & combine32 operators',
            ...checkAllExist([
              'src/vgtk/theme/cairo/PORT_STATUS.md',
              'src/vgtk/theme/cairoRasterizer.ts',
              'src/vgtk/theme/cairoRasterizerTs.ts',
              'src/vgtk/theme/pixops.ts',
            ]),
            hammer: 'Complete Cairo/Pixman TS rasterizer',
          },
          {
            name: 'Button, Menubar, Popup, Entry, Scrollbar & OutsetShadow painters',
            ...checkAllExist([
              'src/vgtk/theme/gtkButtonPaint.ts',
              'src/vgtk/theme/menubarPaint.ts',
              'src/vgtk/theme/gtkPopupPaint.ts',
              'src/vgtk/theme/entryBorderPaint.ts',
              'src/vgtk/theme/scrollbarPaint.ts',
              'src/vgtk/theme/gtkOutsetShadow.ts',
            ]),
            hammer: 'Complete GTK3 widget Cairo painters in src/vgtk/theme/',
          },
          {
            name: 'Pango/HarfBuzz/FreeType/FriBidi text stack',
            ...checkAllExist([
              'src/vgtk/theme/pango',
              'src/vgtk/theme/harfbuzz',
              'src/vgtk/theme/freetype',
              'src/vgtk/theme/fribidi',
              'src/vgtk/theme/paintText.ts',
            ]),
            hammer: 'Complete Pango/HarfBuzz/FreeType/FriBidi text rasterizer',
          },
        ],
        widget: [
          {
            name: 'Menus, MenuBar, Popups & Accelerators',
            ...checkAllExist([
              'src/vgtk/widgets/menu.ts',
              'src/vgtk/widgets/menuBar.ts',
              'src/vgtk/widgets/accelLabel.ts',
              'src/vgtk/widgets/gtkAccelerator.ts',
            ]),
            hammer: 'Complete vGTK3 menu, menubar, and accelerator widgets',
          },
          {
            name: 'Scrollbars & OverlayScrollbars & ScrolledWindow',
            ...checkAllExist([
              'src/vgtk/widgets/scrollbar.ts',
              'src/vgtk/widgets/overlayScrollbar.ts',
              'src/vgtk/widgets/scrolledWindow.ts',
            ]),
            hammer: 'Complete vGTK3 scrollbar and overlay scrollbar widgets',
          },
          {
            name: 'Dialogs (About, FileChooser, ColorChooser, DialogInset)',
            ...checkAllExist([
              'src/vgtk/widgets/aboutDialog.ts',
              'src/vgtk/widgets/chooser.ts',
              'src/vgtk/widgets/colorChooser.ts',
              'src/vgtk/widgets/dialogInset.ts',
            ]),
            hammer: 'Complete vGTK3 standard dialogs',
          },
          {
            name: 'GtkCssProvider runtime user CSS support',
            passed: !/vgtk has no GtkCssProvider/i.test(readText('src/xfce/panel/PORT_STATUS.md') || ''),
            detail: 'panel/PORT_STATUS.md notes vgtk lacks GtkCssProvider for user gtk.css loading',
            hammer: 'Implement GtkCssProvider in src/vgtk/theme/ for user/plugin gtk.css rules',
          },
          {
            name: 'GtkFileChooserDialog shortcut folders API (add_shortcut_folder)',
            passed: !/GtkFileChooserDialog has no add_shortcut_folder/i.test(readText('src/xfce/panel/PORT_STATUS.md') || ''),
            detail: 'panel/PORT_STATUS.md notes vgtk GtkFileChooserDialog lacks add_shortcut_folder',
            hammer: 'Add add_shortcut_folder support to src/vgtk/widgets/chooser.ts',
          },
        ],
        geometry: [
          {
            name: 'Size requisition, integer alignment & cell area allocation',
            ...checkAllExist([
              'src/vgtk/sizeRequest.ts',
              'src/vgtk/widgets/requisition.ts',
              'src/vgtk/widgets/integerAlignment.ts',
              'src/vgtk/widgets/cellAreaAllocation.ts',
            ]),
            hammer: 'Complete GTK3 size requisition and integer allocation',
          },
          {
            name: 'Theme icon resolution & live theme engine',
            ...checkAllExist([
              'src/vgtk/theme/engine.ts',
              'src/vgtk/theme/guestTheme.ts',
              'src/vgtk/theme/liveTheme.ts',
              'src/vgtk/widgets/iconLayout.ts',
            ]),
            hammer: 'Complete GTK3 icon theme resolution and live theme engine',
          },
          {
            name: 'Tooltip & focus-ring visual styling',
            ...checkRegexInFiles(files, /tooltip|focus.?ring|has_focus|isFocus/i, 4),
            hammer: 'Implement tooltip windows and GTK3 focus-ring rendering',
          },
        ],
        input: [
          {
            name: 'Input grabs, mnemonics, and drag-and-drop',
            ...checkAllExist([
              'src/vgtk/widgets/inputGrab.ts',
              'src/vgtk/widgets/mnemonic.ts',
              'src/vgtk/widgets/drag.ts',
            ]),
            hammer: 'Complete vGTK3 input grab, mnemonic, and DnD subsystems',
          },
          {
            name: 'Text/Entry caret, selection, and EntryCompletion keyboard nav',
            ...checkAllExist([
              'src/vgtk/widgets/entryCaret.ts',
              'src/vgtk/widgets/textViewCaret.ts',
              'src/vgtk/widgets/entryCompletion.ts',
            ]),
            hammer: 'Complete entry/textview caret and EntryCompletion inline keyboard nav',
          },
        ],
      },
    });
  }

  return components;
}

// ---------------------------------------------------------------------------
// Scoring & formatting
// ---------------------------------------------------------------------------

function scoreDimension(checks) {
  if (!checks || checks.length === 0) return { pct: 100, passed: 0, total: 0, failed: [] };
  const passed = checks.filter((c) => c.passed).length;
  const failed = checks.filter((c) => !c.passed);
  return {
    pct: (passed / checks.length) * 100,
    passed,
    total: checks.length,
    failed,
  };
}

function evaluateAll(filterId) {
  const raw = auditComponents();
  const list = filterId ? raw.filter((c) => c.id === filterId) : raw;

  const scored = list.map((comp) => {
    const draw = scoreDimension(comp.checks.draw);
    const widget = scoreDimension(comp.checks.widget);
    const geometry = scoreDimension(comp.checks.geometry);
    const input = scoreDimension(comp.checks.input);
    const statusPct = comp.status.found ? comp.status.pct : 0;

    const overall =
      (draw.pct * WEIGHTS.draw +
        widget.pct * WEIGHTS.widget +
        geometry.pct * WEIGHTS.geometry +
        input.pct * WEIGHTS.input +
        statusPct * WEIGHTS.status) /
      100;

    const totalPassed = draw.passed + widget.passed + geometry.passed + input.passed;
    const totalChecks = draw.total + widget.total + geometry.total + input.total;

    const hammers = [];
    for (const dim of [
      ['DRAW', draw],
      ['WIDGET', widget],
      ['GEOM', geometry],
      ['INPUT', input],
    ]) {
      for (const fail of dim[1].failed) {
        hammers.push({
          category: dim[0],
          item: fail.hammer || fail.name,
          detail: fail.detail,
        });
      }
    }
    if (statusPct < 100 && comp.status.openItems.length > 0) {
      for (const oi of comp.status.openItems.slice(0, 3)) {
        hammers.push({
          category: 'STATUS',
          item: oi,
          detail: comp.status.file,
        });
      }
    }

    return {
      id: comp.id,
      name: comp.name,
      overall: Number(overall.toFixed(1)),
      dimensions: {
        draw: Number(draw.pct.toFixed(1)),
        widget: Number(widget.pct.toFixed(1)),
        geometry: Number(geometry.pct.toFixed(1)),
        input: Number(input.pct.toFixed(1)),
        status: Number(statusPct.toFixed(1)),
      },
      checks: {
        passed: totalPassed,
        total: totalChecks,
      },
      portStatus: {
        file: comp.status.file,
        done: comp.status.done,
        open: comp.status.open,
        excluded: comp.status.excluded,
      },
      hammers,
    };
  });

  const overallPct =
    scored.length > 0
      ? Number((scored.reduce((acc, c) => acc + c.overall, 0) / scored.length).toFixed(1))
      : 0;

  return {
    generatedAt: new Date().toISOString(),
    weights: WEIGHTS,
    overallParityPct: overallPct,
    componentsCount: scored.length,
    components: scored,
  };
}

function padRight(str, len) {
  return String(str).padEnd(len, ' ');
}

function padLeft(str, len) {
  return String(str).padStart(len, ' ');
}

function formatTable(report) {
  const lines = [];
  lines.push('====================================================================================================');
  lines.push('  XFCE 4.18 / GTK3 DRAW-CALL & GEOMETRY PARITY SCORECARD');
  lines.push(`  Weights: Draw ${WEIGHTS.draw}% | Widget ${WEIGHTS.widget}% | Geom/CSS ${WEIGHTS.geometry}% | Input ${WEIGHTS.input}% | PORT_STATUS ${WEIGHTS.status}%`);
  lines.push('====================================================================================================');
  lines.push(
    `${padRight('Component', 38)} ${padLeft('Draw%', 6)} ${padLeft('Widg%', 6)} ${padLeft('Geom%', 6)} ${padLeft('Inpt%', 6)} ${padLeft('Stat%', 6)} ${padLeft('Checks', 7)} ${padLeft('TOTAL', 7)}`
  );
  lines.push('----------------------------------------------------------------------------------------------------');

  for (const c of report.components) {
    lines.push(
      `${padRight(c.name, 38)} ` +
      `${padLeft(c.dimensions.draw.toFixed(1), 6)} ` +
      `${padLeft(c.dimensions.widget.toFixed(1), 6)} ` +
      `${padLeft(c.dimensions.geometry.toFixed(1), 6)} ` +
      `${padLeft(c.dimensions.input.toFixed(1), 6)} ` +
      `${padLeft(c.dimensions.status.toFixed(1), 6)} ` +
      `${padLeft(`${c.checks.passed}/${c.checks.total}`, 7)} ` +
      `${padLeft(`${c.overall.toFixed(1)}%`, 7)}`
    );
  }

  lines.push('----------------------------------------------------------------------------------------------------');
  const sumPassed = report.components.reduce((a, c) => a + c.checks.passed, 0);
  const sumTotal = report.components.reduce((a, c) => a + c.checks.total, 0);
  lines.push(
    `${padRight('OVERALL XFCE PARITY SCORE', 38)} ` +
    `${padLeft('', 6)} ${padLeft('', 6)} ${padLeft('', 6)} ${padLeft('', 6)} ${padLeft('', 6)} ` +
    `${padLeft(`${sumPassed}/${sumTotal}`, 7)} ` +
    `${padLeft(`${report.overallParityPct.toFixed(1)}%`, 7)}`
  );
  lines.push('====================================================================================================');

  const below100 = report.components.filter((c) => c.overall < 100).sort((a, b) => a.overall - b.overall);
  if (below100.length > 0) {
    lines.push('');
    lines.push('TOP ACTIONABLE HAMMER ITEMS (components < 100.0%, lowest score first):');
    lines.push('----------------------------------------------------------------------------------------------------');
    for (const c of below100) {
      lines.push(`[${c.overall.toFixed(1)}%] ${c.name} (${c.portStatus.done} done, ${c.portStatus.open} open in ${c.portStatus.file})`);
      for (const h of c.hammers.slice(0, 4)) {
        lines.push(`  - [${h.category}] ${h.item}`);
      }
    }
  }

  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// CLI entry
// ---------------------------------------------------------------------------

const args = process.argv.slice(2);
let outPath = '/tmp/xfce-parity-scorecard.json';
let filterId = null;
let printJson = false;

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--out' && args[i + 1]) {
    outPath = args[++i];
  } else if (args[i] === '--component' && args[i + 1]) {
    filterId = args[++i];
  } else if (args[i] === '--json') {
    printJson = true;
  }
}

const report = evaluateAll(filterId);

if (outPath) {
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
}

if (printJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(formatTable(report));
  console.log(`\nJSON scorecard written to: ${outPath}`);
}
