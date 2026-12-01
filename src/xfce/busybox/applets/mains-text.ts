// applet mains of grep, egrep, fgrep and sed (owner: the regex agent)
import type { AppletMain } from './applet_main.ts';
import { grep_main } from '../findutils/grep.ts';
import { sed_main } from '../editors/sed.ts';

export const mains: Record<string, AppletMain> = {
	grep: grep_main,
	egrep: grep_main,
	fgrep: grep_main,
	sed: sed_main,
};
