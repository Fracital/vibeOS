// BusyBox 1.37.0, libbb/xreadlink.c (GPL-2.0-or-later).
// Readlink and realpath helpers. xmalloc_follow_symlinks is not used
// by the configured applets ported so far.
import { readlink, realpath, getcwd, errno, setErrno, strerror } from '../runtime/libc.ts';
import { EINVAL, ENOENT } from '../runtime/errno.ts';
import { bb_error_msg } from './verror_msg.ts';

export function xmalloc_readlink(path: string): string | null {
	for (let size = 80; ; size += 80) {
		const buf = readlink(path, size);
		if (buf === null || buf.length < size) return buf;
	}
}

export function xmalloc_readlink_or_warn(path: string): string | null {
	const buf = xmalloc_readlink(path);
	if (buf === null) bb_error_msg('%s: cannot read link: %s', path, errno() === EINVAL ? 'not a symlink' : strerror(errno()));
	return buf;
}

export const xmalloc_realpath = (path: string): string | null => realpath(path);

export function xmalloc_realpath_coreutils(path: string): string | null {
	setErrno(0);
	let buf = xmalloc_realpath(path);
	if (buf === null && errno() === ENOENT) {
		let target = xmalloc_readlink(path);
		if (target !== null) {
			if (!target.startsWith('/')) {
				const cwd = getcwd();
				if (cwd === null) return null;
				target = cwd.replace(/\/$/, '') + '/' + target;
			}
			return xmalloc_realpath_coreutils(target);
		}
		path = path.replace(/^\/{2,}/, '/').replace(/(.)\/+$/, '$1');
		const last = path.lastIndexOf('/');
		if (last === 0) buf = path;
		else if (last > 0) {
			buf = xmalloc_realpath(path.slice(0, last));
			if (buf !== null) buf += '/' + path.slice(last + 1);
		}
	}
	return buf;
}
