#!/usr/bin/env node
/**
 * Deterministic JSON and XML replay generator for all 11 Windows editions
 * supported by vibeOS (win31 through win11).
 *
 * Writes per-edition replay files into /home/dev/.cache/vibeos-replays/<edition>/
 * and writes a lightweight manifest to replays/index.json so the repository
 * stays well under Cloudflare Pages' 20,000-file limit.
 *
 * Usage:
 *   node tooling/generate-windows-replays.mjs --all
 *   node tooling/generate-windows-replays.mjs --edition winxp
 *   node tooling/generate-windows-replays.mjs --edition win7 --out-dir /tmp/replays --no-index
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_OUT_DIR = process.env.VIBEOS_REPLAY_CACHE_DIR || '/home/dev/.cache/vibeos-replays';
const DEFAULT_INDEX_PATH = path.join(REPO_ROOT, 'replays', 'index.json');
const REPLAY_SCHEMA_VERSION = '1.0.0';
const VIEWPORT = Object.freeze({ width: 1280, height: 720, dpi: 96 });

export const EDITIONS = Object.freeze([
	{
		id: 'win31',
		name: 'Windows 3.11',
		family: 'win16',
		version: '3.11.300',
		build: 300,
		arch: 'x86-16',
		kernelImage: 'krnl386.exe',
		shellImage: 'progman.exe',
		systemRoot: 'C:\\WINDOWS',
		userProfile: 'C:\\WINDOWS',
		themeName: 'win31-classic',
		msstyles: null,
		dwmEnabled: false,
		uxthemeEnabled: false,
		aeroSnapNative: false,
		glassBlurRadius: 0,
		taskbarHeight: 28,
		titlebarHeight: 20,
		fontFamily: 'MS Sans Serif',
		fontSizePt: 8,
		startLabel: 'Program Manager',
		computerLabel: 'My Computer',
		documentsLabel: 'Documents',
		controlPanelName: 'Control Panel',
		settingsApp: 'control.exe',
		browser: { name: 'Internet Explorer 5', exe: 'iexplore.exe', version: '5.0.2919.6307', windowClass: 'IEFrame' },
		cmdExe: 'command.com',
		paintExe: 'pbrush.exe',
		wordpadExe: 'write.exe',
		accentColor: '#000080',
		desktopColor: '#008080',
	},
	{
		id: 'win95',
		name: 'Windows 95',
		family: 'win9x',
		version: '4.00.950',
		build: 950,
		arch: 'x86',
		kernelImage: 'vmm32.vxd',
		shellImage: 'explorer.exe',
		systemRoot: 'C:\\WINDOWS',
		userProfile: 'C:\\WINDOWS\\Profiles\\user',
		themeName: 'win95-classic',
		msstyles: null,
		dwmEnabled: false,
		uxthemeEnabled: false,
		aeroSnapNative: false,
		glassBlurRadius: 0,
		taskbarHeight: 28,
		titlebarHeight: 18,
		fontFamily: 'MS Sans Serif',
		fontSizePt: 8,
		startLabel: 'Start',
		computerLabel: 'My Computer',
		documentsLabel: 'My Documents',
		controlPanelName: 'Control Panel',
		settingsApp: 'control.exe',
		browser: { name: 'Internet Explorer 5', exe: 'iexplore.exe', version: '5.00.2614.3500', windowClass: 'IEFrame' },
		cmdExe: 'command.com',
		paintExe: 'mspaint.exe',
		wordpadExe: 'wordpad.exe',
		accentColor: '#000080',
		desktopColor: '#008080',
	},
	{
		id: 'win98',
		name: 'Windows 98 SE',
		family: 'win9x',
		version: '4.10.2222',
		build: 2222,
		arch: 'x86',
		kernelImage: 'vmm32.vxd',
		shellImage: 'explorer.exe',
		systemRoot: 'C:\\WINDOWS',
		userProfile: 'C:\\WINDOWS\\Profiles\\user',
		themeName: 'win98-classic',
		msstyles: null,
		dwmEnabled: false,
		uxthemeEnabled: false,
		aeroSnapNative: false,
		glassBlurRadius: 0,
		taskbarHeight: 28,
		titlebarHeight: 18,
		fontFamily: 'MS Sans Serif',
		fontSizePt: 8,
		startLabel: 'Start',
		computerLabel: 'My Computer',
		documentsLabel: 'My Documents',
		controlPanelName: 'Control Panel',
		settingsApp: 'control.exe',
		browser: { name: 'Internet Explorer 5.5', exe: 'iexplore.exe', version: '5.50.4807.2300', windowClass: 'IEFrame' },
		cmdExe: 'command.com',
		paintExe: 'mspaint.exe',
		wordpadExe: 'wordpad.exe',
		accentColor: '#000080',
		desktopColor: '#008080',
	},
	{
		id: 'winme',
		name: 'Windows Me',
		family: 'win9x',
		version: '4.90.3000',
		build: 3000,
		arch: 'x86',
		kernelImage: 'vmm32.vxd',
		shellImage: 'explorer.exe',
		systemRoot: 'C:\\WINDOWS',
		userProfile: 'C:\\WINDOWS\\Profiles\\user',
		themeName: 'winme-classic',
		msstyles: null,
		dwmEnabled: false,
		uxthemeEnabled: false,
		aeroSnapNative: false,
		glassBlurRadius: 0,
		taskbarHeight: 28,
		titlebarHeight: 18,
		fontFamily: 'Tahoma',
		fontSizePt: 8,
		startLabel: 'Start',
		computerLabel: 'My Computer',
		documentsLabel: 'My Documents',
		controlPanelName: 'Control Panel',
		settingsApp: 'control.exe',
		browser: { name: 'Internet Explorer 5.5', exe: 'iexplore.exe', version: '5.50.4134.100', windowClass: 'IEFrame' },
		cmdExe: 'command.com',
		paintExe: 'mspaint.exe',
		wordpadExe: 'wordpad.exe',
		accentColor: '#0a246a',
		desktopColor: '#3a6ea5',
	},
	{
		id: 'winnt4',
		name: 'Windows NT 4.0',
		family: 'nt4',
		version: '4.0.1381',
		build: 1381,
		arch: 'x86',
		kernelImage: 'ntoskrnl.exe',
		shellImage: 'explorer.exe',
		systemRoot: 'C:\\WINNT',
		userProfile: 'C:\\WINNT\\Profiles\\user',
		themeName: 'winnt4-classic',
		msstyles: null,
		dwmEnabled: false,
		uxthemeEnabled: false,
		aeroSnapNative: false,
		glassBlurRadius: 0,
		taskbarHeight: 28,
		titlebarHeight: 18,
		fontFamily: 'MS Sans Serif',
		fontSizePt: 8,
		startLabel: 'Start',
		computerLabel: 'My Computer',
		documentsLabel: 'Personal',
		controlPanelName: 'Control Panel',
		settingsApp: 'control.exe',
		browser: { name: 'Internet Explorer 5', exe: 'iexplore.exe', version: '5.00.2920.0000', windowClass: 'IEFrame' },
		cmdExe: 'cmd.exe',
		paintExe: 'mspaint.exe',
		wordpadExe: 'wordpad.exe',
		accentColor: '#000080',
		desktopColor: '#008080',
	},
	{
		id: 'win2k',
		name: 'Windows 2000',
		family: 'nt5',
		version: '5.0.2195',
		build: 2195,
		arch: 'x86',
		kernelImage: 'ntoskrnl.exe',
		shellImage: 'explorer.exe',
		systemRoot: 'C:\\WINNT',
		userProfile: 'C:\\Documents and Settings\\user',
		themeName: 'win2k-classic',
		msstyles: null,
		dwmEnabled: false,
		uxthemeEnabled: false,
		aeroSnapNative: false,
		glassBlurRadius: 0,
		taskbarHeight: 28,
		titlebarHeight: 18,
		fontFamily: 'Tahoma',
		fontSizePt: 8,
		startLabel: 'Start',
		computerLabel: 'My Computer',
		documentsLabel: 'My Documents',
		controlPanelName: 'Control Panel',
		settingsApp: 'control.exe',
		browser: { name: 'Internet Explorer 5', exe: 'iexplore.exe', version: '5.00.3700.1000', windowClass: 'IEFrame' },
		cmdExe: 'cmd.exe',
		paintExe: 'mspaint.exe',
		wordpadExe: 'wordpad.exe',
		accentColor: '#0a246a',
		desktopColor: '#3a6ea5',
	},
	{
		id: 'winxp',
		name: 'Windows XP',
		family: 'nt51',
		version: '5.1.2600',
		build: 2600,
		arch: 'x86',
		kernelImage: 'ntoskrnl.exe',
		shellImage: 'explorer.exe',
		systemRoot: 'C:\\Windows',
		userProfile: 'C:\\Documents and Settings\\user',
		themeName: 'luna-blue',
		msstyles: 'C:\\Windows\\Resources\\Themes\\Luna\\luna.msstyles',
		dwmEnabled: false,
		uxthemeEnabled: true,
		aeroSnapNative: false,
		glassBlurRadius: 0,
		taskbarHeight: 30,
		titlebarHeight: 26,
		fontFamily: 'Tahoma',
		fontSizePt: 8,
		startLabel: 'start',
		computerLabel: 'My Computer',
		documentsLabel: 'My Documents',
		controlPanelName: 'Control Panel',
		settingsApp: 'control.exe',
		browser: { name: 'Internet Explorer 6', exe: 'iexplore.exe', version: '6.00.2900.5512', windowClass: 'IEFrame' },
		cmdExe: 'cmd.exe',
		paintExe: 'mspaint.exe',
		wordpadExe: 'wordpad.exe',
		accentColor: '#0054e3',
		desktopColor: '#004e98',
	},
	{
		id: 'win7',
		name: 'Windows 7',
		family: 'nt61',
		version: '6.1.7601',
		build: 7601,
		arch: 'x64',
		kernelImage: 'ntoskrnl.exe',
		shellImage: 'explorer.exe',
		systemRoot: 'C:\\Windows',
		userProfile: 'C:\\Users\\user',
		themeName: 'aero-glass',
		msstyles: 'C:\\Windows\\Resources\\Themes\\Aero\\aero.msstyles',
		dwmEnabled: true,
		uxthemeEnabled: true,
		aeroSnapNative: true,
		glassBlurRadius: 14,
		taskbarHeight: 40,
		titlebarHeight: 28,
		fontFamily: 'Segoe UI',
		fontSizePt: 9,
		startLabel: 'Start',
		computerLabel: 'Computer',
		documentsLabel: 'Documents',
		controlPanelName: 'Control Panel',
		settingsApp: 'control.exe',
		browser: { name: 'Internet Explorer 9', exe: 'iexplore.exe', version: '9.0.8112.16421', windowClass: 'IEFrame' },
		cmdExe: 'cmd.exe',
		paintExe: 'mspaint.exe',
		wordpadExe: 'wordpad.exe',
		accentColor: '#4580c4',
		desktopColor: '#1b6aa3',
	},
	{
		id: 'win81',
		name: 'Windows 8.1',
		family: 'nt63',
		version: '6.3.9600',
		build: 9600,
		arch: 'x64',
		kernelImage: 'ntoskrnl.exe',
		shellImage: 'explorer.exe',
		systemRoot: 'C:\\Windows',
		userProfile: 'C:\\Users\\user',
		themeName: 'aero-lite-flat',
		msstyles: 'C:\\Windows\\Resources\\Themes\\Aero\\aero.msstyles',
		dwmEnabled: true,
		uxthemeEnabled: true,
		aeroSnapNative: true,
		glassBlurRadius: 0,
		taskbarHeight: 40,
		titlebarHeight: 28,
		fontFamily: 'Segoe UI',
		fontSizePt: 9,
		startLabel: 'Start',
		computerLabel: 'This PC',
		documentsLabel: 'Documents',
		controlPanelName: 'PC Settings',
		settingsApp: 'SystemSettings.exe',
		browser: { name: 'Internet Explorer 11', exe: 'iexplore.exe', version: '11.0.9600.17031', windowClass: 'IEFrame' },
		cmdExe: 'cmd.exe',
		paintExe: 'mspaint.exe',
		wordpadExe: 'wordpad.exe',
		accentColor: '#1d70b8',
		desktopColor: '#180052',
	},
	{
		id: 'win10',
		name: 'Windows 10',
		family: 'nt10',
		version: '10.0.19045',
		build: 19045,
		arch: 'x64',
		kernelImage: 'ntoskrnl.exe',
		shellImage: 'explorer.exe',
		systemRoot: 'C:\\Windows',
		userProfile: 'C:\\Users\\user',
		themeName: 'fluent-light',
		msstyles: 'C:\\Windows\\Resources\\Themes\\Aero\\aero.msstyles',
		dwmEnabled: true,
		uxthemeEnabled: true,
		aeroSnapNative: true,
		glassBlurRadius: 18,
		taskbarHeight: 40,
		titlebarHeight: 30,
		fontFamily: 'Segoe UI',
		fontSizePt: 9,
		startLabel: 'Start',
		computerLabel: 'This PC',
		documentsLabel: 'Documents',
		controlPanelName: 'Settings',
		settingsApp: 'SystemSettings.exe',
		browser: { name: 'Microsoft Edge', exe: 'msedge.exe', version: '119.0.2151.97', windowClass: 'Chrome_WidgetWin_1' },
		cmdExe: 'cmd.exe',
		paintExe: 'mspaint.exe',
		wordpadExe: 'wordpad.exe',
		accentColor: '#0078d7',
		desktopColor: '#004275',
	},
	{
		id: 'win11',
		name: 'Windows 11',
		family: 'nt10',
		version: '10.0.22631',
		build: 22631,
		arch: 'x64',
		kernelImage: 'ntoskrnl.exe',
		shellImage: 'explorer.exe',
		systemRoot: 'C:\\Windows',
		userProfile: 'C:\\Users\\user',
		themeName: 'mica-fluent',
		msstyles: 'C:\\Windows\\Resources\\Themes\\Aero\\aero.msstyles',
		dwmEnabled: true,
		uxthemeEnabled: true,
		aeroSnapNative: true,
		glassBlurRadius: 24,
		taskbarHeight: 48,
		titlebarHeight: 32,
		fontFamily: 'Segoe UI Variable',
		fontSizePt: 9,
		startLabel: 'Start',
		computerLabel: 'This PC',
		documentsLabel: 'Documents',
		controlPanelName: 'Settings',
		settingsApp: 'SystemSettings.exe',
		browser: { name: 'Microsoft Edge', exe: 'msedge.exe', version: '124.0.2478.80', windowClass: 'Chrome_WidgetWin_1' },
		cmdExe: 'cmd.exe',
		paintExe: 'mspaint.exe',
		wordpadExe: 'wordpad.exe',
		accentColor: '#0067c0',
		desktopColor: '#0b4f9c',
	},
]);

export const EDITION_MAP = new Map(EDITIONS.map((e) => [e.id, e]));

class ReplayBuilder {
	constructor(edition, startHwnd = 0x00010002, startSeq = 1, startTimeMs = 0) {
		this.edition = edition;
		this.nextHwndVal = startHwnd;
		this.seq = startSeq;
		this.timeMs = startTimeMs;
		this.windows = [];
		this.apiCalls = [];
		this.keyframes = [];
	}

	allocHwnd(spec) {
		const idNum = this.nextHwndVal;
		this.nextHwndVal += 2;
		const hwnd = '0x' + idNum.toString(16).padStart(8, '0');
		const rec = {
			hwnd,
			hwndOrder: this.windows.length + 1,
			className: spec.className,
			title: spec.title,
			parentHwnd: spec.parentHwnd || '0x00000000',
			pid: spec.pid,
			tid: spec.tid,
			rect: spec.rect,
			style: spec.style || 'WS_OVERLAPPEDWINDOW|WS_VISIBLE',
			exStyle: spec.exStyle || 'WS_EX_APPWINDOW',
			createdAtMs: this.timeMs,
		};
		this.windows.push(rec);
		return rec;
	}

	callApi(stageId, api, dll, hwnd, args = {}, result = '0x00000001', dtMs = 4) {
		this.timeMs += dtMs;
		const entry = {
			seq: this.seq++,
			tMs: this.timeMs,
			stageId,
			dll,
			api,
			hwnd: hwnd || '0x00000000',
			args,
			result,
		};
		this.apiCalls.push(entry);
		return entry;
	}

	addKeyframe(stageId, name, hwnd, tMs, progress, easing, props = {}) {
		const kf = {
			stageId,
			name,
			hwnd: hwnd || '0x00000000',
			tMs,
			progress,
			easing,
			...props,
		};
		this.keyframes.push(kf);
		return kf;
	}

	/**
	 * Emit canonical Win32 window creation and themed/DWM paint sequence.
	 */
	emitWindowLifecycle(stageId, winRec, opts = {}) {
		const ed = this.edition;
		const themeClass = opts.themeClass || 'WINDOW';
		const partId = opts.partId || 1;
		const stateId = opts.stateId || 1;
		const textLabel = opts.textLabel ?? winRec.title;
		const extendMargins = opts.extendMargins || { left: 0, right: 0, top: ed.titlebarHeight, bottom: 0 };

		this.callApi(stageId, 'CreateWindowExW', 'user32.dll', winRec.hwnd, {
			exStyle: winRec.exStyle,
			className: winRec.className,
			windowName: winRec.title,
			style: winRec.style,
			x: winRec.rect.x,
			y: winRec.rect.y,
			w: winRec.rect.w,
			h: winRec.rect.h,
			parentHwnd: winRec.parentHwnd,
		}, winRec.hwnd, 6);

		this.callApi(stageId, 'ShowWindow', 'user32.dll', winRec.hwnd, {
			nCmdShow: opts.showCmd || 'SW_SHOWNORMAL',
		}, '0x00000001', 3);

		this.callApi(stageId, 'BeginPaint', 'user32.dll', winRec.hwnd, {
			hdc: '0x0001' + winRec.hwnd.slice(-4),
			rcPaint: winRec.rect,
		}, '0x0001' + winRec.hwnd.slice(-4), 3);

		this.callApi(stageId, 'DrawThemeBackgroundEx', 'uxtheme.dll', winRec.hwnd, {
			themeClass,
			partId,
			stateId,
			rect: winRec.rect,
			mode: ed.uxthemeEnabled ? 'native-msstyles' : 'classic-gdi-fallback',
		}, 'S_OK', 4);

		this.callApi(stageId, 'DwmExtendFrameIntoClientArea', 'dwmapi.dll', winRec.hwnd, {
			margins: extendMargins,
			compositionActive: ed.dwmEnabled,
			blurRadius: ed.glassBlurRadius,
		}, ed.dwmEnabled ? 'S_OK' : 'DWM_E_COMPOSITIONDISABLED', 3);

		this.callApi(stageId, 'DrawShadowText', 'comctl32.dll', winRec.hwnd, {
			text: textLabel,
			font: ed.fontFamily,
			fontSizePt: ed.fontSizePt,
			shadowColor: ed.dwmEnabled ? '#00000099' : '#00000040',
			dx: 1,
			dy: 1,
		}, '0x00000010', 3);

		this.callApi(stageId, 'EndPaint', 'user32.dll', winRec.hwnd, {
			fRestore: true,
		}, '0x00000001', 2);
	}
}

