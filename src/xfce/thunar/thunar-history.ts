// Thunar 4.21.7 c5787ce8, thunar/thunar-history.c.
// Copyright (c) 2005-2006 Benedikt Meurer <benny@xfce.org>
// GPL-2.0-or-later; see THUNAR.LICENSE.
// class_init/navigator_init/init: TS constructor and interface; finalize: GC/dispose.
// action_back_nth/action_forward_nth: receive stable menu entry, not GtkWidget qdata.
// show_menu: worker supplies ordered entries; thunar-history.view.ts builds GtkMenu.
// GFile reference identity is preserved in the lists; URI equality replaces g_file_equal.
// Upstream sync file lookup becomes async guest lookup. Caller must serialize navigation.
import { GObject } from '../../vgtk/object';
import { changeDirectory, type NavigatorFile, type ThunarNavigator } from './thunar-navigator';

export interface HistoryFile { readonly uri: string; readonly displayName: string }
export interface HistoryLists {back:HistoryFile[];forward:HistoryFile[]}
export interface HistoryMenuEntry { id: number; uri: string; displayName: string; parseName: string; iconName: string; iconUrl?: string }
export interface HistoryMenuRequest { requestId:number; tab:number; directory:string; type:'back'|'forward' }
export function isHistoryMenuRequest(value:unknown):value is HistoryMenuRequest{
	const r=value as Partial<HistoryMenuRequest>|null;
	return !!r&&Number.isSafeInteger(r.requestId)&&Number.isSafeInteger(r.tab)&&typeof r.directory==='string'&&(r.type==='back'||r.type==='forward');
}
export function sameHistoryMenuRequest(a:HistoryMenuRequest|undefined,b:HistoryMenuRequest):boolean{
	return !!a&&a.requestId===b.requestId&&a.tab===b.tab&&a.directory===b.directory&&a.type===b.type;
}

export interface HistoryMenuServices {
	homeUri: string;
	parseName(uri: string): string;
	cachedFileIcon(uri: string, size: number, scale: number): Promise<string | undefined>;
	lookupIcon(name: string, size: number, scale: number): Promise<string | undefined>;
}
export interface HistoryServices {
	lookup(file: HistoryFile): Promise<NavigatorFile | null>;
	errorNotFound(file: HistoryFile): void;
}

export class ThunarHistory extends GObject implements ThunarNavigator {
	private currentDirectory: NavigatorFile | null = null;
	private backList: HistoryFile[] = [];
	private forwardList: HistoryFile[] = [];
	private readonly menuIds = new WeakMap<HistoryFile, number>();
	private nextMenuId = 1;
	private propertyWrite?: Promise<void>;
	private historyDisposed = false;

	private readonly services: HistoryServices;
	constructor(services: HistoryServices) { super(); this.services = services; }

	override dispose(): void {
		this.historyDisposed = true;
		this.forwardList = [];
		this.backList = [];
		this.currentDirectory = null;
		super.dispose();
	}

	override getProperty<T>(name: string): T {
		if (name === 'current-directory') return this.getCurrentDirectory() as T;
		return super.getProperty<T>(name);
	}

	// GObject property binding uses the navigator setter. A guest lookup can
	// complete asynchronously (forward history); serialize those property writes.
	override setProperty(name: string, value: unknown): void {
		if (name !== 'current-directory') { super.setProperty(name, value); return; }
		if (this.historyDisposed) return;
		if (value !== null && (typeof value !== 'object' || typeof (value as NavigatorFile).uri !== 'string')) throw TypeError('Invalid current-directory');
		const set = () => this.historyDisposed ? Promise.resolve() : this.setCurrentDirectory(value as NavigatorFile | null, true);
		const pending = (this.propertyWrite ? this.propertyWrite.then(set, set) : set());
		this.propertyWrite = pending;
		void pending.then(() => { if (this.propertyWrite === pending) this.propertyWrite = undefined; }, error => {
			if (this.propertyWrite === pending) this.propertyWrite = undefined;
			this.emit('property-error', name, error);
		});
	}

	async settlePropertyWrites(): Promise<void> {
		while (this.propertyWrite) await this.propertyWrite;
	}

	getCurrentDirectory(): NavigatorFile | null { return this.currentDirectory; }

	private getGfile(file: NavigatorFile): HistoryFile {
		return { uri: file.uri, displayName: file.displayName };
	}

	async setCurrentDirectory(directory: NavigatorFile | null, _grabFocus = true): Promise<void> {
		if (this.historyDisposed || directory === this.currentDirectory) return;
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
		if (this.historyDisposed) return;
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
		if (this.historyDisposed) return;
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

	private menuId(file: HistoryFile): number {
		let id = this.menuIds.get(file);
		if (id === undefined) { id = this.nextMenuId++; this.menuIds.set(file, id); }
		return id;
	}

	async prepareMenu(type: 'back' | 'forward', scale: number, services: HistoryMenuServices): Promise<HistoryMenuEntry[]> {
		const files = this.showMenu(type);
		return Promise.all(files.map(async file => {
			const id = this.menuId(file);
			const parseName = services.parseName(file.uri);
			const iconName = file.uri === services.homeUri ? 'user-home'
				: !file.uri.startsWith('file:') ? 'folder-remote'
				: file.uri === 'file:///' ? 'drive-harddisk' : 'folder';
			const iconUrl = await services.cachedFileIcon(file.uri, 16, scale) ?? await services.lookupIcon(iconName, 16, scale);
			return {id,uri:file.uri,displayName:file.displayName,parseName,iconName,iconUrl};
		}));
	}

	async activateMenu(type: 'back' | 'forward', id: number): Promise<void> {
		const file = this.showMenu(type).find(file => this.menuIds.get(file) === id);
		if (!file) return;
		if (type === 'back') await this.actionBackNth(file);
		else await this.actionForwardNth(file);
	}

	// New views retain their own signal wiring and service lifetime, but
	// inherit the navigation lists and current GFile from the source view.
	inherit(source:ThunarHistory):void {
		if(this.historyDisposed)throw Error('History disposed');
		this.currentDirectory=source.currentDirectory;
		this.backList=[...source.backList];
		this.forwardList=[...source.forwardList];
		this.emit('history-changed',this);
	}
	// A different window owns a different file cache. Copy the GFile lists,
	// not the origin's live ThunarFile or signal connections.
	snapshotLists():HistoryLists{
		return {back:this.backList.map(file=>({...file})),forward:this.forwardList.map(file=>({...file}))};
	}
	restoreLists(lists:HistoryLists):void{
		if(this.historyDisposed)return;
		this.backList=lists.back.map(file=>({...file}));
		this.forwardList=lists.forward.map(file=>({...file}));
		this.emit('history-changed',this);
	}
	copy(): ThunarHistory {
		const copy=new ThunarHistory(this.services);copy.inherit(this);return copy;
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
