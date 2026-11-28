// xfce4-appfinder src/appfinder-actions.c, 1ce6be94d8bc0abdd8fd565a55133a1be90496b8.
// Copyright (C) 2011 Nick Schermer <nick@xfce.org>, GPL-2.0-or-later.
// Class init, finalize/free and singleton refcount glue are replaced by worker ownership.
// Regex actions match with the GRegex translation in appfinder-regex.ts and
// expand with the g_match_info_expand_references grammar below.

import type { XfconfChannel, Variant } from '../../vgtk/platform';
import { compareUtf8 } from './appfinder-model';
import { compileRegex, execRegex, type Program } from './appfinder-regex';

export enum AppfinderActionType {
	Prefix,
	Regex,
}

export interface AppfinderAction {
	type: AppfinderActionType;
	uniqueId: number;
	pattern: string | undefined;
	name: string | undefined;
	command: string | undefined;
	save: boolean;
	regex?: Program;
}

export interface ActionResult {
	command: string;
	save: boolean;
}

// xfconf_basic_gvariant_to_gvalue stores D-Bus int16 and int32 as G_TYPE_INT,
// which is all xfconf_channel_get_int and G_VALUE_HOLDS_INT accept.
const intValue = (value: Variant | undefined): number | undefined =>
	(value?.signature === 'i' || value?.signature === 'n') && typeof value.value === 'number' && Number.isInteger(value.value)
		&& value.value >= -2147483648 && value.value <= 2147483647 ? value.value : undefined;
const stringValue = (value: Variant | undefined): string | undefined =>
	value?.signature === 's' && typeof value.value === 'string' ? value.value : undefined;
const boolValue = (value: Variant | undefined): boolean | undefined =>
	value?.signature === 'b' && typeof value.value === 'boolean' ? value.value : undefined;

export class XfceAppfinderActions {
	actions: AppfinderAction[] = [];
	private propertyWatchId = 0;
	private reloadIdleId: ReturnType<typeof setTimeout> | undefined;
	private uniqueId = 1;
	private saving = false;
	private disposed = false;
	private initializing?: Promise<void>;

	constructor(private readonly channel: XfconfChannel, private readonly onError: (error: unknown) => void,
		private readonly onRegexError: (pattern: string, error: unknown) => void = (pattern, error) => console.warn('Failed to create regex for "' + pattern + '":', error)) {}

	init(): Promise<void> {
		if (this.disposed) return Promise.reject(new Error('Appfinder actions disposed'));
		if (!this.initializing) {
			this.initializing = (async () => {
				await this.load(false);
				if (!this.disposed) this.propertyWatchId = this.channel.connect('property-changed-variant', (_, path, value) => this.changed(path, value));
			})().catch(error => { this.initializing = undefined; throw error; });
		}
		return this.initializing;
	}

	dispose(): void {
		this.disposed = true;
		if (this.reloadIdleId !== undefined) clearTimeout(this.reloadIdleId);
		if (this.propertyWatchId) this.channel.disconnect(this.propertyWatchId);
	}

	static loadDefaults(): AppfinderAction[] {
		const defaults: AppfinderAction[] = [
			{ type: 1, uniqueId: 1, pattern: '^(file|http|https):\\/\\/(.*)$', name: 'Open URI', command: 'xfce-open \\0', save: false },
			{ type: 0, uniqueId: 2, pattern: '$', name: 'Terminal command', command: 'xfce-open --launch TerminalEmulator %s', save: true },
			{ type: 0, uniqueId: 3, pattern: '!w', name: 'Wikipedia search', command: 'xfce-open --launch WebBrowser http://en.wikipedia.org/wiki/%s', save: false },
			{ type: 0, uniqueId: 4, pattern: '#', name: 'Man page', command: 'xfce-open --launch TerminalEmulator man %s', save: false },
			{ type: 0, uniqueId: 5, pattern: '/', name: 'Open in file manager', command: 'xfce-open --launch FileManager %S', save: false },
		];
		return defaults.reverse();
	}

