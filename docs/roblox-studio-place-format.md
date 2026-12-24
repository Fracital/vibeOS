# Roblox binary place and model file format (`.rbxl` / `.rbxm`)

This document specifies the binary Roblox serialization format verified against `RobloxStudioBeta.exe` (PE32 x86, `ImageBase = 0x00400000`, compiled 2023-05-30) in IDA Pro and validated byte-for-byte against staged `Places/Crossroads.rbxl` (1,254,798 bytes) and all 57 staged built-in `.rbxm` plugins (32,411,907 bytes total). Reproducible parser: [studio-place-parse.mjs](../tooling/studio-place-parse.mjs).

## Format detection and load path in `RobloxStudioBeta.exe`

| Address | Function | Confirmed behavior |
|---|---|---|
| `0x00c4880f` | `RobloxIDEDoc::open` | Opens a place document, logs `"RobloxIDEDoc::open - start (placeId: %lld)"` (`0x03f3e6d8` at `0x00c48927`), displays `"Studio.App.IdeDoc.OpeningPlace"` (`0x03f3a644` at `0x00c48a96`), and routes the stream to the serializer. |
| `0x01665c60` | `Serializer::checkHeaderForXML` | Calls `std::istream::read(buf, 8)` (`0x01665c74`), resets stream state via `basic_ios::clear` (`0x01665c91`) and `istream::seekg(0, 0)` (`0x01665c9f`), and compares bytes `0..3` against `dword_4A28ADC` (`"<rob"`) at `0x01665cab` and bytes `4..7` against `dword_4A28AE0` (`"lox!"`) at `0x01665cb6`. Returns `0` (binary) on match, `1` (XML) on mismatch, or throws `std::runtime_error("Serializer::checkHeaderForXML can't read header")` (`0x04a28ca8` at `0x01665cca`) on short read. |
| `0x015874b0` | `SerializerBinary::deserialize` | Reads the 32-byte binary header (`push 20h` at `0x015874d0`, reader `0x01589e80`), validates magic and version, then loops over chunks calling `0x01589a00` until `END\0`. |
| `0x01589a00` | `SerializerBinary::readChunk` | Reads a 16-byte chunk header (`push 10h` at `0x01589a27`), branches on `compressedLength == 0` (`0x01589abe`) for plain data, or decompresses via Zstd (`0x01a67de0`) when `compressedLength > 4` and the first 4 payload bytes equal `0xFD2FB528` (`cmp dword ptr [ebx], 0FD2FB528h` at `0x01589b7d`), otherwise via LZ4 block decompression (`0x029e7150`). Verifies decompressed size equals `uncompressedLength` (`0x01589ba5`, else `"Malformed data (%zu != %zu)"` at `0x01589bae`). |
| `0x015859b0` | `SerializerBinary::readInst` | Reads class `typeName` (`0x0158e7c0` at `0x01585a0d`), 1-byte `objectFormat` (`0` or `1`, checked at `0x01585abc`..`0x01585ac2`), instance count, delta-encoded referents, and (if `objectFormat == 1`) trailing 1-byte service markers. |
| `0x01586e70` | `SerializerBinary::readProp` | Reads property name (`0x0158e7c0` at `0x01586eb9`), looks up the class `PropertyDescriptor` (`0x02a014e0` at `0x01586f45`), skips unknown or non-serializable properties safely (`jz loc_1586FB7` at `0x01586f4e` and `0x01586f58`), and delegates known properties to `0x0158ab80`. |
| `0x015869c0` | `SerializerBinary::readPrnt` | Reads 1-byte `format` (`0`, checked at `0x01586a7b`), `u32` `linkCount` (`0x01586ab3`), `linkCount` child referents (`oids`, `0x0158a1d0` at `0x01586ae5`), and `linkCount` parent referents (`pids`, `0x0158a1d0` at `0x01586b6f`). |
| `0x01586650` | `SerializerBinary::readMeta` | Parses `META` key/value string pairs. |

## File header (32 bytes, offset `0x0000` to `0x001F`)

Verified at `0x015874d0`..`0x015875c6` and in `Crossroads.rbxl` bytes `0x0000`..`0x001F`:

