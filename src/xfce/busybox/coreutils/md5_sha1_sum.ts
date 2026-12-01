// BusyBox 1.37.0, coreutils/md5_sha1_sum.c (GPL-2.0-or-later).
// Copyright (C) 2003 Glenn L. McGrath
// Copyright (C) 2003-2004 Erik Andersen
// md5sum and sha256sum only (SHA1SUM, SHA512SUM and SHA3SUM are off);
// FEATURE_MD5_SHA1_SUM_CHECK is off, so no option is accepted.
import { close } from '../runtime/libc.ts';
import { go } from '../runtime/getopt.ts';
import { printf } from '../runtime/printf.ts';
import { app } from '../libbb/appletlib.ts';
import { getopt32 } from '../libbb/getopt32.ts';
import { bb_perror_msg } from '../libbb/perror_msg.ts';
import { xfunc_die } from '../libbb/xfunc_die.ts';
import { bin2hex } from '../libbb/xfuncs.ts';
import { safe_read } from '../libbb/read.ts';
import { open_or_warn_stdin } from '../libbb/wfopen_input.ts';
import {
	new_md5_ctx, md5_begin, md5_hash, md5_end, sha256_begin, sha256_hash, sha256_end, type md5_ctx_t,
} from '../libbb/hash_md5_sha.ts';

// the 4th letter of applet_name
const HASH_MD5 = 's', HASH_SHA256 = '2';

// CONFIG_FEATURE_COPYBUF_KB is 4
const BUFSZ = 4096;

const hash_bin_to_hex = (hash_value: Uint8Array, hash_length: number): string => bin2hex(hash_value, hash_length);

function hash_file(in_buf: Uint8Array, filename: string): string | null {
	const src_fd = open_or_warn_stdin(filename);
	if (src_fd < 0) return null;
	const context = new_md5_ctx();
	let update: (ctx: md5_ctx_t, buf: Uint8Array, len: number) => void;
	let final: (ctx: md5_ctx_t, resbuf: Uint8Array) => number;
	let hash_len: number;
	const hash_algo = app.applet_name[3];
	if (hash_algo === HASH_MD5) {
		md5_begin(context);
		update = md5_hash;
		final = md5_end;
		hash_len = 16;
	} else if (hash_algo === HASH_SHA256) {
		sha256_begin(context);
		update = sha256_hash;
		final = sha256_end;
		hash_len = 32;
	} else {
		return xfunc_die();
	}
	let count: number;
	while ((count = safe_read(src_fd, in_buf, BUFSZ)) > 0) update(context, in_buf, count);
	let hash_value: string | null = null;
	if (count < 0) {
		bb_perror_msg("can't read '%s'", filename);
	} else {
		final(context, in_buf);
		hash_value = hash_bin_to_hex(in_buf, hash_len);
	}
	if (src_fd !== 0) close(src_fd);
	return hash_value;
}

export function md5_sha1_sum_main(_argc: number, argv: string[]): number {
	let return_value = 0;
	getopt32(argv, '');
	const args = argv.slice(go.optind);
	if (!args.length) args.push('-');
	const in_buf = new Uint8Array(BUFSZ);
	for (const arg of args) {
		const hash_value = hash_file(in_buf, arg);
		if (hash_value === null) return_value = 1;
		else printf('%s  %s\n', hash_value, arg);
	}
	return return_value;
}
