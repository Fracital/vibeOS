import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const wasmPath = fileURLToPath(new URL('../../../public/vibedos-wasm/vibe-hot.wasm', import.meta.url));
const wasmBytes = readFileSync(wasmPath);

const { initVibeHotFromBytes, isVibeHotReady } = await import('../../dos/vibeHot.ts');
const bridges = await import('./vibeHotBridges.ts');
const { InfFile } = await import('./setupapiInf.ts');
const { buildVlan, parseVlan, vlanJoinBody, VLAN_ACCEPT, VLAN_JOIN } = await import('../../dos/wispV2.ts');

const exportsObj = await initVibeHotFromBytes(wasmBytes);
assert.ok(exportsObj, 'vibe-hot.wasm should instantiate with zero imports');
assert.equal(isVibeHotReady(), true);

// Helper to build a valid binary VibeGpuStream for vibe-gl testing.
function buildTestVgpuStream() {
	const parts = [];
	const pushBytes = (arr) => parts.push(new Uint8Array(arr));
	const pushU16 = (v) => {
		const b = new Uint8Array(2);
		new DataView(b.buffer).setUint16(0, v, true);
		parts.push(b);
	};
	const pushU32 = (v) => {
		const b = new Uint8Array(4);
		new DataView(b.buffer).setUint32(0, v >>> 0, true);
		parts.push(b);
	};
	const pushU64 = (v) => {
		const b = new Uint8Array(8);
		new DataView(b.buffer).setBigUint64(0, BigInt(v), true);
		parts.push(b);
	};

	// Magic "VGPU", version 1, op count = 9:
	// 1 dead SetPipeline(999), then 4 pairs of identical SetPipeline(1) + contiguous Draw(Triangles)
	pushBytes([0x56, 0x47, 0x50, 0x55]);
	pushU16(1);
	pushU32(9);

	// Dead SetPipeline(999)
	pushBytes([1]);
	pushU64(999);

	for (let i = 0; i < 4; i++) {
		// SetPipeline(1)
		pushBytes([1]);
		pushU64(1);
		// Draw(Triangles=3, first_vertex=i*3, vertex_count=3)
		pushBytes([11, 3]);
		pushU32(i * 3);
		pushU32(3);
	}

	const total = parts.reduce((acc, p) => acc + p.length, 0);
	const out = new Uint8Array(total);
	let off = 0;
	for (const p of parts) {
		out.set(p, off);
		off += p.length;
	}
	return out;
}

// ---------------------------------------------------------------------------
// vibe-gl tests
// ---------------------------------------------------------------------------

test('vibe-gl: hotGlOptimizeStream eliminates redundant/dead state and merges draws', () => {
	const raw = buildTestVgpuStream();
	const res = bridges.hotGlOptimizeStream(raw);
	assert.ok(res, 'hotGlOptimizeStream should return optimized stream');
	assert.equal(res.stats.opsBefore, 9);
	assert.equal(res.stats.opsAfter, 2);
	assert.equal(res.stats.deadStatesRemoved, 1);
	assert.equal(res.stats.redundantStatesRemoved, 3);
	assert.equal(res.stats.drawsMerged, 3);
	assert.equal(new TextDecoder().decode(res.bytes.subarray(0, 4)), 'VGPU');
	assert.ok(res.bytes.byteLength < raw.byteLength);

	// Invalid magic returns null
	assert.equal(bridges.hotGlOptimizeStream(new TextEncoder().encode('NOPE')), null);
});

