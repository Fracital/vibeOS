// xfdesktop src/xfdesktop-backdrop-cycler.c, 37729c473382ac6bd406b5e0742d7558060e7d43.
// Copyright (c) 2004 Brian Tarricone, <brian@tarricone.org>
// Copyright (C) 2002-2003 Jasper Huijsmans (huysmans@users.sourceforge.net)
// Copyright (C) 2003 Benedikt Meurer <benedikt.meurer@unix-ag.uni-siegen.de>
// SPDX-License-Identifier: GPL-2.0-or-later
// GFile values are canonical guest paths. GIO's synchronous directory
// enumeration and content-type queries are asynchronous here, so
// load_image_files and the CREATED handler finish after the awaited I/O and
// drop their result when the image list was reset meanwhile.
// A cycler made without a channel (new XfdesktopBackdropCycler()) has no
// xfconf bindings, timers, directory monitor or I/O: it is the selection
// state backdrop/runtime.ts and models.test.mjs drive with their own
// listings. The compatibility methods at the end serve those callers.
import { GObject } from '../../../vgtk/object.ts';
import type { FileSystem, XfconfChannel } from '../../../vgtk/platform/index.ts';
import { xfconfGPropertyBind, xfconfGPropertyUnbindAll, type XfconfBindingOptions, type XfconfBindingType } from '../common/xfconf-binding.ts';
import { XfdesktopFileMonitor, GFileMonitorEvent } from './file-monitor.ts';
import { CyclePeriod, DEFAULT_BACKDROP, ImageStyle, gReturnIfFailWarning } from './types.ts';

/**
 * I/O for an attached cycler. hasMediaMimeType is
 * common/xfdesktop-mime-type.c xfdesktop_file_has_media_mime_type (another
 * owner's module); without it the content type comes from fs.stat and the
 * pixbuf formats of the wasm build (png and gif loaders).
 */
export interface XfdesktopBackdropCyclerIo {
	fs: Pick<FileSystem, 'readDir' | 'stat' | 'watch'>;
	hasMediaMimeType?(path: string): Promise<boolean>;
	// g_date_time_new_now_local
	now?(): Date;
	// g_random_int_range(0, n) as a [0, 1) source
	random?(): number;
}

export const PIXBUF_MIME_TYPES = new Set(['image/png', 'image/gif']);

// xfdesktop-mime-type.c xfdesktop_file_has_media_mime_type, with
// is_pixbuf_mimetype over the wasm build's loaders
export async function xfdesktopFileHasMediaMimeType(fs: Pick<FileSystem, 'stat'>, path: string): Promise<boolean> {
	let mimeType: string | undefined;
	try {
		mimeType = (await fs.stat(path)).mimeType;
	} catch {
		return false;
	}
	if (mimeType === undefined) return false;
	return PIXBUF_MIME_TYPES.has(mimeType);
}

// g_file_new_for_path canonicalizes with g_canonicalize_filename
export function canonicalizeFilename(path: string): string {
	const parts: string[] = [];
	for (const part of path.split('/')) {
		if (part === '' || part === '.') continue;
		if (part === '..') parts.pop();
		else parts.push(part);
	}
	return '/' + parts.join('/');
}

// g_file_get_parent: NULL for the root
function fileGetParent(path: string): string | null {
	if (path === '/') return null;
	const index = path.lastIndexOf('/');
	return index <= 0 ? '/' : path.slice(0, index);
}

const encoder = new TextEncoder();

// glib/gunicollate.c g_utf8_collate_key. The wasm reference runs on
// Emscripten musl under C.UTF-8, whose strxfrm (and wcsxfrm) copy the
// string: the key is the NFKC (G_NORMALIZE_ALL_COMPOSE) form in UTF-8.
function gUtf8CollateKey(str: string): Uint8Array {
	return encoder.encode(str.normalize('NFKC'));
}

// glib/gunicollate.c COLLATION_SENTINEL
const COLLATION_SENTINEL = [1, 1, 1];

// glib/gunicollate.c g_utf8_collate_key_for_filename (not HAVE_CARBON)
export function gUtf8CollateKeyForFilename(str: string): Uint8Array {
	const result: number[] = [];
	const append: number[] = [];
	const appendKey = (key: Uint8Array) => {
		for (const byte of key) result.push(byte);
	};
	const isDigit = (c: string) => c >= '0' && c <= '9';
	const end = str.length;
	let prev = 0;
	let p = 0;
	for (prev = p = 0; p < end; p++) {
		const c = str[p];
		if (c === '.') {
			if (prev !== p) appendKey(gUtf8CollateKey(str.slice(prev, p)));
			result.push(...COLLATION_SENTINEL, 1);
			/* skip the dot */
			prev = p + 1;
		} else if (isDigit(c)) {
			if (prev !== p) appendKey(gUtf8CollateKey(str.slice(prev, p)));
			result.push(...COLLATION_SENTINEL, 2);
			prev = p;
			/* write d-1 colons */
			let leadingZeros: number;
			let digits: number;
			if (c === '0') {
				leadingZeros = 1;
				digits = 0;
			} else {
				leadingZeros = 0;
				digits = 1;
			}
			while (++p < end) {
				if (str[p] === '0' && !digits) ++leadingZeros;
				else if (isDigit(str[p])) ++digits;
				else {
					/* count an all-zero sequence as
					 * one digit plus leading zeros
					 */
					if (!digits) {
						++digits;
						--leadingZeros;
					}
					break;
				}
			}
			while (digits > 1) {
				result.push(0x3a);
				--digits;
			}
			if (leadingZeros > 0) {
				append.push(leadingZeros & 0xff);
				prev += leadingZeros;
			}
			/* write the number itself */
			appendKey(encoder.encode(str.slice(prev, p)));
			prev = p;
			--p; /* go one step back to avoid disturbing outer loop */
		}
		/* other characters just accumulate */
	}
	if (prev !== p) appendKey(gUtf8CollateKey(str.slice(prev, p)));
	// g_string_append(result, append->str) stops at a zero byte
	for (const byte of append) {
		if (byte === 0) break;
		result.push(byte);
	}
	return Uint8Array.from(result);
}

