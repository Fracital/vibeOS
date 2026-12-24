import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';

import {
	buildPlaceOpenFileFilterString,
	checkHeaderForXML,
	createGuestPlaceOpenHandler,
	deserializeBinaryPlace,
	detectPlaceFormat,
	isRobloxProjectPath,
	isStudioPlaceOpenDialog,
	openRobloxPlaceBytes,
	parseWin32DoubleNullFilter,
	qtFilterStringToWin32DoubleNull,
	ROBLOX_DESERIALIZE_FLAG_DISALLOW_XML,
	ROBLOX_DESERIALIZE_FLAG_PARSE_SIGN,
	ROBLOX_PLACE_FILTER_EN_US,
	RobloxPlaceOpenError,
	validateXmlHeader,
} from './robloxPlaceOpen.ts';
import { parseRobloxBinary } from '../../../tooling/studio-place-parse.mjs';

const CROSSROADS_PATH = '/home/dev/.cache/vibeos-roblox-studio/stage/Places/Crossroads.rbxl';
const PLUGINS_DIR = '/home/dev/.cache/vibeos-roblox-studio/stage/BuiltInPlugins/Optimized_Embedded_Signature';

const nodeZstd = (src) => new Uint8Array(zlib.zstdDecompressSync(src));

test('buildPlaceOpenFileFilterString matches 0x00c39e70 standard and extended modes', () => {
	const std = buildPlaceOpenFileFilterString(false);
	assert.equal(
		std,
		'Studio.App.FileType.RobloxAllFiles (*.rbxl *.rbxlx);;' +
			'Studio.App.FileType.RobloxAllPlaceFiles (*.rbxl *.rbxlx);;' +
			'Studio.App.FileType.RobloxPlaceFiles (*.rbxl);;' +
			'Studio.App.FileType.RobloxXMLPlaceFiles (*.rbxlx)',
	);

	const ext = buildPlaceOpenFileFilterString(true);
	assert.equal(
		ext,
		'Studio.App.FileType.RobloxAllFiles (*.rbxl *.rbxlx *.rbxp *.config);;' +
			'Studio.App.FileType.RobloxProjectFiles (*.rbxl *.rbxlx);;' +
			'Studio.App.FileType.RobloxInternalProjectFiles (*.rbxp);;' +
			'Studio.App.FileType.RobloxPlaceFiles (*.rbxl);;' +
			'Studio.App.FileType.RobloxXMLPlaceFiles (*.rbxlx);;' +
			'Studio.App.FileType.RobloxWorkspaceFiles (*.config)',
	);

	assert.equal(isRobloxProjectPath('C:\\Game\\Main.rbxp'), true);
	assert.equal(isRobloxProjectPath('C:\\Game\\Crossroads.rbxl'), false);
});

test('format sniffing matches Serializer::checkHeaderForXML (0x01665c60) and 0x01665e80', () => {
	assert.throws(
		() => checkHeaderForXML(new Uint8Array([1, 2, 3])),
		(err) => err instanceof RobloxPlaceOpenError && err.address === 0x04a28ca8,
	);
	assert.throws(
		() => validateXmlHeader(new Uint8Array([])),
		(err) => err instanceof RobloxPlaceOpenError && err.address === 0x04a28cd8,
	);
	assert.equal(
		detectPlaceFormat(new TextEncoder().encode('<roblox!extra')),
		'binary',
	);
	assert.equal(
		detectPlaceFormat(new TextEncoder().encode('<roblox version="4"></roblox>')),
		'xml',
	);
	assert.throws(
		() => detectPlaceFormat(new TextEncoder().encode('not-xml-at-all')),
		(err) => err instanceof RobloxPlaceOpenError && err.message === 'Invalid XML' && err.address === 0x04a28cf4,
	);
	assert.throws(
		() =>
			detectPlaceFormat(new TextEncoder().encode('<roblox></roblox>'), {
				flags: ROBLOX_DESERIALIZE_FLAG_DISALLOW_XML,
			}),
		(err) =>
			err instanceof RobloxPlaceOpenError &&
			err.message === 'Not allowed to deserialize using the XML format' &&
			err.address === 0x04a28d00,
	);
});

