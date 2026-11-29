// applet mains of the remaining coreutils, debianutils and util-linux applets (owner: the applets agent)
import type { AppletMain } from './applet_main.ts';
import { printenv_main } from '../coreutils/printenv.ts';

export const mains: Record<string, AppletMain> = {
	printenv: printenv_main,
};