test('vibe-gl: hotGlTranspileGlsl compiles GLSL 120 to WGSL and GLSL ES 3.00', () => {
	const vs = `
		#version 120
		attribute vec3 a_pos;
		attribute vec2 a_uv;
		uniform mat4 u_mvp;
		varying vec2 v_uv;
		void main() {
			v_uv = a_uv;
			gl_Position = u_mvp * vec4(a_pos, 1.0);
		}
	`;
	const fs = `
		#version 120
		varying vec2 v_uv;
		uniform sampler2D u_tex;
		void main() {
			gl_FragColor = texture2D(u_tex, v_uv);
		}
	`;

	const vsWgsl = bridges.hotGlTranspileGlsl(vs, 'vertex', 'wgsl');
	assert.ok(vsWgsl && vsWgsl.includes('@vertex') && vsWgsl.includes('mat4x4<f32>'));

	const fsWgsl = bridges.hotGlTranspileGlsl(fs, 'fragment', 'wgsl');
	assert.ok(fsWgsl && fsWgsl.includes('@fragment') && fsWgsl.includes('textureSample('));

	const vsEs = bridges.hotGlTranspileGlsl(vs, 'vertex', 'glsl_es300');
	assert.ok(vsEs && vsEs.startsWith('#version 300 es'));

	const fsEs = bridges.hotGlTranspileGlsl(fs, 'fragment', 'glsl_es300');
	assert.ok(fsEs && fsEs.startsWith('#version 300 es') && fsEs.includes('texture(u_tex, v_uv)'));
});

test('vibe-gl: hotGlFixedFunctionShader generates WGSL and GLSL ES 3.00 uber-shaders', () => {
	const key = {
		textured: true,
		lighting: true,
		fog: true,
		alphaTest: true,
		alphaFunc: 4, // Greater
		vertexColor: true,
		flatShading: false,
	};
	const fsWgsl = bridges.hotGlFixedFunctionShader(key, 'fragment', 'wgsl');
	assert.ok(fsWgsl && fsWgsl.includes('textureSample(') && fsWgsl.includes('discard;'));

	const fsEs = bridges.hotGlFixedFunctionShader(key, 'fragment', 'glsl_es300');
	assert.ok(fsEs && fsEs.includes('#version 300 es') && fsEs.includes('discard;'));
});

// ---------------------------------------------------------------------------
// vibe-win tests
// ---------------------------------------------------------------------------

test('vibe-win: HotDwmCompositor composites dirty rects into RGBA32 framebuffer', () => {
	const dwm = bridges.HotDwmCompositor.create(64, 48, bridges.HOT_DWM_PROFILE.AeroGlass);
	assert.ok(dwm, 'HotDwmCompositor.create should succeed');
	try {
		const w = 16;
		const h = 16;
		const pixels = new Uint8Array(w * h * 4);
		for (let i = 0; i < w * h; i++) {
			pixels[i * 4 + 0] = 0x11;
			pixels[i * 4 + 1] = 0x88;
			pixels[i * 4 + 2] = 0xee;
			pixels[i * 4 + 3] = 0xff;
		}
		assert.equal(
			dwm.upsertSurface({
				hwnd: 0x1001,
				left: 8,
				top: 8,
				right: 24,
				bottom: 24,
				zOrder: 1,
				opacity: 255,
				flags: bridges.HOT_DWM_SURFACE_FLAG.Visible, // undecorated so exact client pixels blit
				clientWidth: w,
				clientHeight: h,
				pixels,
			}),
			true,
		);
		const fb = dwm.compose();
		assert.ok(fb);
		assert.equal(fb.byteLength, 64 * 48 * 4);
		// Check pixel at (10, 10) matches our client surface
		const off = (10 * 64 + 10) * 4;
		assert.equal(fb[off + 0], 0x11);
		assert.equal(fb[off + 1], 0x88);
		assert.equal(fb[off + 2], 0xee);
		assert.equal(fb[off + 3], 0xff);

		assert.equal(dwm.removeSurface(0x1001), true);
		assert.equal(dwm.removeSurface(0x1001), false);
		const fbAfter = dwm.compose();
		assert.ok(fbAfter);
		// Pixel at (10, 10) is now desktop background, not 0x11/0x88/0xee
		assert.notEqual(fbAfter[off + 2], 0xee);
	} finally {
		dwm.destroy();
	}
});

test('vibe-win: WinINet URL crack, canonicalize, and combine round-trips', () => {
	const cracked = bridges.hotWininetCrackUrl('https://alice:pw@example.com:8443/dir/app?k=1#top');
	assert.ok(cracked);
	assert.equal(cracked.scheme, 'https');
	assert.equal(cracked.schemeId, 4);
	assert.equal(cracked.host, 'example.com');
	assert.equal(cracked.port, 8443);
	assert.equal(cracked.explicitPort, true);
	assert.equal(cracked.user, 'alice');
	assert.equal(cracked.password, 'pw');
	assert.equal(cracked.path, '/dir/app');
	assert.equal(cracked.query, 'k=1');
	assert.equal(cracked.fragment, 'top');

	const canon = bridges.hotWininetCanonicalizeUrl('http://example.com/a/b/../c/./d');
	assert.equal(canon, 'http://example.com/a/c/d');

	const combined = bridges.hotWininetCombineUrl('https://example.com/a/b/index.html', '../img/logo.png');
	assert.equal(combined, 'https://example.com/a/img/logo.png');
});

