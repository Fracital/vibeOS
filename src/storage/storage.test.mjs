// Comprehensive unit tests for src/storage/:
// - gocryptfs v2 format (conf, scrypt, HKDF, EME filenames, longnames, multi-block AES-GCM, recovery keyslots)
// - LiveEncryptedFs online background migration with concurrent reads/writes
// - cryptsetup CLI commands
// - WebUSB MTP client & POSIX mount adapter
// - Pure TS MBR/GPT + FAT32 + exFAT + ext4 + NTFS disk image parsers
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Resolve extensionless relative TypeScript imports when running directly under Node.
registerHooks({
	resolve(specifier, context, nextResolve) {
		if (
			(specifier.startsWith('./') || specifier.startsWith('../')) &&
			!path.extname(specifier) &&
			context.parentURL?.startsWith('file://')
		) {
			const parentDir = path.dirname(fileURLToPath(context.parentURL));
			const tsCandidate = path.resolve(parentDir, `${specifier}.ts`);
			if (fs.existsSync(tsCandidate)) {
				return { url: pathToFileURL(tsCandidate).href, shortCircuit: true };
			}
		}
		return nextResolve(specifier, context);
	},
});

const {
	GOCRYPTFS_CONF_NAME,
	GOCRYPTFS_DIRIV_NAME,
	GOCRYPTFS_HEADER_LEN,
	ciphertextSizeToPlaintextSize,
	createGocryptfsConf,
	decryptFileBytes,
	decryptFilename,
	encryptFileBytes,
	encryptFilename,
	formatRecoveryKeyTxt,
	hashLongName,
	importContentKey,
	importEmeKey,
	isLongCipherName,
	isValidRecoveryKey,
	randomBytes,
	unlockGocryptfsConf,
} = await import('./gocryptfs/format.ts');

const { LiveEncryptedFs } = await import('./gocryptfs/liveEncryptor.ts');
const { runCryptsetupCommand } = await import('./gocryptfs/cryptsetupCli.ts');
const { maybeShowPlymouthLuksPrompt } = await import('./gocryptfs/plymouthUnlock.ts');

const {
	MTP_CONTAINER_DATA,
	MTP_CONTAINER_RESPONSE,
	MTP_FORMAT_UNDEFINED,
	MTP_OP_CLOSE_SESSION,
	MTP_OP_DELETE_OBJECT,
	MTP_OP_GET_DEVICE_INFO,
	MTP_OP_GET_OBJECT,
	MTP_OP_GET_OBJECT_HANDLES,
	MTP_OP_GET_OBJECT_INFO,
	MTP_OP_GET_STORAGE_IDS,
	MTP_OP_GET_STORAGE_INFO,
	MTP_OP_OPEN_SESSION,
	MTP_OP_SEND_OBJECT,
	MTP_OP_SEND_OBJECT_INFO,
	MTP_RESP_OK,
	MtpClient,
	buildMtpContainer,
	encodeMtpString,
	parseMtpContainerHeader,
} = await import('./mtp/mtpClient.ts');
const { MtpMount } = await import('./mtp/mtpMount.ts');

const { MemoryBlockDevice } = await import('./fs/blockDevice.ts');
const { crc32, parsePartitionTable } = await import('./fs/partitionTable.ts');
const { Ext4Filesystem } = await import('./fs/ext4.ts');
const { mountDiskImage } = await import('./fs/diskMountManager.ts');

const enc = new TextEncoder();
const dec = new TextDecoder();

