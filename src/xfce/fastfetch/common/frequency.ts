// fastfetch 2.71.0 src/common/frequency.h and src/common/impl/frequency.c.
import type { FF } from './ff';
import { FFstrbuf, ffStrbufAppendC, ffStrbufAppendDouble, ffStrbufAppendS, ffStrbufAppendUInt } from './FFstrbuf';
import { FFSpaceBeforeUnitType } from './instance';

export function ffFreqAppendNum(ff: FF, mhz: number, result: FFstrbuf): boolean {
	if (mhz === 0) return false;
	const options = ff.instance.config.display;
	const spaceBeforeUnit = options.freqSpaceBeforeUnit !== FFSpaceBeforeUnitType.NEVER;
	// int8_t ndigits
	const ndigits = (options.freqNdigits << 24) >> 24;
	if (ndigits >= 0) {
		ffStrbufAppendDouble(result, mhz / 1000, ndigits, true);
		if (spaceBeforeUnit) ffStrbufAppendC(result, ' ');
		ffStrbufAppendS(result, 'GHz');
	} else {
		ffStrbufAppendUInt(result, mhz);
		if (spaceBeforeUnit) ffStrbufAppendC(result, ' ');
		ffStrbufAppendS(result, 'MHz');
	}
	return true;
}
