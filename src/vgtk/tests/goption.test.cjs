// GOptionContext and GApplication command line parity: every invocation runs
// through src/vgtk/platform/goption.ts (gapplicationOptions.ts for the
// GApplication fixtures) and through goption-oracle.c linked against the host
// GLib, then stdout, stderr, the exit status and the fd 3 report (parse status,
// GError domain/code/message, remaining argv, option values, callback and hook
// calls, the packed a{sv} dict in order) are compared byte for byte.
// Normalized fields: none. The program name comes from the argv[0] each case
// passes (or the prgname the fixture sets, as Mousepad and Thunar do), so the
// Usage line needs no rewriting. Cases using a "0b" integer prefix are not
// compared: the host glibc 2.41 strtol/strtoll accept C23 binary literals and
// the Emscripten musl of the wasm build does not; the port follows musl.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { registerHooks } = require('node:module');
const { spawnSync } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');

// the platform modules import each other without the .ts extension
registerHooks({
	resolve(s, c, n) {
		try {
			return n(s, c);
		} catch (e) {
			if (s.startsWith('.') && !s.endsWith('.ts')) return n(s + '.ts', c);
			throw e;
		}
	},
});
const g = require('../platform/goption.ts');
const a = require('../platform/gapplicationOptions.ts');

function esc(s) {
	let out = '';
	for (const b of g.g_option_string_to_bytes(s)) out += b < 0x20 || b > 0x7e || b === 0x5c ? '\\x' + b.toString(16).padStart(2, '0') : String.fromCharCode(b);
	return out;
}
const nstr = s => s == null ? 'N' : 'S' + esc(s);
const strv = v => v == null ? 'N' : 'v' + v.length + v.map(s => '\t' + nstr(s)).join('');
function dbl(d) {
	if (Number.isNaN(d)) return 'dnan';
	const view = new DataView(new ArrayBuffer(8));
	view.setFloat64(0, d);
	return 'd' + view.getBigUint64(0).toString(16).padStart(16, '0');
}
const bool = v => 'b' + (v === true ? 1 : v === false ? 0 : v);
const hexBytes = bytes => bytes.map(b => b.toString(16).padStart(2, '0')).join('');
function variant(v) {
	switch (v.signature) {
	case 'b': return 'b' + (v.value ? 1 : 0);
	case 'i': return 'i' + v.value;
	case 'x': return 'x' + v.value;
	case 'd': return dbl(v.value);
	case 's': return nstr(v.value);
	case 'as': return strv(v.value);
	case 'ay': return 'y' + hexBytes(v.value);
	case 'aay': return 'w' + v.value.length + v.value.map(e => '\ty' + hexBytes(e)).join('');
	default: return '?' + v.signature;
	}
}

const box = value => ({ value });
const E = (longName, shortName, flags, arg, argData, description, argDescription) =>
	({ longName, shortName, flags, arg, argData, description, argDescription });
const F = g;

// report lines shared by callbacks, hooks and the final values
function recorder() {
	const lines = [];
	const cbRecord = (optionName, value, data) => {
		lines.push('cb\t' + esc(optionName) + '\t' + nstr(value) + '\t' + nstr(data));
		return true;
	};
	const cbFail = (optionName, value, data, error) => {
		lines.push('cb\t' + esc(optionName) + '\t' + nstr(value) + '\tfail');
		if (value === 'ok') return true;
		if (value === 'seterror') g.g_set_error(error, g.G_OPTION_ERROR, g.G_OPTION_ERROR_BAD_VALUE, 'custom failure for ' + optionName);
		return false;
	};
	const label = data => data ?? 'main';
	const hookPre = (context, group, data) => {
		lines.push('hook\tpre\t' + label(data));
		return true;
	};
	const hookError = (context, group, data, error) => {
		lines.push('hook\terror\t' + label(data) + '\t' + nstr(error && error.value ? error.value.message : null));
	};
	const val = (name, repr) => lines.push('val\t' + name + '\t' + repr);
	return { lines, cbRecord, cbFail, hookPre, hookError, label, val };
}

