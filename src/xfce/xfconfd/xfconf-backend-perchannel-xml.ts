// xfconf 4.21.2, xfconfd/xfconf-backend-perchannel-xml.c.
// GPL-2.0-only, copyright 2007-2009 Brian Tarricone.
// GNode children keep insertion order. GMarkup and POSIX I/O use worker-safe adapters.
// mmap, GObject lifecycle and compile-time tracing are not ported.
import type { FileSystem, Variant } from '../../vgtk/platform/types';
import { channelIsValid, propertyIsValid, missingChannel, missingProperty, internalError, XfconfError } from './xfconf-backend';
import { lockedState, type LockingUser } from './xfconf-locking-utils';
import { appendValue, defaultValue, fromString, fromVariant, valuesEqual, type StoredValue } from './xfconf-gvaluefuncs';
import type { GHashOrder } from './ghash-order';

export interface XfconfFileSystem extends FileSystem {
	mkdir(path: string, recursive?: boolean): Promise<void>;
	rename(from: string, to: string): Promise<void>;
	unlink(path: string): Promise<void>;
	sync?(path: string): Promise<void>;
}

interface Property {
	name: string;
	children: Map<string, Property>;
	value?: StoredValue;
	systemValue?: StoredValue;
	locked: boolean;
}

interface Channel {
	root: Property;
	locked: boolean;
	dirty: boolean;
}

const property = (name: string): Property => ({ name, children: new Map(), locked: false });
const channel = (): Channel => ({ root: property('/'), locked: false, dirty: false });
const valueOf = (prop?: Property): StoredValue | undefined => prop?.value ?? prop?.systemValue;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

// GMarkup tokenizes bytes and validates UTF-8 only when delivering names and
// text/attribute values. In particular, an invalid byte late in a file must
// not discard earlier callbacks, and unhandled passthrough is not validated.
function byteString(data: Uint8Array): string {
	let result = '';
	for (let i = 0; i < data.length; i += 16384) {
		result += String.fromCharCode(...data.subarray(i, i + 16384));
	}
	return result;
}

function decodeToken(token: string): string {
	const decoded = decoder.decode(Uint8Array.from(token, char => char.charCodeAt(0)));
	if (token.includes('\0') && /[^\x00-\x7f]/.test(token)) throw new Error('Invalid UTF-8 encoded text');
	return decoded;
}

function errnoText(error: unknown): string {
	const code = (error as { code?: string } | undefined)?.code ??
		/\b(EACCES|EPERM|ENOENT|ENOTDIR|EISDIR|EIO|EROFS|ENOSPC|EDQUOT|EEXIST|ENAMETOOLONG|ELOOP|EBUSY|EXDEV|ENFILE|EMFILE|EFBIG)\b/.exec(String(error))?.[1];
	const reasons: Record<string, string> = {
		EACCES: 'Permission denied', EPERM: 'Operation not permitted',
		ENOENT: 'No such file or directory', ENOTDIR: 'Not a directory',
		EISDIR: 'Is a directory', EIO: 'I/O error', EROFS: 'Read-only file system',
		ENOSPC: 'No space left on device', EDQUOT: 'Quota exceeded', EEXIST: 'File exists',
		ENAMETOOLONG: 'Filename too long', ELOOP: 'Symbolic link loop',
		EBUSY: 'Resource busy', EXDEV: 'Cross-device link',
		ENFILE: 'Too many open files in system', EMFILE: 'No file descriptors available',
		EFBIG: 'File too large',
	};
	return reasons[code ?? ''] ?? String(error);
}
const encoder = new TextEncoder();

function lookupNode(root: Property, path: string): Property | undefined {
	if (path === '/' || path === '') return root;
	let node: Property | undefined = root;
	for (const part of path.slice(1).split('/')) node = node?.children.get(part);
	return node;
}

function addProperty(root: Property, path: string): Property {
	let node = root;
	for (const part of path.slice(1).split('/')) {
		let child = node.children.get(part);
		if (!child) {
			child = property(part);
			node.children.set(part, child);
		}
		node = child;
	}
	return node;
}

