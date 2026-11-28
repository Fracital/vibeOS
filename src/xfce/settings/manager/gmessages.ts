// GLib glib/gmessages.c (2.86.0, the GLib of the wasm build): the line
// g_log_writer_standard_streams writes for g_message, g_warning and
// g_critical (log_writer_format_fields_internal and mklevel_prefix).
// SPDX-License-Identifier: LGPL-2.1-or-later
//
// All three levels go to stderr (log_level_to_file). Colors are used when
// stderr is a terminal (g_log_writer_supports_color is isatty on Unix).
// The (prgname:pid) prefix is printed for the levels in g_log_msg_prefix's
// default (error, warning, critical, debug), so not for g_message.

export type GLogLevel = 'critical' | 'warning' | 'message';

export interface GLogProcess {
	prgname: string;
	pid: number;
	color: boolean;
	now?: () => Date;
}

const levels: Record<GLogLevel, { name: string; color: string; alert: boolean }> = {
	critical: { name: 'CRITICAL', color: '\x1b[1;35m', alert: true },
	warning: { name: 'WARNING', color: '\x1b[1;33m', alert: true },
	message: { name: 'Message', color: '\x1b[1;32m', alert: false },
};

// gmessages.c log_writer_format_fields_internal plus the trailing newline
export function gLogFormat(process: GLogProcess, level: GLogLevel, domain: string, message: string): string {
	const info = levels[level];
	const reset = process.color ? '\x1b[0m' : '';
	let line = info.alert ? '\n' : '';
	if (info.alert) line += '(' + process.prgname + ':' + process.pid + '): ';
	line += domain + '-' + (process.color ? info.color : '') + info.name + reset + (info.alert ? ' **' : '') + ': ';
	const now = process.now?.() ?? new Date();
	const pad = (n: number, width = 2) => String(n).padStart(width, '0');
	const time = pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds()) + '.' + pad(now.getMilliseconds(), 3);
	line += (process.color ? '\x1b[34m' : '') + time + reset + ': ';
	return line + message + '\n';
}
