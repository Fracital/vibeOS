// VTE 0.76.6 differential test against the actual wasm parser objects.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { writeFileSync } from 'node:fs';
import { Parser, ParserInput, SeqType } from '../../../../.parity/parser-oracle/js/parser-state.js';
import { UTF8Decoder } from '../../../../.parity/parser-oracle/js/utf8.js';

const oracle = resolve('.parity/parser-oracle/oracle.cjs');
const dump = (p, result) => {
	const s = p.seq;
	return [result, p.state, s.type, s.command, s.terminator, s.intermediates,
		s.nIntermediates, s.charset, s.nArgs, s.nFinalArgs, s.introducer, s.st,
		...s.args, s.argStr.len, ...s.argStr.get()].join(',');
};
function traceRaw(units, p) {
	return units.map(cp => dump(p, p.feed(cp)));
}
function traceBytes(units, p) {
	const d = new UTF8Decoder();
	return units.map(byte => {
		const state = d.decode(byte);
		let line = [state, d.codepoint()].join(',') + ':';
		if (state === UTF8Decoder.ACCEPT) {
			line += dump(p, p.feed(d.codepoint()));
		} else if (state === UTF8Decoder.REJECT || state === UTF8Decoder.REJECT_REWIND) {
			d.reset();
			line += dump(p, p.feed(d.codepoint()));
			if (state === UTF8Decoder.REJECT_REWIND) {
				const rewound = d.decode(byte);
				line += ':' + [rewound, d.codepoint()].join(',') + ':';
				if (rewound === UTF8Decoder.ACCEPT)
					line += dump(p, p.feed(d.codepoint()));
				else if (rewound === UTF8Decoder.REJECT) {
					d.reset();
					line += dump(p, p.feed(d.codepoint()));
				}
			}
		}
		return line;
	});
}
function compare(units, mode, unripe = false) {
	const input = mode === 'raw' ? Buffer.alloc(units.length * 4) : Buffer.from(units);
	if (mode === 'raw') units.forEach((cp, i) => input.writeUInt32LE(cp, i * 4));
	const inputFile = resolve('.parity/parser-oracle/input.bin');
	writeFileSync(inputFile, input);
	const args = [oracle, mode, inputFile];
	if (unripe) args.push('unripe');
	const r = spawnSync(process.execPath, args, { encoding: 'utf8', maxBuffer: 96 * 1024 * 1024 });
	assert.equal(r.status, 0, String(r.error ?? r.stderr));
	const expected = r.stdout.trimEnd().split('\n');
	const p = new Parser();
	p.setDispatchUnripe(unripe);
	const actual = mode === 'raw' ? traceRaw(units, p) : traceBytes(units, p);
	assert.equal(actual.length, expected.length);
	for (let i = 0; i < units.length; i++) {
		assert.equal(actual[i], expected[i], `offset ${i}, unit 0x${units[i].toString(16)}, context ${units.slice(Math.max(0, i-15), i+1).map(x=>x.toString(16)).join(' ')}`);
	}
}
const bytes = s => [...Buffer.from(s)];
const raw = s => [...s].map(c => c.codePointAt(0));
const range = (a, b) => Array.from({ length: b-a+1 }, (_, i) => a+i);
const concatCases = (cases) => cases.flatMap(c => [0x18, ...c]);

