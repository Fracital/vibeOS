# Roblox Studio place open flow (`RobloxStudioBeta.exe` 0.578.0.5780566)

This document specifies the place open call chain, format detection, binary and XML deserialization handlers, document lifecycle, post-open UI transitions, and error handling verified from staged `RobloxStudioBeta.exe` (PE32 i386, `ImageBase = 0x00400000`) in IDA Pro. It builds on [roblox-studio-place-format.md](roblox-studio-place-format.md) without restating the binary header or property type table.

## 1. End-to-end call chain (UI action to live document)

### Entry points

| Role | Address | Symbol / Behavior |
|---|---|---|
| Ribbon / File menu action setup | `0x00ec9f90` | `Ui_RBXMainWindow::retranslateUi` configures the `QAction*` at `RobloxMainWindow + 0x390` with text `"Studio.App.MainWindow.OpenFromFilePrompt"` (`0x03f71f74` at `0x00eca0e8`), tooltip and statusTip `"Studio.App.MainWindow.OpenExistingLocalFile"` (`0x03f71fa0` at `0x00eca12f` and `0x00eca172`), and `modernIcon` property `"Open"` (`0x03e62414` at `0x00eca1bb`). |
| Action signal connection | `0x00ed7b60` | Connects `QAction::triggered(bool)` on `[this + 0x390]` (`0x00ed7fe3`) to `RobloxMainWindow::fileOpen` (`0x00ec15f0`, loaded at `0x00ed7ff3`) via `QObject::connectImpl` (`0x00ed8048`). |
| Interactive file open slot | `0x00ec15f0` | `RobloxMainWindow::fileOpen` checks login (`0x00ebd930`), builds the extension filter (`0x00c39e70`), runs `QFileDialog::getOpenFileName` (`0x00ec1716`), persists `"rbxl_last_directory"` (`0x00ef69a0`), and calls `0x00ebff30`. |
| Non-dialog / post-login open | `0x00ec53a0` | `RobloxMainWindow::onLoginSuccess` bypasses `QFileDialog` and calls `0x00ebff30` directly at `0x00ec57ea` for queued/startup file paths. Total direct callers of `0x00ebff30`: 10 (`0x008ca74b`, `0x009367ed`, `0x00936b81`, `0x00ec15aa`, `0x00ec1750`, `0x00ec57ea`, `0x00ec673f`, `0x00ec6836`, `0x00fe2cc7`, `0x02e6d565`). |
| Path validation and task creation | `0x00ebff30` | `RobloxMainWindow::handleFileOpen` checks `QFileInfo::exists` (`0x00ebff57`), allocates a `0x7E0`-byte open-task object (`0x00db1cd0`), branches on extension (`.rbxp` via `0x02160510` or global suffix at `0x05b31aac`), and calls `0x00ebf170`. |
| Document creation and display | `0x00ebf170` | `RobloxMainWindow::createAndShowIDEDoc` logs `"[FLog::RobloxMainWindow] RobloxMainWindow::createAndShowIDEDoc with task {}"` (`0x03f76cc8` at `0x00ebf245`), invokes `0x00c47830` at `0x00ebf551`, catches `std::exception` in `0x00ebf950..0x00ebfd60`, and attaches the live document to `RobloxDocManager` and Qtitan docking. |
| Document open wrapper | `0x00c47830` | `RobloxIDEDoc::open` outer wrapper prepares launch-task metadata (`"launchtask"` `0x03f3bd5c`) and calls `0x00c47fd0` at `0x00c47f10`. |
| Document stream open | `0x00c47fd0` | `RobloxIDEDoc::openPlaceSessionConfigWithStream` (containing anchor `0x00c4880f`) logs `"RobloxIDEDoc::open - start (placeId: %lld)"` (`0x03f3e6d8` at `0x00c48927`), displays `"Studio.App.IdeDoc.OpeningPlace"` (`0x03f3a644` at `0x00c48a96`), loads the place stream, runs post-open setup, logs `"\tOpen Success"` (`0x03f3e718` at `0x00c48e8c`), and logs `"RobloxIDEDoc::openPlaceSessionConfigWithStream - end"` (`0x03f3e728` at `0x00c492ae`). |
| Local file stream loader | `0x00dbce10` | Opens a `std::basic_istream` on the local file, calls `Serializer::checkHeaderForXML` (`0x01665c60` at `0x00dbcf94`) for telemetry (`"isxml"` `0x03f597e8`, `"placesizebytes"` `0x03f59400`), calls `0x01bcaaf0` (`0x00dbcfd5`) to deserialize into `DataModel`, logs `"StudioOpenPlace.Progress.LocalFile.Load.End"` (`0x03f597bc` at `0x00dbd1f1`), and runs post-load finalizers (`0x01acdec0`, `0x01b7a760`, `0x01ad59c0`). |

### Extension filter list (`0x00c39e70` -> `0x014d0bb0`)

`0x00c39e70` builds the `QFileDialog::getOpenFileName` filter string by checking the feature gate `0x01932d60` (`byte_5BFCBE9 != 0 && byte_5859B74 != 0`) and passing an array of file-type enum IDs to `0x014d0bb0`:

- Standard mode (`0x01932d60() == false`): enum array `[1, 2, 5, 6]` from `.rdata` at `0x03f3f4a0`.
- Extended project mode (`0x01932d60() == true`): enum array `[1, 9, 10, 5, 6, 11]` from `0x03f3f490` (`1, 9, 10, 5`) plus inline constants `6` (`0x00c39e97`) and `11` (`0x00c39e9e`).

