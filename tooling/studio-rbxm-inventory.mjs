#!/usr/bin/env node
// Inventory all built-in .rbxm plugins under BuiltInPlugins and BuiltInStandalonePlugins.
// Usage: /home/dev/.local/opt/node/bin/node tooling/studio-rbxm-inventory.mjs

import fs from 'node:fs';
import path from 'node:path';
import { parseRobloxBinary } from './studio-place-parse.mjs';

const STAGE_ROOT = process.argv[2] || '/home/dev/.cache/vibeos-roblox-studio/stage';
const RIBBON_JSON = path.resolve('docs/roblox-studio-ribbon-inventory.json');
const OUT_JSON = path.resolve('docs/roblox-studio-plugin-inventory.json');

const ribbon = JSON.parse(fs.readFileSync(RIBBON_JSON, 'utf8'));

// Collect every plugin-typed action and ribbon tab reference from the ribbon inventory.
const ribbonActionIndex = new Map(); // actionId -> [{ tabId, groupId, text, instanceName, type }]
function indexRibbonItems(tabId, groupId, items) {
  for (const it of items || []) {
    if (it.id) {
      const list = ribbonActionIndex.get(it.id) || [];
      list.push({
        tabId,
        groupId,
        text: it.text ?? null,
        instanceName: it.instanceName ?? null,
        type: it.type ?? null,
      });
      ribbonActionIndex.set(it.id, list);
    }
    if (it.items) indexRibbonItems(tabId, groupId, it.items);
  }
}
for (const tab of ribbon.tabs) {
  for (const g of tab.groups) {
    if (g.optionsMenu) indexRibbonItems(tab.id, g.id, [g.optionsMenu]);
    indexRibbonItems(tab.id, g.id, g.items);
  }
}

// Explicit mapping from plugin filename stem to ribbon action IDs (verified against RobloxStudioRibbon.xml).
const PLUGIN_RIBBON_ACTION_MAP = {
  AlignmentTool: ['alignToolAction'],
  AnimationClipEditor: ['animationEditorAction'],
  AssetImporter: ['meshImporterAction'],
  AssetManager: ['toggleAssetManagerDockAction'],
  AvatarImporter: ['meshImporterAction'],
  CollisionGroupsEditor: ['collisionGroupsEditorAction'],
  Debugger: ['simulationPauseActionV2', 'simulationResumeActionV2', 'stepIntoActionV2', 'stepOverActionV2', 'stepOutActionV2', 'callStackDockWidgetActionV2', 'breakpointsDockWidgetActionV2', 'watchDockWidgetActionV2'],
  DeviceEmulator: ['deviceEmulatorToggleAction'],
  DraftsWidget: ['toggleDraftsDockAction'],
  GameSettings: ['luaGameSettingsAction'],
  LayeredClothingEditor: ['layeredClothingEditorAction'],
  MaterialGenerator: ['materialGeneratorAction'],
  MaterialManager: ['materialManagerAction'],
  MoveDragger: ['advTranslateAction'],
  PivotEditor: ['editPivotAction', 'togglePivotSnapAction', 'clearPivotAction'],
  PlayerEmulator: ['playerEmulatorToggleAction'],
  PluginManagement: ['managePluginsAction'],
  PublishPlaceAs: ['publishToRobloxAsAction'],
  R15Migrator: ['r15migratorAction'],
  RigGenerator: ['rigBuilderAction'],
  RobloxClassic: ['robloxClassicAction'],
  RotateDragger: ['advRotateAction'],
  ScaleDragger: ['resizeAction'],
  SelectDragger: ['advArrowToolAction'],
  TagEditor: ['toggleTagEditorDockAction'],
  TerrainEditor: ['toggleTerrainToolsDockAction', 'toggleTerrainToolsDockAliasAction'],
  TerrainToolsV2: ['toggleTerrainToolsDockAction', 'toggleTerrainToolsDockAliasAction'],
  Toolbox: ['luaToolboxAction'],
  TransformDragger: ['Transform'],
  UIEditor: ['RobloxUIEditor', 'toggleUIMenuAction', 'createScreenGuiAction', 'createFrameAction', 'createScrollingFrameAction', 'createTextLabelAction', 'createTextButtonAction', 'createTextBoxAction', 'createImageButtonAction', 'createImageLabelAction'],
  ViewSelector: ['viewSelectorAction'],
  WindControl: ['toggleGlobalWindControlDockAction'],
};

