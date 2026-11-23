// vibeOS: the terminal runtime's test page (wasm/xfce/terminal-wasm).
//
// ?test=pty (default)  pty-test (a terminal emulator) starts pty-child
//                      over a pty: vfork (), execve (), setsid (), the
//                      controlling terminal, the line discipline, SIGWINCH,
//                      VINTR, pipes; every check is a PASS/FAIL line.
// ?test=shell          the page itself is the terminal: it opens a pty,
//                      starts BusyBox sh on the slave as a session leader
//                      with the slave as its controlling terminal, and
//                      exposes window.vibeosPty.type (text) and .screen ()
//                      for the smoke.
import { ProcKernel } from './proc-kernel.mjs';
import { IOC } from './kernel-tty.mjs';

const query = new URLSearchParams(location.search);
const test = query.get('test') || 'pty';
const logEl = document.getElementById('log');
const lines = [];
const log = (text)=>{
	lines.push(text);
	logEl.textContent += `${text}\n`;
};
const state = { lines, done: null, output: '' };
window.vibeosPty = state;

const programs = {
	'pty-test': { script: 'pty-test.js', factory: 'create_pty_test' },
	'pty-child': { script: 'pty-child.js', factory: 'create_pty_child' },
	busybox: { script: 'busybox.js', factory: 'create_busybox' }
};
const kernel = new ProcKernel({ programs, log });
state.kernel = kernel;

const env = ['HOME=/home/xfce', 'PATH=/bin:/usr/bin', 'TERM=xterm-256color', 'LANG=C.UTF-8', 'USER=xfce', 'SHELL=/bin/sh'];

async function runPtyTest() {
	const pid = kernel.spawn({ path: 'pty-test', argv: ['pty-test'], envp: env, cwd: '/' });
	const status = await kernel.exited(pid);
	state.done = { status, pass: lines.filter((l)=>l.includes('PASS ')).length, fail: lines.filter((l)=>l.includes('FAIL ')).length };
}

function runShell() {
	const decoder = new TextDecoder();
	const pty = kernel.openpt({
		onData: (bytes)=>{
			state.output += decoder.decode(bytes, { stream: true });
		},
		onEnd: ()=>{
			state.ended = true;
		}
	});
	const rows = Number(query.get('rows') || 24);
	const cols = Number(query.get('cols') || 80);
	kernel.pageIoctl(pty.m.id, IOC.TIOCSWINSZ, 0, new Uint8Array(new Uint16Array([rows, cols, 0, 0]).buffer));
	// the slave for the shell: held by the page only until the shell has it
	const slave = kernel.openSlave(kernel.page, pty, 0o400);
	const pid = kernel.spawn({
		path: 'busybox', argv: ['-sh'], envp: env, cwd: '/home/xfce',
		fds: [0, 1, 2].map((fd)=>({ fd, id: slave, flags: 2 })), program: 'busybox'
	});
	const shell = kernel.procs.get(pid);
	kernel.acquireCtty(shell, pty);
	kernel.release(kernel.page, slave);
	state.pid = pid;
	state.pty = pty;
	state.type = (text)=>kernel.pageWrite(pty.m.id, new TextEncoder().encode(text));
	state.resize = (r, c)=>kernel.pageIoctl(pty.m.id, IOC.TIOCSWINSZ, 0, new Uint8Array(new Uint16Array([r, c, 0, 0]).buffer));
	kernel.exited(pid).then((status)=>{
		state.done = { status };
	});
}

try {
	if(test === 'shell')runShell();
	else await runPtyTest();
} catch (err) {
	log(`pty-page: FAIL ${err && err.stack ? err.stack : err}`);
	state.done = { error: String(err) };
}
