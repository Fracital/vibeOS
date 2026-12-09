// xfdesktop common/xfdesktop-thumbnailer.c, 37729c47.
// Copyright (c) 2011 Eric Koegel; based on thumbnailer code from Ristretto,
// Copyright (c) Stephan Arts 2009-2011. SPDX-License-Identifier: GPL-2.0-or-later
// Worker side. The tumbler proxy (org.freedesktop.thumbnails.Thumbnailer1,
// common/tumbler-service-dbus.xml) is PlatformServices.bus; its sync calls
// are awaited, so the functions that make them return promises. The wasm
// guest has no tumbler: GetSupported and GetFlavors fail ("Thumbnailer
// failed calling GetFlavors"), supported_mimetypes stays NULL and every
// file is unsupported, which is the path this port takes there too.
// Signal: `thumbnail-ready` (file: string, thumbnailFile: string).
import { GObject } from '../../../vgtk/object.ts';
import type { Bus, FileSystem, Unsubscribe } from '../../../vgtk/platform/index.ts';
import { fileUri } from '../file-utils.ts';
import { gComputeChecksumMd5 } from './gchecksum.ts';
import { GContentTypes } from './gcontenttype.ts';
import { xfdesktopDebug, XF_DEBUG_SOURCE_PREFIX } from './xfdesktop-common.ts';
import { xfdesktopGetFileMimeType } from './xfdesktop-mime-type.ts';
import { gBuildPath } from './xfce-resource.ts';

const THUMBNAILER_NAME = 'org.freedesktop.thumbnails.Thumbnailer1';
const THUMBNAILER_PATH = '/org/freedesktop/thumbnails/Thumbnailer1';
const CACHE_NAME = 'org.freedesktop.thumbnails.Cache1';
const CACHE_PATH = '/org/freedesktop/thumbnails/Cache1';

/** The PlatformServices parts the thumbnailer needs. */
export interface XfdesktopThumbnailerServices {
	bus: Bus | null;
	fs: Pick<FileSystem, 'stat' | 'readFile'>;
	env: Readonly<Record<string, string>>;
}

/** A queued file: the g_strdup copy upstream keeps, so a link is found by identity. */
interface QueuedFile {
	readonly data: string;
}

function XF_DEBUG(func: string, line: number, format: string, ...args: unknown[]): void {
	xfdesktopDebug(func, XF_DEBUG_SOURCE_PREFIX + 'common/xfdesktop-thumbnailer.c', line, format, ...args);
}

// GError message of a failed GDBus call: g_dbus_error_new_for_dbus_error
// prefixes the remote error name.
function gdbusErrorMessage(error: unknown): string {
	if (error instanceof Error) {
		const name = (error as Error & { dbusName?: string }).dbusName ?? (/^[\w]+(?:\.[\w]+)+$/.test(error.name) ? error.name : null);
		return name ? 'GDBus.Error:' + name + ': ' + error.message : error.message;
	}
	return String(error);
}

/** TumblerThumbnailer1Proxy as gdbus-codegen makes it for xfdesktop. */
class TumblerThumbnailer1Proxy {
	private readonly unsubscribe: Unsubscribe[] = [];

	constructor(private readonly bus: Bus) {}

	connect(member: 'Finished' | 'Ready', callback: (args: unknown[]) => void): void {
		this.unsubscribe.push(this.bus.subscribe({ sender: THUMBNAILER_NAME, path: THUMBNAILER_PATH, interfaceName: THUMBNAILER_NAME, member }, signal => callback(signal.args)));
	}

	call(method: string, signature: string, args: unknown[]): Promise<unknown[]> {
		return this.bus.call(THUMBNAILER_NAME, THUMBNAILER_PATH, THUMBNAILER_NAME, method, signature, args);
	}

	dispose(): void {
		for (const unsubscribe of this.unsubscribe.splice(0)) unsubscribe();
	}
}

let thumbnailerObject: XfdesktopThumbnailer | null = null;
// xfdesktop_thumbnailer_delete_thumbnail's static GDBusProxy *cache
let cache: Bus | null = null;