test('vibe-win: SetupAPI INF parser via WASM and InfFile integration', () => {
	const infText = [
		'; Comment line',
		'[Version]',
		'Signature = "$Windows NT$"',
		'Provider = %Mfg%',
		'',
		'[DefaultInstall]',
		'CopyFiles = App.Files',
		'',
		'[Strings]',
		'Mfg = "vibeOS Corp"',
	].join('\r\n');

	const sections = bridges.hotSetupParseInf(new TextEncoder().encode(infText));
	assert.ok(sections && sections.length === 3);
	assert.equal(sections[0].name, 'Version');
	assert.equal(sections[0].lines[0].key, 'Signature');
	assert.deepEqual(sections[0].lines[0].fields, ['$Windows NT$']);

	// Integration with TS InfFile class (which now delegates to hotSetupParseInf)
	const inf = new InfFile('test.inf', infText);
	assert.equal(inf.versionValue('Signature'), '$Windows NT$');
	assert.equal(inf.versionValue('Provider'), 'vibeOS Corp');
});

test('vibe-win: CHM ITSF header, WinHelp HLP header, and Zeck decompression', () => {
	// Synthetic ITSF v3 header (96 bytes)
	const chm = new Uint8Array(96);
	const chmDv = new DataView(chm.buffer);
	chm.set([0x49, 0x54, 0x53, 0x46], 0); // "ITSF"
	chmDv.setUint32(0x04, 3, true); // version
	chmDv.setUint32(0x08, 96, true); // header_len
	chmDv.setUint32(0x10, 0x12345678, true); // timestamp
	chmDv.setUint32(0x14, 0x0409, true); // lang_id
	chmDv.setBigUint64(0x38, 96n, true); // sec0_offset
	chmDv.setBigUint64(0x40, 24n, true); // sec0_len
	chmDv.setBigUint64(0x48, 120n, true); // dir_offset
	chmDv.setBigUint64(0x50, 4096n, true); // dir_len
	chmDv.setBigUint64(0x58, 4216n, true); // data_offset

	const parsedChm = bridges.hotHelpParseChmHeader(chm);
	assert.ok(parsedChm);
	assert.equal(parsedChm.version, 3);
	assert.equal(parsedChm.langId, 0x0409);
	assert.equal(parsedChm.dataOffset, 4216n);
	assert.equal(bridges.hotHelpParseChmHeader(new Uint8Array(96)), null);

	// Synthetic WinHelp header (16 bytes)
	const hlp = new Uint8Array(16);
	const hlpDv = new DataView(hlp.buffer);
	hlpDv.setUint32(0, 0x00035f3f, true);
	hlpDv.setUint32(4, 16, true);
	hlpDv.setInt32(8, -1, true);
	hlpDv.setUint32(12, 2048, true);

	const parsedHlp = bridges.hotHelpParseHlpHeader(hlp);
	assert.ok(parsedHlp);
	assert.equal(parsedHlp.magic, 0x00035f3f);
	assert.equal(parsedHlp.directoryStart, 16);
	assert.equal(parsedHlp.firstFreeBlock, -1);
	assert.equal(parsedHlp.entireFileSize, 2048);

	// Zeck LZ77 literal block: bitmask 0x00 followed by 4 literal bytes "HELP"
	const zeckOut = bridges.hotHelpZeckDecompress(new Uint8Array([0x00, 0x48, 0x45, 0x4c, 0x50]));
	assert.ok(zeckOut);
	assert.equal(new TextDecoder().decode(zeckOut), 'HELP');
});

