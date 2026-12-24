# Roblox Studio workspace layout specification

Reverse engineered from staged `RobloxStudioBeta.exe` (PE32 i386, ImageBase `0x00400000`, version `0.578.0.5780566`) and its staged Qtitan libraries (`QtitanBase.dll`, `QtitanDocking.dll`, `QtitanRibbon.dll`, each ImageBase `0x10000000`) plus embedded Qt resources and staged `RobloxStudioRibbon.xml` / `Qml/` trees. Every class name, address, color, font metric, and dimension below comes directly from the decompiled binary or staged resources. Where a value is computed dynamically at runtime, this document states "not statically determined" and names the runtime check.

Machine-readable counterpart: `docs/roblox-studio-workspace-layout.json` (schema version `1`).

---

## 1. Main window construction

### Class hierarchy and RTTI

- `RobloxMainWindow` (vftable `0x03f75e50`, ctor `0x00eb6700..0x00eb8a64`, dtor `0x00eb8d24`) inherits from `RobloxRibbonMainWindow` (vftable `0x03f77ed0`, ctor `0x00ee8710..0x00ee87e9`).
- `RobloxRibbonMainWindow` inherits from `Qtitan::RibbonMainWindow` (imported ctor at `0x00ee8733`), which inherits from `QMainWindow`.

### Constructor sequence (`RobloxMainWindow::RobloxMainWindow`, `0x00eb6700`)

```cpp
// 0x00eb6700..0x00eb8a64
RobloxMainWindow::RobloxMainWindow(parent, flags) {
    RobloxRibbonMainWindow::RobloxRibbonMainWindow(this, ...); // 0x00eb6737 -> 0x00ee8710 -> Qtitan::RibbonMainWindow (0x00ee8733)
    applyThemePalettes();                                      // 0x00eb74d7 -> 0x00ee7660 (QApplication::setPalette + QToolTip::setPalette via 0x00eb5860)
    updateOffice2016Theme();                                   // 0x00eb7500 -> 0x00ef7e00 (Office2016Style::setTheme: 3=Black, 1=White)
    // Configure 10 Qtitan::DockPanelManager FFlags (0x00eb753d..0x00eb75d6):
    //   setFFlagTabDragTolerance, setFFlagStudioFixSecondaryScreenMaxSizeBug,
    //   setFFlagStudioRestorePluginPanelAfterReload, setFFlagStudioPreventCentralVerticalSplit,
    //   setFFlagStudioQtitanSendCloseEventToPanelWhenClosedByUser,
    //   setFFlagResolveTabifyPluginCorruption, setFFlagQtitanPanelsDeterministicNames,
    //   setFFlagStudioRemoveEmptySplitters, setFFlagStudioRemoveEmptySplittersTopological,
    //   setFFlagStudioReportLayoutDepth
    initializeStyleAndRibbonBar();                             // 0x00eb75e1 -> 0x00eeed40 (Office2016Style + StyleThemeHelper, RibbonBar flags)
    Ui_RobloxMainWindow::setupUi(this);                        // 0x00eb75ea -> 0x00eda060..0x00ee55c9
    setupDockWidgets();                                        // 0x00eb75f1 -> 0x00ed6780..0x00ed746a (removes legacy QDockWidgets, builds StudioDockPanelManager)
    // Optional QApplication::setFont(QApplication::font()) refresh if byte_5849BB4 != 0 (0x00eb75fd..0x00eb7619)
    initDockPanelManagerWidgets(dockMgr, this);                // 0x00eb7cd9 -> 0x00da3980 -> 0x00da3830 + 0x00d9d340
    createRibbonBar();                                         // 0x00eb7ce4 -> 0x00ef6de0 (parses RobloxStudioRibbon.xml)
    updateRecentFileActions();                                 // 0x00eb800f -> 0x00ee7b90
    connect(ribbonBar(), &RibbonBar::currentPageChanged, ...); // 0x00eb8139..0x00eb8175
    show();                                                    // 0x00eb81ed
}
```

### Widget hierarchy and layout items in order (`Ui_RobloxMainWindow::setupUi`, `0x00eda060`)

1. Main window (`RBXMainWindow`, string `0x03f708a0` at `0x00eda0cf`):
   - Initial size: `QWidget::resize(1280, 891)` (`0x500`, `0x37B` at `0x00eda0fd..0x00eda109`).
   - Minimum size: `QWidget::setMinimumSize(QSize(640, 520))` (`0x280`, `0x208` at `0x00eda10f..0x00eda128`).
   - Dock options: `QMainWindow::setDockOptions(7)` (`AnimatedDocks (1) | AllowNestedDocks (2) | AllowTabbedDocks (4)` at `0x00eda12e..0x00eda136`).
   - `QMainWindow::setUnifiedTitleAndToolBarOnMac(false)` (`0x00eda13c..0x00eda140`).
2. Ribbon container (`Qtitan::RibbonBar`):
   - Owned by `Qtitan::RibbonMainWindow`, installed in the `QMainWindow` menu bar / top layout slot, accessed via `Qtitan::RibbonMainWindow::ribbonBar()` (`IAT 0x03511d1c`).
3. Central widget and dock container:
   - `Ui_RobloxMainWindow::setupUi` creates `defaultCentralWidget` (`QWidget`, string `0x03f71cc4` at `0x00ee4082`) and calls `QMainWindow::setCentralWidget` (`0x00ee40b7`).
   - `setupDockWidgets` (`0x00ed6780`) iterates over all `QDockWidget` children created by `setupUi` (`outputWindow` `0x03f71ce8`, `objectExplorer` `0x03f71d20` with `stackedWidget` `0x03f71d44` containing `page` `0x03f71d54` and `page_2` `0x03f71d5c`, `propertyBrowser` `0x03f71d64`, `diagnosticsDockWidget` `0x03f71d8c`, `taskSchedulerDockWidget` `0x03f71dbc`, `scriptReviewDockWidget` `0x03f71dec`, `basicObjectsDockWidget` `0x03f71e1c`, `findReplaceWindow` `0x03f71e4c`, `scriptRecoveryWidget` `0x03f71e78`, `teamCreateDockWidget` `0x03f71ea8`, `scriptAnalysisDockWidget` `0x03f71ed8`, `codeSnippetDockWidget` `0x03f22790`), calls `QMainWindow::removeDockWidget` (`0x00ed6855`) and `QObject::deleteLater` (`0x00ed685d`).
   - `setupDockWidgets` constructs `StudioDockPanelManager` (`0x00ed690f` -> `0x00d99b00`, vftable `0x03f5721c`), which constructs `Qtitan::DockPanelManager(QMainWindow*)` (`0x00d99cde`).
   - Inside `Qtitan::DockPanelManager::DockPanelManager(QMainWindow*)` (`QtitanDocking.dll!0x10012de0`): it creates an internal container `QWidget` (`0x10012e32`), removes `defaultCentralWidget` from `QMainWindow::layout()` (`0x10012e85`), replaces `QMainWindow::centralWidget` with the dock manager container `QWidget` (`0x10012eaa`), and moves `defaultCentralWidget` into `Qtitan::DockPanelManager::setCentralWidget` (`0x10012eb5`).
   - Document tabs (3D View, Script Editor, Start Page) live inside `Qtitan::DockDocumentTabbedLayoutPanel` created via `Qtitan::DockPanelManager::createDocumentLayout()` (`IAT 0x03511b68`).
   - Between docked panels and the central document area, Qtitan inserts `Qtitan::DockPanelSplitter` splitters (width `4` px, `QtitanRibbon.dll!0x1026e767` `/res/Office2016/styleconfig.xml` line 118, painted by `Qtitan::CommonStylePrivate::drawSplitter` at `QtitanBase.dll!0x10022d00`). Default split ratios are not statically determined; inspect `Qtitan::DockPanelSplitter` / `DockLayoutPanel` sizes at runtime after layout restore.
