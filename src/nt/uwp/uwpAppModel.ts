// UWP AppModel Runtime Classes for vibeDOS.
// Implements:
//   - Windows.ApplicationModel.Core.CoreApplication
//   - Windows.ApplicationModel.Package
//   - Windows.Storage.ApplicationData (LocalFolder, RoamingFolder, TemporaryFolder, LocalSettings)
//   - Windows.UI.Core.CoreWindow & CoreDispatcher
//   - Windows.UI.ViewManagement.ApplicationView & UISettings
//   - Windows.System.Profile.AnalyticsInfo
//   - Windows.Globalization.ApplicationLanguages & NumberFormatting
// Also registers WinRT activation factories and COM vtables in WinRtRuntime.

import type { NtKernel } from '../ntoskrnl';
import { RegValueType } from '../types';
import {
	E_POINTER,
	S_OK,
	TrustLevel,
	type WinRtRuntime,
} from './winrtCore';

// ============================================================================
// Common WinRT Event & Geometry Types
// ============================================================================

export type EventRegistrationToken = number;

export class WinRtEvent<TArgs> {
	private nextToken = 1;
	private readonly listeners = new Map<EventRegistrationToken, (args: TArgs) => void>();

	add(handler: (args: TArgs) => void): EventRegistrationToken {
		const token = this.nextToken++;
		this.listeners.set(token, handler);
		return token;
	}

	remove(token: EventRegistrationToken): void {
		this.listeners.delete(token);
	}

	emit(args: TArgs): void {
		for (const handler of Array.from(this.listeners.values())) {
			handler(args);
		}
	}

	get listenerCount(): number {
		return this.listeners.size;
	}
}

export interface Rect {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface Size {
	width: number;
	height: number;
}

export interface Point {
	x: number;
	y: number;
}

export interface WinRtColor {
	a: number;
	r: number;
	g: number;
	b: number;
}

export function colorToCss(c: WinRtColor): string {
	const alpha = +(c.a / 255).toFixed(4);
	return `rgba(${c.r}, ${c.g}, ${c.b}, ${alpha})`;
}

// ============================================================================
// Windows.ApplicationModel.Package
// ============================================================================

export interface PackageVersion {
	major: number;
	minor: number;
	build: number;
	revision: number;
}

export interface PackageId {
	name: string;
	familyName: string;
	fullName: string;
	publisher: string;
	publisherId: string;
	architecture: 'x86' | 'x64' | 'arm64' | 'neutral';
	version: PackageVersion;
}

export interface PackageConfig {
	name?: string;
	displayName?: string;
	publisher?: string;
	publisherDisplayName?: string;
	publisherId?: string;
	architecture?: 'x86' | 'x64' | 'arm64' | 'neutral';
	version?: PackageVersion;
	installedPath?: string;
}

export class StorageFolder {
	readonly name: string;
	readonly path: string;
	private readonly kernel?: NtKernel;
	private readonly memFiles = new Map<string, string>();
	private readonly memFolders = new Map<string, StorageFolder>();

	constructor(path: string, kernel?: NtKernel) {
		this.path = path;
		const parts = path.replace(/\\/g, '/').replace(/\/+$/, '').split('/');
		this.name = parts[parts.length - 1] || path;
		this.kernel = kernel;
	}

	private childWinPath(relativeName: string): string {
		const sep = this.path.endsWith('\\') ? '' : '\\';
		return `${this.path}${sep}${relativeName.replace(/\//g, '\\')}`;
	}

	async writeTextAsync(fileName: string, content: string): Promise<string> {
		const fullPath = this.childWinPath(fileName);
		this.memFiles.set(fileName.toLowerCase(), content);
		if (this.kernel) {
			try {
				const posix = this.kernel.objectManager.windowsToPosix(fullPath);
				const dir = posix.slice(0, posix.lastIndexOf('/'));
				if (dir && !(await this.kernel.fs.exists(dir))) {
					await this.kernel.fs.mkdir(dir);
				}
				await this.kernel.fs.writeFile(posix, content);
			} catch {
				// Keep in-memory copy even if VFS is read-only or uninitialized.
			}
		}
		return fullPath;
	}