test('vibe-win: MSVCRT CP1252 and CP437 <-> UTF-16LE transcoding round-trip', () => {
	// CP1252: 0x80 = Euro sign (U+20AC), 0x41 = 'A'
	const wc1252 = bridges.hotMsvcrtMultiByteToWideChar(1252, 0, new Uint8Array([0x80, 0x41]));
	assert.ok(wc1252);
	assert.deepEqual(Array.from(wc1252), [0x20ac, 0x0041]);

	const mb1252 = bridges.hotMsvcrtWideCharToMultiByte(1252, 0, wc1252);
	assert.ok(mb1252);
	assert.equal(mb1252.usedDefault, false);
	assert.deepEqual(Array.from(mb1252.bytes), [0x80, 0x41]);

	// CP437: 0xC4 = box drawing horizontal (U+2500)
	const wc437 = bridges.hotMsvcrtMultiByteToWideChar(437, 0, new Uint8Array([0xc4]));
	assert.ok(wc437);
	assert.deepEqual(Array.from(wc437), [0x2500]);

	const mb437 = bridges.hotMsvcrtWideCharToMultiByte(437, 0, wc437);
	assert.ok(mb437);
	assert.equal(mb437.usedDefault, false);
	assert.deepEqual(Array.from(mb437.bytes), [0xc4]);
});

// ---------------------------------------------------------------------------
// vibe-io tests
// ---------------------------------------------------------------------------

test('vibe-io: Wisp v2.1 CONNECT / DATA / CLOSE and VLAN 0xE6 round-trips', () => {
	const connPkt = bridges.hotWispEncodeConnect(7, 1, 443, 'example.com');
	assert.ok(connPkt);
	const decConn = bridges.hotWispDecodePacket(connPkt);
	assert.ok(decConn);
	assert.equal(decConn.tag, 1);
	assert.equal(decConn.streamId, 7);
	assert.equal(decConn.field1, 1);
	assert.equal(decConn.field2, 443);
	assert.equal(new TextDecoder().decode(decConn.payload), 'example.com');

	const payload = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
	const dataPkt = bridges.hotWispEncodeData(7, payload);
	assert.ok(dataPkt);
	const decData = bridges.hotWispDecodePacket(dataPkt);
	assert.ok(decData);
	assert.equal(decData.tag, 2);
	assert.equal(decData.streamId, 7);
	assert.deepEqual(Array.from(decData.payload), [0xde, 0xad, 0xbe, 0xef]);

	const closePkt = bridges.hotWispEncodeClose(7, 0x02);
	assert.ok(closePkt);
	const decClose = bridges.hotWispDecodePacket(closePkt);
	assert.ok(decClose);
	assert.equal(decClose.tag, 4);
	assert.equal(decClose.streamId, 7);
	assert.equal(decClose.field1, 0x02);

	// VLAN JOIN + LISTEN
	const key = new Uint8Array(16).fill(0x5a);
	const joinPkt = bridges.hotWispEncodeVlanJoin('lan-room', 'player1', key);
	assert.ok(joinPkt);
	const decJoin = bridges.hotWispDecodePacket(joinPkt);
	assert.ok(decJoin);
	assert.equal(decJoin.tag, 0xe6);
	assert.equal(decJoin.field1, VLAN_JOIN);

	// Verify wispV2.ts vlanJoinBody matches WASM output
	const bodyFromWispV2 = vlanJoinBody('lan-room', 'player1', key);
	assert.deepEqual(Array.from(bodyFromWispV2), Array.from(decJoin.payload));

	const listenPkt = bridges.hotWispEncodeVlanListen(1, 27015);
	assert.ok(listenPkt);
	const decListen = bridges.hotWispDecodePacket(listenPkt);
	assert.ok(decListen);
	assert.equal(decListen.tag, 0xe6);
	assert.equal(decListen.field1, 0x03); // VLAN_LISTEN

	// VLAN ACCEPT decode via both bridge and wispV2.ts parseVlan
	const acceptBody = new Uint8Array(13);
	const accDv = new DataView(acceptBody.buffer);
	acceptBody[0] = 1; // TCP
	acceptBody.set([10, 66, 0, 2], 1); // src_vip
	accDv.setUint16(5, 51234, true); // src_port
	acceptBody.set([10, 66, 0, 1], 7); // dst_vip
	accDv.setUint16(11, 27015, true); // dst_port
	const acceptPkt = buildVlan(0x80000001, VLAN_ACCEPT, acceptBody);
	const parsed = parseVlan(acceptPkt);
	assert.ok(parsed && parsed.op === 'accept');
	assert.equal(parsed.streamId, 0x80000001);
	assert.equal(parsed.proto, 1);
	assert.equal(parsed.srcVip, 0x0a420002);
	assert.equal(parsed.srcPort, 51234);
	assert.equal(parsed.dstVip, 0x0a420001);
	assert.equal(parsed.dstPort, 27015);
});

