// The two X selections have independent owners and lifetimes.
export type SelectionName = 'CLIPBOARD' | 'PRIMARY';

export interface SelectionData {
	type: string;
	format: 8 | 16 | 32;
	bytes: Uint8Array;
	// atom names are portable between processes; GdkAtom values are not.
	atoms?: readonly string[];
}

export interface SelectionOwner {
	id: string;
	timestamp: number;
	targets?: readonly string[];
	convert(target: string): Promise<SelectionData | null>;
	clear?(selection: SelectionName): void;
}

export interface SelectionClaim {
	selection: SelectionName;
	generation: number;
	owner: SelectionOwner;
}

const textTargets = ['UTF8_STRING', 'TEXT', 'text/plain;charset=utf-8', 'text/plain'];
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const selectionText = (value: string, type = 'UTF8_STRING'): SelectionData => ({
	type,
	format: 8,
	bytes: encoder.encode(value),
});

const copyData = (data: SelectionData): SelectionData => ({
	...data,
	bytes: data.bytes.slice(),
	atoms: data.atoms && [...data.atoms],
});

export class ClipboardStore {
	private generation = 0;
	private claims = new Map<SelectionName, SelectionClaim>();
	private listeners = new Set<(selection: SelectionName, claim: SelectionClaim | null) => void>();

	current(selection: SelectionName): SelectionClaim | null {
		return this.claims.get(selection) ?? null;
	}

	subscribe(listener: (selection: SelectionName, claim: SelectionClaim | null) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	private changed(selection: SelectionName, claim: SelectionClaim | null): void {
		for (const listener of this.listeners) listener(selection, claim);
	}

	claim(selection: SelectionName, owner: SelectionOwner): SelectionClaim {
		const previous = this.current(selection);
		const claim = { selection, generation: ++this.generation, owner: { ...owner, targets: owner.targets && [...owner.targets] } };
		this.claims.set(selection, claim);
		if (previous && previous.owner.id !== owner.id) previous.owner.clear?.(selection);
		this.changed(selection, claim);
		return claim;
	}

	release(selection: SelectionName, id: string, generation?: number): boolean {
		const claim = this.current(selection);
		if (!claim || claim.owner.id !== id || (generation !== undefined && claim.generation !== generation)) return false;
		this.claims.delete(selection);
		this.changed(selection, null);
		return true;
	}

	releaseOwner(id: string): void {
		for (const selection of ['CLIPBOARD', 'PRIMARY'] as const) this.release(selection, id);
	}

	async convert(selection: SelectionName, target: string, expected?: SelectionClaim): Promise<SelectionData | null> {
		const claim = this.current(selection);
		if (!claim || (expected && claim !== expected)) return null;
		const owner = claim.owner;
		if (target === 'TARGETS' && owner.targets) {
			return {
				type: 'ATOM',
				format: 32,
				bytes: new Uint8Array(),
				atoms: [...new Set(['TARGETS', 'TIMESTAMP', ...owner.targets])],
			};
		}
		if (target === 'TIMESTAMP') {
			const bytes = new Uint8Array(4);
			new DataView(bytes.buffer).setUint32(0, owner.timestamp >>> 0, true);
			return { type: 'INTEGER', format: 32, bytes };
		}
		let result: SelectionData | null;
		try {
			result = await owner.convert(target);
		} catch {
			return null;
		}
		// Do not deliver stale data from an owner replaced during conversion.
		return this.current(selection) === claim && result ? copyData(result) : null;
	}
}

export const clipboardStore = new ClipboardStore();

export const staticSelection = (
	id: string,
	timestamp: number,
	values: ReadonlyMap<string, SelectionData>,
): SelectionOwner => {
	const data = new Map([...values].map(([target, value]) => [target, copyData(value)]));
	const text = textTargets.map((target) => data.get(target)).find((value) => value !== undefined);
	if (text) {
		for (const target of textTargets) {
			if (!data.has(target)) data.set(target, { ...text, type: target === 'TEXT' ? 'UTF8_STRING' : target });
		}
	}
	return {
		id,
		timestamp,
		targets: [...data.keys()],
		async convert(target) {
			const value = data.get(target);
			return value ? copyData(value) : null;
		},
	};
};

export const readSelectionText = async (
	store: ClipboardStore,
	selection: SelectionName = 'CLIPBOARD',
	claim = store.current(selection),
): Promise<string | null> => {
	if (!claim) return null;
	for (const target of [...textTargets, 'text/uri-list']) {
		const data = await store.convert(selection, target, claim);
		if (data && data.format === 8) {
			const value = decoder.decode(data.bytes);
			// Guest file URIs become paths when pasted into a text field.
			if (target === 'text/uri-list') {
				return value.split(/\r?\n/).filter((line) => line && !line.startsWith('#')).map((line) => {
					try {
						const url = new URL(line);
						return url.protocol === 'file:' && !url.host ? decodeURIComponent(url.pathname) : line;
					} catch {
						return line;
					}
				}).join('\n');
			}
			return value;
		}
	}
	return null;
};
