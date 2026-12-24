import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import zlib from 'node:zlib';

import {
	convertPhysicalPropertiesPayloadTo0578,
	convertPlaceBinaryForStudio0578,
	ROBLOX_PROP_TYPE_PHYSICAL_PROPERTIES,
} from './robloxPlaceFormat.ts';
import { parseRobloxBinary, decompressChunkPayload } from '../../../tooling/studio-place-parse.mjs';

const CROSSROADS_PATH = '/home/dev/.cache/vibeos-roblox-studio/stage/Places/Crossroads.rbxl';
const nodeZstd = (src) => new Uint8Array(zlib.zstdDecompressSync(src));

function f32Bytes(val) {
	const buf = new Uint8Array(4);
	new DataView(buf.buffer).setFloat32(0, val, true);
	return buf;
}

function readF32(buf, offset) {
	return new DataView(buf.buffer, buf.byteOffset + offset, 4).getFloat32(0, true);
}

function concatBytes(...parts) {
	const total = parts.reduce((acc, p) => acc + p.byteLength, 0);
	const out = new Uint8Array(total);
	let pos = 0;
	for (const p of parts) {
		out.set(p, pos);
		pos += p.byteLength;
	}
	return out;
}

function makeChunk(tag, payload) {
	const out = new Uint8Array(16 + payload.byteLength);
	for (let i = 0; i < 4; i++) out[i] = tag.charCodeAt(i);
	const dv = new DataView(out.buffer);
	dv.setUint32(4, 0, true); // uncompressed
	dv.setUint32(8, payload.byteLength, true);
	dv.setUint32(12, 0, true);
	out.set(payload, 16);
	return out;
}

function makeSyntheticPlaceWithPhysProp(physPayload, instanceCount) {
	const header = new Uint8Array(32);
	header.set(new TextEncoder().encode('<roblox!'), 0);
	header.set([0x89, 0xff, 0x0d, 0x0a, 0x1a, 0x0a], 8);
	const hdv = new DataView(header.buffer);
	hdv.setUint16(14, 0, true); // version
	hdv.setUint32(16, 1, true); // classCount
	hdv.setUint32(20, instanceCount, true); // instanceCount

	// INST chunk for classId 0 ("Part")
	const className = new TextEncoder().encode('Part');
	const refs = new Uint8Array(instanceCount * 4);
	// Interleaved zigzag-delta for 0, 1, 2, ... (delta 0 for first, delta +1 => zigzag 2 for rest)
	for (let i = 1; i < instanceCount; i++) {
		refs[instanceCount * 3 + i] = 2;
	}
	const instPayload = new Uint8Array(4 + 4 + className.byteLength + 1 + 4 + refs.byteLength);
	const idv = new DataView(instPayload.buffer);
	let p = 0;
	idv.setUint32(p, 0, true); p += 4;
	idv.setUint32(p, className.byteLength, true); p += 4;
	instPayload.set(className, p); p += className.byteLength;
	instPayload[p++] = 0; // objectFormat
	idv.setUint32(p, instanceCount, true); p += 4;
	instPayload.set(refs, p);

	// PROP chunk for CustomPhysicalProperties (typeId 0x19)
	const propName = new TextEncoder().encode('CustomPhysicalProperties');
	const propPayload = new Uint8Array(4 + 4 + propName.byteLength + 1 + physPayload.byteLength);
	const pdv = new DataView(propPayload.buffer);
	p = 0;
	pdv.setUint32(p, 0, true); p += 4;
	pdv.setUint32(p, propName.byteLength, true); p += 4;
	propPayload.set(propName, p); p += propName.byteLength;
	propPayload[p++] = ROBLOX_PROP_TYPE_PHYSICAL_PROPERTIES;
	propPayload.set(physPayload, p);

	// PRNT chunk (all parented to -1 => zigzag 1 for first, delta 0 for rest)
	const pids = new Uint8Array(instanceCount * 4);
	if (instanceCount > 0) pids[instanceCount * 3] = 1;
	const prntPayload = new Uint8Array(1 + 4 + instanceCount * 8);
	const prdv = new DataView(prntPayload.buffer);
	prntPayload[0] = 0;
	prdv.setUint32(1, instanceCount, true);
	prntPayload.set(refs, 5);
	prntPayload.set(pids, 5 + instanceCount * 4);

	const endPayload = new TextEncoder().encode('</roblox>');

	return concatBytes(
		header,
		makeChunk('INST', instPayload),
		makeChunk('PROP', propPayload),
		makeChunk('PRNT', prntPayload),
		makeChunk('END\0', endPayload),
	);
}