test('vibe-io: CRC32, MBR, FAT BPB, NTFS boot, data runs, and LZNT1', () => {
	// IEEE CRC32 standard test vector
	const crc = bridges.hotIoCrc32Ieee(new TextEncoder().encode('123456789'));
	assert.equal(crc, 0xcbf43926);

	// Synthetic MBR with 1 active NTFS partition
	const mbr = new Uint8Array(512);
	const mbrDv = new DataView(mbr.buffer);
	mbrDv.setUint32(440, 0x11223344, true);
	mbr[446] = 0x80; // bootable
	mbr[446 + 4] = 0x07; // NTFS
	mbrDv.setUint32(446 + 8, 2048, true); // start_lba
	mbrDv.setUint32(446 + 12, 102400, true); // sector_count
	mbr[510] = 0x55;
	mbr[511] = 0xaa;

	const parsedMbr = bridges.hotIoParseMbr(mbr);
	assert.ok(parsedMbr);
	assert.equal(parsedMbr.diskSignature, 0x11223344);
	assert.equal(parsedMbr.nonEmptyCount, 1);
	assert.equal(parsedMbr.primary[0].partitionType, 0x07);
	assert.equal(parsedMbr.primary[0].startLba, 2048n);
	assert.equal(parsedMbr.primary[0].sectorCount, 102400n);

	// Synthetic FAT16 boot sector
	const fat = new Uint8Array(512);
	const fatDv = new DataView(fat.buffer);
	fatDv.setUint16(11, 512, true); // bytes_per_sector
	fat[13] = 4; // sectors_per_cluster
	fatDv.setUint16(14, 1, true); // reserved_sectors
	fat[16] = 2; // num_fats
	fatDv.setUint16(17, 512, true); // root_entry_count
	fatDv.setUint16(19, 32768, true); // total_sectors_16
	fatDv.setUint16(22, 32, true); // fat_size_16
	fat.set(new TextEncoder().encode('VIBEOS_DISK'), 43);
	fat[510] = 0x55;
	fat[511] = 0xaa;

	const parsedFat = bridges.hotIoParseFatBpb(fat);
	assert.ok(parsedFat);
	assert.equal(parsedFat.fatType, 16);
	assert.equal(parsedFat.bytesPerSector, 512);
	assert.equal(parsedFat.clusterBytes, 2048);
	assert.equal(parsedFat.volumeLabel, 'VIBEOS_DISK');

	// Synthetic NTFS $Boot sector
	const ntfs = new Uint8Array(512);
	const ntfsDv = new DataView(ntfs.buffer);
	ntfs.set(new TextEncoder().encode('NTFS    '), 3);
	ntfsDv.setUint16(0x0b, 512, true);
	ntfs[0x0d] = 8; // 4096-byte clusters
	ntfsDv.setBigUint64(0x28, 204800n, true);
	ntfsDv.setBigUint64(0x30, 4n, true); // mft_lcn
	ntfsDv.setBigUint64(0x38, 12800n, true); // mft_mirr_lcn
	ntfs[0x40] = 0xf6; // -10 -> 1024-byte MFT record
	ntfs[0x44] = 1; // 1 cluster index block
	ntfsDv.setBigUint64(0x48, 0x0123456789abcdefn, true);
	ntfs[510] = 0x55;
	ntfs[511] = 0xaa;

	const parsedNtfs = bridges.hotIoParseNtfsBoot(ntfs);
	assert.ok(parsedNtfs);
	assert.equal(parsedNtfs.clusterBytes, 4096);
	assert.equal(parsedNtfs.mftLcn, 4n);
	assert.equal(parsedNtfs.recordBytes, 1024);
	assert.equal(parsedNtfs.volumeSerial, 0x0123456789abcdefn);

	// NTFS data runs: run 1 = len 4 at LCN 16 (header 0x11, len=4, off=16), run 2 = sparse len 2 (header 0x01, len=2), terminator 0x00
	const runs = bridges.hotIoNtfsDecodeRuns(new Uint8Array([0x11, 0x04, 0x10, 0x01, 0x02, 0x00]), 0n);
	assert.ok(runs && runs.length === 2);
	assert.deepEqual(runs[0], { vcn: 0n, lcn: 16n, length: 4n });
	assert.deepEqual(runs[1], { vcn: 4n, lcn: null, length: 2n });

	// NTFS LZNT1 uncompressed chunk: header = 0x3000 | (len - 1), followed by raw bytes, then 0x0000 terminator
	const msg = new TextEncoder().encode('hello ntfs');
	const lznt1 = new Uint8Array(2 + msg.length + 2);
	new DataView(lznt1.buffer).setUint16(0, 0x3000 | (msg.length - 1), true);
	lznt1.set(msg, 2);
	const decomp = bridges.hotIoNtfsLznt1Decompress(lznt1);
	assert.ok(decomp);
	assert.equal(new TextDecoder().decode(decomp), 'hello ntfs');
});