// g_strcmp0 over two collation keys
function strcmpBytes(a: Uint8Array, b: Uint8Array): number {
	const n = Math.min(a.length, b.length);
	for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i] - b[i];
	return a.length - b.length;
}

// xfdesktop-backdrop-cycler.c xfdesktop_g_file_equal0
function xfdesktopGFileEqual0(a: string | null, b: string | null): boolean {
	if (a !== null && b !== null) {
		return a === b;
	} else {
		return a === null && b === null;
	}
}

/* we compare by the collate key so the image listing is the same as how
 * xfdesktop-settings displays the images */
// xfdesktop-backdrop-cycler.c glist_compare_by_file_collate_key
function glistCompareByFileCollateKey(a: string, b: string): number {
	return strcmpBytes(gUtf8CollateKeyForFilename(a), gUtf8CollateKeyForFilename(b));
}

// xfdesktop-backdrop-cycler.c xfdesktop_g_file_compare
function xfdesktopGFileCompare(a: string, b: string): number {
	if (a === b) {
		return 0;
	} else {
		return a < b ? -1 : 1;
	}
}

function findCustom(list: string[], file: string | null): number {
	if (file === null) return -1;
	return list.findIndex(item => xfdesktopGFileCompare(item, file) === 0);
}

/* Equivalent to (except for not being a stable sort), but faster than
 * g_list_sort(list, (GCompareFunc)glist_compare_by_file_collate_key) */
// xfdesktop-backdrop-cycler.c sort_image_list. qsort is musl's smoothsort,
// which only differs from this stable sort for paths with equal keys.
function sortImageList(list: string[], listSize: number): string[] {
	if (list.length !== listSize) throw Error('g_assert(g_list_length(list) == list_size)');
	const array = list.map(file => ({ file, key: gUtf8CollateKeyForFilename(file) }));
	array.sort((a, b) => strcmpBytes(a.key, b.key));
	for (let i = 0; i < list.length; i++) list[i] = array[i].file;
	return list;
}

// g_list_insert_sorted: insert before the first element not below the new one
function listInsertSorted(list: string[], file: string, compare: (a: string, b: string) => number): string[] {
	let index = 0;
	while (index < list.length && compare(file, list[index]) > 0) index++;
	list.splice(index, 0, file);
	return list;
}

const G_MAXUSHORT = 65535;
// setTimeout's limit; g_timeout_add_seconds intervals reach 65535 hours
const MAX_TIMEOUT_MS = 2147483647;

// objectType and defaultValue stand for the GParamSpec of each property
// (class_init): its value type and the default a reset restores.
const settingBindings: { settingSuffix: string; settingType: XfconfBindingType; property: string; options: XfconfBindingOptions }[] = [
	{ settingSuffix: 'image-style', settingType: 'uint', property: 'image-style', options: { objectType: 'enum', defaultValue: ImageStyle.Zoomed } },
	{ settingSuffix: 'backdrop-cycle-enable', settingType: 'boolean', property: 'enabled', options: { defaultValue: false } },
	{ settingSuffix: 'backdrop-cycle-period', settingType: 'uint', property: 'period', options: { objectType: 'enum', defaultValue: CyclePeriod.Minutes } },
	{ settingSuffix: 'backdrop-cycle-timer', settingType: 'uint', property: 'timer', options: { defaultValue: 10 } },
	{ settingSuffix: 'backdrop-cycle-random-order', settingType: 'boolean', property: 'random-order', options: { defaultValue: false } },
	// image-filename has to be set manually so we can block it when needed
];

const imageStyles = new Set<number>(Object.values(ImageStyle).filter((v): v is number => typeof v === 'number'));
const cyclePeriods = new Set<number>(Object.values(CyclePeriod).filter((v): v is number => typeof v === 'number'));

export interface XfdesktopBackdropCyclerProperties {
	channel?: XfconfChannel | null;
	propertyPrefix?: string | null;
	imageFilename?: string | null;
	io?: XfdesktopBackdropCyclerIo | null;
}

export class XfdesktopBackdropCycler extends GObject {
	channel: XfconfChannel | null = null;
	propertyPrefix: string | null = null;

