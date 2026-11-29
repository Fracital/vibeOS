// BusyBox 1.37.0, coreutils/printenv.c (GPL-2.0-or-later).
import { environ, getenv } from '../runtime/libc.ts';
import { puts, fflush, ferror, stdout } from '../runtime/stdio.ts';

export function printenv_main(argc: number, argv: string[]): number {
	let status = 0;
	if (argc === 1) {
		for (const entry of environ) puts(entry);
	} else {
		for (const name of argv.slice(1)) {
			const value = getenv(name);
			if (value === null) status = 1;
			else puts(value);
		}
	}
	return fflush(stdout) || ferror(stdout) ? 1 : status;
}
