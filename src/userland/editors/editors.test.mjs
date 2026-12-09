import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, nextResolve) {
		if (/^\.\/(screen|buffer|syntax|nano|vi|nvim)$/.test(specifier) || specifier === '../registry' || specifier === '../input') {
			return nextResolve(specifier + '.ts', context);
		}
		return nextResolve(specifier, context);
	},
});

const { runNano } = await import('./nano.ts');
const { runVi } = await import('./vi.ts');
const { CommandRegistry } = await import('../registry.ts');
const { registerCommands } = await import('./editors.command.ts');

const enc = new TextEncoder();
const dec = new TextDecoder();

function createMockIO(filesInit = {}, keys = [], { cols = 80, rows = 24 } = {}) {
	const files = new Map();
	for (const [k, v] of Object.entries(filesInit)) {
		files.set(k, typeof v === 'string' ? enc.encode(v) : v);
	}
	const queue = keys.map(k => (typeof k === 'string' ? enc.encode(k) : k));
	let qIdx = 0;
	const writes = [];
	const errors = [];
	const rawHistory = [];
	const abort = new AbortController();

	const io = {
		cwd: '/home/user',
		env: { TERM: 'xterm-256color', HOME: '/home/user' },
		signal: abort.signal,
		async isatty() { return true; },
		async setRawMode(raw) { rawHistory.push(raw); },
		async getWinSize() { return { cols, rows }; },
		onResize() { return () => {}; },
		async read() {
			if (qIdx >= queue.length) return null;
			return queue[qIdx++];
		},
		async write(data) {
			writes.push(typeof data === 'string' ? data : dec.decode(data));
		},
		async error(data) {
			errors.push(typeof data === 'string' ? data : dec.decode(data));
		},
		async readFile(path) {
			const b = files.get(path);
			if (!b) throw Object.assign(Error('ENOENT'), { code: 'ENOENT' });
			return b;
		},
		async writeFile(path, data) {
			files.set(path, data.slice());
		},
		async stat(path) {
			const b = files.get(path);
			if (!b) return null;
			return { isFile: true, isDirectory: false, size: b.length };
		},
		resolvePath(p) {
			return p.startsWith('/') ? p : '/home/user/' + p;
		},
	};

	return {
		io,
		files,
		writes,
		errors,
		rawHistory,
		fileText(path) {
			const b = files.get(path);
			return b ? dec.decode(b) : undefined;
		},
		allOutput() {
			return writes.join('');
		},
	};
}

test('nano --version and --help', async () => {
	const v = createMockIO();
	const vr = await runNano(['--version'], v.io);
	assert.equal(vr.status, 0);
	assert.match(v.allOutput(), /GNU nano, version 8\.2/);

	const h = createMockIO();
	const hr = await runNano(['--help'], h.io);
	assert.equal(hr.status, 0);
	assert.match(h.allOutput(), /Usage: nano/);
});

test('nano open, edit, undo/redo, save, and quit', async () => {
	const m = createMockIO(
		{ '/home/user/notes.txt': 'hello world\nsecond line\n' },
		[
			'\x1b[B',       // Down -> line 2
			'\x05',         // Ctrl+E -> end of line 2
			'!',            // type '!'
			'\x1bu',        // Alt+U -> undo
			'\x1be',        // Alt+E -> redo
			'\x0f',         // Ctrl+O -> Write Out
			'\r',           // Confirm filename
			'\x18',         // Ctrl+X -> Exit
		],
	);
	const res = await runNano(['notes.txt'], m.io);
	assert.equal(res.status, 0);
	assert.deepEqual(m.rawHistory, [true, false]);
	assert.equal(m.fileText('/home/user/notes.txt'), 'hello world\nsecond line!\n');
	assert.match(m.allOutput(), /GNU nano 8\.2/);
	assert.match(m.allOutput(), /Write Out/);
});

