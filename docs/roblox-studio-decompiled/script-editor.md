# Script editor decompilation (`RobloxStudioBeta.exe` 0.578.0.5780566)

## Editor implementation identity

This build does **not** use Scintilla (0 references in `RobloxStudioBeta.exe`). The script editor is a custom Qt5 widget subclassing `QPlainTextEdit` backed by `QTextDocument` (`Qt5Widgets.dll` and `Qt5Gui.dll`).

## Class hierarchy and vtables

1. `QPlainTextEdit` (`Qt5Widgets.dll`)
2. `RBX::ScriptEditor::PlainTextEdit` (vtable `0x03f5e7b4`, RTTI `.?AVPlainTextEdit@ScriptEditor@RBX@@`)
3. `RBX::ScriptEditor::DebuggerClientView` (vtable `0x03f5e8b8`, RTTI `.?AVDebuggerClientView@ScriptEditor@RBX@@`)
4. `RBX::ScriptEditor::ScriptEditor` (vtable `0x03f5eab4`, RTTI `.?AVScriptEditor@0RBX@@`)
5. `StudioScriptEditor` (primary vtable `0x03f23da4`, secondary vtables `+0x08` `0x03f23ee0`, `+0x18` `0x03f23f00`, RTTI `.?AVStudioScriptEditor@@` TD `0x058b7fd0`; constructor `0x00b15580` sets `QObject::setObjectName("ScriptTextEditor")` from `0x03f240dc`).
6. Document wrapper: `RobloxScriptDoc` (vtables `0x03f22c64` at `+0x00`, `0x03f22ca4` at `+0x08`, RTTI TD `0x058b756c`, action dispatch `0x00b03930`).

## Keystroke call graph

```
QPlainTextEdit / QWidget key event
  -> StudioScriptEditor::keyPressEvent (0x00b16060, vtable 0x03f23da4 slot 21 / +0x54)
     -> RBX::ScriptEditor::ScriptEditor::keyPressEvent (0x00e1ff30, vtable 0x03f5eab4 slot 21 / +0x54)
        -> QPlainTextEdit::keyPressEvent (thunk 0x014c3a91 -> Qt5Widgets.dll)
           -> QTextCursor edit on QPlainTextEdit::document() (QTextDocument*)
```

Other verified `ScriptEditor` (`0x03f5eab4`) virtual overrides:
- `event` (`+0x10`): `0x00e1c390`
- `eventFilter` (`+0x14`): `0x00e1c4e0`
- `timerEvent` (`+0x18`): `0x00e26eb0`
- `mousePressEvent` (`+0x40`): `0x00e20ae0`
- `mouseReleaseEvent` (`+0x44`): `0x00e20c90`
- `mouseDoubleClickEvent` (`+0x48`): `0x00e20840`
- `mouseMoveEvent` (`+0x4c`): `0x00e20950`
- `focusInEvent` (`+0x5c`): `0x00e1c9f0` (`StudioScriptEditor` overrides at `0x00b152e0`)
- `focusOutEvent` (`+0x60`): `0x00e1cb50`
- `paintEvent` (`+0x6c`): `0x00e23310`
- `moveEvent` (`+0x70`): `0x00e20e70`
- `resizeEvent` (`+0x74`): `0x00e25cf0` (`StudioScriptEditor` overrides at `0x00b16a90`)
- `createMimeDataFromSelection` (`+0xc8`): `0x00e1b800`
- `insertFromMimeData` (`+0xd0`): `0x00e1fc80`

## Text buffer and undo/redo data structures (verified from `Qt5Gui.dll`)

`QPlainTextEdit::document()` (`0x05800b52`) returns a `QTextDocument*`. `QTextDocument::d_ptr` is at `+0x04` and points to `QTextDocumentPrivate`.

Verified `QTextDocumentPrivate` offsets (from `Qt5Gui.dll`, ImageBase `0x10000000`):

| Offset | Field | Type | Verification source |
|---:|---|---|---|
| `+0x34` | `text` | `QString` (UTF-16 `QChar` backing store) | `QTextDocumentPrivate::plainText` (`0x100f6a80`, `lea ecx, [esi+0x34]`) |
| `+0x3C` | `undoStack` | `QVector<QTextUndoCommand>` (`size` at `*(int*)(ptr + 4)`) | `availableRedoSteps` (`0x1000f660`), `clearUndoRedoStacks` (`0x100f3b40`) |
| `+0x40` | `undoEnabled` | `bool` | `availableUndoSteps` (`0x1000f680`), `availableRedoSteps` (`0x1000f660`) |
| `+0x44` | `undoState` | `int32_t` (cursor index into `undoStack`) | `availableUndoSteps` (`0x1000f680`), `availableRedoSteps` (`0x1000f660`) |
| `+0x88` | `fragments` | `QFragmentMap<QTextFragmentData>` (32-byte RB-tree nodes, `shl eax, 5`) | `QTextDocumentPrivate::length` (`0x10011e50`), `plainText` (`0x100f6a80`) |
| `+0x8C` | `blocks` | `QFragmentMap<QTextBlockData>` (`blockCount` at `*(int*)(ptr + 0x0C)`) | `QTextDocument::blockCount` (`0x100e9440`) |

How text grows and how undo/redo works:
- Text is stored in a piece-table: `QString text` (`+0x34`) is an append-growing UTF-16 `QChar` buffer, indexed by red-black tree nodes in `fragments` (`+0x88`, 32-byte nodes) and line/paragraph boundaries in `blocks` (`+0x8C`).
- Undo/redo is tracked in `undoStack` (`+0x3C`, `QVector<QTextUndoCommand>`) with current position `undoState` (`+0x44`). `availableUndoSteps()` returns `undoEnabled ? undoState : 0`; `availableRedoSteps()` returns `undoEnabled ? max(0, undoStack.size - undoState - 1) : 0`.
- Studio also calls `QTextDocument::clearUndoRedoStacks` (`0x009cd9bf` inside `0x009cd5c0`), `QTextDocument::undo` (`0x009cdbca`, `0x009cdcd9` inside `0x009cdae0`), and `QTextDocument::availableUndoSteps` (`0x009cdc76`, `0x009cdcc7` inside `0x009cdae0`).

## Overlap with `/home/dev/src/holyWisp/src/studio_decomp/`

None. `studio_decomp` does not include `QPlainTextEdit`, `ScriptEditor`, or `StudioScriptEditor` (only `rbx_script_editor_service_desc_init` in `engine_surfaces/luau_script_context.c`).

## What a WASM port must reproduce

- [ ] Piece-table or gap/rope UTF-16 (or UTF-8 with UTF-16 offset mapping for LSP) text buffer with line-block index (`blockCount`, `findBlockByLineNumber`, `characterCount`, `toPlainText`).
- [ ] Linear `undoStack` + `undoState` index supporting grouped edits, `undo()`, `redo()`, `clearUndoRedoStacks()`, `availableUndoSteps()`, `availableRedoSteps()`, and `contentsChange(pos, charsRemoved, charsAdded)` notifications for LSP `TextDocument_didChange`.
- [ ] Keystroke pipeline matching `StudioScriptEditor::keyPressEvent` (`0x00b16060`) -> `ScriptEditor::keyPressEvent` (`0x00e1ff30`) -> base plain-text edit (tab/indent, bracket pair, autocomplete accept/dismiss, clipboard copy/paste).
- [ ] Sync back to `LuaSourceContainer.Source` on edit / document commit.
