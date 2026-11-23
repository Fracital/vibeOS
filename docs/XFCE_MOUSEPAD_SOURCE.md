# Xfce Mousepad editor context menu audit

## Upstream reference

The source reference for this feature is
[Xfce Mousepad](https://gitlab.xfce.org/apps/mousepad), mirrored at
[`xfce-mirror/mousepad`](https://github.com/xfce-mirror/mousepad).
The inspected mirror HEAD was commit
`6c7955f04fe6e25ce7e9b4c396c05300ef99f813`.
Relevant source file and locations:

- `mousepad/mousepad-window.c:596-608` registers Undo, Redo, Cut, Copy,
  Paste, Delete Selection and Select All as real editing actions.
- `mousepad/mousepad-window.c:3330-3365` enables Cut and Copy only when the
  active editor text view has a selection. It also accounts for focus.
- `mousepad/mousepad-window.c:3429-3461` derives Undo and Redo action
  sensitivity from the `GtkSourceBuffer` undo manager.
- `mousepad/mousepad-window.c:3775-3790` connects the text view's popup
  lifecycle to the editor's context menu.
- `mousepad/mousepad-window.c:5076-5269` routes editing commands into the
  active text view and its clipboard and selection operations.

Mousepad uses `GtkSourceView` and GTK menus. vibeOS's Text Editor is a
native browser textarea and is intentionally not represented as running
GTK or the original Mousepad source.

## Implemented in vibeOS

`src/dom/apps.ts`, inside `openTextEditor()`, installs a textarea-specific
right-click popup exposing Undo, Redo, Cut, Copy, Paste, Delete, and Select
All. The browser's native textarea undo history powers Undo and Redo;
the commands are disabled when the browser reports no available history.
Cut and Copy require a nonempty selection. Delete removes the selection
or the next character at the caret, and is disabled at the end of the
document when nothing is selected. Select All is disabled on an empty
or already fully selected document.

The implementation preserves the selected range before a right-click can
move the caret, so using a popup item never inadvertently edits a different
selection. Edit commands restore textarea focus, operate on the original
selection, and update line numbers, the modified title marker, and Markdown
preview through the existing editor rendering flow.

Cut and Copy attempt Chrome's native clipboard commands first, retaining
native undo for Cut. Paste reads `navigator.clipboard`, the same browser
clipboard integration already used by the editor. Paste remains disabled
until a nonempty clipboard read succeeds; permission denial does not alter
the document, and Ctrl+V continues to use normal browser behavior.
If Chrome refuses a native insert, the editor uses a textarea range
replacement and dispatches the corresponding input event. This fallback
does not claim native undo support beyond what Chrome supplies.

The popup uses actual enabled/disabled buttons with `role="menu"` and
`role="menuitem"`, keyboard access via Shift+F10 and the Context Menu key,
Arrow Up/Down focus navigation, Escape dismissal, and viewport-constrained
positioning. The scoped styles are in `src/dom/apps.css`. The existing
File/Edit/View/Format toolbar, open/save, unsaved-close confirmation,
line numbers, Markdown editing and preview are retained.

## Real Chromium tests

`tooling/smoke-editor-context.mjs` opens the actual Text Editor through the
desktop Applications menu in a disposable tab of the already-running Chrome
instance. CDP pointer and keyboard events test empty-menu disabled states,
native Undo/Redo, selection-preserving right-click, Cut and Delete with
subsequent Undo, forward Delete at the caret, Copy without mutation,
Select All, Shift+F10, Context Menu key, arrow-key focus navigation,
Escape restoration, and context menu bounds at a 490 x 355 viewport.
The test also uses File > Save and confirms modified-document close
confirmation and existing Markdown preview controls still function.

In the shared headless Chromium session, direct clipboard readback can
return `NotAllowedError` because permission has not been granted. The
test verifies Paste is disabled in that case and exercises the Paste code
path with a scoped, restored clipboard API fixture in the same real
browser tab. **This does not prove external OS clipboard permission or
host clipboard access**. No new browser instance, profile, or CDP port
is started, and the disposable tab closes after the smoke run.

To repeat against the running dev server and Chrome CDP endpoint:

```sh
node tooling/smoke-editor-context.mjs
```

## Remaining differences

GTK Mousepad includes GtkSourceView syntax highlighting, source-buffer
undo grouping, language modes, multiple documents, and native desktop
clipboard integration. The vibeOS Text Editor remains a single-document
textarea with Markdown preview and browser Clipboard API permissions.
Those differences are deliberate scope boundaries for this contextual
editing task.
