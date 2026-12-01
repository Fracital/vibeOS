// fastfetch 2.71.0 src/common/duration.h and src/common/impl/duration.c
import type { FF } from '../ff';
import { FFstrbuf, ffStrbufAppendC, ffStrbufAppendS, ffStrbufAppendUInt } from '../FFstrbuf';
import { FFSpaceBeforeUnitType } from '../instance';

export function ffDurationAppendNum(ff: FF, totalSeconds: number, result: FFstrbuf): void {
	const options = ff.instance.config.display;
	const spaceBeforeUnit = options.durationSpaceBeforeUnit !== FFSpaceBeforeUnitType.NEVER;
	if (totalSeconds < 60) {
		ffStrbufAppendUInt(result, totalSeconds);
		if (spaceBeforeUnit) ffStrbufAppendC(result, ' ');
		ffStrbufAppendS(result, options.durationAbbreviation ? 'sec' : 'second');
		if (totalSeconds !== 1) ffStrbufAppendC(result, 's');
		return;
	}
	const seconds = totalSeconds % 60;
	totalSeconds = Math.floor(totalSeconds / 60);
	if (seconds >= 30) totalSeconds++;
	const minutes = totalSeconds % 60;
	totalSeconds = Math.floor(totalSeconds / 60);
	const hours = totalSeconds % 24;
	totalSeconds = Math.floor(totalSeconds / 24);
	const days = totalSeconds >>> 0;
	if (days > 0) {
		ffStrbufAppendUInt(result, days);
		if (spaceBeforeUnit) ffStrbufAppendC(result, ' ');
		if (options.durationAbbreviation) {
			ffStrbufAppendC(result, 'd');
			if (hours > 0 || minutes > 0) ffStrbufAppendC(result, ' ');
		} else {
			ffStrbufAppendS(result, days === 1 ? 'day' : 'days');
			if (days >= 100) ffStrbufAppendS(result, '(!)');
			if (hours > 0 || minutes > 0) ffStrbufAppendS(result, ', ');
		}
	}
	if (hours > 0) {
		ffStrbufAppendUInt(result, hours);
		if (spaceBeforeUnit) ffStrbufAppendC(result, ' ');
		if (options.durationAbbreviation) {
			ffStrbufAppendC(result, 'h');
			if (minutes > 0) ffStrbufAppendC(result, ' ');
		} else {
			ffStrbufAppendS(result, hours === 1 ? 'hour' : 'hours');
			if (minutes > 0) ffStrbufAppendS(result, ', ');
		}
	}
	if (minutes > 0) {
		ffStrbufAppendUInt(result, minutes);
		if (spaceBeforeUnit) ffStrbufAppendC(result, ' ');
		if (options.durationAbbreviation) ffStrbufAppendC(result, 'm');
		else ffStrbufAppendS(result, minutes === 1 ? 'min' : 'mins');
	}
}

