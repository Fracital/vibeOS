import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import zlib from 'node:zlib';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { buildStubDll, parsePeImage, inferStdcallArgBytes, x86InstructionLength, rvaToOffset, peChecksum } = await import('./stubDllBuilder.ts');

// fixture.dll built with mingw-w64 (i686 and x86_64, -O1 -s, --kill-at) from:
//   int TelemetryCounter = 7;                                   (DATA export)
//   int __stdcall NoArgs(void);  int __stdcall TwoArgs(int, int);
//   int __stdcall FiveArgs(int, int, int, int, int);  int __cdecl CdeclThree(int, int, int);
//   Forwarded = kernel32.GetTickCount
const FX32 =
	'H4sICPpaHGsCA2Z4MzIuZGxsAO1Xz28SQRR+C5SuLdA94MHYxK2SiEndYOvB6AUFShMRSUVjmiaC7BQ2wC6ZLlK1hyZ40Hjx7Nmb' +
	'By8eiPFgKNdGY4wXLx49+Bd4wTc7y6+U1OjBWLtf8s3svPcxmXkvZL+9tvoM3ADgQXa7AC3giMKvsY0MnHgTgNdHdudaQmp3LlvS' +
	'NuQaNYo0X5ULeV03TPkukWldlzVdjl+/IVcNlSh+/1TI3iOTAEgJk/Bjdbbc2/crBE5NC655cOHCx2PLEg6MMlsFi9azi59bsM/f' +
	'PxQuvuUA7xUVrB8wLRskLrGmDECHzahb2++Stf4RfgsR3FfcJ6+YZNPkx4DeXQaX4MCT5xQ1b+Z7KdnWeUd12Kt3CuVCq64RWyfu' +
	'0UUVUrqzjt3Z7jWZ6abG6fh+HbtWw70Y0Wlct2bX0tIFxugoqRgFe4uarZP26K6Ag7+K1gQOO83vvu7RSC5YfNJ+Gg8FZ17FQ5Lw' +
	'odnxtUXAgOSOh3zIYHMr5IGZRDwktoMsIWLQw5I7LfYnbPucgh4wTDolONRIxmIX5XAyffOMfO782YamLy6gD2BOAPqzg/8XQXsW' +
	'HqyAsCUKx30ez2OBv5pnmRd73+16h7TMWnzEGMtBLCDdCngs7TLyM8aPwcBjMU/wBWP+oRh79X/CmOiU/p9Bz3urGe6lvTbDuI4i' +
	'byMvYfNOIh9lBj7ci3MN1w+Rz5EvkC+Rby1TK6DFc6NvnYB1bdOsU6KolQrEVFKoZEuUEFjS7pHLtLgBZUJ1UllcUJLEzGqFcsyo' +
	'6yYsGbSRpypRIW1YsiypkCox6X0rTyhkGzzh4M8Rzg2eUzn+3TIOF3Kj82n3SLMs7381sZJOpLCPrNEODgYk/k02HXFKcRjxE+Iu' +
	'oCEAEgAA';
const FX64 =
	'H4sICPtaHGsCA2Z4NjQuZGxsAPONmsDAzMDAwALE//8zMOxggAAHBsKgAYj55HfxMWzhPKu4g9HnrGJIRmaxQkFRfnpRYq5CcmJe' +
	'Xn6JQlKqQlFpnkJmnoKLf7BCbn5Kqh4vL5cK1IwAVwaGlDZ2ht9RMtkwcz8w6ClxMzHpMDABOTwQMSsBIAHCDN8uMjJA2UwQd4MA' +
	'K1gx1FFAQa1pDEB/JQCVKkDEBWCmC6DxocwEBoYjILqAgSEH2ZPAgLBhoBxYFKBYiQH0SlIrSkDhgeQ3uOegAOiTBL2UxJJEmJsV' +
	'oOrYUNUBnXxArwiiEByPBlB1HBjqHPQKIOpsYJEOUseFRV0FRJ0MA9SRSHGDoi4Vou4INEzB6viwqMuEqMuBhjlYnQCmOoZRQFOw' +
	'gxVIHA4L9mh+o9F5uvPaf1ElYKzxr7/HeMOj+YhGdNxhV8YTLswuKhqtJzsvOPK7HDjMeNGpl4Xx8A5QNjz8X/VTPAPDhAn88i2j' +
	'gTkEAftoEIxo4O7sbKWg4e4XqqlgaKJbnplnbIQi/x8KcPFHwRAHwDqXTQBSp4NoJSBmCYDQxkAsEAChQe0vkQAI7QDEEgGjQTcc' +
	'AKgSZ2RjZmBzYjJgTIDyoXgUjAwA63ulQOOfDYo1gHwHII5IgJQBoDKhJQHaTleAlBcFQH41EM8C4iVAvBqI9yRAUhYTsAfGAuyZ' +
	'pWVWlJQWpeql5OQwOKekJueEZBSlpjK4ZZalOhalFzNkpxblpeYYG+m5p5aEZCZnO+eX5pUwuOUXlScWpaSmMPjlg5WFpOak5qaW' +
	'FFWC5VOLGELKIRKjgHygUYBgxxRA+qnYgEcBfr4JM0rkgft03q5Bfq4+wHgFRfwoGJQAAPXSezMAEgAA';

const fixture = (b64) => new Uint8Array(zlib.gunzipSync(Buffer.from(b64, 'base64')));

const exportCode = (stub, info, name) => {
	const e = info.exports.find((x) => x.name === name);
	const off = rvaToOffset(info.sections, e.rva);
	return Array.from(stub.subarray(off, off + 8));
};

