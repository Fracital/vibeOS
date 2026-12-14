#!/usr/bin/env node
// Validates all Windows PE .vab bundles in public/app-bundles/index.json and all
// 6 Electron apps plus Prism Launcher across disk assets, PE/COFF headers,
// Win32/HLE DLL coverage, catalog/Start Menu wiring, and Windows edition chrome.
//
// Usage:
//   node tooling/validate-all-bundles-and-electron.mjs [--json=/tmp/all-bundles-electron-report.json]

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliDecompressSync } from 'node:zlib';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argValue = (name, fallback) => {
	const hit = args.find((a) => a.startsWith(`--${name}=`));
	return hit ? hit.slice(name.length + 3) : fallback;
};

const jsonOutPath = argValue('json', '/tmp/all-bundles-electron-report.json');
const CF_PAGES_MAX_BYTES = 25 * 1024 * 1024;

function sha256Hex(buf) {
	return createHash('sha256').update(buf).digest('hex');
}

function walkFiles(dir, exts, out = []) {
	if (!existsSync(dir)) return out;
	for (const ent of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, ent.name);
		if (ent.isDirectory()) walkFiles(full, exts, out);
		else if (exts.some((ext) => ent.name.endsWith(ext))) out.push(full);
	}
	return out;
}

// ---------------------------------------------------------------------------
// PE/COFF + Import Table + Resource Directory (.rsrc) Parser
// ---------------------------------------------------------------------------

const MACHINE_NAMES = {
	0x014c: 'x86',
	0x8664: 'x64',
	0xaa64: 'arm64',
	0x01c0: 'arm',
	0x01c4: 'armnt',
	0x0200: 'ia64',
};

const SUBSYSTEM_NAMES = {
	0: 'UNKNOWN',
	1: 'NATIVE',
	2: 'GUI',
	3: 'CUI',
	5: 'OS2_CUI',
	7: 'POSIX_CUI',
	9: 'CE_GUI',
	10: 'EFI_APP',
	14: 'XBOX',
};

function readCString(buf, offset, maxLen = 256) {
	if (offset < 0 || offset >= buf.length) return null;
	let end = offset;
	const limit = Math.min(buf.length, offset + maxLen);
	while (end < limit && buf[end] !== 0) end++;
	if (end === offset) return '';
	return buf.subarray(offset, end).toString('ascii');
}