test('Crossroads.rbxl matches tooling/studio-place-parse.mjs and holyWisp C11 (102 classes, 4617 instances)', () => {
	const raw = fs.readFileSync(CROSSROADS_PATH);
	const doc = openRobloxPlaceBytes(raw, { zstdDecompress: nodeZstd });
	const ref = parseRobloxBinary(raw);

	assert.equal(doc.format, 'binary');
	assert.equal(doc.fileSize, 1254798);
	assert.equal(doc.bytesConsumed, 1254798);
	assert.equal(doc.classes.length, 102);
	assert.equal(doc.instances.length, 4617);
	assert.equal(doc.classes.length, ref.classes.length);
	assert.equal(doc.instances.length, ref.instances.length);
	assert.equal(doc.chunks.length, ref.chunkCount);
	assert.equal(doc.roots.length, ref.topLevel.length);
	assert.equal(doc.sharedStrings.length, ref.sharedStringCount);
	assert.equal(doc.hasSign, false);

	// Verify exact classId/className/instanceCount match across all 102 classes.
	for (let i = 0; i < ref.classes.length; i++) {
		assert.equal(doc.classes[i].classId, ref.classes[i].classId);
		assert.equal(doc.classes[i].className, ref.classes[i].className);
		assert.equal(doc.classes[i].instanceCount, ref.classes[i].instanceCount);
	}
	// Verify Workspace and Camera exist in the resolved tree.
	assert.ok(doc.roots.some((r) => r.className === 'Workspace'));
	assert.ok(doc.instances.some((n) => n.className === 'Camera'));
});

test('staged Zstd+SIGN built-in .rbxm plugin parses with SIGN entries when flag bit 1 is set', () => {
	if (!fs.existsSync(PLUGINS_DIR)) return;
	const files = fs.readdirSync(PLUGINS_DIR).filter((f) => f.endsWith('.rbxm'));
	assert.ok(files.length > 0);
	const raw = fs.readFileSync(path.join(PLUGINS_DIR, files[0]));
	const doc = openRobloxPlaceBytes(raw, {
		flags: ROBLOX_DESERIALIZE_FLAG_PARSE_SIGN,
		collectSigningInfo: true,
		zstdDecompress: nodeZstd,
	});
	assert.equal(doc.format, 'binary');
	assert.equal(doc.hasSign, true);
	assert.ok(doc.signingInfo !== null);
	assert.ok(doc.signingInfo.entries.length >= 1);
	assert.ok(doc.chunks.some((c) => c.compression === 'zstd'));
});

test('truncated file without END\\0 is rejected with 0x04a18840', () => {
	const raw = fs.readFileSync(CROSSROADS_PATH);
	// Strip the final END\0 chunk (25 bytes at EOF of Crossroads.rbxl: 16-byte header + 9-byte "</roblox>").
	const truncated = raw.subarray(0, raw.length - 25);
	assert.throws(
		() => deserializeBinaryPlace(truncated, { zstdDecompress: nodeZstd }),
		(err) =>
			err instanceof RobloxPlaceOpenError &&
			err.address === 0x04a18840 &&
			err.message === 'Unexpected end of file after reading 1978 chunks',
	);
});