function buildBootReplay(edition) {
	const workAreaH = VIEWPORT.height - edition.taskbarHeight;
	const rb = new ReplayBuilder(edition, 0x00010002, 1, 0);
	const stages = [];

	const runStage = (id, processName, pid, tid, description, fn) => {
		const startMs = rb.timeMs;
		const startSeq = rb.seq;
		const startKfIdx = rb.keyframes.length;
		fn(pid, tid);
		stages.push({
			id,
			process: processName,
			pid,
			tid,
			description,
			startMs,
			endMs: rb.timeMs,
			apiCallRange: [startSeq, rb.seq - 1],
			keyframeCount: rb.keyframes.length - startKfIdx,
		});
	};

	// 1. kernel
	runStage('kernel', edition.kernelImage, 4, 8, 'Kernel executive, HAL, registry hive mount and boot display init', () => {
		rb.callApi('kernel', 'NtInitializeRegistry', edition.kernelImage, '0x00000000', {
			systemRoot: edition.systemRoot,
			build: edition.build,
		}, 'STATUS_SUCCESS', 40);
		rb.callApi('kernel', 'InbvEnableDisplayString', edition.kernelImage, '0x00000000', {
			mode: `${VIEWPORT.width}x${VIEWPORT.height}x32`,
			theme: edition.themeName,
		}, 'STATUS_SUCCESS', 35);
		rb.addKeyframe('kernel', 'boot-splash-fade-in', '0x00000000', rb.timeMs - 30, 0.0, 'ease-out', { opacity: 0.0 });
		rb.addKeyframe('kernel', 'boot-splash-progress', '0x00000000', rb.timeMs, 1.0, 'linear', { opacity: 1.0, progressBar: 0.35 });
	});

	// 2. smss
	runStage('smss', 'smss.exe', 180, 184, 'Session Manager Subsystem creates Session 0/1 and environment', () => {
		rb.callApi('smss', 'NtCreateDirectoryObject', 'ntdll.dll', '0x00000000', {
			name: '\\Sessions\\1\\BaseNamedObjects',
		}, 'STATUS_SUCCESS', 24);
		rb.callApi('smss', 'RtlCreateUserProcess', 'ntdll.dll', '0x00000000', {
			image: `${edition.systemRoot}\\System32\\csrss.exe`,
		}, 'STATUS_SUCCESS', 26);
		rb.addKeyframe('smss', 'boot-splash-progress', '0x00000000', rb.timeMs, 0.65, 'linear', { opacity: 1.0, progressBar: 0.65 });
	});

	// 3. csrss
	runStage('csrss', 'csrss.exe', 240, 244, 'Client/Server Runtime Subsystem initializes win32k GDI/USER32', () => {
		rb.callApi('csrss', 'CsrServerInitialization', 'csrsrv.dll', '0x00000000', {
			subsystem: 'Windows',
			dpi: VIEWPORT.dpi,
		}, 'STATUS_SUCCESS', 22);
		rb.callApi('csrss', 'NtUserInitialize', 'win32u.dll', '0x00000000', {
			desktopWidth: VIEWPORT.width,
			desktopHeight: VIEWPORT.height,
			fontFamily: edition.fontFamily,
		}, 'STATUS_SUCCESS', 28);
		rb.addKeyframe('csrss', 'boot-splash-fade-out', '0x00000000', rb.timeMs, 1.0, 'ease-in', { opacity: 0.0, progressBar: 1.0 });
	});

	// 4. winlogon / logonui
	let logonHwnd;
	runStage('winlogon_logonui', 'winlogon.exe/logonui.exe', 320, 324, 'Winlogon authenticates user, runs LogonUI transition and userinit.exe', (pid, tid) => {
		logonHwnd = rb.allocHwnd({
			className: 'LogonUIHost',
			title: `${edition.name} Logon`,
			pid,
			tid,
			rect: { x: 0, y: 0, w: VIEWPORT.width, h: VIEWPORT.height },
			style: 'WS_POPUP|WS_VISIBLE',
			exStyle: 'WS_EX_TOPMOST',
		});
		rb.emitWindowLifecycle('winlogon_logonui', logonHwnd, {
			themeClass: 'LOGONUI',
			partId: 1,
			stateId: 1,
			textLabel: 'Welcome',
			showCmd: 'SW_SHOWMAXIMIZED',
		});
		rb.addKeyframe('winlogon_logonui', 'logon-welcome-fade-in', logonHwnd.hwnd, rb.timeMs - 10, 0.0, 'ease-out', { opacity: 0.0 });
		rb.addKeyframe('winlogon_logonui', 'logon-welcome-ready', logonHwnd.hwnd, rb.timeMs + 40, 1.0, 'ease-out', { opacity: 1.0 });
		rb.callApi('winlogon_logonui', 'CreateProcessAsUserW', 'advapi32.dll', logonHwnd.hwnd, {
			image: `${edition.systemRoot}\\System32\\userinit.exe`,
			userProfile: edition.userProfile,
		}, '0x00000001', 30);
	});

	// 5. dwm
	let dwmHwnd;
	runStage('dwm', 'dwm.exe', 412, 416, edition.dwmEnabled ? 'Desktop Window Manager enables GPU composition and glass surfaces' : 'Legacy GDI compositor initializes desktop surface (DWM compat shim)', (pid, tid) => {
		dwmHwnd = rb.allocHwnd({
			className: 'Dwm',
			title: 'DWM Notification Window',
			pid,
			tid,
			rect: { x: 0, y: 0, w: VIEWPORT.width, h: VIEWPORT.height },
			style: 'WS_POPUP',
			exStyle: 'WS_EX_TOOLWINDOW',
		});
		rb.callApi('dwm', 'DwmEnableComposition', 'dwmapi.dll', dwmHwnd.hwnd, {
			enable: edition.dwmEnabled,
			blurRadius: edition.glassBlurRadius,
		}, edition.dwmEnabled ? 'S_OK' : 'DWM_E_COMPOSITIONDISABLED', 18);
		rb.callApi('dwm', 'DwmExtendFrameIntoClientArea', 'dwmapi.dll', dwmHwnd.hwnd, {
			margins: { left: -1, right: -1, top: -1, bottom: -1 },
			compositionActive: edition.dwmEnabled,
		}, edition.dwmEnabled ? 'S_OK' : 'DWM_E_COMPOSITIONDISABLED', 14);
		rb.addKeyframe('dwm', 'dwm-composition-settle', dwmHwnd.hwnd, rb.timeMs, 1.0, 'cubic-bezier(0.2,0,0,1)', {
			opacity: 1.0,
			blurRadius: edition.glassBlurRadius,
		});
	});

	// 6. explorer Shell_TrayWnd
	let trayHwnd;
	let startBtnHwnd;
	let taskBandHwnd;
	let trayNotifyHwnd;
	let trayClockHwnd;
	runStage('explorer_shell_tray', edition.shellImage, 520, 524, 'Shell creates Shell_TrayWnd, Start button, task band, and notification area', (pid, tid) => {
		const taskbarY = workAreaH;
		trayHwnd = rb.allocHwnd({
			className: 'Shell_TrayWnd',
			title: '',
			pid,
			tid,
			rect: { x: 0, y: taskbarY, w: VIEWPORT.width, h: edition.taskbarHeight },
			style: 'WS_POPUP|WS_VISIBLE|WS_CLIPSIBLINGS',
			exStyle: 'WS_EX_TOPMOST|WS_EX_TOOLWINDOW',
		});
		rb.emitWindowLifecycle('explorer_shell_tray', trayHwnd, {
			themeClass: 'TASKBAR',
			partId: 1,
			stateId: 1,
			textLabel: '',
			showCmd: 'SW_SHOW',
			extendMargins: { left: 0, right: 0, top: edition.taskbarHeight, bottom: 0 },
		});

		startBtnHwnd = rb.allocHwnd({
			className: 'Button',
			title: edition.startLabel,
			parentHwnd: trayHwnd.hwnd,
			pid,
			tid,
			rect: {
				x: edition.id === 'win11' ? Math.floor(VIEWPORT.width / 2) - 120 : 0,
				y: taskbarY,
				w: edition.id === 'win7' ? 54 : edition.id === 'win11' ? 40 : 62,
				h: edition.taskbarHeight,
			},
			style: 'WS_CHILD|WS_VISIBLE|BS_PUSHBUTTON',
			exStyle: 'WS_EX_NOPARENTNOTIFY',
		});
		rb.emitWindowLifecycle('explorer_shell_tray', startBtnHwnd, {
			themeClass: 'STARTPANEL',
			partId: 1,
			stateId: 1,
			textLabel: edition.startLabel,
			showCmd: 'SW_SHOW',
		});

		taskBandHwnd = rb.allocHwnd({
			className: 'MSTaskSwWClass',
			title: 'Running Applications',
			parentHwnd: trayHwnd.hwnd,
			pid,
			tid,
			rect: { x: 64, y: taskbarY, w: VIEWPORT.width - 224, h: edition.taskbarHeight },
			style: 'WS_CHILD|WS_VISIBLE',
			exStyle: 'WS_EX_NOPARENTNOTIFY',
		});

		trayNotifyHwnd = rb.allocHwnd({
			className: 'TrayNotifyWnd',
			title: '',
			parentHwnd: trayHwnd.hwnd,
			pid,
			tid,
			rect: { x: VIEWPORT.width - 160, y: taskbarY, w: 160, h: edition.taskbarHeight },
			style: 'WS_CHILD|WS_VISIBLE',
			exStyle: 'WS_EX_NOPARENTNOTIFY',
		});

		trayClockHwnd = rb.allocHwnd({
			className: 'TrayClockWClass',
			title: '12:00 PM',
			parentHwnd: trayNotifyHwnd.hwnd,
			pid,
			tid,
			rect: { x: VIEWPORT.width - 72, y: taskbarY, w: 72, h: edition.taskbarHeight },
			style: 'WS_CHILD|WS_VISIBLE',
			exStyle: 'WS_EX_NOPARENTNOTIFY',
		});

		rb.addKeyframe('explorer_shell_tray', 'taskbar-slide-in-start', trayHwnd.hwnd, rb.timeMs - 16, 0.0, 'ease-out', {
			y: VIEWPORT.height,
			opacity: 0.0,
		});
		rb.addKeyframe('explorer_shell_tray', 'taskbar-slide-in-end', trayHwnd.hwnd, rb.timeMs, 1.0, 'ease-out', {
			y: taskbarY,
			opacity: 1.0,
		});
	});

	// 7. Progman / SysListView32
	let progmanHwnd;
	let defViewHwnd;
	let listViewHwnd;
	runStage('progman_desktop', edition.shellImage, 520, 528, 'Progman creates SHELLDLL_DefView and SysListView32 desktop icon grid', (pid, tid) => {
		progmanHwnd = rb.allocHwnd({
			className: 'Progman',
			title: 'Program Manager',
			pid,
			tid,
			rect: { x: 0, y: 0, w: VIEWPORT.width, h: workAreaH },
			style: 'WS_POPUP|WS_VISIBLE|WS_CLIPSIBLINGS',
			exStyle: 'WS_EX_LEFT',
		});
		defViewHwnd = rb.allocHwnd({
			className: 'SHELLDLL_DefView',
			title: '',
			parentHwnd: progmanHwnd.hwnd,
			pid,
			tid,
			rect: { x: 0, y: 0, w: VIEWPORT.width, h: workAreaH },
			style: 'WS_CHILD|WS_VISIBLE',
			exStyle: 'WS_EX_LEFT',
		});
		listViewHwnd = rb.allocHwnd({
			className: 'SysListView32',
			title: 'FolderView',
			parentHwnd: defViewHwnd.hwnd,
			pid,
			tid,
			rect: { x: 0, y: 0, w: VIEWPORT.width, h: workAreaH },
			style: 'WS_CHILD|WS_VISIBLE|LVS_ICON|LVS_AUTOARRANGE',
			exStyle: 'WS_EX_LEFT',
		});
		rb.emitWindowLifecycle('progman_desktop', progmanHwnd, {
			themeClass: 'DESKTOP',
			partId: 1,
			stateId: 1,
			textLabel: edition.computerLabel,
			showCmd: 'SW_SHOW',
		});
		rb.emitWindowLifecycle('progman_desktop', listViewHwnd, {
			themeClass: 'LISTVIEW',
			partId: 1,
			stateId: 1,
			textLabel: `${edition.computerLabel}, Recycle Bin, ${edition.browser.name}`,
			showCmd: 'SW_SHOW',
		});
		rb.addKeyframe('progman_desktop', 'desktop-icons-fade-in-start', listViewHwnd.hwnd, rb.timeMs - 14, 0.0, 'ease-out', {
			opacity: 0.0,
		});
		rb.addKeyframe('progman_desktop', 'desktop-icons-fade-in-end', listViewHwnd.hwnd, rb.timeMs, 1.0, 'ease-out', {
			opacity: 1.0,
			iconCount: 6,
		});
	});

	// 8. taskbar / tray render
	runStage('taskbar_tray_render', edition.shellImage, 520, 524, 'Initial taskbar, Start button, tray icons and clock paint pass', () => {
		rb.emitWindowLifecycle('taskbar_tray_render', trayClockHwnd, {
			themeClass: 'CLOCK',
			partId: 1,
			stateId: 1,
			textLabel: '12:00 PM',
			showCmd: 'SW_SHOW',
		});
		rb.callApi('taskbar_tray_render', 'UpdateWindow', 'user32.dll', trayHwnd.hwnd, {}, '0x00000001', 4);
		rb.addKeyframe('taskbar_tray_render', 'tray-render-complete', trayNotifyHwnd.hwnd, rb.timeMs, 1.0, 'linear', {
			opacity: 1.0,
			clockText: '12:00 PM',
			trayIcons: ['network', 'volume', 'clock'],
		});
	});

	// 9. desktop idle
	runStage('desktop_idle', edition.shellImage, 520, 524, 'LogonUI dismissed, desktop interactive and idle at 60 Hz', () => {
		rb.callApi('desktop_idle', 'ShowWindow', 'user32.dll', logonHwnd.hwnd, { nCmdShow: 'SW_HIDE' }, '0x00000001', 5);
		rb.callApi('desktop_idle', 'SetForegroundWindow', 'user32.dll', progmanHwnd.hwnd, {}, '0x00000001', 4);
		rb.addKeyframe('desktop_idle', 'desktop-idle-ready', progmanHwnd.hwnd, rb.timeMs, 1.0, 'linear', {
			opacity: 1.0,
			cursor: { x: Math.floor(VIEWPORT.width / 2), y: Math.floor(VIEWPORT.height / 2) },
			idle: true,
		});
	});

	return {
		schemaVersion: REPLAY_SCHEMA_VERSION,
		replayType: 'boot-sequence',
		edition: {
			id: edition.id,
			name: edition.name,
			family: edition.family,
			version: edition.version,
			build: edition.build,
			arch: edition.arch,
			themeName: edition.themeName,
			dwmEnabled: edition.dwmEnabled,
			uxthemeEnabled: edition.uxthemeEnabled,
			fontFamily: edition.fontFamily,
			taskbarHeight: edition.taskbarHeight,
			titlebarHeight: edition.titlebarHeight,
			viewport: VIEWPORT,
		},
		summary: {
			totalDurationMs: rb.timeMs,
			stageCount: stages.length,
			windowCount: rb.windows.length,
			apiCallCount: rb.apiCalls.length,
			keyframeCount: rb.keyframes.length,
			nextHwnd: '0x' + rb.nextHwndVal.toString(16).padStart(8, '0'),
		},
		shellHandles: {
			trayHwnd: trayHwnd.hwnd,
			startBtnHwnd: startBtnHwnd.hwnd,
			taskBandHwnd: taskBandHwnd.hwnd,
			trayNotifyHwnd: trayNotifyHwnd.hwnd,
			trayClockHwnd: trayClockHwnd.hwnd,
			progmanHwnd: progmanHwnd.hwnd,
			defViewHwnd: defViewHwnd.hwnd,
			listViewHwnd: listViewHwnd.hwnd,
		},
		stages,
		windows: rb.windows,
		apiCalls: rb.apiCalls,
		keyframes: rb.keyframes,
		_nextHwndVal: rb.nextHwndVal,
		_nextSeq: rb.seq,
		_endTimeMs: rb.timeMs,
	};
}