	async readTextAsync(fileName: string): Promise<string | null> {
		const key = fileName.toLowerCase();
		if (this.kernel) {
			try {
				const fullPath = this.childWinPath(fileName);
				const posix = this.kernel.objectManager.windowsToPosix(fullPath);
				if (await this.kernel.fs.exists(posix)) {
					const data = await this.kernel.fs.readFile(posix);
					const text = typeof data === 'string' ? data : new TextDecoder().decode(data);
					this.memFiles.set(key, text);
					return text;
				}
			} catch {
				// Fall back to in-memory store.
			}
		}
		return this.memFiles.get(key) ?? null;
	}

	async createFolderAsync(folderName: string): Promise<StorageFolder> {
		const key = folderName.toLowerCase();
		const existing = this.memFolders.get(key);
		if (existing) return existing;
		const fullPath = this.childWinPath(folderName);
		if (this.kernel) {
			try {
				const posix = this.kernel.objectManager.windowsToPosix(fullPath);
				if (!(await this.kernel.fs.exists(posix))) {
					await this.kernel.fs.mkdir(posix);
				}
			} catch {
				// Ignore VFS error and keep folder object valid.
			}
		}
		const child = new StorageFolder(fullPath, this.kernel);
		this.memFolders.set(key, child);
		return child;
	}

	listFiles(): string[] {
		return Array.from(this.memFiles.keys());
	}
}

export class UwpPackage {
	readonly id: PackageId;
	readonly displayName: string;
	readonly publisherDisplayName: string;
	readonly installedLocation: StorageFolder;
	readonly isFramework = false;
	readonly isBundle = false;

	constructor(config: PackageConfig = {}, kernel?: NtKernel) {
		const name = config.name ?? 'Microsoft.WindowsCalculator';
		const publisherId = config.publisherId ?? '8wekyb3d8bbwe';
		const arch = config.architecture ?? 'x64';
		const version: PackageVersion = config.version ?? { major: 10, minor: 2103, build: 8, revision: 0 };
		const verStr = `${version.major}.${version.minor}.${version.build}.${version.revision}`;
		const familyName = `${name}_${publisherId}`;
		const fullName = `${name}_${verStr}_${arch}__${publisherId}`;

		this.id = {
			name,
			familyName,
			fullName,
			publisher: config.publisher ?? 'CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US',
			publisherId,
			architecture: arch,
			version,
		};
		this.displayName = config.displayName ?? 'Calculator';
		this.publisherDisplayName = config.publisherDisplayName ?? 'Microsoft Corporation';
		const installedPath = config.installedPath ?? `C:\\Program Files\\WindowsApps\\${fullName}`;
		this.installedLocation = new StorageFolder(installedPath, kernel);
	}

	get applicationUserModelId(): string {
		return `${this.id.familyName}!App`;
	}
}

// ============================================================================
// Windows.Storage.ApplicationData
// ============================================================================

export class ApplicationDataContainer {
	readonly name: string;
	private readonly valuesMap = new Map<string, string | number | boolean>();
	private readonly containersMap = new Map<string, ApplicationDataContainer>();
	private readonly kernel?: NtKernel;
	private readonly regKeyPath: string;

	constructor(name: string, regKeyPath: string, kernel?: NtKernel) {
		this.name = name;
		this.regKeyPath = regKeyPath;
		this.kernel = kernel;
		this.hydrateFromRegistry();
	}

	private hydrateFromRegistry(): void {
		if (!this.kernel) return;
		try {
			const keys = this.kernel.registry.enumValues(this.regKeyPath) ?? [];
			for (const entry of keys) {
				if (entry.value.type === RegValueType.REG_SZ || entry.value.type === RegValueType.REG_EXPAND_SZ) {
					this.valuesMap.set(entry.name, String(entry.value.data));
				} else if (entry.value.type === RegValueType.REG_DWORD) {
					this.valuesMap.set(entry.name, Number(entry.value.data));
				}
			}
		} catch {
			// Registry key may not exist yet.
		}
	}

	get values(): ReadonlyMap<string, string | number | boolean> {
		return this.valuesMap;
	}

	get containers(): ReadonlyMap<string, ApplicationDataContainer> {
		return this.containersMap;
	}

	getValue(key: string): string | number | boolean | undefined {
		return this.valuesMap.get(key);
	}

	setValue(key: string, value: string | number | boolean): void {
		this.valuesMap.set(key, value);
		if (this.kernel) {
			try {
				if (typeof value === 'number') {
					this.kernel.registry.setValue(this.regKeyPath, key, {
						type: RegValueType.REG_DWORD,
						data: value | 0,
					});
				} else if (typeof value === 'boolean') {
					this.kernel.registry.setValue(this.regKeyPath, key, {
						type: RegValueType.REG_DWORD,
						data: value ? 1 : 0,
					});
				} else {
					this.kernel.registry.setValue(this.regKeyPath, key, {
						type: RegValueType.REG_SZ,
						data: value,
					});
				}
			} catch {
				// Keep in-memory value even if registry write fails.
			}
		}
	}

