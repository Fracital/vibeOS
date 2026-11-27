// FreeType 2.13.3 src/sfnt/ttkern.c: tt_face_load_kern,
// tt_face_get_kerning. Horizontal format 0 legacy kerning only.
import type {SfntFace} from './ttload.js';

export class TrueTypeKern {
	private readonly tables: {pairs: Map<number, number>; override: boolean}[] = [];
	constructor(face: SfntFace) {
		const table = face.tables.get('kern');
		if (!table || table.bytes.length < 4) return;
		const count = Math.min(table.u16(2), 32);
		let p = 4;
		for (let i = 0; i < count && p + 6 <= table.bytes.length; i++) {
			const length = table.u16(p + 2), coverage = table.u16(p + 4);
			if (length <= 14) break;
			const next = Math.min(p + length, table.bytes.length);
			if (coverage >>> 8 === 0 && (coverage & 3) === 1 && p + 14 <= next) {
				const n = Math.min(table.u16(p + 6), Math.floor((next - p - 14) / 6));
				const pairs = new Map<number, number>();
				for (let j = 0; j < n; j++) {
					const at = p + 14 + j * 6, key = table.u32(at);
					if (!pairs.has(key)) pairs.set(key, table.i16(at + 4));
				}
				this.tables.push({pairs, override: Boolean(coverage & 8)});
			}
			p = next;
		}
	}
	getKerning(left: number, right: number): number {
		let result = 0;
		const key = ((left << 16) | right) >>> 0;
		for (const {pairs, override} of this.tables) {
			const value = pairs.get(key);
			if (value !== undefined) result = override ? value : result + value;
		}
		return result;
	}
}
