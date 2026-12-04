// xfconf 4.21.2, xfconfd/xfconf-locking-utils.c, and the musl
// src/passwd/getgrent.c and getgrent_a.c group reader the vibeOS session
// build links (MIT, copyright 2005-2020 Rich Felker et al.).
// GPL-2.0-only, copyright 2007 Brian Tarricone.
// getgrent and stat caching use the guest filesystem, not host groups.
import type { FileSystem } from '../../vgtk/platform/types';
export interface LockingUser {
	name: string;
	groups: readonly string[];
	getGroups?: () => Promise<readonly string[]>;
}

const fieldDecoder = new TextDecoder();
const bytesToText = (bytes: string) => fieldDecoder.decode(Uint8Array.from(bytes, char => char.charCodeAt(0)));

// The group cache: group name to member names, a later entry for the same
// group replacing an earlier one (g_hash_table_replace).
export function parseGroupFile(data: Uint8Array): Map<string, Set<string>> {
	let text = '';
	for (let i = 0; i < data.length; i += 16384) text += String.fromCharCode(...data.subarray(i, i + 16384));
	const cache = new Map<string, Set<string>>();
	const pieces = text.split('\n');
	for (let index = 0; index < pieces.length; index++) {
		const last = index === pieces.length - 1;
		if (last && !pieces[index]) break;
		// getline keeps the newline and musl overwrites the last byte read,
		// so a final line without a newline loses its last byte.
		let line = last ? pieces[index].slice(0, -1) : pieces[index];
		const nul = line.indexOf('\0');
		if (nul >= 0) line = line.slice(0, nul);
		// The name is never empty: the first ':' is searched from the second byte.
		const name = line.indexOf(':', 1);
		if (name < 0) continue;
		const password = line.indexOf(':', name + 1);
		if (password < 0) continue;
		let gid = password + 1;
		while (gid < line.length && line[gid] >= '0' && line[gid] <= '9') gid++;
		if (line[gid] !== ':') continue;
		const mems = line.slice(gid + 1);
		const members = new Set<string>();
		if (mems) {
			// After each ',' musl stores the next member and steps over its first byte.
			let start = 0;
			for (let s = 0; s < mems.length; s++) {
				if (mems[s] === ',') {
					members.add(bytesToText(mems.slice(start, s)));
					s++;
					start = s;
				}
			}
			members.add(bytesToText(mems.slice(start)));
		}
		cache.set(bytesToText(line.slice(0, name)), members);
	}
	return cache;
}

// Guest stat reports milliseconds; the C cache uses st_mtime seconds.
export function guestLockingUser(name: string, fs: Pick<FileSystem, 'stat' | 'readFile'>): LockingUser {
	let mtime = 0;
	let groups: readonly string[] | undefined;
	return {
		name, groups: [],
		async getGroups() {
			let rebuild = false;
			try {
				// FileInfo.mtime is null when the guest cannot report it; treat that
				// as a failed stat so a stale group list is never reused.
				const stamp = (await fs.stat('/etc/group')).mtime;
				if (stamp == null) throw Error('unknown /etc/group mtime');
				const next = Math.floor(stamp / 1000);
				if (next > mtime) {
					mtime = next;
					rebuild = true;
				}
			} catch { rebuild = true; }
			if (!rebuild && groups !== undefined) return groups;
			let cache = new Map<string, Set<string>>();
			try { cache = parseGroupFile(await fs.readFile('/etc/group')); }
			catch { /* getgrent returns no groups when the file is unavailable. */ }
			groups = [...cache].filter(([, members]) => members.has(name)).map(([group]) => group);
			return groups;
		},
	};
}

export async function userIsInList(list: string, user: LockingUser): Promise<boolean> {
	for (const token of list.split(';')) {
		if (!token) continue;
		if (token.startsWith('@')) {
			if ((await (user.getGroups?.() ?? user.groups)).includes(token.slice(1))) return true;
		} else if (token === user.name) return true;
	}
	return false;
}

export async function lockedState(locked: string | undefined, unlocked: string | undefined, user: LockingUser): Promise<boolean | undefined> {
	if (unlocked) return !await userIsInList(unlocked, user);
	if (locked) return userIsInList(locked, user);
	return undefined;
}
