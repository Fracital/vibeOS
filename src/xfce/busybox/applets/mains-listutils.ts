// applet mains of ls, sort, hexdump, od and xargs
import type { AppletMain } from './applet_main.ts';
import { ls_main } from '../coreutils/ls.ts';
import { sort_main } from '../coreutils/sort.ts';
import { hexdump_main } from '../util-linux/hexdump.ts';
import { od_main } from '../coreutils/od.ts';
import { xargs_main } from '../findutils/xargs.ts';

export const mains: Record<string, AppletMain> = {
	ls: ls_main,
	sort: sort_main,
	hexdump: hexdump_main,
	od: od_main,
	xargs: xargs_main,
};