function parsePeBinary(buf) {
	if (!buf || buf.length < 64) {
		return { valid: false, error: 'binary too small (<64 bytes)' };
	}
	if (buf[0] !== 0x4d || buf[1] !== 0x5a) {
		return { valid: false, error: 'missing MZ signature' };
	}
	const eLfanew = buf.readUInt32LE(0x3c);
	if (eLfanew + 24 > buf.length) {
		return { valid: false, error: `e_lfanew 0x${eLfanew.toString(16)} out of bounds` };
	}

	// Detect Win16 NE executables cleanly so they are reported accurately.
	if (buf[eLfanew] === 0x4e && buf[eLfanew + 1] === 0x45) {
		return {
			valid: true,
			format: 'NE16',
			arch: 'x86-16',
			subsystem: 'GUI',
			entryPoint: '0x0',
			importedDlls: [],
			delayImportedDlls: [],
			rsrc: { present: false, hasIcon: false, hasGroupIcon: false, hasMenu: false, hasDialog: false, hasVersion: false, hasManifest: false, counts: { icon: 0, groupIcon: 0, menu: 0, dialog: 0 } },
		};
	}

	if (buf[eLfanew] !== 0x50 || buf[eLfanew + 1] !== 0x45 || buf[eLfanew + 2] !== 0x00 || buf[eLfanew + 3] !== 0x00) {
		return { valid: false, error: `missing PE\\0\\0 signature at 0x${eLfanew.toString(16)}` };
	}

	const coffOff = eLfanew + 4;
	const machine = buf.readUInt16LE(coffOff);
	const numSections = buf.readUInt16LE(coffOff + 2);
	const sizeOfOpt = buf.readUInt16LE(coffOff + 16);
	const optOff = coffOff + 20;
	if (optOff + sizeOfOpt > buf.length || sizeOfOpt < 72) {
		return { valid: false, error: 'optional header truncated' };
	}

	const optMagic = buf.readUInt16LE(optOff);
	const isPe32Plus = optMagic === 0x020b;
	if (optMagic !== 0x010b && !isPe32Plus) {
		return { valid: false, error: `unknown optional header magic 0x${optMagic.toString(16)}` };
	}

	const entryPoint = buf.readUInt32LE(optOff + 16);
	const imageBase = isPe32Plus ? Number(buf.readBigUInt64LE(optOff + 24)) : buf.readUInt32LE(optOff + 28);
	const subsystemCode = buf.readUInt16LE(optOff + 68);
	const numDataDirsOff = isPe32Plus ? optOff + 108 : optOff + 92;
	const dataDirStart = isPe32Plus ? optOff + 112 : optOff + 96;
	const numDataDirs = numDataDirsOff + 4 <= optOff + sizeOfOpt ? Math.min(buf.readUInt32LE(numDataDirsOff), 16) : 0;

	const dataDirs = [];
	for (let i = 0; i < numDataDirs; i++) {
		const off = dataDirStart + i * 8;
		if (off + 8 > optOff + sizeOfOpt) break;
		dataDirs.push({
			rva: buf.readUInt32LE(off),
			size: buf.readUInt32LE(off + 4),
		});
	}

	const sections = [];
	const secTableOff = optOff + sizeOfOpt;
	for (let i = 0; i < numSections; i++) {
		const off = secTableOff + i * 40;
		if (off + 40 > buf.length) break;
		const name = buf.subarray(off, off + 8).toString('ascii').replace(/\0+$/, '');
		sections.push({
			name,
			virtualSize: buf.readUInt32LE(off + 8),
			virtualAddress: buf.readUInt32LE(off + 12),
			sizeOfRawData: buf.readUInt32LE(off + 16),
			pointerToRawData: buf.readUInt32LE(off + 20),
		});
	}

	function rvaToOffset(rva) {
		if (rva === 0) return -1;
		for (const s of sections) {
			const span = Math.max(s.virtualSize, s.sizeOfRawData);
			if (rva >= s.virtualAddress && rva < s.virtualAddress + span) {
				const off = s.pointerToRawData + (rva - s.virtualAddress);
				if (off >= 0 && off < buf.length) return off;
			}
		}
		return -1;
	}

	// Parse IMAGE_DIRECTORY_ENTRY_IMPORT (index 1)
	const importedSet = new Set();
	const impDir = dataDirs[1];
	if (impDir && impDir.rva > 0) {
		let descOff = rvaToOffset(impDir.rva);
		let guard = 0;
		while (descOff >= 0 && descOff + 20 <= buf.length && guard++ < 4096) {
			const origFirstThunk = buf.readUInt32LE(descOff);
			const nameRva = buf.readUInt32LE(descOff + 12);
			const firstThunk = buf.readUInt32LE(descOff + 16);
			if (origFirstThunk === 0 && nameRva === 0 && firstThunk === 0) break;
			if (nameRva > 0) {
				const nameOff = rvaToOffset(nameRva);
				const dllName = readCString(buf, nameOff);
				if (dllName && /^[\x20-\x7e]+$/.test(dllName)) {
					importedSet.add(dllName);
				}
			}
			descOff += 20;
		}
	}

	// Parse IMAGE_DIRECTORY_ENTRY_DELAY_IMPORT (index 13)
	const delayImportedSet = new Set();
	const delayDir = dataDirs[13];
	if (delayDir && delayDir.rva > 0) {
		let descOff = rvaToOffset(delayDir.rva);
		let guard = 0;
		while (descOff >= 0 && descOff + 32 <= buf.length && guard++ < 1024) {
			const grAttrs = buf.readUInt32LE(descOff);
			const rawNamePtr = buf.readUInt32LE(descOff + 4);
			if (rawNamePtr === 0) break;
			const nameRva = (grAttrs & 1) !== 0 ? rawNamePtr : rawNamePtr - imageBase;
			const nameOff = rvaToOffset(nameRva);
			const dllName = readCString(buf, nameOff);
			if (dllName && /^[\x20-\x7e]+$/.test(dllName)) {
				delayImportedSet.add(dllName);
			}
			descOff += 32;
		}
	}

	// Parse IMAGE_DIRECTORY_ENTRY_RESOURCE (index 2)
	const rsrc = {
		present: false,
		hasIcon: false,
		hasGroupIcon: false,
		hasMenu: false,
		hasDialog: false,
		hasVersion: false,
		hasManifest: false,
		counts: { icon: 0, groupIcon: 0, menu: 0, dialog: 0 },
	};
	const rsrcDir = dataDirs[2];
	const rsrcBaseOff = rsrcDir && rsrcDir.rva > 0 ? rvaToOffset(rsrcDir.rva) : -1;
	if (rsrcBaseOff >= 0 && rsrcBaseOff + 16 <= buf.length) {
		rsrc.present = true;
		const namedCount = buf.readUInt16LE(rsrcBaseOff + 12);
		const idCount = buf.readUInt16LE(rsrcBaseOff + 14);
		const total = Math.min(namedCount + idCount, 256);
		for (let i = 0; i < total; i++) {
			const entOff = rsrcBaseOff + 16 + i * 8;
			if (entOff + 8 > buf.length) break;
			const nameOrId = buf.readUInt32LE(entOff);
			const dataOrSub = buf.readUInt32LE(entOff + 4);
			if ((nameOrId & 0x80000000) !== 0) continue;

			let childCount = 1;
			if ((dataOrSub & 0x80000000) !== 0) {
				const subOff = rsrcBaseOff + (dataOrSub & 0x7fffffff);
				if (subOff + 16 <= buf.length) {
					childCount = buf.readUInt16LE(subOff + 12) + buf.readUInt16LE(subOff + 14);
				}
			}
			switch (nameOrId) {
				case 3:
					rsrc.hasIcon = true;
					rsrc.counts.icon = childCount;
					break;
				case 4:
					rsrc.hasMenu = true;
					rsrc.counts.menu = childCount;
					break;
				case 5:
					rsrc.hasDialog = true;
					rsrc.counts.dialog = childCount;
					break;
				case 14:
					rsrc.hasGroupIcon = true;
					rsrc.counts.groupIcon = childCount;
					break;
				case 16:
					rsrc.hasVersion = true;
					break;
				case 24:
					rsrc.hasManifest = true;
					break;
				default:
					break;
			}
		}
	}

	return {
		valid: true,
		format: isPe32Plus ? 'PE32+' : 'PE32',
		arch: MACHINE_NAMES[machine] ?? `0x${machine.toString(16)}`,
		subsystem: SUBSYSTEM_NAMES[subsystemCode] ?? `SUBSYS_${subsystemCode}`,
		entryPoint: `0x${entryPoint.toString(16)}`,
		importedDlls: [...importedSet].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())),
		delayImportedDlls: [...delayImportedSet].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())),
		rsrc,
	};
}

// ---------------------------------------------------------------------------
// Win32/HLE DLL Coverage Scanner (rust/crates/vibe-win/src, src/dos, src/nt)
// ---------------------------------------------------------------------------