	removeValue(key: string): boolean {
		const existed = this.valuesMap.delete(key);
		if (this.kernel) {
			try {
				this.kernel.registry.deleteValue(this.regKeyPath, key);
			} catch {
				// Ignore missing registry entry.
			}
		}
		return existed;
	}

	createContainer(name: string): ApplicationDataContainer {
		const existing = this.containersMap.get(name);
		if (existing) return existing;
		const child = new ApplicationDataContainer(name, `${this.regKeyPath}\\${name}`, this.kernel);
		this.containersMap.set(name, child);
		return child;
	}

	deleteContainer(name: string): boolean {
		return this.containersMap.delete(name);
	}

	clear(): void {
		this.valuesMap.clear();
		this.containersMap.clear();
	}
}

export class ApplicationData {
	readonly localFolder: StorageFolder;
	readonly roamingFolder: StorageFolder;
	readonly temporaryFolder: StorageFolder;
	readonly localCacheFolder: StorageFolder;
	readonly localSettings: ApplicationDataContainer;
	readonly roamingSettings: ApplicationDataContainer;
	version = 0;

	constructor(pkg: UwpPackage, kernel?: NtKernel) {
		const base = `C:\\Users\\User\\AppData\\Local\\Packages\\${pkg.id.familyName}`;
		const regBase = `HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\SystemAppData\\${pkg.id.familyName}`;
		this.localFolder = new StorageFolder(`${base}\\LocalState`, kernel);
		this.roamingFolder = new StorageFolder(`${base}\\RoamingState`, kernel);
		this.temporaryFolder = new StorageFolder(`${base}\\TempState`, kernel);
		this.localCacheFolder = new StorageFolder(`${base}\\LocalCache`, kernel);
		this.localSettings = new ApplicationDataContainer('LocalSettings', `${regBase}\\LocalSettings`, kernel);
		this.roamingSettings = new ApplicationDataContainer('RoamingSettings', `${regBase}\\RoamingSettings`, kernel);
	}

	async clearAsync(): Promise<void> {
		this.localSettings.clear();
		this.roamingSettings.clear();
	}
}

// ============================================================================
// Windows.UI.Core.CoreWindow & CoreDispatcher
// ============================================================================

export const CoreProcessEventsOption = {
	ProcessOneAndAllPending: 0,
	ProcessOneIfPresent: 1,
	ProcessUntilQuit: 2,
	ProcessAllIfPresent: 3,
} as const;
export type CoreProcessEventsOption = (typeof CoreProcessEventsOption)[keyof typeof CoreProcessEventsOption];

export const CoreDispatcherPriority = {
	Idle: -2,
	Low: -1,
	Normal: 0,
	High: 1,
} as const;
export type CoreDispatcherPriority = (typeof CoreDispatcherPriority)[keyof typeof CoreDispatcherPriority];

export interface KeyEventArgs {
	virtualKey: number;
	key: string;
	handled: boolean;
}

export interface PointerEventArgs {
	pointerId: number;
	position: Point;
	isLeftButtonPressed: boolean;
	isRightButtonPressed: boolean;
	handled: boolean;
}

export interface WindowSizeChangedEventArgs {
	size: Size;
	handled: boolean;
}

export interface CoreWindowEventArgs {
	handled: boolean;
}

export class CoreDispatcher {
	readonly hasThreadAccess = true;
	private readonly queue: Array<{ priority: CoreDispatcherPriority; fn: () => void }> = [];
	private stopRequested = false;

	runAsync(priority: CoreDispatcherPriority, callback: () => void): Promise<void> {
		return new Promise<void>((resolve) => {
			this.queue.push({
				priority,
				fn: () => {
					callback();
					resolve();
				},
			});
			this.queue.sort((a, b) => b.priority - a.priority);
		});
	}

	runIdleAsync(callback: () => void): Promise<void> {
		return this.runAsync(CoreDispatcherPriority.Idle, callback);
	}