// Minimal in-memory GuestFsBackend for testing LiveEncryptedFs without OPFS.
function createMemoryGuestFs() {
	const files = new Map();
	const dirs = new Set(['/']);
	const norm = (p) => {
		const parts = [];
		for (const s of p.split('/')) {
			if (!s || s === '.') continue;
			if (s === '..') parts.pop();
			else parts.push(s);
		}
		return '/' + parts.join('/');
	};
	const parentOf = (p) => p.slice(0, p.lastIndexOf('/')) || '/';
	const err = (code, p) => Object.assign(new Error(`${code}: ${p}`), { code });
	const ensureDirs = (p) => {
		let cur = '';
		for (const s of p.split('/').filter(Boolean)) {
			cur += '/' + s;
			dirs.add(cur);
		}
	};
	const statObj = (isFile, isDirectory, size) => ({
		isFile,
		isDirectory,
		isSymlink: false,
		size,
		mtimeMs: Date.now(),
		atimeMs: Date.now(),
		ctimeMs: Date.now(),
		birthtimeMs: Date.now(),
		mode: isDirectory ? 0o040755 : 0o100644,
		uid: 1000,
		gid: 1000,
		nlink: isDirectory ? 2 : 1,
		ino: 1,
		dev: 1,
		rdev: 0,
		blksize: 4096,
		blocks: Math.ceil(size / 512),
	});
	return {
		_files: files,
		_dirs: dirs,
		async readFile(p) {
			return dec.decode(await this.readFileBytes(p));
		},
		async readFileBytes(p) {
			const k = norm(p);
			const v = files.get(k);
			if (!v) throw err('ENOENT', k);
			return v.slice();
		},
		async writeFile(p, text) {
			await this.writeFileBytes(p, enc.encode(text));
		},
		async writeFileBytes(p, bytes) {
			const k = norm(p);
			ensureDirs(parentOf(k));
			files.set(k, bytes.slice());
		},
		async writeTextBatch(entries) {
			for (const [p, t] of entries) await this.writeFile(p, t);
		},
		async appendFileBytes(p, bytes) {
			const k = norm(p);
			const prev = files.get(k) ?? new Uint8Array(0);
			const joined = new Uint8Array(prev.length + bytes.length);
			joined.set(prev, 0);
			joined.set(bytes, prev.length);
			await this.writeFileBytes(k, joined);
		},
		async readdir(p) {
			const k = norm(p);
			if (!dirs.has(k)) throw err('ENOENT', k);
			const out = new Set();
			const prefix = k === '/' ? '/' : k + '/';
			for (const f of files.keys()) {
				if (!f.startsWith(prefix)) continue;
				const rest = f.slice(prefix.length);
				if (!rest.includes('/')) out.add(rest);
			}
			for (const d of dirs) {
				if (d === k || !d.startsWith(prefix)) continue;
				const rest = d.slice(prefix.length);
				if (!rest.includes('/')) out.add(rest);
			}
			return [...out].sort();
		},
		async mkdir(p) {
			ensureDirs(norm(p));
		},
		async rm(p, opts) {
			const k = norm(p);
			if (files.delete(k)) return;
			if (dirs.has(k)) {
				if (opts?.recursive) {
					const prefix = k === '/' ? '/' : k + '/';
					for (const f of [...files.keys()]) if (f.startsWith(prefix)) files.delete(f);
					for (const d of [...dirs]) if (d === k || d.startsWith(prefix)) dirs.delete(d);
				} else {
					dirs.delete(k);
				}
				return;
			}
			throw err('ENOENT', k);
		},
		async exists(p) {
			const k = norm(p);
			return files.has(k) || dirs.has(k);
		},
		async stat(p) {
			const k = norm(p);
			if (files.has(k)) return statObj(true, false, files.get(k).length);
			if (dirs.has(k)) return statObj(false, true, 0);
			throw err('ENOENT', k);
		},
		async lstat(p) {
			return this.stat(p);
		},
		async rename(a, b) {
			const data = await this.readFileBytes(a);
			await this.writeFileBytes(b, data);
			await this.rm(a);
		},
		async renameNoReplace(a, b) {
			if (await this.exists(b)) throw err('EEXIST', b);
			await this.rename(a, b);
		},
		subscribe() {
			return () => {};
		},
		async symlink() {},
		async readlink() {
			return '';
		},
		async chmod() {},
		async chown() {},
		async utimes() {},
		async inodes() {
			return new Map();
		},
		cachedInodes() {
			return new Map();
		},
		async usage() {
			return { used: 0, quota: null };
		},
		async openHandle() {
			return { handle: 1, size: 0, appendOnly: false };
		},
		async readHandle() {
			return { bytes: new Uint8Array(0), bytesRead: 0 };
		},
		async writeHandle() {
			return { bytesWritten: 0 };
		},
		async closeHandle() {},
		async fstatHandle() {
			return statObj(true, false, 0);
		},
		async ftruncateHandle() {},
		async fsyncHandle() {},
	};
}

test('gocryptfs v2 format: conf, recovery key, EME filenames, longnames, and multi-block AES-GCM', async () => {
	const { conf, keys, recoveryKey, recoveryKeyId } = await createGocryptfsConf('hunter2-passphrase', {
		scryptN: 1024,
	});
	assert.equal(conf.Version, 2);
	assert.ok(conf.FeatureFlags.includes('GCMIV128'));
	assert.ok(conf.FeatureFlags.includes('HKDF'));
	assert.ok(conf.FeatureFlags.includes('DirIV'));
	assert.ok(conf.FeatureFlags.includes('EMENames'));
	assert.ok(conf.FeatureFlags.includes('LongNames'));
	assert.ok(conf.FeatureFlags.includes('Raw64'));
	assert.equal(isValidRecoveryKey(recoveryKey), true);
	assert.equal(recoveryKey.split('-').length, 8);
	assert.ok(formatRecoveryKeyTxt(recoveryKey, recoveryKeyId).includes(recoveryKey));

	// Unlock with passphrase
	const byPass = await unlockGocryptfsConf(conf, 'hunter2-passphrase');
	assert.equal(byPass.method, 'passphrase');
	assert.deepEqual(byPass.keys.masterKey, keys.masterKey);

	// Unlock with 48-digit BitLocker-style recovery key
	const byRec = await unlockGocryptfsConf(conf, recoveryKey);
	assert.equal(byRec.method, 'recovery');
	assert.deepEqual(byRec.keys.masterKey, keys.masterKey);

	// Wrong passphrase fails
	await assert.rejects(() => unlockGocryptfsConf(conf, 'wrong-password'));

	// AES-256-EME filename encryption + decryption
	const emeKey = await importEmeKey(keys.emeKey);
	const dirIv = randomBytes(16);
	for (const sample of ['notes.txt', 'hello world.md', 'a', '日本語ファイル.txt']) {
		const cipherName = await encryptFilename(emeKey, dirIv, sample);
		assert.ok(!cipherName.includes('='), 'Raw64 must be unpadded');
		assert.notEqual(cipherName, sample);
		const plain = await decryptFilename(emeKey, dirIv, cipherName);
		assert.equal(plain, sample);
	}

	// Longname (>255 encoded chars) hashing
	const veryLong = 'segment_'.repeat(30) + 'end.bin';
	const longCipher = await encryptFilename(emeKey, dirIv, veryLong);
	assert.equal(isLongCipherName(longCipher), true);
	const { hashName, sidecarName } = await hashLongName(longCipher);
	assert.ok(hashName.startsWith('gocryptfs.longname.'));
	assert.equal(sidecarName, hashName + '.name');
	assert.equal(await decryptFilename(emeKey, dirIv, longCipher), veryLong);

	// Multi-block AES-256-GCM content encryption/decryption
	const contentKey = await importContentKey(keys.contentKey);
	const emptyCt = await encryptFileBytes(contentKey, new Uint8Array(0));
	assert.equal(emptyCt.length, 0);
	assert.equal(ciphertextSizeToPlaintextSize(0), 0);

	const payload = randomBytes(4096 * 3 + 777);
	const ct = await encryptFileBytes(contentKey, payload);
	assert.equal(ct[0], 0x00);
	assert.equal(ct[1], 0x02);
	assert.ok(ct.length > payload.length + GOCRYPTFS_HEADER_LEN);
	assert.equal(ciphertextSizeToPlaintextSize(ct.length), payload.length);

	const pt = await decryptFileBytes(contentKey, ct);
	assert.deepEqual(pt, payload);

	// Tampered byte must fail GCM authentication
	const tampered = ct.slice();
	tampered[tampered.length - 5] ^= 0x01;
	await assert.rejects(() => decryptFileBytes(contentKey, tampered));
});