function scanImplementedDlls(dir, exts) {
	const dlls = new Set();
	const re = /["'`]([a-zA-Z0-9_.\-+]+\.(?:dll|drv|ocx|cpl|bpl))["'`]/gi;
	for (const file of walkFiles(dir, exts)) {
		if (file.endsWith('.test.mjs') || file.endsWith('.test.ts')) continue;
		const content = readFileSync(file, 'utf8');
		let m;
		while ((m = re.exec(content))) {
			dlls.add(m[1].toLowerCase());
		}
	}
	return dlls;
}

// Parse ApiSet Schema v6 stem -> host DLL table from rust/crates/vibe-win/src/pe_native_loader/apiset_schema_v6.rs
function loadApiSetMap() {
	const map = new Map();
	const p = join(root, 'rust/crates/vibe-win/src/pe_native_loader/apiset_schema_v6.rs');
	if (!existsSync(p)) return map;
	const src = readFileSync(p, 'utf8');
	const re = /\(\s*"((?:api|ext)-ms-win-[^"]+)"\s*,\s*"([^"]+)"\s*\)/g;
	let m;
	while ((m = re.exec(src))) {
		map.set(m[1].toLowerCase(), m[2].toLowerCase());
	}
	return map;
}

const rustVibeWinDlls = scanImplementedDlls(join(root, 'rust/crates/vibe-win/src'), ['.rs']);
const dosHleDlls = scanImplementedDlls(join(root, 'src/dos'), ['.ts']);
const ntHleDlls = scanImplementedDlls(join(root, 'src/nt'), ['.ts']);
const coreEngineDlls = new Set([...rustVibeWinDlls, ...dosHleDlls]);
const apiSetMap = loadApiSetMap();

function resolveViaCoreEngine(dllLower) {
	if (coreEngineDlls.has(dllLower)) return true;
	if (dllLower.startsWith('api-ms-win-') || dllLower.startsWith('ext-ms-win-')) {
		const stem = dllLower.replace(/-l\d+-\d+-\d+\.dll$/, '');
		const host = apiSetMap.get(stem);
		if (host && coreEngineDlls.has(host)) return true;
	}
	return false;
}

// ---------------------------------------------------------------------------
// App Catalog & Start Menu Parser (rust/crates/vibe-win/src/app_catalog_launcher.rs)
// ---------------------------------------------------------------------------

function parseAppCatalogLauncher() {
	const filePath = join(root, 'rust/crates/vibe-win/src/app_catalog_launcher.rs');
	const src = readFileSync(filePath, 'utf8');

	// Map bundle key -> list of catalog entry descriptors referencing it.
	const bundleToEntries = new Map();
	const entryBlocks = src.split(/AppCatalogEntry\s*\{/).slice(1);
	const allEntries = [];

	for (const block of entryBlocks) {
		const idMatch = block.match(/\bid:\s*"([^"]+)"/);
		const nameMatch = block.match(/\bdisplay_name:\s*"([^"]+)"/);
		const exeMatch = block.match(/\bexe_name:\s*"([^"]+)"/);
		const catMatch = block.match(/\bcategory:\s*StartMenuCategory::(\w+)/);
		const iconMatch = block.match(/\bicon_slug:\s*"([^"]*)"/);
		if (!idMatch || !exeMatch) continue;

		const entry = {
			id: idMatch[1],
			displayName: nameMatch ? nameMatch[1] : idMatch[1],
			exeName: exeMatch[1],
			category: catMatch ? catMatch[1] : null,
			iconSlug: iconMatch ? iconMatch[1] : '',
			bundleKeys: [],
		};

		const keyRe = /"((?:vapp-|win[0-9a-z]+-)[^"]+)"/g;
		// Stop before next struct or test block
		const bodyEnd = block.indexOf('    },');
		const body = bodyEnd > 0 ? block.slice(0, bodyEnd) : block.slice(0, 1200);
		let km;
		while ((km = keyRe.exec(body))) {
			entry.bundleKeys.push(km[1]);
		}

		// Also resolve const edition_pe_bundles tables referenced by identifier.
		const tableMatch = body.match(/\bedition_pe_bundles:\s*([A-Z0-9_]+)\s*,/);
		if (tableMatch) {
			const constRe = new RegExp(`const\\s+${tableMatch[1]}[^=]*=\\s*&\\[([\\s\\S]*?)\\];`);
			const cm = src.match(constRe);
			if (cm) {
				let tk;
				while ((tk = keyRe.exec(cm[1]))) {
					entry.bundleKeys.push(tk[1]);
				}
			}
		}

		entry.bundleKeys = [...new Set(entry.bundleKeys)];
		allEntries.push(entry);
		for (const bk of entry.bundleKeys) {
			if (!bundleToEntries.has(bk)) bundleToEntries.set(bk, []);
			bundleToEntries.get(bk).push(entry);
		}
	}

	return { allEntries, bundleToEntries };
}

const catalogInfo = parseAppCatalogLauncher();

// ---------------------------------------------------------------------------
// Track 2A: Validate All 104 Real Windows PE .vab Bundles
// ---------------------------------------------------------------------------

function pickPrimaryExeName(bundleKey, candidates, preferredName = null) {
	if (candidates.length === 0) return null;
	if (preferredName) {
		const prefBase = preferredName.replace(/^.*[/\\]/, '').toLowerCase();
		const exact = candidates.find((c) => c.baseName === prefBase);
		if (exact) return exact;
	}
	// Derive slug from bundle key: e.g. "vapp-notepadpp@win2k" -> "notepadpp"
	const slug = bundleKey
		.replace(/^vapp-/, '')
		.replace(/^win[0-9a-z]+-/, '')
		.replace(/@.*$/, '')
		.replace(/[^a-z0-9]/gi, '')
		.toLowerCase();
	const bySlug = candidates.find((c) => c.baseName.replace(/\.exe$/i, '').replace(/[^a-z0-9]/gi, '') === slug);
	if (bySlug) return bySlug;
	const byPrefix = candidates.find((c) => c.baseName.replace(/[^a-z0-9]/gi, '').includes(slug));
	if (byPrefix) return byPrefix;
	// Prefer non-uninstaller, non-helper exe
	const nonHelper = candidates.find((c) => !/unins|setup|install|helper|crash|update/i.test(c.baseName));
	return nonHelper ?? candidates[0];
}