test('Crossroads.rbxl converts all three PhysicalProperties chunks to exact 0.578 schema', () => {
	const rawBuf = fs.readFileSync(CROSSROADS_PATH);
	const raw = new Uint8Array(rawBuf.buffer, rawBuf.byteOffset, rawBuf.byteLength);

	const result = convertPlaceBinaryForStudio0578(raw, { zstdDecompress: nodeZstd });
	assert.equal(result.modified, true);
	assert.equal(result.header.classCount, 102);
	assert.equal(result.header.instanceCount, 4617);
	assert.equal(result.convertedChunks.length, 3);

	// chunk#1023: Part.CustomPhysicalProperties (1678 instances: 1672 default + 6 custom)
	const partChunk = result.convertedChunks[0];
	assert.equal(partChunk.chunkIndex, 1023);
	assert.equal(partChunk.className, 'Part');
	assert.equal(partChunk.propName, 'CustomPhysicalProperties');
	assert.equal(partChunk.typeId, 0x19);
	assert.equal(partChunk.instanceCount, 1678);
	assert.equal(partChunk.inputPayloadBytes, 1672 * 1 + 6 * 25);
	assert.equal(partChunk.outputPayloadBytes, 1672 * 1 + 6 * 21);
	assert.equal(partChunk.defaultCount, 1672);
	assert.equal(partChunk.customCount, 6);
	assert.equal(partChunk.convertedDefaultFlags, 1672);
	assert.equal(partChunk.droppedAcousticAbsorptionCount, 6);

	// chunk#1378: SpawnLocation (7 defaults) and chunk#1580: Terrain (1 default)
	assert.equal(result.convertedChunks[1].chunkIndex, 1378);
	assert.equal(result.convertedChunks[1].className, 'SpawnLocation');
	assert.equal(result.convertedChunks[1].outputPayloadBytes, 7);
	assert.equal(result.convertedChunks[2].chunkIndex, 1580);
	assert.equal(result.convertedChunks[2].className, 'Terrain');
	assert.equal(result.convertedChunks[2].outputPayloadBytes, 1);

	// Exact file size delta: 6 custom parts dropped 4 bytes (acousticAbsorption) each = -24 bytes.
	assert.equal(result.outputSize, result.inputSize - 24);

	// Re-parse converted output with the independent reference parser.
	const parsed = parseRobloxBinary(Buffer.from(result.output));
	assert.equal(parsed.classes.length, 102);
	assert.equal(parsed.instances.length, 4617);
	assert.equal(parsed.bytesConsumed, result.output.byteLength);

	// Inspect every 0x19 chunk in the converted output: every flag must be 0x00 or 0x01,
	// and all 6 custom Part floats must round-trip bit-for-bit.
	const outBuf = Buffer.from(result.output);
	const expectedPartTail = [0.7, 0.0, 1.0, 1.0, 1.0];
	let verifiedPart1674 = false;

	for (const c of parsed.chunks) {
		if (c.rawType !== 'PROP' || c.detail?.typeId !== 0x19) continue;
		const { data } = decompressChunkPayload(outBuf, c.offset + 16, c.compressedLength, c.uncompressedLength);
		const nameLen = data.readUInt32LE(4);
		const payload = data.subarray(4 + 4 + nameLen + 1);
		const cls = parsed.classes.find((x) => x.classId === c.detail.classId);

		let off = 0;
		for (let i = 0; i < cls.instanceCount; i++) {
			const flag = payload[off++];
			assert.ok(flag === 0x00 || flag === 0x01, `Unexpected flag 0x${flag.toString(16)} in ${cls.className}[${i}]`);
			if (flag === 0x01) {
				const floats = [
					readF32(payload, off),
					readF32(payload, off + 4),
					readF32(payload, off + 8),
					readF32(payload, off + 12),
					readF32(payload, off + 16),
				];
				off += 20;
				if (cls.className === 'Part' && i === 1674) {
					for (let k = 0; k < 5; k++) {
						assert.equal(Math.fround(floats[k]), Math.fround(expectedPartTail[k]));
					}
					verifiedPart1674 = true;
				}
			}
		}
		assert.equal(off, payload.byteLength);
	}
	assert.equal(verifiedPart1674, true);

	// Newer-schema PROP types (> 0x20) are audited and reported explicitly.
	assert.equal(result.unsupportedNewerProps.length, 102 + 23 + 1);
	assert.ok(result.limitations.some((l) => l.includes('AcousticAbsorption')));

	// Idempotency: converting the converted file is a no-op with identical bytes.
	const second = convertPlaceBinaryForStudio0578(result.output, { zstdDecompress: nodeZstd });
	assert.equal(second.modified, false);
	assert.deepEqual(second.output, result.output);
});

