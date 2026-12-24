# DataModel and place serialization decompilation (`RobloxStudioBeta.exe` 0.578.0.5780566)

## Load path and format negotiation

```
Serializer::load (0x01665ef0)
  -> Serializer::checkHeaderForXML (0x01665c60)
       reads 8 bytes, compares against "<roblox!" (0x04a28adc), rewinds to 0
       - if "<roblox!": RBX::SerializerBinary::deserialize (0x015874b0)
       - else: validateXmlHeader (0x01665e80, checks first byte == '<') -> XML loader
```

## Exact schema / version values accepted by this build

Verified directly from disassembly:
- **Binary file header version (`uint16_t` at file offset `0x0E`)**: **ONLY `0`** (`0x015875ad..0x015875b7`: `mov ax, [ebp-0xE2]; test ax, ax; jz loc_15875E0`). Any non-zero value fails immediately with `"Unrecognized version %d"` (`0x04a18544`).
- **`INST` chunk object format (`uint8_t`)**: **ONLY `0` (regular instances) or `1` (service-rooted instances)** (`0x01585ab9..0x01585ac2`). Any other value fails with `"Unrecognized object format %d (expected %d or %d)"` (`0x04a181c4`).
- **`PRNT` chunk parent-link format (`uint8_t`)**: **ONLY `0`** (`0x01586a76..0x01586a7b`). Any other value fails with `"Unrecognized parent link format %d (expected %d)"` (`0x04a1837c`).

## Binary file structure and chunk table

- **32-byte header**:
  - `+0x00` (8 B): `"<roblox!"` (`0x04a1702c`)
  - `+0x08` (6 B): `\x89\xff\r\n\x1a\n` (`0x04a17038`)
  - `+0x0E` (2 B): `uint16_t version` (`0`)
  - `+0x10` (4 B): `uint32_t classCount`
  - `+0x14` (4 B): `uint32_t instanceCount`
  - `+0x18` (8 B): reserved
- **16-byte chunk header (`sub_1589A00` at `0x01589a00`)**:
  - `char type[4]`, `uint32_t compressedLen`, `uint32_t uncompressedLen`, `uint32_t reserved`.
  - Compression selection (`0x01589ab9..0x01589ba5`):
    - `compressedLen == 0`: plain uncompressed bytes.
    - `compressedLen > 4 && *(uint32_t*)buf == 0xFD2FB528`: Zstd (`ZSTD_decompress` at `0x01a67de0`).
    - Otherwise: LZ4 (`LZ4_decompress_safe` at `0x029e7150`).
- **Chunk 4CC table (`.rdata` `0x04a17040..0x04a17074`)**:
  - `INST` (`0x04a17040`) -> `0x015859b0`
  - `PROP` (`0x04a17048`) -> `0x01586e70` -> `0x0158ab80` (type decoder; checks `PropertyDescriptor + 0x20 & 8`)
  - `PRNT` (`0x04a17050`) -> `0x015869c0`
  - `META` (`0x04a17058`) -> `0x01586650` (inline/helper at `0x01587997`)
  - `SSTR` (`0x04a17060`) -> inline at `0x01587af1`
  - `SIGN` (`0x04a17068`) -> `0x01587010` (called at `0x01587d8f`)
  - `END\0` (`0x04a17070`) -> ends stream.
- **Instance referent encoding (`sub_158A1D0` at `0x0158a1d0`)**:
  - Column-interleaved big-endian 32-bit integers (`b0[0..N-1]`, `b1[0..N-1]`, `b2[0..N-1]`, `b3[0..N-1]`), zigzag-untransformed (`(u >> 1) ^ -(u & 1)`), then cumulative delta-decoded (`acc += delta`). Used for `INST` `ids[]`, `PRNT` `oids[]` and `pids[]`, and `Ref` properties.

## Overlap with `/home/dev/src/holyWisp/src/studio_decomp/`

**Substantial overlap (already compiled to WASM in `studio_decomp.wasm`)**:
- `/home/dev/src/holyWisp/src/studio_decomp/serializer/serializer_header.c` (`hw_serializer_check_header_for_xml`, `hw_validate_xml_header`, `hw_serializer_load`)
- `/home/dev/src/holyWisp/src/studio_decomp/serializer/serializer_chunk.c` (`hw_rbxm_buf_read*`, `hw_rbxm_buf_read_interleaved_i32`, `hw_serializer_binary_read_chunk`, `hw_read_physical_properties`)
- `/home/dev/src/holyWisp/src/studio_decomp/serializer/serializer_binary.c` (`hw_serializer_binary_read_meta`, `hw_serializer_binary_read_inst`, `hw_serializer_binary_read_prop`, `hw_serializer_binary_read_prnt`, `hw_serializer_binary_read_sign`, `hw_serializer_binary_deserialize`)

## What a WASM port must reproduce

- [ ] Reuse or mirror `studio_decomp/serializer/` for 32-byte header validation (`version == 0`), 16-byte chunk framing, LZ4 + Zstd (`0xFD2FB528`) decompression, and `META`/`SSTR`/`INST`/`PROP`/`PRNT`/`SIGN`/`END` parsing.
- [ ] Byte-interleaved + zigzag + cumulative-delta referent decoding (`0x0158a1d0`).
- [ ] Full `PROP` value decoders matching `sub_158AB80` (`0x0158ab80`), including SharedString (`SSTR` index), Bool, Int32, Float32, Double, String, CFrame (orient ID + rotated/raw 3x3), Vector3, Color3/Color3uint8, Ref, Enum, PhysicalProperties (`0x0158a8d0`), Attributes, and OptionalCoordinateFrame (`0x19` / `0x1D`+ chunks).
- [ ] XML fallback when header != `"<roblox!"` and first byte == `'<'`.
