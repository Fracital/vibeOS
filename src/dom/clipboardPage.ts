import {
	clipboardStore,
	readSelectionText,
	selectionText,
	staticSelection,
	type ClipboardStore,
	type SelectionClaim,
	type SelectionData,
	type SelectionName,
} from './clipboardStore';
import { clipboardTransport, type SelectionConnection, type SelectionHostMessage } from './clipboardTransport';

const systemOwner = 'system-clipboard';
const htmlOwner = 'html-clipboard';
export const guestFileOwner = 'guest-files';

type ClipboardAccess = Pick<Clipboard, 'read' | 'readText' | 'write' | 'writeText'>;

export class ClipboardPage {
	private store: ClipboardStore;
	private access: () => ClipboardAccess | undefined;
	private gesture = 0;
	private gestureAt = -Infinity;
	private readGesture = 0;
	private armed = 0;
	private reading: Promise<boolean> | null = null;
	private written: { claim: SelectionClaim; text: string } | null = null;

	constructor(store: ClipboardStore, access: () => ClipboardAccess | undefined = () => navigator.clipboard) {
		this.store = store;
		this.access = access;
	}

	private offer(id: string, data: Map<string, SelectionData>): SelectionClaim {
		return this.store.claim('CLIPBOARD', staticSelection(id, Date.now(), data));
	}

	private importValues(before: SelectionClaim | null, values: Map<string, SelectionData>): boolean {
		if (!values.size || this.store.current('CLIPBOARD') !== before) return false;
		// Do not replace our own file/image owner with its plain-text projection.
		const plain = values.get('text/plain');
		if (values.size === 1 && plain && this.written?.claim === before &&
			new TextDecoder().decode(plain.bytes) === this.written.text) return true;
		this.offer(systemOwner, values);
		return true;
	}

	private async imageData(blob: Blob): Promise<SelectionData> {
		return { type: 'image/png', format: 8, bytes: new Uint8Array(await blob.arrayBuffer()) };
	}

	// A trusted DOM paste event is preferred over the permission-gated API.
	async importPaste(data: DataTransfer): Promise<boolean> {
		const values = new Map<string, SelectionData>();
		const before = this.store.current('CLIPBOARD');
		this.readGesture = this.gesture;
		for (const type of ['text/plain', 'text/uri-list']) {
			if (data.types.includes(type)) values.set(type, selectionText(data.getData(type), type));
		}
		const image = Array.from(data.files).find((file) => file.type === 'image/png');
		if (image) values.set('image/png', await this.imageData(image));
		return this.importValues(before, values);
	}

	async importSystem(): Promise<boolean> {
		const before = this.store.current('CLIPBOARD');
		this.readGesture = this.gesture;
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
		return this.importValues(before, values);
	}

	rememberText(text: string): void {
		this.offer(htmlOwner, new Map([['text/plain', selectionText(text, 'text/plain')]]));
	}

	async copyText(text: string): Promise<boolean> {
		this.rememberText(text);
		const claim = this.store.current('CLIPBOARD');
		const clipboard = this.access();
		if (!clipboard) return false;
		try {
			await clipboard.writeText(text);
			if (claim && this.store.current('CLIPBOARD') === claim) this.written = { claim, text };
			return true;
		} catch {
			return false;
		}
	}

	rememberFiles(paths: string[], cut: boolean, publish: boolean): void {
		if (!paths.length) {
			this.store.release('CLIPBOARD', guestFileOwner);
			return;
		}
		const uris = paths.map((path) => 'file://' + path.split('/').map(encodeURIComponent).join('/'));
		const text = paths.join('\n');
		const claim = this.offer(guestFileOwner, new Map([
			['text/plain', selectionText(text, 'text/plain')],
			['text/uri-list', selectionText(uris.join('\r\n') + '\r\n', 'text/uri-list')],
			['x-special/gnome-copied-files', selectionText([cut ? 'cut' : 'copy', ...uris].join('\n'), 'x-special/gnome-copied-files')],
		]));
		if (publish) {
			const clipboard = this.access();
			if (clipboard) void clipboard.writeText(text).then(() => {
				if (this.store.current('CLIPBOARD') === claim) this.written = { claim, text };
			}).catch(() => {});
		}
	}

	async pasteText(): Promise<string | null> {
		await this.importSystem();
		return readSelectionText(this.store);
	}

	// Browser access is only attempted after a GTK input gesture. TARGETS
	// queries alone (focus, opening an edit menu) must not request permission.
	noteGtkGesture(): void {
		this.gesture++;
		this.gestureAt = Date.now();
	}