`0x014d0bb0` formats each entry with `"%1 (%2)"` (`0x03f351b0` at `0x014d0c8c`) using two static `std::map` tables populated at startup (`0x005b24d0` fills translation keys in `0x05bc97f8`; `0x005b2760` fills extension globs in `0x05bc97f0`), handles ID `1` via `0x014d09b0` (collects all extensions in the list, deduplicates with `QStringList_removeDuplicates` at `0x014d0b00`, and labels with `Studio.App.FileType.RobloxAllFiles`), and joins entries with `";;"` (`0x03f427ec` at `0x014d0db3`):

| Enum ID | Translation key (`0x05bc97f8`) | Key address | Extension glob (`0x05bc97f0`) | Glob address | Included in |
|---:|---|---|---|---|---|
| `0` | `Studio.App.FileType.AllFiles` | `0x047c4ab4` | `*.*` | `0x047c4b74` | Table entry (not in place open list) |
| `1` | `Studio.App.FileType.RobloxAllFiles` | `0x047c485c` | Union of list globs (`0x014d09b0`) | `0x014d09b0` | Standard and extended |
| `2` | `Studio.App.FileType.RobloxAllPlaceFiles` | `0x047c48d0` | `*.rbxl *.rbxlx` | `0x047c4b78` | Standard |
| `5` | `Studio.App.FileType.RobloxPlaceFiles` | `0x047c4880` | `*.rbxl` | `0x047c4b98` | Standard and extended |
| `6` | `Studio.App.FileType.RobloxXMLPlaceFiles` | `0x047c48a8` | `*.rbxlx` | `0x047c4ba0` | Standard and extended |
| `9` | `Studio.App.FileType.RobloxProjectFiles` | `0x047c48f8` | `*.rbxl *.rbxlx` | `0x047c4b78` | Extended |
| `10` | `Studio.App.FileType.RobloxInternalProjectFiles` | `0x047c4920` | `*.rbxp` | `0x047c4ba8` | Extended |
| `11` | `Studio.App.FileType.RobloxWorkspaceFiles` | `0x047c4950` | `*.config` | `0x047c4bb0` | Extended |

### Pseudocode for the UI-to-document chain

```cpp
// 0x00ec15f0: RobloxMainWindow::fileOpen
void RobloxMainWindow::fileOpen() {
    QString loginMsg = tr("Studio.App.MainWindow.LogInToOpenFiles"); // 0x03f6fa6c
    if (!ensureLoggedIn(loginMsg.toStdString().c_str()))             // 0x00ebd930
        return;

    QString dir = getLastDir().absolutePath();                       // 0x00791990 + 0xC8
    QString filter = buildOpenFileFilter();                          // 0x00c39e70 -> 0x014d0bb0
    QString title = tr("Studio.App.MainWindow.OpenRobloxFile");      // 0x03f6fb20
    QString path = QFileDialog::getOpenFileName(this, title, dir, filter, nullptr, 0); // 0x00ec1716
    if (!path.isEmpty()) {
        saveLastDirectory(path);                                     // 0x00ef69a0 ("rbxl_last_directory" 0x03f77a78)
        handleFileOpen(path);                                        // 0x00ebff30
    }
}

// 0x00ebff30: RobloxMainWindow::handleFileOpen
bool RobloxMainWindow::handleFileOpen(const QString& path) {
    if (!QFileInfo::exists(path)) {                                  // 0x00ebff57
        QString title = tr("Studio.App.RBXMainWindow.RobloxStudio"); // 0x03f6f794
        QString body = tr("Studio.App.MainWindow.UnableToOpenDeletedFile1").arg(path); // 0x03f6fba4
        QMetaObject::invokeMethod(this, "showErrorMessageInternal", ..., title, body); // 0x00ec001f
        reportOpenError(4, "not found - " + QFileInfo(path).fileName()); // 0x03f76ac0, 0x00dba6a0
        return false;
    }
    auto task = std::make_shared<OpenPlaceTask>();                   // 0x00ec0129 (0x7E0 bytes), 0x00db1cd0
    bool isProject = path.endsWith(g_projectSuffix_5B31AAC, Qt::CaseInsensitive) // 0x00ec019e
                  || pathEndsWithRbxp(path.toStdString());           // 0x02160510 (".rbxp" 0x04b32cf8)
    if (isProject) {
        task->configureProject(path);                                // 0x00db4a10
        recordProjectOpen(path.toStdString());                       // 0x00f3a0b0
    } else {
        task->configureLocalPlace(path);                             // 0x00db4950
    }
    return createAndShowIDEDoc(task);                                // 0x00ebf170
}
```

## 2. Format detection (`.rbxl` binary vs `.rbxlx` XML)

Format selection does **not** depend on the `.rbxl` vs `.rbxlx` filename extension. Both extensions enter `0x00db4950` -> `0x00ebf170` -> `0x00c47830` -> `0x00c47fd0` -> `0x00dbce10` -> `0x01bcaaf0` -> `0x01665ef0` (`Serializer::load`). Content sniffing happens solely on stream bytes:

1. **`Serializer::checkHeaderForXML` (`0x01665c60`)**:
   - Reads 8 bytes via `std::istream::read(buf, 8)` (`0x01665c74`).
   - If the stream fails (`rdstate != 0` at `0x01665c7f`), throws `std::runtime_error("Serializer::checkHeaderForXML can't read header")` (`0x04a28ca8` at `0x01665cca`).
   - Resets stream via `basic_ios::clear(0, 0)` (`0x01665c91`) and `istream::seekg(0, 0)` (`0x01665c9f`).
   - Compares `buf[0..3]` against `dword_4A28ADC` (`"<rob"` = `3C 72 6F 62`, at `0x01665cab`) and `buf[4..7]` against `dword_4A28AE0` (`"lox!"` = `6C 6F 78 21`, at `0x01665cb6`).
   - Returns `0` (binary) on exact match, `1` (XML) otherwise.
