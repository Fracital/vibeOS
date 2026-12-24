// Roblox binary place (.rbxl / .rbxm) schema converter for RobloxStudioBeta.exe 0.578.0.5780566.
//
// Decompiled ground truth from staged RobloxStudioBeta.exe (PE32 i386, ImageBase = 0x00400000):
// - SerializerBinary::deserialize: 0x015874b0
// - SerializerBinary::readChunk:   0x01589a00 (plain when compLen == 0, Zstd 0xFD2FB528 at 0x01a67de0,
//   LZ4 block at 0x029e7150)
// - SerializerBinary::readProp:    0x01586e70 (looks up PropertyDescriptor at 0x01586f45; safely skips
//   missing or non-serializable descriptors at 0x01586f4e / 0x01586f58 before invoking 0x0158ab80)
// - SerializerBinary::applyProp:   0x0158ab80 (implements property typeIds 0x01..0x20, ending at Font 0x20;
//   types 0x21 SecurityCapabilities, 0x22 Content, 0x23 ContentMap are not implemented in 0.578)
// - readPhysicalProperties:        0x0158a8d0..0x0158ab74 (typeId 0x19)
//   Reads 1-byte customizeProp (0x0158a8fb, " << customizeProp" at 0x04a17434) and branches at 0x0158a953:
//     cmp byte ptr [ebp-0Dh], 0
//     jz  loc_158AB07
//   It treats the leading byte as a boolean (0 = default, any nonzero = custom), NOT a bitfield.
//   When nonzero it unconditionally reads 5 little-endian IEEE-754 f32 values (20 bytes):
//     density (0x0158a969), friction (0x0158a99d), elasticity (0x0158a9d4),
//     frictionWeight (0x0158aa0b), elasticityWeight (0x0158aa42).
//   There is no AcousticAbsorption field in build 0.578.0.5780566.
//
// Newer Studio builds encode PhysicalProperties (typeId 0x19) with a bitfield leading byte:
//   - bit 0 (0x01): custom properties present (5 f32 values, 20 bytes)
//   - bit 1 (0x02): v2 / acoustic-capable bit; when paired with bit 0 (flag 0x03), a 6th little-endian
//                   f32 (acousticAbsorption, 4 bytes) follows the 5 floats (25 bytes total).
//                   When bit 0 is clear (flag 0x02), the instance is default (1 byte total, 0 floats).
//
// Because 0.578 checks customizeProp != 0, a newer 0x02 default byte is misread as custom (21 bytes),
// desynchronizing the stream until MemoryInputStream::read hits EOF. Re-encoding every typeId 0x19
// PROP chunk to 0x00 (default) or 0x01 + 5 floats (custom, dropping AcousticAbsorption) produces a
// valid .rbxl that build 0.578.0.5780566 loads natively.

export const ROBLOX_0578_MAX_PROP_TYPE_ID = 0x20;
export const ROBLOX_PROP_TYPE_PHYSICAL_PROPERTIES = 0x19;

const BINARY_MAGIC = new Uint8Array([
	0x3c, 0x72, 0x6f, 0x62, 0x6c, 0x6f, 0x78, 0x21, // "<roblox!"
]);
const BINARY_SIG = new Uint8Array([0x89, 0xff, 0x0d, 0x0a, 0x1a, 0x0a]);
const ZSTD_FRAME_MAGIC_LE = 0xfd2fb528;