4. Legacy toolbar:
   - `commandToolBar` (`QToolBar`, string `0x03f71d10` at `0x00ee438a`).
5. Status bar (`statusbar`, `QStatusBar`, string `0x03f71cdc` at `0x00ee4103`):
   - Configured in `0x00c09a60..0x00c0a001`: fetches `QMainWindow::statusBar()` (`0x00c09aca`), applies stylesheet `"QStatusBar::item { border: none; } "` (string `0x03f3904c` at `0x00c09af7`), creates 5 `QLabel` permanent widgets (`0x00c09b12..0x00c09b2d`), sets `QLabel::setMargin(5)` on each (`0x00c09b3b..0x00c09b5c`), and attaches all 5 via `QStatusBar::addPermanentWidget` (`0x00c09b6c..0x00c09b94`).

---

## 2. Dock system

### `StudioDockPanelManager` and `Qtitan::DockPanelManager` behavior

- `StudioDockPanelManager::createDockPanel(title, defaultArea, objectName)` (`0x00da0d30..0x00da0e7e`):
  - Allocates `Qtitan::DockWidgetPanel(title, dockPanelManager)` (`0x00da0dbd`), installs `StudioDockPanelManager` as event filter (`0x00da0de1`), sets `visibleAction()->setText(title)` and `setCheckable(true)` (`0x00da0df6..0x00da0e04`), calls `setObjectName(id)` (`0x00da0e0f`), forces `winId()` (`0x00da0e22`), and records the panel in `m_panelsByArea[defaultArea]` at `this+0x30` (`0x00da0e28..0x00da0e49`).
- `Qtitan::DockPanelArea` enum values passed at `0x00ed69e6..0x00ed7403`:
  - `1` = Left (`LeftDockPanelArea`)
  - `2` = Right (`RightDockPanelArea`)
  - `4` = Top (`TopDockPanelArea`)
  - `8` = Bottom (`BottomDockPanelArea`)
- Panel visibility and docking (`StudioDockPanelManager::setDockWidgetVisible`, `0x00da8f40..0x00da90ba`):
  ```cpp
  // 0x00da8f40
  void StudioDockPanelManager::setDockWidgetVisible(DockWidgetID id, bool visible) {
      DockWidgetPanel* panel = m_panelsById[id]; // 0x00da8f57
      if (!visible) { panel->closePanel(); return; } // 0x00da90a8
      if (hasSavedState(panel)) {
          m_dockManager->restoreDockPanel(panel); // 0x00da909a
          return;
      }
      // First-time show: search m_panelsByArea[defaultArea] (0x00da8fcf..0x00da902b)
      DockWidgetPanel* sibling = findFirstOpenNonFloatingSiblingInSameArea(panel);
      if (sibling) {
          // 0x00da906b..0x00da908e: if defaultArea is 4 (Top) or 8 (Bottom) -> dock at Right (2? 0x00da907d moves 2);
          // otherwise dock at Bottom (8) relative to sibling
          DockPanelArea relArea = (defaultArea == 4 || defaultArea == 8) ? 2 : 8;
          m_dockManager->insertDockPanel(panel, relArea, sibling); // 0x00da908e
      } else {
          m_dockManager->insertDockPanel(panel, defaultArea, m_dockManager->createDocumentLayout()); // 0x00da9035..0x00da9044
      }
  }
  ```
- `Qtitan::DockPanelManager::restoreDockPanel(DockWidgetPanel*)` (`QtitanDocking.dll!0x1001be70..0x1001bedf`):
  ```cpp
  // QtitanDocking.dll!0x1001be70
  bool Qtitan::DockPanelManager::restoreDockPanel(DockWidgetPanel* panel) {
      QString id = panel->id(); // 0x1001be86
      if (!m_savedPanelStates.contains(id)) // 0x1001be9b..0x1001bebe
          return false;
      emit aboutToRestoreDockPanel(panel); // 0x1001bed1
      showDockPanel(panel, /*setFocus=*/true, /*autoHide=*/false); // 0x1001bedd
      return true;
  }
  ```
- Float versus dock: panels can be floated programmatically via `Qtitan::DockPanelManager::setDockPanelFloat` (`IAT 0x03511b40`, called at `0x00d9caed`) or `Qtitan::DockWidgetPanel::setFloat(bool)` (`IAT 0x03511c40`, called with `true` for `bulkImportPanel` at `0x00a82692`).
- Document tabs (`StudioDockPanelManager::createDocumentPanel`, `0x00daaef0..0x00dab5f0`): creates `Qtitan::DockDocumentPanel` (`0x00daafe6`) and inserts it into the central tabbed document area via `insertDocumentPanelIntoCentralPanel` (`0x00daafb2`, `0x00dab2ee`); double-clicking `getPrimaryTabBar()` (`0x00dab32a`) toggles tab maximize/restore.

### Window layout options menu (`QtitanDocking.dll!0x1002da80..0x1002e1ec`)

Each `Qtitan::DockWidgetPanel` title bar exposes a `QMenu` attached to action `Studio.WindowManagement.DockPanelAction.WindowPosition` (`0x1002dc32..0x1002dce3`) containing 4 actions in exact insertion order (`0x1002e166..0x1002e17e`), refreshed on `aboutToShow()` via `updateActions()` (`0x1002e194`):

1. `Studio.WindowManagement.DockPanelAction.Float` (`0x1002ddc9`, string at `0x1004c65c`) -> `floatingChanged(bool)` (`0x1002de2a`)
2. `Studio.WindowManagement.DockPanelAction.Dock` (`0x1002de66`) -> `dockableChanged(bool)` (`0x1002dec7`)
3. `Studio.WindowManagement.DockPanelAction.Collapse` (`0x1002df03`) -> `autoHideChanged(bool)` (`0x1002df64`)
4. `Studio.WindowManagement.DockPanelAction.Close` (`0x1002dfa0`) -> `hideChanged(bool)` (`0x1002e001`)

### Complete dock panel list for build 0.578.0.5780566

All 14 built-in panels registered in `setupDockWidgets` (`0x00ed69e6..0x00ed7403`), mapped to `DockWidgetID` in `0x00da90c0`, assigned default `QSize` and toggle action in `0x00d9cc70`, and populated with widgets in `0x00d9d340`, plus the 3 additional panel creation sites across the entire binary (`0x00a825bf`, `0x008c3ae4`/`0x008c3bc4`, `0x02efacd5`):

