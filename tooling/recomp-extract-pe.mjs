#!/usr/bin/env node
// Unpacks real Windows PE binaries from public/app-bundles/*.vab into /tmp/recomp-pe/
// and extracts exact PE32/PE32+ .rsrc tables (RT_DIALOG, RT_MENU, RT_STRING,
// RT_ACCELERATOR, and imports) to drive 1:1 per-(app, edition) Rust reassemblies.

import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const BUNDLES_DIR = join(process.cwd(), 'public', 'app-bundles');
const OUT_DIR = '/tmp/recomp-pe';
mkdirSync(OUT_DIR, { recursive: true });

function maybeDecompress(buf) {
	if (buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a) return buf; // MZ
	if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
		try {
			return gunzipSync(buf);
		} catch {
			// fall through
		}
	}
	try {
		const dec = brotliDecompressSync(buf);
		if (dec.length >= 2 && dec[0] === 0x4d && dec[1] === 0x5a) return dec;
	} catch {
		// not brotli
	}
	return buf;
}

function readUtf16Z(buf, off) {
	let end = off;
	while (end + 1 < buf.length && (buf[end] !== 0 || buf[end + 1] !== 0)) end += 2;
	return { text: buf.subarray(off, end).toString('utf16le'), next: end + 2 };
}

function readSzOrOrd(buf, off) {
	if (off + 2 > buf.length) return { value: '', next: buf.length };
	const first = buf.readUInt16LE(off);
	if (first === 0x0000) return { value: '', next: off + 2 };
	if (first === 0xffff) {
		const atom = off + 4 <= buf.length ? buf.readUInt16LE(off + 2) : 0;
		return { value: `#${atom}`, atom, next: off + 4 };
	}
	const r = readUtf16Z(buf, off);
	return { value: r.text, next: r.next };
}

function align4(n) {
	return (n + 3) & ~3;
}

const PREDEF_CLASS = {
	0x0080: 'BUTTON',
	0x0081: 'EDIT',
	0x0082: 'STATIC',
	0x0083: 'LISTBOX',
	0x0084: 'SCROLLBAR',
	0x0085: 'COMBOBOX',
};

function parseDialog(buf) {
	if (buf.length < 18) return null;
	const ver = buf.readUInt16LE(0);
	const sig = buf.readUInt16LE(2);
	const isEx = ver === 1 && sig === 0xffff;
	let off = 0;
	let style = 0;
	let exStyle = 0;
	let cdit = 0;
	let x = 0;
	let y = 0;
	let cx = 0;
	let cy = 0;
	if (isEx) {
		if (buf.length < 26) return null;
		exStyle = buf.readUInt32LE(8);
		style = buf.readUInt32LE(12);
		cdit = buf.readUInt16LE(16);
		x = buf.readInt16LE(18);
		y = buf.readInt16LE(20);
		cx = buf.readInt16LE(22);
		cy = buf.readInt16LE(24);
		off = 26;
	} else {
		style = buf.readUInt32LE(0);
		exStyle = buf.readUInt32LE(4);
		cdit = buf.readUInt16LE(8);
		x = buf.readInt16LE(10);
		y = buf.readInt16LE(12);
		cx = buf.readInt16LE(14);
		cy = buf.readInt16LE(16);
		off = 18;
	}
	const menu = readSzOrOrd(buf, off);
	off = menu.next;
	const cls = readSzOrOrd(buf, off);
	off = cls.next;
	const title = readUtf16Z(buf, off);
	off = title.next;
	let fontName = null;
	let fontSize = null;
	const DS_SETFONT = 0x40;
	const DS_SHELLFONT = 0x48;
	if ((style & DS_SETFONT) || (style & DS_SHELLFONT) === DS_SHELLFONT) {
		if (off + 2 <= buf.length) {
			fontSize = buf.readUInt16LE(off);
			off += 2;
			if (isEx) off += 4; // weight(2) + italic(1) + charset(1)
			const fn = readUtf16Z(buf, off);
			fontName = fn.text;
			off = fn.next;
		}
	}
	const controls = [];
	for (let i = 0; i < cdit; i++) {
		off = align4(off);
		if (isEx) {
			if (off + 24 > buf.length) break;
			const cExStyle = buf.readUInt32LE(off + 4);
			const cStyle = buf.readUInt32LE(off + 8);
			const cx0 = buf.readInt16LE(off + 12);
			const cy0 = buf.readInt16LE(off + 14);
			const cw = buf.readInt16LE(off + 16);
			const ch = buf.readInt16LE(off + 18);
			const cid = buf.readUInt32LE(off + 20);
			off += 24;
			const cCls = readSzOrOrd(buf, off);
			off = cCls.next;
			const cTxt = readSzOrOrd(buf, off);
			off = cTxt.next;
			const extra = off + 2 <= buf.length ? buf.readUInt16LE(off) : 0;
			off += 2 + extra;
			controls.push({
				id: cid,
				className: cCls.atom ? PREDEF_CLASS[cCls.atom] ?? cCls.value : cCls.value,
				text: cTxt.value,
				style: cStyle,
				exStyle: cExStyle,
				x: cx0,
				y: cy0,
				cx: cw,
				cy: ch,
			});
		} else {
			if (off + 18 > buf.length) break;
			const cStyle = buf.readUInt32LE(off);
			const cExStyle = buf.readUInt32LE(off + 4);
			const cx0 = buf.readInt16LE(off + 8);
			const cy0 = buf.readInt16LE(off + 10);
			const cw = buf.readInt16LE(off + 12);
			const ch = buf.readInt16LE(off + 14);
			const cid = buf.readUInt16LE(off + 16);
			off += 18;
			const cCls = readSzOrOrd(buf, off);
			off = cCls.next;
			const cTxt = readSzOrOrd(buf, off);
			off = cTxt.next;
			const extra = off + 2 <= buf.length ? buf.readUInt16LE(off) : 0;
			off += 2 + extra;
			controls.push({
				id: cid,
				className: cCls.atom ? PREDEF_CLASS[cCls.atom] ?? cCls.value : cCls.value,
				text: cTxt.value,
				style: cStyle,
				exStyle: cExStyle,
				x: cx0,
				y: cy0,
				cx: cw,
				cy: ch,
			});
		}
	}
	return { isEx, style, exStyle, x, y, cx, cy, title: title.text, fontName, fontSize, controls };
}