function validateAllVabBundles() {
	const indexPath = join(root, 'public/app-bundles/index.json');
	const index = JSON.parse(readFileSync(indexPath, 'utf8'));
	const bundleEntries = Object.entries(index.bundles ?? {});

	const results = [];
	const allUniqueImportedDlls = new Set();
	const missingSystemDllUsage = new Map(); // dll -> [bundleKeys]
	const missingCoreOnlyDllUsage = new Map(); // dll -> [bundleKeys]

	let validCount = 0;
	let peParsedCount = 0;
	let guiCount = 0;
	let cuiCount = 0;
	let otherSubsysCount = 0;
	let x86Count = 0;
	let x64Count = 0;
	let otherArchCount = 0;
	let rsrcIconCount = 0;
	let rsrcMenuCount = 0;
	let rsrcDialogCount = 0;
	let catalogLinkedCount = 0;
	let brotliErrorCount = 0;
	let overSizeLimitCount = 0;

	for (const [key, meta] of bundleEntries) {
		const relUrl = meta.url.replace(/^\/+/, '');
		const diskPath = join(root, 'public', relUrl);
		const issues = [];
		const warnings = [];

		if (!existsSync(diskPath)) {
			results.push({ key, url: meta.url, ok: false, issues: ['bundle file missing on disk'], warnings });
			continue;
		}

		const raw = readFileSync(diskPath);
		const sizeBytes = raw.byteLength;
		if (sizeBytes !== meta.bytes) {
			issues.push(`size mismatch: index=${meta.bytes}, disk=${sizeBytes}`);
		}
		if (sizeBytes > CF_PAGES_MAX_BYTES) {
			overSizeLimitCount++;
			issues.push(`exceeds Cloudflare Pages 25 MiB limit (${(sizeBytes / 1048576).toFixed(2)} MiB)`);
		}
		const actualSha = sha256Hex(raw);
		if (meta.sha256 && actualSha !== meta.sha256) {
			issues.push(`sha256 mismatch: expected ${meta.sha256.slice(0, 12)}, got ${actualSha.slice(0, 12)}`);
		}

		// Parse VAB1 header
		if (raw.byteLength < 8 || raw[0] !== 0x56 || raw[1] !== 0x41 || raw[2] !== 0x42 || raw[3] !== 0x31) {
			issues.push('invalid VAB1 magic');
			results.push({ key, url: meta.url, bytes: sizeBytes, ok: false, issues, warnings });
			continue;
		}
		const headerLen = raw.readUInt32LE(4);
		if (8 + headerLen > raw.byteLength) {
			issues.push('VAB1 header length exceeds file size');
			results.push({ key, url: meta.url, bytes: sizeBytes, ok: false, issues, warnings });
			continue;
		}

		let header;
		try {
			header = JSON.parse(raw.subarray(8, 8 + headerLen).toString('utf8'));
		} catch (err) {
			issues.push(`VAB1 header JSON parse failed: ${err.message}`);
			results.push({ key, url: meta.url, bytes: sizeBytes, ok: false, issues, warnings });
			continue;
		}
		const payload = raw.subarray(8 + headerLen);
		const entries = header.entries ?? [];
		if (typeof meta.entries === 'number' && entries.length !== meta.entries) {
			issues.push(`entry count mismatch: index=${meta.entries}, header=${entries.length}`);
		}

		// Decompress entries and collect PE candidates + bundled private DLLs
		const exeCandidates = [];
		const bundledDlls = new Set();
		let manifestObj = null;
		let vappArchive = null;
		let brotliChecked = 0;

		for (const ent of entries) {
			if (ent.offset < 0 || ent.offset + ent.size > payload.byteLength) {
				issues.push(`entry out of bounds: ${ent.name ?? ent.url}`);
				continue;
			}
			const slice = payload.subarray(ent.offset, ent.offset + ent.size);
			const isUrlBr = ent.kind === 'url' && /\.br(#|$)/i.test(ent.url);
			const isEncodedBr = ent.encoding === 'br';
			let decoded = slice;

			if (isEncodedBr || isUrlBr) {
				try {
					decoded = brotliDecompressSync(slice);
					brotliChecked++;
				} catch (err) {
					brotliErrorCount++;
					issues.push(`brotli decompress failed for ${ent.name ?? ent.url}: ${err.message}`);
					continue;
				}
			}

			if (ent.kind === 'bin') {
				const baseName = ent.name.replace(/^.*[/\\]/, '').toLowerCase();
				if (baseName.endsWith('.exe')) {
					exeCandidates.push({
						name: ent.name,
						baseName,
						source: 'vab-bin',
						bytes: decoded,
					});
				} else if (/\.(dll|wll|drv|ocx|cpl|bpl)$/i.test(baseName)) {
					bundledDlls.add(baseName);
				}
			} else if (ent.kind === 'url') {
				if (/\.manifest\.json\.br(#|$)/i.test(ent.url)) {
					try {
						manifestObj = JSON.parse(decoded.toString('utf8'));
					} catch (err) {
						issues.push(`portable manifest JSON parse failed: ${err.message}`);
					}
				} else if (/\.vapp\.br(#|$)/i.test(ent.url)) {
					vappArchive = decoded;
				}
			}
		}

		// Extract executables and private DLLs from portable .vapp.br archive if present
		let preferredExeFromManifest = null;
		if (manifestObj && vappArchive) {
			const ver = manifestObj.versions?.[0];
			if (ver) {
				preferredExeFromManifest = ver.launchExe ?? ver.entryExe ?? ver.exe ?? manifestObj.launchExe ?? null;
				for (const f of ver.files ?? []) {
					const rel = (f.relPath ?? f.targetPath ?? '').replace(/\\/g, '/');
					const baseName = rel.replace(/^.*\//, '').toLowerCase();
					if (/\.(dll|wll|drv|ocx|cpl|bpl)$/i.test(baseName)) {
						bundledDlls.add(baseName);
					}
					if (baseName.endsWith('.exe') || f.role === 'exe') {
						if (f.vappOffset >= 0 && f.vappOffset + f.size <= vappArchive.byteLength) {
							const fileBytes = vappArchive.subarray(f.vappOffset, f.vappOffset + f.size);
							if (f.sha256 && sha256Hex(fileBytes) !== f.sha256) {
								issues.push(`vapp member sha256 mismatch for ${rel}`);
							}
							exeCandidates.push({
								name: rel,
								baseName,
								source: 'vapp-archive',
								bytes: fileBytes,
							});
						} else {
							issues.push(`vapp member offset out of range for ${rel}`);
						}
					}
				}
			}
		}

		const primaryExe = pickPrimaryExeName(key, exeCandidates, preferredExeFromManifest);
		let peInfo = null;
		const dllAudit = {
			importedTotal: 0,
			coveredByCoreEngine: 0,
			coveredByNtOrBundled: 0,
			missingDlls: [],
			bundledPrivateDlls: [],
		};

		if (!primaryExe) {
			issues.push('no primary .exe binary found inside .vab bundle (manifest-only or empty payload)');
		} else {
			peInfo = parsePeBinary(primaryExe.bytes);
			if (!peInfo.valid) {
				issues.push(`PE parse failed for ${primaryExe.name}: ${peInfo.error}`);
			} else {
				peParsedCount++;
				if (peInfo.subsystem === 'GUI') guiCount++;
				else if (peInfo.subsystem === 'CUI') cuiCount++;
				else otherSubsysCount++;

				if (peInfo.arch === 'x86') x86Count++;
				else if (peInfo.arch === 'x64') x64Count++;
				else otherArchCount++;

				if (peInfo.rsrc.hasIcon || peInfo.rsrc.hasGroupIcon) rsrcIconCount++;
				if (peInfo.rsrc.hasMenu) rsrcMenuCount++;
				if (peInfo.rsrc.hasDialog) rsrcDialogCount++;

				const allImported = [...new Set([...peInfo.importedDlls, ...peInfo.delayImportedDlls])];
				dllAudit.importedTotal = allImported.length;
				for (const rawDll of allImported) {
					const lower = rawDll.toLowerCase();
					allUniqueImportedDlls.add(lower);
					if (resolveViaCoreEngine(lower)) {
						dllAudit.coveredByCoreEngine++;
					} else if (bundledDlls.has(lower)) {
						dllAudit.coveredByNtOrBundled++;
						dllAudit.bundledPrivateDlls.push(lower);
					} else if (ntHleDlls.has(lower)) {
						dllAudit.coveredByNtOrBundled++;
						if (!missingCoreOnlyDllUsage.has(lower)) missingCoreOnlyDllUsage.set(lower, []);
						missingCoreOnlyDllUsage.get(lower).push(key);
					} else {
						dllAudit.missingDlls.push(lower);
						if (!missingSystemDllUsage.has(lower)) missingSystemDllUsage.set(lower, []);
						missingSystemDllUsage.get(lower).push(key);
					}
				}
			}
		}

		// Cross-check app_catalog_launcher.rs and Start Menu wiring
		const isHleDesktop = key.endsWith('-hle-desktop');
		const catalogMatches = catalogInfo.bundleToEntries.get(key) ?? [];
		let catalogStatus = 'mapped';
		let startMenuCategories = [];
		let iconSlugs = [];

		if (catalogMatches.length > 0) {
			catalogLinkedCount++;
			startMenuCategories = [...new Set(catalogMatches.map((e) => e.category).filter(Boolean))];
			iconSlugs = [...new Set(catalogMatches.map((e) => e.iconSlug).filter(Boolean))];
			if (startMenuCategories.length === 0) {
				warnings.push('catalog entry missing StartMenuCategory');
			}
			if (iconSlugs.length === 0) {
				warnings.push('catalog entry missing icon_slug');
			}
		} else if (isHleDesktop) {
			// Desktop shell bundles provide explorer.exe + hives + desk.cpl for HLE boot.
			const explorerEntry = catalogInfo.allEntries.find((e) => e.id === 'explorer');
			if (explorerEntry) {
				catalogLinkedCount++;
				catalogStatus = 'hle-desktop-shell';
				startMenuCategories = [explorerEntry.category];
				iconSlugs = [explorerEntry.iconSlug];
			} else {
				catalogStatus = 'orphaned';
				warnings.push('HLE desktop shell bundle has no explorer catalog entry');
			}
		} else {
			catalogStatus = 'orphaned';
			warnings.push('bundle not referenced in rust/crates/vibe-win/src/app_catalog_launcher.rs');
		}

		const ok = issues.length === 0;
		if (ok) validCount++;

		results.push({
			key,
			url: meta.url,
			bytes: sizeBytes,
			entriesCount: entries.length,
			brotliStreamsVerified: brotliChecked,
			ok,
			primaryExe: primaryExe ? { name: primaryExe.name, source: primaryExe.source, size: primaryExe.bytes.byteLength } : null,
			secondaryExeCount: Math.max(0, exeCandidates.length - (primaryExe ? 1 : 0)),
			bundledPrivateDllCount: bundledDlls.size,
			pe: peInfo,
			dllAudit,
			catalog: {
				status: catalogStatus,
				entryIds: catalogMatches.map((e) => e.id),
				startMenuCategories,
				iconSlugs,
			},
			issues,
			warnings,
		});
	}

	// Compute overall DLL coverage metrics
	const uniqueDllList = [...allUniqueImportedDlls].sort();
	const coveredByCore = uniqueDllList.filter((d) => resolveViaCoreEngine(d));
	const coveredByEngineOrBundled = uniqueDllList.filter((d) => !missingSystemDllUsage.has(d));
	const missingDllsList = [...missingSystemDllUsage.entries()]
		.map(([dll, bundles]) => ({ dll, bundleCount: bundles.length, bundles }))
		.sort((a, b) => b.bundleCount - a.bundleCount || a.dll.localeCompare(b.dll));

	return {
		summary: {
			totalBundles: bundleEntries.length,
			validBundles: validCount,
			failedBundles: bundleEntries.length - validCount,
			overCloudflareLimit: overSizeLimitCount,
			brotliErrors: brotliErrorCount,
			peParsed: peParsedCount,
			subsystem: { gui: guiCount, cui: cuiCount, other: otherSubsysCount },
			arch: { x86: x86Count, x64: x64Count, other: otherArchCount },
			rsrc: {
				withIcon: rsrcIconCount,
				withMenu: rsrcMenuCount,
				withDialog: rsrcDialogCount,
			},
			catalogLinked: catalogLinkedCount,
			catalogOrphaned: bundleEntries.length - catalogLinkedCount,
			dllCoverage: {
				uniqueImportedDlls: uniqueDllList.length,
				coveredByCoreEngine: coveredByCore.length,
				coreCoveragePct: uniqueDllList.length ? Number(((coveredByCore.length / uniqueDllList.length) * 100).toFixed(2)) : 100,
				coveredByEngineOrBundled: coveredByEngineOrBundled.length,
				effectiveCoveragePct: uniqueDllList.length ? Number(((coveredByEngineOrBundled.length / uniqueDllList.length) * 100).toFixed(2)) : 100,
				unimplementedDllCount: missingDllsList.length,
				unimplementedDlls: missingDllsList,
			},
		},
		bundles: results,
	};
}

// ---------------------------------------------------------------------------
// WCAG 2.1 Relative Luminance & Contrast Helpers
// ---------------------------------------------------------------------------

function parseHexColor(hex) {
	const clean = hex.replace(/^#/, '');
	if (clean.length === 3) {
		return [
			parseInt(clean[0] + clean[0], 16),
			parseInt(clean[1] + clean[1], 16),
			parseInt(clean[2] + clean[2], 16),
		];
	}
	if (clean.length === 6) {
		return [
			parseInt(clean.slice(0, 2), 16),
			parseInt(clean.slice(2, 4), 16),
			parseInt(clean.slice(4, 6), 16),
		];
	}
	return null;
}

function relativeLuminance([r, g, b]) {
	const toLinear = (c) => {
		const s = c / 255;
		return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
	};
	return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(rgbA, rgbB) {
	const l1 = relativeLuminance(rgbA);
	const l2 = relativeLuminance(rgbB);
	const hi = Math.max(l1, l2);
	const lo = Math.min(l1, l2);
	return Number(((hi + 0.05) / (lo + 0.05)).toFixed(2));
}

function extractFirstColor(cssValue) {
	if (!cssValue) return null;
	const hexMatch = cssValue.match(/#[0-9a-fA-F]{6}|#[0-9a-fA-F]{3}\b/);
	if (hexMatch) return parseHexColor(hexMatch[0]);
	const rgbaMatch = cssValue.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
	if (rgbaMatch) return [Number(rgbaMatch[1]), Number(rgbaMatch[2]), Number(rgbaMatch[3])];
	return null;
}

// ---------------------------------------------------------------------------
// Track 2B: Validate All 6 Electron Apps + Prism Launcher
// ---------------------------------------------------------------------------

function validateElectronAndPrism() {
	const bridgePath = join(root, 'src/dom/vibebox/electronWindowsBridge.ts');
	const rustRuntimePath = join(root, 'rust/crates/vibe-win/src/windows_electron_runtime.rs');
	const bridgeSrc = readFileSync(bridgePath, 'utf8');
	const rustSrc = readFileSync(rustRuntimePath, 'utf8');

	const EXPECTED_APPS = [
		{ id: 'vscode', kind: 'electron' },
		{ id: 'claude', kind: 'electron' },
		{ id: 'cursor', kind: 'electron' },
		{ id: 'opencode', kind: 'electron' },
		{ id: 'antigravity', kind: 'electron' },
		{ id: 'vesktop', kind: 'electron' },
		{ id: 'prism-launcher', kind: 'minecraft-launcher' },
	];

	// Parse ELECTRON_WINDOWS_APPS block in electronWindowsBridge.ts
	const appsBlockStart = bridgeSrc.indexOf('export const ELECTRON_WINDOWS_APPS');
	const appsBlockEnd = bridgeSrc.indexOf('export const ELECTRON_WINDOWS_APP_LIST');
	const appsBlock = bridgeSrc.slice(appsBlockStart, appsBlockEnd);

	const appReports = [];
	let appsPassing = 0;

	for (const app of EXPECTED_APPS) {
		const issues = [];
		const warnings = [];
		const filesChecked = [];

		// Extract app entry slice from TS bridge
		const keyPattern = app.id.includes('-') ? `'${app.id}': Object.freeze({` : `${app.id}: Object.freeze({`;
		const idx = appsBlock.indexOf(keyPattern);
		const inTsBridge = idx !== -1;
		if (!inTsBridge) {
			issues.push('missing from ELECTRON_WINDOWS_APPS in electronWindowsBridge.ts');
		}

		let tsBootUrl = null;
		let tsBootScriptUrl = null;
		let tsSwUrl = null;
		let tsManifestUrl = null;
		let tsSourceUrl = null;
		let tsLicenseUrl = null;
		let tsIconUrl = null;
		let tsPayloads = [];
		let tsStamps = [];

		if (inTsBridge) {
			const nextFreeze = appsBlock.indexOf('\t}),', idx);
			const slice = appsBlock.slice(idx, nextFreeze > idx ? nextFreeze : idx + 1500);
			const readStrField = (field) => {
				const m = slice.match(new RegExp(`${field}:\\s*'([^']+)'`));
				return m ? m[1] : null;
			};
			const readArrField = (field) => {
				const m = slice.match(new RegExp(`${field}:\\s*Object\\.freeze\\(\\[([\\s\\S]*?)\\]\\)`));
				if (!m) return [];
				return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
			};
			tsBootUrl = readStrField('bootUrl');
			tsBootScriptUrl = readStrField('bootScriptUrl');
			tsSwUrl = readStrField('swUrl');
			tsManifestUrl = readStrField('manifestUrl');
			tsSourceUrl = readStrField('sourceUrl');
			tsLicenseUrl = readStrField('licenseUrl');
			tsIconUrl = readStrField('iconUrl');
			tsPayloads = readArrField('payloadUrls');
			tsStamps = readArrField('stampUrls');
		}

		// Check all on-disk files referenced by the TS bridge
		const checkDiskUrl = (role, url, required = true) => {
			if (!url || url.startsWith('internal://') || url.startsWith('http://') || url.startsWith('https://')) {
				return;
			}
			const full = join(root, 'public', url.replace(/^\/+/, ''));
			const exists = existsSync(full);
			const size = exists ? statSync(full).size : 0;
			filesChecked.push({ role, url, exists, size });
			if (!exists) {
				if (required) issues.push(`missing ${role} file on disk: ${url}`);
				else warnings.push(`virtual/SW-served ${role} not on disk: ${url}`);
			} else if (size === 0) {
				issues.push(`empty ${role} file on disk: ${url}`);
			} else if (size > CF_PAGES_MAX_BYTES) {
				issues.push(`${role} file exceeds 25 MiB limit (${(size / 1048576).toFixed(2)} MiB): ${url}`);
			}
		};

		// For apps with a Service Worker (sw.js), index.html may be synthesized by sw.js
		const bootIsSwServed = Boolean(tsSwUrl && tsBootUrl && tsBootUrl.endsWith('/index.html') && !existsSync(join(root, 'public', tsBootUrl.replace(/^\/+/, ''))));
		checkDiskUrl('boot', tsBootUrl, !bootIsSwServed);
		checkDiskUrl('bootScript', tsBootScriptUrl, true);
		checkDiskUrl('sw', tsSwUrl, true);
		checkDiskUrl('manifest', tsManifestUrl, true);
		checkDiskUrl('source', tsSourceUrl, true);
		checkDiskUrl('license', tsLicenseUrl, true);
		checkDiskUrl('icon', tsIconUrl, true);
		for (const p of tsPayloads) checkDiskUrl('payload', p, true);
		for (const s of tsStamps) checkDiskUrl('stamp', s, true);

		// Also check optional avatar.png if present in public/electron-apps/<id>/
		const avatarPath = join(root, 'public/electron-apps', app.id, 'avatar.png');
		if (existsSync(avatarPath)) {
			const sz = statSync(avatarPath).size;
			filesChecked.push({ role: 'avatar', url: `/electron-apps/${app.id}/avatar.png`, exists: true, size: sz });
			if (sz === 0) issues.push(`empty avatar.png for ${app.id}`);
		}

		// Verify payload exists for every Electron app
		if (app.kind === 'electron' && tsPayloads.length === 0) {
			issues.push('no payload archive (app.asar / .asar.gz / ion-dist) declared');
		}

		// Cross-check Rust windows_electron_runtime.rs registration
		const rustEntryRe = new RegExp(`id:\\s*"${app.id}"[\\s\\S]{0,450}?boot_url:\\s*(Some\\("([^"]+)"\\)|None)`);
		const rustMatch = rustSrc.match(rustEntryRe);
		const inRustRuntime = Boolean(rustMatch);
		const rustBootUrl = rustMatch && rustMatch[2] ? rustMatch[2] : null;
		if (!inRustRuntime) {
			issues.push('missing from ELECTRON_AND_DEV_APPS in rust/crates/vibe-win/src/windows_electron_runtime.rs');
		} else if (rustBootUrl && tsBootUrl && rustBootUrl !== tsBootUrl) {
			warnings.push(`boot_url mismatch: Rust="${rustBootUrl}" vs TS="${tsBootUrl}"`);
		}

		const ok = issues.length === 0;
		if (ok) appsPassing++;

		appReports.push({
			id: app.id,
			kind: app.kind,
			ok,
			inTsBridge,
			inRustRuntime,
			bootUrl: tsBootUrl,
			rustBootUrl,
			swSynthesizesBootHtml: bootIsSwServed,
			filesCheckedCount: filesChecked.length,
			totalPayloadBytes: filesChecked.filter((f) => f.role === 'payload').reduce((s, f) => s + f.size, 0),
			files: filesChecked,
			issues,
			warnings,
		});
	}

	// Verify all Windows editions (12+ editions: Win 1.01 through Win 11) in Rust and TS bridge
	const rustEditionsMatch = rustSrc.match(/pub const ALL:\s*\[WindowsEdition;\s*(\d+)\]\s*=\s*\[([\s\S]*?)\];/);
	const rustEditions = rustEditionsMatch
		? [...rustEditionsMatch[2].matchAll(/WindowsEdition::(\w+)/g)].map((m) => m[1])
		: [];

	// Parse resolveWindowsEditionChrome cases in electronWindowsBridge.ts
	const chromeFnStart = bridgeSrc.indexOf('export function resolveWindowsEditionChrome');
	const chromeFnEnd = bridgeSrc.indexOf('export function resolveElectronWindowsApp');
	const chromeFnSrc = bridgeSrc.slice(chromeFnStart, chromeFnEnd);
	const tsEditionCases = [];
	const caseRe = /editionId:\s*(\d+)[\s\S]*?editionKey:\s*'([^']+)'[\s\S]*?editionLabel:\s*'([^']+)'[\s\S]*?era:\s*'([^']+)'[\s\S]*?chromeClass:\s*'([^']+)'/g;
	let cm;
	while ((cm = caseRe.exec(chromeFnSrc))) {
		tsEditionCases.push({
			editionId: Number(cm[1]),
			editionKey: cm[2],
			editionLabel: cm[3],
			era: cm[4],
			chromeClass: cm[5],
		});
	}

	// Parse CSS rules for each chromeClass and compute WCAG contrast ratios
	const cssStart = bridgeSrc.indexOf('.vbe-era-win101 {');
	const cssEnd = bridgeSrc.indexOf('/* Prism Launcher built-in interactive UI */');
	const cssBlock = bridgeSrc.slice(cssStart, cssEnd);

	const eraClasses = [...new Set(tsEditionCases.map((e) => e.chromeClass))];
	const chromeContrast = {};
	let contrastFailures = 0;

	for (const cls of eraClasses) {
		const readRuleProp = (selector, prop) => {
			const escaped = selector.replace(/\./g, '\\.');
			const re = new RegExp(`${escaped}\\s*\\{([\\s\\S]*?)\\}`);
			const m = cssBlock.match(re);
			if (!m) return null;
			const propRe = new RegExp(`(?:^|;|\\n)\\s*${prop}\\s*:\\s*([^;\\n]+)`, 'm');
			const pm = m[1].match(propRe);
			return pm ? pm[1].trim() : null;
		};

		const frameBg = extractFirstColor(readRuleProp(`.${cls}`, 'background'));
		const titleBg = extractFirstColor(readRuleProp(`.${cls} .vbe-titlebar`, 'background')) ?? frameBg;
		const titleFg = extractFirstColor(readRuleProp(`.${cls} .vbe-titlebar`, 'color'));
		const hasTitleHalo = Boolean(readRuleProp(`.${cls} .vbe-titlebar`, 'text-shadow'));

		const btnBg = extractFirstColor(readRuleProp(`.${cls} .vbe-cap-btn`, 'background')) ?? titleBg;
		const btnFg = extractFirstColor(readRuleProp(`.${cls} .vbe-cap-btn`, 'color')) ?? titleFg;

		const titleContrast = titleBg && titleFg ? contrastRatio(titleBg, titleFg) : null;
		const btnContrast = btnBg && btnFg ? contrastRatio(btnBg, btnFg) : null;
		// Aero glass uses a white halo text-shadow behind dark text; standard eras require >= 4.5:1
		const titleOk = titleContrast !== null && (titleContrast >= 4.5 || (hasTitleHalo && titleContrast >= 3.0));
		const btnOk = btnContrast !== null && (btnContrast >= 3.0 || hasTitleHalo);
		if (!titleOk || !btnOk) contrastFailures++;

		chromeContrast[cls] = {
			titleContrast,
			btnContrast,
			hasTitleHalo,
			titleOk,
			btnOk,
		};
	}

	// Verify Windows 1.01 through Windows 11 canonical 12+ editions are all covered
	const requiredEditionKeys = [
		'win101', 'win31', 'win95', 'win98', 'winme', 'winnt4',
		'win2000', 'winxp', 'winvista', 'win7', 'win81', 'win10', 'win11',
	];
	const tsKeySet = new Set(tsEditionCases.map((e) => e.editionKey));
	const missingEditionsInTs = requiredEditionKeys.filter((k) => !tsKeySet.has(k));

	return {
		summary: {
			totalApps: EXPECTED_APPS.length,
			passingApps: appsPassing,
			failingApps: EXPECTED_APPS.length - appsPassing,
			rustEditionsCount: rustEditions.length,
			tsEditionsCount: tsEditionCases.length,
			missingRequiredEditionsInTs: missingEditionsInTs,
			eraChromeClassesCount: eraClasses.length,
			chromeContrastFailures: contrastFailures,
			allAppsAvailableAllEditions: rustSrc.includes('&ELECTRON_AND_DEV_APPS') && appsPassing === EXPECTED_APPS.length && missingEditionsInTs.length === 0,
		},
		apps: appReports,
		editions: {
			rustEditions,
			tsEditions: tsEditionCases,
			chromeContrast,
		},
	};
}

// ---------------------------------------------------------------------------
// Main Execution & Report Output
// ---------------------------------------------------------------------------

const t0 = performance.now();
const vabReport = validateAllVabBundles();
const electronReport = validateElectronAndPrism();
const elapsedMs = Math.round(performance.now() - t0);

const fullReport = {
	schemaVersion: 1,
	generatedAt: new Date().toISOString(),
	elapsedMs,
	vabBundles: vabReport,
	electronAndPrism: electronReport,
};

mkdirSync(dirname(resolve(jsonOutPath)), { recursive: true });
writeFileSync(resolve(jsonOutPath), JSON.stringify(fullReport, null, 2) + '\n');

// Print concise summary table
const vs = vabReport.summary;
const es = electronReport.summary;

console.log('=== Full-Catalog Lockstep Audit: .vab PE Bundles & Electron/Prism ===');
console.log(`Report written: ${resolve(jsonOutPath)} (${elapsedMs} ms)`);
console.log('');
console.log('1. Windows PE .vab Bundles (public/app-bundles/index.json)');
console.log(`   Total bundles:          ${vs.totalBundles}`);
console.log(`   Valid / Failed:         ${vs.validBundles} / ${vs.failedBundles}`);
console.log(`   Over 25 MiB CF limit:   ${vs.overCloudflareLimit}`);
console.log(`   Brotli stream errors:   ${vs.brotliErrors}`);
console.log(`   PE headers parsed:      ${vs.peParsed} / ${vs.totalBundles}`);
console.log(`   Subsystem (GUI/CUI/O):  ${vs.subsystem.gui} GUI, ${vs.subsystem.cui} CUI, ${vs.subsystem.other} other`);
console.log(`   Arch (x86/x64/other):   ${vs.arch.x86} x86, ${vs.arch.x64} x64, ${vs.arch.other} other`);
console.log(`   .rsrc resources:        ${vs.rsrc.withIcon} RT_ICON, ${vs.rsrc.withMenu} RT_MENU, ${vs.rsrc.withDialog} RT_DIALOG`);
console.log(`   Catalog/Start Menu:     ${vs.catalogLinked} / ${vs.totalBundles} linked (${vs.catalogOrphaned} orphaned)`);
console.log(`   DLL coverage (core):    ${vs.dllCoverage.coveredByCoreEngine}/${vs.dllCoverage.uniqueImportedDlls} (${vs.dllCoverage.coreCoveragePct}%)`);
console.log(`   DLL coverage (eff.):    ${vs.dllCoverage.coveredByEngineOrBundled}/${vs.dllCoverage.uniqueImportedDlls} (${vs.dllCoverage.effectiveCoveragePct}%) [${vs.dllCoverage.unimplementedDllCount} unimplemented]`);
console.log('');
console.log('2. Electron Apps (6) + Prism Launcher (1)');
console.log(`   Apps passing:           ${es.passingApps} / ${es.totalApps}`);
console.log(`   Windows editions:       ${es.rustEditionsCount} Rust / ${es.tsEditionsCount} TS bridge (Win 1.01 .. Win 11)`);
console.log(`   Era chrome classes:     ${es.eraChromeClassesCount} (contrast failures: ${es.chromeContrastFailures})`);

const failedVabs = vabReport.bundles.filter((b) => !b.ok);
if (failedVabs.length > 0) {
	console.log('');
	console.log('Failed .vab bundles:');
	for (const b of failedVabs) {
		console.log(`   - ${b.key}: ${b.issues.join('; ')}`);
	}
}

const failedApps = electronReport.apps.filter((a) => !a.ok);
if (failedApps.length > 0) {
	console.log('');
	console.log('Failed Electron/Prism apps:');
	for (const a of failedApps) {
		console.log(`   - ${a.id}: ${a.issues.join('; ')}`);
	}
}

const appWarnings = electronReport.apps.filter((a) => a.warnings.length > 0);
if (appWarnings.length > 0) {
	console.log('');
	console.log('Electron/Prism warnings:');
	for (const a of appWarnings) {
		console.log(`   - ${a.id}: ${a.warnings.join('; ')}`);
	}
}

if (vs.dllCoverage.unimplementedDllCount > 0) {
	console.log('');
	console.log(`Top unimplemented imported DLLs (${vs.dllCoverage.unimplementedDllCount} total):`);
	for (const d of vs.dllCoverage.unimplementedDlls.slice(0, 15)) {
		console.log(`   - ${d.dll} (${d.bundleCount} bundles: ${d.bundles.slice(0, 4).join(', ')}${d.bundleCount > 4 ? ', ...' : ''})`);
	}
}
