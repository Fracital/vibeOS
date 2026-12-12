import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { ModernGuestCursorState, modernCursorSetFromDiskUrl } = await import('./guestCursorModern.ts');
const { decodeCursorFile, parseAniCursor } = await import('../dom/vibebox/windowsCursorFile.ts');

const w32 = (ram, pa, v) => new DataView(ram.buffer).setUint32(pa, v >>> 0, true);

// drives the sliced scan to the end
function readUntilLocated(st, ram, pos) {
	let shape = null;
	for (let i = 0; i < 64 && shape === null; i++) shape = st.read(ram, pos);
	return shape;
}

test('Tiny 7 layout: gasyscur names the objects, the pair next to the position wins', () => {
	const ram = new Uint8Array(4 * 1024 * 1024);
	// CURSOR objects: strName.Buffer at +0x18, atom | rt << 16 at +0x1c, flags at +0x20
	const objects = [
		[0x100000, 0xffba4578, 32512, 0x307],
		[0x100100, 0xffbad310, 32513, 0x307],
		[0x100200, 0xffbae8a0, 32650, 0x30f],
	];
	for (const [pa, , id, flags] of objects) {
		w32(ram, pa + 0x18, id);
		w32(ram, pa + 0x1c, 0x0001c001);
		w32(ram, pa + 0x20, flags);
	}
	// gasyscur
	objects.forEach(([, va, id], i) => {
		w32(ram, 0x200000 + i * 8, (0x75 + i) * 0x10000 + id);
		w32(ram, 0x200004 + i * 8, va);
	});
	// a stale copy of the arrow pair elsewhere, then the real pair with the position at +0x18
	w32(ram, 0x280000, 0xffba4578);
	w32(ram, 0x280004, 0xffba4578);
	w32(ram, 0x300000, 0xffba4578);
	w32(ram, 0x300004, 0xffba4578);
	w32(ram, 0x300018, 400);
	w32(ram, 0x30001c, 300);
	const st = new ModernGuestCursorState();
	const shape = readUntilLocated(st, ram, { x: 400, y: 300 });
	assert.equal(st.getPairAddress(), 0x300000);
	assert.deepEqual(shape, { resourceId: 32512, name: 'arrow', hidden: false, animated: false });
	// app starting: the logical cursor is the ACON, the physical one a frame
	w32(ram, 0x300000, 0xfe408060);
	w32(ram, 0x300004, 0xffbae8a0);
	assert.deepEqual(st.read(ram, null), { resourceId: 32650, name: 'appstarting', hidden: false, animated: true });
	// show count below 0
	w32(ram, 0x300000, 0);
	w32(ram, 0x300004, 0);
	assert.equal(st.read(ram, null)?.hidden, true);
	// an application cursor
	w32(ram, 0x300004, 0xfe123450);
	assert.deepEqual(st.read(ram, null), { resourceId: 0, name: null, hidden: false, animated: false });
});

test('x64 layout: the object points at itself 0x10 before strName.Buffer', () => {
	const ram = new Uint8Array(4 * 1024 * 1024);
	const obj = 0x140000;
	w32(ram, obj + 0x30, 0x11da0000);
	w32(ram, obj + 0x34, 0xfffff802);
	w32(ram, obj + 0x40, 32513);
	w32(ram, obj + 0x48, 0x0001c001);
	w32(ram, obj + 0x50, 0x4307);
	const pair = 0x19de40;
	w32(ram, pair, 0x11da0000);
	w32(ram, pair + 4, 0xfffff802);
	w32(ram, pair + 8, 0x11da0000);
	w32(ram, pair + 12, 0xfffff802);
	const st = new ModernGuestCursorState();
	const shape = readUntilLocated(st, ram, null);
	assert.equal(st.getPairAddress(), pair);
	assert.equal(shape?.name, 'ibeam');
});

