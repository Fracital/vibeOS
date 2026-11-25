import {
	clipboardStore,
	readSelectionText,
	selectionText,
	staticSelection,
	type ClipboardStore,
	type SelectionClaim,
	type SelectionData,
} from './clipboardStore';

const systemOwner = 'system-clipboard';
const htmlOwner = 'html-clipboard';

type ClipboardAccess = Pick<Clipboard, 'read' | 'readText' | 'write' | 'writeText'>;

export class ClipboardPage {
	private store: ClipboardStore;
	private access: () => ClipboardAccess | undefined;

	constructor(store: ClipboardStore, access: () => ClipboardAccess | undefined = () => navigator.clipboard) {
		this.store = store;
		this.access = access;
	}

	private offer(id: string, data: Map<string, SelectionData>): SelectionClaim {
		return this.store.claim('CLIPBOARD', staticSelection(id, Date.now(), data));
	}

	private async imageData(blob: Blob): Promise<SelectionData> {
		return { type: 'image/png', format: 8, bytes: new Uint8Array(await blob.arrayBuffer()) };
	}

	// A trusted DOM paste event is preferred over the permission-gated API.
	async importPaste(data: DataTransfer): Promise<boolean> {
		const values = new Map<string, SelectionData>();
		const before = this.store.current('CLIPBOARD');
		for (const type of ['text/plain', 'text/uri-list']) {
			if (data.types.includes(type)) values.set(type, selectionText(data.getData(type), type));
		}
		const image = Array.from(data.files).find((file) => file.type === 'image/png');
		if (image) values.set('image/png', await this.imageData(image));
		if (!values.size || this.store.current('CLIPBOARD') !== before) return false;
		this.offer(systemOwner, values);
		return true;
	}

	async importSystem(): Promise<boolean> {
		const before = this.store.current('CLIPBOARD');
		const clipboard = this.access();
		if (!clipboard) return false;
		const values = new Map<string, SelectionData>();
		try {
			if (typeof clipboard.read === 'function') {
				for (const item of await clipboard.read()) {
					for (const type of ['text/plain', 'text/uri-list', 'image/png']) {
						if (!item.types.includes(type) || values.has(type)) continue;
						const blob = await item.getType(type);
						values.set(type, type === 'image/png' ? await this.imageData(blob) : selectionText(await blob.text(), type));
					}
				}
			} else if (typeof clipboard.readText === 'function') {
				values.set('text/plain', selectionText(await clipboard.readText(), 'text/plain'));
			}
		} catch {
			// A denied read does not erase the in-session selection.
			return false;
		}
		if (!values.size || this.store.current('CLIPBOARD') !== before) return false;
		this.offer(systemOwner, values);
		return true;
	}

	async copyText(text: string): Promise<boolean> {
		this.offer(htmlOwner, new Map([['text/plain', selectionText(text, 'text/plain')]]));
		try {
			await this.access()?.writeText(text);
			return !!this.access();
		} catch {
			return false;
		}
	}

	async pasteText(): Promise<string | null> {
		await this.importSystem();
		return readSelectionText(this.store);
	}

	// Call directly from the copy gesture. ClipboardItem accepts a promise,
	// allowing GTK's asynchronous selection conversion to finish afterwards.
	armTextCopy(timeoutMs = 2500): Promise<boolean> {
		const clipboard = this.access();
		if (!clipboard || typeof ClipboardItem === 'undefined' || typeof clipboard.write !== 'function') {
			return Promise.resolve(false);
		}
		let unsubscribe = () => {};
		let timer: ReturnType<typeof setTimeout> | undefined;
		const data = new Promise<Blob>((resolve, reject) => {
			timer = setTimeout(() => reject(new Error('No clipboard owner claimed the selection')), timeoutMs);
			unsubscribe = this.store.subscribe((selection, claim) => {
				if (selection !== 'CLIPBOARD' || !claim || claim.owner.id === systemOwner) return;
				unsubscribe();
				void readSelectionText(this.store, selection, claim).then((text) => {
					if (text === null) reject(new Error('No text selection'));
					else resolve(new Blob([text], { type: 'text/plain' }));
				}, reject);
			});
		});
		// A synchronous ClipboardItem/write exception must not leave a
		// rejected promise without a handler or an active subscription.
		void data.catch(() => {});
		return (async () => {
			try {
				await clipboard.write([new ClipboardItem({ 'text/plain': data })]);
				return true;
			} catch {
				return false;
			} finally {
				unsubscribe();
				clearTimeout(timer);
			}
		})();
	}

	// When the target list is already known, preserve PNG as well as text.
	async exportClaim(claim: SelectionClaim): Promise<boolean> {
		const clipboard = this.access();
		if (!clipboard || claim.selection !== 'CLIPBOARD' || claim.owner.id === systemOwner) return false;
		if (this.store.current('CLIPBOARD') !== claim) return false;
		const targets = claim.owner.targets;
		const text = targets.some((target) => ['UTF8_STRING', 'TEXT', 'text/plain;charset=utf-8', 'text/plain', 'text/uri-list'].includes(target));
		const png = targets.includes('image/png');
		try {
			if (typeof ClipboardItem !== 'undefined' && typeof clipboard.write === 'function') {
				const items: Record<string, Promise<Blob>> = {};
				if (text) items['text/plain'] = readSelectionText(this.store, 'CLIPBOARD', claim).then((value) => {
					if (value === null) throw new Error('No text selection');
					return new Blob([value], { type: 'text/plain' });
				});
				if (png) items['image/png'] = this.store.convert('CLIPBOARD', 'image/png', claim).then((value) => {
					if (!value || value.format !== 8) throw new Error('No PNG selection');
					return new Blob([value.bytes.slice().buffer as ArrayBuffer], { type: 'image/png' });
				});
				if (!Object.keys(items).length) return false;
				await clipboard.write([new ClipboardItem(items)]);
				return true;
			}
			const value = await readSelectionText(this.store, 'CLIPBOARD', claim);
			if (value === null) return false;
			await clipboard.writeText(value);
			return true;
		} catch {
			return false;
		}
	}
}

export const clipboardPage = new ClipboardPage(clipboardStore);
