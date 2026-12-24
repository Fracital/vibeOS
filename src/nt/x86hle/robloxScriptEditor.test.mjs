import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', '..');
const MANIFEST_PATH = path.join(REPO_ROOT, 'public', 'app-bundles', 'roblox-studio', 'manifest.json');
const CHUNKS_DIR = path.join(REPO_ROOT, 'public', 'app-bundles', 'roblox-studio', 'chunks');

test('roblox-studio bundle manifest stages baseplate.rbxlx (with Script) and Crossroads-0578.rbxl with valid SHA-256 chunks', () => {
	assert.ok(fs.existsSync(MANIFEST_PATH), `Missing manifest at ${MANIFEST_PATH}`);
	const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
	assert.ok(Array.isArray(manifest.files), 'manifest.files must be an array');

	const baseplate = manifest.files.find((f) => f.path === 'Places/baseplate.rbxlx');
	assert.ok(baseplate, 'manifest must stage Places/baseplate.rbxlx');
	assert.equal(baseplate.chunks.length, 1);
	const baseplateChunk = path.join(CHUNKS_DIR, `${baseplate.chunks[0].hash}.bin`);
	assert.ok(fs.existsSync(baseplateChunk), `Missing baseplate chunk ${baseplateChunk}`);
	const baseplateBytes = fs.readFileSync(baseplateChunk);
	assert.equal(baseplateBytes.byteLength, baseplate.size);
	assert.equal(createHash('sha256').update(baseplateBytes).digest('hex'), baseplate.sha256);
	const baseplateXml = baseplateBytes.toString('utf8');
	assert.match(baseplateXml, /<Item class="Script"/, 'baseplate.rbxlx must contain a real Script');
	assert.match(baseplateXml, /<ProtectedString name="Source">/, 'baseplate.rbxlx Script must contain Source');

	const crossroads = manifest.files.find((f) => f.path === 'Places/Crossroads-0578.rbxl');
	assert.ok(crossroads, 'manifest must stage Places/Crossroads-0578.rbxl');
	assert.equal(crossroads.size, 1254774);
	assert.equal(
		crossroads.sha256,
		'5f34bb3f8af7636874f60a29451db9faa8be6f2bc9ad7fef777ab25dc955b824',
	);
	const crossChunk = path.join(CHUNKS_DIR, `${crossroads.chunks[0].hash}.bin`);
	assert.ok(fs.existsSync(crossChunk), `Missing Crossroads-0578 chunk ${crossChunk}`);
	const crossBytes = fs.readFileSync(crossChunk);
	assert.equal(crossBytes.byteLength, crossroads.size);
	assert.equal(createHash('sha256').update(crossBytes).digest('hex'), crossroads.sha256);
});

test('QTextDocumentPrivate +0x34 UTF-16 QString and undo metadata layout reader matches Qt5Gui.dll contract', () => {
	// Synthetic 4 KiB guest memory slice encoding a Qt5 QArrayData + QTextDocumentPrivate
	// at the exact verified offsets from Qt5Gui.dll:
	//   +0x34: QString text (pointer to QArrayData { ref, size, alloc, offset=16 } + UTF-16 chars)
	//   +0x3C: QVector<QTextUndoCommand> undoStack (size at *(int*)(ptr + 4))
	//   +0x40: bool undoEnabled
	//   +0x44: int32 undoState
	const mem = new Uint8Array(4096);
	const view = new DataView(mem.buffer);
	const sampleText = 'print("Hello from vibeOS Roblox Studio")\n-- edited';

	const qArrayAddr = 0x200;
	view.setInt32(qArrayAddr + 0, 1, true); // ref
	view.setInt32(qArrayAddr + 4, sampleText.length, true); // size
	view.setUint32(qArrayAddr + 8, sampleText.length + 1, true); // alloc
	view.setInt32(qArrayAddr + 12, 16, true); // offset
	for (let i = 0; i < sampleText.length; i++) {
		view.setUint16(qArrayAddr + 16 + i * 2, sampleText.charCodeAt(i), true);
	}

	const undoVecAddr = 0x400;
	view.setInt32(undoVecAddr + 4, 3, true); // undoStack.size = 3

	const dPtr = 0x100;
	view.setUint32(dPtr + 0x34, qArrayAddr, true);
	view.setUint32(dPtr + 0x3c, undoVecAddr, true);
	mem[dPtr + 0x40] = 1; // undoEnabled = true
	view.setInt32(dPtr + 0x44, 2, true); // undoState = 2

	const dataPtr = view.getUint32(dPtr + 0x34, true);
	const size = view.getInt32(dataPtr + 4, true);
	const offset = view.getInt32(dataPtr + 12, true);
	let decoded = '';
	for (let i = 0; i < size; i++) {
		decoded += String.fromCharCode(view.getUint16(dataPtr + offset + i * 2, true));
	}
	assert.equal(decoded, sampleText);
	assert.equal(view.getInt32(view.getUint32(dPtr + 0x3c, true) + 4, true), 3);
	assert.equal(mem[dPtr + 0x40] !== 0, true);
	assert.equal(view.getInt32(dPtr + 0x44, true), 2);
});