test('disk urls pick the cursor set', () => {
	assert.equal(modernCursorSetFromDiskUrl('https://pages.eli.gift/vibedos/catalogs/extents/win7.vext.br'), 'win7');
	assert.equal(modernCursorSetFromDiskUrl('https://pages.eli.gift/vibedos/tiny81-x86.img'), 'win81');
	assert.equal(modernCursorSetFromDiskUrl('https://pages.eli.gift/vibedos/catalogs/extents/win10.vext.br'), 'win10');
	assert.equal(modernCursorSetFromDiskUrl('https://pages.eli.gift/vibedos/tiny11-x64.img'), 'win11');
	assert.equal(modernCursorSetFromDiskUrl('https://pages.eli.gift/vibedos/images/xp.img'), null);
	assert.equal(modernCursorSetFromDiskUrl('/images/win101.img'), null);
});

// a .cur with one 2x2 32 bpp image, hot spot (1, 0)
function tinyCur(color) {
	const b = new Uint8Array(6 + 16 + 40 + 16 + 8);
	const dv = new DataView(b.buffer);
	dv.setUint16(2, 2, true);
	dv.setUint16(4, 1, true);
	b[6] = 2;
	b[7] = 2;
	dv.setUint16(10, 1, true);
	dv.setUint16(12, 0, true);
	dv.setUint32(14, 40 + 16 + 8, true);
	dv.setUint32(18, 22, true);
	dv.setUint32(22, 40, true);
	dv.setInt32(26, 2, true);
	dv.setInt32(30, 4, true);
	dv.setUint16(36, 32, true);
	for (let i = 0; i < 4; i++) dv.setUint32(62 + i * 4, color, true);
	return b;
}

test('.cur and .ani decode: BGRA to RGBA, hot spot, rates and sequence', () => {
	const cur = decodeCursorFile(tinyCur(0x80ff0000), 2);
	assert.equal(cur.width, 2);
	assert.equal(cur.hotX, 1);
	assert.deepEqual([...cur.rgba.subarray(0, 4)], [255, 0, 0, 128]);
	const frames = [tinyCur(0xff0000ff), tinyCur(0xff00ff00)];
	const chunk = (id, data) => {
		const out = new Uint8Array(8 + data.length + (data.length & 1));
		out.set(new TextEncoder().encode(id));
		new DataView(out.buffer).setUint32(4, data.length, true);
		out.set(data, 8);
		return out;
	};
	const anih = new Uint8Array(36);
	const adv = new DataView(anih.buffer);
	adv.setUint32(0, 36, true);
	adv.setUint32(4, 2, true);
	adv.setUint32(8, 3, true);
	adv.setUint32(28, 5, true);
	adv.setUint32(32, 3, true);
	const seq = new Uint8Array(12);
	[1, 0, 1].forEach((v, i) => new DataView(seq.buffer).setUint32(i * 4, v, true));
	const rate = new Uint8Array(12);
	[2, 4, 0].forEach((v, i) => new DataView(rate.buffer).setUint32(i * 4, v, true));
	const fram = [new TextEncoder().encode('fram'), ...frames.map((f) => chunk('icon', f))];
	const framBytes = new Uint8Array(fram.reduce((n, p) => n + p.length, 0));
	let o = 0;
	for (const p of fram) {
		framBytes.set(p, o);
		o += p.length;
	}
	const body = [new TextEncoder().encode('ACON'), chunk('anih', anih), chunk('rate', rate), chunk('seq ', seq), chunk('LIST', framBytes)];
	const len = body.reduce((n, p) => n + p.length, 0);
	const ani = new Uint8Array(8 + len);
	ani.set(new TextEncoder().encode('RIFF'));
	new DataView(ani.buffer).setUint32(4, len, true);
	o = 8;
	for (const p of body) {
		ani.set(p, o);
		o += p.length;
	}
	const parsed = parseAniCursor(ani, 2);
	assert.equal(parsed.frames.length, 2);
	assert.deepEqual(parsed.sequence, [1, 0, 1]);
	assert.deepEqual(parsed.rates, [2, 4, 5]);
	assert.deepEqual([...parsed.frames[1].rgba.subarray(0, 4)], [0, 255, 0, 255]);
});