function parseMenu(buf) {
	if (buf.length < 4) return null;
	const version = buf.readUInt16LE(0);
	const headerSize = buf.readUInt16LE(2);
	if (version === 0) {
		let off = 4 + headerSize;
		function readList() {
			const items = [];
			while (off + 2 <= buf.length) {
				const flags = buf.readUInt16LE(off);
				off += 2;
				const isPopup = (flags & 0x0010) !== 0;
				const isEnd = (flags & 0x0080) !== 0;
				let id = 0;
				if (!isPopup) {
					if (off + 2 > buf.length) break;
					id = buf.readUInt16LE(off);
					off += 2;
				}
				const t = readUtf16Z(buf, off);
				off = t.next;
				const item = { id, flags, text: t.text };
				if (isPopup) item.children = readList();
				items.push(item);
				if (isEnd) break;
			}
			return items;
		}
		return { isEx: false, items: readList() };
	}
	if (version === 1) {
		let off = 4 + headerSize;
		function readExList() {
			const items = [];
			while (off + 14 <= buf.length) {
				off = align4(off);
				if (off + 14 > buf.length) break;
				const dwType = buf.readUInt32LE(off);
				const dwState = buf.readUInt32LE(off + 4);
				const uId = buf.readUInt32LE(off + 8);
				const bResInfo = buf.readUInt16LE(off + 12);
				off += 14;
				const t = readUtf16Z(buf, off);
				off = align4(t.next);
				const isPopup = (bResInfo & 0x01) !== 0;
				const isEnd = (bResInfo & 0x80) !== 0;
				const item = { id: uId, type: dwType, state: dwState, text: t.text };
				if (isPopup) {
					off += 4; // dwHelpId
					item.children = readExList();
				}
				items.push(item);
				if (isEnd) break;
			}
			return items;
		}
		return { isEx: true, items: readExList() };
	}
	return null;
}

function parseStrings(buf, blockId) {
	const out = {};
	let off = 0;
	for (let i = 0; i < 16 && off + 2 <= buf.length; i++) {
		const len = buf.readUInt16LE(off);
		off += 2;
		if (len > 0 && off + len * 2 <= buf.length) {
			const strId = (blockId - 1) * 16 + i;
			out[strId] = buf.subarray(off, off + len * 2).toString('utf16le');
		}
		off += len * 2;
	}
	return out;
}

function parseAccelerators(buf) {
	const out = [];
	for (let off = 0; off + 8 <= buf.length; off += 8) {
		const fVirt = buf.readUInt16LE(off);
		const key = buf.readUInt16LE(off + 2);
		const cmd = buf.readUInt16LE(off + 4);
		out.push({ fVirt, key, cmd });
		if (fVirt & 0x80) break;
	}
	return out;
}