| Offset | Size | Type | Description | `Crossroads.rbxl` value | IDA verification |
|---:|---:|---|---|---|---|
| `0x00` | 8 | ASCII | Magic `"<roblox!"` (`3C 72 6F 62 6C 6F 78 21`) | `"<roblox!"` | `0x0158756f` (`0x04a1702c`), `0x0158757e` (`0x04a17030`) |
| `0x08` | 6 | bytes | Binary signature `89 FF 0D 0A 1A 0A` | `89 ff 0d 0a 1a 0a` | `0x0158758a` (`0x04a17038`) |
| `0x0E` | 2 | `u16` LE | Format version (must be `0`) | `0` (`00 00`) | `0x015875b7` (`"Unrecognized version %d"`) |
| `0x10` | 4 | `u32` LE | `classCount` (number of `INST` chunks) | `102` (`66 00 00 00`) | `0x015875e0` |
| `0x14` | 4 | `u32` LE | `instanceCount` (total instances) | `4617` (`09 12 00 00`) | `0x015875e0` |
| `0x18` | 8 | bytes | Reserved (zero-filled) | `00 00 00 00 00 00 00 00` | Skipped after 32-byte read |

## Chunk envelope (16-byte header + payload)

Immediately following byte `0x20`, chunks repeat sequentially until `END\0`. Verified in `readChunk` (`0x01589a00`):

| Field offset | Size | Type | Description |
|---:|---:|---|---|
| `+0x00` | 4 | ASCII | 4-byte chunk type tag (`META`, `SSTR`, `INST`, `PROP`, `PRNT`, `SIGN`, `END\0`) |
| `+0x04` | 4 | `u32` LE | `compressedLength` (`0` means payload is stored uncompressed) |
| `+0x08` | 4 | `u32` LE | `uncompressedLength` (exact byte length after decompression) |
| `+0x0C` | 4 | `u32` LE | `reserved` (always `0` in staged files) |
| `+0x10` | `N` | bytes | Payload (`N = uncompressedLength` if `compressedLength == 0`, else `N = compressedLength`) |

Decompression dispatch (`0x01589abe`..`0x01589ba7`):
1. If `compressedLength == 0`: read `uncompressedLength` bytes verbatim.
2. Else if `compressedLength > 4` and `payload.readUInt32LE(0) === 0xFD2FB528`: decompress with Zstd (`0x01a67de0`).
3. Else: decompress as a raw LZ4 block (`0x029e7150`) into a buffer of `uncompressedLength` bytes.

## Chunk types

Chunk tag constants in `.rdata` (`0x04a17040`..`0x04a17070`), dispatched inside `0x015874b0`:

1. **`META`** (`0x04a17058`, handler `0x01586650`): `u32 entryCount`, followed by `entryCount` pairs of length-prefixed UTF-8 strings (`u32 len`, `bytes`).
2. **`SSTR`** (`0x04a17060`, inline at `0x01587af0`): `u32 version` (`0`), `u32 count`, followed by `count` entries of `[16-byte MD5 hash][u32 len][bytes]`. In `Crossroads.rbxl`, chunk `#0` at offset `0x000020` (`32`) is an uncompressed 790-byte `SSTR` chunk holding 16 shared strings.
3. **`INST`** (`0x04a17040`, handler `0x015859b0`):
   - `u32 classId` (0-based index `< classCount`)
   - `u32 nameLen` + UTF-8 `className`
   - `u8 objectFormat`: `0` = normal objects, `1` = services (includes trailing markers)
   - `u32 instanceCount`
   - `instanceCount * 4` bytes: byte-interleaved big-endian zigzag-delta referent IDs (`readReferents` at `0x0158a1d0`)
   - If `objectFormat == 1`: `instanceCount` trailing `u8` service marker bytes (`1` = service)
4. **`PROP`** (`0x04a17048`, handler `0x01586e70` -> `0x0158ab80`):
   - `u32 classId`
   - `u32 propNameLen` + UTF-8 `propName`
   - `u8 typeId`: binary property encoding tag
   - Type-specific columnar array for all `instanceCount` instances of `classId`.
5. **`PRNT`** (`0x04a17050`, handler `0x015869c0`):
   - `u8 format` (`0`)
   - `u32 linkCount` (matches `instanceCount`)
   - `linkCount * 4` bytes: child referent IDs (`oids`, interleaved zigzag-delta)
   - `linkCount * 4` bytes: parent referent IDs (`pids`, interleaved zigzag-delta; `-1` means root / `DataModel`)
   - In `Crossroads.rbxl`, chunk `#1977` at offset `0x129538` (`1,217,816`) is a 36,941-byte `PRNT` chunk with `linkCount = 4617`.
6. **`SIGN`** (`0x04a17068`, checked at `0x01587d8d`): Embedded cryptographic signature block present in signed built-in plugins (`BuiltInPlugins/Optimized_Embedded_Signature/*.rbxm`).
7. **`END\0`** (`0x04a17070`, checked at `0x01587e40`): Terminates the stream. In `Crossroads.rbxl`, chunk `#1978` at offset `0x132555` (`1,254,773`) has `compressedLength = 0`, `uncompressedLength = 9`, and literal payload `"</roblox>"` (`3C 2F 72 6F 62 6C 6F 78 3E`), ending at byte `1,254,798` (exact EOF).

