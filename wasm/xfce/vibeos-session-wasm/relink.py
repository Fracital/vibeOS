#!/usr/bin/env python3
# Rewrites a program's saved browser link (the link script its own build
# wrote, build-<app>-wasm.sh) into the link of a process of the vibeOS
# session runtime (build-vibeos-session-wasm.sh stage 3):
#  - the process runtime objects of the saved link (vibeos-proc.o,
#    gspawn-posix.o, vibeos-user.o, musl's passwd lookup, the GTK frame,
#    whichever it had) are replaced by the session's, compiled from
#    wasm/xfce/session-wasm/proc;
#  - the data package (--preload-file) goes: every process gets the one
#    root file system of the session page (proc-worker.js);
#  - IDBFS and NODEFS go: /home/xfce is the kernel's shared file system;
#  - the kernel file descriptor wraps and vibeos-kfd.js come in;
#  - -Wl,--export-dynamic goes (see drop_flags).
# Everything else (the program's own objects, archives, -s settings,
# --wrap of GTK's init and of the passwd lookup) stays as the saved link has
# it. Prints the new link as a bash script on stdout.
#
# Usage: relink.py SCRIPT CWD OUT_JS KFD_JS RUNTIME_OBJS WRAPS FRAME_OBJ [ADD_FRAME] [EXTRA_EXPORTS]
#   RUNTIME_OBJS and WRAPS are space separated; FRAME_OBJ replaces the
#   saved link's vibeos-gtk-frame.o. With ADD_FRAME 1 a saved link that has
#   none gets it, with the gtk_init wraps it needs (vibeos-gtk-frame.c):
#   the shell programs (xfce4-panel, xfdesktop, xfce4-session) were linked
#   for pages of their own, where no window manager drew their dialogs.
import os
import re
import shlex
import sys

script, cwd, out_js, kfd_js, runtime_objs, wraps, frame_obj = sys.argv[1:8]
add_frame = len(sys.argv) > 8 and sys.argv[8] == '1'
extra_exports = sys.argv[9].split(',') if len(sys.argv) > 9 and sys.argv[9] else []
runtime_objs = runtime_objs.split()
wraps = wraps.split()

tokens = None
for line in open(script).read().replace('\\\n', ' ').splitlines():
	line = line.strip()
	if line.startswith('emcc ') or line.startswith('em++ '):
		if tokens is not None:
			sys.exit(f'{script}: more than one link command')
		tokens = shlex.split(line)
if tokens is None:
	sys.exit(f'{script}: no emcc command')

# A saved link names its inputs by absolute path, in the checkout whose
# build wrote it. They are read from this checkout's .parity instead: in the
# checkout that wrote them nothing changes, and a checkout with its own
# build of a dependency (a private GTK chain in a worktree whose other
# .parity entries lead to the main checkout) links that build, not the one
# the saved link was made against.
parity = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))), '.parity') + '/'
# Match through the innermost .parity component of each absolute path.
# A worktree itself can live under an outer .parity scratch directory.
# Matching the first component and then the inner one duplicated the
# scratch checkout in every saved input path.
tokens = [re.sub(r'(?:/[^/\s,=:]+)+/\.parity/', lambda m: parity, t) for t in tokens]
# Meson resolved the xfce4-session diagnostic's uninstalled .pc through the
# diagnostic/ symlink, so a link names the timestamped run it was made
# against; every xfce-deps run publishes a new one and prunes the old
tokens = [re.sub(r'/xfce-deps/diagnostic-runs/[^/]+/', '/xfce-deps/diagnostic/', t) for t in tokens]

runtime_names = {'vibeos-proc.o', 'vibeos-proc-poll.o', 'vibeos-kfd.o', 'vibeos-kpipe.o', 'vibeos-user.o', 'gspawn-posix.o'}
drop_wraps = set(wraps) | {'exit'}
drop_libs = {'-lidbfs.js', '-lnodefs.js'}
# Meson links xfce4-panel with export_dynamic for its plugins' shared
# objects. A session process loads no other module and finds its own
# functions through the self-dlsym table, so the flag only made Emscripten
# export every function and write a JavaScript wrapper for each (the panel's
# loader was 3 MB, ten times the others) and kept all of them in the module.
drop_flags = {'-Wl,--export-dynamic', '-rdynamic'}
drop_methods = {'IDBFS', 'NODEFS'}

