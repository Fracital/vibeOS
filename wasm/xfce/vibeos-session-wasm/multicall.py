#!/usr/bin/env python3
# Merges the session links of several GTK programs (the scripts relink.py
# writes, one per program) into the link of ONE module that holds all of
# them, so GTK, GLib, cairo, pango and the rest are in the session once for
# these programs instead of once per program (docs/VIBEOS_SESSION.md,
# "Shared GTK modules"). Nothing is compiled except two generated files:
#
#  - each program's object that defines its main () is copied with that
#    function renamed (vibeos_main_N), by rewriting the symbol table of the
#    object's "linking" section; relocations name symbols by index, so
#    nothing else changes;
#  - multicall-main.c: main () reads VIBEOS_PROGRAM (set by proc-kernel.mjs
#    from the program table's "entry"), removes it from the environment and
#    calls that program's main (). A program whose own link had no
#    vibeos-gtk-frame.o also loses VIBEOS_GTK_WM and VIBEOS_FILL_FRAME first,
#    the only variables the frame (now linked once for all) acts on, so it
#    behaves as it did without the frame;
#  - multicall-self-symbols.c: the union of the programs' gen-self-symbols.py
#    tables (weak references, so the merged table resolves each name to the
#    one function of this module).
#
# Objects with the same bytes are linked once; archives are linked once by
# their real path. The merge refuses what it cannot prove harmless: two
# different objects defining one symbol, a program-private object or
# archive that defines a symbol another program's object or archive also
# defines (unless both were already in one program's own link), a dlopen ()
# other than self-dlfcn.o or one shared superset of it (see dlfcn below),
# and -s settings that differ other than the ones
# merged below (memory and stack sizes take the largest value, export and
# module API lists the union).
#
# Usage: multicall.py OUT_JS FACTORY WORK_DIR LLVM_BIN SELF_DLFCN_OBJ NAME=SCRIPT ...
#   SCRIPT is the relink.py output for program NAME. Prints the link as a
#   bash script on stdout and a summary on stderr.
import hashlib
import os
import re
import shlex
import subprocess
import sys

out_js, factory, work, llvm_bin, self_dlfcn = sys.argv[1:6]
members = []
for arg in sys.argv[6:]:
	name, _, script = arg.partition('=')
	members.append((name, script))
if len(members) < 2:
	sys.exit('multicall.py: a shared module needs at least two programs')
nm = os.path.join(llvm_bin, 'llvm-nm')
os.makedirs(work, exist_ok=True)


def fail(msg):
	sys.exit(f'multicall.py: {msg}')


def sha(path):
	return hashlib.sha256(open(path, 'rb').read()).hexdigest()


nm_cache = {}


def symbols(path):
	# (strong defined globals, weak undefined) of an object or archive
	if path in nm_cache:
		return nm_cache[path]
	out = subprocess.run([nm, '-g', path], capture_output=True, text=True, errors='replace').stdout
	strong, weak = set(), set()
	for line in out.splitlines():
		parts = line.split()
		if len(parts) == 3 and parts[1] in 'TDBRC':
			strong.add(parts[2])
		elif len(parts) == 2 and parts[0] == 'w':
			weak.add(parts[1])
	nm_cache[path] = (strong, weak)
	return nm_cache[path]


# ---- wasm object symbol renaming (linking section, symbol table) ----

def uleb(data, pos):
	result = shift = 0
	while True:
		b = data[pos]
		pos += 1
		result |= (b & 0x7f) << shift
		shift += 7
		if b < 0x80:
			return result, pos


def enc(n):
	out = bytearray()
	while True:
		b = n & 0x7f
		n >>= 7
		if n:
			out.append(b | 0x80)
		else:
			out.append(b)
			return bytes(out)