	static sort(a: AppfinderAction, b: AppfinderAction): number {
		if (a.type !== b.type) return a.type === AppfinderActionType.Prefix ? -1 : 1;
		if (a.pattern === b.pattern) return 0;
		if (a.pattern === undefined) return 1;
		if (b.pattern === undefined) return -1;
		return -compareUtf8(a.pattern, b.pattern);
	}

	static getDefaultName(type: AppfinderActionType, pattern: string | undefined): string | undefined {
		return this.loadDefaults().find(action => action.type === type && action.pattern === pattern)?.name;
	}

	async load(steal: boolean): Promise<void> {
		const oldActions = steal ? [...this.actions] : [];
		const actions: AppfinderAction[] = [];
		if (await this.channel.hasProperty('/actions')) {
			const ids = await this.channel.getPropertyVariant('/actions');
			// g_value_get_int on a non-int array member returns zero.
			for (const id of ids?.signature === 'av' && Array.isArray(ids.value) ? ids.value as Variant[] : []) {
				const uniqueId = intValue(id) ?? 0;
				const index = oldActions.findIndex(action => action.uniqueId === uniqueId);
				if (index !== -1) {
					actions.unshift(oldActions.splice(index, 1)[0]);
					continue;
				}
				const prop = '/actions/action-' + uniqueId + '/';
				const type = intValue(await this.channel.getPropertyVariant(prop + 'type')) ?? AppfinderActionType.Prefix;
				if (type < AppfinderActionType.Prefix || type > AppfinderActionType.Regex) continue;
				actions.unshift({
					uniqueId,
					type,
					pattern: stringValue(await this.channel.getPropertyVariant(prop + 'pattern')),
					name: stringValue(await this.channel.getPropertyVariant(prop + 'name')),
					command: stringValue(await this.channel.getPropertyVariant(prop + 'command')),
					save: boolValue(await this.channel.getPropertyVariant(prop + 'save')) ?? false,
				});
			}
			this.actions = actions;
		} else {
			this.actions = XfceAppfinderActions.loadDefaults();
			await this.save(true);
		}
		if (boolValue(await this.channel.getPropertyVariant('/migrated-exo-open')) !== true) {
			for (const action of this.actions) action.command = (action.command ?? '').replaceAll('exo-open', 'xfce-open');
			await this.save(true);
			await this.channel.setProperty('/migrated-exo-open', true);
		}
		if (boolValue(await this.channel.getPropertyVariant('/migrated-action-names')) !== true) {
			for (const action of this.actions) {
				if (action.name === undefined) action.name = XfceAppfinderActions.getDefaultName(action.type, action.pattern) ?? '';
			}
			await this.save(true);
			await this.channel.setProperty('/migrated-action-names', true);
		}
		this.actions.sort(XfceAppfinderActions.sort);
	}

	private reloadIdle(): void {
		this.reloadIdleId = undefined;
		if (!this.disposed) void this.load(true).catch(this.onError);
	}

	async reloadNow(): Promise<void> {
		if (this.reloadIdleId !== undefined) clearTimeout(this.reloadIdleId);
		this.reloadIdleId = undefined;
		await this.load(false);
	}

	async save(saveActions: boolean): Promise<void> {
		this.saving = true;
		try {
			const ids: number[] = [];
			for (const action of this.actions) {
				ids.push(action.uniqueId);
				if (saveActions) {
					const prop = '/actions/action-' + action.uniqueId + '/';
					await this.channel.setProperty(prop + 'type', action.type, 'i');
					await this.channel.setProperty(prop + 'pattern', action.pattern ?? '');
					await this.channel.setProperty(prop + 'name', action.name ?? '');
					await this.channel.setProperty(prop + 'command', action.command ?? '');
					await this.channel.setProperty(prop + 'save', action.save);
				}
			}
			await this.channel.setProperty('/actions', ids, 'av', 'i');
		} finally {
			this.saving = false;
		}
	}