test('nano unsaved-changes confirmation (Y/N)', async () => {
	// Discard changes with N
	const discard = createMockIO(
		{ '/home/user/a.txt': 'original\n' },
		['X', '\x18', 'n'],
	);
	await runNano(['a.txt'], discard.io);
	assert.equal(discard.fileText('/home/user/a.txt'), 'original\n');
	assert.match(discard.allOutput(), /Save modified buffer\?/);

	// Save changes with Y + Enter
	const save = createMockIO(
		{ '/home/user/a.txt': 'original\n' },
		['X', '\x18', 'y', '\r'],
	);
	await runNano(['a.txt'], save.io);
	assert.equal(save.fileText('/home/user/a.txt'), 'Xoriginal\n');
});

test('nano cut, paste, search, replace all, and goto line', async () => {
	const m = createMockIO(
		{ '/home/user/code.js': 'const foo = 1;\nconst bar = 2;\nconst foo2 = 3;\n' },
		[
			'\x0b',               // Ctrl+K cut line 1
			'\x1b[B',             // Down
			'\x15',               // Ctrl+U paste line 1 before line 3
			'\x1c',               // Ctrl+\ replace
			'foo\r',              // find 'foo'
			'baz\r',              // replace with 'baz'
			'a',                  // All
			'\x1f',               // Ctrl+_ Go To Line
			'2\r',                // line 2
			'\x03',               // Ctrl+C Location
			'\x0f', '\r',         // Save
			'\x18',               // Exit
		],
	);
	const res = await runNano(['-l', 'code.js'], m.io);
	assert.equal(res.status, 0);
	assert.equal(
		m.fileText('/home/user/code.js'),
		'const bar = 2;\nconst baz = 1;\nconst baz2 = 3;\n',
	);
	assert.match(m.allOutput(), /line 2\/3/);
	// Syntax highlighting ANSI escape should be present for JS
	assert.match(m.allOutput(), /\x1b\[35m/);
});

test('nano view mode blocks edits', async () => {
	const m = createMockIO(
		{ '/home/user/ro.txt': 'immutable\n' },
		['a', 'b', 'c', '\x18'],
	);
	await runNano(['-v', 'ro.txt'], m.io);
	assert.equal(m.fileText('/home/user/ro.txt'), 'immutable\n');
	assert.match(m.allOutput(), /Key is invalid in view mode/);
});

test('vi and vim --version and --help', async () => {
	const v = createMockIO();
	assert.equal((await runVi(['--version'], v.io, 'vim')).status, 0);
	assert.match(v.allOutput(), /VIM - Vi IMproved/);

	const vi = createMockIO();
	assert.equal((await runVi(['--help'], vi.io, 'vi')).status, 0);
	assert.match(vi.allOutput(), /Usage: vi/);
});

test('vim insert, motions, operators, undo/redo, dot-repeat, and :wq', async () => {
	const m = createMockIO(
		{ '/home/user/main.ts': 'const a = 1;\nconst b = 2;\nconst c = 3;\n' },
		[
			'j',               // line 2
			'dd',              // delete line 2 ('const b = 2;')
			'p',               // paste below line 3
			'u',               // undo paste
			'\x12',            // Ctrl-R redo paste
			'gg',              // top
			'O',               // open line above
			'// header',       // insert comment
			'\x1b',            // Escape -> Normal
			'G',               // last line
			'A', ' // end', '\x1b',
			':wq\r',
		],
	);
	const res = await runVi(['main.ts'], m.io, 'vim');
	assert.equal(res.status, 0);
	assert.equal(
		m.fileText('/home/user/main.ts'),
		'// header\nconst a = 1;\nconst c = 3;\nconst b = 2; // end\n',
	);
	assert.match(m.allOutput(), /-- INSERT --/);
	assert.match(m.allOutput(), /\x1b\[35m/); // TS syntax highlighting
});

test('vim visual mode, search, and :%s substitute', async () => {
	const m = createMockIO(
		{ '/home/user/sample.txt': 'alpha beta gamma\nalpha delta alpha\nthird line\ndelete me\n' },
		[
			'/delta\r',         // search forward to 'delta'
			've',               // visual select 'delta' (inclusive)
			'd',                // delete 'delta'
			'x',                // delete extra space
			':%s/alpha/omega/g\r',
			'G',                // last line ('delete me')
			'V', 'd',           // visual-line delete last line
			'G',                // now on 'third line'
			'>>',               // indent last line
			':wq\r',
		],
	);
	await runVi(['sample.txt'], m.io, 'vim');
	assert.equal(
		m.fileText('/home/user/sample.txt'),
		'omega beta gamma\nomega omega\n\tthird line\n',
	);
});

test('view mode enforces readonly unless :w!', async () => {
	const m = createMockIO(
		{ '/home/user/readonly.txt': 'line1\n' },
		[
			'A', ' edited', '\x1b',
			':w\r',             // refused with E45
			':q!\r',            // force quit
		],
	);
	await runVi(['readonly.txt'], m.io, 'view');
	assert.equal(m.fileText('/home/user/readonly.txt'), 'line1\n');
	assert.match(m.allOutput(), /E45: 'readonly' option is set/);
});

test('differential dirty-line rendering and coalesced input efficiency', async () => {
	const lines = [];
	for (let i = 0; i < 500; i++) {
		lines.push(`export function fn_${i}(x: number): number { return x + ${i}; }`);
	}
	const content = lines.join('\n') + '\n';

	// Coalesced chunk: 15 Down arrows in ONE chunk should render only 1 frame after initial frame
	const coalesced = createMockIO(
		{ '/home/user/big.ts': content },
		['\x1b[B'.repeat(15), ':q\r'],
	);
	const cRes = await runVi(['big.ts'], coalesced.io, 'vim');
	// Initial frame + 1 coalesced arrow frame (quit doesn't render) = 2 frames total!
	assert.equal(cRes.renderer.stats.totalFrames, 2);

	// Single Down arrow inside viewport without scrolling: only statusline changes (1 dirty line out of 24!)
	const single = createMockIO(
		{ '/home/user/big.ts': content },
		['\x1b[B', ':q\r'],
	);
	const sRes = await runVi(['big.ts'], single.io, 'vim');
	assert.ok(
		sRes.renderer.stats.dirtyLines <= 2,
		`expected <= 2 dirty lines on single arrow move, got ${sRes.renderer.stats.dirtyLines}`,
	);
});

test('arrow-key frame latency is sub-millisecond (< 1ms avg) in nano and vim', async () => {
	const lines = [];
	for (let i = 0; i < 1000; i++) {
		lines.push(`const item_${i} = "value_${i}"; // line ${i}`);
	}
	const content = lines.join('\n') + '\n';
	const N = 100;
	const arrowSeq = [];
	for (let i = 0; i < N; i++) arrowSeq.push('\x1b[B');

	// Benchmark vim
	const vimMock = createMockIO({ '/home/user/perf.js': content }, [...arrowSeq, ':q\r']);
	const t0 = performance.now();
	await runVi(['perf.js'], vimMock.io, 'vim');
	const vimMs = (performance.now() - t0) / N;
	assert.ok(vimMs < 1.0, `vim avg arrow frame latency ${vimMs.toFixed(3)}ms exceeded 1ms`);

	// Benchmark nano
	const nanoMock = createMockIO({ '/home/user/perf.js': content }, [...arrowSeq, '\x18']);
	const t1 = performance.now();
	await runNano(['perf.js'], nanoMock.io);
	const nanoMs = (performance.now() - t1) / N;
	assert.ok(nanoMs < 1.0, `nano avg arrow frame latency ${nanoMs.toFixed(3)}ms exceeded 1ms`);
});

test('editors.command.ts registers nano, nvim, vi, vim, and view', () => {
	const reg = new CommandRegistry();
	registerCommands(reg.registerCommand);
	const files = reg.files({});
	const paths = files.map(f => f.path);
	assert.deepEqual(paths, ['/usr/bin/nano', '/usr/bin/nvim', '/usr/bin/vi', '/usr/bin/view', '/usr/bin/vim']);
});