test('LiveEncryptedFs: online background encryption & decryption with concurrent reads/writes', async () => {
	const backing = createMemoryGuestFs();
	await backing.writeFile('/docs/readme.txt', 'hello vibeOS');
	await backing.writeFileBytes('/docs/large.bin', randomBytes(10000));
	await backing.writeFile('/notes.md', 'initial note');

	const live = new LiveEncryptedFs(backing, { workerPool: { disableWorkers: true }, maxConcurrentFiles: 4 });
	assert.equal(await live.isEncryptedAndLocked(), false);
	// Plymouth prompt is a no-op on unencrypted volumes.
	await maybeShowPlymouthLuksPrompt(live);

	const { recoveryKey } = await live.initVault('super-secret', { scryptN: 1024 });
	const progressSnapshots = [];
	live.onProgress((st) => progressSnapshots.push(st));

	// Launch online encryption and concurrently read + write files while it runs!
	const encPromise = live.startEncryptAll();
	const concurrentRead = await live.readFile('/docs/readme.txt');
	assert.equal(concurrentRead, 'hello vibeOS');
	await live.writeFile('/live-write.txt', 'written during online migration');
	await live.writeFile('/notes.md', 'updated during migration');
	await encPromise;

	assert.ok(progressSnapshots.length > 0);
	assert.equal(live.getStatus().state, 'idle');
	assert.equal(await live.readFile('/docs/readme.txt'), 'hello vibeOS');
	assert.equal(await live.readFile('/live-write.txt'), 'written during online migration');
	assert.equal(await live.readFile('/notes.md'), 'updated during migration');
	assert.equal((await live.stat('/docs/large.bin')).size, 10000);
	assert.deepEqual(await live.readdir('/'), ['docs', 'live-write.txt', 'notes.md']);

	// Plaintext files must be gone from backing store, while vault has gocryptfs.conf & diriv.
	assert.equal(await backing.exists('/docs/readme.txt'), false);
	assert.equal(await backing.exists('/live-write.txt'), false);
	assert.equal(await backing.exists('/.vibeos-vault/' + GOCRYPTFS_CONF_NAME), true);
	assert.equal(await backing.exists('/.vibeos-vault/' + GOCRYPTFS_DIRIV_NAME), true);

	// Lock vault -> reads fail with EACCES, isEncryptedAndLocked() === true
	live.lock();
	assert.equal(await live.isEncryptedAndLocked(), true);
	await assert.rejects(() => live.readFile('/docs/readme.txt'), /EACCES/);

	// Unlock with recovery key
	const unlocked = await live.unlock(recoveryKey);
	assert.equal(unlocked.method, 'recovery');
	assert.equal(await live.readFile('/docs/readme.txt'), 'hello vibeOS');

	// Online decryption back to plaintext
	await live.startDecryptAll();
	live.lock();
	assert.equal(await backing.exists('/docs/readme.txt'), true);
	assert.equal(await live.readFile('/docs/readme.txt'), 'hello vibeOS');
	live.dispose();
});

test('cryptsetup CLI: luksFormat, status, luksDump, reencrypt, close, open, benchmark', async () => {
	const backing = createMemoryGuestFs();
	await backing.writeFile('/hello.txt', 'cryptsetup test');
	const live = new LiveEncryptedFs(backing, { workerPool: { disableWorkers: true } });

	const fmt = await runCryptsetupCommand(
		['luksFormat', '/dev/vda', '--passphrase', 'cli-pass', '--scrypt-n', '1024'],
		{ vault: live }
	);
	assert.equal(fmt.exitCode, 0);
	const keyMatch = /Recovery Key:\s+([0-9-]+)/.exec(fmt.stdout);
	assert.ok(keyMatch, 'luksFormat should output recovery key');
	const recoveryKey = keyMatch[1];

	const dump = await runCryptsetupCommand(['luksDump', '/dev/vda'], { vault: live });
	assert.equal(dump.exitCode, 0);
	assert.ok(dump.stdout.includes('Keyslot 0:'));
	assert.ok(dump.stdout.includes('Keyslot 1:'));

	const reenc = await runCryptsetupCommand(['reencrypt', '/dev/vda', '--encrypt', '--wait'], { vault: live });
	assert.equal(reenc.exitCode, 0);

	const stActive = await runCryptsetupCommand(['status', 'vibeos_crypt'], { vault: live });
	assert.equal(stActive.exitCode, 0);
	assert.ok(stActive.stdout.includes('is active'));

	const closed = await runCryptsetupCommand(['close', 'vibeos_crypt'], { vault: live });
	assert.equal(closed.exitCode, 0);

	const opened = await runCryptsetupCommand(
		['luksOpen', '/dev/vda', 'vibeos_crypt', '--recovery-key', recoveryKey],
		{ vault: live }
	);
	assert.equal(opened.exitCode, 0);
	assert.ok(opened.stdout.includes('recovery keyslot'));

	const bench = await runCryptsetupCommand(['benchmark'], { vault: live });
	assert.equal(bench.exitCode, 0);
	assert.ok(bench.stdout.includes('aes-256-gcm'));
	live.dispose();
});

