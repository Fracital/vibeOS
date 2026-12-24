# Plugin load path decompilation (`RobloxStudioBeta.exe` 0.578.0.5780566)

## Directory path resolution

1. **`AppSettings::AppSettings` (`0x00eab4c0`)**:
   - Opens `QCoreApplication::applicationDirPath() + "/AppSettings.xml"` (`0x00eab53f..0x00eab58a`).
   - Reads `<Settings><ContentFolder>` into `this+0x04`.
   - Derives `BuiltInPlugins` path (`this+0x08`, `0x00eab7e7..0x00eab86c`) by replacing `"content"` in `<ContentFolder>` with `"BuiltInPlugins"`.
   - Derives `BuiltInStandalonePlugins` path (`this+0x0C`, `0x00eab8b4..0x00eab933`) by replacing `"content"` with `"BuiltInStandalonePlugins"`.
2. **OTA plugin path initializer (`sub_2F0B090` at `0x02f0b090`, also in `studio_decomp/plugins/plugin_manager.c` as `rbx_ota_plugin_paths_init`)**:
   - Appends `"OTAData.json"` (`0x04da69c8`), `"BuiltInPlugins"` (`0x04da69d8` -> `this+0x30`), and `"BuiltInStandalonePlugins"` (`0x04da69e8` -> `this+0x48`) to the base directory.

## Exact failure point when the plugin directory is not present

In **`sub_BE3AA0` (`0x00be3aa0`)**:
- Builds `QStringList` filter `["*.rbxm", "*.rbxmx"]` (`0x00be3acc`, `0x00be3aff`).
- Constructs `QDir(dirPath)` (`0x00be3b31`) and calls **`QDir::exists()` at `0x00be3b3e`**.
- **At `0x00be3b44` (`test al, al; jnz loc_BE3BCE`)**: if `QDir::exists()` returns `false`, `sub_BE3AA0` **silently returns an empty `QFileInfoList` (`QListData::shared_null`)** at `0x00be3b4c..0x00be3bcd` with zero error logs and zero exceptions.
- Downstream, `DataModelPluginLoader::loadPluginsForGameState` (`0x02f04050`) queries `PluginLoaderCache` (`vtable+8` at `0x02f040c7`), receives an empty vector of 72-byte (`0x48`) plugin descriptors, and `sub_2F042E0` (`0x02f042e0`) logs `"[FLog::Output] 0 plugins requested to load for gst 'StudioGameStateType_Edit'"` (`0x02f04376`).

## Signature check and instantiation chain

```
AppSettings (0x00eab4c0) -> BuiltInPlugins / BuiltInStandalonePlugins paths
  -> enumeratePluginFiles (0x00be3aa0): QDir::exists() -> QDir::entryInfoList({"*.rbxm", "*.rbxmx"}, 0x600A, -1)
  -> signature verification (0x00be67b0): bypass if unk_1932D60() != 0; else unk_BEBC70(canonicalFilePath);
       failure emits telemetry ("studio", "BuiltInPlugins", "VerificationFailed")
  -> DataModelPluginLoader::loadPluginsForGameState (0x02f04050)
       -> PluginLoaderCache query (0x02f040c7)
       -> copy 72-byte plugin descriptor vector (0x02f01810)
       -> dispatch batch (0x02f042e0) -> PluginManager::loadPlugin (0x015c1c70) -> PluginManager::runPlugin (0x015bf040)
```

## Consumers of the `0x02eede90` and `0x02eef680` ribbon bridge tables

- **`0x02eede90`** (builds vector of 24 `BuiltInPlugins` ribbon bridge entries `{tab, group, pluginFile, toolbar, actionName, buttonId}`) is called by **`sub_2EDDA60` (`0x02edda60`) at `0x02eddbd1`**, which asserts main thread, locks `this+56` (`QMutex`), and registers each entry into the ribbon action bridge via `unk_2EDD700` (`0x02eddc00`).
- **`0x02eef680`** (builds vector of 4 `BuiltInStandalonePlugins` entries: `TransformDragger`, `Debugger`, `CollisionGroupsEditor`, `PluginManagement`) is called by **`sub_2EDDEF0` (`0x02eddef0`) at `0x02ede019`**.

## Overlap with `/home/dev/src/holyWisp/src/studio_decomp/`

**Partial overlap (already in `studio_decomp.wasm`)**:
- `plugins/plugin_manager.c`: `rbx_plugin_manager_load_plugin_cb` (`0x015c1c70`), `rbx_plugin_manager_run_plugin_lambda` (`0x015bf040`), `rbx_ota_plugin_paths_init` (`0x02f0b090`), plus `Plugin` API methods (`activate`, `deactivate`, `get_setting`, `set_setting`, `create_toolbar`, `get_mouse`).
- `plugins/plugin_gui.c` & `plugins/plugin_security.c`: dock widget GUI and capability checks.
- **Not in `studio_decomp`**: `sub_BE3AA0` (`QDir` enumerator), `sub_BE67B0` (signature verification), `sub_2F04050` / `sub_2F042E0` (DataModelPluginLoader batch dispatch), and `sub_2EDDA60` / `sub_2EDDEF0` (ribbon bridge table consumers).

## What a WASM port must reproduce

- [ ] Virtual filesystem mounting for `/BuiltInPlugins/*.rbxm` and `/BuiltInStandalonePlugins/*.rbxm` (or embedded manifest) with explicit warning if 0 plugins are found instead of silent empty return.
- [ ] Deserialization of `.rbxm` plugin packages via `SerializerBinary::deserialize` (`0x015874b0` / `studio_decomp/serializer/`).
- [ ] Ribbon bridge mapping (`0x02eede90` 24 entries + `0x02eef680` 4 entries) connecting plugin `CreateToolbar` / `CreateButton` calls to the Studio ribbon actions.
- [ ] Plugin Lua execution sandbox with `plugin` global (`CreateToolbar`, `CreateDockWidgetPluginGui`, `GetSetting`, `SetSetting`, `Activate`, `Deactivate`, `GetMouse`).