	private changed(propName: string, value: Variant | undefined): void {
		if (this.saving || this.disposed) return;
		if (propName === '/actions') {
			if (this.reloadIdleId === undefined) this.reloadIdleId = setTimeout(() => this.reloadIdle(), 0);
		} else {
			// sscanf "%d" and "%30s" both skip leading C whitespace.
			const match = /^\/actions\/action-[ \t\n\v\f\r]*([+-]?\d+)\/[ \t\n\v\f\r]*([^ \t\n\v\f\r]{1,30})/.exec(propName);
			if (!match) return;
			const action = this.actions.find(item => item.uniqueId === Number(match[1]));
			if (!action) return;
			const field = match[2];
			if (field === 'type' && intValue(value) !== undefined) action.type = intValue(value)!;
			else if (field === 'pattern' && stringValue(value) !== undefined) {
				action.pattern = stringValue(value);
				action.regex = undefined;
			} else if (field === 'command' && stringValue(value) !== undefined) action.command = stringValue(value);
			else if (field === 'name' && stringValue(value) !== undefined) action.name = stringValue(value);
			else if (field === 'save' && boolValue(value) !== undefined) action.save = boolValue(value)!;
		}
	}

	static expandCommand(action: AppfinderAction, text: string): string | undefined {
		if (action.command === undefined) return undefined;
		let command = '';
		for (let p = 0; p < action.command.length; p++) {
			const ch = action.command[p];
			if (ch === '%' && p + 1 < action.command.length) {
				switch (action.command[++p]) {
					case 's':
						command += text.slice(action.pattern?.length ?? 0).replace(/^[ \t\r\n\v\f]+/, '');
						break;
					case 'S':
						command += text;
						break;
					case '%':
						command += '%';
						break;
				}
			} else command += ch;
		}
		return command;
	}

	getUniqueId(): number {
		for (; this.uniqueId < 2147483647; this.uniqueId++) {
			if (!this.actions.some(action => action.uniqueId === this.uniqueId)) return this.uniqueId;
		}
		return -1;
	}

	execute(text: string): ActionResult | undefined {
		for (const action of this.actions) {
			if (!action.pattern || !action.command) continue;
			let command: string | undefined;
			switch (action.type) {
				case AppfinderActionType.Prefix:
					if (text.startsWith(action.pattern)) command = XfceAppfinderActions.expandCommand(action, text);
					break;
				case AppfinderActionType.Regex: {
					if (!action.regex) {
						try {
							action.regex = compileRegex(action.pattern);
						} catch (error) {
							// g_message, then the next action is tried.
							this.onRegexError(action.pattern, error);
							break;
						}
					}
					const match = execRegex(action.regex, text);
					// An expansion error ends the search with that error
					// (*error set, found TRUE), which the caller reports.
					if (match) command = expandReferences(action.command, match.strings);
					break;
				}
			}
			if (command !== undefined) return { command, save: action.save };
		}
		return undefined;
	}
}