test('WebUSB MTP client & MtpMount: session, storage, read/write/delete', async () => {
	const objects = new Map([
		[100, { handle: 100, filename: 'photo.jpg', data: enc.encode('JPEGDATA'), isDir: false }],
	]);
	let nextHandle = 101;
	let pendingSendName = '';
	const responses = [];

	const pushContainer = (type, code, txId, payload = new Uint8Array(0)) => {
		const buf = buildMtpContainer(type, code, txId, payload);
		responses.push(new DataView(buf.buffer));
	};

	const mockDevice = {
		vendorId: 0x18d1,
		productId: 0x4ee1,
		opened: false,
		configuration: {
			configurationValue: 1,
			interfaces: [
				{
					interfaceNumber: 0,
					alternates: [
						{
							alternateSetting: 0,
							interfaceClass: 0x06,
							interfaceSubclass: 0x01,
							interfaceProtocol: 0x01,
							endpoints: [
								{ endpointNumber: 1, direction: 'in', type: 'bulk', packetSize: 512 },
								{ endpointNumber: 2, direction: 'out', type: 'bulk', packetSize: 512 },
							],
						},
					],
				},
			],
		},
		configurations: [],
		async open() {
			this.opened = true;
		},
		async close() {
			this.opened = false;
		},
		async selectConfiguration() {},
		async claimInterface() {},
		async releaseInterface() {},
		async selectAlternateInterface() {},
		async clearHalt() {},
		async transferOut(_ep, data) {
			const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
			const hdr = parseMtpContainerHeader(bytes);
			const view = new DataView(hdr.payload.buffer, hdr.payload.byteOffset, hdr.payload.byteLength);
			if (hdr.type === MTP_CONTAINER_DATA) {
				if (hdr.code === MTP_OP_SEND_OBJECT_INFO) {
					// Parse filename at offset 52
					const charCount = hdr.payload[52];
					let name = '';
					for (let i = 0; i < charCount - 1; i++) {
						name += String.fromCharCode(view.getUint16(53 + i * 2, true));
					}
					pendingSendName = name;
					const rp = new Uint8Array(12);
					const rv = new DataView(rp.buffer);
					rv.setUint32(0, 0x00010001, true);
					rv.setUint32(4, 0xffffffff, true);
					rv.setUint32(8, nextHandle, true);
					pushContainer(MTP_CONTAINER_RESPONSE, MTP_RESP_OK, hdr.transactionId, rp);
				} else if (hdr.code === MTP_OP_SEND_OBJECT) {
					const h = nextHandle++;
					objects.set(h, { handle: h, filename: pendingSendName, data: hdr.payload.slice(), isDir: false });
					pushContainer(MTP_CONTAINER_RESPONSE, MTP_RESP_OK, hdr.transactionId);
				}
				return { status: 'ok', bytesWritten: bytes.length };
			}
			// Command container
			if (hdr.code === MTP_OP_OPEN_SESSION || hdr.code === MTP_OP_CLOSE_SESSION) {
				pushContainer(MTP_CONTAINER_RESPONSE, MTP_RESP_OK, hdr.transactionId);
			} else if (hdr.code === MTP_OP_GET_DEVICE_INFO) {
				const mfg = encodeMtpString('Google');
				const model = encodeMtpString('Pixel');
				const ver = encodeMtpString('14');
				const ser = encodeMtpString('ABC123');
				const payload = new Uint8Array(11 + 20 + mfg.length + model.length + ver.length + ser.length);
				const pv = new DataView(payload.buffer);
				pv.setUint16(0, 100, true);
				let off = 11 + 20;
				payload.set(mfg, off);
				off += mfg.length;
				payload.set(model, off);
				off += model.length;
				payload.set(ver, off);
				off += ver.length;
				payload.set(ser, off);
				pushContainer(MTP_CONTAINER_DATA, hdr.code, hdr.transactionId, payload);
				pushContainer(MTP_CONTAINER_RESPONSE, MTP_RESP_OK, hdr.transactionId);
			} else if (hdr.code === MTP_OP_GET_STORAGE_IDS) {
				const p = new Uint8Array(8);
				const pv = new DataView(p.buffer);
				pv.setUint32(0, 1, true);
				pv.setUint32(4, 0x00010001, true);
				pushContainer(MTP_CONTAINER_DATA, hdr.code, hdr.transactionId, p);
				pushContainer(MTP_CONTAINER_RESPONSE, MTP_RESP_OK, hdr.transactionId);
			} else if (hdr.code === MTP_OP_GET_STORAGE_INFO) {
				const desc = encodeMtpString('Internal Storage');
				const vol = encodeMtpString('INT0');
				const p = new Uint8Array(26 + desc.length + vol.length);
				const pv = new DataView(p.buffer);
				pv.setUint32(6, 1024 * 1024, true); // maxCapacity lo
				pv.setUint32(14, 512 * 1024, true); // free lo
				p.set(desc, 26);
				p.set(vol, 26 + desc.length);
				pushContainer(MTP_CONTAINER_DATA, hdr.code, hdr.transactionId, p);
				pushContainer(MTP_CONTAINER_RESPONSE, MTP_RESP_OK, hdr.transactionId);
			} else if (hdr.code === MTP_OP_GET_OBJECT_HANDLES) {
				const handles = [...objects.keys()];
				const p = new Uint8Array(4 + handles.length * 4);
				const pv = new DataView(p.buffer);
				pv.setUint32(0, handles.length, true);
				handles.forEach((h, i) => pv.setUint32(4 + i * 4, h, true));
				pushContainer(MTP_CONTAINER_DATA, hdr.code, hdr.transactionId, p);
				pushContainer(MTP_CONTAINER_RESPONSE, MTP_RESP_OK, hdr.transactionId);
			} else if (hdr.code === MTP_OP_GET_OBJECT_INFO) {
				const h = view.getUint32(0, true);
				const obj = objects.get(h);
				const fn = encodeMtpString(obj.filename);
				const p = new Uint8Array(52 + fn.length + 3);
				const pv = new DataView(p.buffer);
				pv.setUint32(0, 0x00010001, true);
				pv.setUint16(4, MTP_FORMAT_UNDEFINED, true);
				pv.setUint32(8, obj.data.length, true);
				p.set(fn, 52);
				pushContainer(MTP_CONTAINER_DATA, hdr.code, hdr.transactionId, p);
				pushContainer(MTP_CONTAINER_RESPONSE, MTP_RESP_OK, hdr.transactionId);
			} else if (hdr.code === MTP_OP_GET_OBJECT) {
				const h = view.getUint32(0, true);
				const obj = objects.get(h);
				pushContainer(MTP_CONTAINER_DATA, hdr.code, hdr.transactionId, obj.data);
				pushContainer(MTP_CONTAINER_RESPONSE, MTP_RESP_OK, hdr.transactionId);
			} else if (hdr.code === MTP_OP_DELETE_OBJECT) {
				const h = view.getUint32(0, true);
				objects.delete(h);
				pushContainer(MTP_CONTAINER_RESPONSE, MTP_RESP_OK, hdr.transactionId);
			}
			return { status: 'ok', bytesWritten: bytes.length };
		},
		async transferIn() {
			const next = responses.shift();
			return { status: 'ok', data: next };
		},
	};

	const client = new MtpClient(mockDevice);
	await client.connect();
	const mount = new MtpMount(client, 'Pixel');
	await mount.mount();

	const devInfo = await client.getDeviceInfo();
	assert.equal(devInfo.manufacturer, 'Google');
	assert.equal(devInfo.model, 'Pixel');

	assert.deepEqual(await mount.readdir('/'), ['Internal Storage']);
	assert.deepEqual(await mount.readdir('/Internal Storage'), ['photo.jpg']);
	assert.equal(dec.decode(await mount.readFile('/Internal Storage/photo.jpg')), 'JPEGDATA');

	await mount.writeFile('/Internal Storage/new.txt', enc.encode('from vibeOS'));
	assert.deepEqual(await mount.readdir('/Internal Storage'), ['new.txt', 'photo.jpg']);
	assert.equal(dec.decode(await mount.readFile('/Internal Storage/new.txt')), 'from vibeOS');

	await mount.unlink('/Internal Storage/photo.jpg');
	assert.deepEqual(await mount.readdir('/Internal Storage'), ['new.txt']);

	const sf = await mount.statfs();
	assert.equal(sf.totalBytes, 1024 * 1024);
	assert.equal(sf.freeBytes, 512 * 1024);
	await mount.unmount();
});

