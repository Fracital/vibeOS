import type { AppInfo } from '../../dom/appInfoModel';
export type Unsubscribe = () => void;
export interface Variant { signature: string; value: unknown }
export interface BusMatch { sender?: string; path?: string; interfaceName?: string; member?: string }
export interface BusSignal extends BusMatch { signature: string; args: unknown[] }
export type BusHandler = (args: unknown[], sender?: string) => unknown[] | Promise<unknown[]>;
export interface Bus {
	call(destination: string, path: string, interfaceName: string, method: string, signature: string, args: unknown[]): Promise<unknown[]>;
	subscribe(match: BusMatch, callback: (signal: BusSignal) => void): Unsubscribe;
	exportObject(path: string, interfaceName: string, handlers: Record<string, BusHandler>, options?: { methods: Record<string, { inSignature: string; outSignature: string }>; introspectionXml?: string }): Unsubscribe;
	emitSignal(path: string, interfaceName: string, member: string, signature: string, args: unknown[]): void;
	requestName(name: string): Promise<void>;
	releaseName(name: string): Promise<void>;
}
export interface FileInfo {
	size: number; mtime: number|null; directory: boolean;
	mimeType?: string; executable?: boolean; hidden?: boolean; readonly?: boolean; uid?: number; gid?: number;
	mode?:number; atime?:number|null; ctime?:number|null; inode?:number; nlink?:number; filesystemId?:string; symlink?:boolean; symlinkTarget?:string;
	kind?:'unknown'|'regular'|'directory'|'symbolic-link'|'special'|'shortcut'|'mountable';
}
export interface FileUrl { url: string; releaseId: string }
export interface ThumbnailService {
	lookup(path: string, size: number, scale?: number): Promise<FileUrl | undefined>;
	release(releaseId: string): void;
}
export interface GuestStatFs {
	type:string; filesystemId:string;
	totalBytes:number|null; freeBytes:number|null; availableBytes:number|null;
	usedBytes?:number; maxNameLength?:number; capacityScope?:'origin'|'mount'|'shared-kernel';
}
export interface GuestUname {sysname:string;nodename:string;release:string;version:string;machine:string}
// struct statvfs as the session kernel answers it for one of its mounts
// (kernel-proc.mjs statfs, VKFILES op 19)
export interface GuestStatvfs {bsize:number;frsize:number;blocks:number;bfree:number;bavail:number;files:number;ffree:number;fsid:number;flags:number;namelen:number}
// Kernel facts a CLI port needs to answer like a wasm program of the
// session, bound to the PID of its process scope.
export interface GuestSystemService {
	// sysconf (_SC_PAGESIZE) of a session program: Emscripten's PAGESIZE
	readonly pageSize:number;
	uname():Promise<GuestUname>;
	// null: PATH is on no kernel mount, or the kernel has no figure for it
	// (ENOSYS); a wasm program then keeps Emscripten's placeholder values
	statvfs(path:string):Promise<GuestStatvfs|null>;
}
export interface ExclusiveCreateOptions {exclusive:true;mode?:number;bytes?:Uint8Array}
export interface CopyOptions {overwrite:false;mode?:number;noFollowSource?:boolean}
export interface RenameOptions {overwrite:false}
export interface FileClipboardService {
	get():Promise<{paths:string[];cut:boolean;revision:number|string}|null>;
	set(paths:readonly string[],cut:boolean):Promise<void>;
	subscribe(callback:()=>void):Unsubscribe;
	clearIfOwned(revision:number|string):Promise<void>;
}
export type FileMonitorEvent = 'created' | 'deleted' | 'changed' | 'changes-done-hint';
export interface FileSystem {
	readFile(path: string): Promise<Uint8Array>;
	readDir(path: string): Promise<string[]>;
	stat(path: string): Promise<FileInfo>;
	lstat?(path:string):Promise<FileInfo>;
	statfs?(path:string):Promise<GuestStatFs>;
	create?(path:string,options:ExclusiveCreateOptions):Promise<void>;
	createExclusive?(path:string,bytes?:Uint8Array,mode?:number):Promise<void>;
	mkdirExclusive?(path:string,mode?:number):Promise<void>;
	symlinkExclusive?(target:string,path:string):Promise<void>;
	copyNoReplace?(from:string,to:string,mode?:number,noFollowSource?:boolean):Promise<void>;
	renameNoReplace?(from:string,to:string):Promise<void>;
	readlink?(path:string):Promise<string>;
	writeFile(path: string, data: Uint8Array): Promise<void>;
	writeFileAtomic(path: string, data: Uint8Array): Promise<void>;
	/** GLib g_file_set_contents: phase-specific G_FILE_ERROR messages. */
	writeGFileContents(path: string, data: Uint8Array): Promise<void>;
	sync?(path: string): Promise<void>;
	mkdir(path: string, recursive?: boolean): Promise<void>;
	rename(from: string, to: string,options?:RenameOptions): Promise<void>;
	unlink(path: string): Promise<void>;
	copy(from: string, to: string,options?:CopyOptions): Promise<void>;
	openUrl(path: string): Promise<FileUrl>;
	releaseUrl(releaseId: string): void;
	watch(path: string, callback: () => void): Unsubscribe;
	watchFile(path: string, callback: (event: FileMonitorEvent) => void): Unsubscribe;
}
export interface DesktopAction { id: string; name: string; exec: string; icon?: string }
export interface DesktopEntry {
	id: string; path: string; name: string; genericName?: string; comment?: string; icon?: string;
	exec?: string; tryExec?: string; terminal?: boolean; pathDirectory?: string;
	categories: string[]; keywords: string[]; hidden?: boolean; noDisplay?: boolean;
	onlyShowIn?: string[]; notShowIn?: string[]; startupNotify?: boolean; actions?: DesktopAction[];
}
// directory: null when the menu names no .directory file or none of the
// desktop-directories dirs has one with a Name (garcon_menu_get_directory
// returns NULL); undefined when the Garcon does not report it.
export interface MenuDirectory { hidden?: boolean; noDisplay?: boolean; onlyShowIn?: string[]; notShowIn?: string[] }
export interface MenuTree { id: string; name: string; icon?: string; children: MenuNode[]; directory?: MenuDirectory | null }
export type MenuNode = ({ kind: 'menu' } & MenuTree) | { kind: 'item'; entry: DesktopEntry } | { kind: 'separator' };
export interface Garcon {
	load(menuPath?: string, options?: { pool?: boolean }): Promise<MenuTree>;
	listApplications(): Promise<DesktopEntry[]>;
	subscribe(callback: () => void): Unsubscribe;
}
// GTK icon-theme raster surface plan. Factor is the device-pixel
// multiplier for a themed raster; unthemed icons only shrink to the limit.
export interface IconSurfaceSpec { scale:number; factor?:number; limit?:number }
export interface IconResult { path: string; url: string; size: number; scale: number; symbolic: boolean; surface?:IconSurfaceSpec }
export interface IconLookup {
	lookup(name: string, size: number, scale?: number, options?: { theme?: string; symbolic?: boolean; color?: string; gicon?: boolean; natural?:boolean }): Promise<IconResult | undefined>;
	setTheme(name: string): void;
	subscribe(callback: () => void): Unsubscribe;
}
export interface SpawnCaptureOptions {cwd?:string;env?:Record<string,string>;signal?:AbortSignal}
export interface SpawnCaptureResult {stdout:Uint8Array;stderr:Uint8Array;status:number}
export interface Launcher {
	launch(entry: DesktopEntry, options?: { files?: string[]; uris?: string[]; action?: string; terminal?: boolean }): Promise<void>;
	spawn(argv: string[], options?: { cwd?: string; env?: Record<string, string> }): Promise<number>;
	/** Kernel-owned byte streams and raw POSIX wait status, after both EOFs. */
	spawnCapture(argv:string[],options?:SpawnCaptureOptions):Promise<SpawnCaptureResult>;
	openUri(uri: string): Promise<void>;
	/** Actual POSIX wait status, not an exit code or a spawn acknowledgement. */
	waitForExit?(pid:number):Promise<number>;
}
export interface WindowInfo {
	id: string; title: string; appId?: string; icon?: string; pid?: number; workspace: number;
	minimized: boolean; maximized: boolean; fullscreen: boolean; active: boolean; urgent: boolean; skipTaskbar: boolean;
	sticky: boolean; x: number; y: number; width: number; height: number;
}
// The WM provider owns every field; absence is not a fabricated state.
export interface WindowState {
	readonly id: string;
	readonly group: string | null;
	readonly capabilities: readonly string[];
	readonly stackingIndex: number;
	readonly skipPager: boolean;
	readonly skipTaskbar: boolean;
	readonly shaded: boolean;
	readonly minimized: boolean;
	readonly maximized: boolean;
	readonly fullscreen: boolean;
	readonly workspace: number;
}
export type WindowStateEvent = {type:'changed';state:WindowState}|{type:'removed';id:string};
export interface WindowStateProvider {
	get(id:string):WindowState|undefined;
	list():readonly WindowState[];
	subscribe(callback:(event:WindowStateEvent)=>void):Unsubscribe;
}
export interface GuestPtyOptions {
	/** Executable separate from argv[0], for G_SPAWN_FILE_AND_ARGV_ZERO. */
	executable?:string;
	cwd?:string; env?:Record<string,string>; callerPid?:number;
	rows:number; columns:number; pixelWidth:number; pixelHeight:number;
}
export interface GuestPtyHandlers {
	onData(bytes:Uint8Array):void|Promise<void>;
	onExit(status:number):void;
	onEnd():void;
	onWritable():void;
}
export interface GuestPty {
	readonly pid:number;
	write(bytes:Uint8Array):Promise<number>;
	/** Pause the real master drain, keeping bounded kernel backpressure. */
	setReadEnabled(enabled:boolean):Promise<void>;
	/** Slave termios TCGETS c_cc[VERASE], if available. */
	getEraseChar():Promise<number|undefined>;
	resize(rows:number,columns:number,pixelWidth:number,pixelHeight:number):Promise<void>;
	close():Promise<void>;
}
export interface GuestPtyService {
	spawn(argv:readonly string[],options:GuestPtyOptions,handlers:GuestPtyHandlers):Promise<GuestPty>;
}
export interface WorkspaceInfo { id: number; name: string; number?: number }
export interface WorkspaceGroupInfo {
	readonly id:string;
	readonly workspaceIds:readonly number[];
	readonly activeWorkspace:number|null;
	readonly canCreate:boolean;
	readonly removableWorkspaceIds:readonly number[];
}
export interface WorkspaceGroups {
	listGroups():readonly WorkspaceGroupInfo[];
	createWorkspace(groupId:string):Promise<void>;
	removeWorkspace(groupId:string,workspaceId:number):Promise<void>;
	subscribe(callback:()=>void):Unsubscribe;
}
export type WindowEvent = { type: 'added' | 'changed'; window: WindowInfo } | { type: 'removed'; id: string } |
	{ type: 'workspace-changed'; workspace: number } | { type: 'workspaces-changed'; workspaces: WorkspaceInfo[] } |
	{ type: 'showing-desktop-changed'; showing: boolean };
