import assert from 'node:assert/strict';
import test from 'node:test';
import { echoMain } from '../coreutils/echo.ts';
import { bbProcessEscapeSequence } from '../libbb/process_escape_sequence.ts';

const bytes = (s) => new TextEncoder().encode(s);
const invoke = async (args, write) => {
	const stdout = [];
	const stderr = [];
	const ctx = {
		appletName: 'echo',
		strerror: (errno) => ({8: 'Bad file descriptor', 51: 'No space left on device'})[errno],
		write: async (fd, b) => {
			const n = write ? await write(fd, b) : b.length;
			if (n > 0) (fd === 1 ? stdout : stderr).push(...b.slice(0, n));
			return n;
		},
	};
	const status = await echoMain(['echo', ...args].map(bytes), ctx);
	return { stdout, stderr, status };
};

const cases = [
	[[], [10]],
	[['hello', 'world'], [...bytes('hello world\n')]],
	[['-n', 'hello'], [...bytes('hello')]],
	[['-e', '-E', 'a\\nb'], [...bytes('a\nb\n')]],
	[['-E', 'a\\nb'], [...bytes('a\\nb\n')]],
	[['-neZ', 'word'], [...bytes('-neZ word\n')]],
	[['-', '-n'], [...bytes('- -n\n')]],
	[['-e', 'a\\cstop', 'never'], [97]],
	[['-e', '\\0\\0777\\xFF\\xg\\8\\'], [0, 63, 55, 255, 92, 120, 103, 92, 56, 92, 10]],
	[['-e', '\\a\\b\\e\\f\\n\\r\\t\\v\\\\'], [7, 8, 27, 12, 10, 13, 9, 11, 92, 10]],
	[['-e', '\\123\\400\\x1'], [83, 32, 48, 1, 10]],
	[['caf\u00e9', '\u2603'], [...bytes('caf\u00e9 \u2603\n')]],
];

test('echo fancy options and raw output', async () => {
	for (const [args, stdout] of cases) assert.deepEqual(await invoke(args), { stdout, stderr: [], status: 0 }, JSON.stringify(args));
});

test('echo retries EINTR, handles partial writes', async () => {
	let calls = 0;
	assert.deepEqual(await invoke(['abcd'], async (fd, b) => ++calls === 1 ? -27 : Math.min(2, b.length)),
		{ stdout: [...bytes('abcd\n')], stderr: [], status: 0 });
});

test('echo write failure and partial write return 1 and diagnostic', async () => {
	assert.deepEqual(await invoke(['abcd'], async (fd, b) => fd === 1 ? -8 : b.length),
		{ stdout: [], stderr: [...bytes('echo: write error: Bad file descriptor\n')], status: 1 });
	let first = true;
	assert.deepEqual(await invoke(['abcd'], async (fd, b) => {
		if (fd === 2) return b.length;
		if (first) { first = false; return 2; }
		return -51;
	}), { stdout: [97, 98], stderr: [...bytes('echo: write error: No space left on device\n')], status: 1 });
});

test('invalid escape pointer not consumed', () => {
	assert.deepEqual(bbProcessEscapeSequence(bytes('x!'), 0), { value: 92, ptr: 0 });
	assert.deepEqual(bbProcessEscapeSequence(bytes('q'), 0), { value: 92, ptr: 0 });
});

test('echo matches shipped BusyBox wasm stdout, stderr and wait status', async () => {
	const { readFile } = await import('node:fs/promises');
	const fixture = JSON.parse(await readFile(new URL('wasm-echo-reference.json', import.meta.url), 'utf8'));
	assert.deepEqual(fixture.cases.map(row => row.args), cases.map(([args]) => args));
	for (const row of fixture.cases) {
		const { stdout, stderr, status } = await invoke(row.args);
		assert.deepEqual({ stdout, stderr, waitStatus: status << 8 },
			{ stdout: row.stdout, stderr: row.stderr, waitStatus: row.waitStatus }, JSON.stringify(row.args));
	}
});