function parsePe(buf) {
	if (buf.length < 0x40 || buf[0] !== 0x4d || buf[1] !== 0x5a) return null;
	const peOff = buf.readUInt32LE(0x3c);
	if (peOff + 24 > buf.length || buf.subarray(peOff, peOff + 4).toString('ascii') !== 'PE\0\0') return null;
	const machine = buf.readUInt16LE(peOff + 4);
	const numSections = buf.readUInt16LE(peOff + 6);
	const optSize = buf.readUInt16LE(peOff + 20);
	const optOff = peOff + 24;
	const optMagic = buf.readUInt16LE(optOff);
	const is64 = optMagic === 0x20b;
	const entryRva = buf.readUInt32LE(optOff + 16);
	const ddOff = optOff + (is64 ? 112 : 96);
	const importRva = buf.readUInt32LE(ddOff + 8);
	const rsrcRva = buf.readUInt32LE(ddOff + 16);
	const rsrcSize = buf.readUInt32LE(ddOff + 20);

	const sections = [];
	let secOff = optOff + optSize;
	for (let i = 0; i < numSections; i++, secOff += 40) {
		if (secOff + 40 > buf.length) break;
		const name = buf.subarray(secOff, secOff + 8).toString('ascii').replace(/\0+$/, '');
		const vSize = buf.readUInt32LE(secOff + 8);
		const vAddr = buf.readUInt32LE(secOff + 12);
		const rawSize = buf.readUInt32LE(secOff + 16);
		const rawPtr = buf.readUInt32LE(secOff + 20);
		sections.push({ name, vSize, vAddr, rawSize, rawPtr });
	}
	const rvaToOff = (rva) => {
		for (const s of sections) {
			const span = Math.max(s.vSize, s.rawSize);
			if (rva >= s.vAddr && rva < s.vAddr + span) {
				const off = s.rawPtr + (rva - s.vAddr);
				if (off < buf.length) return off;
			}
		}
		return -1;
	};

	// Parse imports
	const imports = {};
	if (importRva) {
		let ioff = rvaToOff(importRva);
		while (ioff >= 0 && ioff + 20 <= buf.length) {
			const origThunk = buf.readUInt32LE(ioff);
			const nameRva = buf.readUInt32LE(ioff + 12);
			const firstThunk = buf.readUInt32LE(ioff + 16);
			if (!origThunk && !nameRva && !firstThunk) break;
			const noff = rvaToOff(nameRva);
			let end = noff;
			while (end >= 0 && end < buf.length && buf[end] !== 0) end++;
			const dll = noff >= 0 ? buf.subarray(noff, end).toString('ascii') : '';
			const fns = [];
			let toff = rvaToOff(origThunk || firstThunk);
			const step = is64 ? 8 : 4;
			while (toff >= 0 && toff + step <= buf.length) {
				const val = is64 ? Number(buf.readBigUInt64LE(toff)) : buf.readUInt32LE(toff);
				if (!val) break;
				const ordBit = is64 ? false : (val & 0x80000000) !== 0;
				if (ordBit) {
					fns.push(`#${val & 0xffff}`);
				} else {
					const hoff = rvaToOff(val & 0x7fffffff);
					if (hoff >= 0 && hoff + 2 < buf.length) {
						let fend = hoff + 2;
						while (fend < buf.length && buf[fend] !== 0) fend++;
						fns.push(buf.subarray(hoff + 2, fend).toString('ascii'));
					}
				}
				toff += step;
			}
			if (dll) imports[dll] = fns;
			ioff += 20;
		}
	}

	// Parse .rsrc
	const dialogs = {};
	const menus = {};
	const strings = {};
	const accelerators = {};
	if (rsrcRva && rsrcSize) {
		const rsrcBase = rvaToOff(rsrcRva);
		if (rsrcBase >= 0) {
			const walkDir = (dirOff, depth, pathIds) => {
				if (dirOff < 0 || dirOff + 16 > buf.length) return;
				const nNamed = buf.readUInt16LE(dirOff + 12);
				const nId = buf.readUInt16LE(dirOff + 14);
				const total = nNamed + nId;
				let eOff = dirOff + 16;
				for (let i = 0; i < total; i++, eOff += 8) {
					if (eOff + 8 > buf.length) break;
					const nameOrId = buf.readUInt32LE(eOff);
					const dataOrSub = buf.readUInt32LE(eOff + 4);
					let key;
					if (nameOrId & 0x80000000) {
						const strOff = rsrcBase + (nameOrId & 0x7fffffff);
						if (strOff + 2 <= buf.length) {
							const len = buf.readUInt16LE(strOff);
							key = buf.subarray(strOff + 2, strOff + 2 + len * 2).toString('utf16le');
						} else {
							key = String(nameOrId);
						}
					} else {
						key = nameOrId;
					}
					if (dataOrSub & 0x80000000) {
						walkDir(rsrcBase + (dataOrSub & 0x7fffffff), depth + 1, [...pathIds, key]);
					} else {
						const deOff = rsrcBase + dataOrSub;
						if (deOff + 16 > buf.length) continue;
						const dRva = buf.readUInt32LE(deOff);
						const dSize = buf.readUInt32LE(deOff + 4);
						const dOff = rvaToOff(dRva);
						if (dOff < 0 || dOff + dSize > buf.length) continue;
						const slice = buf.subarray(dOff, dOff + dSize);
						const [rType, rId] = pathIds;
						if (rType === 5) {
							const d = parseDialog(slice);
							if (d) dialogs[String(rId)] = d;
						} else if (rType === 4) {
							const m = parseMenu(slice);
							if (m) menus[String(rId)] = m;
						} else if (rType === 6 && typeof rId === 'number') {
							Object.assign(strings, parseStrings(slice, rId));
						} else if (rType === 9) {
							accelerators[String(rId)] = parseAccelerators(slice);
						}
					}
				}
			};
			walkDir(rsrcBase, 0, []);
		}
	}

	return {
		arch: is64 ? 'x64' : 'x86',
		machine: `0x${machine.toString(16)}`,
		entryRva: `0x${entryRva.toString(16)}`,
		sectionCount: sections.length,
		importDllCount: Object.keys(imports).length,
		imports,
		dialogCount: Object.keys(dialogs).length,
		menuCount: Object.keys(menus).length,
		stringCount: Object.keys(strings).length,
		acceleratorCount: Object.keys(accelerators).length,
		dialogs,
		menus,
		strings,
		accelerators,
	};
}