	async convertGtk(selection: SelectionName, target: string): Promise<SelectionData | null> {
		if (selection === 'CLIPBOARD') {
			const metadata = target === 'TARGETS' || target === 'TIMESTAMP';
			const recent = Date.now() - this.gestureAt < 2500;
			if (!metadata && recent && (this.reading || this.readGesture !== this.gesture)) {
				if (!this.reading) {
					this.reading = this.importSystem().finally(() => { this.reading = null; });
				}
				await this.reading;
			}
			// Make Paste available before the first system clipboard read.
			// The actual conversion still fails if permission or data is absent.
			if (target === 'TARGETS' && !this.store.current(selection) && this.access()) {
				return {
					type: 'ATOM', format: 32, bytes: new Uint8Array(),
					atoms: ['TARGETS', 'TIMESTAMP', 'UTF8_STRING', 'TEXT', 'text/plain;charset=utf-8', 'text/plain', 'text/uri-list', 'image/png'],
				};
			}
		}
		const result = await this.store.convert(selection, target);
		if (result || !['UTF8_STRING', 'TEXT', 'text/plain;charset=utf-8', 'text/plain'].includes(target)) return result;
		// File managers may offer only URI data. Text consumers get guest
		// paths, while another file manager can still request the URI list.
		const uri = await this.store.convert(selection, 'text/uri-list');
		if (!uri) return null;
		const text = await readSelectionText(this.store, selection);
		return text === null ? null : selectionText(text, target === 'TEXT' ? 'UTF8_STRING' : target);
	}

	observeGtkClaims(): () => void {
		return this.store.subscribe((selection, claim) => {
			if (selection !== 'CLIPBOARD' || !claim || !claim.owner.id.startsWith('gtk:')) return;
			// A copy must not be mistaken for a subsequent paste request.
			this.readGesture = this.gesture;
			if (Date.now() - this.gestureAt >= 2500 || this.armed) return;
			void this.exportClaim(claim);
		});
	}

	// Call directly from the copy gesture. ClipboardItem accepts a promise,
	// allowing GTK's asynchronous selection conversion to finish afterwards.
	armTextCopy(timeoutMs = 2500): Promise<boolean> {
		const clipboard = this.access();
		if (!clipboard || typeof ClipboardItem === 'undefined' || typeof clipboard.write !== 'function') {
			return Promise.resolve(false);
		}
		this.armed++;
		let unsubscribe = () => {};
		let exported: { claim: SelectionClaim; text: string } | null = null;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const data = new Promise<Blob>((resolve, reject) => {
			timer = setTimeout(() => reject(new Error('No clipboard owner claimed the selection')), timeoutMs);
			unsubscribe = this.store.subscribe((selection, claim) => {
				if (selection !== 'CLIPBOARD' || !claim || claim.owner.id === systemOwner) return;
				unsubscribe();
				void readSelectionText(this.store, selection, claim).then((text) => {
					if (text === null) reject(new Error('No text selection'));
					else {
						exported = { claim, text };
						resolve(new Blob([text], { type: 'text/plain' }));
					}
				}, reject);
			});
		});
		// A synchronous ClipboardItem/write exception must not leave a
		// rejected promise without a handler or an active subscription.
		void data.catch(() => {});
		return (async () => {
			try {
				await clipboard.write([new ClipboardItem({ 'text/plain': data })]);
				if (exported) this.written = exported;
				return true;
			} catch {
				return false;
			} finally {
				unsubscribe();
				clearTimeout(timer);
				this.armed--;
			}
		})();
	}

	// When the target list is already known, preserve PNG as well as text.
	async exportClaim(claim: SelectionClaim): Promise<boolean> {
		const clipboard = this.access();
		if (!clipboard || claim.selection !== 'CLIPBOARD' || claim.owner.id === systemOwner) return false;
		if (this.store.current('CLIPBOARD') !== claim) return false;
		const targets = claim.owner.targets ?? (await this.store.convert('CLIPBOARD', 'TARGETS', claim))?.atoms ?? [];
		if (this.store.current('CLIPBOARD') !== claim) return false;
		const text = targets.some((target) => ['UTF8_STRING', 'TEXT', 'text/plain;charset=utf-8', 'text/plain', 'text/uri-list'].includes(target));
		const png = targets.includes('image/png');
		try {
			if (typeof ClipboardItem !== 'undefined' && typeof clipboard.write === 'function') {
				const items: Record<string, Promise<Blob>> = {};
				let writtenText: string | null = null;
				if (text) items['text/plain'] = readSelectionText(this.store, 'CLIPBOARD', claim).then((value) => {
					if (value === null) throw new Error('No text selection');
					writtenText = value;
					return new Blob([value], { type: 'text/plain' });
				});
				if (png) items['image/png'] = this.store.convert('CLIPBOARD', 'image/png', claim).then((value) => {
					if (!value || value.format !== 8) throw new Error('No PNG selection');
					return new Blob([value.bytes.slice().buffer as ArrayBuffer], { type: 'image/png' });
				});
				if (!Object.keys(items).length) return false;
				await clipboard.write([new ClipboardItem(items)]);
				if (writtenText !== null) this.written = { claim, text: writtenText };
				return true;
			}
			const value = await readSelectionText(this.store, 'CLIPBOARD', claim);
			if (value === null) return false;
			await clipboard.writeText(value);
			this.written = { claim, text: value };
			return true;
		} catch {
			return false;
		}
	}
}