2. **Binary branch (`checkHeaderForXML == 0`)**:
   - `0x01665ef0` (DataModel load) calls `0x01585990` -> `0x01587400` -> `0x015874b0` (`SerializerBinary::deserialize`).
   - `0x01666100`, `0x01666190`, `0x01666230` (Instances load) call `0x01585940` or `0x01585970` -> `0x01587400` -> `0x015874b0`.
   - `SerializerBinary::deserialize` (`0x015874b0`) reads the 32-byte header and validates magic `"<roblox!"` (`0x04a1702c`, `0x04a17030`), 6-byte binary signature `89 FF 0D 0A 1A 0A` (`0x04a17038`), and `u16 version == 0` (`0x015875b7`).
3. **XML branch (`checkHeaderForXML == 1`)**:
   - In `0x01666190`, if `byte_5856640 != 0` and `(flags & 0x10) != 0`, throws `"Not allowed to deserialize using the XML format"` (`0x04a28d00` at `0x01666213`).
   - When `byte_5856660 != 0`, all four dispatchers call `0x01665e80` (`validateXmlHeader`), which reads 1 byte (`0x01665e94`), clears and seeks back to 0 (`0x01665eb1`, `0x01665ebf`), and returns `byte == 0x3C` (`'<'`, at `0x01665ec8`). On short read it throws `std::runtime_error("Can't read validation data")` (`0x04a28cd8` at `0x01665ed3`). If `0x01665e80` returns `0`, the dispatcher throws `"Invalid XML"` (`0x04a28cf4` at `0x01665f5f`, `0x0166617a`, `0x0166621d`, `0x0166628b`).
   - DataModel XML loader: `0x016fe030` (`SerializerPugi::deserializeImpl`). Constructs `pugi::xml_document` (`0x029efee0`), calls `pugi::xml_document::load(stream, 0x54, 0)` (`0x029f1060`). On parse failure throws `std::runtime_error("SerializerPugi::deserializeImpl ill-formed XML.")` (`0x04a39c3c` at `0x016fe110`). On success validates root (`0x01702e00`), parses shared strings (`0x01702560`), builds instances (`0x01700e70`), and resolves referents (`0x01702c00`).
   - Instances XML loader: `0x016fdcc0` (called by `0x01666100`, `0x01666190`, `0x01666230`).
4. **Project files (`.rbxp`)**:
   - Detected by extension in `0x00ebff30` via `0x02160510` (`".rbxp"` at `0x04b32cf8`) and routed to `0x00db4a10` rather than `0x00db4950`.

## 3. Binary deserialization path and chunk handlers

All binary chunks are read in a loop inside `SerializerBinary::deserialize` (`0x015874b0`) via `SerializerBinary::readChunk` (`0x01589a00`), which handles plain (`compressedLength == 0`), Zstd (`0x01a67de0`, magic `0xFD2FB528` at `0x01589b7d`), and raw LZ4 block (`0x029e7150`) payloads.

| Chunk | Tag address | Dispatch site | Handler address | Verified behavior |
|---|---|---|---|---|
| `INST` | `0x04a17040` | `0x01587745` -> `0x015877f8` | `0x015859b0` | `SerializerBinary::readInst`: reads `typeIndex` (`0x01587797`, bounds-checked against `classCount` at `0x01588144` and duplicate-checked at `0x01588063`), `typeName` (`0x01585a0d`), `objectFormat` (`0` or `1`, checked at `0x01585abc`..`0x01585ac2`), `idCount` (`0x01585b30`), interleaved zigzag-delta referents (`0x0158a1d0` at `0x01585b82`), looks up `ClassDescriptor` (`0x02a014f0` at `0x01585d14`), and creates instances (or resolves existing `DataModel` services when `objectFormat == 1` and trailing `isServiceRooted` marker is `1`). |
| `PROP` | `0x04a17048` | `0x0158781e` -> `0x015878e0` | `0x01586e70` (applier `0x0158ab80`) | `SerializerBinary::readProp`: reads `typeIndex` (`0x0158786f`, bounds-checked at `0x015885c0`), reads property name (`0x0158e7c0` at `0x01586eb9`), looks up `PropertyDescriptor` (`0x02a014e0` at `0x01586f45`). If descriptor is null (`0x01586f4e`) or non-serializable (`([desc + 0x20] >> 3) & 1 == 0` at `0x01586f50`..`0x01586f58`), skips the chunk without error. Otherwise invokes `0x0158ab80` (`0x01586f6f`) to decode the columnar array and apply values to every instance in the `typeIndex` bucket. |
| `PRNT` | `0x04a17050` | `0x01587915` -> `0x01587967` | `0x015869c0` | `SerializerBinary::readPrnt`: reads 1-byte `format` (`0`, checked at `0x01586a7b`), `u32 linkCount` (`0x01586ab3`), `oids` child referents (`0x0158a1d0` at `0x01586ae5`), and `pids` parent referents (`0x0158a1d0` at `0x01586b6f`). Validates each `oid` (`0x01586e65`) and `pid` (`0x01586dcb`), and resolves parent links via `0x0214e0b0` (`0x01586c90` and `0x01586cbf`; `pid == -1` attaches to the `DataModel` root). |
| `META` | `0x04a17058` | `0x015879d0` | `0x01586650` | `SerializerBinary::readMeta`: reads `u32` entry count and key/value string pairs into the metadata map. |
| `SSTR` | `0x04a17060` | `0x01587af0` | `0x01587af0` (inline) | Reads `version` (`0`, else `0x01588b31`), `count` (`0x01587ba1`), then `count` entries of `[16-byte MD5][length-prefixed string]` (`0x01587c53`, `0x01587c87`). Rejects a second `SSTR` chunk at `0x01588c3d`. |
| `SIGN` | `0x04a17068` | `0x01587d8d` -> `0x01587ded` | `0x01587010` | `SerializerBinary::readSign`: see Section 6. |
| `END\0` | `0x04a17070` | `0x01587e40` | `0x01588d83` (inline exit) | Terminates the chunk loop and runs cleanup/finalization (`0x015852a0` at `0x01588d8b`): see Section 6. |