	enabled = false;
	imageStyle = ImageStyle.None;
	period = CyclePeriod.Seconds;
	timer = 0;
	randomOrder = false;

	timerId = 0;

	curImageFile: string | null = null;
	/* Cached list of images in the same folder as image_path */
	imageFiles: string[] = [];
	usedImageFiles: string[] = [];
	/* monitor for the image_files directory */
	monitor: XfdesktopFileMonitor | null = null;
	private monitorSignal = 0;

	private readonly io: XfdesktopBackdropCyclerIo | null;
	private lastImageSignal = 0;
	// g_signal_handlers_block_by_func(image_filename_changed) around our own
	// xfconf write: the vgtk channel emits after an await, so the block is
	// the value written until that write settles
	private blockedImageFilenames: string[] = [];
	// bumped whenever image_files and used_image_files are dropped, so an
	// awaited listing for an old directory is discarded
	private listGeneration = 0;
	private readonly timeouts = new Map<number, ReturnType<typeof setTimeout>>();
	private nextTimeoutId = 1;
	private pendingNow: Date | undefined;
	private pendingRandom: (() => number) | undefined;

	// xfdesktop-backdrop-cycler.c xfdesktop_backdrop_cycler_class_init:
	// properties channel and property-prefix (construct only), then the
	// G_PARAM_CONSTRUCT properties in installation order with their defaults.
	// xfdesktop-backdrop-cycler.c xfdesktop_backdrop_cycler_init (empty)
	constructor(properties: XfdesktopBackdropCyclerProperties = {}) {
		super();
		this.io = properties.io ?? null;
		this.setProperty('channel', properties.channel ?? null);
		this.setProperty('property-prefix', properties.propertyPrefix ?? null);
		this.setProperty('image-style', ImageStyle.Zoomed);
		this.setProperty('image-filename', properties.imageFilename === undefined ? DEFAULT_BACKDROP : properties.imageFilename);
		this.setProperty('enabled', false);
		this.setProperty('period', CyclePeriod.Minutes);
		this.setProperty('timer', 10);
		this.setProperty('random-order', false);
		this.constructed();
	}

	// xfdesktop-backdrop-cycler.c xfdesktop_backdrop_cycler_constructed
	private constructed(): void {
		const channel = this.channel;
		if (channel === null) return;
		for (let i = 0; i < settingBindings.length; ++i) {
			const propertyName = this.propertyPrefix + '/' + settingBindings[i].settingSuffix;
			xfconfGPropertyBind(channel, propertyName, settingBindings[i].settingType, this, settingBindings[i].property, settingBindings[i].options);
		}

		const signalName = 'property-changed::' + this.propertyPrefix + '/last-image';
		this.lastImageSignal = channel.connect(signalName, (ch: XfconfChannel, propertyName: string, value: unknown) => {
			this.imageFilenameChanged(ch, propertyName, value);
		});
	}

	// xfdesktop-backdrop-cycler.c xfdesktop_backdrop_cycler_set_property.
	// GObject validates the value against the pspec first: an out of range
	// enum becomes the default and a uint is clamped to G_MAXUSHORT. Every
	// set emits notify (no G_PARAM_EXPLICIT_NOTIFY).
	override setProperty(name: string, value: unknown): void {
		switch (name) {
			case 'channel':
				this.channel = value as XfconfChannel | null;
				break;

			case 'property-prefix':
				this.propertyPrefix = value as string | null;
				break;

			case 'image-style':
				this.setImageStyle(imageStyles.has(value as number) ? value as ImageStyle : ImageStyle.Zoomed);
				break;

			case 'image-filename':
				this.setImageFilename(typeof value === 'string' ? value : null);
				break;

			case 'enabled':
				this.setEnabled(value === true);
				break;

			case 'period':
				this.setPeriod(cyclePeriods.has(value as number) ? value as CyclePeriod : CyclePeriod.Minutes);
				break;

			case 'timer':
				this.setTimer(Math.min(Math.max(0, Math.trunc(Number(value) || 0)), G_MAXUSHORT));
				break;

			case 'random-order':
				this.setRandomOrder(value === true);
				break;

			default:
				console.warn('invalid property id for "' + name + '" in XfdesktopBackdropCycler');
				return;
		}
		this.notify(name);
	}

	// xfdesktop-backdrop-cycler.c xfdesktop_backdrop_cycler_get_property
	override getProperty<T>(name: string): T {
		switch (name) {
			case 'channel':
				return this.channel as T;

			case 'property-prefix':
				return this.propertyPrefix as T;

			case 'image-style':
				return this.imageStyle as T;

			case 'image-filename':
				return (this.curImageFile !== null ? this.curImageFile : null) as T;

			case 'enabled':
				return this.enabled as T;

			case 'period':
				return this.period as T;

			case 'timer':
				return this.timer as T;

			case 'random-order':
				return this.randomOrder as T;

			default:
				console.warn('invalid property id for "' + name + '" in XfdesktopBackdropCycler');
				return undefined as T;
		}
	}