export const clipboardPage = new ClipboardPage(clipboardStore);

interface ClipboardHost {
	connect(send: (message: SelectionHostMessage) => void): SelectionConnection;
}

let installed = false;

// Same-origin session frames use the same selection broker as HTML apps.
export const installClipboardPage = (): void => {
	if (installed) return;
	installed = true;
	const host: ClipboardHost = {
		connect: (send) => clipboardTransport.connect(send, (selection, target) => clipboardPage.convertGtk(selection, target)),
	};
	Object.defineProperty(window, 'vibeosClipboardHost', { value: host, configurable: true });
	clipboardPage.observeGtkClaims();

	const gtkTarget = (target: EventTarget | null): boolean =>
		target instanceof Element && !!target.closest('.vo-gtk-holder, .vo-gtk-surface');
	document.addEventListener('pointerup', (event) => {
		if (event.isTrusted && event.button === 0 && gtkTarget(event.target)) clipboardPage.noteGtkGesture();
	}, true);
	const remember = (event: ClipboardEvent) => {
		if (gtkTarget(event.target)) return;
		const active = document.activeElement;
		let value = '';
		if (active instanceof HTMLTextAreaElement || (active instanceof HTMLInputElement && active.type !== 'password')) {
			const start = active.selectionStart;
			const end = active.selectionEnd;
			if (start !== null && end !== null) value = active.value.slice(start, end);
		} else {
			value = document.getSelection()?.toString() ?? '';
		}
		if (value) clipboardPage.rememberText(value);
	};
	document.addEventListener('copy', remember, true);
	document.addEventListener('cut', remember, true);
	document.addEventListener('paste', (event) => {
		if (!gtkTarget(event.target) && event.clipboardData) void clipboardPage.importPaste(event.clipboardData);
	}, true);
};

interface GtkKeySink {
	onKeyDown(event: KeyboardEvent): unknown;
	onKeyPress(event: KeyboardEvent): unknown;
	onKeyUp(event: KeyboardEvent): unknown;
}

// Hold the paste chord until the DOM's clipboardData has been installed.
// The default browser action is allowed only for this key; the GTK canvas
// is not editable, so the browser cannot insert a second copy of the data.
export const gtkClipboardKeys = (sink: GtkKeySink) => {
	type Pending = { down: KeyboardEvent; up?: KeyboardEvent; timer?: ReturnType<typeof setTimeout>; started: boolean };
	let pending: Pending | null = null;
	const finish = (entry: Pending): void => {
		if (pending !== entry) return;
		clearTimeout(entry.timer);
		pending = null;
		sink.onKeyDown(entry.down);
		if (entry.up) sink.onKeyUp(entry.up);
	};
	const start = async (entry: Pending, data?: DataTransfer): Promise<void> => {
		if (entry.started || pending !== entry) return;
		entry.started = true;
		clearTimeout(entry.timer);
		try {
			if (data) await clipboardPage.importPaste(data);
			else await clipboardPage.importSystem();
		} catch {
			// The in-session selection is still available.
		} finally {
			finish(entry);
		}
	};
	return {
		keydown(event: KeyboardEvent): void {
			if (event.defaultPrevented) return;
			const key = event.key.toLowerCase();
			const paste = !event.altKey && !event.metaKey &&
				((event.ctrlKey && key === 'v') || (event.shiftKey && !event.ctrlKey && key === 'insert'));
			const copy = !event.altKey && !event.metaKey &&
				((event.ctrlKey && ['c', 'x', 'insert'].includes(key)) || (event.shiftKey && key === 'delete'));
			if (copy && event.isTrusted && !event.repeat) {
				clipboardPage.noteGtkGesture();
				void clipboardPage.armTextCopy();
			}
			if (!paste) {
				sink.onKeyDown(event);
				return;
			}
			event.stopPropagation();
			if (event.repeat) {
				event.preventDefault();
				return;
			}
			if (pending) finish(pending);
			clipboardPage.noteGtkGesture();
			const entry: Pending = { down: event, started: false };
			pending = entry;
			entry.timer = setTimeout(() => { void start(entry); }, 40);
		},
		keypress(event: KeyboardEvent): void {
			if (pending && event.key.toLowerCase() === pending.down.key.toLowerCase()) {
				event.preventDefault();
				event.stopPropagation();
			} else if (!event.defaultPrevented) sink.onKeyPress(event);
		},
		keyup(event: KeyboardEvent): void {
			if (pending && event.code === pending.down.code) {
				pending.up = event;
				event.preventDefault();
				event.stopPropagation();
			} else if (!event.defaultPrevented) sink.onKeyUp(event);
		},
		paste(event: ClipboardEvent): void {
			if (!event.clipboardData) return;
			event.preventDefault();
			event.stopPropagation();
			if (pending) void start(pending, event.clipboardData);
			else void clipboardPage.importPaste(event.clipboardData);
		},
		dispose(): void {
			if (pending) clearTimeout(pending.timer);
			pending = null;
		},
	};
};
