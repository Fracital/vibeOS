// Decompiled C++ reference for RobloxStudioBeta.exe 0.578.0.5780566 (PE32 i386, ImageBase 0x00400000)
// Subsystem: Dock & Layout Persistence (UpdateUIManager + Qtitan::DockPanelManager + QSettings)

#include <cstdint>

// ============================================================================
// 1. Static layout-mode map initializer (0x00521780)
//    Populates std::map<int, QString> at dword_5B8560C:
//      0 -> "edit_"  (0x03f570d8)
//      1 -> "play_"  (0x03f570e0)
//      2 -> "pserv_" (0x03f570e8)
// ============================================================================

// ============================================================================
// 2. QSettings key builders
//    - sub_DA22A0 (0x00da22a0): returns static QString "LayoutSettings/Docking/Revision"
//    - sub_DA2B70 (0x00da2b70): returns static QString "LayoutSettings/<mainWindowStateKey>"
//    - sub_DA1FC0 (0x00da1fc0): returns QString "LayoutSettings/Docking/0/<mode>"
//      where <mode> is looked up in dword_5B8560C ("edit_", "play_", "pserv_").
// ============================================================================

// ============================================================================
// 3. sub_EC4560 (0x00ec4560): StartPage / central dock panel visibility check
//    Called by sub_DA7B30 at 0x00da7dcf with this = mainWindow + 0x498.
// ============================================================================
bool /* __thiscall */ isStartPageOrPanelOpen_00ec4560(void** self) {
    // 0x00ec4567: if (byte_583107C != 0) return virtual_call(self[-12], +0x40);
    // 0x00ec4573: Qtitan::DockWidgetPanel* panel = (Qtitan::DockWidgetPanel*)self[102]; // offset +0x198
    // 0x00ec4589: return panel != nullptr && !panel->isClosed();
    (void)self;
    return false;
}

// ============================================================================
// 4. sub_DA7B30 (0x00da7b30): DockLayoutManager::restoreLayout(unsigned int mode)
//    Hex-Rays decompilation + verified clean-profile branch (0x00da7d8e..0x00da7ea3).
//    Callers:
//      - sub_EBF170 @ 0x00ebf837 (ONLY if byte_5844098 != 0; default is 0!)
//      - sub_2EF7790 @ 0x02ef77ef (ONLY if byte_5844098 == 0 && dword_589D7B0 == 4)
// ============================================================================
bool /* __thiscall */ DockLayoutManager_restoreLayout_00da7b30(void** self, uint32_t mode) {
    // 0x00da7b80: requires active doc (*(int*)(RobloxDocManager::instance() + 0x50) != 0) && mode <= 2
    // 0x00da7b95..0x00da7bdd: QSettings settings; read "LayoutSettings/Docking/Revision" (sub_DA22A0)
    // 0x00da7c3f..0x00da7c93: QByteArray mwState = settings.value(sub_DA2B70()).toByteArray();
    //                         mainWindow->restoreState(mwState, 0);
    // 0x00da7ced: connect Qtitan::DockPanelManager::topLevelChanged -> slot_DA3560
    // 0x00da7d12..0x00da7d7d: QVariant v = byte_58440B0 ? sub_DA20D0(self, mode) : sub_D9B560(mode);
    //                         QByteArray dockState = v.toByteArray();
    //
    // 0x00da7d8e: if (dockState.size() != 0) {
    //     // Saved layout exists:
    //     QBuffer buf(&dockState);
    //     buf.open(QIODevice::ReadOnly); // 0x00da7ed4
    //     bool ok = ((Qtitan::DockPanelManager*)self[10])->loadStateFromDevice(&buf); // 0x00da7ee1
    //     ...
    // } else {
    //     // CLEAN PROFILE (no saved Qtitan layout in QSettings):
    //     // 0x00da7da3: log "[FLog::StudioDockingAnalytics] No saved layout found, restoring default view"
    //     // 0x00da7db8: sub_C0B190(UpdateUIManager::instance()); // re-adds CommandBar toolbar at BottomToolBarArea (8)
    //     // 0x00da7dbd..0x00da7dd6:
    //     //   if (byte_5844098 != 0 || !isStartPageOrPanelOpen_00ec4560((char*)self[11] + 0x498)) {
    //     //       // 0x00da7ddc..0x00da7e51: close every panel in dockManager->widgetPanelList() (vtable +0xD0)
    //     //       sub_DA8F40(self, 1 /* Explorer */, true);    // 0x00da7e90
    //     //       sub_DA8F40(self, 2 /* Properties */, true);  // 0x00da7e9b
    //     //   }
    //     //   // NOTE: If StartPage/panel is open and byte_5844098 == 0, Explorer (1) and Properties (2)
    //     //   // are SKIPPED completely (jump to 0x00da7ea3)!
    // }
    (void)self;
    (void)mode;
    return true;
}

// ============================================================================
// 5. sub_DA8F40 (0x00da8f40): DockLayoutManager::setDockWidgetVisible(int dockId, bool show)
//    Looks up DockWidgetPanel* in map at self+0x9C (unk_C07670).
//    If show == false: calls panel->vtable[+0xD0] (closePanel, 0x00da90ac).
//    If show == true:
//      - If panel already has saved geometry (unk_DA27B0 / unk_DA2C70), calls
//        Qtitan::DockPanelManager::restoreDockPanel(panel) (0x00da909a).
//      - Otherwise walks default dock-area list at self+0x34, finds sibling or calls
//        Qtitan::DockPanelManager::insertDockPanel(panel, area, createDocumentLayout()) (0x00da9044 / 0x00da908e).
// ============================================================================

// ============================================================================
// 6. sub_DA8680 (0x00da8680): DockLayoutManager::saveLayout
//    Saves:
//      - settings.setValue(sub_DA2B70(), mainWindow->saveState(0)) (0x00da88fe..0x00da8929)
//      - settings.setValue(sub_DA22A0(), QVariant(0))              (0x00da8943..0x00da8965)
//      - Logs "[FLog::StudioDockingAnalytics] Saving the layout"   (0x00da8998)
//      - Calls sub_DA8D00 (if byte_58440B0) or sub_D9C3E0 (else), which serializes
//        Qtitan::DockPanelManager::saveStateToDevice(&QBuffer) (0x00d9c48f / 0x00da8db2)
//        into QSettings key sub_DA1FC0(mode).
// ============================================================================