Unknown chunk tags fall through `0x01587e40` to `0x01587e4c`, free the decompressed chunk buffer, increment the chunk counter (`[ebp-0x30]`), and continue reading.

## 4. Document, undo model, and post-open workspace behavior

### Document class and manager

- The active place document class is `RobloxIDEDoc`, opened through `0x00c47830` -> `0x00c47fd0` (containing `0x00c4880f`).
- Documents are registered and activated in `RobloxDocManager` (`0x00c4f8e0` singleton, `0x00c4fa30` registers the document and calls `0x00daaef0` to add the document tab, then `0x00c534d0` to set the current document).

### Undo stack (`ChangeHistoryService`)

- Reflection registration: `0x0064ad60` registers `ResetWaypoints` (`0x04a9b36c`) -> `0x01bb5680` (`0x0064adc3`), `0x0064ae10` registers `SetEnabled` (`0x03f30b40`) -> `0x01bb5cf0` (`0x0064ae7f`), and `ChangeHistoryService::classDescriptor()` is `0x01bae9d0` (class strings `0x04a9b3b0` at `0x01baea78`, `0x01bb018d`, `0x01bb4a38`; `0x04a9b40c` at `0x01bb4a58`).
- **`ChangeHistoryService::ResetWaypoints` (`0x01bb5680`) call site**: inside `LocalFileLoader` (`0x00dbce10`, invoked during `RobloxIDEDoc::open`), immediately after `Workspace::createTerrainIfMissing` (`0x00dbd30d`) and `DataModel::setIsLoaded(1)` (`0x00dbd317`), `0x00dbd3aa` calls `0x00a06000` (`ServiceProvider::create<ChangeHistoryService>` on `DataModel + 0x0C`) and **`0x00dbd3b1`** calls `0x01bb5680` (`void __thiscall ResetWaypoints()`, `this = eax`, no stack arguments). A second open-path helper `0x00dce4b0` calls `0x01bb5680` at **`0x00dce4de`** (used by callers `0x00db8c6e`, `0x00db95fe`, `0x00dd0411`, `0x00dd402d`, `0x00dd4359`).
- **`ChangeHistoryService::SetEnabled` (`0x01bb5cf0`) call site**: inside `0x00c384b0` (`RobloxIDEDoc` ChangeHistory binder, called from `0x00c44a50` at `0x00c44fe8`, which is invoked at `0x00c2bed5` and `0x00c2bee0`), `0x00c384e6` calls `0x00a06000` on `DataModel + 0x0C`, `0x00c384ed` pushes `1` (`enabled = true`), and **`0x00c384f4`** calls `0x01bb5cf0` (`SetEnabled(true)`), then connects the waypoint signal at `[chs + 0xB8]` to `0x00c37ba0`.
- **Runtime-measured** (`.studio-verify/layout-ide-workspace.png`, captured after opening `baseplate.rbxlx`): `ChangeHistory` is active in the live NoGraphics viewport stats tree alongside `PerformanceStats`, `Workspace`, `Sound -disabled-`, and `Lua`.

### Post-load `DataModel` and `Workspace` setup

- Both `DataModel::loadContent` (`0x01acbf00`) and the local file loader (`0x00dbce10`) execute post-deserialization finalization:
  - `0x01acdec0` (`0x00dbd29e`): calls `0x01ad7cf0` (`"updatePhysicsInstructions"` `0x04a810dc`), `0x01b7f560` (workspace post-load), and `0x01b04660` (`"PartInstance_ConvertToNewPhysicalProp"` `0x04a88a1c`).
  - `0x01b7a760` (`0x00dbd30d`, `0x01acc16f`): checks `[workspace + 0x238]` (`Terrain`); if null, logs `"[FLog::MegaClusterInit] Terrain doesn't exist - creating terrain instance explicitly"` (`0x04a96c88`) and creates a `Terrain` instance (`0x01b74aa0`).
  - `0x01ad59c0` (`0x00dbd317`): sets the `DataModel` loaded flag (`[dm + 0x1DA] = 1`) and fires the loaded signal at `dm + 0xCC` (`0x0079e520`).
