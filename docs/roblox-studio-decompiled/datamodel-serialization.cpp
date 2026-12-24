// Decompiled C++ reference for RobloxStudioBeta.exe 0.578.0.5780566 (PE32 i386, ImageBase 0x00400000)
// Subsystem: DataModel & Place Serialization (Binary RBXL/RBXM + XML dispatch)
// Note: Full C11 WASM-compiled implementations of these exact functions already exist in
//       /home/dev/src/holyWisp/src/studio_decomp/serializer/{serializer_header.c,serializer_chunk.c,serializer_binary.c}.

#include <cstdint>
#include <cstring>

// ============================================================================
// 1. Binary header layout (32 bytes, verified in sub_15874B0 @ 0x015874b0)
// ============================================================================
#pragma pack(push, 1)
struct RbxmBinaryHeader_Verified {
    char     magic[8];        // +0x00: "<roblox!" (0x04a1702c / 0x04a17030, checked at 0x0158756f..0x01587584)
    uint8_t  signature[6];    // +0x08: 89 ff 0d 0a 1a 0a (0x04a17038, checked at 0x0158758a..0x015875a7)
    uint16_t version;         // +0x0E: ONLY 0 accepted (0x015875ad..0x015875b7); else "Unrecognized version %d" (0x04a18544)
    uint32_t classCount;      // +0x10: number of INST classes ([ebp-0xE0], 0x01587604)
    uint32_t instanceCount;   // +0x14: total instance count ([ebp-0xDC])
    uint8_t  reserved[8];     // +0x18..+0x1F: reserved 8 bytes
};

struct RbxmChunkHeader_Verified {
    char     type[4];         // +0x00: 4CC ("META", "SSTR", "INST", "PROP", "PRNT", "SIGN", "END\0")
    uint32_t compressedLen;   // +0x04: 0 => plain uncompressed data; >0 => LZ4 or Zstd compressed
    uint32_t uncompressedLen; // +0x08: decompressed byte size
    uint32_t reserved;        // +0x0C: reserved
};
#pragma pack(pop)

// ============================================================================
// 2. Serializer::checkHeaderForXML (0x01665c60) & Serializer::load (0x01665ef0)
//    Reads first 8 bytes, rewinds to 0; if memcmp(hdr, "<roblox!", 8) == 0 ->
//    calls RBX::SerializerBinary::deserialize (0x015874b0); else validates '<'
//    (0x01665e80) and dispatches to XML parser.
// ============================================================================

// ============================================================================
// 3. RBX::SerializerBinary::readChunk (0x01589a00)
//    Decompression dispatch verified at 0x01589ab9..0x01589ba5:
//      - compressedLen == 0: raw read of uncompressedLen bytes (" << plain data")
//      - compressedLen > 4 && *(uint32_t*)compBuf == 0xFD2FB528:
//            ZSTD_decompress (0x01a67de0)
//      - otherwise:
//            LZ4_decompress_safe (0x029e7150)
// ============================================================================

// ============================================================================
// 4. RBX::SerializerBinary::deserialize (0x015874b0) chunk dispatch loop
//    Verified 4CC table at .rdata 0x04a17040..0x04a17074:
//      - "INST" (0x04a17040) @ 0x01587746 -> sub_15859B0 (0x015859b0)
//          Reads typeName (len-prefixed), uint8_t format (ONLY 0 or 1 accepted at 0x01585abc..0x01585ac2;
//          else "Unrecognized object format %d (expected %d or %d)"), uint32_t idCount,
//          interleaved delta+zigzag int32 referents via sub_158A1D0 (0x0158a1d0), and if format==1, idCount service flags.
//      - "PROP" (0x04a17048) @ 0x0158781f -> sub_1586E70 (0x01586e70) -> sub_158AB80 (0x0158ab80)
//          Reads classId (u32), propName (string), resolves Reflection::PropertyDescriptor (sub_2A014E0),
//          checks descriptor flags bit 3 (+0x20 & 8), dispatches on property type in sub_158AB80.
//      - "PRNT" (0x04a17050) @ 0x01587916 -> sub_15869C0 (0x015869c0)
//          Reads uint8_t format (ONLY 0 accepted at 0x01586a76..0x01586a7b;
//          else "Unrecognized parent link format %d (expected %d)"), uint32_t linkCount,
//          then calls sub_158A1D0 (0x0158a1d0) twice: child oids[], parent pids[].
//      - "META" (0x04a17058) @ 0x01587997 -> sub_1586650 (0x01586650): u32 count, count * (string key, string value)
//      - "SSTR" (0x04a17060) @ 0x01587af1 -> shared string table (format==0, u32 count, count * (16-byte MD5 + string))
//      - "SIGN" (0x04a17068) @ 0x01587d8f -> sub_1587010 (0x01587010): signature chunk
//      - "END\0" (0x04a17070) -> terminates chunk loop.
// ============================================================================