| Panel ID (`objectName`) | `DockWidgetID` | Title (`tr` key / English) | Widget class (RTTI / ctor) | Default area (enum) | Default size (`0x00d9cc70` / `0x00a82687`) | Registration VA |
| --- | --- | --- | --- | --- | --- | --- |
| `explorerWidgetPanel` (`0x03f6f2fc`) | `1` | `Studio.App.RBXMainWindow.Explorer` ("Explorer") | `RBX::Studio::ExplorerWidget` (`0x02e06bb0`) | Right (`2`) | `200 x 300` (`0x00d9ce6c..0x00d9ce79`) | `0x00ed69e6` |
| `propertiesWidgetPanel` (`0x03f6f310`) | `2` | `Studio.App.RBXMainWindow.Properties` ("Properties") | `PropertiesWidget::RobloxPropertiesWidget` (`0x00a0c290`) | Right (`2`) | `200 x 300` (`0x00d9ceeb..0x00d9cef8`) | `0x00ed6a9d` |
| `outputWidgetPanel` (`0x03f6f3dc`) | `3` | `Studio.App.RBXMainWindow.Output` ("Output") | ctor `0x02ec59f0` (class name not statically determined; inspect `metaObject()->className()` at runtime) | Bottom (`8`) | not statically determined (`QSize()` `-1x-1` at `0x00d9cf6d`) | `0x00ed7166` |
| `basicObjectsPanel` (`0x03f6f328`) | `0` | `Studio.App.RBXMainWindow.InsertBasicObjects` ("Insert Basic Objects") | `ObjectInsertionContainerWidget` (`0x02e31020`) | Left (`1`) | not statically determined (`QSize()` `-1x-1` at `0x00d9cd85`) | `0x00ed6b54` |
| `scriptReviewPanel` (`0x03f6f33c`) | `4` | `Studio.App.RBXMainWindow.ScriptPerformance` ("Script Performance") | `RobloxScriptReview` (`0x02e89fd0`) | Left (`1`) | not statically determined (`QSize()` `-1x-1` at `0x00d9cdfa`) | `0x00ed6c0b` |
| `taskSchedulerPanel` (`0x03f6f350`) | `5` | `Studio.App.RBXMainWindow.TaskScheduler` ("Task Scheduler") | `RobloxTaskScheduler` (`0x02e99700`) | Left (`1`) | not statically determined (`QSize()` `-1x-1` at `0x00d9cd10`) | `0x00ed6cc2` |
| `diagnosticsWidgetPanel` (`0x03f6f364`) | `6` | `Studio.App.RBXMainWindow.Performance` ("Performance") | `RobloxDiagnosticsView` (`0x02e87fa0`) | Left (`1`) | not statically determined (`QSize()` `-1x-1` at `0x00d9cc93`) | `0x00ed6d79` |
| `findReplacePanel` (`0x03f6f37c`) | `7` | `Studio.App.FindReplaceController.FindAllReplaceAll` ("Find All / Replace All") | `FindReplaceViewController` (`0x00ddbfb0`) | Bottom (`8`) | not statically determined (`QSize()` `-1x-1` at `0x00d9cfe2`) | `0x00ed6e30` |
| `scriptAnalysisPanel` (`0x03f6f390`) | `9` | `Studio.App.RBXMainWindow.ScriptAnalysis` ("Script Analysis") | `RbxQt::StyledObject<StudioScriptingAnalysisWidget,ScriptingAnalysisWidget>` (`0x02eb6b80`) | Bottom (`8`) | not statically determined (`QSize()` `-1x-1` at `0x00d9d057`) | `0x00ed6ee7` |
| `codeSnippetPanel` (`0x03f6f3a4`) | `10` | `Studio.App.RBXMainWindow.CodeSnippet` ("Code Snippet") | ctor `0x02e33470` (class name not statically determined; inspect `metaObject()->className()` at runtime) | Bottom (`8`) | not statically determined (`QSize()` `-1x-1` at `0x00d9d1c8`) | `0x00ed7245` |
| `teamCreatePanel` (`0x03f6f3b8`) | `11` | `Studio.App.RBXMainWindow.TeamCreate` ("Team Create") | `RobloxTeamCreateWidget` (`0x00922c00`) | Left (`1`) | not statically determined (`QSize()` `-1x-1` at `0x00d9d0cc`) | `0x00ed6fb4` |
| `scriptRecoveryPanel` (`0x03f6f3c8`) | `12` | `Studio.App.RBXMainWindow.ScriptRecovery` ("Script Recovery") | `DEPRECATED_ScriptRecoveryWidget` (`0x00949b90`) | Left (`1`) | not statically determined (`QSize()` `-1x-1` at `0x00d9d14a`) | `0x00ed7094` |
| `teamCreateChatPanel` (`0x03f6f45c`) | `14` | `Studio.App.UpdateUIManager.Chat` ("Chat") | `QStackedWidget` (`objectName` `"chatDockPanel"` at `0x00d9b731`, `0x00d9b77e`) | Left (`1`) | not statically determined (`QSize()` `-1x-1` at `0x00d9d246`) | `0x00ed7324` (`0x00d9b70c`) |
| `internalDebugPanel` (`0x03f6f470`) | `15` | `Studio.App.RBXMainWindow.InternalDebug` ("Internal Debug") | `RBX::Studio::StudioInternalDebugWidget` (`0x02e7af80`) | Left (`1`) | not statically determined (`QSize()` `-1x-1` at `0x00d9d2c4`) | `0x00ed7403` |
| `bulkImportPanel` (`0x00a82583`) | none | `Studio.App.RBXMainWindow.BulkImport` ("Bulk Import") | `bulkImportCppDockWidget` (`0x00aabf70`) | Floating (`setFloat(true)` at `0x00a82692`) | `280 x 300` (`0x118`, `0x12C` at `0x00a8267d..0x00a82687`) | `0x00a825bf` |
| `startPageDocumentPanel` (`0x03e61824`) | none | `Studio.App.StartPageDocumentPanel.StartPage` ("Start Page") | `StartPageQmlView` (`0x008c4700`) inside `StartPageDocumentPanel` (`0x008c3ac0`/`0x008c3ba0`) | CenterDocument | not statically determined (fills central `DockDocumentTabbedLayoutPanel`) | `0x008c3ae4` / `0x008c3bc4` |
| `pluginDockWidgetPanel` | none | Dynamic per `DockWidgetPluginGui` | `PluginDockWidgetPanel` (`0x02efacb0`) | Dynamic (`DockWidgetPluginGuiInfo`) | not statically determined (from plugin `DockWidgetPluginGuiInfo`) | `0x02efacd5` |

Minimum sizes (`minSize`) are not set on the `DockWidgetPanel` wrappers in `setupDockWidgets` or `0x00d9cc70`; they come from each child widget's `QWidget::minimumSizeHint()` at runtime.

---

## 3. Ribbon construction

### Builder pipeline (`RobloxRibbonMainWindow::createRibbonBar`, `0x00ef6de0..0x00ef7260`)

```cpp
// 0x00ef6de0
void RobloxRibbonMainWindow::createRibbonBar() {
    if (m_ribbonInitialized) return; // this+1168 (0x00ef6e0d)
    QFile f(resolvePath("RobloxStudioRibbon.xml")); // string 0x03f776ec, QFile::open at 0x00ef6ed4
    QDomDocument doc;
    doc.setContent(&f); // 0x00ef6f22
    QDomElement root = doc.documentElement(); // 0x00ef6f2f
    // Register all child QAction objects on `this` (0x00ef6fb5..0x00ef6fee)
    buildSystemButtonAndFileMenu(this, root); // 0x00ef703c -> 0x00ef5e60
    buildRibbonTabsAndGroups(this, root);     // 0x00ef7047 -> 0x00ef42f0
    buildQuickAccessBar(this, root);          // 0x00ef7052 -> 0x00ef3750
    ribbonBar()->systemButton()->setToolButtonStyle(...); // 0x00ef7059..0x00ef706b
    m_ribbonInitialized = true;               // 0x00ef71ca
}
```

### Style and chrome flags (`0x00eeed40..0x00eef005`)