- **Default `Workspace.CurrentCamera` fallback (statically resolved)**:
  - `CurrentCamera` reflection registration (`0x00645010`, string `0x03f480b0`) binds `Workspace::setCurrentCamera` (`0x01b86f40`, stores `Camera` at `Workspace + 0x39C`) and `Workspace::getCurrentCamera` (`0x01b7c340`).
  - When `Workspace + 0x39C` is null (a place omits a serialized `Camera`, unlike `Crossroads.rbxl` which contains 1 serialized `Camera` at class ID 15), `Workspace::createCamera` (`0x01b85090`, called at `0x00ca390b`, `0x01b807ff`, `0x01c584a3`) constructs a default `Camera` via `Camera::classDescriptor()` (`0x01af0f20`, factory vtable `0x04a87478`) -> `0x01af3460` -> `0x01af1200` (allocates `0x278` bytes at `0x01af1241`) -> **`Camera::Camera()` (`0x01af1d20`)**, parents it to `Workspace` (`0x0214e0b0` at `0x01b85273`), and calls `Workspace::setCurrentCamera` (`0x01b86f40` at `0x01b852af`).
  - Inside `Camera::Camera()` (`0x01af1d20`):
    - **`Focus` (`[this + 0xB0..0xDF]`)**: 3x3 identity rotation (`0x01af1e44..0x01af1e94`) + translation `(0, 0, -5)` (`x = 0`, `y = 0` at `0x01af1ea1`; `z = -5.0f` = `0xC0A00000` loaded at `0x01af1ea9`, stored into `[edi + 0xDC]` at `0x01af1eb3`).
    - **`CFrame` (`[this + 0x80..0xAF]`)**: initialized at `0x01af2315..0x01af2340` with identity rotation (`xmmword_3E3D370` at `0x03e3d370` = `[1, 0, 0, 0]`) and translation `(0, 20, 20)` (`xmmword_4A87560` at `0x04a87560` = `[1, 0, 20, 20]`), then oriented by `0x02bd4430` (`CoordinateFrame::lookAt(target, up)`) at `0x01af2352` with `target = (0, 0, 0)` (`0x01af2326`, `0x01af2344`, `0x01af234b`) and `up = (0, 1, 0)` (`dword_3E414F0` at `0x03e414f0` = `1.0f` loaded at `0x02bd4436`, calling `0x02bd4470` at `0x02bd445d`), and stored at `0x01af2357..0x01af2371`. Exact computed rotation (row-major 3x3): `[1, 0, 0, 0, 0.70710678, 0.70710678, 0, -0.70710678, 0.70710678]` with translation `(0, 20, 20)`.
    - **`FieldOfView` (`[this + 0x204]`)**: `1.22173059` rad (`70.0` deg), loaded from `dword_5860C9C` (`0x05860c9c`) at `0x01af2378`.
    - **`CameraType` (`[this + 0x7C]`)**: `2` (`mov dword ptr [edi+7Ch], 2` at `0x01af1dc2`).
  - **Runtime-measured** (`.studio-verify/ide-capture-report.json`): on doc close, Studio attempts to persist camera position (`Failed to store camera position: HttpRequest "UserDataStoreService::storeUserDataAsync()": got network error status: 405`).

### Post-open UI, dock panels, and Start Page transition

- Inside `RobloxIDEDoc::open` (`0x00c48e06`..`0x00c48e62`):
  - `0x00c2ef50` (`0x00c48e11`): syncs `"audioToggleAction"` (`0x03f3c86c`).
  - `0x00c3b980` (`0x00c48e25`): initializes Explorer and logs `"\tInitializing Explorer"` (`0x03f3e924` at `0x00c3baae`).
  - `0x00c45250` (`0x00c48e33`): updates `"Server"` (`0x03f3af4c`) / `"Client"` (`0x03f3af44`) ribbon actions and invokes `"updateUIEditorButton"` (`0x03f3cdf4`).
  - `0x00c38ec0` (`0x00c48e4f`): writes `"LastIDEDocOpen"` (`0x03f3e6a4`) to `QSettings`.
- Inside `RobloxMainWindow::createAndShowIDEDoc` (`0x00ebf837`..`0x00ebf8db`):
  - Calls `Qtitan::DockPanelManager::showDockPanel(panel, true, false)` (`0x00ebf854`) to show the document panel.
  - Registers and activates the doc via `0x00c4fa30` (`0x00ebf8ab`).
  - Updates dock layout via `0x00da9d80` (`0x00ebf8bb`) and, if `byte_5844114 != 0`, `0x00d9eab0` (`0x00ebf8d4`, which iterates `DockPanelManager::widgetPanelList` and `documentPanelList`).