export interface WindowList {
	/** Process-owned WM picker; positive PID, zero on cancellation, negative guest errno. */
	pickWindow?(signal?:AbortSignal):Promise<number>;
	list(): readonly WindowInfo[];
	subscribe(callback: (event: WindowEvent) => void): Unsubscribe;
	activate(id: string): Promise<void>;
	minimize(id: string): Promise<void>;
	unminimize(id: string): Promise<void>;
	maximize(id: string): Promise<void>;
	unmaximize(id: string): Promise<void>;
	fullscreen?(id: string): Promise<void>;
	unfullscreen(id: string): Promise<void>;
	close(id: string): Promise<void>;
	moveToWorkspace(id: string, workspace: number, x?: number, y?: number): Promise<void>;
	activateWorkspace(workspace: number): Promise<void>;
	getWorkspace(): number;
	listWorkspaces(): WorkspaceInfo[];
	getShowingDesktop(): boolean;
	showDesktop(show: boolean): Promise<void>;
}
export interface NotificationRequest {
	appName: string; replacesId: number; appIcon: string; summary: string; body: string;
	actions: string[]; hints: Record<string, unknown>; expireTimeout: number;
}
export type NotificationEvent = { type: 'notify'; id: number; request: NotificationRequest } |
	{ type: 'closed'; id: number; reason: number } | { type: 'action'; id: number; action: string };
