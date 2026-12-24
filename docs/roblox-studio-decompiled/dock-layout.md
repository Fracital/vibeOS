# Dock and layout persistence decompilation (`RobloxStudioBeta.exe` 0.578.0.5780566)

## Storage backend and serialization format

Layout state is persisted via default `QSettings()` (`HKCU\Software\Roblox\RobloxStudio` on Windows):

| Purpose | Key builder VA | Exact QSettings key | Serialization format |
|---|---|---|---|
| Docking schema revision | `0x00da22a0` | `LayoutSettings/Docking/Revision` | `int` (`0` written at `0x00da8943..0x00da8965`) |
| Main window toolbar/state | `0x00da2b70` | `LayoutSettings/<mainWindowStateKey>` | `QByteArray` from `QMainWindow::saveState(0)` (`0x00da88fe`) / `restoreState` (`0x00da7c93`) |
| Qtitan dock panel layout | `0x00da1fc0` | `LayoutSettings/Docking/0/<mode>` | `QByteArray` from `Qtitan::DockPanelManager::saveStateToDevice(&QBuffer)` (`0x00d9c48f`, `0x00da8db2`) / `loadStateFromDevice(&QBuffer)` (`0x00da7ee1`) |

`<mode>` is resolved from the static `std::map<int, QString>` at `dword_5B8560C` (initialized in `0x00521780`):
- `0` -> `"edit_"` (`0x03f570d8`)
- `1` -> `"play_"` (`0x03f570e0`)
- `2` -> `"pserv_"` (`0x03f570e8`)

## Registered dock widget IDs (`UpdateUIManager::initDockWidgetActions`, `0x00d9cc70`)

| Dock ID | Action objectName | Default size hint |
|---:|---|---|
| `0` | `toggleBasicObjectsDockAction` | default `QSize()` |
| `1` | `toggleObjectExplorerDockAction` (Explorer) | `QSize(200, ...)` |
| `2` | `togglePropertiesDockAction` (Properties) | `QSize(200, ...)` |
| `3` | `toggleOutputWindowDockAction` (Output) | default `QSize()` |
| `4` | `toggleScriptPerformanceDockAction` | default `QSize()` |
| `5` | `toggleTaskSchedulerDockAction` | default `QSize()` |
| `6` | `toggleDiagnosticsDockAction` | default `QSize()` |
| `7` | `toggleFindReplaceWidgetAction` | default `QSize()` |
| `9` | `toggleScriptAnalysisDockAction` | default `QSize()` |
| `10 (0x0A)` | `toggleCodeSnippetsDockAction` | default `QSize()` |
| `11 (0x0B)` | `toggleTeamCreateDockAction` | default `QSize()` |
| `12 (0x0C)` | `toggleScriptRecoveryDockAction` | default `QSize()` |
| `14 (0x0E)` | `toggleChatDockAction` | default `QSize()` |

(Note: 13 action names were extracted in our disassembly slice of `0x00d9cc70`; the 14th entry after `0x00d9d25b` is not enumerated here.)

## Exact answer: why Explorer and Properties are NOT visible on a clean profile

There are **two distinct gates** in the binary that prevent Explorer (`dockId = 1`) and Properties (`dockId = 2`) from appearing on a clean profile:

1. **Gate A (caller gate for `sub_DA7B30` `restoreLayout`)**:
   `sub_DA7B30` (`0x00da7b30`) has only **two** callers in the entire binary:
   - `sub_EBF170` (`0x00ebf837`): gated by `cmp byte_5844098, 0; jz loc_EBF887` (`0x00ebf6f1`). Because `byte_5844098` has compiled default `0` in `.data`, `sub_EBF170` skips `sub_DA7B30` and takes the `loc_EBF887` -> `sub_DA9D80` path instead.
   - `sub_2EF7790` (`0x02ef77ef`): gated by `byte_5844098 == 0 && dword_589D7B0 == 4` (`0x02ef77da..0x02ef77ea`) when a plugin dock widget initializes. If no built-in plugins load (e.g. missing plugin directory or 0 plugins loaded), `sub_2EF7790` is never reached, so `sub_DA7B30` never runs at all.

2. **Gate B (clean-profile fallback inside `sub_DA7B30` at `0x00da7d8e..0x00da7ea3`)**:
   Even when `sub_DA7B30` IS called on a clean profile (where `QSettings` has no saved `LayoutSettings/Docking/0/edit_` blob, so `QByteArray::size() == 0` at `0x00da7d8e`), it logs `"[FLog::StudioDockingAnalytics] No saved layout found, restoring default view"` (`0x03f58128`), re-adds the Command Bar toolbar via `sub_C0B190` (`0x00da7db8`), and then executes:
   ```cpp
   if (byte_5844098 != 0 || !sub_EC4560(mainWindow + 0x498)) {
       // close all panels in dockManager->widgetPanelList()
       sub_DA8F40(this, 1, true); // 0x00da7e90: Explorer
       sub_DA8F40(this, 2, true); // 0x00da7e9b: Properties
   }
   ```
   `sub_EC4560` (`0x00ec4560`) returns `true` whenever `*(Qtitan::DockWidgetPanel**)(mainWindow + 0x498 + 0x198)` is non-null and `!isClosed()`. When that panel is open and `byte_5844098 == 0`, `sub_DA7B30` jumps directly to `0x00da7ea3`, **skipping `sub_DA8F40(1, true)` (Explorer) and `sub_DA8F40(2, true)` (Properties)**.

## Overlap with `/home/dev/src/holyWisp/src/studio_decomp/`

`ui/mainwindow_docks.c` exists on disk (not linked into `studio_decomp.wasm`); it covers `MainWindow` dock init helpers but does not replace `sub_DA7B30` / `sub_DA8680` / `sub_DA8F40` persistence.

## What a WASM port must reproduce

- [ ] Per-mode layout slots (`edit_`, `play_`, `pserv_`) persisted to browser storage (IndexedDB / localStorage) under `LayoutSettings/Docking/0/<mode>`.
- [ ] Default clean-profile layout that unconditionally shows Explorer (`id=1`, right/left 200px default) and Properties (`id=2`, 200px default) when opening a place, without being blocked by the StartPage gate (`0x00da7dd6`) or plugin-load gate (`0x02ef77e3`).
- [ ] `-resetLayout` (`0x0078d190`, ref `0x0078d35d`) clearing saved layout keys and restoring defaults.
- [ ] Dock toggle actions for all 14 dock IDs registered in `0x00d9cc70`.