function buildInteractiveReplay(edition, bootReplay) {
	const workAreaH = VIEWPORT.height - edition.taskbarHeight;
	const rb = new ReplayBuilder(
		edition,
		bootReplay._nextHwndVal,
		bootReplay._nextSeq,
		bootReplay._endTimeMs + 100,
	);
	const scenarios = [];
	const events = [];

	const addEvent = (scenarioId, type, targetHwnd, detail = {}, dtMs = 8) => {
		rb.timeMs += dtMs;
		events.push({
			tMs: rb.timeMs,
			scenarioId,
			type,
			targetHwnd: targetHwnd || '0x00000000',
			...detail,
		});
	};

	const runScenario = (id, category, title, fn) => {
		const startMs = rb.timeMs;
		const startSeq = rb.seq;
		const startEventIdx = events.length;
		const startKfIdx = rb.keyframes.length;
		const extra = fn() || {};
		scenarios.push({
			id,
			category,
			title,
			startMs,
			endMs: rb.timeMs,
			apiCallRange: [startSeq, rb.seq - 1],
			eventCount: events.length - startEventIdx,
			keyframeCount: rb.keyframes.length - startKfIdx,
			...extra,
		});
	};

	const sh = bootReplay.shellHandles;

	// 1. Start Menu: open, hover, All Programs, Profile Menu, close
	runScenario('start_menu', 'shell', 'Start Menu open, hover, All Programs, Profile Menu, close', () => {
		const menuW = edition.id === 'win11' ? 540 : edition.id === 'win10' ? 460 : 340;
		const menuH = edition.id === 'win11' ? 560 : 440;
		const menuX = edition.id === 'win11' ? Math.floor((VIEWPORT.width - menuW) / 2) : 0;
		const menuY = workAreaH - menuH;

		addEvent('start_menu', 'pointer_click', sh.startBtnHwnd, { x: menuX + 20, y: workAreaH + 12, button: 'left' });
		const startMenuHwnd = rb.allocHwnd({
			className: 'DV2ControlHost',
			title: 'Start menu',
			pid: 520,
			tid: 524,
			rect: { x: menuX, y: menuY, w: menuW, h: menuH },
			style: 'WS_POPUP|WS_VISIBLE',
			exStyle: 'WS_EX_TOPMOST|WS_EX_TOOLWINDOW',
		});
		rb.emitWindowLifecycle('start_menu', startMenuHwnd, {
			themeClass: 'STARTPANEL',
			partId: 1,
			stateId: 1,
			textLabel: edition.startLabel,
		});
		rb.addKeyframe('start_menu', 'start-menu-open-start', startMenuHwnd.hwnd, rb.timeMs - 12, 0.0, 'cubic-bezier(0.1,0.9,0.2,1)', {
			y: menuY + 24,
			opacity: 0.0,
		});
		rb.addKeyframe('start_menu', 'start-menu-open-end', startMenuHwnd.hwnd, rb.timeMs + 140, 1.0, 'cubic-bezier(0.1,0.9,0.2,1)', {
			y: menuY,
			opacity: 1.0,
		});

		// Hover pinned item
		addEvent('start_menu', 'pointer_move', startMenuHwnd.hwnd, { x: menuX + 80, y: menuY + 90, hoverItem: edition.browser.name }, 30);
		rb.addKeyframe('start_menu', 'start-menu-item-hover', startMenuHwnd.hwnd, rb.timeMs, 1.0, 'ease-out', {
			highlightIndex: 0,
			item: edition.browser.name,
		});

		// All Programs / All Apps expansion
		addEvent('start_menu', 'pointer_click', startMenuHwnd.hwnd, { x: menuX + 80, y: menuY + menuH - 64, action: 'all-programs' }, 25);
		rb.addKeyframe('start_menu', 'start-menu-all-programs-open', startMenuHwnd.hwnd, rb.timeMs + 90, 1.0, 'ease-out', {
			view: 'all-programs',
			opacity: 1.0,
		});

		// Profile Menu
		addEvent('start_menu', 'pointer_click', startMenuHwnd.hwnd, { x: menuX + 36, y: menuY + menuH - 24, action: 'profile-menu' }, 25);
		rb.addKeyframe('start_menu', 'start-menu-profile-menu-open', startMenuHwnd.hwnd, rb.timeMs + 70, 1.0, 'ease-out', {
			view: 'profile-menu',
			items: ['Change account settings', 'Lock', 'Sign out'],
		});

		// Close Start Menu
		addEvent('start_menu', 'key_press', startMenuHwnd.hwnd, { key: 'Escape' }, 20);
		rb.callApi('start_menu', 'ShowWindow', 'user32.dll', startMenuHwnd.hwnd, { nCmdShow: 'SW_HIDE' }, '0x00000001', 4);
		rb.addKeyframe('start_menu', 'start-menu-close-end', startMenuHwnd.hwnd, rb.timeMs + 80, 1.0, 'ease-in', {
			y: menuY + 16,
			opacity: 0.0,
		});
		return { hwnd: startMenuHwnd.hwnd, actions: ['open', 'hover', 'all-programs', 'profile-menu', 'close'] };
	});

	// 2. Explorer + ALL subviews + Folder Options + Column Sort + Right-click Context Menu
	let explorerHwnd;
	runScenario('explorer_subviews', 'explorer', 'Explorer all subviews, Folder Options, column sort, right-click context menu', () => {
		explorerHwnd = rb.allocHwnd({
			className: 'CabinetWClass',
			title: edition.computerLabel,
			pid: 520,
			tid: 540,
			rect: { x: 80, y: 44, w: 860, h: 540 },
			style: 'WS_OVERLAPPEDWINDOW|WS_VISIBLE',
			exStyle: 'WS_EX_APPWINDOW',
		});
		rb.emitWindowLifecycle('explorer_subviews', explorerHwnd, {
			themeClass: 'EXPLORERBAR',
			partId: 1,
			stateId: 1,
			textLabel: edition.computerLabel,
		});

		const subviews = [
			{ id: 'computer', label: edition.computerLabel, path: edition.computerLabel },
			{ id: 'desktop', label: 'Desktop', path: `${edition.userProfile}\\Desktop` },
			{ id: 'documents', label: edition.documentsLabel, path: `${edition.userProfile}\\${edition.documentsLabel}` },
			{ id: 'drive_c', label: 'Local Disk (C:)', path: 'C:\\' },
			{ id: 'program_files', label: 'Program Files', path: 'C:\\Program Files' },
		];

		for (const sv of subviews) {
			addEvent('explorer_subviews', 'navigate', explorerHwnd.hwnd, { subview: sv.id, location: sv.path }, 22);
			rb.callApi('explorer_subviews', 'SetWindowTextW', 'user32.dll', explorerHwnd.hwnd, { text: sv.label }, '0x00000001', 4);
			rb.callApi('explorer_subviews', 'DrawThemeBackgroundEx', 'uxtheme.dll', explorerHwnd.hwnd, {
				themeClass: 'LISTVIEW',
				partId: 1,
				stateId: 1,
				subview: sv.id,
			}, 'S_OK', 4);
			rb.addKeyframe('explorer_subviews', `explorer-subview-${sv.id}`, explorerHwnd.hwnd, rb.timeMs, 1.0, 'ease-out', {
				subview: sv.id,
				path: sv.path,
			});
		}

		// Column header sort (Name -> Size -> Date Modified)
		for (const col of [
			{ column: 'Name', order: 'asc' },
			{ column: 'Size', order: 'desc' },
			{ column: 'Date modified', order: 'desc' },
		]) {
			addEvent('explorer_subviews', 'column_header_sort', explorerHwnd.hwnd, col, 16);
			rb.callApi('explorer_subviews', 'SendMessageW', 'user32.dll', explorerHwnd.hwnd, {
				msg: 'LVM_SORTITEMS',
				column: col.column,
				order: col.order,
			}, '0x00000001', 4);
		}

		// Right-click context menu
		addEvent('explorer_subviews', 'pointer_click', explorerHwnd.hwnd, { x: 320, y: 240, button: 'right', action: 'context-menu' }, 18);
		const ctxMenuHwnd = rb.allocHwnd({
			className: '#32768',
			title: 'Explorer Context Menu',
			parentHwnd: explorerHwnd.hwnd,
			pid: 520,
			tid: 540,
			rect: { x: 320, y: 240, w: 190, h: 210 },
			style: 'WS_POPUP|WS_VISIBLE',
			exStyle: 'WS_EX_TOPMOST|WS_EX_TOOLWINDOW',
		});
		rb.callApi('explorer_subviews', 'TrackPopupMenuEx', 'user32.dll', ctxMenuHwnd.hwnd, {
			items: ['View', 'Sort by', 'Refresh', 'New', 'Properties'],
		}, '0x00000001', 6);
		rb.addKeyframe('explorer_subviews', 'explorer-context-menu-open', ctxMenuHwnd.hwnd, rb.timeMs, 1.0, 'ease-out', {
			opacity: 1.0,
		});
		rb.callApi('explorer_subviews', 'DestroyWindow', 'user32.dll', ctxMenuHwnd.hwnd, {}, '0x00000001', 4);

		// Explorer Folder Options dialog
		const folderOptsHwnd = rb.allocHwnd({
			className: '#32770',
			title: 'Folder Options',
			parentHwnd: explorerHwnd.hwnd,
			pid: 520,
			tid: 540,
			rect: { x: 260, y: 120, w: 410, h: 430 },
			style: 'WS_POPUP|WS_CAPTION|WS_SYSMENU|WS_VISIBLE',
			exStyle: 'WS_EX_DLGMODALFRAME',
		});
		rb.emitWindowLifecycle('explorer_subviews', folderOptsHwnd, {
			themeClass: 'TAB',
			partId: 1,
			stateId: 1,
			textLabel: 'Folder Options',
		});
		addEvent('explorer_subviews', 'dialog_action', folderOptsHwnd.hwnd, {
			tab: 'View',
			toggle: 'Show hidden files, folders, and drives',
			value: true,
		}, 20);
		rb.addKeyframe('explorer_subviews', 'folder-options-open', folderOptsHwnd.hwnd, rb.timeMs, 1.0, 'ease-out', {
			tabs: ['General', 'View', 'Search'],
			activeTab: 'View',
		});
		rb.callApi('explorer_subviews', 'EndDialog', 'user32.dll', folderOptsHwnd.hwnd, { result: 'IDOK' }, '0x00000001', 5);

		return {
			hwnd: explorerHwnd.hwnd,
			subviews: subviews.map((s) => s.id),
			folderOptionsHwnd: folderOptsHwnd.hwnd,
			contextMenuHwnd: ctxMenuHwnd.hwnd,
		};
	});

	// 3. Control Panel & Windows Settings
	runScenario('settings_control_panel', 'settings', 'Control Panel and Windows Settings panels', () => {
		const settingsHwnd = rb.allocHwnd({
			className: edition.id === 'win10' || edition.id === 'win11' || edition.id === 'win81'
				? 'ApplicationFrameWindow'
				: 'CabinetWClass',
			title: edition.controlPanelName,
			pid: 610,
			tid: 614,
			rect: { x: 140, y: 64, w: 840, h: 520 },
			style: 'WS_OVERLAPPEDWINDOW|WS_VISIBLE',
			exStyle: 'WS_EX_APPWINDOW',
		});
		rb.emitWindowLifecycle('settings_control_panel', settingsHwnd, {
			themeClass: 'WINDOW',
			partId: 1,
			stateId: 1,
			textLabel: edition.controlPanelName,
		});

		const panels = [
			{ id: 'display_personalization', label: edition.build >= 7601 ? 'Personalization / Display' : 'Display Properties' },
			{ id: 'system', label: 'System' },
			{ id: 'date_time', label: 'Date and Time' },
			{ id: 'add_remove_programs', label: edition.build >= 7601 ? 'Programs and Features' : 'Add/Remove Programs' },
		];
		for (const p of panels) {
			addEvent('settings_control_panel', 'open_panel', settingsHwnd.hwnd, { panel: p.id, label: p.label }, 22);
			rb.callApi('settings_control_panel', 'SetWindowTextW', 'user32.dll', settingsHwnd.hwnd, { text: p.label }, '0x00000001', 4);
			rb.addKeyframe('settings_control_panel', `settings-panel-${p.id}`, settingsHwnd.hwnd, rb.timeMs, 1.0, 'ease-out', {
				panel: p.id,
			});
		}
		return { hwnd: settingsHwnd.hwnd, panels: panels.map((p) => p.id) };
	});

	// 4. Browser (IE 5/5.5/6/9/11 or Microsoft Edge)
	runScenario('browser_session', 'browser', `${edition.browser.name} navigation and render`, () => {
		const browserHwnd = rb.allocHwnd({
			className: edition.browser.windowClass,
			title: `${edition.browser.name} - vibeOS Start Page`,
			pid: 700,
			tid: 704,
			rect: { x: 96, y: 40, w: 980, h: 590 },
			style: 'WS_OVERLAPPEDWINDOW|WS_VISIBLE',
			exStyle: 'WS_EX_APPWINDOW',
		});
		rb.emitWindowLifecycle('browser_session', browserHwnd, {
			themeClass: 'REBAR',
			partId: 1,
			stateId: 1,
			textLabel: edition.browser.name,
		});
		addEvent('browser_session', 'navigate', browserHwnd.hwnd, {
			browser: edition.browser.name,
			exe: edition.browser.exe,
			version: edition.browser.version,
			url: 'https://vibeos.local/welcome',
		}, 30);
		rb.addKeyframe('browser_session', 'browser-page-painted', browserHwnd.hwnd, rb.timeMs, 1.0, 'ease-out', {
			browser: edition.browser.name,
			url: 'https://vibeos.local/welcome',
		});
		return { hwnd: browserHwnd.hwnd, browser: edition.browser.name, exe: edition.browser.exe };
	});

	// 5. Required 10 Apps: Notepad, Notepad++, Calculator, Paint, Task Manager, CMD, RegEdit, WordPad, Dev-C++, IDA Free
	const appsSpec = [
		{ id: 'app_notepad', name: 'Notepad', exe: 'notepad.exe', className: 'Notepad', title: 'Untitled - Notepad', rect: { x: 110, y: 70, w: 620, h: 420 }, pid: 800, action: 'type_text', payload: 'vibeOS replay test' },
		{ id: 'app_notepadpp', name: 'Notepad++', exe: 'notepad++.exe', className: 'Notepad++', title: 'new 1 - Notepad++', rect: { x: 130, y: 80, w: 760, h: 480 }, pid: 810, action: 'syntax_highlight', payload: 'main.c' },
		{ id: 'app_calculator', name: 'Calculator', exe: 'calc.exe', className: 'CalcFrame', title: 'Calculator', rect: { x: 220, y: 120, w: 320, h: 400 }, pid: 820, action: 'compute', payload: '1337+42=1379' },
		{ id: 'app_paint', name: 'Paint', exe: edition.paintExe, className: 'MSPaintApp', title: 'untitled - Paint', rect: { x: 120, y: 60, w: 780, h: 520 }, pid: 830, action: 'brush_stroke', payload: 'rect(40,40,220,160)' },
		{ id: 'app_taskmgr', name: 'Task Manager', exe: 'taskmgr.exe', className: 'TaskManagerWindow', title: 'Windows Task Manager', rect: { x: 180, y: 90, w: 640, h: 460 }, pid: 840, action: 'switch_tab', payload: 'Performance' },
		{ id: 'app_cmd', name: 'CMD', exe: edition.cmdExe, className: 'ConsoleWindowClass', title: `${edition.systemRoot}\\System32\\${edition.cmdExe}`, rect: { x: 150, y: 100, w: 660, h: 380 }, pid: 850, action: 'run_command', payload: 'ver && dir C:\\' },
		{ id: 'app_regedit', name: 'RegEdit', exe: 'regedit.exe', className: 'RegEdit_RegEdit', title: 'Registry Editor', rect: { x: 160, y: 84, w: 740, h: 480 }, pid: 860, action: 'expand_key', payload: 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion' },
		{ id: 'app_wordpad', name: 'WordPad', exe: edition.wordpadExe, className: 'WordPadClass', title: 'Document - WordPad', rect: { x: 140, y: 74, w: 720, h: 480 }, pid: 870, action: 'format_rtf', payload: 'Bold 12pt' },
		{ id: 'app_devcpp', name: 'Dev-C++', exe: 'devcpp.exe', className: 'TMainForm', title: 'Bloodshed Dev-C++ - hello.cpp', rect: { x: 90, y: 50, w: 860, h: 540 }, pid: 880, action: 'compile_project', payload: 'gcc -O2 hello.cpp' },
		{ id: 'app_idafree', name: 'IDA Free', exe: 'ida.exe', className: 'QWidget', title: 'IDA Free - kernel32.dll', rect: { x: 70, y: 40, w: 940, h: 580 }, pid: 890, action: 'disasm_graph', payload: 'CreateFileW' },
	];

	let lastAppHwnd = explorerHwnd;
	for (const app of appsSpec) {
		runScenario(app.id, 'app', `${app.name} (${app.exe}) launch and interaction`, () => {
			const hwndRec = rb.allocHwnd({
				className: app.className,
				title: app.title,
				pid: app.pid,
				tid: app.pid + 4,
				rect: app.rect,
				style: 'WS_OVERLAPPEDWINDOW|WS_VISIBLE',
				exStyle: 'WS_EX_APPWINDOW',
			});
			rb.emitWindowLifecycle(app.id, hwndRec, {
				themeClass: 'WINDOW',
				partId: 1,
				stateId: 1,
				textLabel: app.title,
			});
			addEvent(app.id, app.action, hwndRec.hwnd, { app: app.name, exe: app.exe, payload: app.payload }, 20);
			rb.addKeyframe(app.id, `${app.id}-ready`, hwndRec.hwnd, rb.timeMs, 1.0, 'ease-out', {
				app: app.name,
				rect: app.rect,
				opacity: 1.0,
			});
			lastAppHwnd = hwndRec;
			return { hwnd: hwndRec.hwnd, app: app.name, exe: app.exe };
		});
	}

	// 6. Window Maximize/Restore + Corner/Edge Aero Snap animations
	runScenario('window_snap_and_maximize', 'window_management', 'Window Maximize/Restore and Edge/Corner Aero Snap animations', () => {
		const target = explorerHwnd;
		const origRect = target.rect;
		const halfW = Math.floor(VIEWPORT.width / 2);
		const halfH = Math.floor(workAreaH / 2);

		// Maximize
		addEvent('window_snap_and_maximize', 'sys_command', target.hwnd, { command: 'SC_MAXIMIZE' }, 14);
		rb.callApi('window_snap_and_maximize', 'ShowWindow', 'user32.dll', target.hwnd, { nCmdShow: 'SW_MAXIMIZE' }, '0x00000001', 4);
		rb.addKeyframe('window_snap_and_maximize', 'maximize-start', target.hwnd, rb.timeMs, 0.0, 'cubic-bezier(0.2,0,0,1)', { rect: origRect });
		rb.addKeyframe('window_snap_and_maximize', 'maximize-end', target.hwnd, rb.timeMs + 160, 1.0, 'cubic-bezier(0.2,0,0,1)', {
			rect: { x: 0, y: 0, w: VIEWPORT.width, h: workAreaH },
		});

		// Restore
		addEvent('window_snap_and_maximize', 'sys_command', target.hwnd, { command: 'SC_RESTORE' }, 20);
		rb.callApi('window_snap_and_maximize', 'ShowWindow', 'user32.dll', target.hwnd, { nCmdShow: 'SW_RESTORE' }, '0x00000001', 4);
		rb.addKeyframe('window_snap_and_maximize', 'restore-end', target.hwnd, rb.timeMs + 140, 1.0, 'cubic-bezier(0.2,0,0,1)', { rect: origRect });

		// Edge and Corner Aero Snap targets
		const snapTargets = [
			{ name: 'aero-snap-edge-left', rect: { x: 0, y: 0, w: halfW, h: workAreaH } },
			{ name: 'aero-snap-edge-right', rect: { x: halfW, y: 0, w: halfW, h: workAreaH } },
			{ name: 'aero-snap-corner-top-left', rect: { x: 0, y: 0, w: halfW, h: halfH } },
			{ name: 'aero-snap-corner-top-right', rect: { x: halfW, y: 0, w: halfW, h: halfH } },
			{ name: 'aero-snap-corner-bottom-left', rect: { x: 0, y: halfH, w: halfW, h: workAreaH - halfH } },
			{ name: 'aero-snap-corner-bottom-right', rect: { x: halfW, y: halfH, w: halfW, h: workAreaH - halfH } },
		];

		for (const snap of snapTargets) {
			addEvent('window_snap_and_maximize', 'aero_snap', target.hwnd, {
				zone: snap.name,
				nativeSnap: edition.aeroSnapNative,
				targetRect: snap.rect,
			}, 18);
			rb.callApi('window_snap_and_maximize', 'SetWindowPos', 'user32.dll', target.hwnd, {
				...snap.rect,
				flags: 'SWP_NOZORDER|SWP_SHOWWINDOW',
			}, '0x00000001', 4);
			rb.addKeyframe('window_snap_and_maximize', `${snap.name}-preview`, target.hwnd, rb.timeMs, 0.5, 'ease-out', {
				previewOverlay: true,
				rect: snap.rect,
				opacity: 0.45,
			});
			rb.addKeyframe('window_snap_and_maximize', `${snap.name}-commit`, target.hwnd, rb.timeMs + 120, 1.0, 'cubic-bezier(0.1,0.9,0.2,1)', {
				previewOverlay: false,
				rect: snap.rect,
				opacity: 1.0,
			});
		}
		return { hwnd: target.hwnd, snapZones: snapTargets.map((s) => s.name) };
	});

	// 7. Taskbar hover previews
	runScenario('taskbar_hover_previews', 'taskbar', 'Taskbar hover live thumbnail previews', () => {
		const thumbHwnd = rb.allocHwnd({
			className: 'TaskListThumbnailWnd',
			title: 'Taskbar Preview',
			parentHwnd: sh.trayHwnd,
			pid: 520,
			tid: 524,
			rect: { x: 80, y: workAreaH - 148, w: 220, h: 140 },
			style: 'WS_POPUP|WS_VISIBLE',
			exStyle: 'WS_EX_TOPMOST|WS_EX_TOOLWINDOW',
		});
		addEvent('taskbar_hover_previews', 'pointer_hover', sh.taskBandHwnd, { x: 130, y: workAreaH + 14, targetAppHwnd: lastAppHwnd.hwnd }, 18);
		rb.emitWindowLifecycle('taskbar_hover_previews', thumbHwnd, {
			themeClass: 'TASKBAND',
			partId: 1,
			stateId: 2,
			textLabel: lastAppHwnd.title,
		});
		rb.addKeyframe('taskbar_hover_previews', 'taskbar-preview-fade-in', thumbHwnd.hwnd, rb.timeMs, 1.0, 'ease-out', {
			opacity: 1.0,
			previewOf: lastAppHwnd.hwnd,
		});
		rb.callApi('taskbar_hover_previews', 'ShowWindow', 'user32.dll', thumbHwnd.hwnd, { nCmdShow: 'SW_HIDE' }, '0x00000001', 4);
		return { hwnd: thumbHwnd.hwnd, previewedHwnd: lastAppHwnd.hwnd };
	});

	// 8. Calendar, Volume, and Network tray flyouts
	runScenario('tray_flyouts', 'tray', 'Calendar, Volume, and Network tray flyouts', () => {
		const flyouts = [
			{
				id: 'calendar',
				className: 'ClockFlyoutWindow',
				title: 'Date and Time Information',
				rect: { x: VIEWPORT.width - 332, y: workAreaH - 360, w: 320, h: 350 },
				themeClass: 'MONTHCAL',
			},
			{
				id: 'volume',
				className: 'VolumeFlyoutWindow',
				title: 'Volume Control',
				rect: { x: VIEWPORT.width - 280, y: workAreaH - 190, w: 268, h: 180 },
				themeClass: 'TRACKBAR',
			},
			{
				id: 'network',
				className: 'NetworkFlyoutWindow',
				title: 'Network Connections',
				rect: { x: VIEWPORT.width - 340, y: workAreaH - 310, w: 328, h: 300 },
				themeClass: 'LISTVIEW',
			},
		];

		const flyoutHwnds = {};
		for (const f of flyouts) {
			addEvent('tray_flyouts', 'pointer_click', sh.trayNotifyHwnd, { flyout: f.id, button: 'left' }, 20);
			const fHwnd = rb.allocHwnd({
				className: f.className,
				title: f.title,
				parentHwnd: sh.trayNotifyHwnd,
				pid: 520,
				tid: 524,
				rect: f.rect,
				style: 'WS_POPUP|WS_VISIBLE',
				exStyle: 'WS_EX_TOPMOST|WS_EX_TOOLWINDOW',
			});
			rb.emitWindowLifecycle('tray_flyouts', fHwnd, {
				themeClass: f.themeClass,
				partId: 1,
				stateId: 1,
				textLabel: f.title,
			});
			rb.addKeyframe('tray_flyouts', `tray-flyout-${f.id}-open`, fHwnd.hwnd, rb.timeMs, 1.0, 'cubic-bezier(0.1,0.9,0.2,1)', {
				flyout: f.id,
				opacity: 1.0,
				rect: f.rect,
			});
			rb.callApi('tray_flyouts', 'ShowWindow', 'user32.dll', fHwnd.hwnd, { nCmdShow: 'SW_HIDE' }, '0x00000001', 4);
			flyoutHwnds[f.id] = fHwnd.hwnd;
		}
		return { flyouts: flyoutHwnds };
	});

	return {
		schemaVersion: REPLAY_SCHEMA_VERSION,
		replayType: 'interactive-session',
		edition: {
			id: edition.id,
			name: edition.name,
			family: edition.family,
			version: edition.version,
			build: edition.build,
			arch: edition.arch,
			themeName: edition.themeName,
			dwmEnabled: edition.dwmEnabled,
			uxthemeEnabled: edition.uxthemeEnabled,
			aeroSnapNative: edition.aeroSnapNative,
			browser: edition.browser.name,
			viewport: VIEWPORT,
		},
		summary: {
			startTimeMs: bootReplay._endTimeMs + 100,
			totalDurationMs: rb.timeMs,
			scenarioCount: scenarios.length,
			windowCount: rb.windows.length,
			apiCallCount: rb.apiCalls.length,
			eventCount: events.length,
			keyframeCount: rb.keyframes.length,
		},
		scenarios,
		windows: rb.windows,
		events,
		apiCalls: rb.apiCalls,
		keyframes: rb.keyframes,
	};
}

function escapeXml(value) {
	return String(value)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&apos;');
}

function serializeAttrs(obj) {
	const parts = [];
	for (const [k, v] of Object.entries(obj)) {
		if (v === undefined || v === null) continue;
		if (typeof v === 'object') continue;
		parts.push(`${k}="${escapeXml(v)}"`);
	}
	return parts.length ? ' ' + parts.join(' ') : '';
}

function serializeReplayXml(replay) {
	const lines = ['<?xml version="1.0" encoding="UTF-8"?>'];
	lines.push(
		`<vibeosReplay schemaVersion="${escapeXml(replay.schemaVersion)}" replayType="${escapeXml(replay.replayType)}" edition="${escapeXml(replay.edition.id)}">`,
	);

	// Edition metadata
	lines.push(`  <edition${serializeAttrs(replay.edition)}>`);
	if (replay.edition.viewport) {
		lines.push(`    <viewport${serializeAttrs(replay.edition.viewport)} />`);
	}
	lines.push('  </edition>');

	// Summary
	lines.push(`  <summary${serializeAttrs(replay.summary)} />`);

	// Stages (boot) or Scenarios (interactive)
	if (replay.stages) {
		lines.push(`  <stages count="${replay.stages.length}">`);
		for (const s of replay.stages) {
			lines.push(
				`    <stage id="${escapeXml(s.id)}" process="${escapeXml(s.process)}" pid="${s.pid}" tid="${s.tid}" startMs="${s.startMs}" endMs="${s.endMs}" apiStartSeq="${s.apiCallRange[0]}" apiEndSeq="${s.apiCallRange[1]}" keyframeCount="${s.keyframeCount}" description="${escapeXml(s.description)}" />`,
			);
		}
		lines.push('  </stages>');
	}

	if (replay.scenarios) {
		lines.push(`  <scenarios count="${replay.scenarios.length}">`);
		for (const sc of replay.scenarios) {
			lines.push(
				`    <scenario id="${escapeXml(sc.id)}" category="${escapeXml(sc.category)}" title="${escapeXml(sc.title)}" startMs="${sc.startMs}" endMs="${sc.endMs}" apiStartSeq="${sc.apiCallRange[0]}" apiEndSeq="${sc.apiCallRange[1]}" eventCount="${sc.eventCount}" keyframeCount="${sc.keyframeCount}" />`,
			);
		}
		lines.push('  </scenarios>');
	}

	// Windows / HWNDs
	lines.push(`  <windows count="${replay.windows.length}">`);
	for (const w of replay.windows) {
		lines.push(
			`    <window hwnd="${escapeXml(w.hwnd)}" order="${w.hwndOrder}" className="${escapeXml(w.className)}" title="${escapeXml(w.title)}" parentHwnd="${escapeXml(w.parentHwnd)}" pid="${w.pid}" tid="${w.tid}" x="${w.rect.x}" y="${w.rect.y}" w="${w.rect.w}" h="${w.rect.h}" style="${escapeXml(w.style)}" exStyle="${escapeXml(w.exStyle)}" createdAtMs="${w.createdAtMs}" />`,
		);
	}
	lines.push('  </windows>');

	// Events (interactive)
	if (replay.events) {
		lines.push(`  <events count="${replay.events.length}">`);
		for (const ev of replay.events) {
			const attrs = serializeAttrs(ev);
			lines.push(`    <event${attrs} />`);
		}
		lines.push('  </events>');
	}

	// Win32 API calls
	lines.push(`  <apiCalls count="${replay.apiCalls.length}">`);
	for (const c of replay.apiCalls) {
		const argsJson = JSON.stringify(c.args);
		lines.push(
			`    <apiCall seq="${c.seq}" tMs="${c.tMs}" stageId="${escapeXml(c.stageId)}" dll="${escapeXml(c.dll)}" api="${escapeXml(c.api)}" hwnd="${escapeXml(c.hwnd)}" result="${escapeXml(c.result)}">${escapeXml(argsJson)}</apiCall>`,
		);
	}
	lines.push('  </apiCalls>');

	// Animation keyframes
	lines.push(`  <keyframes count="${replay.keyframes.length}">`);
	for (const kf of replay.keyframes) {
		const baseAttrs = serializeAttrs(kf);
		const extra = {};
		for (const [k, v] of Object.entries(kf)) {
			if (typeof v === 'object' && v !== null) extra[k] = v;
		}
		if (Object.keys(extra).length > 0) {
			lines.push(`    <keyframe${baseAttrs}>${escapeXml(JSON.stringify(extra))}</keyframe>`);
		} else {
			lines.push(`    <keyframe${baseAttrs} />`);
		}
	}
	lines.push('  </keyframes>');

	lines.push('</vibeosReplay>');
	return lines.join('\n') + '\n';
}

function sha256(content) {
	return crypto.createHash('sha256').update(content).digest('hex');
}

function stripPrivateFields(obj) {
	const out = {};
	for (const [k, v] of Object.entries(obj)) {
		if (!k.startsWith('_')) out[k] = v;
	}
	return out;
}

export function generateEditionReplays(editionId, outDir = DEFAULT_OUT_DIR, includeXml = false) {
	const edition = EDITION_MAP.get(editionId);
	if (!edition) {
		throw new Error(`Unknown edition "${editionId}". Valid editions: ${EDITIONS.map((e) => e.id).join(', ')}`);
	}

	const bootRaw = buildBootReplay(edition);
	const interactiveRaw = buildInteractiveReplay(edition, bootRaw);

	const bootClean = stripPrivateFields(bootRaw);
	const interactiveClean = stripPrivateFields(interactiveRaw);

	const bootJson = JSON.stringify(bootClean, null, 2) + '\n';
	const interactiveJson = JSON.stringify(interactiveClean, null, 2) + '\n';

	const editionDir = path.join(outDir, edition.id);
	fs.mkdirSync(editionDir, { recursive: true });

	const files = [
		{ name: 'boot-sequence.replay.json', content: bootJson },
		{ name: 'interactive-session.replay.json', content: interactiveJson },
	];
	if (includeXml) {
		files.push(
			{ name: 'boot-sequence.replay.xml', content: serializeReplayXml(bootClean) },
			{ name: 'interactive-session.replay.xml', content: serializeReplayXml(interactiveClean) },
		);
	}

	const fileMeta = {};
	for (const f of files) {
		const fullPath = path.join(editionDir, f.name);
		fs.writeFileSync(fullPath, f.content, 'utf8');
		fileMeta[f.name] = {
			path: fullPath,
			bytes: Buffer.byteLength(f.content, 'utf8'),
			sha256: sha256(f.content),
		};
	}

	return {
		edition: edition.id,
		name: edition.name,
		family: edition.family,
		version: edition.version,
		build: edition.build,
		themeName: edition.themeName,
		dwmEnabled: edition.dwmEnabled,
		browser: edition.browser.name,
		boot: {
			stages: bootClean.stages.map((s) => s.id),
			windowCount: bootClean.summary.windowCount,
			apiCallCount: bootClean.summary.apiCallCount,
			keyframeCount: bootClean.summary.keyframeCount,
			durationMs: bootClean.summary.totalDurationMs,
		},
		interactive: {
			scenarios: interactiveClean.scenarios.map((s) => s.id),
			windowCount: interactiveClean.summary.windowCount,
			apiCallCount: interactiveClean.summary.apiCallCount,
			eventCount: interactiveClean.summary.eventCount,
			keyframeCount: interactiveClean.summary.keyframeCount,
			durationMs: interactiveClean.summary.totalDurationMs,
		},
		files: fileMeta,
	};
}

function runWorkerPool(editionIds, outDir, maxWorkers, includeXml = false) {
	const concurrency = Math.max(1, Math.min(maxWorkers, editionIds.length));
	if (concurrency === 1) {
		return Promise.resolve(editionIds.map((id) => generateEditionReplays(id, outDir, includeXml)));
	}

	return new Promise((resolve, reject) => {
		const queue = [...editionIds];
		const results = new Map();
		let active = 0;
		let failed = false;

		const spawnNext = () => {
			if (failed) return;
			while (active < concurrency && queue.length > 0) {
				const editionId = queue.shift();
				active++;
				const worker = new Worker(__filename, {
					workerData: { editionId, outDir, includeXml },
				});
				worker.on('message', (msg) => {
					if (msg && msg.ok) {
						results.set(editionId, msg.result);
					} else {
						failed = true;
						reject(new Error(msg?.error || `Worker failed for ${editionId}`));
					}
				});
				worker.on('error', (err) => {
					if (!failed) {
						failed = true;
						reject(err);
					}
				});
				worker.on('exit', (code) => {
					active--;
					if (code !== 0 && !failed) {
						failed = true;
						reject(new Error(`Worker for ${editionId} exited with code ${code}`));
						return;
					}
					if (!failed && queue.length === 0 && active === 0) {
						resolve(editionIds.map((id) => results.get(id)));
					} else {
						spawnNext();
					}
				});
			}
		};

		spawnNext();
	});
}

function writeIndex(indexPath, outDir, entries, mergeExisting) {
	let byEdition = new Map();
	if (mergeExisting && fs.existsSync(indexPath)) {
		try {
			const prev = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
			if (prev && Array.isArray(prev.editions)) {
				for (const item of prev.editions) {
					byEdition.set(item.edition, item);
				}
			}
		} catch {
			byEdition = new Map();
		}
	}
	for (const entry of entries) {
		byEdition.set(entry.edition, entry);
	}

	const ordered = [];
	for (const ed of EDITIONS) {
		if (byEdition.has(ed.id)) {
			ordered.push(byEdition.get(ed.id));
		}
	}

	let totalFiles = 0;
	let totalBytes = 0;
	for (const item of ordered) {
		const fList = Object.values(item.files);
		totalFiles += fList.length;
		for (const f of fList) totalBytes += f.bytes;
	}

	const indexDoc = {
		schemaVersion: REPLAY_SCHEMA_VERSION,
		cacheDir: outDir,
		editionCount: ordered.length,
		replayFileCount: totalFiles,
		totalBytes,
		editions: ordered,
	};

	fs.mkdirSync(path.dirname(indexPath), { recursive: true });
	fs.writeFileSync(indexPath, JSON.stringify(indexDoc, null, 2) + '\n', 'utf8');
	return indexDoc;
}

function parseArgs(argv) {
	const opts = {
		all: false,
		editions: [],
		outDir: DEFAULT_OUT_DIR,
		indexPath: DEFAULT_INDEX_PATH,
		noIndex: false,
		xml: false,
		workers: Math.min(EDITIONS.length, Math.max(1, os.cpus().length)),
	};

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--all') {
			opts.all = true;
		} else if (arg === '--edition' || arg === '-e') {
			const val = argv[++i];
			if (!val) throw new Error('--edition requires a value');
			for (const part of val.split(',')) {
				const trimmed = part.trim();
				if (trimmed) opts.editions.push(trimmed);
			}
		} else if (arg.startsWith('--edition=')) {
			const val = arg.slice('--edition='.length);
			for (const part of val.split(',')) {
				const trimmed = part.trim();
				if (trimmed) opts.editions.push(trimmed);
			}
		} else if (arg === '--out-dir') {
			opts.outDir = path.resolve(argv[++i]);
		} else if (arg.startsWith('--out-dir=')) {
			opts.outDir = path.resolve(arg.slice('--out-dir='.length));
		} else if (arg === '--index') {
			opts.indexPath = path.resolve(argv[++i]);
		} else if (arg.startsWith('--index=')) {
			opts.indexPath = path.resolve(arg.slice('--index='.length));
		} else if (arg === '--no-index') {
			opts.noIndex = true;
		} else if (arg === '--xml') {
			opts.xml = true;
		} else if (arg === '--workers') {
			opts.workers = Number(argv[++i]) || 1;
		} else if (arg.startsWith('--workers=')) {
			opts.workers = Number(arg.slice('--workers='.length)) || 1;
		} else if (arg === '--help' || arg === '-h') {
			console.log(
				'Usage: node tooling/generate-windows-replays.mjs [--all | --edition <ed>] [--out-dir <dir>] [--index <path>] [--workers <n>] [--xml] [--no-index]',
			);
			process.exit(0);
		} else {
			throw new Error(`Unknown option: ${arg}`);
		}
	}

	if (!opts.all && opts.editions.length === 0) {
		opts.all = true;
	}
	return opts;
}

