// fastfetch 2.71.0 src/detection/keyboard/keyboard.h and keyboard_linux.c. In
// vibeOS /proc/bus/input/devices does not exist, so only the error runs; the
// parser is translated over ffStrbufLines (ffStrbufGetline in C).
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufCreateStatic, ffStrbufInitMove, ffStrbufLines, ffStrbufMatchSeparatedS, ffStrbufSetNS, ffStrbufTrim } from '../../common/FFstrbuf';
import { ffAppendFileBuffer } from '../../common/impl/io_unix';
import { ffStrStartsWith } from '../../common/strutil';
import { strtoull } from '../../common/libc';

export interface FFKeyboardDevice { name: FFstrbuf; serial: FFstrbuf }

const EV_REP = 0x14; // linux/input-event-codes.h
const KEY_A = 30;

export async function ffDetectKeyboard(ff: FF, devices: FFKeyboardDevice[]): Promise<string | null> {
	const content = new FFstrbuf();
	if (!(await ffAppendFileBuffer(ff, '/proc/bus/input/devices', content))) return 'ffAppendFileBuffer("/proc/bus/input/devices") == nullptr';
	const kbd = ffStrbufCreateStatic('kbd');
	const lines = ffStrbufLines(content);
	let name = new FFstrbuf();
	let serial = new FFstrbuf();
	let skip = false;
	for (const line of lines) {
		if (skip) {
			if (line.length === 0) { skip = false; name = new FFstrbuf(); serial = new FFstrbuf(); }
			continue;
		}
		switch (line[0]) {
			case 'N': {
				const prefix = 'N: Name=';
				if (line.length <= prefix.length) continue;
				ffStrbufSetNS(name, line.length - prefix.length, line.slice(prefix.length));
				ffStrbufTrim(name, '"');
				continue;
			}
			case 'H': {
				const prefix = 'H: Handlers=';
				if (line.length <= prefix.length) continue;
				if (!ffStrbufMatchSeparatedS(kbd, line.slice(prefix.length), ' ')) { skip = true; }
				continue;
			}
			case 'B': {
				const bits = line.slice('B: '.length);
				if (ffStrStartsWith(bits, 'EV=')) {
					const val = strtoull(bits.slice('EV='.length), 0, 16)[0];
					if (!(val & (1n << BigInt(EV_REP)))) skip = true;
				} else if (ffStrStartsWith(bits, 'KEY=')) {
					const keyBits = bits.slice('KEY='.length);
					const sp = keyBits.lastIndexOf(' ');
					const lastWord = sp >= 0 ? keyBits.slice(sp + 1) : keyBits;
					const val = strtoull(lastWord, 0, 16)[0];
					if (!(val & (1n << BigInt(KEY_A)))) skip = true;
				}
				continue;
			}
			case 'U': {
				const prefix = 'U: Uniq=';
				if (line.length <= prefix.length) continue;
				ffStrbufSetNS(serial, line.length - prefix.length, line.slice(prefix.length));
				continue;
			}
			case undefined: {
				if (name.length > 0) {
					const added: FFKeyboardDevice = { name: new FFstrbuf(), serial: new FFstrbuf() };
					ffStrbufInitMove(added.name, name);
					ffStrbufInitMove(added.serial, serial);
					devices.push(added);
				}
				name = new FFstrbuf();
				serial = new FFstrbuf();
				continue;
			}
			default: continue;
		}
	}
	return null;
}
