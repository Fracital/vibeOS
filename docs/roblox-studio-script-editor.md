# Roblox Studio script editor and Command Bar (`RobloxStudioBeta.exe` 0.578.0.5780566)

Verified from staged `RobloxStudioBeta.exe` (PE32 i386, ImageBase `0x00400000`, version `0.578.0.5780566`), `Qt5Gui.dll` (ImageBase `0x10000000`), `Qt5Widgets.dll`, and live guest execution in vibeOS `X86HleKernel` against `baseplate.rbxlx` (`HelloScript`).

## 1. Script editor class hierarchy

This build contains zero Scintilla references (`find("Scintilla")` = 0 matches). The editor is a custom Qt5 `QPlainTextEdit` subclass backed by `QTextDocument`:

1. `QPlainTextEdit` (`Qt5Widgets.dll`, constructor IAT `0x03510488`, 6 total call sites in the binary)
2. `RBX::ScriptEditor::PlainTextEdit` (vtable `0x03f5e7b4`, constructor call at `0x00e775a5`)
3. `RBX::ScriptEditor::DebuggerClientView` (vtable `0x03f5e8b8`, constructor call at `0x00e12250`)
4. `RBX::ScriptEditor::ScriptEditor` (vtable `0x03f5eab4`)
5. `StudioScriptEditor` (primary vtable `0x03f23da4`, constructor `0x00b15580`, calls `QObject::setObjectName("ScriptTextEditor")` from `0x03f240dc`)
6. Document wrapper: `RobloxScriptDoc` (`IRobloxDoc` subclass, vtables `0x03f22c64` / `0x03f22ca4`, `doHandleAction` at `0x00b03930`, signal `scriptModifiedStatusChanged(scriptName, modified)`)

Keystroke dispatch chain:
- `StudioScriptEditor::keyPressEvent` (`0x00b16060`, vtable `0x03f23da4` slot 21 / `+0x54`)
- `RBX::ScriptEditor::ScriptEditor::keyPressEvent` (`0x00e1ff30`, vtable `0x03f5eab4` slot 21 / `+0x54`)
- `QPlainTextEdit::keyPressEvent` (`0x014c3a91` thunk -> `Qt5Widgets.dll`) -> `QTextCursor` edit on `QPlainTextEdit::document()`

## 2. `QTextDocumentPrivate` guest memory layout

`QPlainTextEdit::document()` returns `QTextDocument*`. `QTextDocument::d_ptr` sits at `+0x04` and points to `QTextDocumentPrivate` (`Qt5Gui.dll` ImageBase `0x10000000`):

| Offset | Field | Type | Binary reference |
|---:|---|---|---|
| `+0x34` | `text` | `QString` (UTF-16 `QChar` backing store, `QArrayData` `{ ref, size, alloc, offset=16 }`) | `0x100f6a80` (`QTextDocumentPrivate::plainText`) |
| `+0x3C` | `undoStack` | `QVector<QTextUndoCommand>` (`size` at `*(int*)(ptr + 4)`) | `0x1000f660`, `0x100f3b40` |
| `+0x40` | `undoEnabled` | `bool` | `0x1000f680` |
| `+0x44` | `undoState` | `int32_t` (cursor index into `undoStack`) | `0x1000f680` |
| `+0x88` | `fragments` | `QFragmentMap<QTextFragmentData>` (32-byte RB-tree nodes) | `0x10011e50` |
| `+0x8C` | `blocks` | `QFragmentMap<QTextBlockData>` (`blockCount` at `*(int*)(ptr + 0x0C)`) | `0x100e9440` |

## 3. Command Bar and Output panel pipeline

- Command Bar toolbar lives at `RobloxMainWindow + 0x3FC` (`UpdateUIManager::resetCommandBarToolbar` `0x00c0b190`, `Qt::BottomToolBarArea = 8`).
- Security identities in `0x00ed6310`: `GameScript = 2`, `CommandBar = 4`, `ElevatedStudioPlugin = 6`.
- `RBX::LSP::ScriptDocument` (`0x00ce9d20`, vtable `0x03f4b038`) sets document name `"CommandBar"` when `isCommandBar != 0`; evaluation runs through `0x0163d360` into `RBX::ScriptContext` (vtable `0x04a0c7e0`, CommandBar check at `0x014ebf00`).
- Output bus: `RBX::StandardOutMessage` (`0x03e3305c`, registered at `0x007ad1a7`) and `RBX::StandardOutVariantMessage` (`0x03e3303c`, registered at `0x007ad131`) feed `SystemOutputController` (vtable `0x04d73178`, `metaObject` `0x031fa030`, `qt_metacall` `0x031fa050`) and `OutputWidgetRibbon` (vtable `0x04d73a14`).

## 4. Measured guest window tree, geometry, and DOM mapping

Measured in `X86HleKernel` (`baseplate.rbxlx` open, `1024x708` main window):

