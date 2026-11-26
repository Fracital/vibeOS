// Exact pixel comparison for the real GTK/DOM parity gate. No image scaling,
// tolerance, theme normalization, or implicit crop is permitted.
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { decodePng } from '../../../../tooling/cdp-browser.mjs';

export function readScreenshot(bytes) {
	if (!bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) ||
		bytes.toString('ascii', 12, 16) !== 'IHDR' || bytes[28] !== 0) {
		throw Error('Expected a noninterlaced PNG screenshot');
	}
	// The shared decoder handles 8-bit RGB and RGBA. Reject transparency
	// chunks rather than silently treating transparent RGB as opaque.
	if (bytes[25] === 2) {
		for (let offset = 8; offset + 12 <= bytes.length;) {
			const length = bytes.readUInt32BE(offset);
			const type = bytes.toString('ascii', offset + 4, offset + 8);
			if (type === 'tRNS') throw Error('RGB PNG with tRNS is unsupported; capture RGBA');
			offset += length + 12;
		}
	}
	return decodePng(bytes);
}

export function comparePixels(wasm, native) {
	const width = Math.max(wasm.width, native.width);
	const height = Math.max(wasm.height, native.height);
	let different = 0;
	let nonoverlap = 0;
	let bounds;
	const diff = Buffer.alloc(width * height * 3);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const inWasm = x < wasm.width && y < wasm.height;
			const inNative = x < native.width && y < native.height;
			if (!inWasm && !inNative) continue;
			const dest = (y * width + x) * 3;
			let mismatch = !inWasm || !inNative;
			if (mismatch) {
				nonoverlap++;
				diff[dest] = 255;
				diff[dest + 2] = 255;
			} else {
				const a = (y * wasm.width + x) * 4;
				const b = (y * native.width + x) * 4;
				for (let channel = 0; channel < 4; channel++) {
					if (wasm.data[a + channel] !== native.data[b + channel]) mismatch = true;
				}
				if (mismatch) diff[dest] = 255;
			}
			if (!mismatch) continue;
			different++;
			if (!bounds) bounds = { left: x, top: y, right: x, bottom: y };
			else {
				bounds.left = Math.min(bounds.left, x);
				bounds.top = Math.min(bounds.top, y);
				bounds.right = Math.max(bounds.right, x);
				bounds.bottom = Math.max(bounds.bottom, y);
			}
		}
	}
	const sameDimensions = wasm.width === native.width && wasm.height === native.height;
	return {
		result: {
			wasm: { width: wasm.width, height: wasm.height },
			native: { width: native.width, height: native.height },
			sameDimensions,
			differentPixels: different,
			nonoverlapPixels: nonoverlap,
			mismatchBounds: bounds ?? null,
			identical: sameDimensions && different === 0,
		},
		// PPM is deliberately lossless and has no color profile ambiguity.
		diff: Buffer.concat([Buffer.from('P6\n' + width + ' ' + height + '\n255\n'), diff]),
	};
}

async function main() {
	const [wasmPath, nativePath, diffPath] = process.argv.slice(2);
	if (!wasmPath || !nativePath || !diffPath) throw Error('Usage: node compare-pixels.mjs wasm.png native.png diff.ppm');
	const wasm = readScreenshot(await readFile(wasmPath));
	const native = readScreenshot(await readFile(nativePath));
	const { result, diff } = comparePixels(wasm, native);
	await writeFile(diffPath, diff);
	console.log(JSON.stringify(result));
	process.exitCode = result.identical ? 0 : 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