const filter = process.argv[2] ? new RegExp(process.argv[2], 'i') : /^(win[0-9a-z]+-|vapp-(calc|notepad|mspaint|taskmgr|explorer|regedit|wordpad|cmd|internet-explorer))/i;
const files = readdirSync(BUNDLES_DIR).filter((f) => f.endsWith('.vab') && filter.test(f)).sort();

let extracted = 0;
for (const file of files) {
	const raw = readFileSync(join(BUNDLES_DIR, file));
	if (raw.subarray(0, 4).toString('ascii') !== 'VAB1') continue;
	const hdrLen = raw.readUInt32LE(4);
	const hdr = JSON.parse(raw.subarray(8, 8 + hdrLen).toString('utf8'));
	const dataStart = 8 + hdrLen;
	const slug = hdr.key.replace(/[^a-zA-Z0-9._-]+/g, '_');
	const bundleOut = join(OUT_DIR, slug);
	mkdirSync(bundleOut, { recursive: true });
	const peSummaries = [];
	for (const entry of hdr.entries) {
		const chunk = raw.subarray(dataStart + entry.offset, dataStart + entry.offset + entry.size);
		const payload = maybeDecompress(chunk);
		if (payload.length < 2 || payload[0] !== 0x4d || payload[1] !== 0x5a) continue;
		const urlOrName = entry.url || entry.path || entry.name || 'image.exe';
		const fname = basename(urlOrName).replace(/[^a-zA-Z0-9._-]+/g, '_') || 'image.exe';
		if (!fname.toLowerCase().endsWith('.exe')) continue;
		const exePath = join(bundleOut, fname);
		writeFileSync(exePath, payload);
		const info = parsePe(payload);
		if (info) {
			peSummaries.push({ file: fname, exePath, bytes: payload.length, ...info });
			extracted++;
		}
	}
	if (peSummaries.length > 0) {
		const outJson = join(OUT_DIR, `${slug}.rsrc.json`);
		writeFileSync(outJson, JSON.stringify({ key: hdr.key, bundle: file, executables: peSummaries }, null, 2));
		const main = peSummaries[0];
		console.log(
			`${slug.padEnd(28)} ${main.file.padEnd(16)} ${main.arch} dlgs=${String(main.dialogCount).padStart(2)} menus=${String(main.menuCount).padStart(2)} strs=${String(main.stringCount).padStart(3)} accels=${main.acceleratorCount} dlls=${main.importDllCount}`
		);
	}
}
console.log(`\nExtracted ${extracted} real Windows PE executables + .rsrc dumps into ${OUT_DIR}`);
