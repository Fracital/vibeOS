import fs from 'node:fs';
import path from 'node:path';

const SRC_ROOT = '/home/dev/src/MS-DOS/v4.0/src';
const OUT_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), 'out/overlay');

function stripCtrlZ(buf) {
	const idx = buf.indexOf(0x1a);
	return idx >= 0 ? buf.subarray(0, idx) : buf;
}

function patchOverlayText(relPath, text) {
	const norm = relPath.replace(/\\/g, '/').toUpperCase();
	if (norm === 'CMD/FC/TTYPES.H') {
		return text.replace(/,\s*\)/g, ', ...)');
	}
	if (norm === 'CMD/FC/FC.C') {
		return text.replace(/byte\s+\*v\[\];/, 'char *v[];');
	}
	if (norm === 'INC/KSTRING.C') {
		return text.replace(/\(char far \*\)lbtbl_ptr\s*=\s*\(char far \*\)default_tab/, 'lbtbl_ptr = (long)default_tab');
	}
	if (norm === 'MEMM/EMM/EMM40.C') {
		return text.replace(
			'copyout(((struct mappable_page far *)u_ptr)++,',
			'copyout((struct mappable_page far *)u_ptr,'
		).replace(
			'&phys_page_tbl[i],',
			'&phys_page_tbl[i],'
		);
	}
	if (norm === 'CMD/BACKUP/BACKUP.C') {
		return text
			.replace('foo = com_strrchr(src_drive_path,BACKSLASH);', 'foo = (char *)com_strrchr(src_drive_path,BACKSLASH);')
			.replace('if ((foo - src_drive_path) > 2)', 'if ((foo - (char *)src_drive_path) > 2)');
	}
	if (norm === 'CMD/MEM/MEM.C') {
		return text
			.replace(/^int\s+printf\(\);/gm, '/* printf from stdio.h */')
			.replace(/^int\s+sprintf\(\);/gm, '/* sprintf from stdio.h */')
			.replace(/^int\s+sscanf\(\);/gm, '/* sscanf from stdio.h */');
	}
	if (norm === 'CMD/RESTORE/WRWDEFS.H') {
		return text
			.replace(/^\s*(?:extern\s+)?int\s+sprintf\s*\([^;]*;/gm, '/* sprintf from stdio.h */')
			.replace(/^\s*(?:extern\s+)?int\s+printf\s*\([^;]*;/gm, '/* printf from stdio.h */')
			.replace(/^\s*void\s+sprintf\s*\([^;]*;/gm, '/* sprintf from stdio.h */')
			.replace(/^\s*void\s+printf\s*\([^;]*;/gm, '/* printf from stdio.h */');
	}
	if (norm === 'CMD/REPLACE/REPLACE.C') {
		return text
			.replace(/^\s*unsigned\s+char\s+\*com_strchr\s*\([^;]*;/gm, '/* com_strchr from comsub.h */')
			.replace(/^\s*char\s+\*com_strchr\s*\([^;]*;/gm, '/* com_strchr from comsub.h */')
			.replace(/^\s*unsigned\s+char\s+\*com_strrchr\s*\([^;]*;/gm, '/* com_strrchr from comsub.h */')
			.replace(/^\s*char\s+\*com_strrchr\s*\([^;]*;/gm, '/* com_strrchr from comsub.h */');
	}
	if (norm === 'CMD/ATTRIB/ATTRIB.H') {
		/* On wasm32, pointers are 32-bit; keep struct initializer slots pointer-sized. */
		return text.replace(/#define\s+WORD\s+unsigned\s+short/i, '#define WORD unsigned int');
	}
	return text;
}

function walkCopy(srcDir, dstDir, relBase = '') {
	fs.mkdirSync(dstDir, { recursive: true });
	for (const ent of fs.readdirSync(srcDir, { withFileTypes: true })) {
		const sp = path.join(srcDir, ent.name);
		const dp = path.join(dstDir, ent.name);
		const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
		if (ent.isDirectory()) {
			walkCopy(sp, dp, rel);
			const lowerDir = path.join(dstDir, ent.name.toLowerCase());
			if (lowerDir !== dp && !fs.existsSync(lowerDir)) {
				fs.symlinkSync(ent.name, lowerDir);
			}
			continue;
		}
		if (!/\.(c|h|msg|inc)$/i.test(ent.name)) continue;
		const raw = fs.readFileSync(sp);
		const clean = stripCtrlZ(raw);
		const text = clean.toString('latin1');
		const patched = patchOverlayText(rel, text);
		fs.writeFileSync(dp, Buffer.from(patched, 'latin1'));
		const lowerName = ent.name.toLowerCase();
		const lowerPath = path.join(dstDir, lowerName);
		if (lowerPath !== dp && !fs.existsSync(lowerPath)) {
			fs.symlinkSync(ent.name, lowerPath);
		}
	}
}

fs.rmSync(OUT_ROOT, { recursive: true, force: true });
walkCopy(path.join(SRC_ROOT, 'H'), path.join(OUT_ROOT, 'H'), 'H');
walkCopy(path.join(SRC_ROOT, 'INC'), path.join(OUT_ROOT, 'INC'), 'INC');
walkCopy(path.join(SRC_ROOT, 'CMD'), path.join(OUT_ROOT, 'CMD'), 'CMD');
walkCopy(path.join(SRC_ROOT, 'MEMM'), path.join(OUT_ROOT, 'MEMM'), 'MEMM');
walkCopy(path.join(SRC_ROOT, 'DEV/SMARTDRV'), path.join(OUT_ROOT, 'DEV/SMARTDRV'), 'DEV/SMARTDRV');
walkCopy(path.join(SRC_ROOT, 'SELECT'), path.join(OUT_ROOT, 'SELECT'), 'SELECT');

console.log(`[msdos-wasm] staged read-only overlay at ${OUT_ROOT}`);