	processEvents(option: CoreProcessEventsOption = CoreProcessEventsOption.ProcessAllIfPresent): number {
		this.stopRequested = false;
		let processed = 0;
		if (option === CoreProcessEventsOption.ProcessOneIfPresent) {
			const item = this.queue.shift();
			if (item) {
				item.fn();
				processed++;
			}
			return processed;
		}
		while (this.queue.length > 0 && !this.stopRequested) {
			const item = this.queue.shift()!;
			item.fn();
			processed++;
			if (option === CoreProcessEventsOption.ProcessOneAndAllPending && this.queue.length === 0) {
				break;
			}
		}
		return processed;
	}

	stopProcessEvents(): void {
		this.stopRequested = true;
	}

	get pendingCount(): number {
		return this.queue.length;
	}
}

export class CoreWindow {
	bounds: Rect;
	visible = false;
	isInputEnabled = true;
	pointerPosition: Point = { x: 0, y: 0 };
	readonly dispatcher = new CoreDispatcher();

	readonly keyDown = new WinRtEvent<KeyEventArgs>();
	readonly keyUp = new WinRtEvent<KeyEventArgs>();
	readonly pointerPressed = new WinRtEvent<PointerEventArgs>();
	readonly pointerMoved = new WinRtEvent<PointerEventArgs>();
	readonly pointerReleased = new WinRtEvent<PointerEventArgs>();
	readonly sizeChanged = new WinRtEvent<WindowSizeChangedEventArgs>();
	readonly activated = new WinRtEvent<CoreWindowEventArgs>();
	readonly closed = new WinRtEvent<CoreWindowEventArgs>();

	private closedFlag = false;

	constructor(bounds: Rect = { x: 0, y: 0, width: 320, height: 500 }) {
		this.bounds = { ...bounds };
	}

	get isClosed(): boolean {
		return this.closedFlag;
	}

	activate(): void {
		this.visible = true;
		this.activated.emit({ handled: false });
	}

	close(): void {
		if (this.closedFlag) return;
		this.closedFlag = true;
		this.visible = false;
		this.dispatcher.stopProcessEvents();
		this.closed.emit({ handled: false });
	}

	resize(width: number, height: number): void {
		this.bounds = { ...this.bounds, width, height };
		this.sizeChanged.emit({ size: { width, height }, handled: false });
	}

	dispatchKeyDown(virtualKey: number, key = ''): KeyEventArgs {
		const args: KeyEventArgs = { virtualKey, key, handled: false };
		this.keyDown.emit(args);
		return args;
	}

	dispatchKeyUp(virtualKey: number, key = ''): KeyEventArgs {
		const args: KeyEventArgs = { virtualKey, key, handled: false };
		this.keyUp.emit(args);
		return args;
	}

	dispatchPointerPressed(x: number, y: number, pointerId = 1): PointerEventArgs {
		this.pointerPosition = { x, y };
		const args: PointerEventArgs = {
			pointerId,
			position: { x, y },
			isLeftButtonPressed: true,
			isRightButtonPressed: false,
			handled: false,
		};
		this.pointerPressed.emit(args);
		return args;
	}

	dispatchPointerMoved(x: number, y: number, pointerId = 1): PointerEventArgs {
		this.pointerPosition = { x, y };
		const args: PointerEventArgs = {
			pointerId,
			position: { x, y },
			isLeftButtonPressed: false,
			isRightButtonPressed: false,
			handled: false,
		};
		this.pointerMoved.emit(args);
		return args;
	}

	dispatchPointerReleased(x: number, y: number, pointerId = 1): PointerEventArgs {
		this.pointerPosition = { x, y };
		const args: PointerEventArgs = {
			pointerId,
			position: { x, y },
			isLeftButtonPressed: false,
			isRightButtonPressed: false,
			handled: false,
		};
		this.pointerReleased.emit(args);
		return args;
	}
}

// ============================================================================
// Windows.ApplicationModel.Core.CoreApplication
// ============================================================================

export interface CoreApplicationView {
	readonly coreWindow: CoreWindow;
	readonly dispatcher: CoreDispatcher;
	readonly isMain: boolean;
	readonly isHosted: boolean;
}

export interface SuspendingEventArgs {
	deadlineMs: number;
}

export interface EnteredBackgroundEventArgs {
	timestampMs: number;
}

export interface LeavingBackgroundEventArgs {
	timestampMs: number;
}

export interface IFrameworkViewSource {
	createView(): {
		initialize?(view: CoreApplicationView): void;
		setWindow?(window: CoreWindow): void;
		load?(entryPoint: string): void;
		run?(): void;
		uninitialize?(): void;
	};
}

export class CoreApplication {
	readonly id: string;
	readonly mainView: CoreApplicationView;
	readonly views: CoreApplicationView[];
	readonly properties = new Map<string, unknown>();