function kitchen(r) {
	const k = {
		flag: box(2), color: box(2), name: box('init'), count: box(7), file: box(null), tags: box(['pre']),
		includes: box(null), ratio: box(0.5), big: box(-1n), hidden: box(false), old: box(false), nodesc: box(false),
		argnone: box(false), dup1: box(false), dup2: box(false), noalias: box(false), wide: box(null), rest: box(null),
		level: box(3), eflag: box(false), inmain: box(false), enoalias: box(null), secret: box(false), cdup: box(false),
		qhidden: box(false), umlaut: box(false),
	};
	const hookPost = (context, group, data, error) => {
		r.lines.push('hook\tpost\t' + r.label(data));
		if (data && k.level.value === 99) {
			g.g_set_error(error, g.G_OPTION_ERROR, g.G_OPTION_ERROR_FAILED, 'post-parse refused level ' + k.level.value);
			return false;
		}
		return true;
	};
	const context = g.g_option_context_new('- exercise the parser');
	g.g_option_context_set_summary(context, 'Summary line one.\nSummary line two.');
	g.g_option_context_set_description(context, 'Report bugs to nobody.');
	g.g_option_context_set_translation_domain(context, 'kitchen');
	g.g_option_context_add_main_entries(context, [
		E('flag', 'f', 0, F.G_OPTION_ARG_NONE, k.flag, 'A boolean flag', null),
		E('no-color', 'n', F.G_OPTION_FLAG_REVERSE, F.G_OPTION_ARG_NONE, k.color, 'Disable color', null),
		E('name', 's', 0, F.G_OPTION_ARG_STRING, k.name, 'A string', 'NAME'),
		E('count', 'c', 0, F.G_OPTION_ARG_INT, k.count, 'An integer', 'N'),
		E('file', 'F', 0, F.G_OPTION_ARG_FILENAME, k.file, 'A filename', 'PATH'),
		E('tag', 't', 0, F.G_OPTION_ARG_STRING_ARRAY, k.tags, 'Repeatable string', 'TAG'),
		E('include', 'I', 0, F.G_OPTION_ARG_FILENAME_ARRAY, k.includes, 'Repeatable filename', 'DIR'),
		E('ratio', 'r', 0, F.G_OPTION_ARG_DOUBLE, k.ratio, 'A double', 'R'),
		E('big', 'b', 0, F.G_OPTION_ARG_INT64, k.big, 'A 64-bit integer', 'B'),
		E('cb', 'x', 0, F.G_OPTION_ARG_CALLBACK, r.cbRecord, 'Callback with value', 'VAL'),
		E('cb-none', 'y', F.G_OPTION_FLAG_NO_ARG, F.G_OPTION_ARG_CALLBACK, r.cbRecord, 'Callback without value', null),
		E('cb-opt', 'z', F.G_OPTION_FLAG_OPTIONAL_ARG, F.G_OPTION_ARG_CALLBACK, r.cbRecord, 'Callback with optional value', 'OPT'),
		E('cb-file', '', F.G_OPTION_FLAG_FILENAME, F.G_OPTION_ARG_CALLBACK, r.cbRecord, 'Callback with filename', 'FILE'),
		E('cb-fail', '', 0, F.G_OPTION_ARG_CALLBACK, r.cbFail, 'Callback that fails', 'V'),
		E('hidden', '', F.G_OPTION_FLAG_HIDDEN, F.G_OPTION_ARG_NONE, k.hidden, 'Hidden option', null),
		E('old', '', F.G_OPTION_FLAG_DEPRECATED, F.G_OPTION_ARG_NONE, k.old, 'Deprecated option', null),
		E('wide', 'W', 0, F.G_OPTION_ARG_STRING, k.wide, 'Width test \u5e45 e\u0301', '\u5e45\u5e45'),
		E('none-desc', '', 0, F.G_OPTION_ARG_NONE, k.nodesc, null, null),
		E('argdesc-none', '', 0, F.G_OPTION_ARG_NONE, k.argnone, 'NONE with arg description', 'IGNORED-ARGUMENT-DESCRIPTION'),
		E('dup', '', 0, F.G_OPTION_ARG_NONE, k.dup1, 'first dup', null),
		E('dup', '', 0, F.G_OPTION_ARG_NONE, k.dup2, 'second dup', null),
		E('noalias', '', 0, F.G_OPTION_ARG_NONE, k.noalias, 'Main noalias', null),
		E(g.G_OPTION_REMAINING, '', 0, F.G_OPTION_ARG_STRING_ARRAY, k.rest, null, '[REST...]'),
	], 'kitchen');
	let group = g.g_option_context_get_main_group(context);
	g.g_option_group_set_parse_hooks(group, r.hookPre, hookPost);
	g.g_option_group_set_error_hook(group, r.hookError);

	group = g.g_option_group_new('extra', 'Extra Options:', 'Show extra options', 'extra-data', null);
	g.g_option_group_add_entries(group, [
		E('level', 'l', 0, F.G_OPTION_ARG_INT, k.level, 'Extra level', 'LVL'),
		E('flag', '', 0, F.G_OPTION_ARG_NONE, k.eflag, 'Extra flag (aliased)', null),
		E('main-shown', 'm', F.G_OPTION_FLAG_IN_MAIN, F.G_OPTION_ARG_NONE, k.inmain, 'Shown in main section', null),
		E('noalias', '', F.G_OPTION_FLAG_NOALIAS, F.G_OPTION_ARG_STRING, k.enoalias, 'No alias option', 'S'),
		E('secret', '', F.G_OPTION_FLAG_HIDDEN, F.G_OPTION_ARG_NONE, k.secret, 'Hidden extra', null),
		E('c-dup', 'c', 0, F.G_OPTION_ARG_NONE, k.cdup, 'Short c collides', null),
		E('ecb', 'e', F.G_OPTION_FLAG_OPTIONAL_ARG, F.G_OPTION_ARG_CALLBACK, r.cbRecord, 'Extra callback', 'E'),
	]);
	g.g_option_group_set_parse_hooks(group, r.hookPre, hookPost);
	g.g_option_group_set_error_hook(group, r.hookError);
	g.g_option_context_add_group(context, group);

	group = g.g_option_group_new('quiet', 'Quiet Options:', 'Show quiet options', null, null);
	g.g_option_group_add_entries(group, [E('q-hidden', '', F.G_OPTION_FLAG_HIDDEN, F.G_OPTION_ARG_NONE, k.qhidden, 'x', null)]);
	g.g_option_context_add_group(context, group);

	group = g.g_option_group_new('gr\u00fcppe', 'Gruppe Options:', 'Show Gruppe options', null, null);
	g.g_option_group_add_entries(group, [E('umlaut', 'u', 0, F.G_OPTION_ARG_NONE, k.umlaut, 'Umlaut group option', null)]);
	g.g_option_context_add_group(context, group);

	const report = () => {
		r.val('flag', bool(k.flag.value)); r.val('color', bool(k.color.value)); r.val('name', nstr(k.name.value));
		r.val('count', 'i' + k.count.value); r.val('file', nstr(k.file.value)); r.val('tags', strv(k.tags.value));
		r.val('includes', strv(k.includes.value)); r.val('ratio', dbl(k.ratio.value)); r.val('big', 'x' + k.big.value);
		for (const n of ['hidden', 'old', 'nodesc', 'argnone', 'dup1', 'dup2', 'noalias']) r.val(n, bool(k[n].value));
		r.val('wide', nstr(k.wide.value)); r.val('rest', strv(k.rest.value)); r.val('level', 'i' + k.level.value);
		r.val('eflag', bool(k.eflag.value)); r.val('inmain', bool(k.inmain.value)); r.val('enoalias', nstr(k.enoalias.value));
		for (const n of ['secret', 'cdup', 'qhidden', 'umlaut']) r.val(n, bool(k[n].value));
	};
	return { context, report };
}