- `Qtitan::Office2016Style` constructed with `StyleThemeHelper` (`0x00eeeda2`, vftable `0x03f780fc`), animations disabled (`setAnimationEnabled(false)` at `0x00eeef1f`), theme set to `3` (Dark/Black) or `1` (Light/White) (`0x00eeef68..0x00eeef6e`), installed via `QApplication::setStyle` (`0x00eeef90`).
- `ribbonBar()->setFont(QApplication::font())` (`0x00eeefc0`).
- `ribbonBar()->setKeyTipsEnable(false)` (`0x00eeefd6..0x00eeefda`).
- `ribbonBar()->setFrameThemeEnabled(false)` (`0x00eeefe0..0x00eeefe4`).
- `ribbonBar()->setTitleBarVisible(false)` (`0x00eeefea..0x00eeefee`).

### Ribbon heights and metrics

- `titleBarHeightPx`: **`0`** (`QtitanRibbon.dll!0x10013510..0x10013537`: returns `0` when `isTitleBarVisible() == false` and `isFrameThemeEnabled() == false`).
- `rowItemHeightPx`: not statically determined. Computed dynamically in `QtitanRibbon.dll!0x1000b9f0` (`0x1000baf2..0x1000bc48`) as:
  `max(QFontMetrics(font).height(), QLineEdit::sizeHint().height(), QComboBox::sizeHint().height(), QComboBox(editable)::sizeHint().height(), QSpinBox::sizeHint().height()) + dpiScaled(4)`.
  Runtime check: call `Qtitan::RibbonBar::rowItemHeight()` (`QtitanRibbon.dll!0x10011690`).
- `tabBarHeightPx`: not statically determined. In `QtitanRibbon.dll!0x1000f442`, `tabBarHeight = rowItemHeight + 2`; `Qtitan::RibbonBar::tabBarHeight(bool)` (`QtitanRibbon.dll!0x100134a0`) returns `tabBar->height()` when visible or `2` when hidden. Runtime check: call `Qtitan::RibbonBar::tabBarHeight(true)`.
- `groupCaptionHeightPx`: not statically determined. Computed in `Qtitan::CommonStylePrivate::ribbonPixelMetric` (`QtitanBase.dll!0x1002e060`, case `-268435453` at `0x1002e386..0x1002e3b5`) as:
  `TitleGroupsVisible ? (QFontMetrics::height() + (QFontMetrics::ascent() + QFontMetrics::descent()) / 3) : 0`.
  Runtime check: query `style()->pixelMetric(PM_RibbonHeightCaptionGroup, &opt, ribbonGroup)`.
- Fixed icon/indicator metrics from `/res/Office2016/styleconfig.xml` (`QtitanRibbon.dll!0x1026e767`, lines 118-123):
  - `LargeIconSize`: **`32`** px
  - `ButtonIconSize`: **`16`** px
  - `SmallIconSize`: **`16`** px
  - `MenuButtonIndicator`: **`14`** px
- Expand and collapse behavior:
  - Toggle handler `0x00ef7620..0x00ef76d9` reads `!ribbonBar()->isMinimized()` (`0x00ef7653`), calls `ribbonBar()->setMinimized(newState)` (`0x00ef765f`), and persists the boolean to `QSettings` (`0x00ef76a8`).
  - Inside `Qtitan::RibbonBar::setMinimizedFlag` (`QtitanRibbon.dll!0x10011af0`), hiding the body sets the ribbon body rectangle height to **`0`** (`QtitanRibbon.dll!0x1000fc4b`), recalculates layout, invalidates the parent `QLayout`, and emits `minimizationChanged(bool)` (`0x10011b62`).

### Tabs, Quick Access Bar, and File System Menu

Parsed from staged `RobloxStudioRibbon.xml` (summarized in `docs/roblox-studio-ribbon-inventory.json`):
- **9 tabs** (6 always visible: `Home` 9 groups, `Model` 10 groups, `Avatar` 7 groups, `Test` 4 groups, `View` 5 groups, `Plugins` 1 group; 3 contextual: `UI` 2 groups, `scriptMenu` 8 groups, `diffMenu` 2 groups; 48 groups total, 373 items total). Pages inserted via `RibbonBar::insertPage` (`0x00ef4ffa`) and groups via `RibbonPage::addGroup` (`0x00ef4ccd`).
- **Quick Access Bar** (`0x00ef3750..0x00ef3cb6`, `ribbonBar()->quickAccessBar()` at `0x00ef37c7`): 12 items (`fileNewAction`, `undoAction`, `redoAction`, `simulationPlayAction`, `simulationResetAction` visible by default; `fileOpenAction`, `fileOpenRecentAction`, `fileSaveAction`, `cutAction`, `copyAction`, `pasteAction`, `duplicateSelectionAction` hidden by default), plus `actionCustomizeButton()`.
- **File System Menu** (`0x00ef5e60..0x00ef64ae`): created via `RibbonBar::addSystemButton` (`0x00ef604a`), backed by `Qtitan::RibbonSystemMenu` with 20 XML items plus `RibbonPageSystemRecentFileList` (`addPageRecentFile` at `0x00ef62ae`, populated by `updateRecentFileActions` at `0x00ee7dbb`).

---

## 4. Start Page

### Host panel and QML bootstrap (`StartPageDocumentPanel`, `StartPageQmlView`)

- `StartPageDocumentPanel` (`0x008c3ac0` / `0x008c3ba0`, vftable `0x03e61870`) inherits `Qtitan::DockDocumentPanel`, sets `objectName("startPageDocumentPanel")` (`0x03e61824`), masks features `(features & ~0x5) | 0x8` (`0x008c3b3f..0x008c3b49`), sets caption `tr("Studio.App.StartPageDocumentPanel.StartPage")` (`0x03e61840`), and calls `setAutoHideTabBar` (`0x008c3b83`).
- `StartPageQmlView` (`0x008c4700..0x008c4aad`, vftable `0x03e61a60`):
  ```cpp
  // 0x008c4700
  StartPageQmlView::StartPageQmlView(parent) {
      m_quickView = createQuickView(); // 0x008c4758 -> 0x00c54e20
      registerContextProperties(m_quickView->rootContext()); // 0x008c47e9, 0x008c487f
      m_container = QWidget::createWindowContainer(m_quickView, parent); // 0x008c488c
      m_container->setFocusPolicy(Qt::StrongFocus /*11*/); // 0x008c489c
      m_container->winId(); // 0x008c48a5
      m_quickView->setSource(QUrl("qrc:/StartPage/StartPageMain.qml")); // string 0x03e61a90 at 0x008c48db
      m_quickView->setResizeMode(QQuickView::SizeRootObjectToView); // 0x008c48fc
  }
  ```
- On login success (`RobloxMainWindow::onLoginSuccess`, `0x00ec53a0` -> `0x00ee5ba0`), Studio invokes `Qtitan::DockPanelManager::restoreDockPanel` (`0x00ee5ca5`) on `this+1584` (`startPageDocumentPanel`). `StartPageMain.qml` (`0x03ee35b4`, `StackView`, design size `1366 x 768`) starts on `StartPageLogin` (`0x03ee20cb`), lazily compiles `qrc:/StartPage/StartPage.qml` (`0x03ee7162`) on `startPageQmlController.onStartPageModelsInitialized`, and replaces the current view on `onShowStartPageRequested`.

### `StartPage.qml` structure and exact geometry