out = [tokens[0]]
inserted = False
had_frame = False
incoming = []
gtk = '-lvibeos-broadway-wasm-client' in tokens
i = 1
while i < len(tokens):
	t = tokens[i]
	# the saved script's own "$@" (extra arguments of that build)
	if t == '$@':
		i += 1
		continue
	if t in ('--preload-file', '--embed-file', '--js-library'):
		i += 2
		continue
	if t == '-o':
		out += ['-o', out_js]
		i += 2
		continue
	base = os.path.basename(t)
	if t.endswith('.o') and (base in runtime_names or re.fullmatch(r'musl-passwd-[a-z_]+\.o', base)):
		if not inserted:
			out += runtime_objs
			inserted = True
		i += 1
		continue
	if t.endswith('.o') and base == 'vibeos-gtk-frame.o':
		out.append(frame_obj)
		had_frame = True
		i += 1
		continue
	if t in drop_libs or t in drop_flags:
		i += 1
		continue
	m = re.fullmatch(r'-Wl,--wrap=([A-Za-z0-9_]+)', t)
	if m and m.group(1) in drop_wraps:
		i += 1
		continue
	if t.startswith('-sEXPORTED_RUNTIME_METHODS='):
		methods = [x for x in t.split('=', 1)[1].split(',') if x and x not in drop_methods]
		for need in ('FS', 'ENV', 'HEAPU8', 'UTF8ToString'):
			if need not in methods:
				methods.append(need)
		out.append('-sEXPORTED_RUNTIME_METHODS=' + ','.join(methods))
		i += 1
		continue
	if t.startswith('-sINCOMING_MODULE_JS_API='):
		incoming = [x for x in t.split('=', 1)[1].strip('[]').split(',') if x]
		i += 1
		continue
	if t.startswith('-sEXPORTED_FUNCTIONS='):
		funcs = [x for x in t.split('=', 1)[1].split(',') if x]
		for need in ['_main', '_malloc', '_free'] + (['_broadway_wasm_client_deliver'] if gtk else []) + extra_exports:
			if need not in funcs:
				funcs.append(need)
		out.append('-sEXPORTED_FUNCTIONS=' + ','.join(funcs))
		i += 1
		continue
	out.append(t)
	i += 1
if not inserted:
	at = out.index('-o') + 2
	out[at:at] = runtime_objs
frame_wraps = []
if add_frame and not had_frame and gtk:
	at = out.index('-o') + 2
	out[at:at] = [frame_obj]
	had_frame = True
	existing_wraps = set()
	for token in out:
		match = re.fullmatch(r'-Wl,--wrap=([A-Za-z0-9_]+)', token)
		if match:
			existing_wraps.add(match.group(1))
	frame_wraps = [w for w in ('gtk_init', 'gtk_init_check', 'gtk_init_with_args') if w not in existing_wraps]
for need in ('-sEXIT_RUNTIME=1', '-sMODULARIZE=1'):
	if need not in out:
		out.append(need)
# what proc-worker.js passes to the factory: without mainScriptUrlOrBlob a
# program's pthread workers would load proc-worker.js instead of its script,
# and instantiateWasm takes the module the page compiled once (proc-kernel.mjs)
for need in ('arguments', 'thisProgram', 'locateFile', 'mainScriptUrlOrBlob', 'instantiateWasm', 'print', 'printErr', 'preRun', 'onExit', 'onAbort'):
	if need not in incoming:
		incoming.append(need)
out.append('-sINCOMING_MODULE_JS_API=[' + ','.join(incoming) + ']')
# a setting repeated with the same value (the saved links carry
# -sPTHREAD_POOL_SIZE=4 once per pkg-config package) is kept once, at its
# last place, which is the one emcc honours
last = {t: n for n, t in enumerate(out) if t.startswith('-s') and '=' in t}
out = [t for n, t in enumerate(out) if not (t.startswith('-s') and '=' in t) or last[t] == n]
out += ['-Wl,--wrap=' + w for w in ['exit'] + wraps + frame_wraps]
out += ['--js-library', kfd_js]

# relative objects of the saved link are relative to its build directory
missing = [t for t in out if t.endswith(('.o', '.a')) and not t.startswith('-') and not os.path.exists(os.path.join(cwd, t))]
if missing:
	sys.exit(f'{script}: missing link inputs: {missing[:5]}')

print('#!/usr/bin/env bash')
print(f'# session runtime link of {os.path.basename(out_js)[:-3]}, from {script} (relink.py)')
print('set -euo pipefail')
print('cd ' + shlex.quote(cwd))
print(shlex.join(out))
print(f'# gtk={int(gtk)} frame={int(had_frame)}', file=sys.stderr)
