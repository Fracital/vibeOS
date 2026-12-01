// applet mains of yes, tty, env, seq, printf, cut, tail and expr
import type { AppletMain } from './applet_main.ts';
import { yes_main } from '../coreutils/yes.ts';
import { tty_main } from '../coreutils/tty.ts';
import { env_main } from '../coreutils/env.ts';
import { seq_main } from '../coreutils/seq.ts';
import { printf_main } from '../coreutils/printf.ts';
import { cut_main } from '../coreutils/cut.ts';
import { tail_main } from '../coreutils/tail.ts';
import { expr_main } from '../coreutils/expr.ts';

export const mains: Record<string, AppletMain> = {
	yes: yes_main,
	tty: tty_main,
	env: env_main,
	seq: seq_main,
	printf: printf_main,
	cut: cut_main,
	tail: tail_main,
	expr: expr_main,
};