	readonly suspending = new WinRtEvent<SuspendingEventArgs>();
	readonly resuming = new WinRtEvent<void>();
	readonly enteredBackground = new WinRtEvent<EnteredBackgroundEventArgs>();
	readonly leavingBackground = new WinRtEvent<LeavingBackgroundEventArgs>();

	private running = false;

	constructor(coreWindow: CoreWindow, id = 'App') {
		this.id = id;
		this.mainView = {
			coreWindow,
			dispatcher: coreWindow.dispatcher,
			isMain: true,
			isHosted: false,
		};
		this.views = [this.mainView];
	}

	get isRunning(): boolean {
		return this.running;
	}

	run(viewSource?: IFrameworkViewSource): void {
		this.running = true;
		if (viewSource) {
			const view = viewSource.createView();
			view.initialize?.(this.mainView);
			view.setWindow?.(this.mainView.coreWindow);
			view.load?.(this.id);
			view.run?.();
		} else {
			this.mainView.coreWindow.activate();
			this.mainView.dispatcher.processEvents(CoreProcessEventsOption.ProcessAllIfPresent);
		}
	}

	exit(): void {
		this.running = false;
		this.mainView.coreWindow.close();
	}

	triggerSuspend(): void {
		this.suspending.emit({ deadlineMs: Date.now() + 5000 });
		this.enteredBackground.emit({ timestampMs: Date.now() });
	}

	triggerResume(): void {
		this.leavingBackground.emit({ timestampMs: Date.now() });
		this.resuming.emit(undefined);
	}
}

// ============================================================================
// Windows.UI.ViewManagement.ApplicationView & UISettings
// ============================================================================

export const UIColorType = {
	Background: 0,
	Foreground: 1,
	AccentDark3: 2,
	AccentDark2: 3,
	AccentDark1: 4,
	Accent: 5,
	AccentLight1: 6,
	AccentLight2: 7,
	AccentLight3: 8,
} as const;
export type UIColorType = (typeof UIColorType)[keyof typeof UIColorType];

export type AppThemeMode = 'dark' | 'light';

export class UISettings {
	theme: AppThemeMode = 'dark';
	animationsEnabled = true;
	textScaleFactor = 1.0;
	readonly colorValuesChanged = new WinRtEvent<void>();

	setTheme(theme: AppThemeMode): void {
		if (this.theme === theme) return;
		this.theme = theme;
		this.colorValuesChanged.emit(undefined);
	}

	getColorValue(desiredColor: UIColorType): WinRtColor {
		const dark = this.theme === 'dark';
		switch (desiredColor) {
			case UIColorType.Background:
				return dark ? { a: 255, r: 32, g: 32, b: 32 } : { a: 255, r: 243, g: 243, b: 243 };
			case UIColorType.Foreground:
				return dark ? { a: 255, r: 255, g: 255, b: 255 } : { a: 255, r: 27, g: 27, b: 27 };
			case UIColorType.AccentDark3:
				return { a: 255, r: 0, g: 57, b: 102 };
			case UIColorType.AccentDark2:
				return { a: 255, r: 0, g: 78, b: 140 };
			case UIColorType.AccentDark1:
				return { a: 255, r: 0, g: 99, b: 177 };
			case UIColorType.Accent:
				// Windows 11 Mica/Fluent default accent blue (#0078D4)
				return { a: 255, r: 0, g: 120, b: 212 };
			case UIColorType.AccentLight1:
				return { a: 255, r: 66, g: 156, b: 227 };
			case UIColorType.AccentLight2:
				return { a: 255, r: 96, g: 205, b: 255 };
			case UIColorType.AccentLight3:
				return { a: 255, r: 153, g: 235, b: 255 };
		}
	}
}

export class ApplicationView {
	static preferredLaunchViewSize: Size = { width: 320, height: 500 };

	readonly id = 1;
	title = '';
	preferredMinSize: Size = { width: 320, height: 500 };
	isFullScreenMode = false;
	private readonly coreWindow: CoreWindow;

	constructor(coreWindow: CoreWindow, title = '') {
		this.coreWindow = coreWindow;
		this.title = title;
	}