// ---------------------------------------------------------------------------
// vibe-win NT executive tests (nt_exec): Crypto, Search, WMI, WOW64, SCM, Boot
// ---------------------------------------------------------------------------

test('vibe-win nt_exec: crypto SHA-256, HMAC-SHA256, AES-256-CBC, and DPAPI', async () => {
	const nodeCrypto = await import('node:crypto');
	const enc = new TextEncoder();
	const dec = new TextDecoder();

	// SHA-256 ("abc" NIST vector + empty string)
	const shaAbc = bridges.hotCryptoSha256(enc.encode('abc'));
	assert.ok(shaAbc && shaAbc.byteLength === 32);
	assert.equal(
		Buffer.from(shaAbc).toString('hex'),
		'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
	);

	const shaEmpty = bridges.hotCryptoSha256(new Uint8Array(0));
	assert.ok(shaEmpty && shaEmpty.byteLength === 32);
	assert.equal(
		Buffer.from(shaEmpty).toString('hex'),
		'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
	);

	// HMAC-SHA256 verified against Node crypto
	const hmacKey = enc.encode('vibeos-hmac-secret-key');
	const hmacMsg = enc.encode('The quick brown fox jumps over the lazy dog');
	const hmacRes = bridges.hotCryptoHmacSha256(hmacKey, hmacMsg);
	assert.ok(hmacRes && hmacRes.byteLength === 32);
	const expectedHmac = nodeCrypto.createHmac('sha256', hmacKey).update(hmacMsg).digest('hex');
	assert.equal(Buffer.from(hmacRes).toString('hex'), expectedHmac);

	// AES-256-CBC encrypt/decrypt verified against Node crypto
	const aesKey = new Uint8Array(32).map((_, i) => (i * 7 + 3) & 0xff);
	const aesIv = new Uint8Array(16).map((_, i) => (i * 11 + 5) & 0xff);
	const plaintext = enc.encode('vibeOS AES-256-CBC WASM roundtrip payload across multiple blocks!');
	const ct = bridges.hotCryptoAes256CbcEncrypt(aesKey, aesIv, plaintext);
	assert.ok(ct && ct.byteLength > plaintext.byteLength && ct.byteLength % 16 === 0);

	const nodeCipher = nodeCrypto.createCipheriv('aes-256-cbc', aesKey, aesIv);
	const expectedCt = Buffer.concat([nodeCipher.update(plaintext), nodeCipher.final()]);
	assert.equal(Buffer.from(ct).toString('hex'), expectedCt.toString('hex'));

	const pt = bridges.hotCryptoAes256CbcDecrypt(aesKey, aesIv, ct);
	assert.ok(pt);
	assert.equal(dec.decode(pt), dec.decode(plaintext));

	// Bad key length / tampered ciphertext rejected
	assert.equal(bridges.hotCryptoAes256CbcEncrypt(new Uint8Array(16), aesIv, plaintext), null);
	const badCt = ct.slice();
	badCt[badCt.length - 1] ^= 0xff;
	assert.equal(bridges.hotCryptoAes256CbcDecrypt(aesKey, aesIv, badCt), null);

	// DPAPI protect/unprotect with entropy and scope flags
	const secret = enc.encode('chrome-dpapi-master-key-0123456789');
	const entropy = enc.encode('vibeos-app-entropy');
	const blob = bridges.hotCryptoDpapiProtect(secret, 'Browser Safe Storage', entropy, 0x04);
	assert.ok(blob && blob.byteLength > secret.byteLength + 32);

	const unp = bridges.hotCryptoDpapiUnprotect(blob, entropy, 0);
	assert.ok(unp);
	assert.equal(unp.description, 'Browser Safe Storage');
	assert.equal(unp.flags, 0x04);
	assert.equal(dec.decode(unp.data), dec.decode(secret));

	// Wrong entropy or tampered blob fails authentication
	assert.equal(bridges.hotCryptoDpapiUnprotect(blob, enc.encode('wrong-entropy'), 0), null);
	const tamperedBlob = blob.slice();
	tamperedBlob[tamperedBlob.length - 1] ^= 0x01;
	assert.equal(bridges.hotCryptoDpapiUnprotect(tamperedBlob, entropy, 0), null);
});