function prune(node: Property, keepLocked: boolean): void {
	for (const [name, child] of node.children) {
		prune(child, keepLocked);
		if (!child.children.size && !valueOf(child) && !(keepLocked && child.locked)) node.children.delete(name);
	}
}

function resetSingle(root: Property, path: string): void {
	const parts = path.slice(1).split('/');
	const ancestors = [root];
	for (const part of parts) ancestors.push(ancestors.at(-1)!.children.get(part)!);
	for (let i = ancestors.length - 1; i > 0; i--) {
		const node = ancestors[i];
		if (node.children.size || valueOf(node)) break;
		ancestors[i - 1].children.delete(node.name);
	}
}

function unescapeXml(text: string): string {
	return text.replace(/&([^;]+);|&/g, (whole, entity: string | undefined) => {
		const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
		if (entity && Object.hasOwn(named, entity)) return named[entity];
		if (entity && /^#(?:x[0-9a-fA-F]+|[0-9]+)$/.test(entity)) {
			const code = entity.startsWith('#x') ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1));
			if (code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) return String.fromCodePoint(code);
		}
		throw new Error('Invalid XML entity ' + whole);
	});
}

function escapeXml(text: string, blanks = false): string {
	let escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
	// g_markup_escape_text uses lowercase hex for XML 1.1 control references.
	escaped = escaped.replace(/[\x01-\x08\x0b\x0c\x0e-\x1f\x7f-\x84\x86-\x9f]/g, char => '&#x' + char.charCodeAt(0).toString(16) + ';');
	if (blanks) escaped = escaped.replace(/\r/g, '&#xD;').replace(/\n/g, '&#xA;').replace(/\t/g, '&#x9;');
	return escaped;
}

