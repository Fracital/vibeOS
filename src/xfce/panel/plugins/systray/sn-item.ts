// xfce4-panel e801d6e2, plugins/systray/sn-item.c.
// Copyright (c) 2017 Viktor Odintsev <ninetls@xfce.org>. GPL-2.0-or-later.
// One org.kde.StatusNotifierItem read over the session bus.
import type { Bus, BusSignal, Unsubscribe, Variant } from '../../../../vgtk/platform/types.ts';
import { HAVE_DBUSMENU, SnObject } from './sn-util.ts';
import { gDbusIsName, propertiesInterface } from './sn-watcher.ts';
import { DbusMenuClient, type SnMenuIconResolver } from './sn-dbusmenu.ts';

export const itemInterface = 'org.kde.StatusNotifierItem';
const daemonName = 'org.freedesktop.DBus';
const daemonPath = '/org/freedesktop/DBus';

// a GdkPixbuf from sn_item_extract_pixbuf: 8 bit straight RGBA rows
export interface SnPixbuf { width: number; height: number; data: Uint8Array }

export interface SnItemOptions {
	busName: string;
	objectPath: string;
	key: string;
	haveDbusmenu?: boolean;
	menuIcons?: SnMenuIconResolver;
}

interface SubscriptionContext {
	connection: Bus;
	handler: Unsubscribe;
}

// GDBusProxy for org.kde.StatusNotifierItem: only its g-signal is used.
interface ItemProxy {
	name: string;
	stop: Unsubscribe;
	signalHandler?: (signal: BusSignal) => void;
}

type StringField = 'title' | 'tooltipTitle' | 'tooltipSubtitle' | 'iconDesc' | 'attentionDesc' | 'status' | 'iconName' |
	'attentionIconName' | 'overlayIconName' | 'iconThemePath' | 'menuObjectPath';
type PixbufField = 'iconPixbuf' | 'attentionIconPixbuf' | 'overlayIconPixbuf';

export class SnItem extends SnObject {
	private started = false;
	initialized = false;
	exposed = true;

	private cancelled = false;
	private itemProxy: ItemProxy | null = null;
	private propertiesProxy: {name: string; path: string} | null = null;
	private subscription: SubscriptionContext | null = null;

	readonly busName: string;
	readonly objectPath: string;
	readonly key: string;

	id: string | null = null;
	title: string | null = null;
	tooltipTitle: string | null = null;
	tooltipSubtitle: string | null = null;
	iconDesc: string | null = null;
	attentionDesc: string | null = null;

	status: string | null = null;
	iconName: string | null = null;
	attentionIconName: string | null = null;
	overlayIconName: string | null = null;
	iconPixbuf: SnPixbuf | null = null;
	attentionIconPixbuf: SnPixbuf | null = null;
	overlayIconPixbuf: SnPixbuf | null = null;
	iconThemePath: string | null = null;

	// Ubuntu indicators don't support activate action and
	// don't provide this option so it's enabled by default.
	itemIsMenu = true;
	menuObjectPath: string | null = null;
	private cachedMenu: DbusMenuClient | null = null;
	private readonly haveDbusmenu: boolean;
	private readonly menuIcons: SnMenuIconResolver;

	// sn_item_class_init: properties bus-name, object-path (construct),
	// key, exposed (read only) and the signals expose, seal, finish,
	// tooltip-changed, icon-changed and menu-changed.
	constructor(private readonly bus: Bus, options: SnItemOptions) {
		super();
		this.busName = options.busName;
		this.objectPath = options.objectPath;
		this.key = options.key;
		this.haveDbusmenu = options.haveDbusmenu ?? HAVE_DBUSMENU;
		this.menuIcons = options.menuIcons ?? (async () => '');
	}

	protected override finalize(): void {
		this.cancelled = true;
		if (this.propertiesProxy !== null) this.propertiesProxy = null;
		if (this.itemProxy !== null) {
			this.itemProxy.stop();
			// weak reference on the item proxy: sn_item_subscription_context_unsubscribe
			if (this.subscription) snItemSubscriptionContextUnsubscribe(this.subscription);
			this.subscription = null;
			this.itemProxy = null;
		}
		this.iconPixbuf = this.attentionIconPixbuf = this.overlayIconPixbuf = null;
		this.menuObjectPath = null;
		if (this.cachedMenu !== null) this.cachedMenu.unref();
		this.cachedMenu = null;
	}

	// finish_and_return_if_true
	private finish(): void {
		if (!this.isFinalized) this.emit('finish');
	}

