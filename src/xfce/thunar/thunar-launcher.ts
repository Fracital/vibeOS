// Thunar 4.21.7 c5787ce8: shared thunar_file_execute, ExecutePolicy construction,
// xfce_expand_desktop_entry_field_codes, and G_SPAWN_ERROR mapping.
// GPL-2.0-or-later; see THUNAR.LICENSE.
import type { FileSystem, Launcher } from '../../vgtk/platform/types';
import { shellArgv } from '../session/guest-spawn';
import { parseDesktopFile, stringValue, rawValue, localeValue, booleanValue } from '../../dom/desktopEntry';
import { GioError, localLocation, type ExecutePolicy, type ThunarFile, type ThunarFileCache } from './thunar-file';
import type { ThunarFileMetadata } from './thunar-file-metadata';
import type { ThunarContentTypes } from './thunar-content-types';
import type { ThunarPreferences } from './thunar-preferences';

const spawnErrors: Record<string, [string, string]> = {
	ENOENT: ['NOENT', 'No such file or directory'], EACCES: ['ACCES', 'Permission denied'], EPERM: ['PERM', 'Operation not permitted'],
	ENOEXEC: ['NOEXEC', 'Exec format error'], ENOTDIR: ['NOTDIR', 'Not a directory'], EISDIR: ['ISDIR', 'Is a directory'],
	ENAMETOOLONG: ['NAMETOOLONG', 'File name too long'], ELOOP: ['LOOP', 'Too many levels of symbolic links'],
};

export function spawnError(program: string, error: unknown): GioError {
	const text = error instanceof Error ? error.message : String(error);
	const errno = (error as { code?: unknown })?.code;
	const key = typeof errno === 'string' && spawnErrors[errno] ? errno : /no program|not found|ENOENT/i.test(text) ? 'ENOENT' : /EACCES|permission denied/i.test(text) ? 'EACCES' : undefined;
	if (!key) return new GioError('FAILED', 'Failed to execute child process \u201c' + program + '\u201d (' + text + ')', 'g-exec-error-quark');
	const [code, message] = spawnErrors[key];
	return new GioError(code, 'Failed to execute child process \u201c' + program + '\u201d (' + message + ')', 'g-exec-error-quark');
}

// g_shell_quote
export const shellQuote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";

const uriToPath = (uri: string): string | null => {
	if (uri.startsWith('/')) return uri;
	if (!/^file:/i.test(uri)) return null;
	try { return localLocation(uri).path; } catch { return null; }
};
const toUri = (location: string) => location.startsWith('/') ? localLocation(location).uri : location;

// xfce_expand_desktop_entry_field_codes
export function expandDesktopEntryFieldCodes(command: string, uriList: readonly string[], icon: string | null, name: string | null, uri: string | null, requiresTerminal: boolean): string {
	let string = requiresTerminal ? 'xfce-open --launch TerminalEmulator ' : '';
	for (let p = 0; p < command.length; p++) {
		if (command[p] !== '%' || p + 1 >= command.length) { string += command[p]; continue; }
		const code = command[++p];
		switch (code) {
			case 'f': case 'F': {
				const paths = uriList.map(uriToPath);
				for (let i = 0; i < paths.length; i++) {
					const filename = paths[i];
					if (filename !== null) string += shellQuote(filename);
					if (code === 'f') break;
					if (i + 1 < paths.length) string += ' ';
				}
				break;
			}
			case 'u': case 'U':
				for (let i = 0; i < uriList.length; i++) {
					string += shellQuote(uriList[i]);
					if (code === 'u') break;
					if (i + 1 < uriList.length) string += ' ';
				}
				break;
			case 'i': if (icon) string += '--icon ' + shellQuote(icon); break;
			case 'c': if (name) string += shellQuote(name); break;
			case 'k': if (uri) string += shellQuote(uri); break;
			case '%': string += '%'; break;
		}
	}
	return string;
}

// g_shell_parse_argv with its GShellError codes
function shellParseArgv(command: string): string[] {
	try { return shellArgv(command); }
	catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		throw new GioError(/empty/i.test(message) ? 'EMPTY_STRING' : /quote|backslash/i.test(message) ? 'BAD_QUOTING' : 'FAILED', message, 'g-shell-error-quark');
	}
}

const shellScriptPolicy: Record<string, ExecutePolicy['shellScripts']> = {
	THUNAR_EXECUTE_SHELL_SCRIPT_NEVER: 'never',
	THUNAR_EXECUTE_SHELL_SCRIPT_ASK: 'ask',
	THUNAR_EXECUTE_SHELL_SCRIPT_ALWAYS: 'always',
};