def rename_symbols(src, dst, renames):
	data = open(src, 'rb').read()
	if data[:8] != b'\0asm\1\0\0\0':
		fail(f'{src} is not a wasm object')
	out = bytearray(data[:8])
	pos = 8
	done = set()
	while pos < len(data):
		sid = data[pos]
		size, body = uleb(data, pos + 1)
		end = body + size
		if sid == 0:
			nlen, p = uleb(data, body)
			if data[p:p + nlen] == b'linking':
				payload = bytearray(data[body:p + nlen])
				q = p + nlen
				version, q = uleb(data, q)
				payload += enc(version)
				while q < end:
					sub = data[q]
					slen, sp = uleb(data, q + 1)
					send = sp + slen
					if sub == 8:
						count, r = uleb(data, sp)
						table = bytearray(enc(count))
						for _ in range(count):
							kind = data[r]
							flags, r2 = uleb(data, r + 1)
							entry = bytearray([kind]) + enc(flags)
							undefined = flags & 0x10
							explicit = flags & 0x40
							if kind in (0, 2, 4, 5):
								index, r2 = uleb(data, r2)
								entry += enc(index)
								if not undefined or explicit:
									ln, r3 = uleb(data, r2)
									sym = data[r3:r3 + ln].decode()
									r2 = r3 + ln
									if kind == 0 and not undefined and sym in renames:
										done.add(sym)
										sym = renames[sym]
									entry += enc(len(sym.encode())) + sym.encode()
							elif kind == 1:
								ln, r3 = uleb(data, r2)
								entry += data[r2:r3 + ln]
								r2 = r3 + ln
								if not undefined:
									for _ in range(3):
										v, r4 = uleb(data, r2)
										entry += data[r2:r4]
										r2 = r4
							elif kind == 3:
								v, r3 = uleb(data, r2)
								entry += data[r2:r3]
								r2 = r3
							else:
								fail(f'{src}: unknown symbol kind {kind}')
							table += entry
							r = r2
						if r != send:
							fail(f'{src}: symbol table parse mismatch')
						payload += bytes([8]) + enc(len(table)) + table
					else:
						payload += data[q:send]
					q = send
				out += bytes([0]) + enc(len(payload)) + payload
				pos = end
				continue
		out += data[pos:end]
		pos = end
	missing = set(renames) - done
	if missing:
		fail(f'{src}: no defined function {sorted(missing)}')
	open(dst, 'wb').write(out)


# ---- the members' links ----

def parse(script):
	cwd = None
	cmd = None
	for line in open(script).read().splitlines():
		if line.startswith('cd '):
			cwd = shlex.split(line)[1]
		elif line.startswith(('emcc ', 'em++ ')):
			cmd = shlex.split(line)
	if cwd is None or cmd is None:
		fail(f'{script}: not a relink.py script')
	return cwd, cmd


absolute = lambda cwd, p: os.path.normpath(p if os.path.isabs(p) else os.path.join(cwd, p))
system_libs = []
objects = {}        # sha -> { path, users }
archives = {}       # realpath -> { whole, users, order }
wraps, linker_flags, js_libs, flags = [], [], [], []
settings = {}       # key -> [(member, value)]
self_symbols = set()
mains = []          # (member, object, kind)
compiler = 'emcc'
frame_users = set()
dlfcns = {}         # sha -> { path, users }, dlopen () objects other than self-dlfcn.o
order = 0