const contexts = {
	kitchen,
	hentry(r) {
		const host = box(null), verbose = box(2);
		const context = g.g_option_context_new('FILE');
		g.g_option_context_add_main_entries(context, [
			E('host', 'h', 0, F.G_OPTION_ARG_STRING, host, 'Host name', 'HOST'),
			E('verbose', 'v', 0, F.G_OPTION_ARG_NONE, verbose, 'Be verbose', null),
		], null);
		return { context, report: () => { r.val('host', nstr(host.value)); r.val('verbose', bool(verbose.value)); } };
	},
	strict(r) {
		const verbose = box(false), output = box(null);
		const context = g.g_option_context_new('COMMAND [ARGS...]');
		g.g_option_context_set_strict_posix(context, true);
		g.g_option_context_add_main_entries(context, [
			E('verbose', 'v', 0, F.G_OPTION_ARG_NONE, verbose, 'Be verbose', null),
			E('output', 'o', 0, F.G_OPTION_ARG_STRING, output, 'Output file', 'FILE'),
		], null);
		return { context, report: () => { r.val('verbose', bool(verbose.value)); r.val('output', nstr(output.value)); } };
	},
	ignore(r) {
		const verbose = box(false), output = box(null), level = box(0), gflag = box(false);
		const context = g.g_option_context_new(null);
		g.g_option_context_set_ignore_unknown_options(context, true);
		g.g_option_context_add_main_entries(context, [
			E('verbose', 'v', 0, F.G_OPTION_ARG_NONE, verbose, 'Be verbose', null),
			E('output', 'o', 0, F.G_OPTION_ARG_STRING, output, 'Output file', 'FILE'),
			E('level', 'l', 0, F.G_OPTION_ARG_INT, level, 'Level', 'N'),
			E('opt', 'p', F.G_OPTION_FLAG_OPTIONAL_ARG, F.G_OPTION_ARG_CALLBACK, r.cbRecord, 'Optional', 'V'),
		], null);
		const group = g.g_option_group_new('grp', 'Group Options:', 'Show grp options', null, null);
		g.g_option_group_add_entries(group, [E('gflag', 'g', 0, F.G_OPTION_ARG_NONE, gflag, 'Group flag', null)]);
		g.g_option_context_add_group(context, group);
		return {
			context, report: () => {
				r.val('verbose', bool(verbose.value)); r.val('output', nstr(output.value));
				r.val('level', 'i' + level.value); r.val('gflag', bool(gflag.value));
			},
		};
	},
	nohelp(r) {
		const verbose = box(false), rest = box(null);
		const context = g.g_option_context_new(null);
		g.g_option_context_set_help_enabled(context, false);
		g.g_option_context_add_main_entries(context, [
			E('verbose', 'v', 0, F.G_OPTION_ARG_NONE, verbose, 'Be verbose', null),
			E(g.G_OPTION_REMAINING, '', 0, F.G_OPTION_ARG_FILENAME_ARRAY, rest, null, 'FILES'),
		], null);
		return { context, report: () => { r.val('verbose', bool(verbose.value)); r.val('rest', strv(rest.value)); } };
	},
	empty() {
		return { context: g.g_option_context_new(null), report: () => {} };
	},
	emptynohelp() {
		const context = g.g_option_context_new('');
		g.g_option_context_set_help_enabled(context, false);
		return { context, report: () => {} };
	},
	remcb(r) {
		const verbose = box(false);
		const context = g.g_option_context_new(null);
		g.g_option_context_add_main_entries(context, [
			E('verbose', 'v', 0, F.G_OPTION_ARG_NONE, verbose, 'Be verbose', null),
			E(g.G_OPTION_REMAINING, '', 0, F.G_OPTION_ARG_CALLBACK, r.cbRecord, null, 'ITEMS'),
		], null);
		return { context, report: () => r.val('verbose', bool(verbose.value)) };
	},
	prefail(r) {
		const pf = box(4);
		const context = g.g_option_context_new(null);
		const group = g.g_option_group_new('pf', 'PF Options:', 'Show pf options', 'pf-data', null);
		g.g_option_group_add_entries(group, [E('pfopt', '', 0, F.G_OPTION_ARG_INT, pf, 'PF int', 'N')]);
		g.g_option_group_set_parse_hooks(group, (c, gr, data, error) => {
			r.lines.push('hook\tpre\t' + r.label(data));
			g.g_set_error(error, g.G_OPTION_ERROR, g.G_OPTION_ERROR_FAILED, 'pre-parse refused');
			return false;
		}, null);
		g.g_option_group_set_error_hook(group, r.hookError);
		g.g_option_context_add_group(context, group);
		return { context, report: () => r.val('pfopt', 'i' + pf.value) };
	},
};