All 29 Start Page QML files are embedded in Qt resource tree `0x03ee94f0` (`initCall` `0x004e1b51` / `0x008f5fd1`):
- Root `Rectangle` (`StartPage.qml`, `0x03ee7162`): design size **`1366 x 768`** (scaled via `SizeRootObjectToView`).
- **Left sidebar** (`StartPage.qml`, `SidebarButton.qml` `0x03ee1d47`):
  - Width: **`90`** px (button width: **`88`** px Dark, **`90`** px Light; border width: **`1`** px Dark, **`0`** px Light from `DarkTheme.json` / `LightTheme.json`).
  - Button height: **`90`** px; icon: **`28 x 28`** px (`sourceSize` **`32 x 32`** px); label font: **`16`** px, top margin **`6`** px.
  - 4 vertical items in `ListModel`:
    0. `New` (`TemplatePage`, `0x03ee4dea`)
    1. `MyGames` (`MyGamesPage`, `0x03ee3fd7`)
    2. `Recent` (`RecentGamesPage`, `0x03ee89d4`)
    3. `Archive` (`ArchivedGamesPage`, `0x03ede197`)
- **Right `StackLayout`** (`GameGridViewWithHeader.qml`, `0x03edb631`):
  - Upper tab bar height: **`48`** px; tab width: **`160`** px; selected underline height: **`2`** px; outer horizontal margin: **`36`** px; inner horizontal margin: **`24`** px; refresh button: **`120 x 32`** px.
  - Lower filter bar (hidden on `TemplatePage`, shown on `MyGamesPage`, `RecentGamesPage`, `ArchivedGamesPage`): row item height **`38`** px, vertical margin **`12`** px (single-row height **`62`** px; wraps to 2 or 3 rows on narrow viewports).
  - GridView (`GameGridView.qml` `0x03ee0b93`, `GameWidget.qml` `0x03ed994e`):
    - Outer margin: **`36`** px (top margin **`24`** px when lower header is visible, **`36`** px on `TemplatePage`).
    - Cell margin (`cellMargin`): **`24`** px.
    - Card width: **`150`** px -> `cellWidth = 174` px; card corner radius: **`3`** px; title font **`16`** px; creator and subtext font **`14`** px.
    - Card height per page/tab:
      - `TemplatePage` (`templates_AllTemplates`, `templates_Theme`, `templates_Gameplay`): **`178`** px (`cellHeight = 202` px).
      - `MyGamesPage` (`myGames_MyGames`, `myGames_GroupGames`) and `ArchivedGamesPage` (`archivedGames_MyGames`, `archivedGames_GroupGames`): **`228`** px (`cellHeight = 252` px).
      - `MyGamesPage` (`myGames_SharedWithMe`) and `RecentGamesPage` (`recentGames_RecentGames`): **`245`** px (`cellHeight = 269` px; 150px thumbnail + 52px title + 17px by-line + 26px status).
  - List view (`GameTableView.qml`, `0x03edea71`): row height **`48`** px with Team Create presence indicator enabled (`40` px without), font **`14`** px.

### QML plugin load order (from `StartPageMain.qml` imports and staged `Qml/*/qmldir`)

1. **`Qml/QtQml/qmlplugin.dll`** (`QtQmlPlugin`): triggered by `StartPageMain.qml` line 1 `import QtQuick 2.6` -> `Qml/QtQuick.2/qmldir` (`depends QtQml 2.15`).
2. **`Qml/QtQuick/Window.2/windowplugin.dll`** (`QtQuick2WindowPlugin`): triggered by `StartPageMain.qml` line 2 `import QtQuick.Controls 1.5` -> `Qml/QtQuick/Controls/qmldir` (`depends QtQuick.Window 2.2`).
3. **`Qml/QtQuick/Layouts/qquicklayoutsplugin.dll`** (`QtQuickLayoutsPlugin`): triggered by `Qml/QtQuick/Controls/qmldir` (`depends QtQuick.Layouts 1.0`), and directly imported by `StartPage.qml` line 2 `import QtQuick.Layouts 1.3`.
4. **`Qml/QtGraphicalEffects/private/qtgraphicaleffectsprivate.dll`** (`QtGraphicalEffectsPrivatePlugin`): triggered by `StartPageLogin.qml` / `TemplatePage.qml` / `GameWidget.qml` `import QtGraphicalEffects 1.0` -> `DropShadow.qml` -> `QtGraphicalEffects.private`.

### Known guest capability limit: black right template pane on build 0.578.0.5780566 under `QT_QUICK_BACKEND=software`

This is a guest capability limit of `RobloxStudioBeta.exe` build `0.578.0.5780566` running under `QT_QUICK_BACKEND=software` (not an implementation defect, and no fake EGL stub is shipped):

- `qwindows.dll` resolves 20 `libEGL` entry points in `QWindowsEGLStaticContext::create` (file offset `0xdec30`): `eglBindAPI`, `eglChooseConfig`, `eglCreateContext`, `eglCreatePbufferSurface`, `eglCreateWindowSurface`, `eglDestroyContext`, `eglDestroySurface`, `eglGetConfigAttrib`, `eglGetCurrentContext`, `eglGetCurrentDisplay`, `eglGetCurrentSurface`, `eglGetDisplay`, `eglGetError`, `eglGetPlatformDisplayEXT`, `eglGetProcAddress`, `eglInitialize`, `eglMakeCurrent`, `eglSwapBuffers`, `eglSwapInterval`, and `eglTerminate`, followed immediately by `libGLESv2` functions for the GLES2 context.
- `QT_QUICK_BACKEND=software` is active and is the only non-GPU scene-graph backend in Qt 5.15.
- `QSGSoftwareRenderer` renders pure `Rectangle`, `Image`, and `Text` items (which is why the blue Start Page left sidebar paints), but `ShaderEffect` (used by `QtGraphicalEffects` `DropShadow`, `OpacityMask`, and `GaussianBlur` in `StartPage.qml`) is unsupported in the Qt 5 software scene-graph backend and requires a real GLSL vertex plus fragment shader pipeline.
- Switching `QT_OPENGL` to `desktop` or `software` only moves the probe from `libEGL.dll` + `libGLESv2.dll` to `opengl32.dll` or `opengl32sw.dll`, which still requires a full OpenGL 2.0+ GLSL compiler and rasterizer such as Mesa llvmpipe.
- `LoadLibrary("libEGL")` returns `0` with `lastError = 126` (`ERROR_MOD_NOT_FOUND`), which is truthful Windows emulation of a missing DLL (replacing an earlier synthetic pseudo-module). The guest logs `"Failed to load libEGL (System error 126.)"` and `"QWindowsEGLStaticContext::create: Failed to load and resolve libEGL functions"`. No workaround or fake EGL stub is attempted, so the right template pane (`91, 27, 933x680`) remains unpainted (`#000000`) under `QT_QUICK_BACKEND=software`.

---

## 5. Style constants

### Fonts

- Global `QApplication` font (`0x00bfe2a0..0x00bfe4f7`, `QFont::QFont` at `0x00bfe38e..0x00bfe39b`, `QApplication::setFont` at `0x00bfe4bc`):
  - Default (Latin) family: **`Source Sans Pro`** (UTF-16 `QStaticStringData` at `0x05837de4`, returned by `sub_BFC860` at `0x00bfc8c7`).
  - CJK locale fallbacks (`sub_BFC860`, `0x00bfc860`): `Noto Sans CJK JP` (`0x05837ce0`), `Noto Sans CJK SC` (`0x05837d14`), `Noto Sans CJK HK` (`0x05837d48`), `Noto Sans CJK TC` (`0x05837d7c`), `Noto Sans CJK KR` (`0x05837db0`).
  - Size: **`9` pt** (`push 9` at `0x00bfe392`, equivalent to **`12` px** at 96 DPI), weight **`50`** (`QFont::Normal`, `push 0x32` at `0x00bfe390`), italic **`false`** (`push 0` at `0x00bfe38e`).