function scanDir(subdir, category) {
  const fullDir = path.join(STAGE_ROOT, subdir, 'Optimized_Embedded_Signature');
  if (!fs.existsSync(fullDir)) return [];
  const files = fs.readdirSync(fullDir).filter((f) => f.endsWith('.rbxm')).sort();
  return files.map((fileName) => {
    const absPath = path.join(fullDir, fileName);
    const stat = fs.statSync(absPath);
    const buf = fs.readFileSync(absPath);
    const parsed = parseRobloxBinary(buf);
    const stem = fileName.replace(/\.rbxm$/, '');

    const mappedActions = PLUGIN_RIBBON_ACTION_MAP[stem] || [];
    const ribbonTabs = new Set();
    const ribbonBindings = [];
    for (const actId of mappedActions) {
      const hits = ribbonActionIndex.get(actId) || [];
      for (const h of hits) {
        ribbonTabs.add(h.tabId);
        ribbonBindings.push({
          actionId: actId,
          tabId: h.tabId,
          groupId: h.groupId,
          type: h.type,
        });
      }
      // Also check File system menu for actions like publishToRobloxAsAction / managePluginsAction
      if (hits.length === 0 && ribbon.systemButton) {
        const findInSys = (items) => {
          for (const it of items || []) {
            if (it.id === actId) return true;
            if (it.items && findInSys(it.items)) return true;
          }
          return false;
        };
        if (findInSys(ribbon.systemButton.items)) {
          ribbonTabs.add('File');
          ribbonBindings.push({ actionId: actId, tabId: 'File', groupId: 'SystemPopup', type: null });
        }
      }
    }

    return {
      fileName,
      stem,
      category,
      relativePath: path.join(subdir, 'Optimized_Embedded_Signature', fileName),
      sizeBytes: stat.size,
      header: {
        version: parsed.header.version,
        classCount: parsed.header.classCount,
        instanceCount: parsed.header.instanceCount,
      },
      hasSignChunk: parsed.hasSign,
      meta: parsed.meta,
      topLevelInstances: parsed.topLevel.map((t) => ({
        referent: t.referent,
        className: t.className,
        name: t.name,
      })),
      classNames: parsed.classes.map((c) => ({
        className: c.className,
        instanceCount: c.instanceCount,
      })),
      ribbonTabs: Array.from(ribbonTabs),
      ribbonBindings,
    };
  });
}

const builtIn = scanDir('BuiltInPlugins', 'BuiltInPlugins');
const standalone = scanDir('BuiltInStandalonePlugins', 'BuiltInStandalonePlugins');
const all = [...builtIn, ...standalone];

const summary = {
  totalPlugins: all.length,
  builtInPluginsCount: builtIn.length,
  builtInStandalonePluginsCount: standalone.length,
  totalSizeBytes: all.reduce((acc, p) => acc + p.sizeBytes, 0),
  mappedToRibbonCount: all.filter((p) => p.ribbonTabs.length > 0).length,
  unmappedCount: all.filter((p) => p.ribbonTabs.length === 0).length,
  signedPluginCount: all.filter((p) => p.hasSignChunk).length,
  ribbonTabCoverage: {},
};

for (const p of all) {
  for (const t of p.ribbonTabs) {
    summary.ribbonTabCoverage[t] = summary.ribbonTabCoverage[t] || [];
    summary.ribbonTabCoverage[t].push(p.stem);
  }
}

const output = {
  schemaVersion: 1,
  sourceRoot: STAGE_ROOT,
  summary,
  plugins: all,
};

fs.writeFileSync(OUT_JSON, JSON.stringify(output, null, 2) + '\n', 'utf8');
console.log(JSON.stringify(summary, null, 2));