// Helper: build a synthetic MBR + FAT32 partition image with an LFN file.
function buildMbrFat32Image() {
	const sectorSize = 512;
	const partStartLba = 2;
	const partSectors = 256;
	const img = new Uint8Array((partStartLba + partSectors) * sectorSize);
	const mbrView = new DataView(img.buffer);
	// MBR partition 1 entry at offset 446
	img[446] = 0x80; // bootable
	img[446 + 4] = 0x0c; // FAT32 LBA
	mbrView.setUint32(446 + 8, partStartLba, true);
	mbrView.setUint32(446 + 12, partSectors, true);
	img[510] = 0x55;
	img[511] = 0xaa;

	const base = partStartLba * sectorSize;
	const bpb = new DataView(img.buffer, base, 512);
	img.set(enc.encode('MSDOS5.0'), base + 3);
	bpb.setUint16(11, 512, true); // bytesPerSector
	img[base + 13] = 1; // sectorsPerCluster
	bpb.setUint16(14, 32, true); // reservedSectors
	img[base + 16] = 1; // numFats
	bpb.setUint32(32, partSectors, true); // totalSectors32
	bpb.setUint32(36, 4, true); // fatSize32
	bpb.setUint32(44, 2, true); // rootCluster = 2
	img.set(enc.encode('VIBEOSFAT  '), base + 71);
	img.set(enc.encode('FAT32   '), base + 82);
	img[base + 510] = 0x55;
	img[base + 511] = 0xaa;

	// FAT table at reservedSectors (32)
	const fatBase = base + 32 * 512;
	const fatView = new DataView(img.buffer, fatBase);
	fatView.setUint32(0, 0x0ffffff8, true);
	fatView.setUint32(4, 0x0fffffff, true);
	fatView.setUint32(8, 0x0fffffff, true); // cluster 2 (root) EOC
	fatView.setUint32(12, 0x0fffffff, true); // cluster 3 (file) EOC

	// Data region starts at sector 36
	const dataBase = base + 36 * 512;
	const shortName = enc.encode('HELLO~1 TXT');
	let checksum = 0;
	for (let i = 0; i < 11; i++) checksum = (((checksum & 1) << 7) + (checksum >>> 1) + shortName[i]) & 0xff;

	// LFN entry for "hello-long-name.txt" (2 entries)
	const lfnText = 'hello-long-name.txt';
	const writeLfn = (slotOff, seq, chars) => {
		img[slotOff] = seq;
		img[slotOff + 11] = 0x0f;
		img[slotOff + 13] = checksum;
		const positions = [1, 3, 5, 7, 9, 14, 16, 18, 20, 22, 24, 28, 30];
		const v = new DataView(img.buffer, slotOff, 32);
		for (let i = 0; i < 13; i++) {
			const code = i < chars.length ? chars.charCodeAt(i) : i === chars.length ? 0x0000 : 0xffff;
			v.setUint16(positions[i], code, true);
		}
	};
	writeLfn(dataBase, 0x42, lfnText.slice(13));
	writeLfn(dataBase + 32, 0x01, lfnText.slice(0, 13));

	// Short 8.3 entry at offset 64
	const fileBytes = enc.encode('FAT32 LFN content!');
	img.set(shortName, dataBase + 64);
	img[dataBase + 64 + 11] = 0x20;
	const dv = new DataView(img.buffer, dataBase + 64, 32);
	dv.setUint16(26, 3, true); // firstCluster = 3
	dv.setUint32(28, fileBytes.length, true);

	// Cluster 3 file data
	img.set(fileBytes, dataBase + 512);
	return img;
}

