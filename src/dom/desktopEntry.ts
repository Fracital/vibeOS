// Desktop Entry Specification 1.5 (freedesktop.org): the .desktop file format
// every application in vibeOS's applications folder uses, read the way GLib's
// GKeyFile and GDesktopAppInfo read it (groups, keys, locale keys, string
// escapes, lists) and the Exec key quoted and expanded the way garcon and
// xfce_spawn () expand it (field codes %f %F %u %U %i %c %k).

export interface DesktopFileGroup {
	name: string;
	// raw values by key; a localized key keeps its locale ('Name[de]')
	values: Map<string, string>;
}

export interface DesktopFile {
	groups: Map<string, DesktopFileGroup>;
	// lines that are neither a group header, a key, a comment nor blank
	errors: string[];
}

const groupHeader = /^\[([^\[\]\x00-\x1f\x7f]+)\]$/;
const keyLine = /^([A-Za-z0-9-]+)(?:\[([^\]\s]+)\])?\s*=\s?(.*)$/;

// GKeyFile's line rules: comments start with '#', a group header is '[Name]',
// an entry is 'Key[locale]=value'; the first occurrence of a group or key wins
export const parseDesktopFile = (text: string): DesktopFile => {
	const groups = new Map<string, DesktopFileGroup>();
	const errors: string[] = [];
	let current: DesktopFileGroup | null = null;
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.replace(/^\s+/, '');
		if (!line || line.startsWith('#')) continue;
		const header = groupHeader.exec(line.trimEnd());
		if (header) {
			const name = header[1];
			current = groups.get(name) ?? null;
			if (!current) {
				current = { name, values: new Map() };
				groups.set(name, current);
			}
			continue;
		}
		const entry = keyLine.exec(line);
		if (!entry || !current) {
			errors.push(raw);
			continue;
		}
		const key = entry[2] ? `${entry[1]}[${entry[2]}]` : entry[1];
		if (!current.values.has(key)) current.values.set(key, entry[3].replace(/\s+$/, ''));
	}
	return { groups, errors };
};

// a value of type string or localestring: \s \n \t \r \\ (the spec's escapes)
export const unescapeValue = (value: string): string =>
	value.replace(/\\([sntr\\;])/g, (_match, code: string) =>
		code === 's' ? ' ' : code === 'n' ? '\n' : code === 't' ? '\t' : code === 'r' ? '\r' : code
	);

export const escapeValue = (value: string): string =>
	value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\t/g, '\\t').replace(/\r/g, '\\r').replace(/^ /, '\\s');

// a list (strings or localestrings) is separated by ';', '\;' is a literal
// semicolon; the trailing separator is optional
export const splitList = (value: string): string[] => {
	const items: string[] = [];
	let item = '';
	for (let index = 0; index < value.length; index++) {
		const character = value[index];
		if (character === '\\' && index + 1 < value.length) {
			item += character + value[++index];
			continue;
		}
		if (character === ';') {
			items.push(unescapeValue(item));
			item = '';
			continue;
		}
		item += character;
	}
	if (item) items.push(unescapeValue(item));
	return items;
};

export const joinList = (items: readonly string[]): string =>
	items.map((item) => escapeValue(item).replace(/;/g, '\\;')).join(';') + (items.length ? ';' : '');

// the locale names a localestring is looked up under, most specific first
// (lang_COUNTRY@MODIFIER, lang_COUNTRY, lang@MODIFIER, lang), from a POSIX
// ('de_AT.UTF-8@euro') or BCP 47 ('de-AT') locale
export const localeVariants = (locale: string): string[] => {
	const match = /^([a-zA-Z]{2,3})(?:[_-]([a-zA-Z0-9]{2,3}))?(?:\.[^@]*)?(?:@(.+))?$/.exec(locale.trim());
	if (!match) return [];
	const lang = match[1].toLowerCase();
	const country = match[2]?.toUpperCase();
	const modifier = match[3];
	const variants: string[] = [];
	if (country && modifier) variants.push(`${lang}_${country}@${modifier}`);
	if (country) variants.push(`${lang}_${country}`);
	if (modifier) variants.push(`${lang}@${modifier}`);
	variants.push(lang);
	return variants;
};

export const rawValue = (file: DesktopFile, group: string, key: string): string | undefined =>
	file.groups.get(group)?.values.get(key);

export const stringValue = (file: DesktopFile, group: string, key: string): string | undefined => {
	const value = rawValue(file, group, key);
	return value === undefined ? undefined : unescapeValue(value);
};

