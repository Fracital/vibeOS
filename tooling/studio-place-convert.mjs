#!/usr/bin/env node
// Convert a newer-schema Roblox binary place (.rbxl / .rbxm) into a schema accepted by
// RobloxStudioBeta.exe 0.578.0.5780566.
//
// Usage:
//   /home/dev/.local/opt/node/bin/node --experimental-transform-types tooling/studio-place-convert.mjs <input.rbxl> <output.rbxl> [--json]

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { convertPlaceBinaryForStudio0578 } from '../src/nt/x86hle/robloxPlaceFormat.ts';

function usage() {
	console.error(
		'Usage: node --experimental-transform-types tooling/studio-place-convert.mjs <input.rbxl> <output.rbxl> [--json]',
	);
	process.exit(2);
}

const args = process.argv.slice(2);
const jsonMode = args.includes('--json');
const positional = args.filter((a) => !a.startsWith('--'));
if (positional.length !== 2) {
	usage();
}

const [inputPath, outputPath] = positional;
const inputBuf = fs.readFileSync(inputPath);
const inputBytes = new Uint8Array(inputBuf.buffer, inputBuf.byteOffset, inputBuf.byteLength);

const result = convertPlaceBinaryForStudio0578(inputBytes, {
	zstdDecompress: (src) => new Uint8Array(zlib.zstdDecompressSync(src)),
});

fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
fs.writeFileSync(outputPath, result.output);

if (jsonMode) {
	console.log(
		JSON.stringify(
			{
				inputPath: path.resolve(inputPath),
				outputPath: path.resolve(outputPath),
				modified: result.modified,
				inputSize: result.inputSize,
				outputSize: result.outputSize,
				header: result.header,
				totalChunks: result.totalChunks,
				convertedChunks: result.convertedChunks,
				unsupportedNewerPropsCount: result.unsupportedNewerProps.length,
				unsupportedNewerProps: result.unsupportedNewerProps,
				limitations: result.limitations,
			},
			null,
			2,
		),
	);
} else {
	console.log(`Converted ${inputPath} -> ${outputPath}`);
	console.log(
		`  Header: version=${result.header.version}, classes=${result.header.classCount}, instances=${result.header.instanceCount}, chunks=${result.totalChunks}`,
	);
	console.log(
		`  Size: ${result.inputSize} -> ${result.outputSize} bytes (modified=${result.modified}, convertedChunks=${result.convertedChunks.length})`,
	);
	for (const c of result.convertedChunks) {
		console.log(
			`  chunk#${c.chunkIndex} ${c.className}.${c.propName} (0x${c.typeId.toString(16)} ${c.typeName}, n=${c.instanceCount}): ` +
				`payload ${c.inputPayloadBytes} -> ${c.outputPayloadBytes} bytes ` +
				`(defaults=${c.defaultCount}, custom=${c.customCount}, v2DefaultConverted=${c.convertedDefaultFlags}, droppedAcoustic=${c.droppedAcousticAbsorptionCount})`,
		);
	}
	for (const lim of result.limitations) {
		console.log(`  Limitation: ${lim}`);
	}
}
