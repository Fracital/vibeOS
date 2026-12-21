// Strips the debug custom "name" section from one or more WebAssembly binaries.
// Safe to run repeatedly: files without a "name" custom section are left untouched.
//
// Usage: node tooling/strip-wasm-name.mjs <file.wasm> [more.wasm ...]

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function readVarUint(buf, pos) {
	let result = 0;
	let shift = 0;
	let cursor = pos;
	while (cursor < buf.length) {
		const byte = buf[cursor++];
		result |= (byte & 0x7f) << shift;
		if ((byte & 0x80) === 0) return { value: result >>> 0, next: cursor };
		shift += 7;
		if (shift > 35) throw new Error('Invalid LEB128 varuint in WASM binary');
	}
	throw new Error('Unexpected EOF reading LEB128 varuint in WASM binary');
}

export function stripWasmNameSection(input) {
	if (
		input.length < 8 ||
		input[0] !== 0x00 ||
		input[1] !== 0x61 ||
		input[2] !== 0x73 ||
		input[3] !== 0x6d
	) {
		throw new Error('Not a valid WebAssembly binary (bad magic)');
	}

	const chunks = [input.subarray(0, 8)];
	let pos = 8;
	let removedBytes = 0;

	while (pos < input.length) {
		const sectionStart = pos;
		const id = input[pos++];
		const { value: payloadSize, next: payloadStart } = readVarUint(input, pos);
		const sectionEnd = payloadStart + payloadSize;
		if (sectionEnd > input.length) {
			throw new Error(`Truncated WASM section id=${id} at offset ${sectionStart}`);
		}

		let drop = false;
		if (id === 0) {
			const { value: nameLen, next: nameStart } = readVarUint(input, payloadStart);
			const nameEnd = nameStart + nameLen;
			if (nameEnd <= sectionEnd) {
				const name = input.subarray(nameStart, nameEnd).toString('utf8');
				if (name === 'name') {
					drop = true;
				}
			}
		}

		if (drop) {
			removedBytes += sectionEnd - sectionStart;
		} else {
			chunks.push(input.subarray(sectionStart, sectionEnd));
		}
		pos = sectionEnd;
	}

	if (removedBytes === 0) {
		return { bytes: input, removedBytes: 0 };
	}
	return { bytes: Buffer.concat(chunks), removedBytes };
}

export function stripWasmNameSectionInPlace(filePath) {
	const absPath = resolve(filePath);
	const orig = readFileSync(absPath);
	const { bytes, removedBytes } = stripWasmNameSection(orig);
	if (removedBytes > 0) {
		writeFileSync(absPath, bytes);
	}
	return { before: orig.length, after: bytes.length, removedBytes };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
	const files = process.argv.slice(2);
	if (files.length === 0) {
		console.error('usage: node tooling/strip-wasm-name.mjs <file.wasm> [...]');
		process.exit(2);
	}
	for (const file of files) {
		const { before, after, removedBytes } = stripWasmNameSectionInPlace(file);
		console.log(`[strip-wasm-name] ${file}: ${before} -> ${after} bytes (saved ${removedBytes} bytes)`);
	}
}