// Helper: build a synthetic GPT + ext4 partition image with extent file & fast symlink.
function buildGptExt4Image() {
	const sectorSize = 512;
	const partStartLba = 34;
	const partSectors = 64; // 32 KiB
	const totalSectors = partStartLba + partSectors + 34;
	const img = new Uint8Array(totalSectors * sectorSize);

	// Protective MBR at LBA 0
	img[446 + 4] = 0xee;
	new DataView(img.buffer).setUint32(446 + 8, 1, true);
	new DataView(img.buffer).setUint32(446 + 12, totalSectors - 1, true);
	img[510] = 0x55;
	img[511] = 0xaa;

	// GPT partition entries at LBA 2 (128 entries * 128 bytes)
	const entriesOff = 2 * sectorSize;
	const entriesLen = 128 * 128;
	const eView = new DataView(img.buffer, entriesOff, 128);
	// Linux filesystem GUID 0FC63DAF-8483-4772-8E79-3D69D8477DE4
	eView.setUint32(0, 0x0fc63daf, true);
	eView.setUint16(4, 0x8483, true);
	eView.setUint16(6, 0x4772, true);
	img.set([0x8e, 0x79, 0x3d, 0x69, 0xd8, 0x47, 0x7d, 0xe4], entriesOff + 8);
	img[entriesOff + 16] = 1; // non-zero unique GUID
	eView.setUint32(32, partStartLba, true);
	eView.setUint32(40, partStartLba + partSectors - 1, true);
	const partName = 'LinuxRoot';
	for (let i = 0; i < partName.length; i++) eView.setUint16(56 + i * 2, partName.charCodeAt(i), true);
	const entriesCrc = crc32(img.subarray(entriesOff, entriesOff + entriesLen));

	// GPT header at LBA 1
	const hdrOff = sectorSize;
	img.set(enc.encode('EFI PART'), hdrOff);
	const hView = new DataView(img.buffer, hdrOff, 92);
	hView.setUint32(8, 0x00010000, true); // rev 1.0
	hView.setUint32(12, 92, true); // headerSize
	hView.setUint32(24, 1, true); // myLba
	hView.setUint32(32, totalSectors - 1, true); // altLba
	hView.setUint32(40, 34, true); // firstUsableLba
	hView.setUint32(48, totalSectors - 34, true); // lastUsableLba
	img[hdrOff + 56] = 0x42; // disk GUID
	hView.setUint32(72, 2, true); // entriesLba
	hView.setUint32(80, 128, true); // numEntries
	hView.setUint32(84, 128, true); // entrySize
	hView.setUint32(88, entriesCrc, true);
	const hdrCrc = crc32(img.subarray(hdrOff, hdrOff + 92));
	hView.setUint32(16, hdrCrc, true);

	// Minimal ext4 inside partition (blockSize = 1024)
	const base = partStartLba * sectorSize;
	const sb = new DataView(img.buffer, base + 1024, 1024);
	sb.setUint32(0, 32, true); // inodesCount
	sb.setUint32(4, 32, true); // blocksCount
	sb.setUint32(12, 16, true); // freeBlocksCount
	sb.setUint32(24, 0, true); // logBlockSize = 0 -> 1024B
	sb.setUint32(32, 32, true); // blocksPerGroup
	sb.setUint32(40, 32, true); // inodesPerGroup
	sb.setUint16(56, 0xef53, true); // magic
	sb.setUint32(76, 1, true); // revLevel = 1
	sb.setUint16(88, 128, true); // inodeSize
	sb.setUint32(96, 0x0040, true); // INCOMPAT_EXTENTS
	img.set(enc.encode('EXT4DISK'), base + 1024 + 120);

	// Block Group Descriptor at block 2 (offset 2048): inode table at block 4
	const gdt = new DataView(img.buffer, base + 2048, 32);
	gdt.setUint32(8, 4, true);

	const writeExtent = (inodeOff, physBlock) => {
		const ev = new DataView(img.buffer, inodeOff + 40, 60);
		ev.setUint16(0, 0xf30a, true); // magic
		ev.setUint16(2, 1, true); // 1 entry
		ev.setUint16(4, 4, true); // max entries
		ev.setUint16(6, 0, true); // depth = 0 (leaf)
		ev.setUint32(12, 0, true); // logical block 0
		ev.setUint16(16, 1, true); // length = 1 block
		ev.setUint16(18, 0, true); // phys hi
		ev.setUint32(20, physBlock, true); // phys lo
	};

	const inodeTableOff = base + 4 * 1024;
	// Inode 2 (root dir) -> data at block 10
	const ino2 = inodeTableOff + 1 * 128;
	const v2 = new DataView(img.buffer, ino2, 128);
	v2.setUint16(0, 0x41ed, true); // S_IFDIR | 0755
	v2.setUint32(4, 1024, true);
	v2.setUint32(32, 0x80000, true); // EXT4_EXTENTS_FL
	writeExtent(ino2, 10);

	// Inode 12 (regular file "greeting.txt") -> data at block 11
	const fileText = enc.encode('Hello from ext4 extents!');
	const ino12 = inodeTableOff + 11 * 128;
	const v12 = new DataView(img.buffer, ino12, 128);
	v12.setUint16(0, 0x81a4, true); // S_IFREG | 0644
	v12.setUint32(4, fileText.length, true);
	v12.setUint32(32, 0x80000, true);
	writeExtent(ino12, 11);
	img.set(fileText, base + 11 * 1024);

	// Inode 13 (fast symlink "link.txt" -> "greeting.txt")
	const target = enc.encode('greeting.txt');
	const ino13 = inodeTableOff + 12 * 128;
	const v13 = new DataView(img.buffer, ino13, 128);
	v13.setUint16(0, 0xa1ff, true); // S_IFLNK | 0777
	v13.setUint32(4, target.length, true);
	img.set(target, ino13 + 40);

	// Root directory entries in block 10
	const dirOff = base + 10 * 1024;
	const writeDirEntry = (off, ino, recLen, fileType, name) => {
		const dv = new DataView(img.buffer, off, 8);
		dv.setUint32(0, ino, true);
		dv.setUint16(4, recLen, true);
		img[off + 6] = name.length;
		img[off + 7] = fileType;
		img.set(enc.encode(name), off + 8);
	};
	writeDirEntry(dirOff, 12, 24, 1, 'greeting.txt');
	writeDirEntry(dirOff + 24, 13, 1000, 7, 'link.txt');

	return img;
}

