#!/usr/bin/env node
// Binary Roblox place/model (.rbxl / .rbxm) parser and verifier.
// Usage: /home/dev/.local/opt/node/bin/node tooling/studio-place-parse.mjs [path/to/file.rbxl]

import fs from 'node:fs';
import zlib from 'node:zlib';

const MAGIC = Buffer.from([
  0x3c, 0x72, 0x6f, 0x62, 0x6c, 0x6f, 0x78, 0x21, // "<roblox!"
  0x89, 0xff, 0x0d, 0x0a, 0x1a, 0x0a,             // binary signature
]);
const ZSTD_MAGIC = 0xfd2fb528;

export const PROP_TYPE_NAMES = {
  0x01: 'String',
  0x02: 'Bool',
  0x03: 'Int32',
  0x04: 'Float32',
  0x05: 'Float64',
  0x06: 'UDim',
  0x07: 'UDim2',
  0x08: 'Ray',
  0x09: 'Faces',
  0x0a: 'Axes',
  0x0b: 'BrickColor',
  0x0c: 'Color3',
  0x0d: 'Vector2',
  0x0e: 'Vector3',
  0x10: 'CFrame',
  0x11: 'Quaternion',
  0x12: 'Enum',
  0x13: 'Ref',
  0x14: 'Vector3int16',
  0x15: 'NumberSequence',
  0x16: 'ColorSequence',
  0x17: 'NumberRange',
  0x18: 'Rect',
  0x19: 'PhysicalProperties',
  0x1a: 'Color3uint8',
  0x1b: 'Int64',
  0x1c: 'SharedString',
  0x1d: 'ProtectedString',
  0x1e: 'OptionalCFrame',
  0x1f: 'UniqueId',
  0x20: 'Font',
  0x21: 'SecurityCapabilities',
  0x22: 'Content',
  0x23: 'ContentMap',
};

// Pure JS LZ4 block decompressor (matches LZ4_decompress_safe at 0x029e7150).
export function decompressLz4Block(src, uncompressedLength) {
  const dst = Buffer.allocUnsafe(uncompressedLength);
  let sp = 0;
  let dp = 0;
  const srcEnd = src.length;

  while (sp < srcEnd) {
    const token = src[sp++];
    let litLen = token >>> 4;
    if (litLen === 15) {
      let b;
      do {
        b = src[sp++];
        litLen += b;
      } while (b === 255);
    }
    if (litLen > 0) {
      src.copy(dst, dp, sp, sp + litLen);
      sp += litLen;
      dp += litLen;
    }
    if (sp >= srcEnd) break;

    const offset = src[sp] | (src[sp + 1] << 8);
    sp += 2;
    if (offset === 0) throw new Error('Invalid LZ4 offset 0');

    let matchLen = (token & 0x0f) + 4;
    if ((token & 0x0f) === 15) {
      let b;
      do {
        b = src[sp++];
        matchLen += b;
      } while (b === 255);
    }

    let ref = dp - offset;
    for (let i = 0; i < matchLen; i++) {
      dst[dp++] = dst[ref++];
    }
  }

  if (dp !== uncompressedLength) {
    throw new Error(`LZ4 decompressed size mismatch: got ${dp}, expected ${uncompressedLength}`);
  }
  return dst;
}

export function decompressChunkPayload(buf, offset, compLen, uncompLen) {
  if (compLen === 0) {
    return {
      compression: 'none',
      data: buf.subarray(offset, offset + uncompLen),
    };
  }
  const slice = buf.subarray(offset, offset + compLen);
  if (compLen > 4 && slice.readUInt32LE(0) === ZSTD_MAGIC) {
    const out = zlib.zstdDecompressSync(slice);
    if (out.length !== uncompLen) {
      throw new Error(`Zstd decompressed size mismatch: got ${out.length}, expected ${uncompLen}`);
    }
    return { compression: 'zstd', data: out };
  }
  return { compression: 'lz4', data: decompressLz4Block(slice, uncompLen) };
}

export function unzigzag32(u) {
  return (u >>> 1) ^ -(u & 1);
}

// Decode Roblox byte-interleaved big-endian uint32 array.
export function readInterleavedU32(buf, pos, count) {
  const out = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    out[i] =
      ((buf[pos + i] << 24) |
        (buf[pos + count + i] << 16) |
        (buf[pos + count * 2 + i] << 8) |
        buf[pos + count * 3 + i]) >>> 0;
  }
  return out;
}

export function readReferents(buf, pos, count) {
  const raw = readInterleavedU32(buf, pos, count);
  const refs = new Int32Array(count);
  let acc = 0;
  for (let i = 0; i < count; i++) {
    acc += unzigzag32(raw[i]);
    refs[i] = acc;
  }
  return { refs, nextPos: pos + count * 4 };
}