	// xfdesktop-backdrop-cycler.c xfdesktop_backdrop_cycler_finalize
	override dispose(): void {
		this.removeBackdropTimer();

		this.clearDirectoryMonitor();

		if (this.channel !== null) {
			xfconfGPropertyUnbindAll(this);
			if (this.lastImageSignal) this.channel.disconnect(this.lastImageSignal);
			this.lastImageSignal = 0;
		}

		this.imageFiles = [];
		this.usedImageFiles = [];
		this.listGeneration++;
		this.curImageFile = null;

		for (const handle of this.timeouts.values()) clearTimeout(handle);
		this.timeouts.clear();

		super.dispose();
	}

	// xfdesktop-backdrop-cycler.c xfdesktop_backdrop_clear_directory_monitor
	private clearDirectoryMonitor(): void {
		if (this.monitor !== null) {
			this.monitor.disconnect(this.monitorSignal);
			this.monitorSignal = 0;

			this.monitor.cancel();
			this.monitor.dispose();
			this.monitor = null;
		}
	}

	// xfdesktop-backdrop-cycler.c xfdesktop_backdrop_cycler_update_image_file
	private updateImageFile(imageFile: string): void {
		if (!xfdesktopGFileEqual0(this.curImageFile, imageFile)) {
			this.curImageFile = imageFile;
		}

		// Usually we'd only do the following stuff if the file name hadn't
		// changed, but we use this path to reload things when the name hasn't
		// changed, but the file contents have been rewritten.
		const channel = this.channel;
		if (channel === null) return;
		const propertyName = this.propertyPrefix + '/last-image';
		const value = this.curImageFile!;
		this.blockedImageFilenames.push(value);
		void channel.setProperty(propertyName, value, 's').catch(() => undefined).finally(() => {
			const index = this.blockedImageFilenames.indexOf(value);
			if (index !== -1) this.blockedImageFilenames.splice(index, 1);
		});
	}

	private async fileHasMediaMimeType(file: string): Promise<boolean> {
		if (this.io === null) return false;
		if (this.io.hasMediaMimeType) return this.io.hasMediaMimeType(file);
		return xfdesktopFileHasMediaMimeType(this.io.fs, file);
	}

	// xfdesktop-backdrop-cycler.c cb_xfdesktop_backdrop_cycler_image_files_changed
	private async cbXfdesktopBackdropCyclerImageFilesChanged(file: string, event: GFileMonitorEvent): Promise<void> {
		switch (event) {
			case GFileMonitorEvent.Created: {
				if (!this.isEnabled()) {
					/* If we're not cycling, do nothing, it's faster :) */
					break;
				}

				// XF_DEBUG("file added: %s", g_file_peek_path(file))

				/* Make sure we don't already have the new file in the list */
				if (findCustom(this.imageFiles, file) !== -1 || findCustom(this.usedImageFiles, file) !== -1) {
					return;
				}

				/* If the new file is not an image then we don't have to do
				 * anything */
				const generation = this.listGeneration;
				if (!(await this.fileHasMediaMimeType(file))) {
					return;
				}
				if (generation !== this.listGeneration || findCustom(this.imageFiles, file) !== -1 || findCustom(this.usedImageFiles, file) !== -1) return;

				this.imageFileCreated(file);
				break;
			}

			case GFileMonitorEvent.Deleted:
				this.imageFileDeleted(file);
				break;

			default:
				break;
		}
	}

	// the G_FILE_MONITOR_EVENT_CREATED branch after the content type check
	private imageFileCreated(file: string): void {
		if (!this.randomOrder) {
			/* It is an image file and we don't have it in our list, add
			 * it sorted to our list, don't free changed file, that will
			 * happen when it is removed */
			this.imageFiles = listInsertSorted(this.imageFiles, file, glistCompareByFileCollateKey);
		} else {
			/* Same as above except we don't care about the list's order
			 * so just add it */
			this.imageFiles.unshift(file);
		}

		if (this.timerId === 0 && this.isEnabled()) {
			this.setTimer(this.timer);
		}
	}

	// the G_FILE_MONITOR_EVENT_DELETED branch
	private imageFileDeleted(file: string): void {
		if (!this.isEnabled()) {
			/* If we're not cycling, do nothing, it's faster :) */
			return;
		}

		// XF_DEBUG("file deleted: %s", g_file_peek_path(file))

		/* find the file in the list */
		let foundList = this.imageFiles;
		let item = findCustom(this.imageFiles, file);
		if (item === -1) {
			foundList = this.usedImageFiles;
			item = findCustom(this.usedImageFiles, file);
		}

		/* remove it */
		if (item !== -1) {
			foundList.splice(item, 1);
		}

		if (this.imageFiles.length === 0 && this.usedImageFiles.length === 0) {
			if (this.timerId !== 0) {
				this.sourceRemove(this.timerId);
				this.timerId = 0;
			}
		}
	}

