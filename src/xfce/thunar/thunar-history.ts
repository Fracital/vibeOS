// Thunar 4.21.7 c5787ce8, thunar/thunar-history.c.
// Copyright (c) 2005-2006 Benedikt Meurer <benny@xfce.org>
// GPL-2.0-or-later; see THUNAR.LICENSE.
// class_init/navigator_init/init: TS constructor and interface; finalize: GC/dispose.
// action_back_nth/action_forward_nth: receive stable menu entry, not GtkWidget qdata.
// show_menu: worker supplies ordered entries; actual GTK menu/icon rendering is pending.
// GFile reference identity is preserved in the lists; URI equality replaces g_file_equal.
// Upstream sync file lookup becomes async guest lookup. Caller must serialize navigation.
import { GObject } from '../../vgtk/object';
import { changeDirectory, type NavigatorFile, type ThunarNavigator } from './thunar-navigator';

export interface HistoryFile { readonly uri: string; readonly displayName: string }
export interface HistoryServices {
	lookup(file: HistoryFile): Promise<NavigatorFile | null>;
	errorNotFound(file: HistoryFile): void;
}

export class ThunarHistory extends GObject implements ThunarNavigator {
	private currentDirectory: NavigatorFile | null = null;
	private backList: HistoryFile[] = [];
	private forwardList: HistoryFile[] = [];

	private readonly services: HistoryServices;
	constructor(services: HistoryServices) { super(); this.services = services; }

	override dispose(): void {
		this.forwardList = [];
		this.backList = [];
		this.currentDirectory = null;
		super.dispose();
	}

	override getProperty<T>(name: string): T {
		if (name === 'current-directory') return this.getCurrentDirectory() as T;
		return super.getProperty<T>(name);
	}

	// Async setter is explicit instead of silently dropping a Promise from GObject.setProperty.
	override setProperty(name: string, value: unknown): void {
		if (name === 'current-directory') throw Error('Use setCurrentDirectory for guest lookup');
		super.setProperty(name, value);
	}

	getCurrentDirectory(): NavigatorFile | null { return this.currentDirectory; }

	private getGfile(file: NavigatorFile): HistoryFile {
		return { uri: file.uri, displayName: file.displayName };
	}

	async setCurrentDirectory(directory: NavigatorFile | null, _grabFocus = true): Promise<void> {
		if (directory === this.currentDirectory) return;
		if (directory !== null && this.forwardList.length && directory.uri === this.forwardList[0].uri) {
			await this.goForward(this.forwardList[0]);
		} else {
			this.forwardList = [];
			if (this.currentDirectory !== null) this.backList.unshift(this.getGfile(this.currentDirectory));
			this.currentDirectory = directory;
		}
		if (directory !== null) {
			this.notify('current-directory');
			this.emit('history-changed', this);
		}
	}

	private errorNotFound(file: HistoryFile): void {
		this.services.errorNotFound(file);
	}

	private async goBack(gotoFile: HistoryFile): Promise<void> {
		const directory = await this.services.lookup(gotoFile);
		if (directory === null || !directory.mounted) {
			this.errorNotFound(gotoFile);
			const index = this.backList.indexOf(gotoFile);
			if (index !== -1) this.backList.splice(index, 1);
			return;
		}
		if (this.currentDirectory !== null) {
			this.forwardList.unshift(this.getGfile(this.currentDirectory));
			this.currentDirectory = null;
		}
		while (this.backList.length) {
			const file = this.backList.shift()!;
			if (gotoFile.uri === file.uri) {
				this.currentDirectory = directory;
				break;
			}
			this.forwardList.unshift(file);
		}
		if (this.currentDirectory !== null) changeDirectory(this, this.currentDirectory, true);
	}

	private async goForward(gotoFile: HistoryFile): Promise<void> {
		const directory = await this.services.lookup(gotoFile);
		if (directory === null || !directory.mounted) {
			this.errorNotFound(gotoFile);
			const index = this.forwardList.indexOf(gotoFile);
			if (index !== -1) this.forwardList.splice(index, 1);
			return;
		}
		if (this.currentDirectory !== null) {
			this.backList.unshift(this.getGfile(this.currentDirectory));
			this.currentDirectory = null;
		}
		while (this.forwardList.length) {
			const file = this.forwardList.shift()!;
			if (gotoFile.uri === file.uri) {
				this.currentDirectory = directory;
				break;
			}
			this.backList.unshift(file);
		}
		if (this.currentDirectory !== null) changeDirectory(this, this.currentDirectory, true);
	}

	async actionBack(): Promise<void> {
		if (this.backList.length) await this.goBack(this.backList[0]);
	}

	async actionBackNth(file: HistoryFile): Promise<void> {
		if (this.backList.includes(file)) await this.goBack(file);
	}

	async actionForward(): Promise<void> {
		if (this.forwardList.length) await this.goForward(this.forwardList[0]);
	}

	async actionForwardNth(file: HistoryFile): Promise<void> {
		if (this.forwardList.includes(file)) await this.goForward(file);
	}

	// Worker half of thunar_history_show_menu (view renders menu and cached icons).
	showMenu(type: 'back' | 'forward'): readonly HistoryFile[] {
		return [...(type === 'back' ? this.backList : this.forwardList)];
	}

	copy(): ThunarHistory {
		const copy = new ThunarHistory(this.services);
		copy.currentDirectory = this.currentDirectory;
		copy.backList = [...this.backList];
		copy.forwardList = [...this.forwardList];
		return copy;
	}

	hasBack(): boolean { return this.backList.length !== 0; }
	hasForward(): boolean { return this.forwardList.length !== 0; }

	async peekBack(): Promise<NavigatorFile | null> {
		return this.backList.length ? this.services.lookup(this.backList[0]) : null;
	}

	async peekForward(): Promise<NavigatorFile | null> {
		return this.forwardList.length ? this.services.lookup(this.forwardList[0]) : null;
	}

	async add(directory: NavigatorFile): Promise<void> {
		await this.setCurrentDirectory(directory, true);
	}
}
