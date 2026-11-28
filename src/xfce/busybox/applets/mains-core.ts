// applet mains of the dispatcher's own group: echo, true, false, test,
// stty and the shell (owner: the main port agent)
import type { AppletMain } from './applet_main.ts';
import { echo_main } from '../coreutils/echo.ts';
import { true_main } from '../coreutils/true.ts';
import { false_main } from '../coreutils/false.ts';
import { test_main } from '../coreutils/test.ts';
import { stty_main } from '../coreutils/stty.ts';

export const mains: Record<string, AppletMain> = {
	echo: echo_main,
	true: true_main,
	false: false_main,
	test: test_main,
	'[': test_main,
	'[[': test_main,
	stty: stty_main,
};