	/* Returns a GList of all the image files in the parent directory of filename */
	// xfdesktop-backdrop-cycler.c list_image_files_in_dir
	private async listImageFilesInDir(file: string): Promise<string[]> {
		let files: string[] = [];
		let fileCount = 0;
		// the synchronous C listing sees random_order as it is now
		const randomOrder = this.randomOrder;

		const parent = fileGetParent(file);
		let names: string[] | null = null;
		if (parent !== null && this.io !== null) {
			try {
				names = await this.io.fs.readDir(parent);
			} catch {
				names = null;
			}
		}
		if (names !== null) {
			for (const name of names) {
				const currentFile = canonicalizeFilename(parent + '/' + name);
				if (await this.fileHasMediaMimeType(currentFile)) {
					files.unshift(currentFile);
					++fileCount;
				}
			}
		}

		/* Only sort if there's more than 1 item and we're not randomly picking
		 * images from the list */
		if (fileCount > 1 && !randomOrder) {
			files = sortImageList(files, fileCount);
		}

		return files;
	}

	// xfdesktop-backdrop-cycler.c xfdesktop_backdrop_cycler_load_image_files.
	// listing replaces list_image_files_in_dir for a detached cycler.
	loadImageFiles(listing?: readonly string[]): void {
		if (this.curImageFile === null) {
			gReturnIfFailWarning('xfdesktop_backdrop_cycler_load_image_files', 'G_IS_FILE(cycler->cur_image_file)');
			return;
		}

		/* generate the image_files list if it doesn't exist and we're cycling
		 * backdrops */
		if (this.imageFiles.length === 0 && this.usedImageFiles.length === 0 && this.isEnabled()) {
			this.clearDirectoryMonitor();
			if (listing !== undefined) {
				let files = listing.map(path => canonicalizeFilename(path)).reverse();
				if (files.length > 1 && !this.randomOrder) files = sortImageList(files, files.length);
				this.imageFiles = files;
			} else if (this.io !== null) {
				const generation = this.listGeneration;
				const file = this.curImageFile;
				void this.listImageFilesInDir(file).then(files => {
					if (generation !== this.listGeneration || this.curImageFile !== file) return;
					if (this.imageFiles.length !== 0 || this.usedImageFiles.length !== 0) return;
					this.imageFiles = files;
					this.loadImageFilesFinish();
				});
				return;
			}
		}

		this.loadImageFilesFinish();
	}

	// the rest of load_image_files once the listing is in
	private loadImageFilesFinish(): void {
		/* Always monitor the directory even if we aren't cycling so we know if
		 * our current wallpaper has changed by an external program/script */
		if (this.imageStyle !== ImageStyle.None && this.curImageFile !== null && this.monitor === null && this.io !== null) {
			const parent = fileGetParent(this.curImageFile) ?? '/';

			/* monitor the directory for changes */
			this.monitor = XfdesktopFileMonitor.monitorDirectory(this.io.fs, parent);
			this.monitorSignal = this.monitor.connect('changed', (_monitor, file: string, _otherFile: string | null, event: GFileMonitorEvent) => {
				void this.cbXfdesktopBackdropCyclerImageFilesChanged(file, event);
			});
		}

		if (this.imageFiles.length !== 0 && this.timerId === 0 && this.isEnabled()) {
			this.setTimer(this.timer);
		}
	}

	/* Gets the next valid image file in the folder. Free when done using it
	 * returns NULL on fail. */
	// xfdesktop-backdrop-cycler.c xfdesktop_backdrop_cycler_choose_next
	chooseNext(): string | null {
		if (this.imageFiles.length === 0)
			return null;

		/* Get the our current background in the list */
		let curLink = findCustom(this.imageFiles, this.curImageFile);

		/* if somehow we don't have a valid file, grab the first one available */
		if (curLink === -1) {
			curLink = 0;
		} else {
			/* We want the next valid image file in the dir */
			curLink = curLink + 1;

			/* we hit the end of the list, wrap around to the front */
			if (curLink === this.imageFiles.length) {
				curLink = 0;
			}
		}

		/* return a copy of our new item */
		return this.imageFiles[curLink];
	}

	/* Gets a random valid image file in the folder. Free when done using it.
	 * returns NULL on fail. */
	// xfdesktop-backdrop-cycler.c xfdesktop_backdrop_cycler_choose_random
	chooseRandom(random?: () => number): string | null {
		if (this.imageFiles.length === 0) {
			if (this.usedImageFiles.length === 0) {
				return null;
			} else {
				this.imageFiles = this.usedImageFiles;
				this.usedImageFiles = [];
			}
		}

		const nItems = this.imageFiles.length;
		const source = random ?? this.pendingRandom ?? this.io?.random ?? Math.random;
		const nextFileIndex = Math.min(nItems - 1, Math.floor(source() * nItems));

		const [link] = this.imageFiles.splice(nextFileIndex, 1);
		this.usedImageFiles.unshift(link);

		return link;
	}

	private nowLocal(): Date {
		return this.pendingNow ?? this.io?.now?.() ?? new Date();
	}