- Per-element fonts:
  - **Ribbon tabs, group headers, quick access buttons, File system menu, dock title bars, tab strips, status bar**: all inherit `Source Sans Pro`, **`9` pt (`12` px at 96 DPI)** from `QApplication::font()` (explicitly propagated to `RibbonBar` at `0x00eeefc0`; `/res/Office2016/styleconfig.xml` defines no per-widget font size overrides).
  - Additional dock/tab spacing metrics from `/res/Office2016/styleconfig.xml` (`QtitanRibbon.dll!0x1026e767`): `DockWidgetTitleBarButtonMargin = 4` px (line 345), `DockWidgetTitleMargin = 1` px (line 346), `TabBarTabHSpace = 12` px (line 367), `MdiSubWindowFrameWidth = 1` px (line 135), `ScrollBarExtent = 14` px (line 123).

### Colors

Resolved by `StyleThemeHelper::getColor` (`0x00effcf0`) and `StyleThemeHelper::getStyleValue` (`0x00efffb0`) from `/res/Office2016/styleconfig.xml` (`QtitanRibbon.dll!0x1026e767`) against embedded `DarkTheme.json` (`RobloxStudioBeta.exe!0x03fd88bd`) and `LightTheme.json` (`RobloxStudioBeta.exe!0x03fd7234`):

| Element | `styleconfig.xml` token (line) | Dark (`0x03fd88bd`) | Light (`0x03fd7234`) |
| --- | --- | --- | --- |
| Main window background | `QMainWindow` `Window`: `@clr-MainBackground` (L139) | `#2E2E2E` | `#FFFFFF` |
| Ribbon body background | `RibbonPage` / `RibbonBar` `Button`: `@clr-RibbonButton` (L262, L271); `Ribbon.background` | `#2E2E2E` | `#FFFFFF` |
| Ribbon tab strip (bar / inactive tab) | `RibbonBar` `Window`: `@clr-RibbonTab` (L263); `Ribbon.tabBar` | `#353535` | `#F3F3F3` |
| Ribbon tab active | `RibbonTab` `Button`: `@clr-RibbonTab:Selected` (L302) | `#2E2E2E` | `#FFFFFF` |
| Ribbon tab hover | `RibbonTab` `Highlight`: `@clr-RibbonTab:Hover` (L303) | `#2E2E2E` | `#FFFFFF` |
| Ribbon active tab top accent | `RibbonTabTopBar` / `Ribbon.tab-topbar` | `#35B5FF` | `#FFFFFF` |
| Ribbon tab text (inactive) | `RibbonTab` `WindowText`: `@clr-TitlebarText` (L300) | `#AAAAAA` | `#000000` |
| Ribbon tab text (active / hover) | `RibbonTab` `HighlightedText`: `@clr-BrightText` (L301) | `#E5E5E5` | `#000000` |
| Ribbon group caption text | `RibbonGroup` `WindowText`: `@clr-TitlebarText` (L279) | `#AAAAAA` | `#000000` |
| Ribbon group separator | `RibbonGroup` `Midlight`: `@clr-Separator` (L278) | `#222222` | `#CCCCCC` |
| Ribbon button default / hover / selected | `RibbonButton` (`Default` / `Hover` / `Selected`) | `#2E2E2E` / `#252525` / `#1C1C1C` | `#FFFFFF` / `#E4EEFE` / `#DBDBDB` |
| File system button (default / hover) | `RibbonSystemButton`: `@style-Ribbon systemButton` / `systemButton-hover` (L252-253) | `#353535` / `#2E2E2E` | `#F3F3F3` / `#92B5EF` |
| Dock title bar (active) | `DockTitleBar` `Active` `Window`: `@clr-Titlebar` (L336) | `#353535` | `#E3E3E3` |
| Dock title bar (inactive) | `DockTitleBar` `Inactive` `Window`: `@clr-Titlebar` (L340) | `#353535` | `#E3E3E3` |
| Dock title bar text | Global `WindowText`: `@clr-TitlebarText` (L11, L31) | `#AAAAAA` | `#000000` |
| Dock title bar border | `DockTitleBar` `Dark`: `@clr-Border` (L337, L341) | `#222222` | `#B6B6B6` |
| Dock / document tab strip background | `QTabBar` `Window`: `@clr-TabBar` (L353) | `#2E2E2E` | `#F2F2F2` |
| Dock / document tab (inactive / active / hover) | `Tab` (`Default` / `Selected` / `Hover`; `QTabBar` `Base` L352) | `#353535` / `#252525` / `#2A2A2A` | `#F2F2F2` / `#FFFFFF` / `#E4EEFE` |
| Splitter handle | `DockPanelSplitter` `Window`: `@clr-Shadow` (L842, painted at `QtitanBase.dll!0x10022d24`) | `#404040` | `#EEEEEE` |
| Status bar background / text | `RibbonStatusBar` `Window`: `@clr-StatusBar` (L321), `WindowText`: `@clr-TitlebarText` (L322) | `#2E2E2E` / `#AAAAAA` | `#FFFFFF` / `#000000` |
| Menu background / item hover | `Menu.background` / `Menu.itemHover` | `#2E2E2E` / `#424242` | `#FFFFFF` / `#F5F5F5` |
| Scrollbar handle / track | `QScrollBar` `Window` `@clr-ScrollBar` (L796) / `Base` `@clr-ScrollBarBackground` (L800) | `#383838` / `#292929` | `#FFFFFF` / `#EEEEEE` |

---

## 6. Reconciliation with measured pixels

Comparison between decompiled binary values (`RobloxStudioBeta.exe`, `QtitanBase.dll`, `QtitanDocking.dll`, `QtitanRibbon.dll`) and measured guest pixels from `.studio-verify/*.png` (documented in `docs/roblox-studio-live-geometry.md`). Every row keeps decompiled provenance (IDA address / resource VA) separate from measured provenance (capture PNG filename).

### Reconciliation table

