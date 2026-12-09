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

const { runNvim, COLORSCHEMES, NVIM_VERSION } = await import('./nvim.ts');

const enc = new TextEncoder();
const dec = new TextDecoder();

function createMockIO(filesInit = {}, keys = [], { cols = 80, rows = 24, exec } = {}) {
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
		env: { TERM: 'xterm-256color', COLORTERM: 'truecolor', HOME: '/home/user' },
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
		...(exec ? { exec } : {}),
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

test('nvim --version and --help', async () => {
	const v = createMockIO();
	assert.equal((await runNvim(['--version'], v.io)).status, 0);
	assert.match(v.allOutput(), new RegExp(`NVIM v${NVIM_VERSION.replace(/\./g, '\\.')}`));

	const h = createMockIO();
	assert.equal((await runNvim(['--help'], h.io)).status, 0);
	assert.match(h.allOutput(), /Usage:/);
	assert.match(h.allOutput(), /nvim \[options\]/);
});

test('nvim intro screen and truecolor statusline when launched with no file', async () => {
	const m = createMockIO({}, [':q\r']);
	const res = await runNvim([], m.io);
	assert.equal(res.status, 0);
	assert.deepEqual(m.rawHistory, [true, false]);
	const out = m.allOutput();
	assert.match(out, /NVIM v0\.10\.4/);
	assert.match(out, /Nvim is open source and freely distributable/);
	assert.match(out, /:help/);
	assert.match(out, /:checkhealth/);
	assert.match(out, /:q/);
	assert.match(out, /NORMAL/);
	assert.match(out, /\[No Name\]/);
	assert.match(out, /\x1b\[38;2;/);
	assert.match(out, /48;2;/);
});

test('nvim modal editing: insert, replace, motions, undo/redo, dot-repeat, :wq', async () => {
	const m = createMockIO(
		{ '/home/user/app.ts': 'function add(a, b) {\n  return a + b;\n}\n' },
		[
			'f(',              // jump to '('
			'%',               // jump to matching ')'
			'a', ': number', '\x1b',
			'j', '^',          // line 2 first non-blank ('return')
			'R', 'RET', '\x7f', '\x1b', // Replace 'ret' -> 'RET' then Backspace restores 't' -> 'REturn'
			'u',               // undo replace
			'\x12',            // Ctrl-r redo replace
			'u',               // undo replace again so line 2 is clean
			'gg', 'O', '// math', '\x1b',
			'G', 'o', '// eof', '\x1b',
			':wq\r',
		],
	);
	const res = await runNvim(['app.ts'], m.io);
	assert.equal(res.status, 0);
	assert.equal(
		m.fileText('/home/user/app.ts'),
		'// math\nfunction add(a, b): number {\n  return a + b;\n}\n// eof\n',
	);
	const out = m.allOutput();
	assert.match(out, /INSERT/);
	assert.match(out, /REPLACE/);
	assert.match(out, /typescript/);
	assert.match(out, /\x1b\[35m/); // TS syntax colors from syntax.ts
});

test('nvim visual, visual-line, and visual-block editing', async () => {
	const m = createMockIO(
		{ '/home/user/block.txt': 'foo 1\nfoo 2\nfoo 3\nremove line\n' },
		[
			'\x16',            // Ctrl-v -> V-BLOCK
			'jj',              // select 3 rows
			'll',              // select 'foo'
			'd',               // delete 'foo' block
			'\x16',            // Ctrl-v -> V-BLOCK
			'jj',
			'I', 'bar', '\x1b', // block insert 'bar' on all 3 lines
			'G',               // last line ('remove line')
			'V', 'd',          // V-LINE delete last line
			':wq\r',
		],
	);
	const res = await runNvim(['block.txt'], m.io);
	assert.equal(res.status, 0);
	assert.equal(m.fileText('/home/user/block.txt'), 'bar 1\nbar 2\nbar 3\n');
	const out = m.allOutput();
	assert.match(out, /V-BLOCK/);
	assert.match(out, /V-LINE/);
});

test('nvim operators, text objects (iw, i", i(, i{, i[, it), case, and gc comment toggle', async () => {
	const m = createMockIO(
		{
			'/home/user/objs.js': [
				'const word = "hello world";',
				'const arr = [1, 2, 3];',
				'call(arg1, arg2);',
				'const html = "<span>old</span>";',
				'const lower = "abc";',
				'const obj = { a: 1 };',
				'let keep = 1;',
			].join('\n') + '\n',
		},
		[
			'0', 'f"', 'ci"', 'hi', '\x1b',        // replace inside double quotes -> "hi"
			'j', '0', 'f[', 'ci[', '9', '\x1b',    // replace inside brackets -> [9]
			'j', '0', 'f(', 'ci(', 'x', '\x1b',    // replace inside parens -> (x)
			'j', '0', 'f>', 'l', 'cit', 'new', '\x1b', // replace inside HTML tag -> <span>new</span>
			'j', '0', 'f"', 'l', 'gUi"',           // uppercase inside quotes -> "ABC"
			'j', '0', 'f{', 'di{',                 // delete inside braces -> {}
			'j', 'gcc',                            // comment toggle last line -> // let keep = 1;
			':wq\r',
		],
	);
	const res = await runNvim(['objs.js'], m.io);
	assert.equal(res.status, 0);
	assert.equal(
		m.fileText('/home/user/objs.js'),
		[
			'const word = "hi";',
			'const arr = [9];',
			'call(x);',
			'const html = "<span>new</span>";',
			'const lower = "ABC";',
			'const obj = {};',
			'// let keep = 1;',
		].join('\n') + '\n',
	);
});

test('nvim registers, macros, and marks', async () => {
	const m = createMockIO(
		{ '/home/user/reg.txt': 'alpha\nbeta\ngamma\n' },
		[
			'ma',              // mark 'a' on line 1
			'"ayy',            // yank line 1 into register a
			'G',               // line 3
			'"ap',             // paste register a below line 3
			"'a",              // jump back to mark a (line 1)
			'qb', 'A!', '\x1b', 'j', 'q', // record macro b: append '!' and move down
			'@b',              // replay on line 2
			'@@',              // replay on line 3
			':wq\r',
		],
	);
	const res = await runNvim(['reg.txt'], m.io);
	assert.equal(res.status, 0);
	assert.equal(m.fileText('/home/user/reg.txt'), 'alpha!\nbeta!\ngamma!\nalpha\n');
});

test('nvim search, word search (*), and :%s/pat/rep/g substitute', async () => {
	const m = createMockIO(
		{ '/home/user/search.txt': 'cat dog cat\nbird cat\ndog cat\n' },
		[
			'*',               // search word under cursor ('cat')
			'n',               // next 'cat'
			':%s/cat/fox/g\r',
			':wq\r',
		],
	);
	const res = await runNvim(['search.txt'], m.io);
	assert.equal(res.status, 0);
	assert.equal(m.fileText('/home/user/search.txt'), 'fox dog fox\nbird fox\ndog fox\n');
});

test('nvim buffers, splits, tabs, :checkhealth, :help, and :!cmd', async () => {
	let ranCmd = '';
	const m = createMockIO(
		{
			'/home/user/one.txt': 'first\n',
			'/home/user/two.txt': 'second\n',
		},
		[
			':vsp two.txt\r',      // vertical split with two.txt
			'A!', '\x1b',          // edit two.txt -> 'second!'
			':w\r',                // save two.txt
			'\x17h',               // Ctrl-w h -> back to one.txt
			'A?', '\x1b',          // edit one.txt -> 'first?'
			':w\r',                // save one.txt
			':ls\r',               // list buffers
			':tabnew\r',           // open new tab
			'gt',                  // next tab
			'gT',                  // prev tab
			':checkhealth\r',      // open health split
			':q\r',                // close health split
			':help\r',             // open help split
			':q\r',                // close help split
			':!echo hi\r',         // shell command
			':qa\r',               // quit all
		],
		{
			exec: async (cmd) => {
				ranCmd = cmd;
				return { output: 'hi\n', status: 0 };
			},
		},
	);
	const res = await runNvim(['one.txt'], m.io);
	assert.equal(res.status, 0);
	assert.equal(m.fileText('/home/user/one.txt'), 'first?\n');
	assert.equal(m.fileText('/home/user/two.txt'), 'second!\n');
	assert.equal(ranCmd, 'echo hi');
	const out = m.allOutput();
	assert.match(out, /health#nvim#check/);
	assert.match(out, /Neovim Reference Manual/);
	assert.match(out, /│/); // vertical split border
});

test('nvim :set options and built-in colorschemes', async () => {
	const schemeNames = Object.keys(COLORSCHEMES);
	assert.deepEqual(schemeNames.sort(), ['catppuccin', 'default', 'gruvbox', 'habamax', 'nord', 'tokyonight']);

	const m = createMockIO(
		{ '/home/user/opts.txt': 'line 1\nline 2\nline 3\n' },
		[
			':set nu rnu cul ts=4 sw=2 et wrap ic hls\r',
			':colorscheme tokyonight\r',
			':colorscheme catppuccin\r',
			':colorscheme gruvbox\r',
			':colorscheme nord\r',
			':colorscheme habamax\r',
			':colorscheme default\r',
			':q\r',
		],
	);
	const res = await runNvim(['opts.txt'], m.io);
	assert.equal(res.status, 0);
	const out = m.allOutput();
	assert.match(out, /colorscheme tokyonight/);
	assert.match(out, /colorscheme catppuccin/);
	assert.match(out, /colorscheme gruvbox/);
	assert.match(out, /colorscheme nord/);
	assert.match(out, /colorscheme habamax/);
	// Verify truecolor tokyonight NORMAL badge RGB (122,162,247) appeared
	assert.match(out, /48;2;122;162;247/);
});

test('nvim DiffRenderer coalescing and sub-millisecond frame latency', async () => {
	const lines = [];
	for (let i = 0; i < 500; i++) {
		lines.push(`export const item_${i}: number = ${i}; // row ${i}`);
	}
	const content = lines.join('\n') + '\n';

	// Coalesced chunk: 15 Down arrows in one chunk -> 2 frames total (initial + coalesced)
	const coalesced = createMockIO({ '/home/user/big.ts': content }, ['\x1b[B'.repeat(15), ':q\r']);
	const cRes = await runNvim(['big.ts'], coalesced.io);
	assert.equal(cRes.renderer.stats.totalFrames, 2);

	// Single arrow move without scroll -> <= 2 dirty lines
	const single = createMockIO({ '/home/user/big.ts': content }, ['\x1b[B', ':q\r']);
	const sRes = await runNvim(['big.ts'], single.io);
	assert.ok(sRes.renderer.stats.dirtyLines <= 2, `expected <= 2 dirty lines, got ${sRes.renderer.stats.dirtyLines}`);

	// Latency benchmark: 100 Down arrows
	const N = 100;
	const seq = Array.from({ length: N }, () => '\x1b[B');
	const perfMock = createMockIO({ '/home/user/perf.ts': content }, [...seq, ':q\r']);
	const t0 = performance.now();
	await runNvim(['perf.ts'], perfMock.io);
	const avgMs = (performance.now() - t0) / N;
	assert.ok(avgMs < 1.0, `nvim avg arrow latency ${avgMs.toFixed(3)}ms exceeded 1ms`);
});
