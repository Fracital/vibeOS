// Decode test-only native line/run/glyph records. Keep actual mask hashes,
// not bulky bitmaps; per-layout metrics and exact final pixels are separate.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export function captureDetails(module, handle, target) {
	const call = (name, args) => module.ccall('vgtk_test_' + name, 'number', args.map(() => 'number'), args);
	const record = call('text_details', [handle, target.scale, target.x, target.y]);
	assert(record, 'native glyph detail record');
	try {
		const ptr = call('details_data', [record]);
		const size = call('details_size', [record]);
		const view = new DataView(module.HEAPU8.buffer, ptr, size);
		let offset = 0;
		const word = () => {
			const result = view.getInt32(offset, true);
			offset += 4;
			return result;
		};
		const take = count => {
			assert(count >= 0 && offset + count <= size, 'detail stream bounds');
			const bytes = module.HEAPU8.subarray(ptr + offset, ptr + offset + count);
			offset += count;
			return bytes;
		};
		const string = () => new TextDecoder().decode(take(word()));
		const words = count => Array.from({length: count}, word);
		const [wrapped, ellipsized, lineCount] = words(3);
		const lines = [];
		for (let l = 0; l < lineCount; l++) {
			const [start, length, baseline, direction] = words(4);
			const ink = words(4);
			const logical = words(4);
			const runCount = word();
			const runs = [];
			for (let r = 0; r < runCount; r++) {
				const [start, length, level, flags, x, y, startOffset, endOffset] = words(8);
				const file = string();
				const face = word();
				const description = string();
				const count = word();
				const glyphs = [];
				for (let g = 0; g < count; g++) {
					// id, UTF-8 cluster, advance, offsets, device position and phases.
					const glyph = words(9);
					glyph[0] >>>= 0;
					const format = word();
					if (format === -1) {
						glyphs.push([...glyph, null]);
						continue;
					}
					// format, component alpha, width, height, stride, transform x/y,
					// rounded device x/y advances, raw mask hash.
					const mask = [format, ...words(8)];
					const bytes = take(word());
					assert.equal(bytes.length, mask[3] * mask[4], 'mask stride');
					glyphs.push([...glyph, [...mask, sha(bytes)]]);
				}
				runs.push({start, length, level, flags, x, y, startOffset, endOffset,
					file, face, description, glyphs});
			}
			lines.push({start, length, baseline, direction, ink, logical, runs});
		}
		assert.equal(offset, size, 'consumed entire glyph record');
		return {wrapped, ellipsized, lines};
	} finally {
		call('details_free', [record]);
	}
}
