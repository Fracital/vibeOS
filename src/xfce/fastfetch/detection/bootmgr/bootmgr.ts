// fastfetch 2.71.0 src/detection/bootmgr/bootmgr.c and efi_helper.h.
// ffEfiFillLoadOption parses an EFI load option out of an efivar buffer. In
// vibeOS /sys/firmware/efi/efivars does not exist, so ffDetectBootmgr returns
// its error before this is ever reached; it is translated for completeness.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendUtf32CodePoint } from '../../common/FFstrbuf';

export interface FFBootmgrResult { name: FFstrbuf; firmware: FFstrbuf; order: number; secureBoot: boolean }

function ucs2ToUtf8(bytes: Uint8Array, start: number, result: FFstrbuf): void {
	for (let i = start; i + 1 < bytes.length; i += 2) {
		const c = bytes[i] | (bytes[i + 1] << 8);
		if (c === 0) break;
		ffStrbufAppendUtf32CodePoint(result, c);
	}
}

// efiOptionStart points at the FFEfiLoadOption (Attributes u32, FilePathListLength u16, Description u16[])
export function ffEfiFillLoadOption(bytes: Uint8Array, efiOptionStart: number, result: FFBootmgrResult): boolean {
	const descStart = efiOptionStart + 6;
	let descLen = 0;
	while (descStart + descLen * 2 + 1 < bytes.length && (bytes[descStart + descLen * 2] | (bytes[descStart + descLen * 2 + 1] << 8)) !== 0) ++descLen;
	if (descLen) ucs2ToUtf8(bytes, descStart, result.name);
	for (
		let fp = descStart + (descLen + 1) * 2;
		fp + 4 <= bytes.length && bytes[fp] !== 0x7f;
		fp += bytes[fp + 2] | (bytes[fp + 3] << 8)
	) {
		const length = bytes[fp + 2] | (bytes[fp + 3] << 8);
		if (length === 0) break;
		if (bytes[fp] === 4 && bytes[fp + 1] === 4) { ucs2ToUtf8(bytes, fp + 4, result.firmware); return true; }
	}
	return false;
}