export interface Notifications {
	notify(request: NotificationRequest): Promise<number>;
	close(id: number): Promise<void>;
	subscribe(callback: (event: NotificationEvent) => void): Unsubscribe;
}
export interface StatusIcon {
	id: string; service: string; path: string; title: string; status: string;
	iconName?: string; iconUrl?: string; attentionIconName?: string; tooltip?: string;
	menuPath?: string; itemIsMenu?: boolean;
}
export interface StatusIcons {
	list(): StatusIcon[];
	subscribe(callback: (icons: StatusIcon[]) => void): Unsubscribe;
	activate(id: string, x: number, y: number): Promise<void>;
	secondaryActivate(id: string, x: number, y: number): Promise<void>;
	contextMenu(id: string, x: number, y: number): Promise<void>;
	scroll(id: string, delta: number, orientation: 'horizontal' | 'vertical'): Promise<void>;
}
export interface ProcessInfo {
	pid: number; ppid: number; name: string; argv: string[]; state: string; threads: number;
	cpuTime: number; rss: number; runtime?: 'js'|'wasm';
}
export interface ProcessSample {
	processes: ProcessInfo[]; cpuTotal: number; cpuIdle: number; memoryTotal: number; memoryFree: number; timestamp: number;
}
export interface Processes {
	list(): Promise<ProcessInfo[]>;
	sample(): Promise<ProcessSample>;
	signal(pid: number, signal: number): Promise<void>;
	setPriority(pid: number, nice: number): Promise<void>;
}