| Surface | HWND chain (`parent -> child`) | Window class | Rect (`x, y, w x h`) | Host DOM node |
|---|---|---|---|---|
| Main window | `0x0 -> 0x10024` | `Qt5159QWindowIcon` | `0, 0, 1024x708` | Primary `.w32-window` |
| Central document host (without Command Bar) | `0x10024 -> 0x10060 -> 0x10064 -> 0x10068 -> 0x1006c` | `Qt5159QWindowIcon` | `0, 121, 1024x555` (or `798x555` with Explorer) | `.w32-custom-child` + `.w32-child-canvas` |
| Central document host (with Command Bar + Output) | `0x10024 -> 0x10060 -> 0x10064 -> 0x10090 -> 0x10068 -> 0x1006c` | `Qt5159QWindowIcon` | `0x10060`: `0, 121, 1024x533`; `0x1006c`: `0, 121, 798x307` | `.w32-custom-child` + `.w32-child-canvas` |
| Command Bar | Qt alien widget inside `0x10024` (no separate child HWND) | `QToolBar` (`commandToolBar`) | `0, 654, 1024x22` (shrinks `0x10060` height `555 -> 533` px) | Primary `0x10024` canvas |
| Explorer dock | `0x10064 -> 0x10088 -> 0x10028` | `Qt5159QWindowIcon` | `0x10088`: `797, 91, 231x567`; `0x10028`: `797, 91, 223x534` | `.w32-custom-child` + `.w32-child-canvas` |
| Output dock | `0x10090 -> 0x1008c -> 0x10050` | `Qt5159QWindowIcon` | `0x1008c`: `-4, 401, 806x257`; `0x10050`: `-4, 401, 798x224` | `.w32-custom-child` + `.w32-child-canvas` |

## 5. Measured guest run evidence

- **Place open**: `baseplate.rbxlx` (`818` bytes, SHA-256 `afdf9ddae4d8ed135f92b13c585b7547583e4f462bad03badec521c7cd18f460`) opened cleanly through Qt's `QFileDialog` (`0x10080`) with zero error modal (`RobloxIDEDoc::open -> Open Success -> RobloxMainWindow::showTabWidgets`, title `C:\Users\user\AppData\Local\baseplate.rbxlx - Roblox Studio`).
- **Guest script source in heap**: `HelloScript` UTF-8 source (`print("Hello from vibeOS Roblox Studio")`) present at guest addresses `0x3c11afd7`, `0x3c138b77`, `0x3c138e77`.
- **Command Bar syntax coloring and framebuffer delta**: typing `print("vibeos_cmdbar_ok")` via `WM_CHAR` produced `fbDelta = 45` and rendered live Luau syntax coloring (blue `print`, purple string literal) in the bottom Command Bar strip (`.studio-verify/probe-03-model-advanced.png`).
- **`QTextDocumentPrivate + 0x34` guest memory readback**: typing into the focused editor produced `fbDelta = 24` and populated `QTextDocumentPrivate` at `0x3c02373c` (`+0x34` `QArrayData` at `0x3f4f4a00`) with UTF-16LE bytes `200076006900620065006f0073005f007200650061006c005f0065006400690074005f006f006b00` (`" vibeos_real_edit_ok"`).
- **Qt5 shifted-key doubling defect observed**: sending `WM_KEYDOWN(VK_SHIFT) + WM_KEYDOWN(vk) + WM_CHAR(ch)` into Qt5 caused every shifted character to double (`CC::/RRobloxSStudio/PPlaces/baseplate.rbxlx` in `.studio-verify/probe-00b-qfiledialog-typed.png`). Sending `WM_CHAR` directly produced clean text with zero doubling.
- **Reachability from current Start Page**: the Script Editor and Command Bar require an open place (`RobloxIDEDoc`), so they are reachable from the Start Page via `FILE -> Open from File...` (`0x10080` `QFileDialog`) without requiring ANGLE or the Start Page card grid.

## 6. Live place staging

Both `Places/baseplate.rbxlx` (`818` bytes, SHA-256 `afdf9ddae4d8ed135f92b13c585b7547583e4f462bad03badec521c7cd18f460`) and `Places/Crossroads-0578.rbxl` (`1,254,774` bytes, SHA-256 `5f34bb3f8af7636874f60a29451db9faa8be6f2bc9ad7fef777ab25dc955b824`) are staged in:
- `/home/dev/.cache/vibeos-roblox-studio/stage/Places/`
- `public/app-bundles/roblox-studio/manifest.json` + `chunks/`
- `dist/app-bundles/roblox-studio/manifest.json` + `chunks/`
- `edge:/var/www/roblox/dist/roblox-studio/manifest.json` + `chunks/` (`https://roblox.in.net/roblox-studio/manifest.json`, verified HTTP 200 and exact SHA-256 via `curl`).