## Property encoding and interleaved integer arrays

Roblox binary arrays store multi-byte numeric arrays in byte-interleaved big-endian order (all MSB bytes first, then byte 1, byte 2, LSB) to improve LZ4/Zstd compression ratios:

- **Interleaved `u32` array of length `N`**:
  `val[i] = (buf[i] << 24) | (buf[N + i] << 16) | (buf[2*N + i] << 8) | buf[3*N + i]`
- **Zigzag decoding (`i32`)**:
  `signed = (u >>> 1) ^ -(u & 1)`
- **Referent arrays (`INST` and `PRNT`)**:
  Decode interleaved `u32`, unzigzag each element to `i32`, and take the cumulative prefix sum (`acc += delta`).

Property type IDs observed in `Crossroads.rbxl` (1,874 `PROP` chunks total):

| Type ID | Name | Count in `Crossroads.rbxl` | Notes |
|---:|---|---:|---|
| `0x01` | `String` | 390 | `N` sequential `[u32 len][bytes]` |
| `0x02` | `Bool` | 315 | `N` bytes (`0` or `1`) |
| `0x03` | `Int32` | 34 | Interleaved zigzag `i32` |
| `0x04` | `Float32` | 125 | Interleaved rotated IEEE-754 `f32` (sign bit rotated to LSB) |
| `0x05` | `Float64` | 11 | `N` little-endian IEEE-754 `f64` |
| `0x06` | `UDim` | 2 | Interleaved `Float32` scales + interleaved `Int32` offsets |
| `0x07` | `UDim2` | 5 | `scaleX`, `scaleY`, `offsetX`, `offsetY` |
| `0x0b` | `BrickColor` | 1 | Interleaved `u32` palette IDs |
| `0x0c` | `Color3` | 30 | Interleaved `Float32` R, G, B planes |
| `0x0d` | `Vector2` | 6 | Interleaved `Float32` X, Y planes |
| `0x0e` | `Vector3` | 33 | Interleaved `Float32` X, Y, Z planes |
| `0x10` | `CFrame` | 22 | Orientation byte (`0` = full 9-float matrix, `>0` = axis-aligned enum) + interleaved X, Y, Z |
| `0x12` | `Enum` | 209 | Interleaved `u32` enum values |
| `0x13` | `Ref` | 37 | Referent array (`-1` = null) |
| `0x17` | `NumberRange` | 15 | `N` pairs of little-endian `f32` min/max |
| `0x19` | `PhysicalProperties` | 3 | Per-instance flag byte (`0` = default, `1` = 5 little-endian `f32`) |
| `0x1a` | `Color3uint8` | 3 | R plane (`N` bytes), G plane (`N` bytes), B plane (`N` bytes) |
| `0x1b` | `Int64` | 183 | Interleaved 8-byte zigzag `i64` |
| `0x1c` | `SharedString` | 112 | Interleaved `u32` indices into `SSTR` table |
| `0x1e` | `OptionalCFrame` | 3 | `u8` inner type (`0x10`), `CFrame` array, `u8` presence type (`0x02`), `N` presence bytes |
| `0x1f` | `UniqueId` | 204 | Interleaved 16-byte unique IDs |
| `0x20` | `Font` | 5 | Per-instance `[string family][u16 weight][u8 style][string cachedFaceId]` |
| `0x21` | `SecurityCapabilities` | 102 | Interleaved 8-byte `u64` capability bitmasks |
| `0x22` | `Content` | 23 | Newer Content type (`Decal.TextureContent`, `Sound.AudioContent`, `Sky.Skybox*Content`, `SpecialMesh.*Content`) |
| `0x23` | `ContentMap` | 1 | `Terrain.VoxelGridAssetContentMap` (9 bytes for 1 instance) |

Note on forward compatibility: `Crossroads.rbxl` was saved by a newer Studio build containing `0x21`/`0x22`/`0x23` properties and `Avatar*Rules` classes. Because `SerializerBinary::readProp` (`0x01586f45`..`0x01586f58`) looks up each property name on the class descriptor and skips missing descriptors without aborting, older Studio builds and minimal readers can safely skip unrecognized `PROP` chunks.

## How `.rbxl` differs from `.rbxm`

Both `.rbxl` (place) and `.rbxm` (model/plugin) use the exact same binary container, 32-byte header, and chunk format. The differences are semantic and operational:

