// applet mains of find
import type { AppletMain } from './applet_main.ts';
import { find_main } from '../findutils/find.ts';

export const mains: Record<string, AppletMain> = {
	find: find_main,
};
