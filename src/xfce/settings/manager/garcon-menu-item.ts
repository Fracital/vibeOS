// garcon 4.21.0 garcon/garcon-menu-item.c: garcon_menu_item_get_element_visible,
// the garcon_menu_element_get_visible check the manager's menu_collect
// applies to every item. SPDX-License-Identifier: LGPL-2.0-or-later
//
// Hidden, NoDisplay and OnlyShowIn/NotShowIn are applied by the GuestGarcon
// the manager loads with garcon_set_environment ("XFCE"); this adds the
// TryExec and Exec program checks.
import type { DesktopEntry } from '../../../vgtk/platform';
import { gShellParseArgv } from './gshell';
import { gFindProgramInPath, type ProgramLookup } from './gutils';

function parse(command: string): string[] | undefined {
	try { return gShellParseArgv(command); } catch { return undefined; }
}

// garcon-menu-item.c garcon_menu_item_get_element_visible
export async function garconMenuItemGetElementVisible(lookup: ProgramLookup, item: DesktopEntry): Promise<boolean> {
	if (item.hidden || item.noDisplay) return false;
	const tryExec = item.tryExec !== undefined ? parse(item.tryExec) : undefined;
	// a TryExec that names no program hides the item even when Exec would work
	if (tryExec && await gFindProgramInPath(lookup, tryExec[0]) === null) return false;
	const exec = item.exec !== undefined ? parse(item.exec) : undefined;
	if (exec) return await gFindProgramInPath(lookup, exec[0]) !== null;
	return false;
}
