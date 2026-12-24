#!/usr/bin/env node
// Parse RobloxStudioRibbon.xml into machine-readable JSON and Markdown inventory.
// Usage: /home/dev/.local/opt/node/bin/node tooling/studio-ribbon-inventory.mjs

import fs from 'node:fs';
import path from 'node:path';

const XML_PATH = process.argv[2] || '/home/dev/.cache/vibeos-roblox-studio/stage/RobloxStudioRibbon.xml';
const JSON_OUT = path.resolve('docs/roblox-studio-ribbon-inventory.json');
const MD_OUT = path.resolve('docs/roblox-studio-ribbon-inventory.md');

const rawXml = fs.readFileSync(XML_PATH, 'utf8');

// Minimal strict XML tokenizer/tree builder (handles comments, XML decl, self-closing tags, attributes).
function parseXml(src) {
  let i = 0;
  const n = src.length;
  const root = { tag: '#document', attrs: {}, children: [] };
  const stack = [root];

  function decodeEntities(s) {
    return s
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
  }

  while (i < n) {
    const lt = src.indexOf('<', i);
    if (lt === -1) break;
    i = lt;

    if (src.startsWith('<!--', i)) {
      const end = src.indexOf('-->', i + 4);
      if (end === -1) throw new Error(`Unterminated XML comment at offset ${i}`);
      i = end + 3;
      continue;
    }
    if (src.startsWith('<?', i)) {
      const end = src.indexOf('?>', i + 2);
      if (end === -1) throw new Error(`Unterminated XML PI at offset ${i}`);
      i = end + 2;
      continue;
    }
    if (src.startsWith('</', i)) {
      const end = src.indexOf('>', i + 2);
      if (end === -1) throw new Error(`Unterminated closing tag at offset ${i}`);
      const closeTag = src.slice(i + 2, end).trim();
      const top = stack.pop();
      if (!top || top.tag !== closeTag) {
        throw new Error(`Mismatched closing tag </${closeTag}> (expected </${top?.tag}>) at offset ${i}`);
      }
      i = end + 1;
      continue;
    }

    // Opening or self-closing tag
    i += 1;
    let tagStart = i;
    while (i < n && !/[\s/>]/.test(src[i])) i++;
    const tag = src.slice(tagStart, i);
    const attrs = {};
    let selfClosing = false;

    while (i < n) {
      while (i < n && /\s/.test(src[i])) i++;
      if (src.startsWith('/>', i)) {
        selfClosing = true;
        i += 2;
        break;
      }
      if (src[i] === '>') {
        i += 1;
        break;
      }
      const attrStart = i;
      while (i < n && !/[\s=/>]/.test(src[i])) i++;
      const attrName = src.slice(attrStart, i);
      while (i < n && /\s/.test(src[i])) i++;
      if (src[i] !== '=') {
        attrs[attrName] = '';
        continue;
      }
      i += 1;
      while (i < n && /\s/.test(src[i])) i++;
      const quote = src[i];
      if (quote !== '"' && quote !== "'") {
        throw new Error(`Expected quote for attr ${attrName} in <${tag}> at offset ${i}`);
      }
      i += 1;
      const valStart = i;
      while (i < n && src[i] !== quote) i++;
      const attrVal = decodeEntities(src.slice(valStart, i));
      i += 1; // closing quote
      attrs[attrName] = attrVal;
    }

    const node = { tag, attrs, children: [] };
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) {
      stack.push(node);
    }
  }

  if (stack.length !== 1) {
    throw new Error(`Unclosed tags remaining: ${stack.slice(1).map((x) => x.tag).join(', ')}`);
  }
  return root.children[0];
}

function parseBool(v) {
  if (v === undefined) return undefined;
  if (v === 'true') return true;
  if (v === 'false') return false;
  return v;
}

function parseNum(v) {
  if (v === undefined || v === '') return undefined;
  const num = Number(v);
  return Number.isNaN(num) ? v : num;
}

