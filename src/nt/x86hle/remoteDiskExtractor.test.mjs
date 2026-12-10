import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { parsePeImage } = await import('../pe.ts');
const { PeMachine } = await import('../types.ts');
const {
	AsyncNtfsVolume,
	ChunkedDiskReader,
	DEFAULT_WIN2K_BASE_URL,
	SANDBOXP_WINXP_CONFIG,
	WIN2K_SYSTEM_PATHS,
	clearWin2kExtractorMemoryCache,
	extractWin2kBundle,
	extractWin2kFile,
	extractWinXpBundle,
	extractWinXpFile,
} = await import('./remoteDiskExtractor.ts');

test('ChunkedDiskReader spans chunk boundaries and deduplicates concurrent reads', async () => {
	const fetches = [];
	const chunkSize = 16;
	const totalSize = 64;
	const backing = new Uint8Array(totalSize);
	for (let i = 0; i < totalSize; i++) backing[i] = i;

	const reader = new ChunkedDiskReader({
		baseUrl: 'https://mock.local/disk/',
		chunkSize,
		totalSize,
		useIdbCache: false,
		fetchChunk: async (url) => {
			fetches.push(url);
			const match = url.match(/(\d+)-(\d+)\.img$/);
			assert.ok(match, `unexpected chunk url: ${url}`);
			const start = Number(match[1]);
			const end = Number(match[2]);
			return backing.slice(start, end);
		},
	});

	// Concurrent reads across chunks 0, 1, 2
	const [spanA, spanB] = await Promise.all([reader.readBytes(10, 26), reader.readBytes(12, 20)]);
	assert.equal(spanA.byteLength, 26);
	assert.equal(spanB.byteLength, 20);
	for (let i = 0; i < 26; i++) assert.equal(spanA[i], 10 + i);
	for (let i = 0; i < 20; i++) assert.equal(spanB[i], 12 + i);
	assert.equal(fetches.length, 3, 'each chunk should only be fetched once');

	// Second read hits memory cache
	const cached = await reader.readBytes(0, 32);
	assert.equal(cached[0], 0);
	assert.equal(cached[31], 31);
	assert.equal(fetches.length, 3);
	assert.ok(reader.stats.memoryCacheHits >= 2);
});

test('Live Windows 2000 NTFS image extraction verifies real PE32 binaries and import DLLs', async () => {
	clearWin2kExtractorMemoryCache();

	const disk = new ChunkedDiskReader({
		baseUrl: DEFAULT_WIN2K_BASE_URL,
		useIdbCache: false,
	});
	const volume = new AsyncNtfsVolume(disk);
	await volume.init();

	const info = volume.getVolumeInfo();
	assert.equal(info.partitionOffset, 63 * 512, 'expected NTFS partition 1 at sector 63 (offset 32256)');
	assert.equal(info.bytesPerSector, 512);
	assert.equal(info.mftRecordSize, 1024);

	const targets = [
		'WINNT/system32/winmine.exe',
		'WINNT/system32/sol.exe',
		'WINNT/system32/freecell.exe',
		'WINNT/system32/cards.dll',
		'WINNT/system32/msvcrt.dll',
		'WINNT/system32/notepad.exe',
		'WINNT/system32/calc.exe',
		'WINNT/system32/taskmgr.exe',
		'WINNT/regedit.exe',
		'WINNT/system32/cmd.exe',
	];

	for (const winPath of targets) {
		const bytes = await volume.readFile(winPath);
		assert.ok(bytes.byteLength > 1024, `${winPath} too small: ${bytes.byteLength} bytes`);

		// Verify MZ + PE\0\0 + i386 machine (0x014c)
		const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		assert.equal(dv.getUint16(0, true), 0x5a4d, `${winPath}: missing MZ header`);
		const peOffset = dv.getUint32(0x3c, true);
		assert.equal(dv.getUint32(peOffset, true), 0x00004550, `${winPath}: missing PE\\0\\0 signature`);
		assert.equal(dv.getUint16(peOffset + 4, true), PeMachine.I386, `${winPath}: expected i386 machine 0x014c`);

		const parsed = parsePeImage(bytes);
		assert.equal(parsed.machine, PeMachine.I386);
		assert.equal(parsed.isPe32Plus, false);

		const importDlls = parsed.imports.map((imp) => imp.dllName);
		console.log(
			`[WIN2K] ${winPath}: ${bytes.byteLength} bytes | imports (${importDlls.length}): ${importDlls.join(', ')}`
		);
	}

	console.log(
		`[WIN2K] Total chunks fetched: ${disk.stats.chunksFetched} (${(disk.stats.bytesFetched / (1024 * 1024)).toFixed(2)} MiB), memory cache hits: ${disk.stats.memoryCacheHits}`
	);
});