export class XfdesktopThumbnailer extends GObject {
	private proxy: TumblerThumbnailer1Proxy | null = null;
	private queue: QueuedFile[] = [];
	private supportedMimetypes: string[] | null = null;
	private bigThumbnails = false;
	private handle = 0;
	private requestTimerId: ReturnType<typeof setTimeout> | 0 = 0;
	private refCount = 1;
	private contentTypes: Promise<GContentTypes> | null = null;
	/** Resolves when xfdesktop_thumbnailer_init's sync calls have returned. */
	readonly ready: Promise<void>;

	// xfdesktop-thumbnailer.c xfdesktop_thumbnailer_class_init: the
	// thumbnail-ready signal (G_SIGNAL_RUN_LAST, no class handler).
	// xfdesktop-thumbnailer.c xfdesktop_thumbnailer_init
	private constructor(private readonly services: XfdesktopThumbnailerServices) {
		super();
		this.ready = this.init();
	}

	private async init(): Promise<void> {
		const connection = this.services.bus;
		if (connection) {
			// g_dbus_proxy_new_sync with G_DBUS_PROXY_FLAGS_NONE succeeds
			// whether or not the name has an owner.
			this.proxy = new TumblerThumbnailer1Proxy(connection);
			if (this.proxy) {
				let supportedFlavors: string[] | null = null;
				this.proxy.connect('Finished', args => this.requestFinishedDbus(Number(args[0])));
				this.proxy.connect('Ready', args => void this.thumbnailReadyDbus(Number(args[0]), (args[1] as string[]) ?? []));

				try {
					// The codegen proxy checks the reply type: a reply that is
					// not (asas) fails the call and leaves the out arguments NULL.
					const [, mimeTypes] = await this.proxy.call('GetSupported', '', []);
					if (Array.isArray(mimeTypes)) this.supportedMimetypes = mimeTypes as string[];
				} catch {
					// the out arguments stay NULL
				}
				try {
					const [flavors] = await this.proxy.call('GetFlavors', '', []);
					supportedFlavors = Array.isArray(flavors) ? flavors as string[] : null;
				} catch {
					supportedFlavors = null;
				}

				if (supportedFlavors != null) {
					for (const flavor of supportedFlavors) {
						// g_strcmp0 () is nonzero for every flavor that is not "large"
						if (flavor !== 'large') this.bigThumbnails = true;
					}
				} else {
					this.bigThumbnails = false;
					console.warn('Thumbnailer failed calling GetFlavors');
				}
			}
		}
	}

	// xfdesktop-thumbnailer.c xfdesktop_thumbnailer_new: a singleton; later
	// callers take another reference.
	static new(services: XfdesktopThumbnailerServices): XfdesktopThumbnailer {
		if (thumbnailerObject == null) {
			thumbnailerObject = new XfdesktopThumbnailer(services);
		} else {
			thumbnailerObject.refCount++;
		}
		return thumbnailerObject;
	}

	/** g_object_unref: the last reference disposes and finalizes. */
	unref(): void {
		if (--this.refCount === 0) this.dispose();
	}

	// xfdesktop-thumbnailer.c xfdesktop_thumbnailer_dispose and
	// xfdesktop_thumbnailer_finalize
	override dispose(): void {
		if (this.requestTimerId !== 0) {
			clearTimeout(this.requestTimerId);
			this.requestTimerId = 0;
		}
		this.proxy?.dispose();
		this.proxy = null;
		if (this === thumbnailerObject) thumbnailerObject = null;
		this.queue = [];
		this.supportedMimetypes = null;
		super.dispose();
	}

	// xfdesktop-thumbnailer.c xfdesktop_thumbnailer_service_available
	serviceAvailable(): boolean {
		return this.proxy != null;
	}

	private getContentTypes(): Promise<GContentTypes> {
		this.contentTypes ??= GContentTypes.load(this.services.fs);
		return this.contentTypes;
	}

	// xfdesktop-thumbnailer.c xfdesktop_thumbnailer_is_supported
	async isSupported(filename: string): Promise<boolean> {
		await this.ready;
		if (this.supportedMimetypes == null) return false;
		const mimeType = await xfdesktopGetFileMimeType(this.services.fs, filename);
		if (mimeType == null) {
			XF_DEBUG('xfdesktop_thumbnailer_is_supported', 246, 'File %s has no mime type', filename);
			return false;
		}
		const types = await this.getContentTypes();
		for (const supported of this.supportedMimetypes) {
			if (types.isA(mimeType, supported)) return true;
		}
		return false;
	}

