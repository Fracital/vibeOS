// xfdesktop src/xfdesktop-file-icon-model-filter.c, 37729c47473382ac6bd406b5e0742d7558060e7d43.
// Copyright(c) 2024 Brian Tarricone, <brian@tarricone.org>
// SPDX-License-Identifier: GPL-2.0-or-later
// The GtkTreeModelFilter base is the small FilterModel below: it keeps the
// visible child keys in child order and re-emits the child's row signals
// as GTK does (an inserted or changed row that turns visible is inserted,
// one that turns invisible is deleted). Filter iters are model keys.
// is_volume_visible is translated against the volume icon API the model
// declares; the wasm build has no volumes, so it is never reached.
import { GObject } from '../../../vgtk/object.ts';
import type { XfconfChannel } from '../../../vgtk/platform/index.ts';
import { xfconfGPropertyBind, xfconfGPropertyUnbindAll } from '../common/xfconf-binding.ts';
import type { XfdesktopIconViewModelSource, XfdesktopIconViewRow } from '../xfdesktop-icon-view-handle.ts';
import type { XfdesktopFileIcon } from './xfdesktop-file-icon.ts';
import type { XfdesktopFileIconModel, XfdesktopVolumeIconLike } from './xfdesktop-file-icon-model.ts';
import { XfdesktopRegularFileIcon } from './xfdesktop-regular-file-icon.ts';
import { XfdesktopSpecialFileIcon, XfdesktopSpecialFileIconType } from './xfdesktop-special-file-icon.ts';
import { gFileHasUriScheme } from './gio.ts';

// xfdesktop-common.h
const DESKTOP_ICONS_SHOW_FILESYSTEM = '/desktop-icons/file-icons/show-filesystem';
const DESKTOP_ICONS_SHOW_HOME = '/desktop-icons/file-icons/show-home';
const DESKTOP_ICONS_SHOW_TRASH = '/desktop-icons/file-icons/show-trash';
const DESKTOP_ICONS_SHOW_REMOVABLE = '/desktop-icons/file-icons/show-removable';
const DESKTOP_ICONS_SHOW_NETWORK_REMOVABLE = '/desktop-icons/file-icons/show-network-removable';
const DESKTOP_ICONS_SHOW_DEVICE_REMOVABLE = '/desktop-icons/file-icons/show-device-removable';
const DESKTOP_ICONS_SHOW_DEVICE_FIXED = '/desktop-icons/file-icons/show-device-fixed';
const DESKTOP_ICONS_SHOW_UNKNWON_REMOVABLE = '/desktop-icons/file-icons/show-unknown-removable';
const DESKTOP_ICONS_SHOW_HIDDEN_FILES = '/desktop-icons/show-hidden-files';

const settingBindings = [
	{ setting: DESKTOP_ICONS_SHOW_FILESYSTEM, property: 'show-filesystem' },
	{ setting: DESKTOP_ICONS_SHOW_HOME, property: 'show-home' },
	{ setting: DESKTOP_ICONS_SHOW_TRASH, property: 'show-trash' },
	{ setting: DESKTOP_ICONS_SHOW_REMOVABLE, property: 'show-removable' },
	{ setting: DESKTOP_ICONS_SHOW_NETWORK_REMOVABLE, property: 'show-network-volume' },
	{ setting: DESKTOP_ICONS_SHOW_DEVICE_REMOVABLE, property: 'show-device-volume' },
	{ setting: DESKTOP_ICONS_SHOW_DEVICE_FIXED, property: 'show-fixed-device-volume' },
	{ setting: DESKTOP_ICONS_SHOW_UNKNWON_REMOVABLE, property: 'show-unknown-volume' },
	{ setting: DESKTOP_ICONS_SHOW_HIDDEN_FILES, property: 'show-hidden-files' },
] as const;

/** XfwMonitor, as the filter compares it. */
export interface XfdesktopFilterMonitor {
	readonly id: string;
	/** xfw_monitor_is_primary */
	readonly primary: boolean;
}

/** XfdesktopIconPositionConfigs, as the filter reads it. */
export interface XfdesktopFilterPositionConfigs {
	lookup(iconId: string): { monitor: { id: string } } | null | undefined;
}

/** The volume API is_volume_visible reads (GVolume, GDrive, GMount). */
export interface XfdesktopFilterVolume {
	canEject(): boolean;
	getDrive(): { isRemovable(): boolean; getIdentifier(kind: 'unix-device'): string | null } | null;
	getIdentifier(kind: 'class'): string | null;
}
export interface XfdesktopFilterMount {
	getRoot(): string | null;
	getDrive(): { isRemovable(): boolean; getIdentifier(kind: 'unix-device'): string | null } | null;
	canEject(): boolean;
}