- **Start Page replacement and clean-profile dock panels (runtime-measured)**:
  - On login, `RobloxMainWindow::onLoginSuccess` (`0x00ec53a0`) calls `RobloxMainWindow::showNativeStartPageWidgets` (`0x00ee5ba0` at `0x00ec5684` and `0x00ec5725`), which logs `"[FLog::RobloxMainWindow] RobloxMainWindow::showNativeStartPageWidgets"` (`0x03f768f8`) and falls into `Qtitan::DockPanelManager::restoreDockPanel` (`0x00ee5ca5`) for the Start Page panel at `[this + 0x630]`.
  - When a `RobloxIDEDoc` activates (`0x00c442a0`), it calls `RobloxMainWindow::showTabWidgets` (`0x00ee6170` at `0x00c442e3`), which logs `"[FLog::RobloxMainWindow] RobloxMainWindow::showTabWidgets"` (`0x03f76940`), calls `0x00ef7260` to show the `Qtitan::RibbonBar`, `QuickAccessBar`, ribbon pages (`0x00ef6b60`), and `statusBar` (honoring `"rbxRibbonMinimized"` `0x03f77a64`), restores `"ObjectBrowserVisible"` (`0x03f6f424`) from `QSettings`, updates dock panel visibility via `0x00da1650`, and queues `"maybeRestoreIDEState"` (`0x03f3cddc` at `0x00c44316`).
  - **Runtime-measured clean-profile open** (`.studio-verify/workspace-capture-report.json` and `.studio-verify/layout-ide-workspace.png`, opening `C:\robloxstudio\places\baseplate.rbxlx` with clean `GlobalSettings_13.xml`):
    - Guest log sequence: `RobloxMainWindow::createAndShowIDEDoc with task EditFile` -> `RobloxIDEDoc::open - start (placeId: 0)` -> `\tLocking DataModel` -> `TeamCreateWidget - Setting DataModel` -> `\tInitializing Explorer` -> `\tOpen Success` -> `RobloxIDEDoc::openPlaceSessionConfigWithStream - end` -> `RobloxIDEDoc::activate - start` -> `RobloxMainWindow::showTabWidgets`.
    - Main window `0x10024` (`1024x708`) updates its title to `"C:\robloxstudio\places\baseplate.rbxlx - Roblox Studio"`.
    - Start Page (`0x1005c`, `startPageDocumentPanelWindow`) is hidden (`vis=false`).
    - Only the RibbonBar (`121px` top), document tab (`baseplate.rbxlx`), central document viewport (`0x10060`..`0x1006c`, `0,121,1024x555`), and bottom status bar (`32px`) are visible. **Zero side or bottom dock panels (Explorer, Properties, Output, Toolbox, Command Bar) are visible by default on a clean profile** until explicitly opened via the View ribbon tab (`.studio-verify/docks-capture-report.json`: toggling Explorer opens `0x10094`/`0x10028` at `x=797, w=231`, shrinking `0x10068`/`0x1006c` to `w=798`; toggling Properties opens `0x10098`/`0x1002c` at `x=797, y=369, w=231, h=311`).
  - **Runtime-measured `Crossroads.rbxl` open in build 0.578.0.5780566** (`.studio-verify/ide-capture-report.json` and `.studio-verify/place-load-crossroads-error.png`):
    - Reaches `RobloxIDEDoc::open` -> `\tOpen Success` -> `RobloxIDEDoc::activate - start` -> `RobloxMainWindow::showTabWidgets`, then throws `RobloxIDEDoc::DEPRECATED_onDataModelLoadException` on the newer-schema `CustomPhysicalProperties` property (`MemoryInputStream::read offset is out of bounds while reading 4 bytes, offset=1855, datasize=1855 << elasticity << PhysicalProperties 93/1678 << property values, name=CustomPhysicalProperties, type=CustomPhysicalProperties << chunk#1023[PROP], property with typeIndex=49, type=Part`).
    - Displays modal dialog `0x10088` (`"Cannot load published place"`, `480x361`, `Incident ID: 80011219702535700`, `Retry` / `Close`), closes the doc (`RobloxMainWindow::forceDocClose doc.docType()=0` -> `RobloxDocManager::removeDoc type 0` -> `RobloxIDEDoc::doClose`), and restores the Start Page via `RobloxMainWindow::showNativeStartPageWidgets`.

## 5. Malformed or unsupported file handling

Exceptions thrown anywhere in `Serializer::checkHeaderForXML`, `SerializerBinary::deserialize` (wrapped by `0x01587400`, which throws `std::runtime_error` at `0x015874a0` or `RBX::Serializer::InstanceSanitizationError` at `0x01587481` when `byte_586A23C != 0`), or `SerializerPugi::deserializeImpl` unwind into the C++ catch handler of `RobloxMainWindow::createAndShowIDEDoc` (`0x00ebf950..0x00ebfd60`).

In that catch block:
1. `0x00ec2df0` (`0x00ebfb28`) builds the user-facing error message using `"Studio.App.MainWindow.WeCouldNotOpenPlaceName2"` (`0x03f6fc0c`), `"Studio.App.MainWindow.WeCouldNotOpenPlaceId2"` (`0x03f6fc3c`), or `"Studio.App.MainWindow.WeCouldNotJoinTeamCreatePlaceId2"` (`0x03f6fbd4`) formatted with the place name/ID and `e.what()`.
2. `0x00ee5cd0` (`0x00ebfc79`) or `0x00ec3850` -> `0x00ec3340` (`0x00ebfcf5`) displays a modal `QDialog` titled `"Studio.App.RBXMainWindow.RobloxStudio"` (`0x03f6f794`), appending `"Studio.App.MainWindow.OpenPlaceFailureReportToForum1"` (`0x03f6f654`), `"Studio.App.MainWindow.OpenPlaceFailureIncidentAndPlaceId3"` (`0x03f6f618`), or `"Studio.App.MainWindow.OpenPlaceFailureIncidentId1"` (`0x03f6f5e4`).
3. `0x00c271e0` (`0x00ebfd09`) cleans up the failed document and `createAndShowIDEDoc` returns `false` (`xor al, al` at `0x00ebfd63`).

### Verified error strings and addresses

