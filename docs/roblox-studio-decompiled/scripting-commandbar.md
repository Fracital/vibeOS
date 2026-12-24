# Scripting runtime, Command Bar, and Output panel (`RobloxStudioBeta.exe` 0.578.0.5780566)

## Command Bar UI and execution path

1. **Toolbar placement**:
   - `RobloxMainWindow` owns the Command Bar `QToolBar*` at `mainWindow + 0x3FC` (re-attached to `Qt::BottomToolBarArea = 8` in `UpdateUIManager::resetCommandBarToolbar` `0x00c0b190`).
   - Internal security-level selector `sub_ED6310` (`0x00ed6310`) creates a `QComboBox` at `mainWindow + 0x540` with security identities:
     - `"ElevatedStudioPlugin"` -> `6`
     - `"CommandBar"` -> `4`
     - `"GameScript"` -> `2`
   - `RobloxMainWindow` registers `viewCommandBarAction` (`0x03f38e04`) and `focusOnCommandBarAction` (`0x03f71b18`).
2. **CommandBar script document and evaluation**:
   - `RBX::LSP::ScriptDocument` (`0x00ce9d20`, vtable `0x03f4b038`) sets its document name to `"CommandBar"` (`0x03f4b1e4`) when `isCommandBar != 0` (else `"FragmentScript"`).
   - Expression/command evaluation in debugger/CommandBar context runs through `sub_163D360` (`0x0163d360`, references `"watch"`, `"hover"`, `"CommandBar"` at `0x0163d6bd`).
   - File script execution action `"executeScriptAction"` (`0x03f3c18c`) is dispatched via `RobloxIDEDoc::doHandleAction` (`0x00c2da60`, ref `0x00c2e417`).
3. **ScriptContext & Luau VM**:
   - `RBX::ScriptContext` (vtable `0x04a0c7e0`, secondary `+0x68` `0x04a0c8b4`, RTTI TD `0x059ab2a0`, descriptor init `0x014d91e0`) owns the Luau VM state.
   - `sub_14EBF00` (`0x014ebf00`, ref `0x014ec0c1`) enforces CommandBar identity (`"dumpheap can only be called from CommandBar"` at `0x04a0d514`).
   - Note: exact Luau compiler entry point (`Luau::compile` / `luau_load` VA inside `ScriptContext::executeInNewThread`) was **not determined** in this pass because Luau symbols are stripped and require tracing `ScriptContext` callers from `0x014d91e0`..`0x01510000`.

## Output panel message pipeline

- Lua `print` / `warn` / `error` and engine logs emit `RBX::StandardOutMessage` (`0x03e3305c`, Qt metatype registered at `0x007ad1a7`) and `RBX::StandardOutVariantMessage` (`0x03e3303c`, registered at `0x007ad131`) via `RBX::StandardOut`.
- `SystemOutputController` (vtable `0x04d73178`, secondary `+0x08` `0x04d73230`, `metaObject` `0x031fa030`, `qt_metacall` `0x031fa050`, dtor `0x02db09d0`) and `OutputWidgetRibbon` (vtable `0x04d73a14`, secondary `+0x08` `0x04d73acc`) receive batched output messages and update the Output dock (`dockId = 3`, `toggleOutputWindowDockAction`).
- Note: the exact slot address of `SystemOutputController::onBatchViewUpdate` inside `qt_static_metacall` (`0x031fa050`) was **not determined** (would require reading the `QMetaObject` stringdata table referenced by `0x031fa030`).

## Overlap with `/home/dev/src/holyWisp/src/studio_decomp/`

**Partial overlap**:
- `engine_surfaces/luau_script_context.c` exports `rbx_script_context_desc_init`, `rbx_script_debugger_set_breakpoint_impl` (`0x0177cea0`), `rbx_script_debugger_set_breakpoint_reg` (`0x005ea6e0`), `rbx_script_editor_service_desc_init`, and `rbx_luau_require_handler`.
- Command Bar UI, `SystemOutputController`, and `StandardOut` message dispatch are **not** in `studio_decomp`.

## What a WASM port must reproduce

- [ ] Luau compiler + VM (`luau_compile` -> `luau_load` -> `lua_resume`) with Studio security identities (`GameScript = 2`, `CommandBar = 4`, `ElevatedStudioPlugin = 6`).
- [ ] Command Bar input box submitting Luau chunks at identity `4` (`CommandBar`) against the active `DataModel` / `ScriptContext`.
- [ ] `StandardOut` message bus carrying `{type: Output|Info|Warning|Error, timestamp, text, scriptContext}` records into the Output dock (`dockId = 3`) with batching, Clear, Copy, Select All, and filter controls.