	private nameOwnerChanged(args: unknown[]): void {
		const newOwner = args[2];
		const finish = newOwner == null || newOwner === '';
		if (finish) this.finish();
	}

	private propertiesCallback(): void {
		if (this.cancelled) return;
		this.propertiesProxy = {name: this.busName, path: this.objectPath};
		if (this.itemProxy) this.itemProxy.signalHandler = signal => snItemSignalReceived(signal, this);
		this.invalidate(false);
	}

	private itemCallback(): void {
		if (this.cancelled) return;
		const proxy: ItemProxy = {name: this.busName, stop: () => {}};
		proxy.stop = this.bus.subscribe({sender: this.busName, path: this.objectPath, interfaceName: itemInterface}, signal => proxy.signalHandler?.(signal));
		this.itemProxy = proxy;
		const context: SubscriptionContext = {connection: this.bus, handler: () => {}};
		// g_dbus_connection_signal_subscribe with arg0 = the proxy name
		context.handler = this.bus.subscribe({sender: daemonName, path: daemonPath, interfaceName: daemonName, member: 'NameOwnerChanged'}, signal => {
			if (signal.args[0] === proxy.name) this.nameOwnerChanged(signal.args);
		});
		this.subscription = context;
		// g_dbus_proxy_new (org.freedesktop.DBus.Properties): GDBusProxy
		// creation completes asynchronously and never fails for a valid name.
		queueMicrotask(() => this.propertiesCallback());
	}

	private startFailed(): void {
		// start is failed, emit the signal in next loop iteration
		this.emit('finish');
	}

	start(): void {
		if (this.started) return;
		if (!gDbusIsName(this.busName)) {
			setTimeout(() => this.startFailed(), 0);
			return;
		}
		this.started = true;
		// g_dbus_proxy_new_for_bus (org.kde.StatusNotifierItem). GDBusProxy
		// also loads and caches the item properties; sn-item.c never reads
		// that cache, so the extra GetAll is not repeated here.
		queueMicrotask(() => this.itemCallback());
	}

	invalidate(forceUpdate: boolean): void {
		// leave if the properties proxy has not yet been created
		if (this.propertiesProxy === null) return;
		if (forceUpdate) {
			// force menu update (see issue #567)
			this.menuObjectPath = null;
		}
		void this.bus.call(this.propertiesProxy.name, this.propertiesProxy.path, propertiesInterface, 'GetAll', 's', [itemInterface])
			.then(result => { if (!this.cancelled) this.getAllPropertiesResult(result); }, () => {});
	}