export function parseRobloxBinary(buf, options = {}) {
  const { stopAfterTree = false } = options;
  if (buf.length < 32) {
    throw new Error(`File too small (${buf.length} bytes)`);
  }
  if (!buf.subarray(0, 14).equals(MAGIC)) {
    throw new Error(`Invalid binary header magic: ${buf.subarray(0, 14).toString('hex')}`);
  }

  const version = buf.readUInt16LE(14);
  const classCount = buf.readUInt32LE(16);
  const instanceCount = buf.readUInt32LE(20);
  const reserved = buf.subarray(24, 32).toString('hex');

  const chunks = [];
  const classes = new Map(); // classId -> { classId, className, isService, instanceCount, referents, properties }
  const instances = new Map(); // referent -> { referent, classId, className, parent, name, propCount }
  const meta = {};
  const sharedStrings = [];
  let hasSign = false;
  let prntLinks = [];

  let pos = 32;
  let chunkIndex = 0;
  while (pos + 16 <= buf.length) {
    const chunkOffset = pos;
    const type = buf.subarray(pos, pos + 4).toString('latin1');
    const compLen = buf.readUInt32LE(pos + 4);
    const uncompLen = buf.readUInt32LE(pos + 8);
    const chunkReserved = buf.readUInt32LE(pos + 12);
    pos += 16;

    const payloadLen = compLen === 0 ? uncompLen : compLen;
    if (pos + payloadLen > buf.length) {
      throw new Error(`Truncated chunk #${chunkIndex} (${type}) at offset 0x${chunkOffset.toString(16)}`);
    }

    const { compression, data } = decompressChunkPayload(buf, pos, compLen, uncompLen);
    pos += payloadLen;

    const chunkSummary = {
      index: chunkIndex++,
      offset: chunkOffset,
      type: type.replace(/\0/g, '\\0'),
      rawType: type,
      compressedLength: compLen,
      uncompressedLength: uncompLen,
      reserved: chunkReserved,
      compression,
    };
    chunks.push(chunkSummary);

    if (type === 'END\0') {
      break;
    } else if (type === 'META') {
      let p = 0;
      const entryCount = data.readUInt32LE(p); p += 4;
      for (let i = 0; i < entryCount; i++) {
        const kLen = data.readUInt32LE(p); p += 4;
        const k = data.subarray(p, p + kLen).toString('utf8'); p += kLen;
        const vLen = data.readUInt32LE(p); p += 4;
        const v = data.subarray(p, p + vLen).toString('utf8'); p += vLen;
        meta[k] = v;
      }
    } else if (type === 'SSTR') {
      let p = 0;
      const sstrVersion = data.readUInt32LE(p); p += 4;
      const count = data.readUInt32LE(p); p += 4;
      for (let i = 0; i < count; i++) {
        const md5 = data.subarray(p, p + 16).toString('hex'); p += 16;
        const len = data.readUInt32LE(p); p += 4;
        const preview = data.subarray(p, p + Math.min(len, 64)).toString('utf8');
        p += len;
        sharedStrings.push({ index: i, version: sstrVersion, md5, length: len, preview });
      }
    } else if (type === 'SIGN') {
      hasSign = true;
    } else if (type === 'INST') {
      let p = 0;
      const classId = data.readUInt32LE(p); p += 4;
      const nameLen = data.readUInt32LE(p); p += 4;
      const className = data.subarray(p, p + nameLen).toString('utf8'); p += nameLen;
      const objectFormat = data[p++];
      const count = data.readUInt32LE(p); p += 4;
      const { refs, nextPos } = readReferents(data, p, count);
      p = nextPos;
      let serviceMarkers = null;
      if (objectFormat === 1) {
        serviceMarkers = Array.from(data.subarray(p, p + count));
        p += count;
      }
      const cls = {
        classId,
        className,
        objectFormat,
        isService: objectFormat === 1,
        instanceCount: count,
        referents: Array.from(refs),
        serviceMarkers,
        properties: [],
      };
      classes.set(classId, cls);
      for (const ref of refs) {
        instances.set(ref, {
          referent: ref,
          classId,
          className,
          parent: -1,
          name: null,
          propCount: 0,
        });
      }
      chunkSummary.detail = { classId, className, objectFormat, count };
    } else if (type === 'PROP') {
      let p = 0;
      const classId = data.readUInt32LE(p); p += 4;
      const propNameLen = data.readUInt32LE(p); p += 4;
      const propName = data.subarray(p, p + propNameLen).toString('utf8'); p += propNameLen;
      const typeId = data[p++];
      const typeName = PROP_TYPE_NAMES[typeId] || `Unknown(0x${typeId.toString(16)})`;
      const cls = classes.get(classId);
      if (cls) {
        cls.properties.push({ name: propName, typeId, typeName, payloadBytes: data.length - p });
        for (const ref of cls.referents) {
          const inst = instances.get(ref);
          if (inst) inst.propCount++;
        }
        // Decode Name string values so top-level instance trees have real names
        if (propName === 'Name' && typeId === 0x01) {
          let sp = p;
          for (let i = 0; i < cls.referents.length; i++) {
            const sLen = data.readUInt32LE(sp); sp += 4;
            const val = data.subarray(sp, sp + sLen).toString('utf8'); sp += sLen;
            const inst = instances.get(cls.referents[i]);
            if (inst) inst.name = val;
          }
        }
      }
      chunkSummary.detail = { classId, className: cls?.className ?? null, propName, typeId, typeName };
    } else if (type === 'PRNT') {
      let p = 0;
      const format = data[p++];
      const linkCount = data.readUInt32LE(p); p += 4;
      const childRes = readReferents(data, p, linkCount);
      p = childRes.nextPos;
      const parentRes = readReferents(data, p, linkCount);
      p = parentRes.nextPos;
      prntLinks = [];
      for (let i = 0; i < linkCount; i++) {
        const childId = childRes.refs[i];
        const parentId = parentRes.refs[i];
        prntLinks.push([childId, parentId]);
        const inst = instances.get(childId);
        if (inst) inst.parent = parentId;
      }
      chunkSummary.detail = { format, linkCount };
      if (stopAfterTree) break;
    }
  }

  // Top-level instances (parent === -1) in PRNT order
  const topLevel = [];
  for (const [childId, parentId] of prntLinks) {
    if (parentId === -1) {
      const inst = instances.get(childId);
      if (inst) topLevel.push(inst);
    }
  }

  return {
    header: {
      magic: '<roblox!',
      signatureHex: buf.subarray(8, 14).toString('hex'),
      version,
      classCount,
      instanceCount,
      reservedHex: reserved,
    },
    fileSize: buf.length,
    bytesConsumed: pos,
    meta,
    sharedStringCount: sharedStrings.length,
    sharedStringsPreview: sharedStrings.slice(0, 5),
    hasSign,
    chunkCount: chunks.length,
    chunks,
    classes: Array.from(classes.values()),
    instances: Array.from(instances.values()),
    topLevel,
  };
}