// g_match_info_expand_references uses backslash references rather than the
// ECMAScript replacement grammar. Keep a case mode across successive pieces,
// including empty captures, exactly as the GLib interpolation loop does.
export function expandReferences(command: string, match: ArrayLike<string | undefined> & { groups?: Record<string, string | undefined> }): string {
	let result = '';
	let casing: 'none' | 'u' | 'U' | 'l' | 'L' = 'none';
	function append(value: string): void {
		for (const char of value) {
			const upper = casing === 'u' || casing === 'U';
			const lower = casing === 'l' || casing === 'L';
			result += upper || lower ? simpleCase(char, upper) : char;
			if (casing === 'u' || casing === 'l') casing = 'none';
		}
	}
	function invalid(at: number, reason: string): never {
		// GLib reports a byte offset into the UTF-8 replacement string.
		const offset = new TextEncoder().encode(command.slice(0, at)).length;
		throw new Error('Error while parsing replacement text \u201c' + command + '\u201d at char ' + offset + ': ' + reason);
	}
	function codepoint(value: number): void {
		// The C interpolation treats an embedded NUL escape as an empty piece.
		if (value === 0) return;
		// JS cannot represent the out-of-range, non-Unicode UTF-8 values that
		// g_unichar_to_utf8 can emit. Do not silently replace with U+FFFD.
		if (value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)) {
			throw new Error('Replacement contains an invalid Unicode code point');
		}
		append(String.fromCodePoint(value));
	}
	const escapes: Record<string, string> = { '\\': '\\', n: '\n', r: '\r', t: '\t', f: '\f', v: '\v', a: '\x07', b: '\b' };
	const digit = (char: string | undefined) => char !== undefined && /^[0-9]$/.test(char);
	const octal = (char: string | undefined) => char !== undefined && /^[0-7]$/.test(char);
	const hex = (char: string | undefined) => char !== undefined && /^[0-9a-fA-F]$/.test(char);
	for (let p = 0; p < command.length;) {
		const char = String.fromCodePoint(command.codePointAt(p)!);
		p += char.length;
		if (char !== '\\') {
			append(char);
			continue;
		}
		if (p === command.length) invalid(p, 'stray final \u201c\\\u201d');
		const escape = command[p++];
		if (escape in escapes) {
			append(escapes[escape]);
		} else if (escape === 'u' || escape === 'U' || escape === 'l' || escape === 'L') {
			casing = escape;
		} else if (escape === 'E') {
			casing = 'none';
		} else if (escape === 'x') {
			let value = 0;
			if (command[p] === '{') {
				p++;
				if (!hex(command[p])) invalid(p, 'hexadecimal digit or \u201c}\u201d expected');
				while (hex(command[p])) value = (value * 16 + parseInt(command[p++], 16)) >>> 0;
				if (command[p] !== '}') invalid(p, 'hexadecimal digit or \u201c}\u201d expected');
				p++;
			} else {
				for (let i = 0; i < 2; i++) {
					if (!hex(command[p])) invalid(p, 'hexadecimal digit expected');
					value = value * 16 + parseInt(command[p++], 16);
				}
			}
			codepoint(value);
		} else if (escape === 'g') {
			if (command[p] !== '<') invalid(p, 'missing \u201c<\u201d in symbolic reference');
			const start = ++p;
			if (command[p] === '>') invalid(p, 'zero-length symbolic reference');
			const numeric = digit(command[p]);
			while (p < command.length && command[p] !== '>') {
				if (numeric ? !digit(command[p]) : !/^[a-zA-Z0-9]$/.test(command[p])) {
					invalid(p, numeric ? 'digit expected' : 'illegal symbolic reference');
				}
				p++;
			}
			if (p === command.length) invalid(p, 'unfinished symbolic reference');
			const name = command.slice(start, p++);
			append((numeric ? match[Number(name)] : match.groups?.[name]) ?? '');
		} else if (digit(escape)) {
			if ((escape === '0' && digit(command[p])) || (octal(escape) && octal(command[p]) && octal(command[p + 1]))) {
				let value = escape === '0' ? 0 : Number(escape);
				const limit = escape === '0' ? 3 : 2;
				for (let i = 0; i < limit && octal(command[p]); i++) value = value * 8 + Number(command[p++]);
				codepoint(value);
			} else {
				let index = Number(escape);
				if (digit(command[p])) index = index * 10 + Number(command[p++]);
				append(match[index] ?? '');
			}
		} else {
			invalid(p - 1, 'unknown escape sequence');
		}
	}
	return result;
}

// GLib applies simple one-codepoint Unicode case mapping, not full string
// mapping (which can expand e.g. sharp s into SS). Handle the Greek simple
// upper mappings whose full uppercase includes a combining iota.
function simpleCase(char: string, upper: boolean): string {
	const value = char.codePointAt(0)!;
	const converted = upper ? char.toUpperCase() : char.toLowerCase();
	if ([...converted].length === 1) return converted;
	if (!upper && value === 0x130) return 'i';
	if (upper) {
		if ((value >= 0x1f80 && value <= 0x1f87) || (value >= 0x1f90 && value <= 0x1f97) ||
			(value >= 0x1fa0 && value <= 0x1fa7)) return String.fromCodePoint(value + 8);
		if (value === 0x1fb3 || value === 0x1fc3 || value === 0x1ff3) return String.fromCodePoint(value + 9);
	}
	return char;
}