export const localeValue = (file: DesktopFile, group: string, key: string, locale: string): string | undefined => {
	const values = file.groups.get(group)?.values;
	if (!values) return undefined;
	for (const variant of localeVariants(locale)) {
		const value = values.get(`${key}[${variant}]`);
		if (value !== undefined) return unescapeValue(value);
	}
	const value = values.get(key);
	return value === undefined ? undefined : unescapeValue(value);
};

export const booleanValue = (file: DesktopFile, group: string, key: string): boolean =>
	rawValue(file, group, key) === 'true';

export const listValue = (file: DesktopFile, group: string, key: string): string[] => {
	const value = rawValue(file, group, key);
	return value === undefined ? [] : splitList(value);
};

export const localeListValue = (file: DesktopFile, group: string, key: string, locale: string): string[] => {
	const values = file.groups.get(group)?.values;
	if (!values) return [];
	for (const variant of localeVariants(locale)) {
		const value = values.get(`${key}[${variant}]`);
		if (value !== undefined) return splitList(value);
	}
	return listValue(file, group, key);
};

// The Exec key, after the string unescape: arguments are separated by spaces;
// an argument may be quoted with double quotes, inside which \" \` \$ \\ are
// escapes. A reserved character outside quotes or an unterminated quote makes
// the key invalid (null), as GLib's g_shell_parse_argv () refuses it.
export const parseExec = (exec: string): string[] | null => {
	const argv: string[] = [];
	let current = '';
	let started = false;
	let quoted = false;
	for (let index = 0; index < exec.length; index++) {
		const character = exec[index];
		if (quoted) {
			if (character === '"') {
				quoted = false;
				continue;
			}
			if (character === '\\' && index + 1 < exec.length && '"`$\\'.includes(exec[index + 1])) {
				current += exec[++index];
				continue;
			}
			current += character;
			continue;
		}
		if (character === '"') {
			quoted = true;
			started = true;
			continue;
		}
		if (character === ' ' || character === '\t') {
			if (started) argv.push(current);
			current = '';
			started = false;
			continue;
		}
		if ('`$\\<>|&;*?#()\'"'.includes(character)) return null;
		current += character;
		started = true;
	}
	if (quoted) return null;
	if (started) argv.push(current);
	return argv.length ? argv : null;
};