// CLI mode
if (import.meta.url === `file://${process.argv[1]}`) {
  const target = process.argv[2] || '/home/dev/.cache/vibeos-roblox-studio/stage/Places/Crossroads.rbxl';
  const buf = fs.readFileSync(target);
  const parsed = parseRobloxBinary(buf);

  const chunkTypeCounts = {};
  const compressionCounts = {};
  for (const c of parsed.chunks) {
    chunkTypeCounts[c.type] = (chunkTypeCounts[c.type] || 0) + 1;
    compressionCounts[c.compression] = (compressionCounts[c.compression] || 0) + 1;
  }

  const propTypeCounts = {};
  for (const cls of parsed.classes) {
    for (const pr of cls.properties) {
      const key = `0x${pr.typeId.toString(16).padStart(2, '0')} ${pr.typeName}`;
      propTypeCounts[key] = (propTypeCounts[key] || 0) + 1;
    }
  }

  const first20Classes = parsed.classes.slice(0, 20).map((c) => ({
    classId: c.classId,
    className: c.className,
    isService: c.isService,
    instanceCount: c.instanceCount,
    propertyCount: c.properties.length,
  }));

  const first20Instances = parsed.instances.slice(0, 20).map((inst) => ({
    referent: inst.referent,
    className: inst.className,
    name: inst.name,
    parent: inst.parent,
    propertyCount: inst.propCount,
  }));

  console.log(JSON.stringify({
    file: target,
    fileSize: parsed.fileSize,
    bytesConsumed: parsed.bytesConsumed,
    header: parsed.header,
    meta: parsed.meta,
    sharedStringCount: parsed.sharedStringCount,
    hasSign: parsed.hasSign,
    chunkCount: parsed.chunkCount,
    chunkTypeCounts,
    compressionCounts,
    propTypeCounts,
    topLevelCount: parsed.topLevel.length,
    topLevel: parsed.topLevel.map((t) => ({ referent: t.referent, className: t.className, name: t.name, propertyCount: t.propCount })),
    first20Classes,
    first20Instances,
    first5Chunks: parsed.chunks.slice(0, 5),
    last3Chunks: parsed.chunks.slice(-3),
  }, null, 2));
}