const PROP_TYPE_NAMES: Readonly<Record<number, string>> = {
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
	0x0f: 'Vector2int16',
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

export type ZstdDecompressHook = (
	src: Uint8Array,
	expectedUncompressedLength: number,
) => Uint8Array;

export interface DroppedAcousticAbsorptionEntry {
	instanceIndex: number;
	acousticAbsorption: number;
}

export interface PhysicalPropertiesConversionResult {
	output: Uint8Array;
	changed: boolean;
	instanceCount: number;
	inputPayloadBytes: number;
	outputPayloadBytes: number;
	defaultCount: number;
	customCount: number;
	convertedDefaultFlags: number;
	droppedAcousticAbsorptionCount: number;
	droppedAcousticAbsorptionEntries: DroppedAcousticAbsorptionEntry[];
}

export interface ConvertedChunkReport {
	chunkIndex: number;
	inputOffset: number;
	outputOffset: number;
	classId: number;
	className: string;
	propName: string;
	typeId: number;
	typeName: string;
	instanceCount: number;
	inputPayloadBytes: number;
	outputPayloadBytes: number;
	inputUncompressedLength: number;
	outputUncompressedLength: number;
	defaultCount: number;
	customCount: number;
	convertedDefaultFlags: number;
	droppedAcousticAbsorptionCount: number;
	droppedAcousticAbsorptionEntries: DroppedAcousticAbsorptionEntry[];
}

export interface UnsupportedNewerPropReport {
	chunkIndex: number;
	inputOffset: number;
	classId: number;
	className: string;
	propName: string;
	typeId: number;
	typeName: string;
	payloadBytes: number;
	guestSkipsSafely: boolean;
}

export interface PlaceBinaryConvertOptions {
	zstdDecompress?: ZstdDecompressHook;
}

export interface PlaceBinaryConvertResult {
	output: Uint8Array;
	modified: boolean;
	inputSize: number;
	outputSize: number;
	header: {
		version: number;
		classCount: number;
		instanceCount: number;
	};
	totalChunks: number;
	convertedChunks: ConvertedChunkReport[];
	unsupportedNewerProps: UnsupportedNewerPropReport[];
	limitations: string[];
}

const utf8Decoder = new TextDecoder('utf-8');

function readU16LE(buf: Uint8Array, pos: number): number {
	return buf[pos]! | (buf[pos + 1]! << 8);
}

function readU32LE(buf: Uint8Array, pos: number): number {
	return (
		(buf[pos]! |
			(buf[pos + 1]! << 8) |
			(buf[pos + 2]! << 16) |
			(buf[pos + 3]! << 24)) >>>
		0
	);
}

function writeU32LE(buf: Uint8Array, pos: number, val: number): void {
	buf[pos] = val & 0xff;
	buf[pos + 1] = (val >>> 8) & 0xff;
	buf[pos + 2] = (val >>> 16) & 0xff;
	buf[pos + 3] = (val >>> 24) & 0xff;
}

function readF32LE(buf: Uint8Array, pos: number): number {
	const dv = new DataView(buf.buffer, buf.byteOffset + pos, 4);
	return dv.getFloat32(0, true);
}

function readAscii(buf: Uint8Array, start: number, end: number): string {
	let s = '';
	for (let i = start; i < end; i++) {
		s += String.fromCharCode(buf[i]!);
	}
	return s;
}

function decompressLz4Block(src: Uint8Array, uncompressedLength: number): Uint8Array {
	const dst = new Uint8Array(uncompressedLength);
	let sp = 0;
	let dp = 0;
	const srcEnd = src.byteLength;

	while (sp < srcEnd) {
		const token = src[sp++]!;
		let litLen = token >>> 4;
		if (litLen === 15) {
			let b = 0;
			do {
				if (sp >= srcEnd) {
					throw new Error(`LZ4 truncated literal length (${dp} != ${uncompressedLength})`);
				}
				b = src[sp++]!;
				litLen += b;
			} while (b === 255);
		}
		if (litLen > 0) {
			if (sp + litLen > srcEnd || dp + litLen > uncompressedLength) {
				throw new Error(`LZ4 literal overflow (${dp + litLen} > ${uncompressedLength})`);
			}
			dst.set(src.subarray(sp, sp + litLen), dp);
			sp += litLen;
			dp += litLen;
		}
		if (sp >= srcEnd) break;

		if (sp + 2 > srcEnd) {
			throw new Error(`LZ4 truncated match offset (${dp} != ${uncompressedLength})`);
		}
		const offset = src[sp]! | (src[sp + 1]! << 8);
		sp += 2;
		if (offset === 0 || offset > dp) {
			throw new Error(`LZ4 invalid match offset ${offset} at ${dp}`);
		}

		let matchLen = (token & 0x0f) + 4;
		if ((token & 0x0f) === 15) {
			let b = 0;
			do {
				if (sp >= srcEnd) {
					throw new Error(`LZ4 truncated match length (${dp} != ${uncompressedLength})`);
				}
				b = src[sp++]!;
				matchLen += b;
			} while (b === 255);
		}
		if (dp + matchLen > uncompressedLength) {
			throw new Error(`LZ4 match overflow (${dp + matchLen} > ${uncompressedLength})`);
		}
		let ref = dp - offset;
		for (let i = 0; i < matchLen; i++) {
			dst[dp++] = dst[ref++]!;
		}
	}

	if (dp !== uncompressedLength) {
		throw new Error(`LZ4 decompressed size mismatch: got ${dp}, expected ${uncompressedLength}`);
	}
	return dst;
}

function decompressChunkData(
	buf: Uint8Array,
	payloadOffset: number,
	compLen: number,
	uncompLen: number,
	zstdDecompress?: ZstdDecompressHook,
): Uint8Array {
	if (compLen === 0) {
		return buf.subarray(payloadOffset, payloadOffset + uncompLen);
	}
	const raw = buf.subarray(payloadOffset, payloadOffset + compLen);
	if (compLen > 4 && readU32LE(raw, 0) === ZSTD_FRAME_MAGIC_LE) {
		if (!zstdDecompress) {
			throw new Error('Zstd chunk encountered (0xFD2FB528) without zstdDecompress hook');
		}
		const out = zstdDecompress(raw, uncompLen);
		if (out.byteLength !== uncompLen) {
			throw new Error(`Zstd decompressed size mismatch: got ${out.byteLength}, expected ${uncompLen}`);
		}
		return out;
	}
	return decompressLz4Block(raw, uncompLen);
}

// Re-encode a single PhysicalProperties (typeId 0x19) property payload from the newer bitfield
// format (0x00/0x02 default, 0x01 custom 5 floats, 0x03 custom 6 floats with acousticAbsorption)
// into the boolean + 5-float format expected by RobloxStudioBeta.exe 0.578.0.5780566 (0x0158a8d0).
export function convertPhysicalPropertiesPayloadTo0578(
	payload: Uint8Array,
	instanceCount: number,
): PhysicalPropertiesConversionResult {
	if (!Number.isInteger(instanceCount) || instanceCount < 0) {
		throw new Error(`Invalid instanceCount: ${instanceCount}`);
	}

	// Pass 1: validate input, count entries, and compute exact output byte length.
	let inPos = 0;
	let defaultCount = 0;
	let customCount = 0;
	let convertedDefaultFlags = 0;
	let droppedAcousticAbsorptionCount = 0;

	for (let i = 0; i < instanceCount; i++) {
		if (inPos >= payload.byteLength) {
			throw new Error(
				`PhysicalProperties payload truncated reading flag for instance ${i}/${instanceCount} at offset ${inPos}/${payload.byteLength}`,
			);
		}
		const flag = payload[inPos++]!;
		if ((flag & ~0x03) !== 0) {
			throw new Error(
				`Unsupported PhysicalProperties flag byte 0x${flag.toString(16).padStart(2, '0')} at instance ${i}/${instanceCount} (offset ${inPos - 1})`,
			);
		}
		const isCustom = (flag & 0x01) !== 0;
		const hasAcousticBit = (flag & 0x02) !== 0;

		if (!isCustom) {
			defaultCount++;
			if (hasAcousticBit) convertedDefaultFlags++;
		} else {
			const needed = hasAcousticBit ? 24 : 20;
			if (inPos + needed > payload.byteLength) {
				throw new Error(
					`PhysicalProperties payload truncated reading custom floats for instance ${i}/${instanceCount}: need ${needed} bytes at offset ${inPos}/${payload.byteLength}`,
				);
			}
			inPos += needed;
			customCount++;
			if (hasAcousticBit) droppedAcousticAbsorptionCount++;
		}
	}

	if (inPos !== payload.byteLength) {
		throw new Error(
			`PhysicalProperties payload has trailing bytes: consumed ${inPos}, total ${payload.byteLength}`,
		);
	}

	const outputLength = defaultCount * 1 + customCount * 21;
	const changed = convertedDefaultFlags > 0 || droppedAcousticAbsorptionCount > 0;
	if (!changed) {
		return {
			output: new Uint8Array(payload),
			changed: false,
			instanceCount,
			inputPayloadBytes: payload.byteLength,
			outputPayloadBytes: payload.byteLength,
			defaultCount,
			customCount,
			convertedDefaultFlags: 0,
			droppedAcousticAbsorptionCount: 0,
			droppedAcousticAbsorptionEntries: [],
		};
	}

	// Pass 2: emit exact 0.578 schema (0x00 for default, 0x01 + 5 LE f32 for custom).
	const out = new Uint8Array(outputLength);
	const droppedAcousticAbsorptionEntries: DroppedAcousticAbsorptionEntry[] = [];
	inPos = 0;
	let outPos = 0;

	for (let i = 0; i < instanceCount; i++) {
		const flag = payload[inPos++]!;
		const isCustom = (flag & 0x01) !== 0;
		const hasAcousticBit = (flag & 0x02) !== 0;

		if (!isCustom) {
			out[outPos++] = 0x00;
		} else {
			out[outPos++] = 0x01;
			// Copy 5 little-endian IEEE-754 f32 values verbatim:
			// density, friction, elasticity, frictionWeight, elasticityWeight.
			out.set(payload.subarray(inPos, inPos + 20), outPos);
			inPos += 20;
			outPos += 20;
			if (hasAcousticBit) {
				const acousticAbsorption = readF32LE(payload, inPos);
				inPos += 4;
				droppedAcousticAbsorptionEntries.push({
					instanceIndex: i,
					acousticAbsorption,
				});
			}
		}
	}

	return {
		output: out,
		changed: true,
		instanceCount,
		inputPayloadBytes: payload.byteLength,
		outputPayloadBytes: out.byteLength,
		defaultCount,
		customCount,
		convertedDefaultFlags,
		droppedAcousticAbsorptionCount,
		droppedAcousticAbsorptionEntries,
	};
}

// Convert a complete binary Roblox place/model (.rbxl / .rbxm) into a binary file accepted by
// RobloxStudioBeta.exe 0.578.0.5780566. Untouched chunks are copied byte-for-byte.
export function convertPlaceBinaryForStudio0578(
	input: Uint8Array,
	options: PlaceBinaryConvertOptions = {},
): PlaceBinaryConvertResult {
	if (input.byteLength < 32) {
		throw new Error(`File too small for Roblox binary header (${input.byteLength} bytes)`);
	}
	for (let i = 0; i < BINARY_MAGIC.byteLength; i++) {
		if (input[i] !== BINARY_MAGIC[i]) {
			throw new Error('Input is not a binary Roblox file (missing "<roblox!" magic)');
		}
	}
	for (let i = 0; i < BINARY_SIG.byteLength; i++) {
		if (input[8 + i] !== BINARY_SIG[i]) {
			throw new Error('Input has invalid Roblox binary signature');
		}
	}
	const version = readU16LE(input, 14);
	if (version !== 0) {
		throw new Error(`Unsupported Roblox binary version ${version} (expected 0)`);
	}
	const classCount = readU32LE(input, 16);
	const instanceCount = readU32LE(input, 20);

	const classInfo = new Map<number, { className: string; instanceCount: number }>();
	const outputParts: Uint8Array[] = [input.subarray(0, 32)];
	let outputPos = 32;

	const convertedChunks: ConvertedChunkReport[] = [];
	const unsupportedNewerProps: UnsupportedNewerPropReport[] = [];

	let pos = 32;
	let chunkIndex = 0;
	let sawEnd = false;

	while (pos + 16 <= input.byteLength) {
		const chunkStart = pos;
		const tag = readAscii(input, pos, pos + 4);
		const compLen = readU32LE(input, pos + 4);
		const uncompLen = readU32LE(input, pos + 8);
		const reserved = readU32LE(input, pos + 12);
		const payloadStart = pos + 16;
		const rawPayloadLen = compLen === 0 ? uncompLen : compLen;

		if (payloadStart + rawPayloadLen > input.byteLength) {
			throw new Error(
				`Truncated chunk #${chunkIndex} (${tag}) at offset 0x${chunkStart.toString(16)}`,
			);
		}
		const chunkEnd = payloadStart + rawPayloadLen;
		const idx = chunkIndex++;

		if (tag === 'END\0') {
			outputParts.push(input.subarray(chunkStart, chunkEnd));
			outputPos += chunkEnd - chunkStart;
			pos = chunkEnd;
			sawEnd = true;
			break;
		}

		if (tag === 'INST') {
			const data = decompressChunkData(
				input,
				payloadStart,
				compLen,
				uncompLen,
				options.zstdDecompress,
			);
			let p = 0;
			const classId = readU32LE(data, p);
			p += 4;
			const nameLen = readU32LE(data, p);
			p += 4;
			const className = utf8Decoder.decode(data.subarray(p, p + nameLen));
			p += nameLen;
			p += 1; // objectFormat
			const count = readU32LE(data, p);
			classInfo.set(classId, { className, instanceCount: count });

			outputParts.push(input.subarray(chunkStart, chunkEnd));
			outputPos += chunkEnd - chunkStart;
			pos = chunkEnd;
			continue;
		}

		if (tag === 'PROP') {
			const data = decompressChunkData(
				input,
				payloadStart,
				compLen,
				uncompLen,
				options.zstdDecompress,
			);
			let p = 0;
			const classId = readU32LE(data, p);
			p += 4;
			const propNameLen = readU32LE(data, p);
			p += 4;
			const propName = utf8Decoder.decode(data.subarray(p, p + propNameLen));
			p += propNameLen;
			const typeId = data[p++]!;
			const typeName = PROP_TYPE_NAMES[typeId] ?? `Unknown(0x${typeId.toString(16)})`;
			const cls = classInfo.get(classId);
			const propPayload = data.subarray(p);

			if (typeId === ROBLOX_PROP_TYPE_PHYSICAL_PROPERTIES) {
				if (!cls) {
					throw new Error(
						`PROP chunk #${idx} (${propName}) references unknown classId ${classId}`,
					);
				}
				const conv = convertPhysicalPropertiesPayloadTo0578(propPayload, cls.instanceCount);
				if (conv.changed) {
					const newUncompLen = p + conv.output.byteLength;
					const rebuiltChunk = new Uint8Array(16 + newUncompLen);
					// 16-byte chunk header: tag "PROP", compLen = 0 (uncompressed), newUncompLen, reserved
					rebuiltChunk[0] = 0x50; // P
					rebuiltChunk[1] = 0x52; // R
					rebuiltChunk[2] = 0x4f; // O
					rebuiltChunk[3] = 0x50; // P
					writeU32LE(rebuiltChunk, 4, 0);
					writeU32LE(rebuiltChunk, 8, newUncompLen);
					writeU32LE(rebuiltChunk, 12, reserved);
					// Copy original PROP subheader ([classId][propNameLen][propName][typeId]) + converted payload
					rebuiltChunk.set(data.subarray(0, p), 16);
					rebuiltChunk.set(conv.output, 16 + p);

					convertedChunks.push({
						chunkIndex: idx,
						inputOffset: chunkStart,
						outputOffset: outputPos,
						classId,
						className: cls.className,
						propName,
						typeId,
						typeName,
						instanceCount: cls.instanceCount,
						inputPayloadBytes: conv.inputPayloadBytes,
						outputPayloadBytes: conv.outputPayloadBytes,
						inputUncompressedLength: uncompLen,
						outputUncompressedLength: newUncompLen,
						defaultCount: conv.defaultCount,
						customCount: conv.customCount,
						convertedDefaultFlags: conv.convertedDefaultFlags,
						droppedAcousticAbsorptionCount: conv.droppedAcousticAbsorptionCount,
						droppedAcousticAbsorptionEntries: conv.droppedAcousticAbsorptionEntries,
					});

					outputParts.push(rebuiltChunk);
					outputPos += rebuiltChunk.byteLength;
					pos = chunkEnd;
					continue;
				}
			} else if (typeId > ROBLOX_0578_MAX_PROP_TYPE_ID) {
				unsupportedNewerProps.push({
					chunkIndex: idx,
					inputOffset: chunkStart,
					classId,
					className: cls?.className ?? `classId(${classId})`,
					propName,
					typeId,
					typeName,
					payloadBytes: propPayload.byteLength,
					guestSkipsSafely: true,
				});
			}
		}

		// Preserve all other chunks verbatim.
		outputParts.push(input.subarray(chunkStart, chunkEnd));
		outputPos += chunkEnd - chunkStart;
		pos = chunkEnd;
	}

	if (!sawEnd) {
		throw new Error(`Unexpected end of file after ${chunkIndex} chunks (missing END\\0 chunk)`);
	}

	const output = new Uint8Array(outputPos);
	let writePos = 0;
	for (const part of outputParts) {
		output.set(part, writePos);
		writePos += part.byteLength;
	}

	const limitations: string[] = [];
	const totalDroppedAcoustic = convertedChunks.reduce(
		(sum, c) => sum + c.droppedAcousticAbsorptionCount,
		0,
	);
	if (totalDroppedAcoustic > 0) {
		limitations.push(
			`Dropped ${totalDroppedAcoustic} PhysicalProperties.AcousticAbsorption float value(s): ` +
				'RobloxStudioBeta.exe 0.578.0.5780566 (readPhysicalProperties at 0x0158a8d0) has no AcousticAbsorption field and reads only 5 floats (density, friction, elasticity, frictionWeight, elasticityWeight).',
		);
	}
	if (unsupportedNewerProps.length > 0) {
		const counts = new Map<string, number>();
		for (const u of unsupportedNewerProps) {
			const k = `0x${u.typeId.toString(16)} (${u.typeName})`;
			counts.set(k, (counts.get(k) ?? 0) + 1);
		}
		const summary = [...counts.entries()].map(([k, v]) => `${k}: ${v}`).join(', ');
		limitations.push(
			`Preserved ${unsupportedNewerProps.length} newer-schema PROP chunk(s) with typeId > 0x20 (${summary}). ` +
				'Build 0.578 SerializerBinary::readProp (0x01586e70) skips unknown property descriptors safely at 0x01586f4e without failing load, but their newer-schema values are not applied by 0.578.',
		);
	}

	return {
		output,
		modified: convertedChunks.length > 0,
		inputSize: input.byteLength,
		outputSize: output.byteLength,
		header: {
			version,
			classCount,
			instanceCount,
		},
		totalChunks: chunkIndex,
		convertedChunks,
		unsupportedNewerProps,
		limitations,
	};
}