// Helper: build a minimal exFAT image with 0x83 label + 0x85/0xC0/0xC1 NoFatChain file.
function buildExfatImage() {
	const sectorSize = 512;
	const img = new Uint8Array(64 * sectorSize);
	img.set(enc.encode('EXFAT   '), 3);
	const vbr = new DataView(img.buffer, 0, 512);
	vbr.setUint32(80, 24, true); // fatOffsetSectors
	vbr.setUint32(84, 4, true); // fatLengthSectors
	vbr.setUint32(88, 32, true); // clusterHeapOffsetSectors
	vbr.setUint32(92, 16, true); // clusterCount
	vbr.setUint32(96, 2, true); // rootCluster = 2
	img[108] = 9; // bytesPerSectorShift = 512
	img[109] = 0; // sectorsPerClusterShift = 1
	img[510] = 0x55;
	img[511] = 0xaa;

	// FAT entry for root cluster 2 = EOC
	new DataView(img.buffer, 24 * 512).setUint32(8, 0xffffffff, true);

	// Root directory at cluster 2 (sector 32)
	const rootOff = 32 * 512;
	// 0x83 Volume Label "EXFATVOL"
	img[rootOff] = 0x83;
	const volLbl = 'EXFATVOL';
	img[rootOff + 1] = volLbl.length;
	const lv = new DataView(img.buffer, rootOff + 2, 22);
	for (let i = 0; i < volLbl.length; i++) lv.setUint16(i * 2, volLbl.charCodeAt(i), true);

	// 0x85 File entry
	const fOff = rootOff + 32;
	img[fOff] = 0x85;
	img[fOff + 1] = 2; // 2 secondary entries (0xC0 + 0xC1)
	new DataView(img.buffer, fOff, 32).setUint16(4, 0x20, true);

	// 0xC0 Stream Extension (NoFatChain = 0x02, cluster = 3)
	const payload = enc.encode('Hello from exFAT!');
	const sOff = fOff + 32;
	img[sOff] = 0xc0;
	img[sOff + 1] = 0x02; // NoFatChain
	const fname = 'exfat-test.txt';
	img[sOff + 3] = fname.length;
	const sv = new DataView(img.buffer, sOff, 32);
	sv.setUint32(20, 3, true); // firstCluster = 3
	sv.setUint32(24, payload.length, true); // dataLength

	// 0xC1 File Name
	const nOff = sOff + 32;
	img[nOff] = 0xc1;
	const nv = new DataView(img.buffer, nOff + 2, 30);
	for (let i = 0; i < fname.length; i++) nv.setUint16(i * 2, fname.charCodeAt(i), true);

	// Cluster 3 data (sector 33)
	img.set(payload, 33 * 512);
	return img;
}

