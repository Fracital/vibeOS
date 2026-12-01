// fastfetch 2.71.0 src/common/size.h and src/common/impl/size.c
import type { FF } from '../ff';
import { FFstrbuf, ffStrbufAppend, ffStrbufAppendC, ffStrbufAppendDouble, ffStrbufAppendS, ffStrbufAppendUInt, ffStrbufIgnCaseEqual } from '../FFstrbuf';
import { FFSizeBinaryPrefixType, FFSpaceBeforeUnitType } from '../instance';

function appendNum(ff: FF, result: FFstrbuf, bytes: bigint | number, base: number, prefixes: readonly string[]): void {
	const options = ff.instance.config.display;
	let size = Number(bytes);
	let counter = 0;
	while (size >= base && counter < options.sizeMaxPrefix && prefixes[counter + 1] !== undefined) {
		size /= base;
		counter++;
	}
	if (counter === 0) ffStrbufAppendUInt(result, bytes);
	else ffStrbufAppendDouble(result, size, options.sizeNdigits, true);
	if (options.sizeSpaceBeforeUnit !== FFSpaceBeforeUnitType.NEVER) ffStrbufAppendC(result, ' ');
	ffStrbufAppendS(result, prefixes[counter]);
}
export function ffSizeAppendNum(ff: FF, bytes: bigint | number, result: FFstrbuf): void {
	switch (ff.instance.config.display.sizeBinaryPrefix) {
		case FFSizeBinaryPrefixType.IEC: appendNum(ff, result, bytes, 1024, ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB', 'EiB', 'ZiB', 'YiB']); break;
		case FFSizeBinaryPrefixType.SI: appendNum(ff, result, bytes, 1000, ['B', 'kB', 'MB', 'GB', 'TB', 'PB', 'EB', 'ZB', 'YB']); break;
		case FFSizeBinaryPrefixType.JEDEC: appendNum(ff, result, bytes, 1024, ['B', 'KB', 'MB', 'GB', 'TB']); break;
		default: appendNum(ff, result, bytes, 1024, ['B']); break;
	}
}