function extractConditions(attrs) {
  const cond = {};
  if (attrs.visible !== undefined) cond.visible = parseBool(attrs.visible);
  if (attrs.enabled !== undefined) cond.enabled = parseBool(attrs.enabled);
  if (attrs.fflag !== undefined) cond.fflag = attrs.fflag;
  if (attrs.debugOnly !== undefined) cond.debugOnly = parseBool(attrs.debugOnly);
  if (attrs.luobuHide !== undefined) cond.luobuHide = parseBool(attrs.luobuHide);
  if (attrs.iswindowsonly !== undefined) cond.isWindowsOnly = parseBool(attrs.iswindowsonly);
  return Object.keys(cond).length > 0 ? cond : null;
}

function normalizeKind(tag) {
  const lower = tag.toLowerCase();
  const map = {
    addaction: 'action',
    addseparator: 'separator',
    addcheckbox: 'checkbox',
    addcombobox: 'combobox',
    comboboxitem: 'comboboxItem',
    addspinbox: 'spinbox',
    menupopupbutton: 'menuPopupButton',
    menubutton: 'menuButton',
    actiongroup: 'actionGroup',
    gallery: 'gallery',
    colorpicker: 'colorPicker',
    submenu: 'submenu',
    groupoptionsmenu: 'groupOptionsMenu',
  };
  return map[lower] || tag;
}

const CONDITION_KEYS = new Set(['visible', 'enabled', 'fflag', 'debugOnly', 'luobuHide', 'iswindowsonly']);
const CORE_ITEM_KEYS = new Set([
  'name', 'action', 'instancename', 'type', 'text', 'tooltip', 'value',
  'style', 'popupStyle', 'icon', 'modernIcon', 'width', 'height', 'shortcut',
]);

function convertItem(node) {
  const a = node.attrs;
  const item = {
    kind: normalizeKind(node.tag),
    tag: node.tag,
    id: a.name ?? null,
  };

  if (a.action !== undefined) item.action = a.action;
  else if (item.kind === 'action' && a.name !== undefined) item.action = a.name;

  if (a.instancename !== undefined) item.instanceName = a.instancename;
  if (a.type !== undefined) item.type = a.type;
  if (a.text !== undefined) item.text = a.text;
  if (a.tooltip !== undefined) item.tooltip = a.tooltip;
  if (a.value !== undefined) item.value = a.value;
  if (a.style !== undefined) item.style = a.style;
  if (a.popupStyle !== undefined) item.popupStyle = a.popupStyle;
  if (a.icon !== undefined) item.icon = a.icon;
  if (a.modernIcon !== undefined) item.modernIcon = a.modernIcon;
  if (a.width !== undefined) item.width = parseNum(a.width);
  if (a.height !== undefined) item.height = parseNum(a.height);
  if (a.shortcut !== undefined) item.shortcut = a.shortcut;

  const conditions = extractConditions(a);
  if (conditions) item.conditions = conditions;

  const extra = {};
  for (const [k, v] of Object.entries(a)) {
    if (CONDITION_KEYS.has(k) || CORE_ITEM_KEYS.has(k)) continue;
    if (v === 'true' || v === 'false') extra[k] = v === 'true';
    else if (['decimals', 'minimum', 'maximum', 'minumumWidth', 'step', 'galleryColumns'].includes(k)) {
      extra[k] = parseNum(v);
    } else {
      extra[k] = v;
    }
  }
  if (Object.keys(extra).length > 0) item.controlProps = extra;

  if (node.children.length > 0) {
    item.items = node.children.map(convertItem);
  }
  return item;
}

function convertGroup(node) {
  const a = node.attrs;
  const group = {
    id: a.name ?? '',
    name: a.name ?? '',
    text: a.text ?? null,
    icon: a.icon ?? null,
    modernIcon: a.modernIcon ?? null,
    width: parseNum(a.width) ?? null,
    height: parseNum(a.height) ?? null,
    options: parseBool(a.options) ?? false,
    controlsCentering: parseBool(a.controlsCentering) ?? false,
    conditions: extractConditions(a),
    optionsMenu: null,
    items: [],
  };

  for (const child of node.children) {
    if (child.tag === 'groupoptionsmenu') {
      group.optionsMenu = convertItem(child);
    } else {
      group.items.push(convertItem(child));
    }
  }
  return group;
}