// Helper: build a minimal NTFS image with USA fixup, $MFT root dir, and resident file.
function buildNtfsImage() {
	const bytesPerSector = 512;
	const sectorsPerCluster = 2; // 1024 bytes/cluster
	const clusterSize = bytesPerSector * sectorsPerCluster;
	const img = new Uint8Array(32 * clusterSize);

	// BPB
	img.set(enc.encode('NTFS    '), 3);
	const bpb = new DataView(img.buffer, 0, 512);
	bpb.setUint16(11, bytesPerSector, true);
	img[13] = sectorsPerCluster;
	bpb.setUint32(40, 64, true); // totalSectors
	bpb.setUint32(48, 2, true); // mftCluster = 2
	bpb.setInt8(64, -10); // 1024-byte MFT records
	img[510] = 0x55;
	img[511] = 0xaa;

	const mftBase = 2 * clusterSize;
	const initMftRecord = (recNo, flags) => {
		const off = mftBase + recNo * 1024;
		img.set(enc.encode('FILE'), off);
		const v = new DataView(img.buffer, off, 1024);
		v.setUint16(4, 48, true); // usaOffset
		v.setUint16(6, 3, true); // usaCount (1 USN + 2 sectors)
		v.setUint16(20, 56, true); // firstAttrOffset
		v.setUint16(22, flags, true);
		// Set USN = 0x1234 and place original sector-end bytes in USA
		v.setUint16(48, 0x1234, true);
		v.setUint16(50, 0x0000, true);
		v.setUint16(52, 0x0000, true);
		v.setUint16(510, 0x1234, true);
		v.setUint16(1022, 0x1234, true);
		return off;
	};

	const writeResidentAttr = (recOff, attrOff, type, data) => {
		const totalLen = Math.ceil((24 + data.length) / 8) * 8;
		const v = new DataView(img.buffer, recOff + attrOff, totalLen);
		v.setUint32(0, type, true);
		v.setUint32(4, totalLen, true);
		img[recOff + attrOff + 8] = 0; // resident
		v.setUint32(16, data.length, true);
		v.setUint16(20, 24, true);
		img.set(data, recOff + attrOff + 24);
		return attrOff + totalLen;
	};

	// Record 3: $Volume with $VOLUME_NAME "NTFSVOL"
	const r3 = initMftRecord(3, 0x01);
	const volStr = 'NTFSVOL';
	const volBytes = new Uint8Array(volStr.length * 2);
	for (let i = 0; i < volStr.length; i++) new DataView(volBytes.buffer).setUint16(i * 2, volStr.charCodeAt(i), true);
	let a3 = writeResidentAttr(r3, 56, 0x60, volBytes);
	new DataView(img.buffer, r3 + a3, 4).setUint32(0, 0xffffffff, true);

	// Record 5: Root directory with $INDEX_ROOT referencing record 6 ("ntfs-hello.txt")
	const r5 = initMftRecord(5, 0x03);
	const fname = 'ntfs-hello.txt';
	const fnAttrLen = 66 + fname.length * 2;
	const entryLen = Math.ceil((16 + fnAttrLen) / 8) * 8;
	const indexRootData = new Uint8Array(32 + entryLen + 16);
	const irv = new DataView(indexRootData.buffer);
	irv.setUint32(16, 16, true); // first entry offset from index header (at +16) -> total 32
	// Index entry 0 -> MFT record 6
	const ev = new DataView(indexRootData.buffer, 32, entryLen);
	ev.setUint32(0, 6, true); // mftRecord = 6
	ev.setUint16(8, entryLen, true);
	ev.setUint16(10, fnAttrLen, true);
	indexRootData[32 + 16 + 64] = fname.length;
	indexRootData[32 + 16 + 65] = 3; // Win32+DOS namespace
	const fnv = new DataView(indexRootData.buffer, 32 + 16 + 66, fname.length * 2);
	for (let i = 0; i < fname.length; i++) fnv.setUint16(i * 2, fname.charCodeAt(i), true);
	// Last entry marker
	const lastV = new DataView(indexRootData.buffer, 32 + entryLen, 16);
	lastV.setUint16(8, 16, true);
	lastV.setUint32(12, 0x02, true);
	const a5 = writeResidentAttr(r5, 56, 0x90, indexRootData);
	new DataView(img.buffer, r5 + a5, 4).setUint32(0, 0xffffffff, true);

	// Record 6: File with resident $DATA
	const r6 = initMftRecord(6, 0x01);
	const a6 = writeResidentAttr(r6, 56, 0x80, enc.encode('Hello from NTFS MFT!'));
	new DataView(img.buffer, r6 + a6, 4).setUint32(0, 0xffffffff, true);

	return img;
}

test('disk parsers: MBR + FAT32 (LFN), GPT + ext4 (extents + symlink), exFAT, and NTFS', async () => {
	// 1. MBR + FAT32
	const fatImg = buildMbrFat32Image();
	const fatTable = await parsePartitionTable(new MemoryBlockDevice(fatImg));
	assert.equal(fatTable.scheme, 'mbr');
	assert.equal(fatTable.partitions.length, 1);
	const fatMounts = await mountDiskImage(fatImg, 'usb-fat32.img');
	assert.equal(fatMounts.length, 1);
	assert.equal(fatMounts[0].fsType, 'fat32');
	assert.equal(fatMounts[0].label, 'VIBEOSFAT');
	assert.deepEqual(await fatMounts[0].readdir('/'), ['hello-long-name.txt']);
	assert.equal(dec.decode(await fatMounts[0].readFile('/hello-long-name.txt')), 'FAT32 LFN content!');

	// 2. GPT + ext4
	const extImg = buildGptExt4Image();
	const gptTable = await parsePartitionTable(new MemoryBlockDevice(extImg));
	assert.equal(gptTable.scheme, 'gpt');
	assert.equal(gptTable.partitions.length, 1);
	assert.equal(gptTable.partitions[0].name, 'LinuxRoot');
	const extMounts = await mountDiskImage(extImg, 'linux.img');
	assert.equal(extMounts.length, 1);
	assert.equal(extMounts[0].fsType, 'ext4');
	assert.equal(extMounts[0].label, 'EXT4DISK');
	assert.deepEqual(await extMounts[0].readdir('/'), ['greeting.txt', 'link.txt']);
	assert.equal(dec.decode(await extMounts[0].readFile('/greeting.txt')), 'Hello from ext4 extents!');
	// Verify fast symlink readlink directly
	const extSlice = new MemoryBlockDevice(
		extImg.subarray(gptTable.partitions[0].offsetBytes, gptTable.partitions[0].offsetBytes + gptTable.partitions[0].sizeBytes)
	);
	const extFs = await Ext4Filesystem.open(extSlice);
	assert.equal(await extFs.readlink('/link.txt'), 'greeting.txt');

	// 3. exFAT
	const exfatImg = buildExfatImage();
	const exfatMounts = await mountDiskImage(exfatImg, 'sdcard.img');
	assert.equal(exfatMounts.length, 1);
	assert.equal(exfatMounts[0].fsType, 'exfat');
	assert.equal(exfatMounts[0].label, 'EXFATVOL');
	assert.deepEqual(await exfatMounts[0].readdir('/'), ['exfat-test.txt']);
	assert.equal(dec.decode(await exfatMounts[0].readFile('/exfat-test.txt')), 'Hello from exFAT!');

	// 4. NTFS
	const ntfsImg = buildNtfsImage();
	const ntfsMounts = await mountDiskImage(ntfsImg, 'windows.img');
	assert.equal(ntfsMounts.length, 1);
	assert.equal(ntfsMounts[0].fsType, 'ntfs');
	assert.equal(ntfsMounts[0].label, 'NTFSVOL');
	assert.deepEqual(await ntfsMounts[0].readdir('/'), ['ntfs-hello.txt']);
	assert.equal(dec.decode(await ntfsMounts[0].readFile('/ntfs-hello.txt')), 'Hello from NTFS MFT!');
});