test('vibe-win nt_exec: SearchIndexer create, upsert, ranked query, category mask, destroy', () => {
	const idx = bridges.HotSearchIndexer.create(true);
	assert.ok(idx, 'HotSearchIndexer.create should return a handle');

	try {
		// Query built-in Windows entry
		const noteHits = idx.query('notepad', 5);
		assert.ok(noteHits && noteHits.length >= 1);
		assert.equal(noteHits[0].id, 'app:notepad');
		assert.equal(noteHits[0].category, 'Apps');

		// Upsert custom document and verify ranking + category filtering
		const count = idx.upsert({
			id: 'app:doom',
			title: 'DOOM Eternal',
			subtitle: 'Classic FPS',
			keywords: ['shooter', 'idtech', 'vulkan'],
			category: bridges.HOT_SEARCH_CATEGORY.Apps,
			target: 'C:\\Games\\Doom\\doom.exe',
			useCount: 12,
			lastUsedMs: 5000n,
		});
		assert.ok(count !== null && count >= 12);

		const doomHits = idx.query('doom', 5, 1 << bridges.HOT_SEARCH_CATEGORY.Apps, 6000n);
		assert.ok(doomHits && doomHits.length >= 1);
		assert.equal(doomHits[0].id, 'app:doom');
		assert.equal(doomHits[0].target, 'C:\\Games\\Doom\\doom.exe');
		assert.ok(doomHits[0].score > 0);

		// Filtering to Settings category excludes the Apps hit
		const settingsOnly = idx.query('doom', 5, 1 << bridges.HOT_SEARCH_CATEGORY.Settings, 6000n);
		assert.ok(settingsOnly && settingsOnly.length === 0);
	} finally {
		idx.destroy();
	}
});

test('vibe-win nt_exec: WMI / WQL queries against CIMv2 system state', () => {
	const osRows = bridges.hotWmiExecQuery('SELECT Caption, BuildNumber, OSArchitecture FROM Win32_OperatingSystem');
	assert.ok(osRows && osRows.length === 1);
	assert.equal(osRows[0].className, 'Win32_OperatingSystem');
	assert.ok(typeof osRows[0].properties.Caption === 'string');
	assert.ok(typeof osRows[0].properties.BuildNumber === 'string');

	const procRows = bridges.hotWmiExecQuery("SELECT ProcessId, Name FROM Win32_Process WHERE Name = 'smss.exe'");
	assert.ok(procRows && procRows.length === 1);
	assert.equal(procRows[0].properties.Name, 'smss.exe');
	assert.equal(procRows[0].properties.ProcessId, 340);

	const diskRows = bridges.hotWmiExecQuery("SELECT DeviceID, FileSystem FROM Win32_LogicalDisk WHERE DeviceID = 'C:'");
	assert.ok(diskRows && diskRows.length === 1);
	assert.equal(diskRows[0].properties.FileSystem, 'NTFS');

	// Invalid WQL syntax returns null
	assert.equal(bridges.hotWmiExecQuery('NOT VALID WQL'), null);
});

