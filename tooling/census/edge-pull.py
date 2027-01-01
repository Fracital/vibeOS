#!/usr/bin/env python3
# Streams the candidate binaries (PE, NE, MZ by extension) out of one hosted
# Windows disk image without writing anything on the host that serves it.
# edge has 4.5G free disk and no loop devices (LXC), so files cannot be
# extracted to a folder there: this script writes a framed stream to stdout
# that tooling/census/build-corpus.mjs splits on devbox.
#
# Frame: one JSON header line {"path":..,"size":..,"inode":..,"aliases":[..]}
# followed by exactly `size` bytes. A final line {"end":true,"files":N} closes
# the stream so a truncated ssh session is detected.
#
# Modes:
#   edge-pull.py 7z IMAGE           7-Zip lists and extracts (FAT, NTFS at LBA 0 or
#                                   a single-partition MBR)
#   edge-pull.py ntfs IMAGE OFFSET  built-in NTFS reader for images whose NTFS
#                                   volume is not the partition 7-Zip opens
#                                   (legacy tiny7-x86.img had 100M System Reserved; Jan 1 build starts at LBA 2048,
#                                   and 7-Zip 25.01 cannot open mbr.ntfs nested)
# Options: --max-size BYTES (default 64 MiB)

import json
import os
import re
import struct
import subprocess
import sys
import tempfile

EXT = re.compile(r'\.(exe|dll|sys|drv|cpl|ocx|scr|com|386|vxd|acm|ax|tsp|ime|efi|mod|rll|flt|cnv|bpl|tlb|olb|ds|fon|dpl|wdl|tsk|bin)$', re.I)
SKIP_DIR = re.compile(r'(^|/)(\$recycle\.bin|recycled|recycler|system volume information|\[system\])(/|$)', re.I)


def wanted(path, size, max_size):
	if size <= 64 or size > max_size:
		return False
	if SKIP_DIR.search(path):
		return False
	return EXT.search(path) is not None


def sort_key(path):
	# prefer the canonical copy (System32, SysWOW64, Program Files) over the WinSxS
	# component-store duplicate when both have the same name and size
	return (1 if re.search(r'winsxs', path, re.I) else 0, path.lower())


def select(entries, max_size):
	# entries: list of (index, path, size, inode). Hard links share an inode; a
	# WinSxS copy that was not hard linked usually has the same name and size as
	# its System32 twin, so both are collapsed and reported as aliases.
	picked = {}
	by_name = {}
	for idx, path, size, inode in sorted(entries, key=lambda e: sort_key(e[1])):
		if not wanted(path, size, max_size):
			continue
		if inode is not None and inode in picked:
			picked[inode]['aliases'].append(path)
			continue
		key = (path.rsplit('/', 1)[-1].lower(), size)
		if key in by_name:
			by_name[key]['aliases'].append(path)
			continue
		rec = {'index': idx, 'path': path, 'size': size, 'inode': inode, 'aliases': []}
		by_name[key] = rec
		if inode is not None:
			picked[inode] = rec
	return sorted(by_name.values(), key=lambda r: r['index'])


def emit(out, rec, data):
	head = {'path': rec['path'], 'size': len(data), 'inode': rec['inode'], 'aliases': rec['aliases']}
	out.write((json.dumps(head) + '\n').encode())
	out.write(data)


