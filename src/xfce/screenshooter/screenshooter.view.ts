// Page view only. The CLI invocation in the shell worker owns options, the
// guest filesystem, the rc file and actions; this view runs the dialogs and
// reads the screen.
import type { ViewContext, ViewProgram, ProgramMessage, CloneValue } from '../../vgtk/shell';
import { GtkBox, GtkCheckButton, GtkComboBoxText, GtkDialog, GtkImage, GtkLabel, GtkMessageDialog, GtkProgressBar } from '../../vgtk';
import { GtkFileChooserDialog } from '../../vgtk/widgets/chooser';
import type { GuestFileEntry } from '../../vgtk/platform/choosers';
import { getWmHost } from '../../dom/wmHost';
import { lastPointer } from '../../dom/xfwmBehavior';
import { clipboardStore, staticSelection } from '../../dom/clipboardStore';
import { clipboardPage } from '../../dom/clipboardPage';
import { screenshotDocument, cropScreenshot } from '../../dom/screenshotSnapshot';
import { screenshooterCaptureScreenshot, activeCaptureRectangle } from './screenshooter-capture';
import { getRectangleScreenshotComposited, tryGrab, type Rectangle } from './screenshooter-region';
import { captureCursor, parseCssCursor, type CursorImage } from './screenshooter-cursor';
import { screenshooterRegionDialogNew, screenshooterActionsDialogNew, screenshooterPreferenceDialogRun, Response, type Application, type CustomAction } from './screenshooter-dialogs';
import { cbComboFileExtensionChanged } from './screenshooter-format';
import { encodePng, encodeBmp } from './screenshooter-encode';
import type { ScreenshotData, Region } from './screenshooter-global';
import type { SaveDialogOptions } from './screenshooter-save';
type Data = Omit<ScreenshotData, 'finalizeCallback'>;
interface Request { id: number; args: any[] }
const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
const deflate = async (raw: Uint8Array): Promise<Uint8Array> => {
	const stream = new Blob([raw.slice().buffer]).stream().pipeThrough(new CompressionStream('deflate'));
	return new Uint8Array(await new globalThis.Response(stream).arrayBuffer());
};
async function decodePng(png: Uint8Array): Promise<{rgba: Uint8ClampedArray; width: number; height: number}> {
	const bitmap = await createImageBitmap(new Blob([png.slice().buffer], {type: 'image/png'}), {premultiplyAlpha: 'none', colorSpaceConversion: 'none'});
	try {
		const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
		const ctx = canvas.getContext('2d', {willReadFrequently: true})!; ctx.drawImage(bitmap, 0, 0);
		return {rgba: ctx.getImageData(0, 0, bitmap.width, bitmap.height).data, width: bitmap.width, height: bitmap.height};
	} finally { bitmap.close(); }
}
const canvasPng = (canvas: HTMLCanvasElement) => encodePng(canvas.getContext('2d', {willReadFrequently: true})!.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height, deflate);
// screenshot_get_thumbnail: 200x? or ?x125, GDK_INTERP_BILINEAR
async function thumbnailURL(png: Uint8Array): Promise<{url: string; width: number; height: number}> {
	const bitmap = await createImageBitmap(new Blob([png.slice().buffer], {type: 'image/png'}));
	try {
		const canvas = document.createElement('canvas');
		if (bitmap.width >= bitmap.height) { canvas.width = 200; canvas.height = Math.trunc(200 * bitmap.height / bitmap.width); }
		else { canvas.height = 125; canvas.width = Math.trunc(125 * bitmap.width / bitmap.height); }
		const ctx = canvas.getContext('2d')!; ctx.imageSmoothingQuality = 'low';
		ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
		return {url: canvas.toDataURL('image/png'), width: canvas.width, height: canvas.height};
	} finally { bitmap.close(); }
}
// gdk_pixbuf_new_from_file_at_scale (path, 128, 128, TRUE): the session's
// gdk-pixbuf reads PNG and GIF only
async function previewThumbnail(bytes: Uint8Array | null, type: string | null): Promise<string | null> {
	if (!bytes || !type) return null;
	const bitmap = await createImageBitmap(new Blob([bytes.slice().buffer], {type}));
	try {
		const ratio = Math.min(128 / bitmap.width, 128 / bitmap.height);
		const canvas = document.createElement('canvas');
		canvas.width = Math.max(1, Math.floor(bitmap.width * ratio + 0.5)); canvas.height = Math.max(1, Math.floor(bitmap.height * ratio + 0.5));
		canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
		return canvas.toDataURL('image/png');
	} finally { bitmap.close(); }
}
// The pointer image the page shows at a point: the themed CSS cursor of the
// topmost element there. A cursor without an image (the "system" theme
// keywords) has no readable pixels, as XFixes and the GDK fallback can fail.
async function cursorAt(x: number, y: number): Promise<CursorImage | null> {
	const element = document.elementFromPoint(x, y);
	if (!element) return null;
	const parsed = parseCssCursor(getComputedStyle(element).cursor);
	if (!parsed) return null;
	const image = new Image();
	image.src = parsed.url;
	try { await image.decode(); } catch { return null; }
	return {image, cssWidth: image.naturalWidth / parsed.density, cssHeight: image.naturalHeight / parsed.density, hotX: parsed.hotX, hotY: parsed.hotY};
}
export function createView(context: ViewContext): ViewProgram {
	const abort = new AbortController();
	const active = new Set<GtkDialog>();
	const folders = new Map<number, GtkFileChooserDialog>();
	const mount = (dialog: GtkDialog) => {
		if (!context.mountTransient) throw Error('Native WM transient host missing');
		active.add(dialog);
		const unmount = context.mountTransient(dialog);
		dialog.connect('destroy', () => active.delete(dialog));
		dialog.present();
		return () => { active.delete(dialog); unmount(); };
	};
	const help = () => context.send('help');
	// gtk_dialog_run on a dialog that the caller destroys afterwards
	function run(dialog: GtkDialog, keep?: (response: number) => boolean): Promise<number> {
		return new Promise(resolve => {
			const unmount = mount(dialog);
			let done = false;
			const finish = (response: number) => { if (done) return; done = true; unmount(); dialog.destroy(); resolve(response); };
			dialog.connect('response', (_sender, response: number) => { if (!keep?.(response)) finish(response); });
			abort.signal.addEventListener('abort', () => finish(-4), {once: true});
		});
	}
	// screenshooter_f1_key
	const f1 = (dialog: GtkDialog) => dialog.connect('key-press-event', (_sender, event: KeyboardEvent) => {
		if (event.key === 'F1') { help(); return true; }
		return false;
	});
	async function regionDialog(sd: Data, actions: CustomAction[], icons: Record<string, string>) {
		const dialog = screenshooterRegionDialogNew(sd as ScreenshotData);
		f1(dialog);
		const response = await run(dialog, response => {
			// cb_dialog_response: help stops the emission and keeps the dialog
			if (response === Response.Help) { help(); return true; }
			if (response === Response.Preferences) {
				void screenshooterPreferenceDialogRun(actions, mount, icons).then(list => {
					actions = list;
					context.send('preferences-saved', list as unknown as CloneValue);
				});
				return true;
			}
			return false;
		});
		return {response, data: sd};
	}
	async function actionsDialog(sd: Data, apps: Application[], actions: CustomAction[]) {
		if (!sd.screenshot) throw Error('Missing screenshot');
		const preview = await thumbnailURL(sd.screenshot);
		// Clipboard persistence is backed by clipboardStore + clipboardPage.
		const dialog = screenshooterActionsDialogNew(sd as ScreenshotData, apps, actions, preview.url, true, sd.screenshot, {width: preview.width, height: preview.height});
		f1(dialog);
		const response = await run(dialog, response => {
			if (response === Response.Help) { help(); return true; }
			return false;
		});
		return {response, data: sd};
	}
	async function capture(region: Region, delay: number, showMouse: boolean, showBorder: boolean): Promise<Uint8Array | null> {
		const root = document.getElementById('vibeos-root'), wm = getWmHost();
		if (!root || !wm) throw Error('Desktop capture host missing');
		const bounds = root.getBoundingClientRect(), scale = window.devicePixelRatio || 1;
		const width = Math.floor(bounds.width), height = Math.floor(bounds.height);
		const selectRegion = async () => {
			const monitor = context.display?.activeMonitor();
			if (!context.keyboardGrab || !context.display || !monitor) throw Error('WM keyboard and display popup grab required for region capture');
			const overlay = document.createElement('div');
			Object.assign(overlay.style, {position: 'absolute', inset: '0', pointerEvents: 'auto'});
			const unmount = context.display.mountPopup(context.id + ':region', overlay, monitor);
			try {
				const grab = await tryGrab(context.keyboardGrab, ms => new Promise(resolve => setTimeout(resolve, ms)));
				if (!grab) { context.send('warning', 'Failed to grab seat'); return null; }
				return await getRectangleScreenshotComposited(overlay, grab, abort.signal);
			} finally { unmount(); }
		};
		// get_window_screenshot and capture_rectangle_screenshot on the root:
		// rect is in root coordinates, the pixbuf in device pixels.
		async function screen(rect: Rectangle, mouse: boolean) {
			if (abort.signal.aborted) throw Error('Capture cancelled');
			await nextFrame();
			const {canvas, limitations} = await screenshotDocument(document, scale);
			if (limitations.length) console.warn('Screenshooter snapshot limitations:', limitations.join('; '));
			const shot = cropScreenshot(canvas, {x: bounds.x + rect.x, y: bounds.y + rect.y, width: rect.width, height: rect.height}, scale);
			if (mouse) {
				const pointer = lastPointer();
				const cursor = await cursorAt(pointer.x, pointer.y);
				if (cursor) captureCursor(shot, cursor, scale, {x: rect.x, y: rect.y, width: rect.width, height: rect.height}, {x: pointer.x - bounds.x, y: pointer.y - bounds.y});
			}
			return canvasPng(shot);
		}
		return screenshooterCaptureScreenshot(region, delay, showMouse, showBorder, {
			width, height, selectRegion,
			fullscreen: mouse => screen({x: 0, y: 0, width, height}, mouse),
			window: async (mouse, border) => {
				// screenshooter_get_active_window: no active window or the desktop
				// gives the root, with no border
				const current = wm.windows.list().find(w => w.active);
				const element = current ? Array.from(root.querySelectorAll<HTMLElement>('[data-window-id]')).find(el => el.dataset.windowId === current.id) : undefined;
				const desktop = element?.dataset.wmKind === 'desktop';
				const target = element && !desktop ? (border ? element : element.querySelector<HTMLElement>('.vo-window-content') ?? element) : null;
				const box = target?.getBoundingClientRect();
				const r = activeCaptureRectangle({x: bounds.x, y: bounds.y, width, height}, box ? {x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height)} : null);
				if (r.width <= 0 || r.height <= 0) return null;
				return screen(r, mouse);
			},
			region: screen,
			sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
		});
	}
	// screenshooter_copy_to_clipboard: gtk_clipboard_set_image offers the
	// writable pixbuf formats, which is image/png alone in the session.
	async function clipboard(png: Uint8Array) {
		const claim = clipboardStore.claim('CLIPBOARD', staticSelection('gtk:native-screenshooter', Date.now(), new Map([['image/png', {type: 'image/png', format: 8, bytes: png}]])));
		await clipboardPage.exportClaim(claim);
	}
	// screenshooter_error
	async function errorDialog(markup: string) {
		const dialog = new GtkMessageDialog({title: 'Error', modal: true, 'message-type': 'error', buttons: 'ok', text: markup, 'use-markup': true, 'icon-name': 'dialog-error'});
		await run(dialog);
	}
	// xfce_dialog_show_warning and xfce_dialog_show_error
	async function xfceDialog(kind: 'warning' | 'error', primary: string, secondary: string | null) {
		const dialog = new GtkMessageDialog({title: kind === 'warning' ? 'Warning' : 'Error', 'message-type': kind, buttons: 'none', 'icon-name': kind === 'warning' ? 'dialog-warning' : 'dialog-error', text: primary, 'secondary-text': secondary ?? ''});
		dialog.addButton('Close', -7);
		await run(dialog);
	}
	// xfce_dialog_show_help_with_version: the "Read the manual" question
	async function helpDialog() {
		const dialog = new GtkMessageDialog({title: 'Read the manual', 'message-type': 'question', buttons: 'none', 'icon-name': 'dialog-question', text: 'Do you want to read the manual online?', 'secondary-text': 'You will be redirected to the documentation website where the help pages are maintained and translated.'});
		dialog.addButton('Cancel', -9); dialog.addButton('Read Online', -8);
		const always: boolean[] = [];
		const check = new GtkCheckButton({label: 'Always go directly to the online documentation', visible: true, halign: 'end', 'margin-start': 6, 'margin-end': 6, hexpand: true});
		check.connect('toggled', () => always.push(check.getActive()));
		dialog.getContentArea().packEnd(check, false, true);
		dialog.setDefaultResponse(-8);
		const response = await run(dialog);
		return {response, always};
	}
	async function encode(png: Uint8Array, type: string): Promise<Uint8Array> {
		if (type === 'png') return png;
		const {rgba, width, height} = await decodePng(png);
		if (type === 'bmp') return encodeBmp(rgba, width, height);
		if (type !== 'jpeg') throw Error('Image type “' + type + '” is not supported');
		// io-jpeg.c default quality 75; the pixbuf has no alpha to drop
		const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
		canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
		const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(Error('Image encoding failed')), 'image/jpeg', 0.75));
		return new Uint8Array(await blob.arrayBuffer());
	}
	// screenshooter_save_screenshot: the GtkFileChooserDialog in save mode
	async function saveDialog(options: SaveDialogOptions): Promise<string | null> {
		// the chooser maps its own overwrite question and error dialogs
		const chooser = new GtkFileChooserDialog({title: options.title, action: 'save', modal: true, 'icon-name': 'camera-photo', 'do-overwrite-confirmation': true, 'local-only': false}, {mount: dialog => mount(dialog)});
		chooser.connect('folder-requested', (_sender, path: string, generation: number) => {
			folders.set(generation, chooser);
			context.send('list-folder', {path, generation});
		});
		const combo = new GtkComboBoxText({visible: true});
		for (const format of options.formats) combo.append(format.id, format.name);
		combo.setProperty('active-id', options.extension);
		// cb_combo_file_extension_changed
		combo.connect('changed', () => { const id = combo.getProperty<string | undefined>('active-id'); if (id) chooser.setCurrentName(cbComboFileExtensionChanged(chooser.getCurrentName() ?? '', id)); });
		chooser.setExtraWidget(combo);
		if (options.preview) {
			// exo_gtk_file_chooser_add_thumbnail_preview: 128x128 of the selected file
			const image = new GtkImage({visible: true});
			chooser.setPreviewWidget(image);
			chooser.connect('update-preview', () => {
				const path = chooser.getPreviewFilename();
				if (!path) { chooser.setPreviewWidgetActive(false); return; }
				context.send('read-preview', {path, generation: ++previewGeneration});
				previews.set(previewGeneration, (url: string | null) => { image.setProperty('src', url ?? ''); chooser.setPreviewWidgetActive(url !== null); });
			});
		}
		const folder = options.folderUri.startsWith('file:') ? decodeURIComponent(new URL(options.folderUri).pathname) : '/';
		chooser.setCurrentFolder(folder);
		chooser.setCurrentName(options.currentName);
		const unmount = mount(chooser);
		return new Promise(resolve => {
			let done = false;
			const finish = (value: string | null) => { if (done) return; done = true; unmount(); chooser.destroy(); resolve(value); };
			chooser.connect('response', (_sender, response: number) => finish(response === -3 ? chooser.getUri() ?? null : null));
			abort.signal.addEventListener('abort', () => finish(null), {once: true});
		});
	}
	let previewGeneration = 0;
	const previews = new Map<number, (url: string | null) => void>();
	// save_screenshot_to_remote_location: the Transfer dialog
	let transfer: {dialog: GtkDialog; unmount(): void} | undefined;
	function transferDialog(parentUri: string) {
		const dialog = new GtkDialog({title: 'Transfer', resizable: false, deletable: false, 'border-width': 20, 'icon-name': 'document-save-symbolic', 'window-position': 'center'});
		dialog.addButton('Cancel', -6);
		const area = dialog.getContentArea();
		area.setProperty('spacing', 12);
		area.packStart(new GtkLabel({label: '<span weight="bold" stretch="semiexpanded">The screenshot is being transferred to:</span>', 'use-markup': true, halign: 'start', valign: 'center', visible: true}), false, false);
		area.packStart(new GtkLabel({label: parentUri, visible: true}), false, false);
		area.packStart(new GtkProgressBar({fraction: 0, visible: true}), false, false);
		// cb_transfer_dialog_response: cancel destroys the dialog; the copy has
		// already failed before the user can answer
		dialog.connect('response', (_sender, response: number) => { if (response === -6) closeTransfer(); });
		transfer = {dialog, unmount: mount(dialog)};
	}
	function closeTransfer() {
		if (!transfer) return;
		const {dialog, unmount} = transfer; transfer = undefined;
		unmount(); dialog.destroy();
		context.send('transfer-closed');
	}
	async function dispatch(type: string, args: any[]): Promise<unknown> {
		switch (type) {
			case 'region-dialog': return regionDialog(args[0], args[1], args[2]);
			case 'actions-dialog': return actionsDialog(args[0], args[1], args[2]);
			case 'capture': return capture(args[0], args[1], Boolean(args[2]), Boolean(args[3]));
			case 'clipboard': return clipboard(args[0]);
			case 'error': return errorDialog(args[0]);
			case 'xfce-dialog': return xfceDialog(args[0], args[1], args[2]);
			case 'help-dialog': return helpDialog();
			case 'encode': return encode(args[0], args[1]);
			case 'save-dialog': return saveDialog(args[0]);
			default: throw Error('Unknown screenshooter view request ' + type);
		}
	}
	return {
		receive(message: ProgramMessage) {
			const payload = message.payload as any;
			switch (message.type) {
				case 'folder-listing': folders.get(payload.generation)?.setDirectory(payload.path, payload.entries as GuestFileEntry[], payload.generation); folders.delete(payload.generation); return;
				case 'preview': {
					const done = previews.get(payload.generation); previews.delete(payload.generation);
					if (done) void previewThumbnail(payload.bytes, payload.type).then(done, () => done(null));
					return;
				}
				case 'transfer-dialog': transferDialog(payload.args[0]); return;
				case 'transfer-finished': closeTransfer(); return;
			}
			const request = payload as Request;
			void dispatch(message.type, request.args).then(value => context.send('result', {id: request.id, value: value as CloneValue}), error => context.send('result', {id: request.id, error: String(error instanceof Error ? error.message : error)}));
		},
		dispose() { abort.abort(); for (const dialog of active) dialog.destroy(); active.clear(); },
	};
}