	private getAllPropertiesResult(properties: unknown[]): void {
		let updateExposed = false, updateTooltip = false, updateIcon = false, updateMenu = false;
		const updateNewString = (val: string | null, entry: StringField): boolean => {
			if ((val ?? '') !== (this[entry] ?? '')) {
				this[entry] = val != null && val.length > 0 ? val : null;
				return true;
			}
			return false;
		};
		const updateNewPixbuf = (val: SnPixbuf | null, entry: PixbufField): boolean => {
			if (!snItemPixbufEquals(val, this[entry])) {
				this[entry] = val;
				return true;
			}
			return false;
		};
		// g_variant_get_string and friends return NULL or FALSE for a
		// value of another type
		const str = (value: Variant) => ['s', 'o', 'g'].includes(value?.signature) && typeof value.value === 'string' ? value.value : null;
		const bool = (value: Variant) => value?.signature === 'b' && value.value === true;

		const dict = properties[0];
		if (!Array.isArray(dict) || !dict.every(entry => Array.isArray(entry) && typeof entry[0] === 'string')) {
			console.warn('Could not parse properties for StatusNotifierItem.');
			return;
		}
		for (const [name, value] of dict as [string, Variant][]) {
			if (name === 'Id') {
				if (this.id === null) this.id = str(value);
			} else if (name === 'Status') {
				if (updateNewString(str(value), 'status')) updateIcon = true;
				const boolVal1 = this.status !== 'Passive';
				if (boolVal1 !== this.exposed) {
					this.exposed = boolVal1;
					updateExposed = true;
				}
			} else if (name === 'Title') {
				if (updateNewString(str(value), 'title')) updateTooltip = true;
			} else if (name === 'ToolTip') {
				const type = value?.signature;
				if (type === '(sa(iiay)ss)' && Array.isArray(value.value)) {
					const tuple = value.value as unknown[];
					const strVal1 = typeof tuple[2] === 'string' ? tuple[2] : null;
					const strVal2 = typeof tuple[3] === 'string' ? tuple[3] : null;
					if (updateNewString(strVal1, 'tooltipTitle')) updateTooltip = true;
					if (updateNewString(strVal2, 'tooltipSubtitle')) updateTooltip = true;
				} else if (type === 's') {
					if (updateNewString(str(value), 'tooltipTitle')) updateTooltip = true;
					if (updateNewString(null, 'tooltipSubtitle')) updateTooltip = true;
				} else {
					if (updateNewString(null, 'tooltipTitle')) updateTooltip = true;
					if (updateNewString(null, 'tooltipSubtitle')) updateTooltip = true;
				}
			} else if (name === 'ItemIsMenu') {
				const boolVal1 = bool(value);
				if (boolVal1 !== this.itemIsMenu) {
					this.itemIsMenu = boolVal1;
					updateMenu = true;
				}
			} else if (name === 'Menu') {
				if (updateNewString(str(value), 'menuObjectPath')) updateMenu = true;
			} else if (name === 'IconThemePath') {
				if (updateNewString(str(value), 'iconThemePath')) updateIcon = true;
			} else if (name === 'IconName') {
				if (updateNewString(str(value), 'iconName')) updateIcon = true;
			} else if (name === 'IconPixmap') {
				if (updateNewPixbuf(snItemExtractPixbuf(value), 'iconPixbuf')) updateIcon = true;
			} else if (name === 'IconAccessibleDesc') {
				if (updateNewString(str(value), 'iconDesc')) updateTooltip = true;
			} else if (name === 'AttentionIconName') {
				if (updateNewString(str(value), 'attentionIconName')) updateIcon = true;
			} else if (name === 'AttentionIconPixmap') {
				if (updateNewPixbuf(snItemExtractPixbuf(value), 'attentionIconPixbuf')) updateIcon = true;
			} else if (name === 'AttentionAccessibleDesc') {
				if (updateNewString(str(value), 'attentionDesc')) updateTooltip = true;
			} else if (name === 'OverlayIconName') {
				if (updateNewString(str(value), 'overlayIconName')) updateIcon = true;
			} else if (name === 'OverlayIconPixmap') {
				if (updateNewPixbuf(snItemExtractPixbuf(value), 'overlayIconPixbuf')) updateIcon = true;
			}
		}

		if (!this.initialized) {
			if (this.id !== null) {
				this.initialized = true;
				updateExposed = true;
				updateTooltip = false;
				updateIcon = true;
				updateMenu = false;
			} else return;
		}

		if (updateExposed) this.emit(this.exposed ? 'expose' : 'seal');
		if (this.exposed) {
			if (updateTooltip) this.emit('tooltip-changed');
			if (updateIcon) {
				// we prioritize the attention icon if it exists afterwards, but it may
				// exist here without the corresponding status, which is authentic
				if (this.status !== 'NeedsAttention') {
					this.attentionIconPixbuf = null;
					this.attentionIconName = null;
				}
				this.emit('icon-changed');
			}
			if (updateMenu) {
				const old = this.cachedMenu;
				this.cachedMenu = null;
				this.emit('menu-changed');
				old?.unref();
			}
		}
	}

	getName(): string | null {
		if (!this.initialized) return null;
		return this.id;
	}

	getIcon(): {themePath: string | null; iconName: string | null; iconPixbuf: SnPixbuf | null; overlayIconName: string | null; overlayIconPixbuf: SnPixbuf | null} {
		return {
			iconName: this.attentionIconName !== null ? this.attentionIconName : this.iconName,
			iconPixbuf: this.attentionIconPixbuf !== null ? this.attentionIconPixbuf : this.iconPixbuf,
			overlayIconName: this.overlayIconName,
			overlayIconPixbuf: this.overlayIconPixbuf,
			themePath: this.iconThemePath,
		};
	}

