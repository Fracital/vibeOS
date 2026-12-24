// Decompiled C++ reference for RobloxStudioBeta.exe 0.578.0.5780566 (PE32 i386, ImageBase 0x00400000)
// Subsystem: Scripting Runtime, Command Bar & Output Panel
// Note: Additional ScriptContext / Luau descriptor & debugger functions exist in
//       /home/dev/src/holyWisp/src/studio_decomp/engine_surfaces/luau_script_context.c.

#include <cstdint>

// ============================================================================
// 1. RobloxMainWindow::setupCommandBarSecurityCombo (sub_ED6310 @ 0x00ed6310)
//    Only enabled when internal check unk_1932D60() != 0 (0x00ed632e).
//    Creates a QComboBox (vtable 0x03f04000, stored at this+0x540) inside the
//    CommandBar QToolBar (this+0x3FC) with security identity levels:
//      - "ElevatedStudioPlugin" -> identity 6 (0x00ed634f)
//      - "CommandBar"           -> identity 4 (0x00ed6369)
//      - "GameScript"           -> identity 2 (0x00ed6380)
// ============================================================================

// ============================================================================
// 2. RBX::LSP::ScriptDocument::ScriptDocument (sub_CE9D20 @ 0x00ce9d20)
//    vtable 0x03f4b038 (Described<ScriptDocument, Instance> 0x03f4af64).
//    Sets Name to "CommandBar" (0x03f4b1e4) when isCommandBar != 0, or
//    "FragmentScript" (0x03f4b1f0) otherwise (0x00ce9dd0..0x00ce9de8).
//    Throws "Attempt to use a closed document" (0x03f4abd0) if doc pointers are null.
//    Connects two signal handlers: unk_CEB7F0 (0x00ce9e98) and unk_CEBA30 (0x00ce9f80).
// ============================================================================

// ============================================================================
// 3. Debugger / CommandBar evaluation path (sub_163D360 @ 0x0163d360)
//    Handles expression evaluation ("watch", "hover", "CommandBar" at 0x0163d6bd)
//    against the active Lua state or paused debugger stack frame.
// ============================================================================

// ============================================================================
// 4. ScriptContext reflection & runtime (vtable 0x04a0c7e0, secondary +0x68 0x04a0c8b4)
//    - Class descriptor init: sub_14D91E0 (0x014d91e0, also in studio_decomp as rbx_script_context_desc_init)
//    - CommandBar-only built-in check: sub_14EBF00 (0x014ebf00, ref 0x014ec0c1:
//      "dumpheap can only be called from CommandBar" at 0x04a0d514)
//    - Execute Script action: RobloxIDEDoc::doHandleAction (0x00c2da60, ref 0x00c2e417 "executeScriptAction")
// ============================================================================

// ============================================================================
// 5. Output Panel message bus
//    - RBX::StandardOutMessage (0x03e3305c, registered at 0x007ad1a7) and
//      RBX::StandardOutVariantMessage (0x03e3303c, registered at 0x007ad131)
//      carry print/warn/error/info output from Lua/ScriptContext to Qt UI.
//    - SystemOutputController (vtable 0x04d73178, secondary +0x08 0x04d73230;
//      metaObject 0x031fa030, qt_metacast 0x031fa0c0, qt_metacall 0x031fa050, dtor 0x02db09d0)
//      and OutputWidgetRibbon (vtable 0x04d73a14, secondary +0x08 0x04d73acc)
//      consume StandardOut messages and render them in the Output dock (dockId = 3,
//      toggleOutputWindowDockAction in 0x00d9cc70).
// ============================================================================