test('vibe-win nt_exec: WOW64 file system and registry path redirectors', () => {
	// File system redirection
	assert.equal(
		bridges.hotWow64RedirectFsPath('C:\\Windows\\System32\\kernel32.dll', false),
		'C:\\Windows\\SysWOW64\\kernel32.dll',
	);
	assert.equal(
		bridges.hotWow64RedirectFsPath('C:\\Windows\\Sysnative\\cmd.exe', false),
		'C:\\Windows\\System32\\cmd.exe',
	);
	assert.equal(
		bridges.hotWow64RedirectFsPath('C:\\Windows\\System32\\drivers\\etc\\hosts', false),
		'C:\\Windows\\System32\\drivers\\etc\\hosts',
	);
	assert.equal(
		bridges.hotWow64RedirectFsPath('C:\\Windows\\System32\\kernel32.dll', true),
		'C:\\Windows\\System32\\kernel32.dll',
	);

	// Registry redirection
	assert.equal(
		bridges.hotWow64RedirectRegPath('HKLM\\SOFTWARE\\Acme\\Widget', true, 0),
		'HKLM\\SOFTWARE\\Wow6432Node\\Acme\\Widget',
	);
	assert.equal(
		bridges.hotWow64RedirectRegPath('HKLM\\SOFTWARE\\Acme\\Widget', true, bridges.HOT_KEY_WOW64_64KEY),
		'HKLM\\SOFTWARE\\Acme\\Widget',
	);
	assert.equal(
		bridges.hotWow64RedirectRegPath('HKLM\\SOFTWARE\\Acme\\Widget', false, bridges.HOT_KEY_WOW64_32KEY),
		'HKLM\\SOFTWARE\\Wow6432Node\\Acme\\Widget',
	);
	assert.equal(
		bridges.hotWow64RedirectRegPath('HKLM\\SOFTWARE\\Classes\\.txt', true, 0),
		'HKLM\\SOFTWARE\\Classes\\.txt',
	);
});

test('vibe-win nt_exec: SCM parallel boot wave planner', () => {
	const plan = bridges.hotScmPlanBootWaves();
	assert.ok(plan);
	assert.ok(Array.isArray(plan.waves) && plan.waves.length >= 2);
	assert.deepEqual(plan.cycleWarnings, []);
	const allServices = plan.waves.flat();
	assert.ok(allServices.includes('RpcSs'), 'RpcSs should appear in SCM boot waves');
	assert.ok(allServices.length >= 10);
});

test('vibe-win nt_exec: VibeBootPipeline runs across Windows eras', () => {
	const xp = bridges.hotBootPipelineRun(bridges.HOT_BOOT_ERA.WinXp);
	assert.ok(xp);
	assert.equal(xp.era, 'Windows XP');
	assert.equal(xp.eraCode, bridges.HOT_BOOT_ERA.WinXp);
	assert.equal(xp.zeroGuestBytecode, true);
	assert.equal(xp.taskbarLive, true);
	assert.equal(xp.dwmActive, false);
	assert.equal(xp.phases.length, 5);
	assert.ok(xp.phases.every((p) => p.status === 'Completed'));

	const win10 = bridges.hotBootPipelineRun(bridges.HOT_BOOT_ERA.Win10);
	assert.ok(win10);
	assert.equal(win10.era, 'Windows 10');
	assert.equal(win10.dwmActive, true);
	assert.equal(win10.displayMode.width, 1280);
	assert.equal(win10.displayMode.height, 720);
	assert.ok(win10.serviceWaves.length >= 1);
	assert.ok(win10.mountedVolumes.length >= 1);
	assert.ok(win10.shellPid > 0);

	const win11 = bridges.hotBootPipelineRun(bridges.HOT_BOOT_ERA.Win11);
	assert.ok(win11 && win11.era === 'Windows 11' && win11.dwmActive === true);

	// Invalid era code returns null
	assert.equal(bridges.hotBootPipelineRun(999), null);
});