| Metric | Decompiled value (address) | Measured value (source PNG) | Verdict |
| --- | --- | --- | --- |
| Ribbon total height | `titleBarHeight = 0` (`0x00eeefee`, `QtitanRibbon.dll!0x10013510`) + `tabBarHeight` (`rowItemHeight + 2`, `0x1000f442`) + body (`max(rowItemHeight * rowItemCount, groupSizeHint)`, `0x10010190`) | `120 px` (`rows 0 to 119`; 1 px `#f3f3f3` at `y=120`, central widget starts `y=121`) (`.studio-verify/layout-ide-workspace.png`) | agree-after-explanation |
| Ribbon tab strip height | `rowItemHeight + 2`, dynamic from `QFontMetrics` + control `sizeHint()`s + `dpiScaled(4)` (`QtitanRibbon.dll!0x1000b9f0`, `0x1000f442`, `0x100134a0`) | `26 px` (`rows 0 to 25`, 1 px `#e3e3e3` bottom border at `y=25`) (`.studio-verify/layout-ide-workspace.png`) | agree-after-explanation |
| Ribbon body height | `max(rowItemHeight * rowItemCount, groupSizeHint)` (`QtitanRibbon.dll!0x10010190`), `PM_RibbonHeightCaptionGroup = fm.height() + (fm.ascent()+fm.descent())/3` (`QtitanBase.dll!0x1002e386..0x1002e3b5`) | `94 px` (`rows 26 to 119`) (`.studio-verify/layout-ide-workspace.png`) | agree-after-explanation |
| Ribbon Light colors (body, tab strip, borders, FILE, active/inactive tabs) | body `#FFFFFF`, strip `#F3F3F3`, border `#E3E3E3`, active `#FFFFFF`, inactive `#F3F3F3`, FILE hover `#92B5EF` (`QtitanRibbon.dll!0x1026e767` L250-305; `0x03fd7234`) | body `#ffffff`, strip `#f3f3f3`, borders `#e3e3e3`, active HOME `#ffffff`, inactive MODEL `#f3f3f3`, FILE `56x25 px` at `x=0` fill `#92b5ef` (`.studio-verify/layout-ide-workspace.png`, `.studio-verify/layout-file-menu.png`, `.studio-verify/layout-ribbon-model.png`) | agree |
| Active ribbon tab text color (Light) | `RibbonTab` `HighlightedText` `@clr-BrightText` (`#000000`, `styleconfig.xml` L301) and `LightTheme.json` `Ribbon.tabText-selected` (`#6692dc`, `0x03fd7234`) | `#2b579a` (`.studio-verify/layout-ide-workspace.png`, `.studio-verify/layout-ribbon-model.png`) | genuine divergence |
| Collaborate button | Dynamic right-aligned `RibbonBar` action (`0x00ef4432..0x00ef4676`), not a static XML rect | `96x23 px` at `(805, 0)`, fill `#008bea`, white text (`.studio-verify/layout-ide-workspace.png`) | agree-after-explanation |
| Vertical splitter handle | `SplitterWidth = 4 px`, `DockPanelSplitter` `Window` = `@clr-Shadow` (`#EEEEEE` Light) (`QtitanRibbon.dll!0x1026e767` L118, L842; `QtitanBase.dll!0x10022d00`; `0x03fd7234`) | `3 px` wide (`x=796` `#b6b6b6`, `x=797` `#eeeeee`, `x=798` `#ffffff`) (`.studio-verify/layout-command-bar.png`) | genuine divergence |
| Horizontal seam (Explorer / Properties) | `SplitterWidth = 4 px` (`#EEEEEE`) + 1 px `DockTitleBar` border (`#B6B6B6`) (`QtitanRibbon.dll!0x1026e767` L118, L337, L842; `0x03fd7234`) | `4 px` `#eeeeee` band (`y=354..357`) + `2 px` seam (`rows 358..359`) (`.studio-verify/layout-properties.png`, `.studio-verify/layout-command-bar.png`) | agree-after-explanation |
| Horizontal seam (Viewport / Output) | `SplitterWidth = 4 px` (`#EEEEEE`) + 1 px `DockTitleBar` border (`#B6B6B6`) (`QtitanRibbon.dll!0x1026e767` L118, L337, L842; `0x03fd7234`) | `2 px` seam (`rows 401..402`) (`.studio-verify/layout-command-bar.png`) | genuine divergence |
| Dock titlebar height and colors | Runtime `DockTitleBar::minimumSizeHint()` (`QtitanDocking.dll!0x100207c0` -> `0x10020db0..0x10020f02`); Active and Inactive `Window` = `@clr-Titlebar` (`#E3E3E3`), border `#B6B6B6` (`styleconfig.xml` L333-346; `0x03fd7234`) | `23 px` (Explorer `93..115`, Properties `360..382`, Output `403..425`), fill `#e3e3e3`, 1 px top border `#b6b6b6`, identical active/inactive (`.studio-verify/layout-explorer.png`, `.studio-verify/layout-properties.png`, `.studio-verify/layout-command-bar.png`) | agree-after-explanation |
| Document tab strip height and colors | `QTabBar` `Window` `@clr-TabBar` (`#F2F2F2`), `Base` `@clr-Tab:Selected` (`#FFFFFF`), `Dark`/`Shadow` `@clr-Border` (`#B6B6B6`), `TabBarTabHSpace = 12` (`styleconfig.xml` L349-368; `0x03fd7234`) | `26 px` (`rows 121..146`), strip `#f2f2f2`, active tab `#ffffff`, tab border `#b6b6b6` (`.studio-verify/layout-ide-workspace.png`) | agree |
| QAB icon sizes and pitch | `SmallIconSize = 16`, `ButtonIconSize = 16`, `LargeIconSize = 32`, icon-only (`styleconfig.xml` L120-122; `0x00ef3750`) | glyph bboxes `10x14`, `13x12`, `13x11 px` at `x=62, 86, 113`; pitch `24 to 26 px` (`.studio-verify/layout-ide-workspace.png`) | agree-after-explanation |
| Explorer and Properties default dock sizes | `QSize(200, 300)` (`0x00d9ce6c..0x00d9ce79`, `0x00d9ceeb..0x00d9cef8`) | Explorer alone `223x556 px`; split Explorer `223x276 px` and Properties `223x278 px` (`.studio-verify/layout-explorer.png`, `.studio-verify/layout-properties.png`, `.studio-verify/layout-command-bar.png`) | genuine divergence |
| Start Page sidebar width and colors | `width: 90`, button height `90` (`0x03ee7162`, `0x03ee1d47`); `#0074BD` inactive, `#07588C` selected (`0x03fd7234`) | `90 px` (`x=1..90`), active New `#07588c`, inactive `#0074bd` (`.studio-verify/layout-start-page.png`) | agree |
| File system menu dimensions and divider | Dynamic `sizeHint()` (`0x00ef5e60..0x00ef64ae`, `QtitanRibbon.dll!0x10042fa0`); divider `@clr-Separator` `#CCCCCC` (`0x03fd7234`) | `565x504 px`: left column `263 px`, `2 px` `#cccccc` divider (`x=263..264`), right Recent Games `300 px` (`.studio-verify/layout-file-menu.png`) | agree-after-explanation |
| Start Page login logo mark | Embedded image in `StartPageLogin.qml` (`0x03ee20cb`) | `336x34 px` at `(342, 87)` (`.studio-verify/layout-start-page-auth.png`) | agree-after-explanation |
| Per-surface font cap heights | Global `Source Sans Pro` `9 pt` (`12 px` at 96 DPI), weight `50` (File menu headers/bold items weight `75`), ribbon tabs uppercase (`0x00bfe38e..0x00bfe4bc`, `0x00eeefc0`, `QtitanDocking.dll!0x1001ff3d`, `QtitanBase.dll!0x10022aa3`, `0x10020e82`) | ribbon tabs `9 px`, dock titlebar `12 px` (`Explorer` bbox `51x12`), File menu `8 px` (`.studio-verify/layout-ide-workspace.png`, `.studio-verify/layout-command-bar.png`, `.studio-verify/layout-file-menu.png`) | agree-after-explanation |
| QML plugin load order | Static import/qmldir declaration order: `qmlplugin.dll` -> `windowplugin.dll` -> `qquicklayoutsplugin.dll` -> `qtgraphicaleffectsprivate.dll` (`0x03ee35b4`, `0x03ee7162`, `Qml/*/qmldir`) | Runtime `LoadLibraryW` order: `qquicklayoutsplugin.dll` -> `qtgraphicaleffectsprivate.dll` -> `windowplugin.dll` -> `qmlplugin.dll` (runtime guest capture log) | genuine divergence |

