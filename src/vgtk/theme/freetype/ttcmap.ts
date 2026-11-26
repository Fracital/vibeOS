// FreeType 2.13.3 src/sfnt/ttcmap.c: Unicode cmap format 4 and 12
// char_index; src/base/ftobjs.c: find_unicode_charmap (UCS-4 preferred).
import type {SfntFace, SfntReader} from './ttload.js';

export class TrueTypeCmap {
	private readonly table: SfntReader;
	private readonly format: number;
	constructor(private readonly face: SfntFace) {
		const cmap = face.table('cmap');
		let best: SfntReader | undefined, bestFormat = 0;
		for (let i = cmap.u16(2) - 1; i >= 0; i--) {
			const p = 4 + i * 8, platform = cmap.u16(p), encoding = cmap.u16(p + 2);
			if (platform !== 0 && !(platform === 3 && (encoding === 1 || encoding === 10))) continue;
			const offset = cmap.u32(p + 4), format = cmap.u16(offset);
			if (format === 12) {
				best = cmap.sub(offset, cmap.u32(offset + 4));
				bestFormat = 12;
				break;
			}
			if (format === 4 && !best) {
				best = cmap.sub(offset, cmap.u16(offset + 2));
				bestFormat = 4;
			}
		}
		if (!best) throw Error('Unsupported Unicode cmap');
		this.table = best;
		this.format = bestFormat;
	}
	/** Enumerate the selected Unicode cmap, not alternate encodings. */
	*entries():IterableIterator<[number,number]> {
		const t=this.table;
		if(this.format===12){
			for(let i=0;i<t.u32(12);i++){
				const p=16+i*12,start=t.u32(p),end=t.u32(p+4);
				for(let cp=start;cp<=end;cp++){const id=this.charIndex(cp);if(id)yield [cp,id];}
			}
		}else{
			const count=t.u16(2)>>>1,ends=14,starts=ends+2*count+2;
			for(let i=0;i<count;i++)for(let cp=t.u16(starts+2*i);cp<=t.u16(ends+2*i);cp++){
				const id=this.charIndex(cp);if(id)yield [cp,id];
			}
		}
	}
	charIndex(code: number): number {
		if (!Number.isInteger(code) || code < 0 || code > 0x10ffff) return 0;
		const t = this.table;
		let result = 0;
		if (this.format === 12) {
			let lo = 0, hi = t.u32(12);
			while (lo < hi) {
				const mid = (lo + hi) >>> 1, at = 16 + mid * 12;
				const start = t.u32(at), end = t.u32(at + 4);
				if (code < start) hi = mid;
				else if (code > end) lo = mid + 1;
				else { result = t.u32(at + 8) + code - start; break; }
			}
		} else if (code <= 0xffff) {
			const count = t.u16(6) >>> 1, ends = 14, starts = ends + 2 * count + 2;
			const deltas = starts + 2 * count, offsets = deltas + 2 * count;
			let lo = 0, hi = count;
			while (lo < hi) {
				const mid = (lo + hi) >>> 1;
				if (code > t.u16(ends + 2 * mid)) lo = mid + 1;
				else hi = mid;
			}
			if (lo < count && code >= t.u16(starts + 2 * lo)) {
				const delta = t.i16(deltas + 2 * lo), at = offsets + 2 * lo;
				const range = t.u16(at);
				if (!range) result = (code + delta) & 0xffff;
				else {
					result = t.u16(at + range + 2 * (code - t.u16(starts + 2 * lo)));
					if (result) result = (result + delta) & 0xffff;
				}
			}
		}
		return result < this.face.numGlyphs ? result : 0;
	}
}