	// Dequeues the running request before a new timer replaces the old one.
	private async dequeueHandle(resetInside: boolean): Promise<void> {
		if (this.handle !== 0 && this.proxy != null) {
			try {
				await this.proxy.call('Dequeue', 'u', [this.handle]);
			} catch {
				// If this fails it usually means there's a thumbnail already
				// being processed, no big deal
				XF_DEBUG(resetInside ? 'xfdesktop_thumbnailer_queue_thumbnail' : 'xfdesktop_thumbnailer_dequeue_thumbnail',
					resetInside ? 294 : 348, 'Dequeue of thumbnailer->handle: %d failed', this.handle);
			}
			if (resetInside) this.handle = 0;
		}
		if (!resetInside) this.handle = 0;
	}

	/**
	 * xfdesktop_thumbnailer_queue_thumbnail: queues a file for thumbnail
	 * creation; `thumbnail-ready` (file, thumbnail file) follows when it is
	 * ready.
	 */
	// xfdesktop-thumbnailer.c xfdesktop_thumbnailer_queue_thumbnail
	async queueThumbnail(file: string): Promise<boolean> {
		if (!await this.isSupported(file)) {
			XF_DEBUG('xfdesktop_thumbnailer_queue_thumbnail', 280, 'file: %s not supported', file);
			return false;
		}
		if (this.requestTimerId !== 0) {
			clearTimeout(this.requestTimerId);
			await this.dequeueHandle(true);
		}

		// g_slist_find compares pointers, and the queue holds copies, so a
		// caller's string is never found and is queued again.
		this.queue.unshift({ data: file });

		this.startRequestTimer();
		return true;
	}

	// xfdesktop-thumbnailer.c xfdesktop_thumbnailer_dequeue_foreach
	private dequeueForeach(data: QueuedFile): Promise<void> {
		return this.dequeueQueued(data);
	}

	/**
	 * xfdesktop_thumbnailer_dequeue_thumbnail. As upstream, a file name from
	 * a caller never matches a queued copy (g_slist_find compares pointers),
	 * so only the request timer is restarted.
	 */
	// xfdesktop-thumbnailer.c xfdesktop_thumbnailer_dequeue_thumbnail
	dequeueThumbnail(file: string): Promise<void> {
		return this.dequeueQueued(file);
	}

	private async dequeueQueued(file: string | QueuedFile): Promise<void> {
		if (this.requestTimerId !== 0) {
			clearTimeout(this.requestTimerId);
			await this.dequeueHandle(false);
		}
		const item = this.queue.indexOf(file as QueuedFile);
		if (item >= 0) this.queue.splice(item, 1);
		this.startRequestTimer();
	}

	// xfdesktop-thumbnailer.c xfdesktop_thumbnailer_dequeue_all_thumbnails:
	// g_slist_foreach saves each next link before the call removes one.
	async dequeueAllThumbnails(): Promise<void> {
		for (const data of [...this.queue]) await this.dequeueForeach(data);
	}

	// g_timeout_add_full (G_PRIORITY_LOW, 300, ...). Upstream removes the
	// old source at the start of every queue and dequeue call and adds one
	// at the end, all synchronously, so one timer is ever pending. Here a
	// Dequeue call is awaited in between, so calls interleave; clearing the
	// pending timer again keeps it to one Queue per burst (a reload sent one
	// Queue per desktop icon).
	private startRequestTimer(): void {
		if (this.requestTimerId !== 0) clearTimeout(this.requestTimerId);
		const id: ReturnType<typeof setTimeout> = setTimeout(() => void this.queueRequestTimer(id), 300);
		this.requestTimerId = id;
	}