for name, script in members:
	cwd, cmd = parse(script)
	if cmd[0] == 'em++':
		compiler = 'em++'
	search = []
	whole = False
	i = 1
	while i < len(cmd):
		t = cmd[i]
		if t == '-o':
			i += 2
			continue
		if t == '--js-library':
			lib = absolute(cwd, cmd[i + 1])
			if lib not in js_libs:
				js_libs.append(lib)
			i += 2
			continue
		if t.startswith('-L'):
			search.append(absolute(cwd, t[2:]))
		elif t == '-Wl,--whole-archive':
			whole = True
		elif t == '-Wl,--no-whole-archive':
			whole = False
		elif t in ('-Wl,--start-group', '-Wl,--end-group'):
			pass
		elif t.startswith('-Wl,--wrap='):
			if t not in wraps:
				wraps.append(t)
		elif t.startswith('-Wl,'):
			if t not in linker_flags:
				linker_flags.append(t)
		elif t.startswith('-s') and '=' in t:
			k, v = t[2:].split('=', 1)
			settings.setdefault(k, []).append((name, v))
		elif t.startswith('-l'):
			found = None
			for d in search:
				p = os.path.join(d, f'lib{t[2:]}.a')
				if os.path.exists(p):
					found = os.path.realpath(p)
					break
			if found is None:
				if t not in system_libs:
					system_libs.append(t)
			else:
				a = archives.setdefault(found, {'whole': False, 'users': set(), 'order': order})
				order += 1
				a['whole'] |= whole
				a['users'].add(name)
		elif t.endswith('.a') and not t.startswith('-'):
			p = os.path.realpath(absolute(cwd, t))
			a = archives.setdefault(p, {'whole': False, 'users': set(), 'order': order})
			order += 1
			a['whole'] |= whole
			a['users'].add(name)
		elif t.endswith('.o') and not t.startswith('-'):
			p = absolute(cwd, t)
			strong, weak = symbols(p)
			if os.path.basename(p) == 'vibeos-gtk-frame.o':
				frame_users.add(name)
			if 'vibeos_self_symbols' in strong:
				self_symbols |= weak
			elif 'dlopen' in strong or '__dlsym' in strong:
				if os.path.basename(p) != 'self-dlfcn.o':
					d = dlfcns.setdefault(sha(p), {'path': p, 'users': set()})
					d['users'].add(name)
			elif strong & {'__main_argc_argv', '__original_main', 'main'}:
				kind = '__main_argc_argv' if '__main_argc_argv' in strong else '__original_main' if '__original_main' in strong else 'main'
				mains.append((name, p, kind))
			else:
				o = objects.setdefault(sha(p), {'path': p, 'users': set()})
				o['users'].add(name)
		elif t.startswith('-'):
			if t not in flags:
				flags.append(t)
		else:
			fail(f'{name}: unexpected link input {t}')
		i += 1
	if sum(1 for m in mains if m[0] == name) != 1:
		fail(f'{name}: expected one object with main (), found {[m[1] for m in mains if m[0] == name]}')

# dlopen ()/dlsym (): self-dlfcn.o, or one other object that is self-dlfcn.c
# plus GTK modules linked into the program (gtk-module-dlfcn.c of the
# settings dialogs). Such an object is used for the whole module only if it
# is the same file for every program that has one and is named as a
# superset of self-dlfcn.c in dlfcn_supersets: then a program that had
# self-dlfcn.o sees the same dlopen (NULL) and dlsym (), and its linked
# modules are found only through their descriptor files in GTK's module
# path, which GTK opens only for the modules named in GTK_MODULES
# (vibeos-session.mjs sets that for the settings dialogs alone).
dlfcn_supersets = {'gtk-module-dlfcn.o'}  # wasm/xfce/xfce-settings-wasm/gtk-module-dlfcn.c
dlfcn = self_dlfcn
if len(dlfcns) > 1:
	fail('programs with different dlopen () objects: ' + ', '.join(f'{d["path"]} ({",".join(sorted(d["users"]))})' for d in dlfcns.values()))
if dlfcns:
	(d,) = dlfcns.values()
	if os.path.basename(d['path']) not in dlfcn_supersets:
		fail(f'{d["path"]} ({",".join(sorted(d["users"]))}) has its own dlopen (); only self-dlfcn.o or one of {sorted(dlfcn_supersets)} can be shared')
	dlfcn = d['path']

opt = [f for f in flags if re.fullmatch(r'-O[0-3sz]', f)]
if len(opt) > 1:
	fail(f'the programs are linked with different optimization levels {opt}')


# ---- clashes: what no program's own link ever put together ----

items = [(f'object {o["path"]}', o['users'], symbols(o['path'])[0]) for o in objects.values()]
items += [(f'object {p}', {name}, symbols(p)[0] - {kind}) for name, p, kind in mains]
items += [(f'archive {p}', a['users'], symbols(p)[0]) for p, a in archives.items()]
clashes = []
for x in range(len(items)):
	for y in range(x + 1, len(items)):
		(na, ua, sa), (nb, ub, sb) = items[x], items[y]
		if ua & ub:
			continue
		both = sa & sb
		if both:
			clashes.append(f'{na} ({",".join(sorted(ua))}) and {nb} ({",".join(sorted(ub))}): {sorted(both)[:6]}')