	get visibleBounds(): Rect {
		return { ...this.coreWindow.bounds };
	}

	setPreferredMinSize(minSize: Size): void {
		this.preferredMinSize = {
			width: Math.max(192, minSize.width),
			height: Math.max(48, minSize.height),
		};
	}

	tryResizeView(size: Size): boolean {
		const w = Math.max(this.preferredMinSize.width, size.width);
		const h = Math.max(this.preferredMinSize.height, size.height);
		this.coreWindow.resize(w, h);
		return true;
	}

	tryEnterFullScreenMode(): boolean {
		this.isFullScreenMode = true;
		return true;
	}

	exitFullScreenMode(): void {
		this.isFullScreenMode = false;
	}
}

// ============================================================================
// Windows.System.Profile.AnalyticsInfo
// ============================================================================

export interface AnalyticsVersionInfo {
	readonly deviceFamily: string;
	readonly deviceFamilyVersion: string;
}

// Encodes Windows 11 22H2 (10.0.22621.0) into the 64-bit WinRT DeviceFamilyVersion integer.
export const WIN11_DEVICE_FAMILY_VERSION = (
	(10n << 48n) |
	(0n << 32n) |
	(22621n << 16n) |
	0n
).toString();

export class AnalyticsInfo {
	readonly versionInfo: AnalyticsVersionInfo = {
		deviceFamily: 'Windows.Desktop',
		deviceFamilyVersion: WIN11_DEVICE_FAMILY_VERSION,
	};
	readonly deviceForm = 'Desktop';
}

// ============================================================================
// Windows.Globalization.ApplicationLanguages & NumberFormatting
// ============================================================================

export class ApplicationLanguages {
	readonly languages: string[] = ['en-US'];
	readonly manifestLanguages: string[] = ['en-US'];
	primaryLanguageOverride = '';
}

export class DecimalFormatter {
	integerDigits = 1;
	fractionDigits = 2;
	isGrouped = true;
	isDecimalPointAlwaysDisplayed = false;
	readonly languages: string[];

	constructor(languages: string[] = ['en-US']) {
		this.languages = [...languages];
	}

	formatInt(value: number): string {
		const n = Math.trunc(value);
		return new Intl.NumberFormat(this.languages[0] || 'en-US', {
			useGrouping: this.isGrouped,
			minimumIntegerDigits: Math.max(1, this.integerDigits),
			maximumFractionDigits: 0,
		}).format(n);
	}

	formatDouble(value: number): string {
		const formatted = new Intl.NumberFormat(this.languages[0] || 'en-US', {
			useGrouping: this.isGrouped,
			minimumIntegerDigits: Math.max(1, this.integerDigits),
			minimumFractionDigits: this.fractionDigits,
			maximumFractionDigits: Math.max(this.fractionDigits, 12),
		}).format(value);
		if (this.isDecimalPointAlwaysDisplayed && !formatted.includes('.')) {
			return `${formatted}.`;
		}
		return formatted;
	}

	parseDouble(text: string): number | null {
		const cleaned = text.replace(/,/g, '').trim();
		if (!cleaned) return null;
		const val = Number(cleaned);
		return Number.isFinite(val) ? val : null;
	}

	parseInt(text: string): number | null {
		const val = this.parseDouble(text);
		return val === null ? null : Math.trunc(val);
	}
}

export class PercentFormatter {
	fractionDigits = 0;
	isGrouped = true;
	readonly languages: string[];

	constructor(languages: string[] = ['en-US']) {
		this.languages = [...languages];
	}

	formatDouble(value: number): string {
		return new Intl.NumberFormat(this.languages[0] || 'en-US', {
			style: 'percent',
			useGrouping: this.isGrouped,
			minimumFractionDigits: this.fractionDigits,
			maximumFractionDigits: this.fractionDigits,
		}).format(value);
	}
}

export class CurrencyFormatter {
	readonly currency: string;
	fractionDigits = 2;
	isGrouped = true;
	readonly languages: string[];

	constructor(currency = 'USD', languages: string[] = ['en-US']) {
		this.currency = currency;
		this.languages = [...languages];
	}

