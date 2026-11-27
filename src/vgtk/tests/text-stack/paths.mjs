import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const command = (name, ...args) => [name, ...args];

export function* pathCorpus() {
	let id = 0;
	for (const scale of [1, 2]) {
		for (const sourceScale of [1, 2]) {
			for (const antialias of [0, 1, 2, 3, 4, 5, 6]) {
				for (const fillRule of [0, 1]) {
					for (const cap of [0, 1, 2]) {
						const join = (cap + fillRule) % 3;
						const commands = [
							command('set_antialias', antialias),
							command('set_fill_rule', fillRule),
							command('set_source_rgba', .91, .89, .87, .8),
							command('paint'),
							command('save'),
							command('translate', 3.25, 2.5),
							command('scale', .85, 1.15),
							command('rectangle', 1, 1, 60, 34),
							command('rectangle', 10, 10, 30, 19),
							command('set_source_rgba', .1, .5, .8, .6),
							command('fill_preserve'),
							command('set_line_width', 1.75),
							command('set_line_cap', cap),
							command('set_line_join', join),
							command('set_miter_limit', 2),
							command('set_dash', [1.25, 2.5, 4], .75),
							command('set_source_rgba', .6, .2, .3, 1),
							command('stroke'),
							command('move_to', 3, 20),
							command('line_to', 15.125, 2),
							command('curve_to', 23, 15.5, 47, 6, 57, 25),
							command('line_to', 25, 29),
							command('close_path'),
							command('fill_preserve'),
							command('stroke'),
							command('restore'),
							command('save'),
							command('arc', 27.5, 18, 17.25, 0, Math.PI * 2),
							command('clip'),
							command('set_source_surface', 7.5, 6.25),
							command('paint_with_alpha', .55),
							command('restore'),
							command('set_operator', 1),
							command('rectangle', 2.25, 30.5, 10.5, 4),
							command('set_source_rgba', .3, .8, .4, .4),
							command('fill'),
							command('set_operator', 0),
							command('rectangle', 0, 0, 2.25, 2.25),
							command('fill'),
						];
						const source = [
							command('set_antialias', antialias),
							command('set_source_rgba', .2, .7, .9, .5),
							command('rectangle', 1, 1, 31, 23),
							command('fill'),
							command('set_source_rgba', .9, .3, .1, .8),
							command('arc', 16, 12, 10.5, 0, Math.PI * 2),
							command('fill'),
						];
						yield {id: id++, scale, sourceScale, width: 68, height: 44,
							sourceWidth: 33, sourceHeight: 25, commands, source};
					}
				}
			}
		}
	}
}

export function capturePaths(module) {
	const n = 'number';
	const call = (name, args) => module.ccall('vgtk_cairo_' + name, n, args.map(() => n), args);
	const records = [];
	for (const input of pathCorpus()) {
		const dest = call('image_new', [input.width * input.scale, input.height * input.scale, input.scale]);
		const src = call('image_new', [input.sourceWidth * input.sourceScale,
			input.sourceHeight * input.sourceScale, input.sourceScale]);
		assert(dest && src);
		const execute = (handle, commands) => {
			for (const [name, ...args] of commands) {
				if (name === 'set_dash') {
					const [dashes, offset] = args;
					const p = module._malloc(dashes.length * 8);
					assert(p);
					try {
						const view = new DataView(module.HEAPU8.buffer);
						dashes.forEach((v, i) => view.setFloat64(p + i * 8, v, true));
						assert.equal(call(name, [handle, p, dashes.length, offset]), 1);
					} finally {
						module._free(p);
					}
				} else {
					const actual = name === 'set_source_surface' ? [src, ...args] : args;
					assert.equal(call(name, [handle, ...actual]), 1, name);
				}
			}
		};
		const read = (handle, height) => {
			const stride = call('image_stride', [handle]);
			const ptr = call('image_pixels', [handle]);
			assert(stride && ptr);
			return {stride, sha256: hash(module.HEAPU8.subarray(ptr, ptr + stride * height))};
		};
		try {
			execute(src, input.source);
			execute(dest, input.commands);
			records.push({input, source: read(src, input.sourceHeight * input.sourceScale),
				dest: read(dest, input.height * input.scale)});
		} finally {
			call('image_free', [dest]);
			call('image_free', [src]);
		}
	}
	return records;
}