function convertTab(node) {
  const a = node.attrs;
  return {
    id: a.name ?? '',
    name: a.name ?? '',
    text: a.text ?? null,
    visible: a.visible === undefined ? true : parseBool(a.visible),
    contextual: a.contextcolor !== undefined || a.contexttitle !== undefined,
    contextColor: a.contextcolor ?? null,
    contextTitle: a.contexttitle ?? null,
    conditions: extractConditions(a),
    groups: node.children.filter((c) => c.tag === 'Group').map(convertGroup),
  };
}

function countItems(items, stats) {
  for (const it of items) {
    stats.totalItems++;
    if (it.kind === 'action') stats.actions++;
    if (it.type === 'plugin') stats.pluginItems++;
    if (it.conditions?.fflag) stats.fflagGatedItems++;
    if (it.conditions?.debugOnly) stats.debugOnlyItems++;
    if (it.shortcut) stats.shortcutItems++;
    if (it.items) countItems(it.items, stats);
  }
}

const mainWindow = parseXml(rawXml);
if (mainWindow.tag !== 'MainWindow') {
  throw new Error(`Expected <MainWindow> root, got <${mainWindow.tag}>`);
}

const qabNode = mainWindow.children.find((c) => c.tag === 'QuickAccessBar');
const sysBtnNode = mainWindow.children.find((c) => c.tag === 'SystemButton');
const ribbonBarNode = mainWindow.children.find((c) => c.tag === 'RibbonBar');

const quickAccessBar = qabNode ? {
  tooltip: qabNode.attrs.tooltip ?? null,
  visible: parseBool(qabNode.attrs.visible) ?? true,
  items: qabNode.children.map(convertItem),
} : null;

const sysPopupNode = sysBtnNode?.children.find((c) => c.tag === 'SystemPopup');
const systemButton = sysBtnNode ? {
  id: sysBtnNode.attrs.name ?? '',
  name: sysBtnNode.attrs.name ?? '',
  text: sysBtnNode.attrs.text ?? null,
  tooltip: sysBtnNode.attrs.tooltip ?? null,
  items: sysPopupNode ? sysPopupNode.children.map(convertItem) : [],
} : null;

const tabs = ribbonBarNode
  ? ribbonBarNode.children.filter((c) => c.tag === 'TabPage').map(convertTab)
  : [];

const stats = {
  quickAccessItems: quickAccessBar ? quickAccessBar.items.length : 0,
  systemMenuItems: 0,
  tabCount: tabs.length,
  alwaysVisibleTabs: tabs.filter((t) => t.visible).length,
  contextualTabs: tabs.filter((t) => t.contextual).length,
  groupCount: tabs.reduce((acc, t) => acc + t.groups.length, 0),
  totalItems: 0,
  actions: 0,
  pluginItems: 0,
  fflagGatedItems: 0,
  debugOnlyItems: 0,
  shortcutItems: 0,
};

if (systemButton) {
  const sysStats = { totalItems: 0, actions: 0, pluginItems: 0, fflagGatedItems: 0, debugOnlyItems: 0, shortcutItems: 0 };
  countItems(systemButton.items, sysStats);
  stats.systemMenuItems = sysStats.totalItems;
}

for (const tab of tabs) {
  for (const g of tab.groups) {
    if (g.optionsMenu) countItems([g.optionsMenu], stats);
    countItems(g.items, stats);
  }
}

const inventory = {
  schemaVersion: 1,
  source: {
    file: path.basename(XML_PATH),
    bytes: Buffer.byteLength(rawXml, 'utf8'),
    lines: rawXml.split(/\r?\n/).length,
  },
  summary: stats,
  quickAccessBar,
  systemButton,
  ribbonBar: {
    minimizeButton: parseBool(ribbonBarNode?.attrs.minimizeButton) ?? true,
    font: ribbonBarNode?.attrs.font ?? '',
  },
  tabs,
};

fs.writeFileSync(JSON_OUT, JSON.stringify(inventory, null, 2) + '\n', 'utf8');