if (!isMainThread && workerData && workerData.editionId) {
	try {
		const result = generateEditionReplays(
			workerData.editionId,
			workerData.outDir,
			Boolean(workerData.includeXml),
		);
		parentPort.postMessage({ ok: true, result });
	} catch (err) {
		parentPort.postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) });
	}
} else if (isMainThread && path.resolve(process.argv[1] || '') === __filename) {
	const t0 = performance.now();
	const opts = parseArgs(process.argv.slice(2));
	const targetEditions = opts.all ? EDITIONS.map((e) => e.id) : [...new Set(opts.editions)];

	for (const id of targetEditions) {
		if (!EDITION_MAP.has(id)) {
			console.error(`Unknown edition "${id}". Valid editions: ${EDITIONS.map((e) => e.id).join(', ')}`);
			process.exit(1);
		}
	}

	const entries = await runWorkerPool(targetEditions, opts.outDir, opts.workers, opts.xml);
	let indexDoc = null;
	if (!opts.noIndex) {
		indexDoc = writeIndex(opts.indexPath, opts.outDir, entries, !opts.all);
	}

	const elapsedMs = Math.round(performance.now() - t0);
	const fileCount = entries.reduce((acc, e) => acc + Object.keys(e.files).length, 0);
	console.log(
		JSON.stringify({
			ok: true,
			editionsGenerated: entries.length,
			replaysGenerated: fileCount,
			outDir: opts.outDir,
			indexPath: opts.noIndex ? null : opts.indexPath,
			indexEditions: indexDoc ? indexDoc.editionCount : null,
			elapsedMs,
		}),
	);
}