// GApplication fixtures: Mousepad 0.7.0 (mousepad/mousepad-application.c
// option_entries and mousepad_application_init) and Thunar 4.21.7
// (thunar/thunar-application.c option_entries and thunar_application_init)
const gapps = {
	mousepad(r) {
		const app = a.g_application_options_new('org.xfce.mousepad', a.G_APPLICATION_HANDLES_COMMAND_LINE | a.G_APPLICATION_HANDLES_OPEN);
		const encoding = (optionName, value, data, error) => {
			r.cbRecord(optionName, value, data, error);
			if (value === 'bogus') r.runtime.printerr('Invalid encoding \'' + value + '\': ignored\n');
			return true;
		};
		a.g_application_add_main_option(app, 'opening-mode', 'o', 0, F.G_OPTION_ARG_STRING,
			'File opening mode: "tab", "window" or "mixed" (open tabs in a new window)', 'MODE');
		a.g_application_add_main_option_entries(app, [
			E('encoding', 'e', F.G_OPTION_FLAG_OPTIONAL_ARG, F.G_OPTION_ARG_CALLBACK, encoding,
				'Encoding to be used to open files (leave empty to open files in the encoding dialog)', 'ENCODING'),
			E('list-encodings', '', 0, F.G_OPTION_ARG_NONE, null, 'Display a list of possible encodings to open files', null),
			E('line', 'l', 0, F.G_OPTION_ARG_INT, null, 'Line number the cursor to position to (LINE > 0 from top, LINE < 0 from bottom)', 'LINE'),
			E('column', 'c', 0, F.G_OPTION_ARG_INT, null, 'Column number the cursor to position to (COLUMN >= 0 from start, COLUMN < 0 from end)', 'COLUMN'),
			E('preferences', '', 0, F.G_OPTION_ARG_NONE, null, 'Open the preferences dialog', null),
			E('disable-server', '', 0, F.G_OPTION_ARG_NONE, null, 'Do not register with the D-BUS session message bus', null),
			E('quit', 'q', 0, F.G_OPTION_ARG_NONE, null, 'Quit a running Mousepad primary instance', null),
			E('version', 'v', 0, F.G_OPTION_ARG_NONE, null, 'Print version information and exit', null),
			E(g.G_OPTION_REMAINING, '', 0, F.G_OPTION_ARG_FILENAME_ARRAY, null, null, '[FILES...]'),
		]);
		return { app, prgname: 'org.xfce.mousepad', report: () => {} };
	},
	thunar(r) {
		const optVersion = box(false), optSmClientId = box(null);
		const app = a.g_application_options_new('org.xfce.Thunar', 0);
		app.flags = a.G_APPLICATION_HANDLES_COMMAND_LINE;
		a.g_application_add_main_option_entries(app, [
			E('bulk-rename', 'B', 0, F.G_OPTION_ARG_NONE, null, 'Open the bulk rename dialog', null),
			E('window', 'w', 0, F.G_OPTION_ARG_NONE, null, 'Force open in a new window', null),
			E('daemon', '', 0, F.G_OPTION_ARG_NONE, null, 'Run in daemon mode', null),
			E('sm-client-id', '', F.G_OPTION_FLAG_HIDDEN, F.G_OPTION_ARG_STRING, optSmClientId, null, null),
			E('quit', 'q', 0, F.G_OPTION_ARG_NONE, null, 'Quit a running Thunar instance', null),
			E('version', 'V', 0, F.G_OPTION_ARG_NONE, optVersion, 'Print version information and exit', null),
			E(g.G_OPTION_REMAINING, '', 0, F.G_OPTION_ARG_FILENAME_ARRAY, null, null, null),
		]);
		a.g_application_set_option_context_parameter_string(app, '[URL \u2026]');
		a.g_application_set_option_context_summary(app, 'Arguments:\n  URL' + ' '.repeat(24) + 'Location to open');
		return {
			app, prgname: 'Thunar', report: () => {
				r.val('opt_version', bool(optVersion.value));
				r.val('opt_sm_client_id', nstr(optSmClientId.value));
			},
		};
	},
	'gapp-full'(r) {
		const local = box(false), extra = box(0), second = box(false);
		const app = a.g_application_options_new('org.example.Full',
			a.G_APPLICATION_HANDLES_COMMAND_LINE | a.G_APPLICATION_CAN_OVERRIDE_APP_ID | a.G_APPLICATION_ALLOW_REPLACEMENT);
		a.g_application_set_version(app, '1.2.3');
		a.g_application_set_option_context_parameter_string(app, 'FILES');
		a.g_application_set_option_context_summary(app, 'Full summary');
		a.g_application_set_option_context_description(app, 'Full description');
		a.g_application_add_main_option(app, 'bool', 'b', 0, F.G_OPTION_ARG_NONE, 'Bool', null);
		a.g_application_add_main_option(app, 'rev', 'r', F.G_OPTION_FLAG_REVERSE, F.G_OPTION_ARG_NONE, 'Reverse bool', null);
		a.g_application_add_main_option(app, 'str', 's', 0, F.G_OPTION_ARG_STRING, 'Str', 'S');
		a.g_application_add_main_option(app, 'int', 'i', 0, F.G_OPTION_ARG_INT, 'Int', 'I');
		a.g_application_add_main_option(app, 'file', 'f', 0, F.G_OPTION_ARG_FILENAME, 'File', 'F');
		a.g_application_add_main_option(app, 'strv', 'a', 0, F.G_OPTION_ARG_STRING_ARRAY, 'Strv', 'A');
		a.g_application_add_main_option(app, 'files', 'F', 0, F.G_OPTION_ARG_FILENAME_ARRAY, 'Files', 'FS');
		a.g_application_add_main_option(app, 'dbl', 'd', 0, F.G_OPTION_ARG_DOUBLE, 'Double', 'D');
		a.g_application_add_main_option(app, 'i64', 'x', 0, F.G_OPTION_ARG_INT64, 'Int64', 'X');
		a.g_application_add_main_option_entries(app, [
			E('local', 'l', 0, F.G_OPTION_ARG_NONE, local, 'Local storage', null),
			E(g.G_OPTION_REMAINING, '', 0, F.G_OPTION_ARG_FILENAME_ARRAY, null, null, '[FILE...]'),
		]);
		let group = g.g_option_group_new('extra', 'Extra Options:', 'Show extra options', null, null);
		g.g_option_group_add_entries(group, [E('extra-int', '', 0, F.G_OPTION_ARG_INT, extra, 'Extra int', 'N')]);
		a.g_application_add_option_group(app, group);
		group = g.g_option_group_new('second', 'Second Options:', 'Show second options', null, null);
		g.g_option_group_add_entries(group, [E('second-flag', '', 0, F.G_OPTION_ARG_NONE, second, 'Second flag', null)]);
		a.g_application_add_option_group(app, group);
		return {
			app, prgname: null, report: () => {
				r.val('local', bool(local.value)); r.val('extra', 'i' + extra.value); r.val('second', bool(second.value));
			},
		};
	},
	'gapp-cmdline'(r) {
		const gopt = box(null);
		const app = a.g_application_options_new('org.example.Cmdline', a.G_APPLICATION_HANDLES_COMMAND_LINE);
		const group = g.g_option_group_new('grp', 'Group Options:', 'Show grp options', null, null);
		g.g_option_group_add_entries(group, [E('gopt', '', 0, F.G_OPTION_ARG_STRING, gopt, 'Group opt', 'V')]);
		a.g_application_add_option_group(app, group);
		return { app, prgname: null, report: () => r.val('gopt', nstr(gopt.value)) };
	},
	'gapp-service'() {
		const app = a.g_application_options_new('org.example.Service', a.G_APPLICATION_IS_SERVICE | a.G_APPLICATION_HANDLES_OPEN);
		return { app, prgname: null, report: () => {} };
	},
};