	formatDouble(value: number): string {
		return new Intl.NumberFormat(this.languages[0] || 'en-US', {
			style: 'currency',
			currency: this.currency,
			useGrouping: this.isGrouped,
			minimumFractionDigits: this.fractionDigits,
			maximumFractionDigits: this.fractionDigits,
		}).format(value);
	}
}

// ============================================================================
// Aggregate UWP AppModel Container & WinRT Class Registration
// ============================================================================

export class UwpAppModel {
	readonly package: UwpPackage;
	readonly applicationData: ApplicationData;
	readonly coreWindow: CoreWindow;
	readonly coreApplication: CoreApplication;
	readonly applicationView: ApplicationView;
	readonly uiSettings: UISettings;
	readonly analyticsInfo: AnalyticsInfo;
	readonly applicationLanguages: ApplicationLanguages;

	constructor(options: { package?: PackageConfig; kernel?: NtKernel } = {}) {
		this.package = new UwpPackage(options.package, options.kernel);
		this.applicationData = new ApplicationData(this.package, options.kernel);
		this.coreWindow = new CoreWindow();
		this.coreApplication = new CoreApplication(this.coreWindow, 'App');
		this.applicationView = new ApplicationView(this.coreWindow, this.package.displayName);
		this.uiSettings = new UISettings();
		this.analyticsInfo = new AnalyticsInfo();
		this.applicationLanguages = new ApplicationLanguages();
	}
}

// Well-known WinRT interface IIDs for AppModel classes
export const IID_ICoreApplication = '0AACF7A4-5E1D-49DF-8034-FB6A68BC5ED1';
export const IID_IPackageStatics = '4E534BDF-2960-4878-97A4-9624DEB72F2D';
export const IID_IApplicationDataStatics = '5612147B-E843-45E3-94D8-06169E3C8E17';
export const IID_ICoreWindowStatic = '4D239005-3C2A-41B1-9022-536BB9CF93B1';
export const IID_IApplicationViewStatics2 = 'AF338AE5-CF64-423C-85E5-F3E72448FB23';
export const IID_IUISettings = '85361600-1C63-4627-BCB1-3A89E0BC9C55';
export const IID_IAnalyticsInfoStatics = '1D5EE066-188D-5BA9-4387-ACAEB0E7E305';
export const IID_IApplicationLanguagesStatics = '75B40847-0A4C-4A92-9565-FD63C95F7AED';

export function registerUwpAppModelClasses(runtime: WinRtRuntime, model: UwpAppModel): void {
	runtime.registerClass({
		className: 'Windows.ApplicationModel.Core.CoreApplication',
		factoryIids: [IID_ICoreApplication],
		trustLevel: TrustLevel.BaseTrust,
		createFactoryPayload: () => model.coreApplication,
		activateInstance: (mem, rt) =>
			rt.com.createInspectable(mem, {
				className: 'Windows.ApplicationModel.Core.CoreApplication',
				iids: [IID_ICoreApplication],
				payload: model.coreApplication,
			}),
	});

	runtime.registerClass({
		className: 'Windows.ApplicationModel.Package',
		factoryIids: [IID_IPackageStatics],
		trustLevel: TrustLevel.BaseTrust,
		createFactoryPayload: () => model.package,
		factoryMethods: [
			{
				name: 'get_Current',
				handler: (_self, cpu, mem, readArg, returnStdcall) => {
					const outPtr = readArg(cpu, 1);
					if (!outPtr) {
						returnStdcall(cpu, E_POINTER, 2);
						return;
					}
					const pkgObj = runtime.com.createInspectable(mem, {
						className: 'Windows.ApplicationModel.Package',
						payload: model.package,
					});
					mem.writeU32(outPtr, pkgObj.addr);
					returnStdcall(cpu, S_OK, 2);
				},
			},
		],
		activateInstance: (mem, rt) =>
			rt.com.createInspectable(mem, {
				className: 'Windows.ApplicationModel.Package',
				payload: model.package,
			}),
	});

	runtime.registerClass({
		className: 'Windows.Storage.ApplicationData',
		factoryIids: [IID_IApplicationDataStatics],
		trustLevel: TrustLevel.BaseTrust,
		createFactoryPayload: () => model.applicationData,
		factoryMethods: [
			{
				name: 'get_Current',
				handler: (_self, cpu, mem, readArg, returnStdcall) => {
					const outPtr = readArg(cpu, 1);
					if (!outPtr) {
						returnStdcall(cpu, E_POINTER, 2);
						return;
					}
					const dataObj = runtime.com.createInspectable(mem, {
						className: 'Windows.Storage.ApplicationData',
						payload: model.applicationData,
					});
					mem.writeU32(outPtr, dataObj.addr);
					returnStdcall(cpu, S_OK, 2);
				},
			},
		],
		activateInstance: (mem, rt) =>
			rt.com.createInspectable(mem, {
				className: 'Windows.Storage.ApplicationData',
				payload: model.applicationData,
			}),
	});

	runtime.registerClass({
		className: 'Windows.UI.Core.CoreWindow',
		factoryIids: [IID_ICoreWindowStatic],
		trustLevel: TrustLevel.BaseTrust,
		createFactoryPayload: () => model.coreWindow,
		factoryMethods: [
			{
				name: 'GetForCurrentThread',
				handler: (_self, cpu, mem, readArg, returnStdcall) => {
					const outPtr = readArg(cpu, 1);
					if (!outPtr) {
						returnStdcall(cpu, E_POINTER, 2);
						return;
					}
					const winObj = runtime.com.createInspectable(mem, {
						className: 'Windows.UI.Core.CoreWindow',
						payload: model.coreWindow,
					});
					mem.writeU32(outPtr, winObj.addr);
					returnStdcall(cpu, S_OK, 2);
				},
			},
		],
		activateInstance: (mem, rt) =>
			rt.com.createInspectable(mem, {
				className: 'Windows.UI.Core.CoreWindow',
				payload: model.coreWindow,
			}),
	});

	runtime.registerClass({
		className: 'Windows.UI.ViewManagement.ApplicationView',
		factoryIids: [IID_IApplicationViewStatics2],
		trustLevel: TrustLevel.BaseTrust,
		createFactoryPayload: () => model.applicationView,
		activateInstance: (mem, rt) =>
			rt.com.createInspectable(mem, {
				className: 'Windows.UI.ViewManagement.ApplicationView',
				payload: model.applicationView,
			}),
	});

	runtime.registerClass({
		className: 'Windows.UI.ViewManagement.UISettings',
		factoryIids: [IID_IUISettings],
		instanceIids: [IID_IUISettings],
		trustLevel: TrustLevel.BaseTrust,
		activateInstance: (mem, rt) =>
			rt.com.createInspectable(mem, {
				className: 'Windows.UI.ViewManagement.UISettings',
				iids: [IID_IUISettings],
				payload: model.uiSettings,
			}),
	});

	runtime.registerClass({
		className: 'Windows.System.Profile.AnalyticsInfo',
		factoryIids: [IID_IAnalyticsInfoStatics],
		trustLevel: TrustLevel.BaseTrust,
		createFactoryPayload: () => model.analyticsInfo,
		activateInstance: (mem, rt) =>
			rt.com.createInspectable(mem, {
				className: 'Windows.System.Profile.AnalyticsInfo',
				payload: model.analyticsInfo,
			}),
	});

	runtime.registerClass({
		className: 'Windows.Globalization.ApplicationLanguages',
		factoryIids: [IID_IApplicationLanguagesStatics],
		trustLevel: TrustLevel.BaseTrust,
		createFactoryPayload: () => model.applicationLanguages,
		activateInstance: (mem, rt) =>
			rt.com.createInspectable(mem, {
				className: 'Windows.Globalization.ApplicationLanguages',
				payload: model.applicationLanguages,
			}),
	});

	runtime.registerClass({
		className: 'Windows.Globalization.NumberFormatting.DecimalFormatter',
		trustLevel: TrustLevel.BaseTrust,
		activateInstance: (mem, rt) =>
			rt.com.createInspectable(mem, {
				className: 'Windows.Globalization.NumberFormatting.DecimalFormatter',
				payload: new DecimalFormatter(model.applicationLanguages.languages),
			}),
	});

	runtime.registerClass({
		className: 'Windows.Globalization.NumberFormatting.PercentFormatter',
		trustLevel: TrustLevel.BaseTrust,
		activateInstance: (mem, rt) =>
			rt.com.createInspectable(mem, {
				className: 'Windows.Globalization.NumberFormatting.PercentFormatter',
				payload: new PercentFormatter(model.applicationLanguages.languages),
			}),
	});

	runtime.registerClass({
		className: 'Windows.Globalization.NumberFormatting.CurrencyFormatter',
		trustLevel: TrustLevel.BaseTrust,
		activateInstance: (mem, rt) =>
			rt.com.createInspectable(mem, {
				className: 'Windows.Globalization.NumberFormatting.CurrencyFormatter',
				payload: new CurrencyFormatter('USD', model.applicationLanguages.languages),
			}),
	});
}
