// Decompiled C++ reference for RobloxStudioBeta.exe 0.578.0.5780566 (PE32 i386, ImageBase 0x00400000)
// Subsystem: Plugin Load Path (AppSettings paths, QDir enumerator, DataModelPluginLoader, Ribbon bridge tables)
// Note: Complementary C11 reconstructions exist in /home/dev/src/holyWisp/src/studio_decomp/plugins/.

#include <cstdint>

// ============================================================================
// 1. AppSettings::AppSettings (0x00eab4c0, vtable 0x03f6c628)
//    Resolves BuiltInPlugins & BuiltInStandalonePlugins directories from AppSettings.xml:
//      - Opens QCoreApplication::applicationDirPath() + "/AppSettings.xml" (0x00eab53f..0x00eab58a)
//      - Reads <Settings><ContentFolder> -> stores at this + 0x04 (QString)
//      - Replaces "content" with "BuiltInPlugins" -> stores at this + 0x08 (QString) (0x00eab7e7..0x00eab86c)
//      - Replaces "content" with "BuiltInStandalonePlugins" -> stores at this + 0x0C (QString) (0x00eab8b4..0x00eab933)
//      - Reads <BaseUrl> -> stores at this + 0x10 (QString)
// ============================================================================

// ============================================================================
// 2. enumeratePluginFiles (sub_BE3AA0 @ 0x00be3aa0)
//    EXACT FAILURE POINT WHEN PLUGIN DIRECTORY IS MISSING:
// ============================================================================
void* /* QFileInfoList */ enumeratePluginFiles_00be3aa0(void* out_list, const void* dirPath_qstring) {
    // 0x00be3acc..0x00be3b25: QStringList filters = { "*.rbxm", "*.rbxmx" }; // 0x03f3575c, 0x03f35764
    // 0x00be3b31: QDir dir(*dirPath_qstring);
    // 0x00be3b3e: if (!dir.exists()) {
    //     // 0x00be3b4c..0x00be3bcd: SILENTLY returns empty QFileInfoList (QListData::shared_null)!
    //     // Zero FLog message, zero exception!
    //     return out_list;
    // }
    // 0x00be3bce: return dir.entryInfoList(filters, QDir::Filters(0x600A), QDir::SortFlags(-1));
    (void)dirPath_qstring;
    return out_list;
}

// ============================================================================
// 3. BuiltInPluginSignatureCheck (sub_BE67B0 @ 0x00be67b0)
//    - 0x00be67d2: if (unk_1932D60() != 0) return true; (internal/bypass check)
//    - 0x00be6828..0x00be686c: if (*(this + 0x48) != nullptr), verifies canonicalFilePath()
//      via unk_BEBC70(*(this + 0x48)).
//    - On failure (0x00be6a35..0x00be6ad1): emits telemetry event
//      ("studio", "BuiltInPlugins", "VerificationFailed", { "fileName": fileName }) and returns false.
// ============================================================================

// ============================================================================
// 4. DataModelPluginLoader::loadPluginsForGameState (sub_2F04050 @ 0x02f04050)
//    -> copyPluginDescriptors (sub_2F01810 @ 0x02f01810, 72-byte / 0x48-byte structs)
//    -> dispatchPluginBatch (sub_2F042E0 @ 0x02f042e0)
// ============================================================================
void /* __thiscall */ loadPluginsForGameState_02f04050(char* self) {
    // 0x02f0407a: shared_ptr<DataModel> dm = lock(self + 0x08);
    // 0x02f0409b: if (!dm || !*(bool*)(dm + 0x1D9)) return;
    // 0x02f040ab: int gst = getStudioGameStateType(dm); // unk_11E3EA0
    // 0x02f040c7: vector<PluginDesc72> list;
    //             (*(void***)(self + 0x10))->vtable[+0x08](&list, gst); // queries PluginLoaderCache
    // 0x02f040d7: vector<PluginDesc72> copy = sub_2F01810(list); // 0x48 bytes per entry
    // 0x02f040df: sub_2F042E0(self, copy.begin(), copy.end(), dm);
    //   Inside sub_2F042E0 @ 0x02f04356..0x02f0437c:
    //     size_t count = (end - begin) / 0x48;
    //     FLog::Output("%zd plugins requested to load for gst '%s'", count, gstName(gst));
    //     // When PluginLoaderCache returned empty vector (missing dir or 0 entries), logs:
    //     // "[FLog::Output] 0 plugins requested to load for gst 'StudioGameStateType_Edit'"
    (void)self;
}

// ============================================================================
// 5. Ribbon bridge table consumers:
//    - sub_2EDDA60 (0x02edda60): calls sub_2EEDE90 (0x02eede90, 24 BuiltInPlugins entries) at 0x02eddbd1
//      and registers each {tab, group, pluginFile, toolbar, actionName, buttonId} via unk_2EDD700.
//    - sub_2EDDEF0 (0x02eddef0): calls sub_2EEF680 (0x02eef680, 4 BuiltInStandalonePlugins entries:
//      TransformDragger, Debugger, CollisionGroupsEditor, PluginManagement) at 0x02ede019.
// ============================================================================