test('all C0, C1, ESC and intermediate final combinations', () => {
	const cases = range(0, 255).map(c => [c]);
	for (const first of [null, ...range(0x20,0x2f)]) {
		for (const final of range(0x30,0x7e))
			cases.push([0x1b, ...(first === null ? [] : [first]), final]);
	}
	compare(concatCases(cases), 'raw');
});
test('CSI and DCS final/parameter/intermediate combinations', () => {
	const cases = [];
	for (const intro of [0x9b,0x90]) {
		for (const param of [null,...range(0x3c,0x3f)]) {
			for (const intermediate of [null,...range(0x20,0x2f)]) {
				for (const final of range(0x40,0x7e)) {
					cases.push([intro, ...(param === null ? [] : [param]), 0x31, 0x3a, 0x32,
						...(intermediate === null ? [] : [intermediate]), final, ...(intro === 0x90 ? [0x9c] : [])]);
				}
			}
		}
	}
	// Keep peak trace memory under the coordinator allocation.
	for (let i=0; i<cases.length; i+=2000)
		compare(concatCases(cases.slice(i,i+2000)), 'raw', true);
});
test('charset multibyte designation, parameter saturation and malformed strings', () => {
	const cases = [];
	for (const first of [0x24,0x25,0x28,0x29,0x2a,0x2b,0x2d,0x2e,0x2f])
		for (const second of range(0x20,0x2f))
			for (const final of range(0x30,0x7e))
				cases.push([0x1b, first, second, final]);
	for (let i=0; i<cases.length; i+=2000)
		compare(concatCases(cases.slice(i,i+2000)), 'raw');
	compare(raw('\x1b[999999999999m\x1b['+'1;'.repeat(31)+'2m\x1b['+';'.repeat(32)+'m\x1b[38:2::255:0:0m\x1b]0;title\x07\x9dfoo\x9c\x9dfoo\x1b\\\x1bP$qtest\x1b\\\x1b]a\x1b[31m'), 'raw');
});
test('UTF8 decoder, malformed bytes, C1 via UTF8 and terminal traffic', () => {
	const data = [
		...bytes('hello\r\n\x1b[31mred\x1b[0m 日本語 e\u0301 😀\x1b]0;window\x07\x1b[?1049h\x1b[?1049l'),
		...range(0,255), 0xf0,0x80,0xe2,0x1b,0x5b,0x6d,0xed,0xa0,0x80,0xc2,0x9b,0x31,0x6d,
		...bytes('𐀀\u009dtitle\u009c')
	];
	compare(data, 'bytes');
});
test('seeded raw and byte streams', () => {
	let state = 0x6e624eb7;
	function next() {
		state ^= state << 13;
		state ^= state >>> 17;
		state ^= state << 5;
		return state >>> 0;
	}
	compare(Array.from({length: 16000}, () => next() & 255), 'bytes');
	compare(Array.from({length: 16000}, () => next() % 3 ? next() & 255 : next() % 0x110000), 'raw');
});
test('bounded OSC/DCS argument storage and overrun recovery', () => {
	compare(raw('\x1b]'+ 'x'.repeat(4097) + '\x1b\\\x1b[31m'), 'raw');
	compare(raw('\x1bP$q'+ 'x'.repeat(4097) + '\x1b\\\x1b[31m'), 'raw');
});

test('streaming input preserves every chunk boundary and sequence helpers', () => {
	const input = Buffer.from([...bytes('a\x1b[38:2::255:0:0m😀\x1b]0;title\x07'), 0xe2, 0x1b, 0x5b, 0x6d, 0xf0]);
	const baseline = new ParserInput();
	const expected = [];
	const snapshot = (result, seq) => [
		result, seq.type(), seq.command(), seq.terminator(), seq.intermediates(),
		seq.size(), seq.sizeFinal(), seq.stringUtf8(), seq.st(),
		Array.from({length: seq.size()}, (_, i) => [seq.param(i), seq.paramNonfinal(i), seq.paramDefault(i)])
	];
	baseline.feed(input, (result, seq) => expected.push(snapshot(result, seq)));
	const eos = [];
	baseline.flush(cp => eos.push(cp));
	assert.deepEqual(eos, [0xfffd]);
	assert(expected.some(row => row[0] === SeqType.CSI && row[5] === 6));
	assert(expected.some(row => row[0] === SeqType.OSC && row[7] === '0;title'));
	for (let split = 0; split <= input.length; split++) {
		const p = new ParserInput(), actual = [];
		p.feed(input.subarray(0, split), (result, seq) => actual.push(snapshot(result, seq)));
		p.feed(input.subarray(split), (result, seq) => actual.push(snapshot(result, seq)));
		assert.deepEqual(actual, expected, 'split at '+split);
		const end = [];
		p.flush(cp => end.push(cp));
		assert.deepEqual(end, eos);
		p.flush(() => assert.fail('flush must not repeat replacement'));
	}
	const p = new ParserInput();
	p.feed(Buffer.from('\x1b[38:2::255:0:0;1m'), (result, seq) => {
		assert.equal(result, SeqType.CSI);
		assert.equal(seq.size(), 7);
		assert.equal(seq.sizeFinal(), 2);
		assert.equal(seq.next(0), 6);
		assert.deepEqual(seq.collectSubparams(0, 6), {values: [38,2,-1,255,0,0], ok: true});
		assert.deepEqual(seq.collect(0, 2), {values: [38,1], ok: false});
		assert.equal(seq.collect1(0), -1);
		assert.equal(seq.collect1(6), 1);
	});
});
