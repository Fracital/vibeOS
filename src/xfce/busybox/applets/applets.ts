// BusyBox 1.37.0, applets/applets.c with include/applets.h's
// applet_main[] (GPL-2.0-or-later): each applet's main, in the order of
// applet_tables.ts. null: not ported yet (the dispatcher reports it).
// The mains come from one table per group of ported applets (mains-*.ts).

import { applet_names } from './applet_tables.ts';
import { mains as core } from './mains-core.ts';
import { mains as text } from './mains-text.ts';
import { mains as utils } from './mains-utils.ts';
import { mains as editors } from './mains-editors.ts';
import { mains as textutils } from './mains-textutils.ts';
import { mains as fileutils } from './mains-fileutils.ts';
import { mains as listutils } from './mains-listutils.ts';
import { mains as find } from './mains-find.ts';
import type { AppletMain } from './applet_main.ts';

export type { AppletMain };

const all: Record<string, AppletMain> = { ...core, ...text, ...utils, ...editors, ...textutils, ...fileutils, ...listutils, ...find };

export const applet_main: (AppletMain | null)[] = applet_names.map((n) => all[n] ?? null);
