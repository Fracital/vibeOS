// xfdesktop src/xfdesktop-icon.c, 37729c47.
// Copyright (c) 2006 Brian Tarricone.
// SPDX-License-Identifier: GPL-2.0-or-later
// Abstract base of every desktop icon. XfwMonitor is any object with a
// stable id; the icon only stores and compares the reference.
import { GObject } from '../../vgtk/object.ts';

export interface XfwMonitorRef {
	readonly id: string;
}

/** The GtkMenu an icon fills: populate_context_menu appends to it. */
export interface XfdesktopIconMenu {
	append(item: XfdesktopIconMenuItem): void;
}

export type XfdesktopIconMenuItem =
	| { kind: 'item'; label: string; icon: string | null; sensitive: boolean; activate?: () => void }
	| { kind: 'separator' };

/** The GtkWindow activate receives; managers pass their desktop's id. */
export interface XfdesktopIconWindow {
	readonly id: string;
}

export abstract class XfdesktopIcon extends GObject {
	private identifier: string | null = null;
	private xfwMonitor: XfwMonitorRef | null = null;
	private row = -1;
	private col = -1;

	// xfdesktop-icon.c xfdesktop_icon_class_init
	// xfdesktop-icon.c xfdesktop_icon_init
	// The three signals are RUN_LAST with class closures; a subclass that
	// overrides pixbufChangedImpl and friends gets them as default handlers.
	constructor(properties: Record<string, unknown> = {}) {
		super(properties);
		this.setDefaultHandler('pixbuf-changed', () => this.pixbufChangedImpl?.());
		this.setDefaultHandler('label-changed', () => this.labelChangedImpl?.());
		this.setDefaultHandler('position-changed', () => this.positionChangedImpl?.());
	}

	// xfdesktop-icon.c xfdesktop_icon_finalize
	// g_free(identifier) has no JS counterpart beyond dropping the reference.
	override dispose(): void {
		this.identifier = null;
		super.dispose();
	}

	// xfdesktop-icon.c xfdesktop_icon_set_monitor
	setMonitor(monitor: XfwMonitorRef | null): boolean {
		if (this.xfwMonitor !== monitor) {
			this.xfwMonitor = monitor;
			return true;
		}
		return false;
	}

	// xfdesktop-icon.c xfdesktop_icon_get_monitor
	getMonitor(): XfwMonitorRef | null {
		return this.xfwMonitor;
	}

	// xfdesktop-icon.c xfdesktop_icon_set_position
	setPosition(row: number, col: number): boolean {
		// g_return_val_if_fail
		if (!((row >= 0 && col >= 0) || (row === -1 && col === -1))) return false;
		if (row !== this.row || col !== this.col) {
			this.row = row;
			this.col = col;
			this.emit('position-changed');
			return true;
		}
		return false;
	}

	// xfdesktop-icon.c xfdesktop_icon_get_position
	// The gint16 out parameters become the returned pair; null is FALSE.
	getPosition(): { row: number; col: number } | null {
		if (this.row !== -1 && this.col !== -1) return { row: this.row, col: this.col };
		return null;
	}

	// xfdesktop-icon.c xfdesktop_icon_peek_label
	peekLabel(): string | null {
		return this.peekLabelImpl();
	}

	// xfdesktop-icon.c xfdesktop_icon_peek_identifier
	peekIdentifier(): string | null {
		if (this.identifier === null) this.identifier = this.getIdentifierImpl();
		return this.identifier;
	}

	// xfdesktop-icon.c xfdesktop_icon_peek_tooltip
	peekTooltip(): string | null {
		if (!this.peekTooltipImpl) return null;
		return this.peekTooltipImpl();
	}

	// xfdesktop-icon.c xfdesktop_icon_delete_thumbnail
	deleteThumbnail(): void {
		if (!this.deleteThumbnailFileImpl) return;
		this.deleteThumbnailFileImpl();
	}

	// xfdesktop-icon.c xfdesktop_icon_set_thumbnail_file
	// Without the vfunc the file is dropped (g_object_unref), which for a
	// leased thumbnail URL means releasing it.
	setThumbnailFile(file: XfdesktopThumbnailFile | null): void {
		if (!this.setThumbnailFileImpl) file?.release?.();
		else this.setThumbnailFileImpl(file);
	}

	// xfdesktop-icon.c xfdesktop_icon_activate
	activate(window: XfdesktopIconWindow): boolean | Promise<boolean> {
		if (this.activateImpl) return this.activateImpl(window);
		return false;
	}

	// xfdesktop-icon.c xfdesktop_icon_populate_context_menu
	populateContextMenu(menu: XfdesktopIconMenu): boolean {
		if (!this.populateContextMenuImpl) return false;
		return this.populateContextMenuImpl(menu);
	}

	// xfdesktop-icon.c xfdesktop_icon_pixbuf_changed
	pixbufChanged(): void {
		this.emit('pixbuf-changed');
	}

	// xfdesktop-icon.c xfdesktop_icon_label_changed
	labelChanged(): void {
		this.emit('label-changed');
	}

	// xfdesktop-icon.c xfdesktop_icon_position_changed
	positionChanged(): void {
		this.emit('position-changed');
	}

	// XfdesktopIconClass: signal class closures and virtual functions.
	protected pixbufChangedImpl?(): void;
	protected labelChangedImpl?(): void;
	protected positionChangedImpl?(): void;
	protected abstract peekLabelImpl(): string | null;
	protected peekTooltipImpl?(): string | null;
	protected abstract getIdentifierImpl(): string | null;
	protected setThumbnailFileImpl?(file: XfdesktopThumbnailFile | null): void;
	protected deleteThumbnailFileImpl?(): void;
	protected activateImpl?(window: XfdesktopIconWindow): boolean | Promise<boolean>;
	protected populateContextMenuImpl?(menu: XfdesktopIconMenu): boolean;
}

/**
 * A thumbnail GFile. A thumbnail from the platform thumbnail service is a
 * leased URL (release it once nothing shows it); a folder cover image is a
 * plain guest path.
 */
export interface XfdesktopThumbnailFile {
	path: string;
	url?: string;
	release?: () => void;
}
