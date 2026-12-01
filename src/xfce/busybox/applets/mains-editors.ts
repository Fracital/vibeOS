// applet mains of vi (owner: the editor agent)
import type { AppletMain } from './applet_main.ts';
import { vi_main } from '../editors/vi.ts';

export const mains: Record<string, AppletMain> = {
	vi: vi_main,
};
