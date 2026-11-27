// FreeType 2.13.3 src/truetype/ttpload.c: tt_face_get_location.
import type {SfntFace, SfntReader} from './ttload.js';

export function ttFaceGetLocation(face: SfntFace, glyph: number): SfntReader {
	if (!Number.isInteger(glyph) || glyph < 0 || glyph >= face.numGlyphs) throw Error('Invalid glyph index');
	const loca = face.table('loca'), glyf = face.table('glyf');
	const start = face.locaFormat ? loca.u32(glyph * 4) : loca.u16(glyph * 2) * 2;
	const end = face.locaFormat ? loca.u32((glyph + 1) * 4) : loca.u16((glyph + 1) * 2) * 2;
	return glyf.sub(start, end - start);
}
