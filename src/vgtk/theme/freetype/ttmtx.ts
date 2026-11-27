// FreeType 2.13.3 src/sfnt/ttmtx.c: tt_face_get_metrics, horizontal path.
import type {SfntFace} from './ttload.js';

export function ttFaceGetMetrics(face: SfntFace, glyph: number): {bearing: number; advance: number} {
	const table = face.table('hmtx'), k = face.hMetrics;
	if (!Number.isInteger(glyph) || glyph < 0 || glyph >= face.numGlyphs) throw Error('Invalid glyph index');
	if (glyph < k) return {advance: table.u16(4 * glyph), bearing: table.i16(4 * glyph + 2)};
	const at = 4 * k + 2 * (glyph - k);
	return {advance: table.u16(4 * (k - 1)), bearing: at + 2 <= table.bytes.length ? table.i16(at) : 0};
}