	/* Provides a mapping of image files in the parent folder of file. It selects
	 * the image based on the hour of the day scaled for how many images are in
	 * the directory, using the first 24 if there are more.
	 * Returns a new image path or NULL on failure. Free when done using it. */
	// xfdesktop-backdrop-cycler.c xfdesktop_backdrop_cycler_choose_chronological
	chooseChronological(now?: Date): string | null {
		if (this.imageFiles.length === 0)
			return null;

		const nItems = this.imageFiles.length;

		/* If there's only 1 item, just return it, easy */
		if (1 === nItems) {
			return this.imageFiles[0];
		}

		const datetime = now ?? this.nowLocal();

		/* Figure out which image to display based on what time of day it is
		 * and how many images we have to work with */
		// 24.0f / MIN(n_items, 24.0f) is a float division
		const epoch = Math.trunc(datetime.getHours() / Math.fround(24 / Math.fround(Math.min(nItems, 24))));

		/* return a copy of our new file */
		return this.imageFiles[epoch];
	}

	// xfdesktop-backdrop-cycler.c xfdesktop_backdrop_cycler_do_cycle.
	// Returns the new backdrop for the detached callers.
	doCycle(now?: Date, random?: () => number): string | null {
		let newBackdrop: string | null = null;
		const previousNow = this.pendingNow, previousRandom = this.pendingRandom;
		this.pendingNow = now ?? previousNow;
		this.pendingRandom = random ?? previousRandom;
		try {
			/* sanity checks */
			if (this.isEnabled()) {
				if (this.period === CyclePeriod.Chronological) {
					/* chronological first */
					newBackdrop = this.chooseChronological();
				} else if (this.randomOrder) {
					/* then random */
					newBackdrop = this.chooseRandom();
				} else {
					/* sequential, the default */
					newBackdrop = this.chooseNext();
				}

				/* Only emit the cycle signal if something changed */
				if (newBackdrop !== null) {
					this.updateImageFile(newBackdrop);
				}
			}
		} finally {
			this.pendingNow = previousNow;
			this.pendingRandom = previousRandom;
		}
		return newBackdrop;
	}

	// xfdesktop-backdrop-cycler.c xfdesktop_backdrop_cycler_remove_backdrop_timer
	private removeBackdropTimer(): void {
		if (this.timerId !== 0) {
			this.sourceRemove(this.timerId);
			this.timerId = 0;
		}
	}

	// g_timeout_add_seconds: the callback returning true keeps the source
	private timeoutAddSeconds(interval: number, callback: () => boolean): number {
		const id = this.nextTimeoutId++;
		const arm = () => {
			const deadline = Date.now() + interval * 1000;
			const tick = () => {
				if (!this.timeouts.has(id)) return;
				const remaining = deadline - Date.now();
				if (remaining > 0) {
					this.timeouts.set(id, setTimeout(tick, Math.min(remaining, MAX_TIMEOUT_MS)));
					return;
				}
				const keep = callback();
				if (!this.timeouts.has(id)) return;
				if (keep) arm();
				else this.timeouts.delete(id);
			};
			this.timeouts.set(id, setTimeout(tick, Math.min(interval * 1000, MAX_TIMEOUT_MS)));
		};
		arm();
		return id;
	}

	// g_source_remove
	private sourceRemove(id: number): void {
		const handle = this.timeouts.get(id);
		if (handle !== undefined) clearTimeout(handle);
		this.timeouts.delete(id);
	}

	// xfdesktop-backdrop-cycler.c xfdesktop_backdrop_cycler_timer
	private cyclerTimer(): boolean {
		/* Don't bother with trying to cycle a cycler if we're not using images */
		if (this.imageStyle !== ImageStyle.None) {
			this.doCycle();
		}

		/* Now to complicate things; we have to handle some special cases */
		let newCycleInterval = 0;
		switch (this.period) {
			case CyclePeriod.Startup:
				/* no more cycling */
				return false;

			case CyclePeriod.Chronological:
			case CyclePeriod.Hourly: {
				const localTime = this.nowLocal();
				const minute = localTime.getMinutes();
				const second = localTime.getSeconds();

				/* find out how long until the next hour so we cycle on the hour */
				newCycleInterval = ((59 - minute) * 60) + (60 - second);
				break;
			}

			case CyclePeriod.Daily: {
				const localTime = this.nowLocal();
				const hour = localTime.getHours();
				const minute = localTime.getMinutes();
				const second = localTime.getSeconds();

				/* find out how long until the next day so we cycle on the day */
				newCycleInterval = ((23 - hour) * 60 * 60) + ((59 - minute) * 60) + (60 - second);
				break;
			}

			default:
				/* no changes required */
				break;
		}

		/* Update the timer if we're trying to keep things on the hour/day */
		if (newCycleInterval !== 0) {
			this.removeBackdropTimer();

			this.timerId = this.timeoutAddSeconds(newCycleInterval, () => this.cyclerTimer());

			/* We created a new instance, kill this one */
			return false;
		} else {
			/* continue cycling (for seconds, minutes, hours, etc) */
			return true;
		}
	}

	/**
	 * Sets the image style to be used for the #XfdesktopBackdropCycler.
	 * "STRETCHED" will stretch the image to the full width and height of the
	 * #XfdesktopBackdropCycler, while "SCALED" will resize the image to fit the desktop
	 * while maintaining the image's aspect ratio.
	 **/
	// xfdesktop-backdrop-cycler.c xfdesktop_backdrop_cycler_set_image_style
	setImageStyle(style: ImageStyle): void {
		if (style !== this.imageStyle) {
			const wasEnabled = this.isEnabled();
			this.imageStyle = style;
			if (!wasEnabled && this.isEnabled()) {
				this.setTimer(this.timer);
			}
		}
	}