test('general rule on synthetic mixed-version PhysicalProperties chunk and error cases', () => {
	// 4 instances:
	// [0] v1 default (0x00)
	// [1] v1 custom  (0x01 + 5 floats)
	// [2] v2 default (0x02)
	// [3] v2 custom  (0x03 + 5 floats + acousticAbsorption)
	const v1CustomFloats = [0.5, 0.25, 0.75, 1.5, 2.0];
	const v2CustomFloats = [1.25, 0.4, 0.6, 3.0, 4.5];
	const acousticVal = 0.85;

	const synthPayload = concatBytes(
		new Uint8Array([0x00]),
		new Uint8Array([0x01]),
		...v1CustomFloats.map(f32Bytes),
		new Uint8Array([0x02]),
		new Uint8Array([0x03]),
		...v2CustomFloats.map(f32Bytes),
		f32Bytes(acousticVal),
	);

	// Direct payload test
	const direct = convertPhysicalPropertiesPayloadTo0578(synthPayload, 4);
	assert.equal(direct.changed, true);
	assert.equal(direct.defaultCount, 2);
	assert.equal(direct.customCount, 2);
	assert.equal(direct.convertedDefaultFlags, 1);
	assert.equal(direct.droppedAcousticAbsorptionCount, 1);
	assert.equal(direct.outputPayloadBytes, 2 * 1 + 2 * 21);
	assert.equal(direct.droppedAcousticAbsorptionEntries.length, 1);
	assert.equal(direct.droppedAcousticAbsorptionEntries[0].instanceIndex, 3);
	assert.equal(
		Math.fround(direct.droppedAcousticAbsorptionEntries[0].acousticAbsorption),
		Math.fround(acousticVal),
	);

	// Full binary .rbxl round-trip on synthetic place
	const synthPlace = makeSyntheticPlaceWithPhysProp(synthPayload, 4);
	const conv = convertPlaceBinaryForStudio0578(synthPlace);
	assert.equal(conv.modified, true);
	assert.equal(conv.convertedChunks.length, 1);
	assert.equal(conv.convertedChunks[0].outputPayloadBytes, 2 * 1 + 2 * 21);

	// Verify every flag byte and float value in the output
	const out = direct.output;
	let off = 0;
	assert.equal(out[off++], 0x00); // [0]
	assert.equal(out[off++], 0x01); // [1]
	for (let k = 0; k < 5; k++) {
		assert.equal(Math.fround(readF32(out, off)), Math.fround(v1CustomFloats[k]));
		off += 4;
	}
	assert.equal(out[off++], 0x00); // [2]
	assert.equal(out[off++], 0x01); // [3]
	for (let k = 0; k < 5; k++) {
		assert.equal(Math.fround(readF32(out, off)), Math.fround(v2CustomFloats[k]));
		off += 4;
	}
	assert.equal(off, out.byteLength);

	// Reject unknown flag bits and truncated payloads
	assert.throws(
		() => convertPhysicalPropertiesPayloadTo0578(new Uint8Array([0x04]), 1),
		/Unsupported PhysicalProperties flag byte 0x04/,
	);
	assert.throws(
		() => convertPhysicalPropertiesPayloadTo0578(new Uint8Array([0x03, 0, 0, 0, 0]), 1),
		/truncated reading custom floats/,
	);
});

test('real staged LZ4-block and Zstd .rbxm files decompress and validate cleanly', () => {
	const lz4File = '/home/dev/.cache/vibeos-roblox-studio/stage/content/avatar/characterR15.rbxm';
	if (fs.existsSync(lz4File)) {
		const rawBuf = fs.readFileSync(lz4File);
		const raw = new Uint8Array(rawBuf.buffer, rawBuf.byteOffset, rawBuf.byteLength);
		const parsed = parseRobloxBinary(rawBuf);
		assert.ok(parsed.chunks.some((c) => c.compression === 'lz4'), 'expected real LZ4 chunks');
		const conv = convertPlaceBinaryForStudio0578(raw, { zstdDecompress: nodeZstd });
		assert.equal(conv.totalChunks, parsed.chunkCount);
	}

	const pluginsDir = '/home/dev/.cache/vibeos-roblox-studio/stage/BuiltInPlugins/Optimized_Embedded_Signature';
	if (fs.existsSync(pluginsDir)) {
		const zstdFile = fs.readdirSync(pluginsDir).find((f) => f.endsWith('.rbxm'));
		assert.ok(zstdFile);
		const rawBuf = fs.readFileSync(`${pluginsDir}/${zstdFile}`);
		const raw = new Uint8Array(rawBuf.buffer, rawBuf.byteOffset, rawBuf.byteLength);
		const parsed = parseRobloxBinary(rawBuf);
		assert.ok(parsed.chunks.some((c) => c.compression === 'zstd'), 'expected real Zstd chunks');
		const conv = convertPlaceBinaryForStudio0578(raw, { zstdDecompress: nodeZstd });
		assert.equal(conv.totalChunks, parsed.chunkCount);
		assert.equal(conv.modified, false);
	}
});