function runPort(fixture, mode, argv) {
	const r = recorder();
	const runtime = g.g_option_runtime_new(null);
	r.runtime = runtime;
	let status;
	if (gapps[fixture]) {
		const fx = gapps[fixture](r);
		runtime.prgname = fx.prgname;
		const res = a.parseCommandLine(fx.app, argv, runtime);
		if (res.exitStatus === null && res.options) {
			// the oracle's handle-local-options prints the dict and returns 0
			for (const [key, value] of res.options) r.lines.push('dict\t' + esc(key) + '\t' + value.signature + '\t' + variant(value));
			r.lines.push('local');
		}
		if (!(res.exitStatus === 0 && !res.printVersion && res.options == null)) {
			r.lines.push('argv\t' + res.arguments.length);
			for (const arg of res.arguments) r.lines.push('arg\t' + esc(arg));
			r.lines.push('appid\t' + nstr(fx.app.applicationId));
			r.lines.push('flags\tservice=' + (fx.app.flags & a.G_APPLICATION_IS_SERVICE ? 1 : 0) + ' replace=' + (fx.app.flags & a.G_APPLICATION_REPLACE ? 1 : 0));
			fx.report();
		}
		status = res.exitStatus ?? 0;
	} else {
		const fx = contexts[fixture](r);
		g.g_option_context_set_runtime(fx.context, runtime);
		if (mode !== 'parse') {
			runtime.prgname = g.g_path_get_basename(argv[0]);
			runtime.print(g.g_option_context_get_help(fx.context, mode === 'help-main', null));
			status = 0;
		} else {
			const args = { value: argv.slice() };
			const error = { value: null };
			try {
				const ok = g.g_option_context_parse_strv(fx.context, args, error);
				const e = error.value;
				r.lines.push('status\t' + (ok ? 'ok' : 'fail\t' + (e ? e.domain + '\t' + e.code + '\t' + esc(e.message) : 'none')));
				r.lines.push('argv\t' + args.value.length);
				for (const arg of args.value) r.lines.push('arg\t' + esc(arg));
				fx.report();
				status = ok ? 0 : 1;
			} catch (e) {
				if (!(e instanceof g.GOptionExit)) throw e;
				status = e.status;
			}
		}
	}
	return {
		stdout: runtime.stdout, stderr: runtime.stderr, status,
		report: r.lines.map(l => l + '\n').join(''), warnings: runtime.warnings,
	};
}

let oracle = null;
let oracleDir = null;
function buildOracle() {
	const probe = spawnSync('pkg-config', ['--cflags', '--libs', 'gio-2.0'], { encoding: 'utf8' });
	if (probe.status !== 0) return 'pkg-config gio-2.0 unavailable';
	oracleDir = mkdtempSync(path.join(tmpdir(), 'goption-oracle-'));
	const out = path.join(oracleDir, 'goption-oracle');
	const cc = spawnSync('cc', ['-O1', '-w', '-o', out, path.join(__dirname, 'goption-oracle.c'), ...probe.stdout.trim().split(/\s+/)], { encoding: 'utf8' });
	if (cc.error) return 'cc unavailable: ' + cc.error.message;
	if (cc.status !== 0) return 'oracle build failed: ' + cc.stderr;
	oracle = out;
	return null;
}
const skipReason = buildOracle();
process.on('exit', () => {
	if (oracleDir) rmSync(oracleDir, { recursive: true, force: true });
});

function runOracle(fixture, mode, argv) {
	const hex = argv.map(s => Buffer.from(g.g_option_string_to_bytes(s)).toString('hex'));
	const res = spawnSync(oracle, [fixture, mode, ...hex], {
		stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
		env: { LC_ALL: 'C.UTF-8', PATH: '/usr/bin:/bin', HOME: oracleDir },
	});
	const text = b => g.g_option_string_from_bytes(b);
	return { stdout: text(res.output[1]), stderr: text(res.output[2]), status: res.status, report: text(res.output[3]) };
}

