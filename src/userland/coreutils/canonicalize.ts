// GNU coreutils 9.7, lib/canonicalize.c (GPL-3.0-or-later).
// Copyright (C) 1996-2025 Free Software Foundation, Inc.
// POSIX path branch; JS strings replace scratch buffers and allocation.
// Windows prefixes, C allocation failures and libc fallback wrappers are not used.

export const CAN_EXISTING = 0;
export const CAN_ALL_BUT_LAST = 1;
export const CAN_MISSING = 2;
export const CAN_MODE_MASK = 3;
export const CAN_NOLINKS = 4;

export interface CanonicalFs {
	cwd: string;
	stat(path: string): Promise<{ isDirectory: boolean; dev?: number; ino?: number }>;
	readlink(path: string): Promise<string>;
}
export const errno = (code: string): Error => Object.assign(new Error(code), { code });
export const errorCode = (error: unknown): string => {
	const e = error as { code?: string; message?: string };
	return e?.code ?? /^(E[A-Z]+)\b/.exec(e?.message ?? '')?.[1] ?? 'EIO';
};

async function file_accessible(fs: CanonicalFs, file: string): Promise<void> {
	await fs.stat(file);
}

function suffix_requires_dir_check(end: string): boolean {
	while (end.startsWith('/')) {
		end = end.replace(/^\/+/, '');
		if (!end) return true;
		if (!end.startsWith('.')) return false;
		end = end.slice(1);
		if (!end || (end.startsWith('.') && (end.length === 1 || end[1] === '/'))) return true;
	}
	return false;
}

async function dir_check(fs: CanonicalFs, dir: string): Promise<void> {
	if (!(await fs.stat(dir)).isDirectory) throw errno('ENOTDIR');
}

export async function canonicalize_file_name(fs: CanonicalFs, name: string): Promise<string> {
	return canonicalize_filename_mode(fs, name, CAN_EXISTING);
}

function multiple_bits_set(i: number): boolean {
	return (i & (i - 1)) !== 0;
}

function seen_triple(ht: Set<string>, filename: string, st: { dev?: number; ino?: number }, parent: string): boolean {
	const key = JSON.stringify([filename, st.dev ?? parent, st.ino ?? parent]);
	if (ht.has(key)) return true;
	ht.add(key);
	return false;
}

async function canonicalize_filename_mode_stk(fs: CanonicalFs, name: string, can_mode: number): Promise<string> {
	const ht = new Set<string>();
	const logical = (can_mode & CAN_NOLINKS) !== 0;
	let num_links = 0;
	const can_exist = can_mode & CAN_MODE_MASK;
	if (multiple_bits_set(can_exist)) throw errno('EINVAL');
	if (name == null) throw errno('EINVAL');
	if (!name) throw errno('ENOENT');
	let rname = name.startsWith('/') ? [] : fs.cwd.split('/').filter(Boolean);
	let start = name;
	for (; start;) {
		start = start.replace(/^\/+/, '');
		const slash = start.indexOf('/');
		const component = slash < 0 ? start : start.slice(0, slash);
		let end = slash < 0 ? '' : start.slice(slash);
		if (!component) break;
		if (component === '.') { start = end; continue; }
		if (component === '..') { rname.pop(); start = end; continue; }
		rname.push(component);
		const path = '/' + rname.join('/');
		let link: string | undefined;
		let code = 'EINVAL';
		if (!logical) {
			try { link = await fs.readlink(path); }
			catch (error) { code = errorCode(error); }
		}
		if (link !== undefined) {
			if (num_links < 20) num_links++;
			else {
				const parent = '/' + rname.slice(0, -1).join('/');
				const st = await fs.stat(parent);
				if (seen_triple(ht, start, st, parent)) {
					if (can_exist === CAN_MISSING) { start = end; continue; }
					throw errno('ELOOP');
				}
			}
			end = link + end;
			if (link.startsWith('/')) rname = [];
			else rname.pop();
		} else if (can_exist !== CAN_MISSING) {
			let ok = false;
			try {
				if (suffix_requires_dir_check(end)) { await dir_check(fs, path); ok = true; }
				else if (!logical) ok = code === 'EINVAL';
				else if (end) ok = true;
				else { await file_accessible(fs, path); ok = true; }
			} catch (error) { code = errorCode(error); }
			if (!ok && !(can_exist === CAN_ALL_BUT_LAST && code === 'ENOENT' && !end.replace(/^\/+/, '')))
				throw errno(code);
		}
		start = end;
	}
	return '/' + rname.join('/');
}

export async function canonicalize_filename_mode(fs: CanonicalFs, name: string, can_mode: number): Promise<string> {
	return canonicalize_filename_mode_stk(fs, name, can_mode);
}
