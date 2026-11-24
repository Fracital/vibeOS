#!/usr/bin/env python3
# The root file system of the vibeOS session page (build-vibeos-session-wasm.sh
# stage 2), from the root file systems each program's own build stages.
#
#   rootfs.py union OUT TREE...  copies the union of the TREEs into OUT.
#     A path in several trees must have the same content in each, except
#     for what OUT regenerates (the GSettings schema cache, the icon theme
#     caches) and the program descriptors in /usr/bin and /bin, which the
#     build writes again for every program of the session. What a tree
#     has under /home/xfce (the seed of a home directory the programs'
#     own builds made) goes to /etc/skel, which the kernel copies into a
#     new home; /home/user (the user's home, docs/UNIFIED_KERNEL.md) and
#     /tmp themselves stay empty (the kernel's shared file system).
#     --skip PATH... leaves out those paths of every tree (and what is
#     under them), as the trees have them (before /home/xfce becomes
#     /etc/skel).
#   rootfs.py pack DIR DATA INDEX  writes DIR as one data file (each distinct
#     content once) and its index: { dirs: [[path, mode]], files: [[path,
#     mode, start, end]], links: [[path, target]] }, what proc-worker.js
#     builds every process's root file system from.
import hashlib
import json
import os
import shutil
import stat
import sys

regenerated = {
	'/usr/share/glib-2.0/schemas/gschemas.compiled',
}


def regenerated_path(rel):
	return rel in regenerated or (rel.startswith('/usr/share/icons/') and rel.endswith('/icon-theme.cache'))


def is_descriptor(rel):
	return rel.startswith('/usr/bin/') or rel.startswith('/bin/')


def digest(path):
	if os.path.islink(path):
		return 'link:' + os.readlink(path)
	with open(path, 'rb') as f:
		return hashlib.sha256(f.read()).hexdigest()


def skipped(rel, skip):
	return any(rel == p or rel.startswith(p + '/') for p in skip)


def union(out, trees, skip=()):
	seen = {}
	conflicts = []
	for tree in trees:
		for d, dirs, files in os.walk(tree):
			dirs.sort()
			for n in sorted(files) + [x for x in dirs if os.path.islink(os.path.join(d, x))]:
				src = os.path.join(d, n)
				rel = '/' + os.path.relpath(src, tree)
				if rel == '/tmp' or rel.startswith('/tmp/') or skipped(rel, skip):
					continue
				if rel.startswith('/home/xfce/'):
					rel = '/etc/skel/' + rel[len('/home/xfce/'):]
				h = digest(src)
				if rel in seen:
					if seen[rel][0] != h and not regenerated_path(rel) and not is_descriptor(rel):
						conflicts.append(f'{rel}: {seen[rel][1]} and {tree}')
					continue
				seen[rel] = (h, tree)
				dst = out + rel
				os.makedirs(os.path.dirname(dst), exist_ok=True)
				if os.path.islink(src):
					os.symlink(os.readlink(src), dst)
				else:
					shutil.copy2(src, dst)
			# empty directories of a tree are part of it (an XDG directory of
			# the home seed, a mount point)
			for n in dirs:
				src = os.path.join(d, n)
				if os.path.islink(src):
					continue
				rel = '/' + os.path.relpath(src, tree)
				if rel.startswith('/tmp/') or skipped(rel, skip):
					continue
				if rel == '/home/xfce' or rel.startswith('/home/xfce/'):
					rel = '/etc/skel' + rel[len('/home/xfce'):]
				os.makedirs(out + rel, exist_ok=True)
	if conflicts:
		sys.exit('rootfs union conflicts:\n  ' + '\n  '.join(conflicts))
	# the mount points of the shared file system: the user's home (the
	# vibeOS kernel's /home/user, docs/UNIFIED_KERNEL.md) and /tmp
	for keep in ('/tmp', '/home/user'):
		os.makedirs(out + keep, exist_ok=True)
	print(f'union of {len(trees)} trees: {len(seen)} paths')


def pack(root, data_path, index_path):
	dirs, files, links = [], [], []
	blobs = {}
	data = bytearray()
	for d, subdirs, names in os.walk(root):
		subdirs.sort()
		rel_d = '/' + os.path.relpath(d, root) if d != root else '/'
		for n in sorted(subdirs):
			p = os.path.join(d, n)
			rel = os.path.join(rel_d, n)
			if os.path.islink(p):
				links.append([rel, os.readlink(p)])
			else:
				dirs.append([rel, stat.S_IMODE(os.stat(p).st_mode) | 0o040000])
		for n in sorted(names):
			p = os.path.join(d, n)
			rel = os.path.join(rel_d, n)
			if os.path.islink(p):
				links.append([rel, os.readlink(p)])
				continue
			with open(p, 'rb') as f:
				b = f.read()
			h = hashlib.sha256(b).digest()
			if h not in blobs:
				blobs[h] = (len(data), len(data) + len(b))
				data += b
			start, end = blobs[h]
			files.append([rel, stat.S_IMODE(os.stat(p).st_mode) | 0o100000, start, end])
	with open(data_path, 'wb') as f:
		f.write(data)
	with open(index_path, 'w') as f:
		json.dump({'size': len(data), 'dirs': dirs, 'files': files, 'links': links}, f, separators=(',', ':'))
	total = sum(e - s for _, _, s, e in files)
	print(f'packed {len(dirs)} directories, {len(files)} files ({total} bytes, {len(data)} bytes stored once each), {len(links)} links')


if __name__ == '__main__':
	cmd, *args = sys.argv[1:]
	if cmd == 'union':
		trees, skip = args[1:], []
		if '--skip' in trees:
			at = trees.index('--skip')
			trees, skip = trees[:at], trees[at + 1:]
		union(args[0], trees, skip)
	elif cmd == 'pack':
		pack(*args)
	else:
		sys.exit('usage: rootfs.py union OUT TREE... | pack DIR DATA INDEX')
