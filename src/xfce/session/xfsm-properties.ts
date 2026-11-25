// xfce4-session/xfsm-properties.c, f6e8535b, GPL-2.0-or-later.
// Copyright (c) 2003-2004 Benedikt Meurer <benny@xfce.org>.
// Omitted: GValue allocation/free, GLib child watches (kernel adapter).
// ICE serialization belongs to the transport, not this property model.
export type PropertyValue = string | string[] | number;
export interface SmProp { name: string; type: string; vals: Uint8Array[] }
export interface KeyFile {
	getString(group: string, key: string): string | undefined;
	getStringList(group: string, key: string): string[] | undefined;
	getInteger(group: string, key: string): number | undefined;
	setString(group: string, key: string, value: string): void;
	setStringList(group: string, key: string, value: string[]): void;
	setInteger(group: string, key: string, value: number): void;
}

const strvProperties = ['CloneCommand', 'DiscardCommand', 'Environment', 'ResignCommand', 'RestartCommand', 'ShutdownCommand'];
const strProperties = [
	['CurrentDirectory', 'CurrentDirectory'], ['DesktopFile', '_GSM_DesktopFile'],
	['Program', 'Program'], ['UserId', 'UserID'],
] as const;
const ucharProperties = [['Priority', '_GSM_Priority', 50], ['RestartStyleHint', 'RestartStyleHint', 0]] as const;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const decodeString = (value: Uint8Array): string => {
	const end = value.indexOf(0);
	return decoder.decode(end === -1 ? value : value.subarray(0, end));
};
const encodeString = (value: string): Uint8Array => encoder.encode(value + '\0');

export class XfsmProperties {
	restartAttempts = 0;
	pid = -1;
	ownsChild = false;
	serviceName?: string;
	private readonly smProperties = new Map<string, PropertyValue>();

	readonly clientId: string;
	readonly hostname: string;
	constructor(clientId: string, hostname: string) {
		this.clientId = clientId;
		this.hostname = hostname;
	}

	extract(): SmProp[] {
		const props: SmProp[] = [];
		for (const name of [...this.smProperties.keys()].sort()) {
			const value = this.smProperties.get(name)!;
			if (Array.isArray(value)) props.push({ name, type: 'LISTofARRAY8', vals: value.map(encodeString) });
			else if (typeof value === 'string') props.push({ name, type: 'ARRAY8', vals: [encodeString(value)] });
			else props.push({ name, type: 'CARD8', vals: [Uint8Array.of(value)] });
		}
		return props;
	}

	static load(file: KeyFile, prefix: string, group: string): XfsmProperties | undefined {
		const clientId = file.getString(group, prefix + 'ClientId');
		if (clientId === undefined) return;
		const hostname = file.getString(group, prefix + 'Hostname');
		if (hostname === undefined) return;
		const properties = new XfsmProperties(clientId, hostname);
		for (const name of strvProperties) {
			const value = file.getStringList(group, prefix + name);
			if (value) properties.setStrv(name, value.map(str => str.replaceAll('\\,', ',')));
		}
		for (const [name, xsmpName] of strProperties) {
			const value = file.getString(group, prefix + name);
			if (value !== undefined) properties.setString(xsmpName, value);
		}
		for (const [name, xsmpName, fallback] of ucharProperties)
			properties.setUchar(xsmpName, file.getInteger(group, prefix + name) ?? fallback);
		return properties;
	}

	store(file: KeyFile, prefix: string, group: string): void {
		file.setString(group, prefix + 'ClientId', this.clientId);
		file.setString(group, prefix + 'Hostname', this.hostname);
		for (const name of strvProperties) {
			const value = this.getStrv(name);
			if (value) file.setStringList(group, prefix + name, value.map(str => str.replaceAll(',', '\\,')));
		}
		for (const [name, xsmpName] of strProperties) {
			const value = this.getString(xsmpName);
			if (value !== undefined) file.setString(group, prefix + name, value);
		}
		for (const [name, xsmpName] of ucharProperties) {
			const value = this.get(xsmpName);
			if (typeof value === 'number') file.setInteger(group, prefix + name, value);
		}
	}

	compare(other: XfsmProperties): number {
		return this.getUchar('_GSM_Priority', 50) - other.getUchar('_GSM_Priority', 50);
	}

	compareId(id: string): number {
		return this.clientId === id ? 0 : this.clientId < id ? -1 : 1;
	}

	areUseful(): boolean { return this.smProperties.has('RestartCommand'); }

	canAutorun(): boolean {
		return this.getUchar('RestartStyleHint', 0) !== 3 && this.smProperties.has('RestartCommand');
	}

	getString(name: string): string | undefined {
		const value = this.get(name);
		return typeof value === 'string' ? value : undefined;
	}

	getStrv(name: string): string[] | undefined {
		const value = this.get(name);
		return Array.isArray(value) ? value : undefined;
	}

	getUchar(name: string, fallback: number): number {
		const value = this.get(name);
		return typeof value === 'number' ? value : fallback;
	}

	get(name: string): PropertyValue | undefined {
		const value = this.smProperties.get(name);
		return Array.isArray(value) ? [...value] : value;
	}

	setString(name: string, value: string): void { this.smProperties.set(name, value); }
	setStrv(name: string, value: string[]): void { this.smProperties.set(name, [...value]); }
	setUchar(name: string, value: number): void { this.smProperties.set(name, value & 255); }

	set(name: string, value: PropertyValue): boolean {
		if (typeof value === 'string') this.setString(name, value);
		else if (Array.isArray(value) && value.every(v => typeof v === 'string')) this.setStrv(name, value);
		else if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 255) this.setUchar(name, value);
		else return false;
		return true;
	}

	setFromSmprop(prop: SmProp): boolean {
		if (prop.type === 'LISTofARRAY8') {
			if (!prop.vals.length) return false;
			this.setStrv(prop.name, prop.vals.map(decodeString));
		} else if (prop.type === 'ARRAY8') {
			if (!prop.vals[0]) return false;
			this.setString(prop.name, decodeString(prop.vals[0]));
		} else if (prop.type === 'CARD8') {
			if (prop.vals[0]?.length !== 1) return false;
			this.setUchar(prop.name, prop.vals[0][0]);
		} else return false;
		return true;
	}

	remove(name: string): boolean { return this.smProperties.delete(name); }
}