let compared = 0;
let failures = [];
// collects every mismatch so one run shows all of them
function check(fixture, argv, mode = 'parse') {
	const want = runOracle(fixture, mode, argv);
	const got = runPort(fixture, mode, argv);
	const label = fixture + ' ' + mode + ' ' + JSON.stringify(argv);
	compared++;
	if (got.warnings.length) failures.push(label + ' port warnings: ' + got.warnings.join('|'));
	for (const field of ['stdout', 'stderr', 'status', 'report']) {
		if (got[field] !== want[field]) failures.push(label + ' ' + field + '\n  port:   ' + JSON.stringify(got[field]) + '\n  oracle: ' + JSON.stringify(want[field]));
	}
}
function assertNoFailures() {
	const list = failures;
	failures = [];
	assert.equal(list.length, 0, list.length + ' mismatches\n' + list.slice(0, 12).join('\n'));
}

const P = 'prog';
const cases = {
	kitchen: [
		[P], [P, '--help'], [P, '-h'], [P, '-?'], [P, '--help-all'], [P, '--help-extra'], [P, '--help-quiet'],
		[P, '--help-gr\u00fcppe'], [P, '--help-nosuch'], [P, '-fh'], [P, '-c', '5', '--help'], [P, '--bogus'], [P, '-k'], [P, '-fk'],
		[P, '-f', '-n', '-s', 'hello', '-c', '42', '-F', '/tmp/a b', '-r', '2.5', '-b', '9007199254740993'],
		[P, '--flag', '--no-color', '--name=x=y', '--count=-17', '--file=', '--ratio=-0.0', '--big=-9223372036854775808'],
		[P, '-t', 'a', '--tag', 'b', '--tag=c', '-I', 'd1', '--include=d2', '-Id3'],
		[P, '-c'], [P, '--count'], [P, '-s'], [P, '--name'], [P, '-c', 'x'], [P, '--count', '12abc'], [P, '-c', ''],
		[P, '-c', ' 12'], [P, '-c', '12 '], [P, '-c', '0x1F'], [P, '-c', '010'], [P, '-c', '08'], [P, '-c', '+5'], [P, '-c', '-0'],
		[P, '-c', '2147483647'], [P, '-c', '2147483648'], [P, '-c', '-2147483648'], [P, '-c', '-2147483649'],
		[P, '-c', '99999999999999999999'], [P, '-c', '0x'], [P, '-c', '-'], [P, '-c', '0X7fffffff'],
		[P, '-b', '9223372036854775807'], [P, '-b', '9223372036854775808'], [P, '-b', '-9223372036854775809'], [P, '-b', '0x10'], [P, '-b', 'z'],
		[P, '-r', 'nan'], [P, '-r', 'inf'], [P, '-r', '-Infinity'], [P, '-r', '1e400'], [P, '-r', '1e-400'], [P, '-r', '4e-320'],
		[P, '-r', '0x1p-1074'], [P, '-r', '0x1.8p3'], [P, '-r', '0x1p-1075'], [P, '-r', '.5e1'], [P, '-r', '5.'], [P, '-r', '1e'],
		[P, '-r', '1e+'], [P, '-r', ' 1.5'], [P, '-r', '1,5'], [P, '-r', '0x'], [P, '-r', 'nan(12)'], [P, '-r', 'infinit'],
		[P, '-r', '2.2250738585072014e-308'], [P, '-r', '1.7976931348623157e308'], [P, '-r', '1.7976931348623159e308'],
		[P, '-x', 'v1', '-y', '-z', '-z', 'opt', '-z', '-f', '--cb-opt', '--cb-opt=', '--cb-opt', 'last'],
		[P, '--cb', 'one', '--cb=two', '--cb-none', '--cb-file', '/x'], [P, '--cb-none=ignored'], [P, '--cb'],
		[P, '--cb-fail', 'no'], [P, '--cb-fail=seterror'], [P, '--cb-fail', 'ok', '-c', '1'],
		[P, '-c', '5', '-c', '6', '--bogus'], [P, '-f', '-s', 'new', '-t', 'q', '--bogus'],
		[P, '--hidden', '--old', '--none-desc', '--argdesc-none', '--dup', '--noalias'],
		[P, '--extra-flag', '--extra-noalias=z', '--noalias=z', '--extra-level=8', '-m', '--main-shown', '--c-dup'],
		[P, '--extra-level', '99'], [P, '-l', '99', '-f'], [P, '--ex-level=4'], [P, '--extrax-level=4'], [P, '--quiet-q-hidden'],
		[P, '-e', '-ex', '--ecb=1', '--extra-ecb', 'z'], [P, '-u', '--umlaut', '--gr\u00fcppe-umlaut'],
		[P, 'a', '-f', 'b', '--', 'c', '-d'], [P, '--', 'a'], [P, 'a', '--', 'b'], [P, '--', '-f'], [P, '-f', '--'],
		[P, '-'], [P, '-', '--', '-'], [P, '--', '--'], [P, '--bogus', '--', 'x'], [P, '--=eq'],
		[P, '-fn'], [P, '-fnc', '3'], [P, '-cs', '1', '2'], [P, '-cf', '3'], [P, '-fc'], [P, '-fcl', '1'], [P, '-z', '-y'],
		[P, '-W', '\u5e45'], [P, '-s', 'caf\u00e9'], [P, '-s', 'a\udcffb'], [P, '-F', 'a\udcffb'], [P, '-t', '\udce9'],
		[P, '--cb-file', '\udcff'], [P, '-x', '\udcff'], [P, 'rest\udcff'], [P, '-I', '\udcc3\udca9'],
		[P, '-\u00e9'], [P, '-f\u00e9'], [P, '--\u00e9'], ['/usr/local/bin/prog'], ['/usr/local/bin/prog/', '--help'], ['', '--help'],
		['prog with space', '-h'],
	],
	hentry: [[P], [P, '-h', 'example.org'], [P, '-h'], [P, '-?'], [P, '--help'], [P, '-vh', 'x'], [P, '--host=h', 'file'], [P, '--help-all']],
	strict: [
		[P, '-v', 'cmd', '-o', 'x'], [P, 'cmd', '-v'], [P, '-o', 'f', 'cmd', '--', 'a'], [P, '--', '-v'], [P, '-v', '--', 'cmd'],
		[P, '--bogus', 'cmd'], [P, 'cmd', '--bogus'], [P, '-'], [P, '--help'],
	],
	ignore: [
		[P, '-v', '--bogus', 'x'], [P, '-vk'], [P, '-kv'], [P, '-kvl', '3'], [P, '-lk', '3'], [P, '-xyz'], [P, '-gv'],
		[P, '--bogus=1', '-v'], [P, '--output', 'a', '--level=x'], [P, '-p'], [P, '-p', '-v'], [P, '-pv'], [P, '-p', 'val', 'rest'],
		[P, '--opt', '-k'], [P, '--grp-gflag'], [P, '--help'], [P, '-h'], [P, '--', '-v'], [P, '--bogus', '--', 'x'],
		[P, '-k', '--', 'x'], [P, 'a', '--', 'b'], [P, '-v', '--', 'b'], [P, '-lv'], [P, '-l'], [P, '-\u00e9v'], [P, '-v\u00e9k'],
	],
	nohelp: [[P, '--help'], [P, '-h'], [P, '-?'], [P, '-v', 'a', 'b'], [P, 'x\udcff'], [P, '--help-all']],
	empty: [[P], [P, '--help'], [P, 'x', '-y'], [P, '--', 'x']],
	emptynohelp: [[P], [P, '--help'], [P, 'x']],
	remcb: [[P, 'a', '-v', 'b'], [P, '--', '-v'], [P, 'x\udcff'], [P, '--help']],
	prefail: [[P], [P, '--pfopt', '3'], [P, '--help']],
	mousepad: [
		['mousepad'], ['mousepad', '--help'], ['mousepad', '--help-all'], ['mousepad', '--help-gapplication'], ['mousepad', '-h'],
		['mousepad', '-l', '10', '-c', '-3', 'a.txt', 'b.txt'], ['mousepad', '--line=5', '--column', '0', '--', '-c.txt'],
		['mousepad', '-o', 'window', '--opening-mode=mixed', 'x'], ['mousepad', '-e'], ['mousepad', '-e', 'UTF-8', 'f'],
		['mousepad', '-e', '-q'], ['mousepad', '--encoding=ISO-8859-1'], ['mousepad', '--encoding', 'bogus', 'f'],
		['mousepad', '--list-encodings'], ['mousepad', '--preferences', '--disable-server', '-q', '-v'], ['mousepad', '-qv'],
		['mousepad', '--version'], ['mousepad', '-l'], ['mousepad', '-l', 'x'], ['mousepad', '--line', '9999999999'],
		['mousepad', '--bogus'], ['mousepad', '--gapplication-service'], ['mousepad', '--gapplication-service', 'f'],
		['mousepad', 'caf\u00e9.txt', 'bad\udcff.txt'], ['mousepad', '-o', 'bad\udcff'], ['mousepad', '-l', '0', '-c', '0'],
		['mousepad', '--', '--', 'x'], ['mousepad', '-'],
	],
	thunar: [
		['thunar'], ['thunar', '--help'], ['thunar', '--help-all'], ['thunar', '-?'], ['thunar', '-B'], ['thunar', '-w', '/tmp', 'sftp://h/x'],
		['thunar', '--daemon'], ['thunar', '--sm-client-id', 'abc'], ['thunar', '--sm-client-id'], ['thunar', '-q'], ['thunar', '-V'],
		['thunar', '--version'], ['thunar', '-Bwq'], ['thunar', '--bulk-rename', '--', '-weird'], ['thunar', '--nosuch'],
		['thunar', '-x'], ['thunar', '--gapplication-service'], ['thunar', '--help-gapplication'], ['thunar', 'f\udcff'],
	],
	'gapp-full': [
		['full'], ['full', '--help'], ['full', '--help-all'], ['full', '--help-extra'], ['full', '--help-second'], ['full', '--help-gapplication'],
		['full', '--version'], ['full', '--version', 'x', '--bogus'], ['full', '-b', '-r', '-s', 'str', '-i', '7', '-f', 'f\udcff', '-a', 'x', '-a', 'y',
			'-F', 'p', '-F', 'q', '-d', '0.25', '-x', '-5', '-l', 'file1', '--', 'file2'],
		['full', '--bool', '--rev', '--str=', '--int=0', '--dbl=0', '--i64=0', '--strv='],
		['full', '-i', '3', '-i', '4'], ['full', '--extra-int', '5', '--second-flag'], ['full', '--gapplication-app-id', 'org.example.Other'],
		['full', '--gapplication-app-id=org.example.Two', '--gapplication-replace', '--gapplication-service'],
		['full', '--gapplication-replace', 'a'], ['full', '-d', 'nan'], ['full', '-d', '-0.0'], ['full', '-s', 'bad\udcff'],
		['full', '--bogus'], ['full', '-i'], ['full', '--str', '\u5e45'],
	],
	'gapp-cmdline': [
		['cmd'], ['cmd', '--help'], ['cmd', '-h', 'x'], ['cmd', '--gopt', 'v', '--bogus', 'x', '-k'], ['cmd', '--grp-gopt=w'],
		['cmd', '--gapplication-service'], ['cmd', '--', '--gopt', 'v'], ['cmd', '-kq', '--help-all'],
	],
	'gapp-service': [['svc'], ['svc', '--help'], ['svc', '--help-all'], ['svc', '--gapplication-service'], ['svc', 'file']],
};

