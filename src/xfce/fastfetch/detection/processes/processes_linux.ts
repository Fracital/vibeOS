// fastfetch 2.71.0 src/detection/processes/processes.h and processes_linux.c.
import type { FF } from '../../common/ff';
import { ffReadFileData, DT_DIR, DT_UNKNOWN } from '../../common/impl/io_unix';
import { ffCharIsDigit, ffStrCopy } from '../../common/strutil';
import { strtoul } from '../../common/libc';
import type { FFProcessesOptions } from '../../modules/processes/processes';

export interface FFProcessesResult { processes: number; threads: number }
const PF_KTHREAD = 0x00200000;

export async function ffDetectProcesses(ff: FF, options: FFProcessesOptions, result: FFProcessesResult): Promise<string | null> {
	const entries = await ff.guest.readDir('/proc');
	if (entries === null) return 'opendir("/proc") failed';
	next: for (const entry of entries) {
		if ((entry.type === DT_DIR || entry.type === DT_UNKNOWN) && ffCharIsDigit(entry.name[0])) {
			// char statPath[32]: the name keeps at most 31 bytes before "/stat"
			const statPath = ffStrCopy(entry.name, 32) + '/stat';
			// char statBuffer[512]
			const statBuffer = await ffReadFileData(ff, '/proc/' + statPath, 511);
			if (statBuffer === null) continue;
			const statLength = statBuffer.length;
			let cursor = statBuffer.lastIndexOf(')');
			if (cursor < 0) continue;
			cursor += 2;
			if (cursor >= statLength) continue next;
			const at = (i: number): string => statBuffer[i] ?? '\0';
			for (let field = 3; field <= 20; ++field) {
				switch (field) {
					case 9: {
						const [flags, p] = strtoul(statBuffer, cursor, 10);
						if ((flags & PF_KTHREAD) && !options.countKprocs) continue next;
						cursor = p;
						break;
					}
					case 20: {
						const [threads, p] = strtoul(statBuffer, cursor, 10);
						result.threads = (result.threads + threads) >>> 0;
						cursor = p;
						break;
					}
					default:
						while (at(cursor) !== ' ' && at(cursor) !== '\0') ++cursor;
						break;
				}
				++cursor;
				if (cursor >= statLength) continue next;
			}
			result.processes = (result.processes + 1) >>> 0;
		}
	}
	return null;
}
