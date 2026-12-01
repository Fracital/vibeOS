// BusyBox 1.37.0, libbb/messages.c (GPL-2.0-or-later).
// Copyright (C) 1999-2004 by Erik Andersen <andersen@codepoet.org>.
// Ported: the messages and paths the configuration uses. bb_banner
// carries the AUTOCONF_TIMESTAMP of the busybox.wasm build (include/
// autoconf.h of the build tree), as both reference artifacts print it.
// Excluded: wtmp and utmp paths (no login applets).

export const bb_banner = 'BusyBox v1.37.0 (2026-11-23 09:49:25 UTC)';
export const bb_msg_memory_exhausted = 'out of memory';
export const bb_msg_invalid_date = "invalid date '%s'";
export const bb_msg_unknown = '(unknown)';
export const bb_msg_can_not_create_raw_socket = "can't create raw socket";
export const bb_msg_perm_denied_are_you_root = 'permission denied (are you root?)';
export const bb_msg_you_must_be_root = 'you must be root';
export const bb_msg_requires_arg = '%s requires an argument';
export const bb_msg_invalid_arg_to = "invalid argument '%s' to '%s'";
export const bb_msg_standard_input = 'standard input';
export const bb_msg_standard_output = 'standard output';
export const bb_hexdigits_upcase = '0123456789ABCDEF';
export const bb_busybox_exec_path = '/bin/busybox';
export const bb_default_login_shell = '-/bin/sh';
export const bb_PATH_root_path = 'PATH=/sbin:/usr/sbin:/bin:/usr/bin';
export const bb_default_root_path = bb_PATH_root_path.slice(5);
export const bb_default_path = bb_PATH_root_path.slice(21);
export const const_int_0 = 0;
export const bb_msg_read_error = 'read error';
export const bb_msg_write_error = 'write error';