	getTooltip(): {title: string | null; subtitle: string | null} {
		let title: string | null, subtitle: string | null;
		const snSubtitle = (value: string | null) => value !== title ? value : null;
		if (this.tooltipTitle !== null && this.tooltipSubtitle !== null) {
			title = this.tooltipTitle;
			subtitle = snSubtitle(this.tooltipSubtitle);
		} else if (this.attentionDesc !== null) {
			// try to use attention_desc as subtitle
			if (this.tooltipTitle !== null) {
				title = this.tooltipTitle;
				subtitle = snSubtitle(this.attentionDesc);
			} else if (this.title !== null) {
				title = this.title;
				subtitle = snSubtitle(this.attentionDesc);
			} else {
				title = this.attentionDesc;
				subtitle = null;
			}
		} else if (this.iconDesc !== null) {
			// try to use icon_desc as subtitle
			if (this.tooltipTitle !== null) {
				title = this.tooltipTitle;
				subtitle = snSubtitle(this.iconDesc);
			} else if (this.title !== null) {
				title = this.title;
				subtitle = snSubtitle(this.iconDesc);
			} else {
				title = this.iconDesc;
				subtitle = null;
			}
		} else if (this.tooltipTitle !== null) {
			title = this.tooltipTitle;
			subtitle = null;
		} else if (this.title !== null) {
			title = this.title;
			subtitle = null;
		} else {
			title = null;
			subtitle = null;
		}
		return {title, subtitle};
	}

	isMenuOnly(): boolean {
		if (!this.initialized) return false;
		return this.itemIsMenu;
	}

	// without HAVE_DBUSMENU (the wasm build) there is never a menu
	getMenu(): DbusMenuClient | null {
		if (!this.haveDbusmenu) return null;
		if (!this.initialized) return null;
		if (this.cachedMenu === null && this.menuObjectPath !== null)
			this.cachedMenu = new DbusMenuClient(this.bus, this.busName, this.menuObjectPath, this.menuIcons);
		return this.cachedMenu;
	}

	private call(method: string, signature: string, args: unknown[]): void {
		if (!this.initialized || this.itemProxy === null) return;
		void this.bus.call(this.busName, this.objectPath, itemInterface, method, signature, args).catch(() => {});
	}

	activate(xRoot: number, yRoot: number): void {
		this.call('Activate', 'ii', [Math.trunc(xRoot), Math.trunc(yRoot)]);
	}

	secondaryActivate(xRoot: number, yRoot: number): void {
		this.call('SecondaryActivate', 'ii', [Math.trunc(xRoot), Math.trunc(yRoot)]);
	}

	scroll(deltaX: number, deltaY: number): void {
		if (!this.initialized || this.itemProxy === null) return;
		if (deltaX !== 0) this.call('Scroll', 'is', [Math.trunc(deltaX), 'horizontal']);
		if (deltaY !== 0) this.call('Scroll', 'is', [Math.trunc(deltaY), 'vertical']);
	}
}

function snItemSubscriptionContextUnsubscribe(context: SubscriptionContext): void {
	context.handler();
}

function snItemSignalReceived(_signal: BusSignal, item: SnItem): void {
	item.invalidate(false);
}

export function snItemPixbufEquals(p1: SnPixbuf | null, p2: SnPixbuf | null): boolean {
	if (p1 === p2) return true;
	if (p1 === null || p2 === null) return false;
	if (p1.data.length !== p2.data.length) return false;
	for (let i = 0; i < p1.data.length; i++) if (p1.data[i] !== p2.data[i]) return false;
	return true;
}

// sn_item_extract_pixbuf: the largest well formed ARGB32 image, converted
// from network byte order ARGB to RGBA. sn_item_free is the pixel release.
export function snItemExtractPixbuf(variant: Variant | undefined): SnPixbuf | null {
	if (variant == null) return null;
	if (variant.signature !== 'a(iiay)' || !Array.isArray(variant.value)) return null;
	let lwidth = 0, lheight = 0;
	let array: Uint8Array | null = null;
	for (const entry of variant.value as unknown[]) {
		if (!Array.isArray(entry)) continue;
		const [width, height, arrayValue] = entry as [unknown, unknown, unknown];
		if (typeof width !== 'number' || typeof height !== 'number') continue;
		if (width > 0 && height > 0 && arrayValue != null && Array.isArray(arrayValue) && width * height > lwidth * lheight) {
			const size = arrayValue.length;
			// sanity check
			if (size === 4 * width * height) {
				// find the largest image
				array = Uint8Array.from(arrayValue as number[]);
				lwidth = width;
				lheight = height;
			}
		}
	}
	if (array !== null) {
		// argb to rgba
		for (let i = 0; i < 4 * lwidth * lheight; i += 4) {
			const alpha = array[i];
			array[i] = array[i + 1];
			array[i + 1] = array[i + 2];
			array[i + 2] = array[i + 3];
			array[i + 3] = alpha;
		}
		return {width: lwidth, height: lheight, data: array};
	}
	return null;
}