if clashes:
	fail('symbols defined for different programs:\n  ' + '\n  '.join(clashes[:20]))
seen = {}
for o in objects.values():
	for s in symbols(o['path'])[0]:
		if s in seen and seen[s] != o['path']:
			fail(f'{s} is defined by {seen[s]} and {o["path"]}')
		seen[s] = o['path']


# ---- the generated objects ----

renamed = []
for n, (name, path, kind) in enumerate(mains):
	new = f'vibeos_main_{n}'
	dst = os.path.join(work, f'{name}-{os.path.basename(path)}')
	rename_symbols(path, dst, {kind: new})
	renamed.append((name, dst, kind, new))

with open(os.path.join(work, 'multicall-self-symbols.c'), 'w') as f:
	names = sorted(self_symbols)
	f.write(f'/* generated by multicall.py: the union of the gen-self-symbols.py tables of {", ".join(m[0] for m in members)}: {len(names)} functions */\n')
	f.write('#include <stddef.h>\n\nstruct vibeos_self_symbol {\n\tconst char *name;\n\tvoid *address;\n};\n\n')
	for s in names:
		f.write(f'extern unsigned long {s} (void) __attribute__((weak));\n')
	f.write('\nconst struct vibeos_self_symbol vibeos_self_symbols[] = {\n')
	for s in names:
		f.write(f'\t{{ "{s}", (void *) {s} }},\n')
	f.write('};\nconst size_t vibeos_self_symbols_count = sizeof (vibeos_self_symbols) / sizeof (vibeos_self_symbols[0]);\n')

with open(os.path.join(work, 'multicall-main.c'), 'w') as f:
	f.write(f'/* generated by multicall.py: main () of the module {os.path.basename(out_js)[:-3]} */\n')
	f.write('#include <stdio.h>\n#include <stdlib.h>\n#include <string.h>\n\n')
	for name, _, kind, new in renamed:
		f.write(f'int {new} ({"int, char **" if kind == "__main_argc_argv" else "void"}); /* {name} */\n')
	for name, _, kind, new in renamed:
		call = f'{new} (argc, argv)' if kind == '__main_argc_argv' else f'{new} ()'
		f.write(f'static int run_{new} (int argc, char **argv) {{ (void) argc; (void) argv; return {call}; }}\n')
	f.write('\nstatic const struct {\n\tconst char *name;\n\tint (*main) (int, char **);\n\tint frame;\n} programs[] = {\n')
	for name, _, _, new in renamed:
		f.write(f'\t{{ "{name}", run_{new}, {int(name in frame_users)} }},\n')
	all_names = ' '.join(m[0] for m in members)
	f.write('};\n\nint\nmain (int argc, char **argv)\n{\n')
	f.write('\tconst char *program = getenv ("VIBEOS_PROGRAM");\n\tchar name[64];\n\tsize_t i;\n\n')
	f.write(f'\tif (program == NULL || strlen (program) >= sizeof (name)) {{\n\t\tfprintf (stderr, "%s: VIBEOS_PROGRAM names none of the programs of this module ({all_names})\\n", argv[0]);\n\t\treturn 127;\n\t}}\n')
	f.write('\tstrcpy (name, program);\n\tunsetenv ("VIBEOS_PROGRAM");\n')
	f.write('\tfor (i = 0; i < sizeof (programs) / sizeof (programs[0]); i++) {\n\t\tif (strcmp (name, programs[i].name) != 0)\n\t\t\tcontinue;\n')
	f.write('\t\tif (!programs[i].frame) {\n\t\t\tunsetenv ("VIBEOS_GTK_WM");\n\t\t\tunsetenv ("VIBEOS_FILL_FRAME");\n\t\t}\n\t\treturn programs[i].main (argc, argv);\n\t}\n')
	f.write('\tfprintf (stderr, "%s: this module has no program %s\\n", argv[0], name);\n\treturn 127;\n}\n')