/** The shape xfdesktop.worker.ts passed before the model was a GObject. */
export type FileIcon =
	| { id: string; kind: 'regular'; hidden: boolean }
	| { id: string; kind: 'special'; iconType: 'home' | 'filesystem' | 'trash' };

export interface XfdesktopFileIconModelFilterProperties {
	channel: XfconfChannel | null;
	positionConfigs: XfdesktopFilterPositionConfigs;
	monitor: XfdesktopFilterMonitor;
	childModel: XfdesktopFileIconModel | null;
}

export class XfdesktopFileIconModelFilter extends GObject implements XfdesktopIconViewModelSource {
	private readonly channel: XfconfChannel | null;
	private readonly positionConfigs: XfdesktopFilterPositionConfigs;
	private readonly monitor: XfdesktopFilterMonitor;
	private readonly child: XfdesktopFileIconModel | null;

	private showSpecialHome_ = true;
	private showSpecialFilesystem_ = true;
	private showSpecialTrash_ = true;
	private showRemovableMedia = true;
	private showNetworkVolumes = true;
	private showDeviceVolumes = true;
	private showFixedDeviceVolumes = true;
	private showUnknownVolumes = true;
	private showHiddenFiles_ = false;

	private visibleKeys = new Set<string>();
	private childSignals: number[] = [];

	// xfdesktop-file-icon-model-filter.c xfdesktop_file_icon_model_filter_class_init
	// xfdesktop-file-icon-model-filter.c xfdesktop_file_icon_model_filter_init
	// xfdesktop-file-icon-model-filter.c xfdesktop_file_icon_model_filter_new
	// The second form is the worker's original (monitor id, primary,
	// position lookup) filter with no child model or channel.
	constructor(properties: XfdesktopFileIconModelFilterProperties);
	constructor(monitor: string, isPrimary: boolean, lookupMonitor: (id: string) => string | undefined);
	constructor(first: XfdesktopFileIconModelFilterProperties | string, isPrimary?: boolean, lookupMonitor?: (id: string) => string | undefined) {
		super({
			'show-home': true, 'show-filesystem': true, 'show-trash': true, 'show-removable': true,
			'show-network-volume': true, 'show-device-volume': true, 'show-fixed-device-volume': true,
			'show-unknown-volume': true, 'show-hidden-files': false,
		});
		let properties: XfdesktopFileIconModelFilterProperties;
		if (typeof first === 'string') {
			const lookup = lookupMonitor ?? (() => undefined);
			properties = {
				channel: null,
				positionConfigs: { lookup: id => {
					const monitor = lookup(id);
					return monitor === undefined ? null : { monitor: { id: monitor } };
				} },
				monitor: { id: first, primary: isPrimary === true },
				childModel: null,
			};
		} else {
			properties = first;
		}
		this.channel = properties.channel;
		this.positionConfigs = properties.positionConfigs;
		this.monitor = properties.monitor;
		this.child = properties.childModel;
		this.constructed();
	}

	// xfdesktop-file-icon-model-filter.c xfdesktop_file_icon_model_filter_constructed
	private constructed(): void {
		if (this.child) {
			const child = this.child;
			this.childSignals = [
				child.connect('row-inserted', (_m, key: string) => this.childRowInserted(key)),
				child.connect('row-changed', (_m, key: string) => this.childRowChanged(key)),
				child.connect('row-deleted', (_m, key: string) => this.childRowDeleted(key)),
			];
			for (const key of child.keys()) if (this.filterVisible(key)) this.visibleKeys.add(key);
		}
		if (this.channel) {
			for (const binding of settingBindings) xfconfGPropertyBind(this.channel, binding.setting, 'boolean', this, binding.property);
		}
	}

	// xfdesktop-file-icon-model-filter.c xfdesktop_file_icon_model_filter_set_property
	protected override propertyChanged(name: string, value: unknown): void {
		const flag = value === true;
		switch (name) {
			case 'show-home': this.showSpecialHome_ = flag; break;
			case 'show-filesystem': this.showSpecialFilesystem_ = flag; break;
			case 'show-trash': this.showSpecialTrash_ = flag; break;
			case 'show-removable': this.showRemovableMedia = flag; break;
			case 'show-network-volume': this.showNetworkVolumes = flag; break;
			case 'show-device-volume': this.showDeviceVolumes = flag; break;
			case 'show-fixed-device-volume': this.showFixedDeviceVolumes = flag; break;
			// Upstream stores show-unknown-volume into show_device_volumes.
			case 'show-unknown-volume': this.showDeviceVolumes = flag; break;
			case 'show-hidden-files': this.showHiddenFiles_ = flag; break;
			default: return;
		}
		this.refilter();
	}