	/**
	 * Sets the image that should be used with the #XfdesktopBackdropCycler.  The image will
	 * be composited on top of the color (or color gradient).  To clear the image,
	 * use this call with a @filename argument of %NULL. Makes a copy of @filename.
	 **/
	// xfdesktop-backdrop-cycler.c xfdesktop_backdrop_cycler_set_image_filename
	setImageFilename(filename: string | null): void {
		let oldDir: string | null = null, newDir: string | null = null;

		const file = filename !== null ? canonicalizeFilename(filename) : null;

		/* Don't do anything if the filename doesn't change */
		if (xfdesktopGFileEqual0(this.curImageFile, file)) {
			return;
		}

		/* We need to free the image_files if image_path changed directories */
		if (this.imageFiles.length !== 0 || this.usedImageFiles.length !== 0 || this.monitor !== null) {
			if (this.curImageFile !== null) {
				oldDir = fileGetParent(this.curImageFile);
			}
			if (file !== null) {
				newDir = fileGetParent(file);
			}

			/* Directories did change */
			if (!xfdesktopGFileEqual0(oldDir, newDir)) {
				/* Free the image list if we had one */
				this.imageFiles = [];
				this.usedImageFiles = [];
				this.listGeneration++;

				/* release the directory monitor */
				this.clearDirectoryMonitor();
			}
		}

		this.curImageFile = file;

		if (this.curImageFile !== null) {
			this.loadImageFiles();
		}

		this.notify('image-filename');
	}

	// xfdesktop-backdrop-cycler.c xfdesktop_backdrop_cycler_set_enabled
	setEnabled(cycleBackdrop: boolean): void {
		if (this.enabled !== cycleBackdrop) {
			this.enabled = cycleBackdrop;
			/* Start or stop the cycler changing */
			this.setTimer(this.timer);

			if (cycleBackdrop) {
				/* We're cycling now, so load up an image list */
				if (this.curImageFile !== null) {
					this.loadImageFiles();
				}
			} else {
				/* we're not cycling anymore, free the image files list */
				this.imageFiles = [];
				this.usedImageFiles = [];
				this.listGeneration++;
			}
		}
	}

	/**
	 * When cycling backdrops, the period setting will determine how fast the timer
	 * will fire (seconds vs minutes) or if the periodic cycler will be based on
	 * actual wall clock values or just at xfdesktop's start up.
	 **/
	// xfdesktop-backdrop-cycler.c xfdesktop_backdrop_cycler_set_period
	setPeriod(period: CyclePeriod): void {
		if (period === CyclePeriod.Invalid) {
			gReturnIfFailWarning('xfdesktop_backdrop_cycler_set_period', 'period != XFCE_BACKDROP_PERIOD_INVALID');
			return;
		}

		if (this.period !== period) {
			this.period = period;
			/* Start or stop the cycler changing */
			this.setTimer(this.timer);
		}
	}

	/**
	 * If cycle_backdrop is enabled then this function will change the cycler
	 * image based on the cycle_timer and cycle_period. The cycle_timer is a value
	 * between 0 and G_MAXUSHORT where a value of 0 indicates that the cycler
	 * should not be changed.
	 *
	 * Returns the scheduled interval in seconds (0 for none) for the
	 * detached callers.
	 **/
	// xfdesktop-backdrop-cycler.c xfdesktop_backdrop_cycler_set_timer
	setTimer(cycleTimer: number, now?: Date): number {
		/* Sanity check to help prevent overflows */
		cycleTimer = Math.max(0, Math.trunc(cycleTimer));
		if (cycleTimer > G_MAXUSHORT) {
			cycleTimer = G_MAXUSHORT;
		}

		this.timer = cycleTimer;

		/* remove old timer first */
		this.removeBackdropTimer();

		let cycleInterval = 0;
		if (this.timer !== 0 && this.isEnabled()) {
			switch (this.period) {
				case CyclePeriod.Seconds:
					cycleInterval = this.timer;
					break;

				case CyclePeriod.Minutes:
					cycleInterval = this.timer * 60;
					break;

				case CyclePeriod.Hours:
					cycleInterval = this.timer * 60 * 60;
					break;

				case CyclePeriod.Chronological:
				case CyclePeriod.Startup:
					/* Startup and chronological will be triggered at once */
					cycleInterval = 1;
					break;

				case CyclePeriod.Hourly: {
					const localTime = now ?? this.nowLocal();
					const minute = localTime.getMinutes();
					const second = localTime.getSeconds();

					/* find out how long until the next hour so we cycle on the hour */
					cycleInterval = ((59 - minute) * 60) + (60 - second);
					break;
				}

				case CyclePeriod.Daily: {
					const localTime = now ?? this.nowLocal();
					const hour = localTime.getHours();
					const minute = localTime.getMinutes();
					const second = localTime.getSeconds();

					/* find out how long until the next day so we cycle on the day */
					cycleInterval = ((23 - hour) * 60 * 60) + ((59 - minute) * 60) + (60 - second);
					break;
				}

				default:
					console.error('CRITICAL: Unknown backdrop-cycle-period set');
					break;
			}

			if (cycleInterval !== 0 && this.io !== null) {
				// XF_DEBUG("calling g_timeout_add_seconds, interval is %d", cycle_interval)
				this.timerId = this.timeoutAddSeconds(cycleInterval, () => this.cyclerTimer());
			}
		}
		return cycleInterval;
	}