test('duplicate SIGN chunk is rejected with 0x04a187ec', () => {
	const header = Buffer.alloc(32, 0);
	Buffer.from('<roblox!').copy(header, 0);
	Buffer.from([0x89, 0xff, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 8);
	// version=0, classCount=0, instanceCount=0

	const makeSignChunk = () => {
		const chunk = Buffer.alloc(16 + 4, 0);
		Buffer.from('SIGN').copy(chunk, 0);
		chunk.writeUInt32LE(0, 4); // compLen = 0
		chunk.writeUInt32LE(4, 8); // uncompLen = 4
		chunk.writeUInt32LE(0, 16); // length = 0 signatures
		return chunk;
	};
	const endChunk = Buffer.alloc(16, 0);
	Buffer.from('END\0').copy(endChunk, 0);

	const dupSignBuf = Buffer.concat([header, makeSignChunk(), makeSignChunk(), endChunk]);
	assert.throws(
		() => deserializeBinaryPlace(dupSignBuf),
		(err) =>
			err instanceof RobloxPlaceOpenError &&
			err.address === 0x04a187ec &&
			err.message === 'chunk#1[SIGN], unexpected second signatures chunk',
	);
});

test('XML .rbxlx parsing and malformed XML rejection (0x04a39c3c)', () => {
	const xml = Buffer.from(
		'<roblox version="4"><Meta name="ExplicitAutoJoints">true</Meta>' +
			'<Item class="Workspace"><Properties><string name="Name">Workspace</string></Properties>' +
			'<Item class="Part"><Properties><string name="Name">Baseplate</string></Properties></Item>' +
			'</Item></roblox>',
		'utf8',
	);
	const doc = openRobloxPlaceBytes(xml);
	assert.equal(doc.format, 'xml');
	assert.equal(doc.meta.ExplicitAutoJoints, 'true');
	assert.equal(doc.classes.length, 2);
	assert.equal(doc.instances.length, 2);
	assert.equal(doc.roots.length, 1);
	assert.equal(doc.roots[0].name, 'Workspace');
	assert.equal(doc.roots[0].children.length, 1);
	assert.equal(doc.instances[1].name, 'Baseplate');

	assert.throws(
		() => openRobloxPlaceBytes(Buffer.from('<not-roblox>broken', 'utf8')),
		(err) =>
			err instanceof RobloxPlaceOpenError &&
			err.address === 0x04a39c3c &&
			err.message === 'SerializerPugi::deserializeImpl ill-formed XML.',
	);
});

test('isStudioPlaceOpenDialog and createGuestPlaceOpenHandler wire fileOpen cleanly', async () => {
	assert.equal(
		isStudioPlaceOpenDialog({
			mode: 'open',
			title: 'Open',
			filters: [{ name: 'Roblox Place Files', patterns: ['*.rbxl', '*.rbxlx'] }],
			defaultFile: '',
			defaultExt: '',
			initialDir: '',
		}),
		true,
	);
	assert.equal(
		isStudioPlaceOpenDialog({
			mode: 'save',
			title: 'Save',
			filters: [{ name: 'Roblox Place Files', patterns: ['*.rbxl'] }],
			defaultFile: '',
			defaultExt: '',
			initialDir: '',
		}),
		false,
	);

	let parsedPath = null;
	const handler = createGuestPlaceOpenHandler({
		zstdDecompress: nodeZstd,
		readGuestFile: () => fs.readFileSync(CROSSROADS_PATH),
		onPlaceParsed: (p) => {
			parsedPath = p;
		},
	});
	const doc = await handler.handleSelectedPath('C:\\Places\\Crossroads.rbxl');
	assert.ok(doc !== null);
	assert.equal(parsedPath, 'C:\\Places\\Crossroads.rbxl');
	assert.equal(doc.classes.length, 102);
	assert.equal(doc.instances.length, 4617);
});

test('standard [1,2,5,6] and extended [1,9,10,5,6,11] filters round-trip through Win32 lpstrFilter', () => {
	const tr = (k) => ROBLOX_PLACE_FILTER_EN_US[k] ?? k;

	const stdQt = buildPlaceOpenFileFilterString(false, tr);
	assert.equal(
		stdQt,
		'All Supported Files (*.rbxl *.rbxlx);;' +
			'All Roblox Place Files (*.rbxl *.rbxlx);;' +
			'Roblox Place Files (*.rbxl);;' +
			'Roblox XML Place Files (*.rbxlx)',
	);
	const stdWin32 = qtFilterStringToWin32DoubleNull(stdQt);
	const stdFilters = parseWin32DoubleNullFilter(stdWin32);
	assert.equal(stdFilters.length, 4);
	assert.deepEqual(stdFilters[0].patterns, ['*.rbxl', '*.rbxlx']);
	assert.deepEqual(stdFilters[2].patterns, ['*.rbxl']);
	assert.deepEqual(stdFilters[3].patterns, ['*.rbxlx']);
	assert.equal(
		isStudioPlaceOpenDialog({
			mode: 'open',
			title: 'Open Roblox File',
			filters: stdFilters,
			defaultFile: '',
			defaultExt: '',
			initialDir: '',
		}),
		true,
	);

	const extQt = buildPlaceOpenFileFilterString(true, tr);
	assert.equal(
		extQt,
		'All Supported Files (*.rbxl *.rbxlx *.rbxp *.config);;' +
			'Roblox Project Files (*.rbxl *.rbxlx);;' +
			'Roblox Internal Project Files (*.rbxp);;' +
			'Roblox Place Files (*.rbxl);;' +
			'Roblox XML Place Files (*.rbxlx);;' +
			'Roblox Workspace Files (*.config)',
	);
	const extWin32 = qtFilterStringToWin32DoubleNull(extQt);
	const extFilters = parseWin32DoubleNullFilter(extWin32);
	assert.equal(extFilters.length, 6);
	assert.deepEqual(extFilters[0].patterns, ['*.rbxl', '*.rbxlx', '*.rbxp', '*.config']);
	assert.deepEqual(extFilters[2].patterns, ['*.rbxp']);
	assert.deepEqual(extFilters[5].patterns, ['*.config']);
	assert.equal(
		isStudioPlaceOpenDialog({
			mode: 'open',
			title: 'Open Roblox File',
			filters: extFilters,
			defaultFile: '',
			defaultExt: '',
			initialDir: '',
		}),
		true,
	);
});