export const quoteExecArgument = (value: string): string =>
	/^[A-Za-z0-9_./:%=+,@-]+$/.test(value) ? value : '"' + value.replace(/(["`$\\])/g, '\\$1') + '"';

export interface ExecContext {
	// the translated Name (%c)
	name: string;
	// the Icon value (%i expands to --icon <Icon> when there is one)
	icon: string;
	// the location of the desktop file (%k)
	location: string;
}

const fileUri = /^file:\/\//i;
const uriScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const toPath = (value: string): string => {
	if (!fileUri.test(value)) return value;
	try {
		return decodeURIComponent(new URL(value).pathname);
	} catch {
		return value;
	}
};
const toUri = (value: string): string =>
	uriScheme.test(value) ? value : value.startsWith('/') ? 'file://' + encodeURI(value) : value;

// expands the field codes of an Exec argv with the files or URLs to open:
// %f and %u take one (the program is started once per argument by the caller
// when there are more, as garcon does), %F and %U take all of them; a field
// code that is the whole argument and expands to nothing removes it; %% is %
export const expandExec = (argv: readonly string[], targets: readonly string[], context: ExecContext): string[] => {
	const result: string[] = [];
	for (const argument of argv) {
		if (argument === '%F' || argument === '%U') {
			result.push(...targets.map(argument === '%F' ? toPath : toUri));
			continue;
		}
		if (argument === '%i') {
			if (context.icon) result.push('--icon', context.icon);
			continue;
		}
		if ((argument === '%f' || argument === '%u') && !targets.length) continue;
		let expanded = '';
		for (let index = 0; index < argument.length; index++) {
			if (argument[index] !== '%' || index + 1 >= argument.length) {
				expanded += argument[index];
				continue;
			}
			const code = argument[++index];
			if (code === '%') expanded += '%';
			else if (code === 'f') expanded += targets.length ? toPath(targets[0]) : '';
			else if (code === 'u') expanded += targets.length ? toUri(targets[0]) : '';
			else if (code === 'c') expanded += context.name;
			else if (code === 'k') expanded += context.location;
			// %F %U %i inside a longer argument, and the deprecated %d %D %n %N %v %m, expand to nothing
		}
		result.push(expanded);
	}
	return result;
};

// whether the Exec takes several targets in one start (%F, %U)
export const execTakesMany = (argv: readonly string[]): boolean => argv.some((argument) => argument === '%F' || argument === '%U');
export const execTakesTargets = (argv: readonly string[]): boolean => argv.some((argument) => /%[fFuU]/.test(argument));

export interface DesktopAction {
	id: string;
	name: string;
	icon: string;
	exec: string;
}

// one application of the applications folder
export interface DesktopEntry {
	// the desktop file id ('thunar.desktop', 'vibeos-browser.desktop')
	id: string;
	// where it was read from
	path: string;
	type: string;
	name: string;
	genericName: string;
	comment: string;
	icon: string;
	exec: string;
	argv: string[] | null;
	tryExec: string;
	workingDirectory: string;
	url: string;
	categories: string[];
	keywords: string[];
	mimeTypes: string[];
	onlyShowIn: string[];
	notShowIn: string[];
	noDisplay: boolean;
	hidden: boolean;
	terminal: boolean;
	startupNotify: boolean;
	actions: DesktopAction[];
	text: string;
}

export const desktopEntryGroup = 'Desktop Entry';

// the entry of a desktop file, or null when it is not a valid application,
// link or directory (no [Desktop Entry] group, no Type or Name, an
// Application without a valid Exec)
export const desktopEntryFromText = (id: string, path: string, text: string, locale: string): DesktopEntry | null => {
	const file = parseDesktopFile(text);
	const group = desktopEntryGroup;
	if (!file.groups.has(group)) return null;
	const type = stringValue(file, group, 'Type') ?? '';
	const name = localeValue(file, group, 'Name', locale) ?? '';
	if (!type || !name) return null;
	const exec = stringValue(file, group, 'Exec') ?? '';
	const argv = exec ? parseExec(exec) : null;
	if (type === 'Application' && !argv && !booleanValue(file, group, 'Hidden')) return null;
	const actions = listValue(file, group, 'Actions').flatMap((action): DesktopAction[] => {
		const actionGroup = 'Desktop Action ' + action;
		const actionName = localeValue(file, actionGroup, 'Name', locale);
		if (!actionName) return [];
		return [
			{
				id: action,
				name: actionName,
				icon: localeValue(file, actionGroup, 'Icon', locale) ?? '',
				exec: stringValue(file, actionGroup, 'Exec') ?? '',
			},
		];
	});
	return {
		id,
		path,
		type,
		name,
		genericName: localeValue(file, group, 'GenericName', locale) ?? '',
		comment: localeValue(file, group, 'Comment', locale) ?? '',
		icon: localeValue(file, group, 'Icon', locale) ?? '',
		exec,
		argv,
		tryExec: stringValue(file, group, 'TryExec') ?? '',
		workingDirectory: stringValue(file, group, 'Path') ?? '',
		url: stringValue(file, group, 'URL') ?? '',
		categories: listValue(file, group, 'Categories'),
		keywords: localeListValue(file, group, 'Keywords', locale),
		mimeTypes: listValue(file, group, 'MimeType'),
		onlyShowIn: listValue(file, group, 'OnlyShowIn'),
		notShowIn: listValue(file, group, 'NotShowIn'),
		noDisplay: booleanValue(file, group, 'NoDisplay'),
		hidden: booleanValue(file, group, 'Hidden'),
		terminal: booleanValue(file, group, 'Terminal'),
		startupNotify: booleanValue(file, group, 'StartupNotify'),
		actions,
		text,
	};
};

// a desktop file from ordered key value pairs of one [Desktop Entry] group
// and optional action groups; values are escaped, lists joined
export type DesktopValue = string | boolean | readonly string[];
export const serializeDesktopFile = (
	entry: ReadonlyArray<readonly [string, DesktopValue | undefined]>,
	actions: ReadonlyArray<{ id: string; values: ReadonlyArray<readonly [string, DesktopValue | undefined]> }> = []
): string => {
	const lines = (values: ReadonlyArray<readonly [string, DesktopValue | undefined]>): string[] =>
		values.flatMap(([key, value]) => {
			if (value === undefined || value === '') return [];
			if (typeof value === 'boolean') return [`${key}=${value ? 'true' : 'false'}`];
			if (typeof value === 'string') return [`${key}=${escapeValue(value)}`];
			return value.length ? [`${key}=${joinList(value)}`] : [];
		});
	const out = ['[Desktop Entry]', ...lines(entry)];
	for (const action of actions) out.push('', `[Desktop Action ${action.id}]`, ...lines(action.values));
	return out.join('\n') + '\n';
};

// the desktop file id of a file below an applications directory: the path
// relative to it with '/' turned into '-' (the spec's rule for subdirectories)
export const desktopFileId = (relative: string): string => relative.replace(/^\/+/, '').replace(/\//g, '-');