// tokens for seeded random kitchen command lines
const pool = ['-f', '-n', '--flag', '--no-color', '-s', 'x', '--name', '--name=a b', '-c', '5', '08', '--count=0x10', '-3',
	'-F', '/tmp/\u00e9', '-t', 'a', '--tag', 'b', '-I', 'd1', '--include=d2', '-r', '1.5', '--ratio=1e400', '-b', '123',
	'--big', '-x', 'v', '-y', '-z', '-zq', '--cb-opt', '--cb-opt=o', '--cb-file', '--cb-fail', 'ok', '--cb-fail=seterror',
	'--hidden', '--old', '-W', '\u5e45', '--dup', '--noalias', '--extra-flag', '--extra-noalias=q', '-l', '99', '4', '-m',
	'--c-dup', '-e', '-ex', '--ecb=1', '-u', '--gr\u00fcppe-umlaut', '--', '-', 'file1', 'file2', '-fn', '-fc', '7', '-fcl',
	'-?', '-h', '--help', '--help-all', '--help-extra', '--help-quiet', '--bogus', '-k', '-ffk', '--quiet-q-hidden', '--=eq',
	'--level'];
const ignorePool = ['-v', '-k', '-vk', '-kv', '-l', '3', '-lv', '-o', 'out', '--output=o', '-p', '-pv', 'val', '--opt',
	'--bogus', '--bogus=1', '-g', '--grp-gflag', '--', '-', 'a', 'b', '-xyz', '--level=2', '-gk'];