	// xfdesktop-file-icon-model-filter.c xfdesktop_file_icon_model_filter_get_property
	// Answered by the GObject property store; show-unknown-volume reads
	// show_unknown_volumes, which only init sets.
	getShowUnknownVolumes(): boolean {
		return this.showUnknownVolumes;
	}

	// xfdesktop-file-icon-model-filter.c xfdesktop_file_icon_model_filter_finalize
	override dispose(): void {
		for (const id of this.childSignals.splice(0)) this.child?.disconnect(id);
		xfconfGPropertyUnbindAll(this);
		this.visibleKeys.clear();
		super.dispose();
	}

	// xfdesktop-file-icon-model-filter.c xfdesktop_file_icon_model_filter_visible
	private filterVisible(key: string): boolean {
		const icon = this.child?.getIcon(key);
		if (icon !== undefined) return this.iconVisible(icon, true);
		return false;
	}

	private iconVisible(icon: XfdesktopFileIcon | FileIcon, parentVisible: boolean): boolean {
		const iconId = icon instanceof GObject ? icon.peekIdentifier() ?? '' : icon.id;
		const position = this.positionConfigs.lookup(iconId);
		const found = position != null;
		const monitor = position?.monitor;

		return ((found && monitor!.id === this.monitor.id) || (!found && this.monitor.primary))
			&& (
				(isRegular(icon) && this.isRegularFileVisible(icon))
				|| (isSpecial(icon) && this.isSpecialFileVisible(icon))
				|| (isVolume(icon) && this.isVolumeVisible(icon))
			)
			// GtkTreeModelFilter's own visible: no visible func or column.
			&& parentVisible;
	}

	/** The visibility test on one icon, for callers without a child model. */
	visible(icon: XfdesktopFileIcon | FileIcon | null, parentVisible = true): boolean {
		if (icon === null) return false;
		return this.iconVisible(icon, parentVisible);
	}

	// xfdesktop-file-icon-model-filter.c is_special_file_visible
	isSpecialFileVisible(icon: XfdesktopSpecialFileIcon | Extract<FileIcon, { kind: 'special' }>): boolean {
		const type = icon instanceof XfdesktopSpecialFileIcon ? icon.getIconType()
			: (['home', 'filesystem', 'trash'] as const).indexOf(icon.iconType);
		switch (type) {
			case XfdesktopSpecialFileIconType.Home:
				return this.showSpecialHome_;
			case XfdesktopSpecialFileIconType.Filesystem:
				return this.showSpecialFilesystem_;
			case XfdesktopSpecialFileIconType.Trash:
				return this.showSpecialTrash_;
			default:
				throw Error('g_assert_not_reached: special file icon type ' + type);
		}
	}

	// xfdesktop-file-icon-model-filter.c is_volume_visible
	private isVolumeVisible(icon: XfdesktopVolumeIconLike): boolean {
		if (!this.showRemovableMedia) return false;

		let visible: boolean;
		const volume = icon.peekVolume() as unknown as XfdesktopFilterVolume | null;
		if (volume !== null) {
			let isRemovable = volume.canEject();
			if (!isRemovable) {
				const drive = volume.getDrive();
				if (drive !== null) isRemovable = drive.isRemovable();
			}

			const volumeType = volume.getIdentifier('class');
			const isDevice = volumeType === 'device';
			visible = (this.showNetworkVolumes && volumeType === 'network')
				|| (this.showDeviceVolumes && isRemovable && isDevice)
				|| (this.showFixedDeviceVolumes && !isRemovable && isDevice)
				|| (this.showUnknownVolumes && (volumeType === null || volumeType === 'loop'));
		} else {
			const mount = icon.peekMount() as unknown as XfdesktopFilterMount | null;
			if (mount !== null) {
				let isRemovable: boolean;
				let isLocal: boolean;
				let isIgnoredScheme: boolean;

				const root = mount.getRoot();
				if (root !== null) {
					isIgnoredScheme = gFileHasUriScheme(root, 'gphoto2') || gFileHasUriScheme(root, 'mtp') || gFileHasUriScheme(root, 'cdda');
				} else {
					isIgnoredScheme = false;
				}

				const drive = mount.getDrive();
				if (drive !== null) {
					isRemovable = drive.isRemovable() || mount.canEject();
					const unixDevice = drive.getIdentifier('unix-device');
					isLocal = unixDevice !== null && unixDevice !== '';
				} else {
					isRemovable = mount.canEject();
					isLocal = false; // Very weak guess, maybe should look at URI
				}

				visible = !isIgnoredScheme
					&& (isRemovable
						|| (isLocal && (this.showDeviceVolumes || this.showFixedDeviceVolumes))
						|| (!isLocal && this.showNetworkVolumes));
			} else {
				visible = false;
			}
		}

		return visible;
	}