export type SessionAction = 'lock' | 'logout' | 'shutdown' | 'restart' | 'suspend' | 'hibernate' | 'switch-user';
export interface SessionActions {
	capabilities(): Promise<Record<SessionAction, boolean>>;
	invoke(action: SessionAction): Promise<void>;
}

export interface AppInfoService {
	defaultForType(mime: string, mustSupportUris?: boolean): Promise<AppInfo | null>;
	allForType(mime: string): Promise<AppInfo[]>;
	queryDefaultHandler(uri: string): Promise<AppInfo | null>;
	defaultForUri?(uri: string, mime?: string | null, mustSupportUris?: boolean): Promise<AppInfo | null>;
	recommendedForUri?(uri: string, mime?: string | null): Promise<AppInfo[]>;
	launchAppInfo(app: AppInfo, uris: readonly string[]): Promise<boolean>;
	getAll?(): Promise<AppInfo[]>;
	setAsDefaultForType?(app: AppInfo, mime: string): Promise<void>;
	setAsLastUsedForType?(app: AppInfo, mime: string): Promise<void>;
	removeSupportsType?(app: AppInfo, mime: string): Promise<void>;
	canRemoveSupportsType?(app: AppInfo): boolean;
	canDelete?(app: AppInfo): boolean;
	delete?(app: AppInfo): Promise<boolean>;
}