	/**
	 * When cycling backdrops, they will either be show sequentially (and this value
	 * will be FALSE) or they will be selected at random. The images are choosen from
	 * the same folder the current cycler image file is in.
	 **/
	// xfdesktop-backdrop-cycler.c xfdesktop_backdrop_cycler_set_random_order
	setRandomOrder(randomOrder: boolean): void {
		if (this.randomOrder !== randomOrder) {
			this.randomOrder = randomOrder;

			/* If we have an image list and care about order now, sort the list */
			if (!randomOrder) {
				if (this.usedImageFiles.length !== 0) {
					this.imageFiles = this.imageFiles.concat(this.usedImageFiles);
					this.usedImageFiles = [];
				}

				const numItems = this.imageFiles.length;
				if (numItems > 1) {
					this.imageFiles = sortImageList(this.imageFiles, numItems);
				}
			}
		}
	}

	// xfdesktop-backdrop-cycler.c xfdesktop_backdrop_cycler_image_filename_changed
	private imageFilenameChanged(_channel: XfconfChannel, _propertyName: string, value: unknown): void {
		// This callback handles external changes, like if the user changes the
		// filename in the settings UI.  If _we_ change the filename because it's
		// time to cycle, we block this signal handler temporarily.
		if (typeof value === 'string') {
			const blocked = this.blockedImageFilenames.indexOf(value);
			if (blocked !== -1) {
				this.blockedImageFilenames.splice(blocked, 1);
				return;
			}
		}
		if (typeof value === 'string') {
			this.setImageFilename(value);
			// If the user has selected a new file manually, reset the timer.
			this.setTimer(this.timer);
		}
	}

	// xfdesktop-backdrop-cycler.c xfdesktop_backdrop_cycler_get_property_prefix
	getPropertyPrefix(): string | null {
		return this.propertyPrefix;
	}

	// xfdesktop-backdrop-cycler.c xfdesktop_backdrop_cycler_is_enabled
	isEnabled(): boolean {
		return this.enabled
			&& this.imageStyle !== ImageStyle.None
			&& this.curImageFile !== null;
	}

	// xfdesktop-backdrop-cycler.c xfdesktop_backdrop_cycler_cycle_backdrop
	cycleBackdrop(): void {
		if (this.isEnabled()) {
			this.doCycle();
		}
	}

	// Compatibility for detached callers (backdrop/runtime.ts,
	// models.test.mjs): directory events with a known content type.
	fileCreated(file: string, hasMediaMimeType: boolean): void {
		file = canonicalizeFilename(file);
		if (!this.isEnabled()) return;
		if (findCustom(this.imageFiles, file) !== -1 || findCustom(this.usedImageFiles, file) !== -1) return;
		if (!hasMediaMimeType) return;
		this.imageFileCreated(file);
	}

	fileDeleted(file: string): void {
		this.imageFileDeleted(canonicalizeFilename(file));
	}

	hasImages(): boolean {
		return this.imageFiles.length !== 0 || this.usedImageFiles.length !== 0;
	}

	// the interval xfdesktop_backdrop_cycler_timer re-arms with: zero
	// stops the timer, null keeps the recurring interval
	timerIntervalAfterCycle(now = this.nowLocal()): number | null {
		switch (this.period) {
			case CyclePeriod.Startup:
				return 0;
			case CyclePeriod.Chronological:
			case CyclePeriod.Hourly:
				return ((59 - now.getMinutes()) * 60) + (60 - now.getSeconds());
			case CyclePeriod.Daily:
				return ((23 - now.getHours()) * 60 * 60) + ((59 - now.getMinutes()) * 60) + (60 - now.getSeconds());
			default:
				return null;
		}
	}
}

// xfdesktop-backdrop-cycler.c xfdesktop_backdrop_cycler_new
export function xfdesktopBackdropCyclerNew(
	channel: XfconfChannel,
	propertyPrefix: string,
	imageFile: string | null,
	io: XfdesktopBackdropCyclerIo,
): XfdesktopBackdropCycler | null {
	if (channel == null) {
		gReturnIfFailWarning('xfdesktop_backdrop_cycler_new', 'XFCONF_IS_CHANNEL(channel)');
		return null;
	}
	if (!(propertyPrefix != null && propertyPrefix[0] === '/')) {
		gReturnIfFailWarning('xfdesktop_backdrop_cycler_new', 'property_prefix != NULL && property_prefix[0] == \'/\'');
		return null;
	}

	return new XfdesktopBackdropCycler({ channel, propertyPrefix, imageFilename: imageFile !== null ? imageFile : null, io });
}