test('x86 stub keeps names, ordinals, forwarders and data exports, and pops the real argument bytes', () => {
	const real = fixture(FX32);
	const realInfo = parsePeImage(real);
	const { bytes, exports } = buildStubDll(real, { tag: 'test stub' });
	const info = parsePeImage(bytes);
	assert.equal(info.machine, 0x14c);
	assert.equal(info.dllName, 'fixture.dll');
	assert.equal(info.imageBase, realInfo.imageBase);
	assert.deepEqual(
		info.exports.map((e) => [e.ordinal, e.name]),
		realInfo.exports.map((e) => [e.ordinal, e.name]),
	);
	const fwd = info.exports.find((e) => e.name === 'Forwarded');
	assert.equal(fwd.forwarder, 'kernel32.GetTickCount');
	assert.equal(info.exports.find((e) => e.name === 'TelemetryCounter').isData, true);
	const pops = Object.fromEntries(exports.filter((e) => e.kind === 'code').map((e) => [e.name, e.argBytes]));
	assert.deepEqual(pops, { CdeclThree: 0, FiveArgs: 20, NoArgs: 0, TwoArgs: 8 });
	// mov eax, 0 ; ret 8
	assert.deepEqual(exportCode(bytes, info, 'TwoArgs').slice(0, 8), [0xb8, 0, 0, 0, 0, 0xc2, 8, 0]);
	assert.deepEqual(exportCode(bytes, info, 'NoArgs').slice(0, 6), [0xb8, 0, 0, 0, 0, 0xc3]);
	assert.ok(bytes.length < real.length);
});

test('x86 stub entry point returns TRUE and pops DllMain arguments; checksum matches', () => {
	const { bytes } = buildStubDll(fixture(FX32));
	const nt = bytes[0x3c] | (bytes[0x3d] << 8);
	const opt = nt + 24;
	const entry = bytes[opt + 16] | (bytes[opt + 17] << 8);
	const info = parsePeImage(bytes);
	const off = rvaToOffset(info.sections, entry);
	assert.deepEqual(Array.from(bytes.subarray(off, off + 8)), [0xb8, 1, 0, 0, 0, 0xc2, 12, 0]);
	const sum = bytes[opt + 64] | (bytes[opt + 65] << 8) | (bytes[opt + 66] << 16) | (bytes[opt + 67] << 24);
	assert.equal(sum >>> 0, peChecksum(bytes, opt + 64));
});

test('per-export overrides set the return value and the popped bytes', () => {
	const { bytes, exports } = buildStubDll(fixture(FX32), {
		defaultRet: 0x80004001,
		exports: { TwoArgs: { ret: 1, argBytes: 12 } },
	});
	const info = parsePeImage(bytes);
	assert.deepEqual(exportCode(bytes, info, 'TwoArgs').slice(0, 8), [0xb8, 1, 0, 0, 0, 0xc2, 12, 0]);
	assert.deepEqual(exportCode(bytes, info, 'FiveArgs').slice(0, 8), [0xb8, 0x01, 0x40, 0x00, 0x80, 0xc2, 20, 0]);
	assert.equal(exports.find((e) => e.name === 'TwoArgs').inferred, false);
});

test('x64 stub is PE32+ with plain ret stubs at the real image base', () => {
	const real = fixture(FX64);
	const { bytes } = buildStubDll(real);
	const info = parsePeImage(bytes);
	assert.equal(info.machine, 0x8664);
	assert.equal(info.is64, true);
	assert.equal(info.imageBase, parsePeImage(real).imageBase);
	assert.deepEqual(exportCode(bytes, info, 'FiveArgs').slice(0, 6), [0xb8, 0, 0, 0, 0, 0xc3]);
	assert.equal(info.exports.find((e) => e.name === 'Forwarded').forwarder, 'kernel32.GetTickCount');
});

test('instruction lengths and SEH-framed functions', () => {
	const b = (...x) => new Uint8Array([...x, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
	assert.equal(x86InstructionLength(b(0x8b, 0x44, 0x24, 0x14), 0), 4);
	assert.equal(x86InstructionLength(b(0x0f, 0xaf, 0x44, 0x24, 0x10), 0), 5);
	assert.equal(x86InstructionLength(b(0xff, 0x15, 1, 2, 3, 4), 0), 6);
	assert.equal(x86InstructionLength(b(0x66, 0x81, 0xc1, 1, 2), 0), 5);
	assert.equal(x86InstructionLength(b(0xc7, 0x45, 0xfc, 1, 2, 3, 4), 0), 7);
	assert.equal(x86InstructionLength(b(0xf7, 0xc1, 1, 2, 3, 4), 0), 6);
	assert.equal(x86InstructionLength(b(0x0f, 0x84, 1, 2, 3, 4), 0), 6);

	// __SEH_prolog4 frame with an inline filter (xor eax,eax; inc eax; ret) before the real ret 8
	const code = [
		0x6a, 0x14, 0x68, 0, 0, 0, 0, 0xe8, 0, 0, 0, 0,
		0x33, 0xc0, 0x40, 0xc3,
		0x8b, 0x65, 0xe8,
		0xe8, 0, 0, 0, 0,
		0xc2, 0x08, 0x00,
		0xcc, 0xcc, 0xcc, 0xcc, 0xcc, 0xcc, 0xcc, 0xcc, 0xcc, 0xcc, 0xcc, 0xcc, 0xcc, 0xcc, 0xcc, 0xcc, 0xcc,
	];
	const pe = new Uint8Array(0x400 + code.length);
	pe.set(code, 0x400);
	const info = { sections: [{ name: '.text', virtualAddress: 0x1000, virtualSize: code.length, rawOffset: 0x400, rawSize: code.length, characteristics: 0x60000020 }] };
	assert.equal(inferStdcallArgBytes(pe, info, 0x1000), 8);
});