// Build human-readable Markdown summary table
const md = [];
md.push('# Roblox Studio ribbon inventory');
md.push('');
md.push(`Generated from \`${path.basename(XML_PATH)}\` (${inventory.source.bytes} bytes, ${inventory.source.lines} lines) by \`tooling/studio-ribbon-inventory.mjs\`. Full machine-readable tree: [roblox-studio-ribbon-inventory.json](roblox-studio-ribbon-inventory.json).`);
md.push('');
md.push('## Summary');
md.push('');
md.push(`- Quick Access Bar items: ${stats.quickAccessItems} (${quickAccessBar.items.filter((x) => x.conditions?.visible !== false).length} visible by default)`);
md.push(`- File system menu items: ${stats.systemMenuItems} (including Advanced submenu)`);
md.push(`- Ribbon tabs: ${stats.tabCount} (${stats.alwaysVisibleTabs} default visible, ${stats.contextualTabs} contextual)`);
md.push(`- Ribbon groups: ${stats.groupCount}`);
md.push(`- Ribbon items (including nested menus, galleries, combobox items, and group option menus): ${stats.totalItems}`);
md.push(`- Action nodes: ${stats.actions} (${stats.pluginItems} with \`type="plugin"\`)`);
md.push(`- Condition-gated items: ${stats.fflagGatedItems} with \`fflag\`, ${stats.debugOnlyItems} with \`debugOnly="true"\``);
md.push(`- Inline XML \`shortcut\` attributes: ${stats.shortcutItems} (shortcuts are bound in C++ action registration and \`RobloxInputConfigDialog\`, not in \`RobloxStudioRibbon.xml\`)`);
md.push('');
md.push('## Quick access bar');
md.push('');
md.push('| Order | Action ID | Default visible |');
md.push('|---:|---|---|');
quickAccessBar.items.forEach((it, idx) => {
  md.push(`| ${idx + 1} | \`${it.id}\` | ${it.conditions?.visible !== false ? 'true' : 'false'} |`);
});
md.push('');
md.push('## Ribbon tabs and groups');
md.push('');
md.push('| Tab ID | Text key | Visibility / conditions | Group ID | Direct items | Nested items | Plugin actions |');
md.push('|---|---|---|---|---:|---:|---|');

function collectNestedCount(items) {
  let c = 0;
  for (const it of items) {
    c++;
    if (it.items) c += collectNestedCount(it.items);
  }
  return c;
}

function collectPluginIds(items, out = []) {
  for (const it of items) {
    if (it.type === 'plugin' && it.id) out.push(it.id);
    if (it.items) collectPluginIds(it.items, out);
  }
  return out;
}

for (const tab of tabs) {
  const tabConds = [];
  if (!tab.visible) tabConds.push('visible=false');
  if (tab.contextual) tabConds.push(`context=${tab.contextTitle || tab.contextColor}`);
  if (tab.conditions?.fflag) tabConds.push(`fflag=${tab.conditions.fflag}`);
  const tabCondStr = tabConds.length ? tabConds.join(', ') : 'always';

  for (const g of tab.groups) {
    const gConds = [];
    if (g.conditions?.fflag) gConds.push(`fflag=${g.conditions.fflag}`);
    if (g.conditions?.debugOnly) gConds.push('debugOnly');
    const gLabel = g.name.trim() === '' ? '(unnamed)' : g.name;
    const gSuffix = gConds.length ? ` (${gConds.join(', ')})` : '';
    const nested = collectNestedCount(g.items) + (g.optionsMenu ? collectNestedCount([g.optionsMenu]) : 0);
    const plugins = collectPluginIds(g.items);
    const pluginStr = plugins.length ? plugins.map((p) => `\`${p}\``).join(', ') : 'none';
    md.push(`| \`${tab.id}\` | \`${tab.text || ''}\` | ${tabCondStr} | \`${gLabel}\`${gSuffix} | ${g.items.length} | ${nested} | ${pluginStr} |`);
  }
}

md.push('');
fs.writeFileSync(MD_OUT, md.join('\n'), 'utf8');
console.log(JSON.stringify(stats, null, 2));