1. **Root hierarchy in `PRNT`**:
   - A `.rbxl` place defines top-level `DataModel` services (`objectFormat = 1` in `INST`, `parent = -1` in `PRNT`). `Crossroads.rbxl` has 52 top-level instances (`Workspace`, `SoundService`, `Lighting`, `Players`, `StarterPack`, `StarterGui`, `ReplicatedStorage`, `ServerScriptService`, etc.).
   - A `.rbxm` model or built-in plugin defines standalone root instances (`objectFormat = 0` in `INST`, typically a single `Folder` or `Model` with `parent = -1` in `PRNT`).
2. **Compression and signatures in staged files**:
   - `Crossroads.rbxl` stores all 1,979 chunks uncompressed (`compressedLength = 0`) and has no `SIGN` chunk.
   - All 57 staged built-in `.rbxm` plugins use Zstd-compressed `INST`/`PROP`/`PRNT` chunks (`0xFD2FB528`) and include an uncompressed `SIGN` chunk between `PRNT` and `END\0`.
3. **Loading entry point**:
   - `.rbxl` replaces the `DataModel` via `RobloxIDEDoc::open` (`0x00c4880f`).
   - `.rbxm` inserts its root instances into an existing `DataModel` or loads them as a Studio plugin container.

## `Crossroads.rbxl` verified recovery (first 20 classes)

Recovered from staged `Places/Crossroads.rbxl` (`classCount = 102`, `instanceCount = 4617`, `1,979` chunks, `1,254,798` bytes consumed):

| Class ID | Class name | Service (`objectFormat=1`) | Instances | Property chunks (`PROP`) |
|---:|---|---|---:|---:|
| 0 | `AnimationRigData` | false | 2 | 16 |
| 1 | `AssetService` | true | 1 | 10 |
| 2 | `AvatarAbilityRules` | false | 1 | 23 |
| 3 | `AvatarAccessoryRules` | false | 1 | 41 |
| 4 | `AvatarAnimationRules` | false | 1 | 41 |
| 5 | `AvatarBodyRules` | false | 1 | 54 |
| 6 | `AvatarClothingRules` | false | 1 | 48 |
| 7 | `AvatarCollisionRules` | false | 1 | 15 |
| 8 | `AvatarRules` | false | 1 | 10 |
| 9 | `AvatarSettings` | true | 1 | 10 |
| 10 | `BillboardGui` | false | 1 | 36 |
| 11 | `BodyPosition` | false | 4 | 13 |
| 12 | `BodyVelocity` | false | 4 | 12 |
| 13 | `BubbleChatConfiguration` | false | 1 | 25 |
| 14 | `CSGDictionaryService` | true | 1 | 9 |
| 15 | `Camera` | false | 1 | 22 |
| 16 | `ChannelTabsConfiguration` | false | 1 | 19 |
| 17 | `Chat` | true | 1 | 12 |
| 18 | `ChatInputBarConfiguration` | false | 1 | 21 |
| 19 | `ChatWindowConfiguration` | false | 1 | 22 |

## Minimal reader algorithm

```text
1. Read 32 bytes.
   Verify bytes[0..8] == "<roblox!" and bytes[8..14] == 89 FF 0D 0A 1A 0A.
   Read u16 version (must be 0), u32 classCount, u32 instanceCount.
   Allocate classes[classCount] and instances map.

2. Loop while offset + 16 <= fileLength:
   Read 16-byte chunk header: tag[4], compLen (u32), uncompLen (u32), reserved (u32).
   If compLen == 0:
     payload = slice(offset, uncompLen); offset += uncompLen
   Else:
     raw = slice(offset, compLen); offset += compLen
     If compLen > 4 and readU32LE(raw, 0) == 0xFD2FB528:
       payload = zstdDecompress(raw)
     Else:
       payload = lz4BlockDecompress(raw, uncompLen)
   Verify payload.length == uncompLen.

3. Dispatch on tag:
   - "END\0": break.
   - "META": read u32 count, then count pairs of (length-prefixed key, length-prefixed value).
   - "SSTR": read u32 version, u32 count, then count entries of (16-byte md5, length-prefixed bytes).
   - "INST": read u32 classId, string className, u8 objectFormat, u32 count,
             count interleaved zigzag-delta referents, and (if objectFormat == 1) count marker bytes.
             Store classes[classId] and register each referent in instances.
   - "PROP": read u32 classId, string propName, u8 typeId.
             Look up classes[classId]. If propName or typeId is not needed by the target engine,
             skip remaining payload bytes safely; otherwise decode N values for classes[classId].referents.
   - "PRNT": read u8 format (0), u32 linkCount,
             linkCount child referents (oids), linkCount parent referents (pids).
             Attach instances[oids[i]].parent = pids[i] (-1 = DataModel root).
   - "SIGN": ignore or verify embedded plugin signature.
```