| String | `.rdata` address | Code site | Trigger / Behavior |
|---|---|---|---|
| `Studio.App.MainWindow.LogInToOpenFiles` | `0x03f6fa6c` | `0x00ec1610` -> `0x00ebd9e6` | User not logged in; shows `QMessageBox::critical` (`Ok = 0x400`) with title `Studio.App.MainWindow.RobloxStudio` (`0x03f6f530`), aborts `fileOpen`. |
| `Studio.App.MainWindow.UnableToOpenDeletedFile1` | `0x03f6fba4` | `0x00ebff86` -> `0x00ec001f` | `QFileInfo::exists(path)` is false; invokes `showErrorMessageInternal` (`0x03f76dac`), returns `false`. |
| `Studio.App.MainWindow.UnableToLockFileForOpen` | `0x03f3aaec` | `0x00c444ae` | File lock acquisition fails on open; displays warning widget and logs `Studio.App.IdeDoc.OpenPlaceFileReadOnly` (`0x03f3a664` at `0x00c444e9`). |
| `Studio.App.MainWindow.WeCouldNotOpenPlaceName2` | `0x03f6fc0c` | `0x00ec2e32` (from `0x00ebfb28`) | Local place open threw an exception; shown in modal error dialog (`0x00ee5cd0` / `0x00ec3340`), `createAndShowIDEDoc` returns `false`. |
| `Serializer::checkHeaderForXML can't read header` | `0x04a28ca8` | `0x01665cca` | Stream has fewer than 8 bytes; throws `std::runtime_error`. |
| `Can't read validation data` | `0x04a28cd8` | `0x01665ed3` | XML header check (`0x01665e80`) cannot read 1 byte; throws `std::runtime_error`. |
| `Invalid XML` | `0x04a28cf4` | `0x01665f5f`, `0x0166617a`, `0x0166621d`, `0x0166628b` | First byte is not `'<'` (`0x3C`) when `byte_5856660 != 0`; throws via `0x02d3b560`. |
| `Not allowed to deserialize using the XML format` | `0x04a28d00` | `0x01666213` | XML stream passed with disallow-XML flag (`flags & 0x10`) when `byte_5856640 != 0`. |
| `SerializerPugi::deserializeImpl ill-formed XML.` | `0x04a39c3c` | `0x016fe110` | `pugi::xml_document::load` fails on malformed `.rbxlx`; throws `std::runtime_error`. |
| `Unrecognized format: %s` | `0x04a184f4` | `0x01589045` | Binary header bytes `0..7` do not match `"<roblox!"`. |
| `The file header is corrupted, unexpected signature: %s` | `0x04a1850c` | `0x01589000` | Binary header bytes `8..13` do not match `89 FF 0D 0A 1A 0A`. |
| `Unrecognized version %d` | `0x04a18544` | `0x015875c0` | Binary header `u16 version != 0`. |
| `Malformed data (%zu != %zu)` | `0x04a171f8` | `0x01589bae` | Zstd/LZ4 decompressed chunk size does not equal `uncompressedLength`. |
| `Unrecognized object format %d (expected %d or %d)` | `0x04a181c4` | `0x01585acc` | `INST` `objectFormat` is neither `0` nor `1`. |
| `Unrecognized class %s` | `0x04a18234` | `0x01585d4a` | `INST` class name not found in reflection table (when unknown-class fallback is disallowed). |
| `Unrecognized parent link format %d (expected %d)` | `0x04a1837c` | `0x01586a86` | `PRNT` `format != 0`. |
| `Invalid object id %d/%zu while deserializing parents, %zu/%zu` | `0x04a183e8` | `0x01586e65` | `PRNT` child referent out of range. |
| `Invalid parent id %d/%zu while deserializing parents, %zu/%zu` | `0x04a18428` | `0x01586dcb` | `PRNT` parent referent out of range (and not `-1`). |
| `chunk#%d[%.*s], type index %u out of bounds %zu` | `0x04a18590` | `0x01588144`, `0x015885c0` | `INST` or `PROP` `typeIndex >= classCount`. |
| `chunk#%d[%.*s], duplicate type index %u` | `0x04a185c0` | `0x01588063` | Duplicate `INST` chunk for the same `typeIndex`. |
| `chunk#%d[%.*s], unexpected second shared strings chunk` | `0x04a186e0` | `0x01588c3d` | More than one `SSTR` chunk in the same file. |
| `chunk#%d[%.*s], unknown shared string dictionary version: %d` | `0x04a18734` | `0x01588b31` | `SSTR` version is not `0`. |
| `chunk#%d[%.*s], unexpected second signatures chunk` | `0x04a187ec` | `0x01588d44` | More than one `SIGN` chunk in the same file. |
| `Unexpected end of file after reading %d chunks` | `0x04a18840` | `0x01587e75` | Stream ended before an `END\0` chunk was seen. |

## 6. `SIGN`, `END\0`, and partially written file handling

### `SIGN` chunk (`0x01587d8d`..`0x01587e36`, handler `0x01587010`)

- Duplicate guard: `[ebp-0x1D]` tracks whether a `SIGN` chunk has already been seen. A second `SIGN` chunk jumps to `0x01588d37` and fails with `"chunk#%d[%.*s], unexpected second signatures chunk"` (`0x04a187ec` at `0x01588d44`).
- Conditional parsing: `SerializerBinary::deserialize` sets `[ebp-0x1D] = 1` (`0x01587da7`), then checks `(flags & 2) != 0` (`0x01587da3`) and `signingInfoOut != nullptr` (`0x01587db1`). For normal `.rbxl` place opens where bit 1 of `flags` is 0 or `signingInfoOut` is null, the `SIGN` payload is silently skipped.
- When enabled: records the stream start offset (`tellg() - chunkSize` at `0x01587dc2`..`0x01587ddf`) into `signingInfoOut[0..1]`, calls `0x01587010` (`readSign`), and records the stream end offset (`tellg()` at `0x01587e1c`..`0x01587e33`) into `signingInfoOut[2..3]`.
- `0x01587010` (`readSign`) reads `u32 length` (`0x01587046`, error context `" << length"` `0x04a17214`), then for each entry reads `i32 type` (`0x015870f0`, `" << type"` `0x04a184b8`), `i64 publicKeyId` (`0x015871c3`, `" << publicKeyId"` `0x04a184c4`), and length-prefixed `value` (`0x01587297`, `" << value"` `0x04a184d4`), wrapping per-entry errors with `" << signature %u/%u"` (`0x04a184e0` at `0x01587396`).

### `END\0` chunk (`0x01587e40` -> `0x01588d83`)

