// BusyBox 1.37.0, libbb/inode_hash.c (GPL-2.0-or-later).
// Copyright (C) many different people.
// is_in_ino_dev_hashtable and add_to_ino_dev_hashtable; the 311 buckets
// keep the C lookup order (newest first within a bucket), so a hit
// returns the same name the C table returns.
import { S_IFMT, S_IFDIR, type Stat } from '../runtime/syscalls.ts';

interface Bucket { ino: number; dev: number; isdir: boolean; name: string; next: Bucket | null }
const HASH_SIZE = 311;
const hash_inode = (i: number): number => (i >>> 0) % HASH_SIZE;
let ino_dev_hashtable: (Bucket | null)[] | null = null;

export function is_in_ino_dev_hashtable(statbuf: Stat): string | null {
	if (!ino_dev_hashtable) return null;
	let bucket = ino_dev_hashtable[hash_inode(statbuf.ino)];
	while (bucket !== null) {
		if (bucket.ino === statbuf.ino && bucket.dev === statbuf.dev && bucket.isdir === ((statbuf.mode & S_IFMT) === S_IFDIR))
			return bucket.name;
		bucket = bucket.next;
	}
	return null;
}

export function add_to_ino_dev_hashtable(statbuf: Stat, name: string | null): void {
	if (!ino_dev_hashtable) ino_dev_hashtable = new Array(HASH_SIZE).fill(null);
	const i = hash_inode(statbuf.ino);
	ino_dev_hashtable[i] = { ino: statbuf.ino, dev: statbuf.dev, isdir: (statbuf.mode & S_IFMT) === S_IFDIR, name: name ?? '', next: ino_dev_hashtable[i] };
}

export function reset_ino_dev_hashtable(): void {
	ino_dev_hashtable = null;
}