# ---- settings ----

merged = []
largest = {'INITIAL_MEMORY', 'STACK_SIZE', 'DEFAULT_PTHREAD_STACK_SIZE', 'PTHREAD_POOL_SIZE'}
for k, pairs in settings.items():
	users = {m for m, _ in pairs}
	if k == 'EXPORT_NAME':
		continue
	# a setting given twice in one program's link (xfce4-terminal's has
	# -sERROR_ON_UNDEFINED_SYMBOLS=0 from one pkg-config file and =1 later)
	# has the value emcc honours, its last one
	if k not in ('EXPORTED_FUNCTIONS', 'EXPORTED_RUNTIME_METHODS', 'INCOMING_MODULE_JS_API'):
		pairs = list({m: (m, v) for m, v in pairs}.values())
	values = [v for _, v in pairs]
	# the C++ program's (xfce4-terminal, VTE) runtime libraries; the C
	# programs reference nothing in them
	if k == 'DEFAULT_TO_CXX':
		merged.append(f'-s{k}={max(int(v) for v in values)}')
		continue
	if k in largest:
		merged.append(f'-s{k}={max(int(v) for v in values)}')
		continue
	if k in ('EXPORTED_FUNCTIONS', 'EXPORTED_RUNTIME_METHODS'):
		items_ = []
		for v in values:
			for x in v.split(','):
				if x and x not in items_:
					items_.append(x)
		merged.append(f'-s{k}=' + ','.join(items_))
		continue
	if k == 'INCOMING_MODULE_JS_API':
		items_ = []
		for v in values:
			for x in v.strip('[]').split(','):
				if x and x not in items_:
					items_.append(x)
		merged.append(f'-s{k}=[' + ','.join(items_) + ']')
		continue
	if k == 'BINARYEN_EXTRA_PASSES':
		params = [re.fullmatch(r'--pass-arg=max-func-params@(\d+)', v) for v in values]
		if all(params):
			merged.append(f'-s{k}=--pass-arg=max-func-params@{max(int(p.group(1)) for p in params)}')
			continue
	if len(set(values)) != 1 or len(users) != len(members):
		fail(f'-s{k} differs between the programs: {pairs}')
	merged.append(f'-s{k}={values[0]}')
merged.append(f'-sEXPORT_NAME={factory}')


# ---- the link ----

main_c = os.path.join(work, 'multicall-main.c')
syms_c = os.path.join(work, 'multicall-self-symbols.c')
main_o = main_c[:-2] + '.o'
syms_o = syms_c[:-2] + '.o'
whole = [p for p, a in sorted(archives.items(), key=lambda e: e[1]['order']) if a['whole']]
group = [p for p, a in sorted(archives.items(), key=lambda e: e[1]['order']) if not a['whole']]
link = [compiler, main_o, syms_o, dlfcn] + [r[1] for r in renamed] + [o['path'] for o in objects.values()]
link += ['-o', out_js] + flags
if whole:
	link += ['-Wl,--whole-archive'] + whole + ['-Wl,--no-whole-archive']
link += ['-Wl,--start-group'] + group + ['-Wl,--end-group'] + system_libs
link += merged + linker_flags + wraps
for lib in js_libs:
	link += ['--js-library', lib]

print('#!/usr/bin/env bash')
print(f'# session runtime link of the shared module {os.path.basename(out_js)[:-3]} ({", ".join(m[0] for m in members)}), from multicall.py')
print('set -euo pipefail')
print(f'cd {shlex.quote(work)}')
print(shlex.join(['emcc', '-pthread', '-O2', '-Wall', '-Werror', '-c', main_c, '-o', main_o]))
print(shlex.join(['emcc', '-pthread', '-O2', '-c', syms_c, '-o', syms_o]))
print(shlex.join(link))
print(f'# programs={len(members)} objects={len(objects)} archives={len(archives)} (whole {len(whole)}) self-symbols={len(self_symbols)} '
	f'frame={",".join(sorted(frame_users)) or "none"}', file=sys.stderr)