	// xfdesktop-thumbnailer.c xfdesktop_thumbnailer_queue_request_timer.
	// The D-Bus call is awaited here, so a newer timer may start meanwhile;
	// only this source's own id is cleared at the end.
	private async queueRequestTimer(id: ReturnType<typeof setTimeout>): Promise<void> {
		const uris: (string | null)[] = [];
		const mimetypes: (string | null)[] = [];
		for (const item of [...this.queue]) {
			uris.push(fileUri(item.data));
			mimetypes.push(await xfdesktopGetFileMimeType(this.services.fs, item.data));
		}
		const thumbnailFlavor = this.bigThumbnails ? 'large' : 'normal';

		if (this.proxy != null) {
			// a NULL in the middle ends the strv the codegen call sends
			const cut = (list: (string | null)[]) => {
				const end = list.indexOf(null);
				return (end < 0 ? list : list.slice(0, end)) as string[];
			};
			try {
				const [handle] = await this.proxy.call('Queue', 'asasssu', [cut(uris), cut(mimetypes), thumbnailFlavor, 'default', 0]);
				this.handle = Number(handle);
			} catch (error) {
				console.warn('DBUS-call failed: ' + gdbusErrorMessage(error));
			}
		}
		if (this.requestTimerId === id) this.requestTimerId = 0;
	}

	// xfdesktop-thumbnailer.c xfdesktop_thumbnailer_request_finished_dbus
	private requestFinishedDbus(_argHandle: number): void {
		this.handle = 0;
	}

	// xfdesktop-thumbnailer.c xfdesktop_thumbnailer_thumbnail_ready_dbus
	private async thumbnailReadyDbus(_handle: number, uri: readonly string[]): Promise<void> {
		let index = 0;
		let x = 0;
		while (index < this.queue.length) {
			const iter = this.queue[index];
			if (uri[x] == null) break;
			const fUri = fileUri(iter.data);
			if (uri[x] === fUri) {
				// The thumbnail is $XDG_CACHE_HOME/thumbnails/(normal|large)/MD5_Hash_Of_URI.png,
				// or /homedir/.thumbnails/(normal|large)/MD5_Hash_Of_URI.png before 0.7.0.
				const fUriChecksum = gComputeChecksumMd5(fUri);
				const thumbnailFlavor = this.bigThumbnails ? 'large' : 'normal';
				const filename = fUriChecksum + '.png';
				const env = this.services.env;
				// g_get_user_cache_dir
				const cacheDir = env.XDG_CACHE_HOME || gBuildPath(env.HOME || '/', '.cache');
				let thumbnailLocation = gBuildPath(cacheDir, 'thumbnails', thumbnailFlavor, filename);
				if (!await this.exists(thumbnailLocation)) {
					// Fallback to old version
					thumbnailLocation = gBuildPath(env.HOME || '/', '.thumbnails', thumbnailFlavor, filename);
				}
				XF_DEBUG('xfdesktop_thumbnailer_thumbnail_ready_dbus', 518, 'thumbnail-ready src: %s thumbnail: %s', iter.data, thumbnailLocation);
				if (await this.exists(thumbnailLocation)) this.emit('thumbnail-ready', iter.data, thumbnailLocation);

				const at = this.queue.indexOf(iter);
				if (at >= 0) this.queue.splice(at, 1);
				index = 0;
				x++;
			} else {
				index++;
			}
		}
	}

	private async exists(path: string): Promise<boolean> {
		try {
			await this.services.fs.stat(path);
			return true;
		} catch {
			return false;
		}
	}

	/**
	 * xfdesktop_thumbnailer_delete_thumbnail: tells the thumbnail service
	 * that src_file is deleted or moved, so its thumbnail can go.
	 */
	// xfdesktop-thumbnailer.c xfdesktop_thumbnailer_delete_thumbnail
	async deleteThumbnail(srcFile: string): Promise<void> {
		if (!cache) {
			const connection = this.services.bus;
			// g_dbus_proxy_new_sync, which succeeds without an owner
			if (connection != null) cache = connection;
		}
		if (cache) {
			try {
				await cache.call(CACHE_NAME, CACHE_PATH, CACHE_NAME, 'Delete', 'as', [[fileUri(srcFile)]]);
			} catch (error) {
				console.warn('DBUS-call failed:' + gdbusErrorMessage(error));
			}
		}
	}
}

/** Tests start a new process's statics. */
export function resetXfdesktopThumbnailerStatics(): void {
	thumbnailerObject?.dispose();
	thumbnailerObject = null;
	cache = null;
}