### Analysis of divergences and dynamic metrics

1. **Vertical splitter `3 px` vs `SplitterWidth = 4` and Viewport/Output `2 px` seam**:
   - `Office2016/styleconfig.xml` line 118 sets `SplitterWidth = 4` (`QtitanRibbon.dll!0x1026e767`), and `DockPanelSplitter` paints `QPalette::Window` (`@clr-Shadow` = `#EEEEEE` Light) in `QtitanBase.dll!0x10022d00`.
   - For Explorer/Properties, `.studio-verify/layout-properties.png` and `.studio-verify/layout-command-bar.png` confirm a `4 px` `#eeeeee` band at `y=354..357` followed by a `2 px` border seam at `y=358..359` (agree-after-explanation).
   - For the vertical splitter (`x=796` `#b6b6b6`, `x=797` `#eeeeee`, `x=798` `#ffffff`) and the Viewport/Output seam (`rows 401..402`), the narrower `3 px` / `2 px` pixel spans are a **genuine divergence, cause not statically determined** (likely 1 px frame/border overlap against adjacent `MdiSubWindowFrameWidth = 1` or child HWND clipping). Runtime check: log `DockPanelSplitter::geometry()` and `style()->pixelMetric(QStyle::PM_SplitterWidth, nullptr, splitter)` on each live splitter.
2. **Dock titlebar `23 px` height**:
   - Not a hardcoded constant. `Qtitan::DockTitleBar::minimumSizeHint()` (`QtitanDocking.dll!0x100207c0`) calls `sub_10020DB0` (`0x10020db0..0x10020f02`), which computes `max(contentH + btnMargin, layoutH + 2 * btnMargin) + layout->margin() / 2` using `QFontMetrics(parentWidget()->font())` and `PM_DockWidgetTitleBarButtonMargin = 4` (`styleconfig.xml` L345).
   - Both `Active` and `Inactive` `DockTitleBar` palettes map `Window` to `@clr-Titlebar` (`#E3E3E3` Light, `styleconfig.xml` L336 and L340), which explains why captured active and inactive dock titlebars both rendered `#e3e3e3`.
3. **Explorer and Properties `223 px` width vs `QSize(200, 300)`**:
   - `sub_D9CC70` (`0x00d9ce6c..0x00d9ce79`, `0x00d9ceeb..0x00d9cef8`) sets `QSize(200, 300)` for `explorerWidgetPanel` and `propertiesWidgetPanel`. Docked heights stretch to fill the `555 px` central height (`556 px` alone, `276 + 278 px` split).
   - The `+23 px` width delta (`223 px` vs `200 px`) is a **genuine divergence, cause not statically determined**. Runtime check: log `DockWidgetPanel::sizeHint()`, `minimumSizeHint()`, and the serialized `QSettings` layout state loaded via `DockPanelManager::loadStateFromDevice` (`0x00da7ee1`).
4. **Active ribbon tab text `#2b579a` vs `#000000` / `#6692dc`**:
   - **Genuine divergence, cause not statically determined**. Runtime check: inspect `QPalette::color(QPalette::HighlightedText)` and `QPainter::pen().color()` inside `CommonStylePrivate::drawRibbonTabShapeLabel` (`QtitanBase.dll!0x10022a00`).

### Per-surface font resolution

Every Qt widget surface in `RobloxStudioBeta.exe` shares the same `9 pt` (`12 px` em at 96 DPI) global application font (`Source Sans Pro`, `0x05837de4`, weight `50`, italic `false`, constructed at `0x00bfe38e..0x00bfe39b` and installed via `QApplication::setFont` at `0x00bfe4bc`). No per-surface `setPointSize` or `setPixelSize` override exists in `QtitanBase.dll`, `QtitanDocking.dll`, or `QtitanRibbon.dll` for any of these four surfaces (the only `setPointSize`/`setPixelSize` calls in `QtitanBase.dll` are in `SegoeMDL2Font` at `0x1001168e`/`0x10011863` for icon glyphs):

| Surface | Family | Point size | Pixel size (96 DPI) | Weight | Decompiled address | Measured pixel height reconciliation |
| --- | --- | --- | --- | --- | --- | --- |
| Ribbon tab text | `Source Sans Pro` | `9 pt` | `12 px` | `50` (Normal), uppercase | `RobloxStudioBeta.exe!0x00bfe38e..0x00bfe4bc`, `0x00eeefc0` (overrides `OfficeStyle::font` `QtitanRibbon.dll!0x100763e0`); `QtitanBase.dll!0x10022a00` (`toUpper` at `0x10022aa3`) | Measured `9 px` (`HOME`, `MODEL`, `FILE` in `.studio-verify/layout-ide-workspace.png`): all-caps strings have no descenders, so tight bbox height equals cap height (`9 px`). |
| Dock title bar text | `Source Sans Pro` | `9 pt` | `12 px` | `50` (Normal) | `QtitanDocking.dll!0x1001ff3d..0x1001ff50` (`QApplication::font("QDockWidgetTitle")`); `RobloxStudioBeta.exe!0x00bfe4bc` (no `"QDockWidgetTitle"` class override); `QtitanBase.dll!0x10016b60` | Measured `12 px` (`Explorer` bbox `51x12` in `.studio-verify/layout-command-bar.png`): `"Explorer"` contains lowercase `'p'` descender (`~9 px` cap + `~3 px` descender = `12 px` full bbox height), not a larger font. |
| Quick Access Bar buttons | `Source Sans Pro` (unused; icon-only) | `9 pt` | `12 px` | `50` (Normal) | `RobloxStudioBeta.exe!0x00ef3750`, `0x00eeefc0` | Icon-only buttons (`10x14`, `13x12`, `13x11 px` glyph bboxes in `.studio-verify/layout-ide-workspace.png`); no text labels rendered. |
| File system menu items | `Source Sans Pro` | `9 pt` | `12 px` | `50` (Normal items), `75` (Bold on `"Recent Games"` header and bold items) | `RobloxStudioBeta.exe!0x00bfe38e..0x00bfe4bc`; `QtitanBase.dll!0x10020e82`, `0x10021864`, `0x10021d8c` (`QFont::setWeight(75)`) | Measured `8 px` (`New` `20x8`, `Recent Games` `79x8` in `.studio-verify/layout-file-menu.png`): 1 px rasterizer/hinting rounding difference on a `9 pt` (`12 px` em, `~7.92 px` nominal cap) font. |

Runtime check to verify resolved family name in headless `X86HleKernel`: trace `CreateFontIndirectW` / `QFontInfo::family()` on each surface.

### QML plugin load order resolution

- **Decompiled static order** (`qmlplugin.dll` -> `windowplugin.dll` -> `qquicklayoutsplugin.dll` -> `qtgraphicaleffectsprivate.dll`): this is the **textual `import` / `qmldir` `depends` declaration order** traversed top-down from `StartPageMain.qml` (`0x03ee35b4`).
- **Runtime guest load order** (`qquicklayoutsplugin.dll` -> `qtgraphicaleffectsprivate.dll` -> `windowplugin.dll` -> `qmlplugin.dll`): this is the **true runtime `LoadLibraryW` load order** executed by `Qt5Qml.dll` `QQmlTypeLoader` as it resolves module plugins across the Start Page QML component graph.
- **Verdict**: the runtime evidence is authoritative for actual DLL load order; the static order is declaration/dependency order only.