let seed = 0x2545f491;
function rand(n) {
	seed ^= seed << 13; seed >>>= 0;
	seed ^= seed >>> 17;
	seed ^= seed << 5; seed >>>= 0;
	return seed % n;
}
function randomLines(from, count, max) {
	const out = [];
	for (let i = 0; i < count; i++) {
		const argv = [P];
		const n = rand(max + 1);
		for (let j = 0; j < n; j++) argv.push(from[rand(from.length)]);
		out.push(argv);
	}
	return out;
}

test('GOptionContext fixtures match the host GLib byte for byte', { skip: skipReason ?? false }, () => {
	for (const fixture of Object.keys(contexts)) {
		for (const argv of cases[fixture]) check(fixture, argv);
		check(fixture, [P], 'help-main');
		check(fixture, [P], 'help-all');
	}
	assertNoFailures();
});

test('seeded random kitchen and ignore-unknown command lines match the host GLib', { skip: skipReason ?? false }, () => {
	for (const argv of randomLines(pool, 400, 7)) check('kitchen', argv);
	for (const argv of randomLines(ignorePool, 200, 6)) check('ignore', argv);
	assertNoFailures();
});

test('Mousepad 0.7.0 and Thunar 4.21.7 GApplication command lines match the host GLib', { skip: skipReason ?? false }, () => {
	for (const fixture of ['mousepad', 'thunar']) for (const argv of cases[fixture]) check(fixture, argv);
	assertNoFailures();
});

test('GApplication packing, version, app id, replace and service options match the host GLib', { skip: skipReason ?? false }, () => {
	for (const fixture of ['gapp-full', 'gapp-cmdline', 'gapp-service']) for (const argv of cases[fixture]) check(fixture, argv);
	assertNoFailures();
});

test('integer parsing follows musl strtol: no C23 0b prefix (host glibc 2.41 differs)', () => {
	const got = runPort('kitchen', 'parse', [P, '-c', '0b11']);
	assert.match(got.report, /status\tfail\tg-option-context-error-quark\t1\tCannot parse integer value \\xe2\\x80\\x9c0b11\\xe2\\x80\\x9d for -c\n/);
	const big = runPort('kitchen', 'parse', [P, '-b', '0b1']);
	assert.match(big.report, /Cannot parse integer value/);
});

test('GApplication packs the vibeOS D-Bus value shape', () => {
	const r = recorder();
	const fx = gapps['gapp-full'](r);
	const res = a.parseCommandLine(fx.app, ['full', '-b', '-s', 'v', '-f', 'p', '-F', 'q', '-x', '2', '-a', 'm'], g.g_option_runtime_new(null));
	const map = new Map(res.options);
	assert.deepEqual(map.get('bool'), { signature: 'b', value: true });
	assert.deepEqual(map.get('str'), { signature: 's', value: 'v' });
	assert.deepEqual(map.get('file'), { signature: 'ay', value: [112, 0] });
	assert.deepEqual(map.get('files'), { signature: 'aay', value: [[113, 0]] });
	assert.deepEqual(map.get('i64'), { signature: 'x', value: 2n });
	assert.deepEqual(map.get('strv'), { signature: 'as', value: ['m'] });
	assert.deepEqual(res.arguments, ['full']);
	assert.equal(res.exitStatus, null);
});

test('invocation count', { skip: skipReason ?? false }, () => {
	// keeps the comparison count visible in the test output
	assert.ok(compared >= 870, 'compared ' + compared);
	console.log('# goption invocations compared: ' + compared);
});

if (skipReason) console.log('# goption oracle skipped: ' + skipReason);
