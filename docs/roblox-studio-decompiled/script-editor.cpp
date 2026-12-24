// Decompiled C++ reference for RobloxStudioBeta.exe 0.578.0.5780566 (PE32 i386, ImageBase 0x00400000)
// Subsystem: Script Editor (QPlainTextEdit -> PlainTextEdit -> DebuggerClientView -> ScriptEditor -> StudioScriptEditor)
// Backing text buffer and undo stack verified in staged Qt5Gui.dll (ImageBase 0x10000000).

#include <cstdint>

// ============================================================================
// 1. StudioScriptEditor::StudioScriptEditor (0x00b15580, vtable 0x03f23da4)
//    Base chain: QPlainTextEdit -> RBX::ScriptEditor::PlainTextEdit (0x03f5e7b4)
//                -> RBX::ScriptEditor::DebuggerClientView (0x03f5e8b8)
//                -> RBX::ScriptEditor::ScriptEditor (0x03f5eab4)
//                -> StudioScriptEditor (0x03f23da4, secondary vtables +0x08 0x03f23ee0, +0x18 0x03f23f00)
// ============================================================================
void* /* __thiscall */ StudioScriptEditor_ctor_00b15580(void* self_plus_18, void* arg0, void* arg1) {
    // 0x00b155af: call RBX::ScriptEditor::ScriptEditor base ctor (0x00e1f3d0)
    // 0x00b155bb: QPlainTextEdit* base = (QPlainTextEdit*)((char*)self_plus_18 - 0x18);
    // 0x00b155b6..0x00b155d7: base->setObjectName(QString::fromAscii_helper("ScriptTextEditor", 16)); // 0x03f240dc
    // 0x00b155ed..0x00b1561b: alloc 0x3C bytes -> unk_B20A10(base, base), stored at self_plus_18 + 0x65C
    // 0x00b15612..0x00b15661: alloc 0x74 bytes -> unk_B1DAC0(base, *(self_plus_18 + 0x65C) + 8), stored at self_plus_18 + 0x64C
    // 0x00b15667: call unk_B22420(*(self_plus_18 + 0x65C), *(self_plus_18 + 0x64C))
    // 0x00b156c0: QObject::connectImpl(aux_64C, sig_2E3D550, base, slot_B154A0, ...)
    // 0x00b1571b: QObject::connectImpl(aux_64C, sig_2E3D590, base, slot_B15440, ...)
    return self_plus_18;
}

// ============================================================================
// 2. StudioScriptEditor::keyPressEvent (0x00b16060, vtable 0x03f23da4 slot 21 / +0x54)
//    Overrides RBX::ScriptEditor::ScriptEditor::keyPressEvent (0x00e1ff30, vtable 0x03f5eab4 slot 21 / +0x54)
//    Which delegates to QPlainTextEdit::keyPressEvent (thunk 0x014c3a91 -> Qt5Widgets.dll)
// ============================================================================
// Hex-Rays decompilation excerpt of RBX::ScriptEditor::ScriptEditor::keyPressEvent (0x00e1ff30..0x00e2083e):
int /* __thiscall */ ScriptEditor_keyPressEvent_00e1ff30(uintptr_t self, void* keyEvent) {
    // 0x00e1ff67..0x00e1ff9d: telemetry timer guard (qword_5B862C0)
    // 0x00e1ffc9..0x00e1ffd0: if (byte_58453AC != 0) checks *(char**)(*(uintptr_t*)(self + 0x31C) + 0x2A4)
    // Handles Studio editor shortcuts, autocomplete/LSP popup forwarding, auto-indent, bracket matching,
    // and then forwards normal text entry and navigation to QPlainTextEdit::keyPressEvent (0x014c3a91),
    // which mutates QPlainTextEdit::document() (QTextDocument*) through QTextCursor.
    (void)self;
    (void)keyEvent;
    return 0;
}

// ============================================================================
// 3. Qt5Gui.dll QTextDocument / QTextDocumentPrivate text buffer & undo stack
//    Verified directly from machine code in /home/dev/.cache/vibeos-roblox-studio/stage/Qt5Gui.dll
//    ImageBase = 0x10000000
// ============================================================================
struct QTextDocumentPrivate_Qt5152_VerifiedOffsets {
    uint8_t  _qobject_private[0x34]; // +0x00..+0x33: QObjectPrivate base (exact fields not enumerated)
    void*    text_qstring_data;      // +0x34: QString text (UTF-16 QChar backing buffer; read at 0x100f6a80 via lea ecx, [esi+0x34])
    uint8_t  _pad_38[0x04];          // +0x38..+0x3B
    void*    undoStack_qvector_data; // +0x3C: QVector<QTextUndoCommand> undoStack (size at *(int*)(ptr + 4); verified at 0x1000f660, 0x100f3b40)
    uint8_t  undoEnabled;            // +0x40: bool undoEnabled (verified at 0x1000f660, 0x1000f680)
    uint8_t  _pad_41[0x03];          // +0x41..+0x43
    int32_t  undoState;              // +0x44: int undoState (current index into undoStack; verified at 0x1000f660, 0x1000f680)
    uint8_t  _pad_48[0x40];          // +0x48..+0x87
    void*    fragments_map_data;     // +0x88: QFragmentMap<QTextFragmentData> fragments (32-byte RB-tree nodes; verified at 0x10011e50, 0x100f6a80)
    void*    blocks_map_data;        // +0x8C: QFragmentMap<QTextBlockData> blocks (blockCount at *(int*)(ptr + 0x0C); verified at 0x100e9440)
};

// Qt5Gui.dll 0x1000f680 (?availableUndoSteps@QTextDocumentPrivate@@QBEHXZ):
//   cmp byte ptr [ecx+40h], 0; jz ret_zero; mov eax, [ecx+44h]; ret
// Qt5Gui.dll 0x1000f660 (?availableRedoSteps@QTextDocumentPrivate@@QBEHXZ):
//   cmp byte ptr [ecx+40h], 0; jz ret_zero; mov eax, [ecx+3Ch]; mov eax, [eax+4]; sub eax, [ecx+44h]; add eax, -1; max(0, eax)
// Qt5Gui.dll 0x100e9440 (?blockCount@QTextDocument@@QBEHXZ):
//   mov eax, [ecx+4]; mov eax, [eax+8Ch]; mov eax, [eax+0Ch]; ret
// Qt5Gui.dll 0x10011e50 (QTextDocumentPrivate::length, tail-jumped from QTextDocument::characterCount 0x100e9500):
//   mov esi, [ecx+88h]; walks QFragmentMap<QTextFragmentData> root (node stride = 32 bytes, shl eax, 5).