	// xfdesktop-file-icon-model-filter.c is_regular_file_visible
	isRegularFileVisible(icon: XfdesktopRegularFileIcon | Extract<FileIcon, { kind: 'regular' }>): boolean {
		const hidden = icon instanceof XfdesktopRegularFileIcon ? icon.isHiddenFile() : icon.hidden;
		return this.showHiddenFiles_ || !hidden;
	}

	// xfdesktop-file-icon-model-filter.c xfdesktop_file_icon_model_filter_get_icon
	getIcon(key: string): XfdesktopFileIcon | undefined {
		if (!this.visibleKeys.has(key)) return undefined;
		return this.child?.getIcon(key);
	}

	// The worker's property names.
	get showSpecialHome(): boolean { return this.showSpecialHome_; }
	set showSpecialHome(value: boolean) { this.setProperty('show-home', value); }
	get showSpecialFilesystem(): boolean { return this.showSpecialFilesystem_; }
	set showSpecialFilesystem(value: boolean) { this.setProperty('show-filesystem', value); }
	get showSpecialTrash(): boolean { return this.showSpecialTrash_; }
	set showSpecialTrash(value: boolean) { this.setProperty('show-trash', value); }
	get showHiddenFiles(): boolean { return this.showHiddenFiles_; }
	set showHiddenFiles(value: boolean) { this.setProperty('show-hidden-files', value); }

	// GtkTreeModelFilter

	// gtk_tree_model_filter_refilter
	refilter(): void {
		if (!this.child) return;
		const keys = this.child.keys();
		for (const key of keys) {
			const was = this.visibleKeys.has(key);
			const now = this.filterVisible(key);
			if (was && !now) {
				this.visibleKeys.delete(key);
				this.emit('row-deleted', key);
			} else if (!was && now) {
				this.visibleKeys.add(key);
				this.emit('row-inserted', key);
			}
		}
		for (const key of [...this.visibleKeys]) {
			if (!keys.includes(key)) {
				this.visibleKeys.delete(key);
				this.emit('row-deleted', key);
			}
		}
	}

	private childRowInserted(key: string): void {
		if (!this.filterVisible(key)) return;
		this.visibleKeys.add(key);
		this.emit('row-inserted', key);
	}

	private childRowChanged(key: string): void {
		const was = this.visibleKeys.has(key);
		const now = this.filterVisible(key);
		if (was && now) {
			this.emit('row-changed', key);
		} else if (!was && now) {
			this.visibleKeys.add(key);
			this.emit('row-inserted', key);
		} else if (was && !now) {
			this.visibleKeys.delete(key);
			this.emit('row-deleted', key);
		}
	}

	private childRowDeleted(key: string): void {
		// A key the child model still has (a duplicate append) stays.
		if (this.child?.getIcon(key) !== undefined) return;
		if (!this.visibleKeys.delete(key)) return;
		this.emit('row-deleted', key);
	}

	// XfdesktopIconViewModelSource
	keys(): string[] {
		return this.child ? this.child.keys().filter(key => this.visibleKeys.has(key)) : [];
	}

	row(key: string): XfdesktopIconViewRow | null {
		if (!this.visibleKeys.has(key)) return null;
		return this.child?.row(key) ?? null;
	}
}

function isRegular(icon: XfdesktopFileIcon | FileIcon): icon is XfdesktopRegularFileIcon | Extract<FileIcon, { kind: 'regular' }> {
	return icon instanceof XfdesktopRegularFileIcon || (!(icon instanceof GObject) && icon.kind === 'regular');
}

function isSpecial(icon: XfdesktopFileIcon | FileIcon): icon is XfdesktopSpecialFileIcon | Extract<FileIcon, { kind: 'special' }> {
	return icon instanceof XfdesktopSpecialFileIcon || (!(icon instanceof GObject) && icon.kind === 'special');
}

function isVolume(icon: XfdesktopFileIcon | FileIcon): icon is XfdesktopVolumeIconLike {
	return icon instanceof GObject && typeof (icon as Partial<XfdesktopVolumeIconLike>).peekVolume === 'function';
}