export interface ExecutePolicyDeps {
	env: Readonly<Record<string, string>>;
	prefs?: Pick<ThunarPreferences, 'getProperty'>;
	metadata: ThunarFileMetadata;
	types: ThunarContentTypes;
}

export async function createExecutePolicy(deps: ExecutePolicyDeps): Promise<ExecutePolicy> {
	await deps.types.load();
	return {
		systemDataDirs: (deps.env.XDG_DATA_DIRS ?? '/usr/local/share:/usr/share').split(':').filter(dir => dir.startsWith('/')),
		metadataSupported: false,
		shellScripts: shellScriptPolicy[deps.prefs?.getProperty<string>('misc-exec-shell-scripts-by-default') ?? ''] ?? 'never',
		contentType: file => deps.metadata.contentType(file),
		contentTypeCanExecute: type => deps.types.canBeExecutable(type),
		contentTypeIsA: (type, supertype) => deps.types.isA(type, supertype),
		contentTypeEquals: (a, b) => deps.types.equals(a, b),
	};
}

export interface ExecuteFileDeps {
	files: ThunarFileCache;
	fs: Pick<FileSystem, 'readFile'>;
	env: Readonly<Record<string, string>>;
	launcher: Pick<Launcher, 'spawn'>;
	policy: ExecutePolicy;
}

const notPortedError = (what: string) => new GioError('NOT_SUPPORTED', what + ' is not ported to vibeOS');

// thunar_file_execute
export async function executeThunarFile(
	deps: ExecuteFileDeps,
	file: ThunarFile,
	workingDirectory: string | null,
	inTerminal: boolean,
	fileList: readonly string[],
): Promise<void> {
	const uriList = fileList.map(toUri);
	const location = file.path ?? file.uri;
	let argv: string[] | null = null;
	let directory: string | null = null;
	if (file.isDesktopFile()) {
		const secure = (await deps.files.canExecute(file, deps.policy)).canExecute;
		let text: string;
		try {
			if (file.path === null) throw new GioError('NOT_SUPPORTED', 'Operation not supported');
			text = new TextDecoder().decode(await deps.fs.readFile(file.path));
		} catch (error) {
			throw new GioError('INVAL', 'Failed to parse the desktop file: ' + (error instanceof Error ? error.message : String(error)), 'g-file-error-quark');
		}
		const keyFile = parseDesktopFile(text), group = 'Desktop Entry';
		const type = stringValue(keyFile, group, 'Type');
		if (type === 'Application') {
			const exec = rawValue(keyFile, group, 'Exec');
			if (exec === undefined) throw new GioError('INVAL', 'No Exec field specified', 'g-file-error-quark');
			if (!secure) throw notPortedError('The untrusted application launcher dialog (thunar_dialogs_show_insecure_program)');
			const name = localeValue(keyFile, group, 'Name', deps.env.LANG ?? 'C') ?? null;
			const icon = stringValue(keyFile, group, 'Icon') ?? null;
			directory = stringValue(keyFile, group, 'Path') ?? null;
			const terminal = booleanValue(keyFile, group, 'Terminal');
			argv = shellParseArgv(expandDesktopEntryFieldCodes(exec, uriList, icon, name, location, terminal));
		} else if (type === 'Link') {
			const url = stringValue(keyFile, group, 'URL');
			if (url === undefined) throw new GioError('INVAL', 'No URL field specified', 'g-file-error-quark');
			if (!secure) throw notPortedError('The untrusted link launcher dialog (thunar_dialogs_show_insecure_program)');
			argv = ['xfce-open', url];
		} else {
			throw new GioError('INVAL', 'Invalid desktop file', 'g-file-error-quark');
		}
	} else {
		let command = expandDesktopEntryFieldCodes(shellQuote(location) + ' %F', uriList, null, null, null, false);
		if (inTerminal) command = 'xfce-open --launch TerminalEmulator ' + shellQuote(command);
		argv = shellParseArgv(command);
	}
	if (!directory) {
		if (workingDirectory !== null) directory = uriToPath(workingDirectory);
		else if (fileList.length) {
			const path = uriToPath(fileList[0]);
			directory = path === null ? null : path.slice(0, path.lastIndexOf('/')) || '/';
		} else {
			const parent = file.getParentLocation();
			directory = parent === null ? null : parent.path ?? parent.uri;
		}
	}
	try { await deps.launcher.spawn(argv, directory ? { cwd: directory } : undefined); }
	catch (error) { throw spawnError(argv[0] ?? '', error); }
}