- When the 4-byte chunk tag matches `END\0` (`0x04a17070` at `0x01587e40`), the loop jumps immediately to `0x01588d83`, runs finalization (`0x015852a0` at `0x01588d8b`), and returns success.
- The `END\0` payload (typically `"</roblox>"` in `Crossroads.rbxl`) is read by `readChunk` (`0x01589a00`) before tag dispatch, then discarded without content comparison.

### Partially written or truncated files

- **Yes, partially written files are rejected.**
- A short 32-byte file header fails at `0x015874ff` (`" << header"` `0x04a171c8`).
- A truncated 16-byte chunk header or truncated chunk payload fails inside `readChunk` (`0x01589a00`: `" << header"` `0x04a171c8`, `" << plain data"` `0x04a171d4`, `" << compressed data"` `0x04a171e4`, or `"Malformed data (%zu != %zu)"` `0x04a171f8` at `0x01589bae`).
- A file truncated cleanly on a chunk boundary without a terminating `END\0` chunk fails the `rdstate == 0` check at `0x01587e66`, triggers `"Unexpected end of file after reading %d chunks"` (`0x04a18840` at `0x01587e75`), destroys all partially constructed instances (`0x01587e82`..`0x01587ec0`), and throws `std::runtime_error` via `0x01587400`.

## 7. Guest capability versus our loader

### Real Studio build `0.578.0.5780566` behavior on `Crossroads.rbxl`

Opening staged `Places/Crossroads.rbxl` in the real `RobloxStudioBeta.exe` (build `0.578.0.5780566`) fails during binary property deserialization (`.studio-verify/ide-capture-report.json`, `.studio-verify/place-load-crossroads-error.png`):
- Studio throws `RobloxIDEDoc::DEPRECATED_onDataModelLoadException`: `"MemoryInputStream::read offset is out of bounds while reading 4 bytes, offset=1855, datasize=1855 << elasticity << PhysicalProperties 93/1678 << property values, name=CustomPhysicalProperties, type=CustomPhysicalProperties << chunk#1023[PROP], property with typeIndex=49, type=Part"`.
- Studio displays modal dialog `0x10088` (`"Cannot load published place"`, `Incident ID: 80011219702535700`), closes the failed document (`RobloxMainWindow::forceDocClose`), and restores the Start Page (`RobloxMainWindow::showNativeStartPageWidgets`).

### Exact divergence cause (`PhysicalProperties`, `typeId = 0x19`)

- **What Studio `0.578.0.5780566` expects**: `readPhysicalProperties` (`0x0158a8d0..0x0158ab74`, dispatched from `0x0158ab80` at `0x0158c860`, `" << PhysicalProperties"` `0x04a17d40`) reads 1-byte `customizeProp` (`" << customizeProp"` `0x04a17434` at `0x0158a90d`) and branches at **`0x0158a953`** on `cmp byte ptr [ebp-0Dh], 0; jz loc_158AB07` (a non-zero boolean check, NOT a bitmask check on bit 0). When non-zero, it reads exactly 5 little-endian IEEE-754 `f32` values (20 bytes): `density` (`0x0158a969`, `0x04a17448`), `friction` (`0x0158a99d`, `0x04a17454`), `elasticity` (`0x0158a9d4`, `0x04a17464`), `frictionWeight` (`0x0158aa0b`, `0x04a17474`), and `elasticityWeight` (`0x0158aa42`, `0x04a17488`), filling a 24-byte `RBX::PhysicalProperties` struct (`bool custom` + 5 floats; no `acousticAbsorption` field).
- **What `Crossroads.rbxl` chunk `#1023` contains**: chunk `#1023` (`typeIndex = 49` = `Part`, `"CustomPhysicalProperties"`, `typeId = 0x19`, `1,678` instances, `uncompressedLength = 1,855` bytes = `33`-byte chunk payload header + `1,822`-byte property payload) was saved by a newer Studio build using bitfield flags:
  - `1,672` parts have `flag = 0x02` (`bit 0 = 0` default, `bit 1 = 1` v2/acoustic-capable bit -> 1 byte, 0 floats).
  - `6` parts (indices `1381`, `1386`, `1391`, `1400`, `1401`, `1674`) have `flag = 0x03` (`bit 0 = 1`, `bit 1 = 1` -> 1 byte + 6 floats = 25 bytes, adding `acousticAbsorption = 1.0`).
  - Total payload size: `1672 * 1 + 6 * 25 = 1822` bytes (`33 + 1822 = 1855` bytes exact).
- **Why build `0.578` hits EOF at offset `1855` on instance `93/1678`**: because `0x0158a953` tests `customizeProp != 0` instead of `(customizeProp & 1) != 0`, it treats every `0x02` default byte as custom=true and consumes 21 bytes per instance instead of 1. At instance `93/1678` (`chunkOffset = 1847`, `8` bytes left in the `1,855`-byte chunk), it reads `flag = 0x80` (a float byte from part `1674`'s `1.0f` = `00 00 80 3f` at bytes `1835..1851`), reads 4 bytes for `density` (`offset = 1851`), 4 bytes for `friction` (`offset = 1855`), and fails reading 4 bytes for `elasticity` at `offset = 1855, datasize = 1855`.

### Our loader behavior

Our loader (`src/nt/x86hle/robloxPlaceOpen.ts` and `tooling/studio-place-parse.mjs`) parses `Crossroads.rbxl` cleanly into **102 classes and 4,617 instances** (matching the holyWisp C11 parser) because it records `PROP` metadata and skips non-`Name` property payloads without failing on the newer `0x19` bitfield encoding. **Our loader is intentionally more permissive than Studio build `0.578.0.5780566` for this file** (it accepts newer `PhysicalProperties` bitfield `0x02`/`0x03` payloads that build `0.578` rejects).