test('High-level extractWin2kFile and extractWin2kBundle extract and cache sol.exe + cards.dll', async () => {
	clearWin2kExtractorMemoryCache();

	const spec = WIN2K_SYSTEM_PATHS.sol;
	const bundle = await extractWin2kBundle(spec.exePath, spec.companionPaths, {
		useIdbCache: false,
	});

	assert.equal(bundle.exeName, 'sol.exe');
	assert.ok(bundle.files['sol.exe'] instanceof Uint8Array);
	assert.ok(bundle.files['cards.dll'] instanceof Uint8Array);
	assert.equal(new DataView(bundle.files['sol.exe'].buffer).getUint16(0, true), 0x5a4d);
	assert.equal(new DataView(bundle.files['cards.dll'].buffer).getUint16(0, true), 0x5a4d);

	// Case-insensitive path lookup and memory cache hit via extractWin2kFile
	const cachedSol = await extractWin2kFile('C:\\winnt\\System32\\SOL.EXE', {
		useIdbCache: false,
		fetchChunk: async () => {
			throw new Error('Expected memory cache hit, should not fetch over network');
		},
	});
	assert.equal(cachedSol.byteLength, bundle.files['sol.exe'].byteLength);
});

test('ChunkedDiskReader zero-pads short trailing-zero chunks and uses chunkUrlFormatter', async () => {
	const chunkSize = 16;
	const totalSize = 40; // chunks: [0..16), [16..32), [32..40)
	const seenUrls = [];

	// Simulate trailing-zero stripping: chunk 0 has only 5 non-zero bytes, chunk 1 is all zeros (0 bytes), chunk 2 has 3 bytes.
	const rawChunks = {
		0: Uint8Array.from([1, 2, 3, 4, 5]),
		16: new Uint8Array(0),
		32: Uint8Array.from([0xaa, 0xbb, 0xcc]),
	};

	const reader = new ChunkedDiskReader({
		baseUrl: 'https://mock.local/xp_out/',
		chunkSize,
		totalSize,
		useIdbCache: false,
		chunkUrlFormatter: (_idx, start) => `https://mock.local/xp_out/xp-${start}.img`,
		fetchChunk: async (url) => {
			seenUrls.push(url);
			const m = url.match(/xp-(\d+)\.img$/);
			assert.ok(m, `unexpected url: ${url}`);
			return rawChunks[Number(m[1])];
		},
	});

	// Multi-chunk read spanning all 3 short chunks (offset 3..36, length 33)
	const span = await reader.readBytes(3, 33);
	assert.equal(span.byteLength, 33);
	assert.deepEqual(seenUrls, [
		'https://mock.local/xp_out/xp-0.img',
		'https://mock.local/xp_out/xp-16.img',
		'https://mock.local/xp_out/xp-32.img',
	]);
	// Bytes 3..4 from chunk 0
	assert.equal(span[0], 4);
	assert.equal(span[1], 5);
	// Bytes 5..31 must be zero-padded
	for (let i = 2; i < 29; i++) {
		assert.equal(span[i], 0, `expected zero padding at span[${i}]`);
	}
	// Bytes 32..34 from chunk 2 must align at span[29..31]
	assert.equal(span[29], 0xaa);
	assert.equal(span[30], 0xbb);
	assert.equal(span[31], 0xcc);
	assert.equal(span[32], 0);
});

test('Live SandboXP Windows XP NTFS image extraction verifies real XP PE32 binaries', async () => {
	clearWin2kExtractorMemoryCache();

	const targets = [
		'WINDOWS/system32/winver.exe',
		'WINDOWS/system32/winmine.exe',
		'WINDOWS/system32/notepad.exe',
		'WINDOWS/system32/calc.exe',
		'WINDOWS/regedit.exe',
	];

	for (const xpPath of targets) {
		const bytes = await extractWinXpFile(xpPath, { useIdbCache: false });
		assert.ok(bytes.byteLength > 1024, `${xpPath} too small: ${bytes.byteLength} bytes`);
		const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		assert.equal(dv.getUint16(0, true), 0x5a4d, `${xpPath}: missing MZ header`);
		const parsed = parsePeImage(bytes);
		assert.equal(parsed.machine, PeMachine.I386);
		assert.equal(parsed.isPe32Plus, false);
	}

	const solBundle = await extractWinXpBundle('WINDOWS/system32/sol.exe', ['WINDOWS/system32/cards.dll'], {
		useIdbCache: false,
	});
	assert.equal(solBundle.exeName, 'sol.exe');
	assert.ok(solBundle.files['sol.exe'] instanceof Uint8Array);
	assert.ok(solBundle.files['cards.dll'] instanceof Uint8Array);
	assert.equal(SANDBOXP_WINXP_CONFIG.chunkSize, 134211);
});