def run_7z(image, max_size):
	listing = subprocess.run(['7z', 'l', '-slt', '-ba', '-scsUTF-8', image], capture_output=True, check=True).stdout.decode('utf-8', 'replace')
	entries = []
	idx = 0
	for block in listing.split('\n\n'):
		kv = {}
		for line in block.splitlines():
			if ' = ' in line:
				k, v = line.split(' = ', 1)
				kv[k] = v
		if 'Path' not in kv:
			continue
		idx += 1
		if kv.get('Folder') == '+' or ':' in kv['Path'].rsplit('/', 1)[-1]:
			continue
		try:
			size = int(kv.get('Size') or 0)
		except ValueError:
			continue
		inode = kv.get('iNode') or None
		entries.append((idx, kv['Path'], size, inode))
	recs = select(entries, max_size)
	out = sys.stdout.buffer
	with tempfile.NamedTemporaryFile('w', suffix='.lst', delete=False, encoding='utf-8') as lst:
		for r in recs:
			lst.write(r['path'] + '\n')
		lst_path = lst.name
	try:
		proc = subprocess.Popen(['7z', 'x', '-so', '-sns-', '-ba', '-scsUTF-8', '-y', image, '-i@' + lst_path], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
		count = 0
		for r in recs:
			data = b''
			while len(data) < r['size']:
				chunk = proc.stdout.read(r['size'] - len(data))
				if not chunk:
					break
				data += chunk
			if len(data) != r['size']:
				raise SystemExit(f'short read at {r["path"]}: {len(data)} of {r["size"]}')
			emit(out, r, data)
			count += 1
		rest = proc.stdout.read(1)
		proc.wait()
		if rest:
			raise SystemExit('7z wrote more bytes than the listing promised; selection order mismatch')
	finally:
		os.unlink(lst_path)
	out.write((json.dumps({'end': True, 'files': count}) + '\n').encode())


# --- minimal read-only NTFS reader -------------------------------------------------

class Ntfs:
	def __init__(self, f, base):
		self.f = f
		self.base = base
		bs = self.read_abs(0, 512)
		if bs[3:11] != b'NTFS    ':
			raise SystemExit('not an NTFS boot sector at offset %d' % base)
		self.bps = struct.unpack_from('<H', bs, 11)[0]
		self.spc = bs[13]
		self.cluster = self.bps * self.spc
		mft_lcn = struct.unpack_from('<Q', bs, 48)[0]
		cpr = struct.unpack_from('<b', bs, 64)[0]
		self.rec_size = self.cluster * cpr if cpr > 0 else 1 << (-cpr)
		rec0 = self.fixup(self.read_abs(mft_lcn * self.cluster, self.rec_size))
		attrs = self.attributes(rec0)
		runs = [a for a in attrs if a['type'] == 0x80 and a['name'] == '']
		self.mft_runs = runs[0]['runs']
		self.mft_size = runs[0]['size']

	def read_abs(self, off, n):
		self.f.seek(self.base + off)
		return self.f.read(n)

	def fixup(self, rec):
		rec = bytearray(rec)
		if rec[0:4] != b'FILE':
			return None
		usa_off, usa_n = struct.unpack_from('<HH', rec, 4)
		usn = rec[usa_off:usa_off + 2]
		for i in range(1, usa_n):
			end = i * self.bps - 2
			if end + 2 > len(rec):
				break
			if rec[end:end + 2] != usn:
				return None
			rec[end:end + 2] = rec[usa_off + 2 * i:usa_off + 2 * i + 2]
		return bytes(rec)

	@staticmethod
	def runlist(buf, pos):
		runs = []
		lcn = 0
		while pos < len(buf) and buf[pos] != 0:
			h = buf[pos]
			ln = h & 15
			lo = h >> 4
			pos += 1
			length = int.from_bytes(buf[pos:pos + ln], 'little')
			pos += ln
			if lo:
				delta = int.from_bytes(buf[pos:pos + lo], 'little', signed=True)
				lcn += delta
				runs.append((lcn, length))
			else:
				runs.append((None, length))
			pos += lo
		return runs

	def attributes(self, rec):
		out = []
		pos = struct.unpack_from('<H', rec, 20)[0]
		while pos + 16 <= len(rec):
			atype, alen = struct.unpack_from('<II', rec, pos)
			if atype == 0xFFFFFFFF or alen == 0:
				break
			nonres = rec[pos + 8]
			nlen = rec[pos + 9]
			noff = struct.unpack_from('<H', rec, pos + 10)[0]
			flags = struct.unpack_from('<H', rec, pos + 12)[0]
			name = rec[pos + noff:pos + noff + 2 * nlen].decode('utf-16-le', 'replace')
			a = {'type': atype, 'name': name, 'flags': flags, 'nonres': nonres}
			if nonres:
				start_vcn = struct.unpack_from('<Q', rec, pos + 16)[0]
				roff = struct.unpack_from('<H', rec, pos + 32)[0]
				a['start_vcn'] = start_vcn
				a['size'] = struct.unpack_from('<Q', rec, pos + 48)[0]
				a['runs'] = self.runlist(rec[pos:pos + alen], roff)
			else:
				clen, coff = struct.unpack_from('<IH', rec, pos + 16)
				a['value'] = rec[pos + coff:pos + coff + clen]
				a['size'] = clen
			out.append(a)
			pos += alen
		return out

	def read_runs(self, runs, size):
		parts = []
		left = size
		for lcn, length in runs:
			if left <= 0:
				break
			n = min(left, length * self.cluster)
			parts.append(b'\0' * n if lcn is None else self.read_abs(lcn * self.cluster, n))
			left -= n
		data = b''.join(parts)
		return data[:size] if len(data) >= size else data + b'\0' * (size - len(data))

	def records(self):
		mft = self.read_runs(self.mft_runs, self.mft_size)
		for i in range(len(mft) // self.rec_size):
			raw = mft[i * self.rec_size:(i + 1) * self.rec_size]
			rec = self.fixup(raw)
			if rec is None:
				continue
			flags = struct.unpack_from('<H', rec, 22)[0]
			if not flags & 1:
				continue
			base = struct.unpack_from('<Q', rec, 32)[0] & 0xFFFFFFFFFFFF
			yield i, base, flags, self.attributes(rec)


def run_ntfs(image, offset, max_size):
	f = open(image, 'rb')
	fs = Ntfs(f, offset)
	names = {}
	data = {}
	isdir = {}
	for idx, base, flags, attrs in fs.records():
		owner = base if base else idx
		if not base:
			isdir[idx] = bool(flags & 2)
		for a in attrs:
			if a['type'] == 0x30 and not a['nonres']:
				v = a['value']
				parent = struct.unpack_from('<Q', v, 0)[0] & 0xFFFFFFFFFFFF
				nlen = v[64]
				ns = v[65]
				nm = v[66:66 + 2 * nlen].decode('utf-16-le', 'replace')
				if ns == 2:
					continue
				names.setdefault(owner, []).append((parent, nm))
			elif a['type'] == 0x80 and a['name'] == '':
				data.setdefault(owner, []).append(a)
	paths_cache = {}

	def path_of(rec, parent, nm, depth=0):
		if parent == 5 or depth > 64:
			return nm
		if parent not in names:
			return None
		key = parent
		if key not in paths_cache:
			pp, pn = names[parent][0]
			paths_cache[key] = path_of(parent, pp, pn, depth + 1)
		pfx = paths_cache[key]
		return None if pfx is None else pfx + '/' + nm

	entries = []
	segs_by_rec = {}
	for rec, nl in names.items():
		if isdir.get(rec) or rec not in data:
			continue
		segs = sorted(data[rec], key=lambda a: a.get('start_vcn', 0))
		first = segs[0]
		if first['flags'] & 0x0001 or first['flags'] & 0x4000:
			continue
		size = first['size']
		for parent, nm in nl:
			p = path_of(rec, parent, nm)
			if p is not None:
				entries.append((rec, p, size, str(rec)))
		segs_by_rec[rec] = segs
	recs = select(entries, max_size)
	out = sys.stdout.buffer
	count = 0
	for r in recs:
		segs = segs_by_rec[r['index']]
		if segs[0]['nonres']:
			runs = []
			for s in segs:
				runs.extend(s['runs'])
			blob = fs.read_runs(runs, r['size'])
		else:
			blob = segs[0]['value']
		emit(out, r, blob)
		count += 1
	out.write((json.dumps({'end': True, 'files': count}) + '\n').encode())


def main():
	args = [a for a in sys.argv[1:] if not a.startswith('--')]
	opts = dict(a[2:].split('=', 1) for a in sys.argv[1:] if a.startswith('--') and '=' in a)
	max_size = int(opts.get('max-size', 64 << 20))
	if args[0] == '7z':
		run_7z(args[1], max_size)
	elif args[0] == 'ntfs':
		run_ntfs(args[1], int(args[2]), max_size)
	else:
		raise SystemExit('usage: edge-pull.py 7z IMAGE | ntfs IMAGE OFFSET')


if __name__ == '__main__':
	main()