// GMarkup element callbacks, implemented without DOMParser (unavailable in workers).
async function mergeFile(data: Uint8Array, target: Channel, system: boolean, user: LockingUser): Promise<void> {
	const input = byteString(data);
	// GMarkup tracks XML nesting, but xfconfd's callbacks track a single
	// cur_elem, cur_path and list_value rather than a property stack.
	// Preserve those state transitions even for odd but parseable files.
	const stack: string[] = [];
	let curElem: 'none' | 'channel' | 'property' | 'value' = 'none';
	let curPath = '';
	let listValue: StoredValue | undefined;
	const closeElement = () => {
		switch (curElem) {
			case 'channel':
				curElem = 'none';
				curPath = '';
				break;
			case 'property': {
				listValue = undefined;
				const slash = curPath.lastIndexOf('/');
				if (slash >= 0) curPath = curPath.slice(0, slash);
				curElem = slash < 0 || !curPath ? 'channel' : 'property';
				break;
			}
			case 'value':
				curElem = 'property';
				break;
		}
	};
	let offset = 0;
	let seen = false;
	while (offset < input.length) {
		const space = /^[\t\r\n ]+/.exec(input.slice(offset));
		if (space) { offset += space[0].length; continue; }
		const rest = input.slice(offset);
		if (!rest.startsWith('<') && stack.length) {
			const text = /^[^<]+/.exec(rest)![0];
			unescapeXml(decodeToken(text));
			offset += text.length;
			continue;
		}
		const ignored = /^(?:<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>)/.exec(rest);
		if (ignored) { offset += ignored[0].length; continue; }
		if (rest.startsWith('<!DOCTYPE')) {
			let balance = 0;
			let i = 0;
			for (; i < rest.length; i++) {
				if (rest[i] === '<') balance++;
				if (rest[i] === '>' && --balance === 0) break;
			}
			if (i === rest.length) throw new Error('Incomplete doctype');
			offset += i + 1;
			continue;
		}
		const end = /^<\/([a-z]+)[\t\r\n ]*>/.exec(rest);
		if (end) {
			if (stack.pop() !== end[1]) throw new Error('Mismatched XML element');
			closeElement();
			offset += end[0].length;
			continue;
		}
		const start = /^<([a-z]+)(?=[\t\r\n />])((?:[\t\r\n ]*[a-z]+[\t\r\n ]*=[\t\r\n ]*(?:"[^"]*"|'[^']*'))*)[\t\r\n ]*(>|\/>?)/.exec(rest);
		if (!start) throw new Error('Invalid xfconf XML');
		offset += start[0].length;
		const [, tag, attrs, ending] = start;
		const attributes: Record<string, string> = Object.create(null);
		for (const match of attrs.matchAll(/([a-z]+)[\t\r\n ]*=[\t\r\n ]*(?:"([^"]*)"|'([^']*)')/g)) {
			attributes[match[1]] = unescapeXml(decodeToken(match[2] ?? match[3]).replace(/\r\n|[\r\n\t]/g, ' ')).split('\0', 1)[0];
		}
		const allowed = tag === 'channel' ? ['name', 'version', 'locked', 'unlocked'] :
			tag === 'property' ? ['name', 'type', 'value', 'locked', 'unlocked'] : ['type', 'value'];
		if (Object.keys(attributes).some(key => !allowed.includes(key))) throw new Error('Unknown XML attribute');

		if (tag === 'channel') {
			if (curElem !== 'none' || !attributes.name || attributes.version?.split('.')[0] !== '1') throw new Error('Invalid channel element');
			seen = true;
			const lock = await lockedState(attributes.locked, attributes.unlocked, user);
			if (lock !== undefined) {
				if (!system) throw new Error('Lock in user XML');
				if (target.locked && !lock) return;
				if (!target.locked && lock) {
					target.root = property('/');
					target.locked = true;
				}
			}
			curElem = 'channel';
		} else if (tag === 'property') {
			if ((curElem !== 'channel' && curElem !== 'property') || !attributes.name || !attributes.type) throw new Error('Invalid property element');
			// g_strlcpy/g_strlcat use a 4096-byte C buffer. The XML parser
			// intentionally does not run the public property name validator.
			const path = new TextDecoder().decode(encoder.encode(curPath + '/' + attributes.name).subarray(0, 4095));
			if (path.length < 2 || path.includes('//')) throw new Error('Invalid property path');
			const existing = lookupNode(target.root, path);
			let prop: Property;
			let skip = false;
			if (target.locked) {
				// A locked channel only reads system files. An existing node keeps
				// its lock flag; only a newly added leaf is created locked.
				if (existing) {
					existing.value = undefined;
					existing.systemValue = undefined;
					prop = existing;
				} else {
					prop = addProperty(target.root, path);
					prop.locked = true;
				}
			} else if (existing?.locked && !system) {
				prop = existing;
				skip = true;
			} else if (existing) {
				existing.value = undefined;
				// A user file keeps the system value for reset.
				if (system) existing.systemValue = undefined;
				prop = existing;
			} else prop = addProperty(target.root, path);
			if (!skip) {
				if (attributes.locked || attributes.unlocked) {
					// The value is already cleared, so the C proptree_reset is a no-op.
					if (!system) throw new Error('Lock in user XML');
					if (target.locked) prop.locked = true;
					else prop.locked = !!await lockedState(attributes.locked, attributes.unlocked, user);
				}
				// GValue is initialized before parsing; a malformed scalar leaves
				// the default value and aborts the remainder of this file.
				const initial = defaultValue(attributes.type);
				if (system) prop.systemValue = initial;
				else prop.value = initial;
				const value = fromString(attributes.type, attributes.value);
				if (system) prop.systemValue = value;
				else prop.value = value;
				if (value?.items) listValue = value;
			}
			curPath = path;
			curElem = 'property';
		} else if (tag === 'value') {
			if (curElem !== 'property' || !listValue) throw new Error('Unexpected array value');
			const value = fromString(attributes.type, attributes.value);
			if (!value || value.items) throw new Error('Invalid array value');
			appendValue(listValue, value);
			curElem = 'value';
		} else throw new Error('Unknown XML element');
		if (ending === '/') throw new Error('Incomplete empty-element tag');
		if (ending === '/>') closeElement();
		else stack.push(tag);
	}
	if (!seen || stack.length) throw new Error('Incomplete channel XML');
}

// g_ascii_dtostr uses %.17g. Round the exact binary64 rational to 17
// significant decimal digits, with ties to even as in the wasm C printf.
function asciiDouble(value: number): string {
	if (!Number.isFinite(value)) return Number.isNaN(value) ? 'nan' : value < 0 ? '-inf' : 'inf';
	if (value === 0) return Object.is(value, -0) ? '-0' : '0';
	const sign = value < 0 ? '-' : '';
	const magnitude = Math.abs(value);
	const bits = new DataView(new ArrayBuffer(8));
	bits.setFloat64(0, magnitude);
	const binary = bits.getBigUint64(0);
	const biased = Number((binary >> 52n) & 0x7ffn);
	const significand = (binary & ((1n << 52n) - 1n)) | (biased ? 1n << 52n : 0n);
	const binaryExponent = (biased || 1) - 1023 - 52;
	let numerator = significand;
	let denominator = 1n;
	if (binaryExponent >= 0) numerator <<= BigInt(binaryExponent);
	else denominator <<= BigInt(-binaryExponent);
	const ten = (n: number) => 10n ** BigInt(n);
	const atLeastPower = (n: number) => n >= 0
		? numerator >= denominator * ten(n)
		: numerator * ten(-n) >= denominator;
	let exponent = Number(magnitude.toExponential().split('e')[1]);
	while (!atLeastPower(exponent)) exponent--;
	while (atLeastPower(exponent + 1)) exponent++;
	const shift = 16 - exponent;
	if (shift >= 0) numerator *= ten(shift);
	else denominator *= ten(-shift);
	let rounded = numerator / denominator;
	const remainder = (numerator % denominator) * 2n;
	if (remainder > denominator || (remainder === denominator && (rounded & 1n))) rounded++;
	if (rounded === ten(17)) {
		rounded /= 10n;
		exponent++;
	}
	const digits = rounded.toString().replace(/0+$/, '');
	if (exponent < -4 || exponent >= 17) {
		const mantissa = digits.length === 1 ? digits : digits[0] + '.' + digits.slice(1);
		return sign + mantissa + 'e' + (exponent < 0 ? '-' : '+') + String(Math.abs(exponent)).padStart(2, '0');
	}
	const point = exponent + 1;
	if (point <= 0) return sign + '0.' + '0'.repeat(-point) + digits;
	if (point >= digits.length) return sign + digits + '0'.repeat(point - digits.length);
	return sign + digits.slice(0, point) + '.' + digits.slice(point);
}

function formatXmlTag(value: StoredValue | undefined): string {
	if (!value || value.type === 'uint16' || value.type === 'int16' || value.type === 'invalid') return ' type="empty"';
	if (value.items) return ' type="array"';
	const raw = value.variant.value;
	// g_markup_escape_text (NULL) is NULL, which %s prints as (null).
	const text = value.type === 'string' ? (value.nullString ? '(null)' : escapeXml(String(raw), true)) :
		value.type === 'double' || value.type === 'float' ? asciiDouble(raw as number) :
		// upstream uses g_value_get_uchar on a G_TYPE_CHAR and writes zero.
		value.type === 'char' ? '0' : String(raw);
	return ' type="' + value.type + '" value="' + text + '"';
}

function writeNode(node: Property, depth: number, output: string[]): void {
	const spaces = '  '.repeat(depth);
	if (node.value && ['uint16', 'int16', 'invalid'].includes(node.value.type)) node.value = undefined;
	let text = spaces + '<property name="' + escapeXml(node.name) + '"' + formatXmlTag(node.value);
	if (!node.value?.items && !node.children.size) {
		output.push(text + '/>\n');
		return;
	}
	text += '>\n';
	for (const item of node.value?.items ?? []) {
		if (['uint16', 'int16', 'invalid'].includes(item.type)) throw new Error('Unsupported array value in XML');
		const tag = node.value?.type === 'strv' ? ' type="string" value="' + escapeXml(String(item.variant.value)) + '"' : formatXmlTag(item);
		text += spaces + '  <value' + tag + '/>\n';
	}
	// C builds the entire opening tag (including array values) before fputs.
	output.push(text);
	for (const child of node.children.values()) writeNode(child, depth + 1, output);
	output.push(spaces + '</property>\n');
}

export interface BackendOptions {
	configHome: string;
	configDirs: readonly string[];
	user: LockingUser;
	onError?: (error: unknown) => void;
	saveDelay?: number;
	// The daemon's GMainLoop: every backend of one daemon shares it.
	loop?: MainLoop;
}

export interface MainLoop {
	run<T>(operation: () => Promise<T>): Promise<T>;
}

type Change = (channel: string, path: string) => void;

export class XfconfBackendPerchannelXml {
	private readonly channels = new Map<string, Channel>();
	private readonly configSavePath: string;
	private readonly configPaths: string[];
	private saveId: ReturnType<typeof setTimeout> | undefined;
	private change?: Change;
	private tail: Promise<unknown> = Promise.resolve();

	constructor(private readonly fs: XfconfFileSystem, private readonly options: BackendOptions) {
		this.configSavePath = options.configHome + '/xfce4/xfconf/xfce-perchannel-xml';
		this.configPaths = [this.configSavePath, ...options.configDirs.map(dir => dir + '/xfce4/xfconf/xfce-perchannel-xml')];
	}

	async initialize(): Promise<void> {
		try { await this.fs.mkdir(this.configSavePath, true); }
		// xfce_resource_save_location(..., TRUE) frees the path when mkdirhier fails.
		catch { throw new XfconfError('WriteFailure', 'Unable to create configuration directory "(null)"'); }
	}

	// The C main loop serializes backend operations; filesystem calls yield in JS.
	run<T>(operation: () => Promise<T>): Promise<T> {
		if (this.options.loop) return this.options.loop.run(operation);
		const result = this.tail.then(operation);
		this.tail = result.catch(() => undefined);
		return result;
	}

	async set(name: string, path: string, variant: Variant): Promise<void> {
		channelIsValid(name);
		propertyIsValid(path);
		let current = await this.loadChannel(name);
		if (!current) {
			current = channel();
			this.channels.set(name, current);
		}
		const prop = lookupNode(current.root, path);
		// The single-backend C path tests the existing property lock, not
		// channel->locked. In a locked channel an absent property can be added.
		if (prop?.locked) throw new XfconfError('PermissionDenied', 'Permission denied while modifying property "' + path + '" on channel "' + name + '"');
		const value = fromVariant(variant);
		if (valuesEqual(valueOf(prop), value)) return;
		(prop ?? addProperty(current.root, path)).value = value;
		this.change?.(name, path);
		this.scheduleSave(current);
	}

	// xfconf_backend_perchannel_xml_get copies the GValue; the daemon converts it.
	async getValue(name: string, path: string): Promise<StoredValue> {
		channelIsValid(name);
		propertyIsValid(path);
		const current = await this.loadChannel(name);
		if (!current) throw missingChannel(name);
		const value = valueOf(lookupNode(current.root, path));
		if (!value) throw missingProperty(name, path);
		return value;
	}

	// xfconf_proptree_node_to_hash_table inserts every node with a value,
	// floats included, into the daemon's g_str_hash table.
	async getAllInto(name: string, base: string, table: GHashOrder<StoredValue>): Promise<void> {
		channelIsValid(name);
		propertyIsValid(base, true);
		const current = await this.loadChannel(name);
		if (!current) throw missingChannel(name);
		const node = lookupNode(current.root, base);
		if (!node) throw missingProperty(name, base);
		const visit = (prop: Property, path: string) => {
			const value = valueOf(prop);
			if (value) table.insert(path, value);
			for (const child of prop.children.values()) visit(child, path + '/' + child.name);
		};
		visit(node, base === '/' || base === '' ? '' : base);
	}

	async exists(name: string, path: string): Promise<boolean> {
		channelIsValid(name);
		propertyIsValid(path);
		const current = await this.loadChannel(name);
		return !!(current && valueOf(lookupNode(current.root, path)));
	}

	async reset(name: string, path: string, recursive: boolean): Promise<void> {
		channelIsValid(name);
		if (!path) throw internalError();
		if (path === '/' && !recursive) throw new XfconfError('InvalidProperty', 'The property name can only be empty or "/" if a recursive reset was specified');
		propertyIsValid(path, recursive);
		const current = await this.loadChannel(name);
		if (!current) throw missingChannel(name);
		const node = lookupNode(current.root, path);
		if (!node || (!recursive && !node.value)) throw missingProperty(name, path);
		const resetNode = (prop: Property, fullPath: string) => {
			if (recursive) for (const child of prop.children.values()) resetNode(child, fullPath + '/' + child.name);
			if (prop.value) {
				prop.value = undefined;
				this.change?.(name, fullPath);
			}
		};
		const root = path === '/' || path === '';
		resetNode(node, root ? '' : path);
		if (recursive && root) {
			this.channels.delete(name);
			try { await this.fs.unlink(this.configSavePath + '/' + name + '.xml'); }
			catch (error) {
				const reason = errnoText(error);
				throw new XfconfError('WriteFailure', 'Unable to remove channel "' + name + '": ' + reason);
			}
			return;
		}
		if (recursive) {
			prune(node, true);
			if (!node.children.size && !valueOf(node) && !node.locked) {
				const parent = lookupNode(current.root, path.slice(0, path.lastIndexOf('/')));
				parent?.children.delete(node.name);
			}
		} else resetSingle(current.root, path);
		this.scheduleSave(current);
	}

	async listChannels(): Promise<string[]> {
		const names = new Set<string>();
		for (const dir of this.configPaths) {
			try {
				for (const entry of await this.fs.readDir(dir)) if (entry.endsWith('.xml')) names.add(entry.slice(0, -4));
			} catch { /* upstream skips unavailable directories */ }
		}
		return [...names].reverse();
	}

	async isPropertyLocked(name: string, path: string): Promise<boolean> {
		channelIsValid(name, true);
		propertyIsValid(path, false, true);
		const current = await this.loadChannel(name);
		if (!current) throw missingChannel(name);
		return current.locked || !!lookupNode(current.root, path)?.locked;
	}

	async flush(): Promise<void> {
		if (this.saveId !== undefined) clearTimeout(this.saveId);
		this.saveId = undefined;
		for (const [name, current] of this.channels) {
			if (current.dirty) {
				try { await this.flushChannel(name, current); }
				catch (error) { this.options.onError?.(error); }
			}
		}
	}

	registerPropertyChangedFunc(callback: Change | undefined): void { this.change = callback; }

	private scheduleSave(current: Channel): void {
		current.dirty = true;
		if (this.saveId === undefined) {
			this.saveId = setTimeout(() => {
				this.saveId = undefined;
				void this.run(() => this.flush()).catch(error => this.options.onError?.(error));
			}, this.options.saveDelay ?? 5000);
		}
	}

	private async loadChannel(name: string): Promise<Channel | undefined> {
		const cached = this.channels.get(name);
		if (cached) return cached;
		const current = channel();
		for (const dir of [...this.configPaths].reverse()) {
			const system = dir !== this.configSavePath;
			if (!system && current.locked) continue;
			let bytes: Uint8Array;
			try { bytes = await this.fs.readFile(dir + '/' + name + '.xml'); }
			catch { continue; }
			try { await mergeFile(bytes, current, system, this.options.user); }
			catch (error) { this.options.onError?.(error); }
		}
		// xfce_resource_save_location(FALSE) returns the prospective user
		// filename even when it does not exist, in the initialized config dir.
		// Thus an absent file is an empty channel in the actual wasm backend.
		this.channels.set(name, current);
		return current;
	}

	private async flushChannel(name: string, current: Channel): Promise<void> {
		const filename = this.configSavePath + '/' + name + '.xml';
		const temp = filename + '.new';
		const output = ['<?xml version="1.1" encoding="UTF-8"?>\n\n<channel name="' + name + '" version="1.0">\n'];
		try {
			await this.fs.mkdir(this.configSavePath, true);
			let serializationError: unknown;
			try {
				for (const child of current.root.children.values()) writeNode(child, 1, output);
				output.push('</channel>\n');
			} catch (error) { serializationError = error; }
			// A failed GValue serialization leaves the partial .new file,
			// but never replaces the original channel.
			await this.fs.writeFile(temp, encoder.encode(output.join('')));
			if (serializationError) throw serializationError;
			await this.fs.sync?.(temp);
			await this.fs.rename(temp, filename);
		} catch (error) {
			throw new XfconfError('WriteFailure', 'Unable to write channel "' + name + '": ' + errnoText(error));
		} finally {
			// The C backend clears dirty even on failure and flushes other channels.
			current.dirty = false;
		}
	}
}
