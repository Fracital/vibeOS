// BusyBox 1.37.0, libbb/perror_nomsg_and_die.c (GPL-2.0-or-later).
// Copyright (C) 2003 Manuel Novoa III <mjn3@codepoet.org>.
import { bb_simple_perror_msg_and_die } from './perror_msg.ts';

export function bb_perror_nomsg_and_die(): never {
	return bb_simple_perror_msg_and_die('');
}
