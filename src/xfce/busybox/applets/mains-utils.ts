// applet mains of the remaining coreutils, debianutils and util-linux applets (owner: the applets agent)
import type { AppletMain } from './applet_main.ts';
import { basename_main } from '../coreutils/basename.ts';
import { dirname_main } from '../coreutils/dirname.ts';
import { pwd_main } from '../coreutils/pwd.ts';
import { wc_main } from '../coreutils/wc.ts';
import { whoami_main } from '../coreutils/whoami.ts';
import { cat_main } from '../coreutils/cat.ts';
import { printenv_main } from '../coreutils/printenv.ts';
import { clear_main } from '../console-tools/clear.ts';
import { reset_main } from '../console-tools/reset.ts';
import { uname_main } from '../coreutils/uname.ts';
import { readlink_main } from '../coreutils/readlink.ts';
import { realpath_main } from '../coreutils/realpath.ts';
import { sleep_main } from '../coreutils/sleep.ts';
import { id_main } from '../coreutils/id.ts';
import { tee_main } from '../coreutils/tee.ts';
import { head_main } from '../coreutils/head.ts';
import { uniq_main } from '../coreutils/uniq.ts';

import { mkdir_main } from '../coreutils/mkdir.ts';
import { rmdir_main } from '../coreutils/rmdir.ts';
import { which_main } from '../debianutils/which.ts';
import { chmod_main } from '../coreutils/chmod.ts';
import { tr_main } from '../coreutils/tr.ts';
import { rm_main } from '../coreutils/rm.ts';
import { ln_main } from '../coreutils/ln.ts';
export const mains: Record<string, AppletMain> = {
	printenv: printenv_main,
	ln: ln_main,
	rm: rm_main,
	tr: tr_main,
	chmod: chmod_main,
	which: which_main,
	rmdir: rmdir_main,
	mkdir: mkdir_main,
	uniq: uniq_main,
	head: head_main,
	tee: tee_main,
	id: id_main,
	sleep: sleep_main,
	realpath: realpath_main,
	readlink: readlink_main,
	uname: uname_main,
	reset: reset_main,
	clear: clear_main,
	cat: cat_main,
	wc: wc_main,
	whoami: whoami_main,
	basename: basename_main,
	dirname: dirname_main,
	pwd: pwd_main,
};
