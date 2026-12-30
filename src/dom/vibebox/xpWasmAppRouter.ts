// Zero-emulation Windows XP WASM App Router.
// Maps compiled zero-import WASM Windows XP apps and WebView/V8-to-WASM hosted apps
// directly to native WASM execution so x86 CPU emulation is only used for unported
// third-party executables or when explicitly forced via localStorage.

export const FORCE_X86_EMULATION_FLAG = 'vibebox.forceX86Emulation';

export type XpAppRouteKind = 'native-wasm' | 'webview-wasm';

export interface XpWasmAppRoute {
	readonly mode: 'wasm';
	readonly exe: string;
	readonly moduleUrl: string;
	readonly kind: XpAppRouteKind;
	readonly runtime: 'vibe-wasm' | 'ComWebViewDomHost+V8Js2WasmRuntime';
}

export interface XpEmulateAppRoute {
	readonly mode: 'emulate';
	readonly exe: string;
	readonly reason: 'no-wasm-port' | 'forced-x86-emulation';
}

export type XpAppRoute = XpWasmAppRoute | XpEmulateAppRoute;

interface CompiledAppEntry {
	readonly moduleUrl: string;
	readonly kind: XpAppRouteKind;
	readonly runtime: 'vibe-wasm' | 'ComWebViewDomHost+V8Js2WasmRuntime';
}

const NATIVE_WASM_XP_APPS: Readonly<Record<string, CompiledAppEntry>> = {
	'explorer.exe': { moduleUrl: '/vibedos-wasm/vibe-explorer.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'iexplore.exe': { moduleUrl: '/vibedos-wasm/vibe-iexplore.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'notepad.exe': { moduleUrl: '/vibedos-wasm/vibe-notepad.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'calc.exe': { moduleUrl: '/vibedos-wasm/vibe-calc.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'mspaint.exe': { moduleUrl: '/vibedos-wasm/vibe-mspaint.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'cmd.exe': { moduleUrl: '/vibedos-wasm/vibe-cmd.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'taskmgr.exe': { moduleUrl: '/vibedos-wasm/vibe-taskmgr.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'regedit.exe': { moduleUrl: '/vibedos-wasm/vibe-regedit.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'charmap.exe': { moduleUrl: '/vibedos-wasm/vibe-charmap.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'winver.exe': { moduleUrl: '/vibedos-wasm/vibe-winver.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'clipbrd.exe': { moduleUrl: '/vibedos-wasm/vibe-clipbrd.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'sndvol32.exe': { moduleUrl: '/vibedos-wasm/vibe-sndvol.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'mplay32.exe': { moduleUrl: '/vibedos-wasm/vibe-mplay.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wmplayer.exe': { moduleUrl: '/vibedos-wasm/vibe-wmplayer.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'moviemk.exe': { moduleUrl: '/vibedos-wasm/vibe-moviemk.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'winmine.exe': { moduleUrl: '/vibedos-wasm/vibe-winmine.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'freecell.exe': { moduleUrl: '/vibedos-wasm/vibe-freecell.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'sol.exe': { moduleUrl: '/vibedos-wasm/vibe-sol.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'spider.exe': { moduleUrl: '/vibedos-wasm/vibe-spider.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'mshearts.exe': { moduleUrl: '/vibedos-wasm/vibe-mshearts.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wordpad.exe': { moduleUrl: '/vibedos-wasm/vibe-wordpad.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'dxdiag.exe': { moduleUrl: '/vibedos-wasm/vibe-dxdiag.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'sndrec32.exe': { moduleUrl: '/vibedos-wasm/vibe-sndrec.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'magnify.exe': { moduleUrl: '/vibedos-wasm/vibe-magnify.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'osk.exe': { moduleUrl: '/vibedos-wasm/vibe-osk.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'dwm.exe': { moduleUrl: '/vibedos-wasm/vibe-dwm.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'msedge.exe': { moduleUrl: '/vibedos-wasm/vibe-edge.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'edge.exe': { moduleUrl: '/vibedos-wasm/vibe-edge.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	// Windows 3.1 & cross-era classic programs (zero-import WASM).
	'progman.exe': { moduleUrl: '/vibedos-wasm/vibe-win31.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'control.exe': { moduleUrl: '/vibedos-wasm/vibe-win31.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'winfile.exe': { moduleUrl: '/vibedos-wasm/vibe-win31-apps.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'write.exe': { moduleUrl: '/vibedos-wasm/vibe-win31-apps.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'calendar.exe': { moduleUrl: '/vibedos-wasm/vibe-win31-apps.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'cardfile.exe': { moduleUrl: '/vibedos-wasm/vibe-win31-apps.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'clock.exe': { moduleUrl: '/vibedos-wasm/vibe-win31-apps.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'winhelp.exe': { moduleUrl: '/vibedos-wasm/vibe-win31-apps.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'winhlp32.exe': { moduleUrl: '/vibedos-wasm/vibe-win31-apps.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'pifedit.exe': { moduleUrl: '/vibedos-wasm/vibe-win31-apps.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'recorder.exe': { moduleUrl: '/vibedos-wasm/vibe-win31-apps.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'terminal.exe': { moduleUrl: '/vibedos-wasm/vibe-win31-apps.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'sysedit.exe': { moduleUrl: '/vibedos-wasm/vibe-win31-apps.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'pbrush.exe': { moduleUrl: '/vibedos-wasm/vibe-mspaint.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'reversi.exe': { moduleUrl: '/vibedos-wasm/nt51-reversi.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'winchat.exe': { moduleUrl: '/vibedos-wasm/nt51-winchat.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	// Windows NT 3.5 (782) & Windows 2000 (2195) admin/system tools (zero-import WASM).
	'taskman.exe': { moduleUrl: '/vibedos-wasm/vibe-nt35.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'musrmgr.exe': { moduleUrl: '/vibedos-wasm/vibe-nt-admin.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'lusrmgr.exe': { moduleUrl: '/vibedos-wasm/vibe-nt-admin.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'windisk.exe': { moduleUrl: '/vibedos-wasm/vibe-nt-admin.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'diskmgmt.exe': { moduleUrl: '/vibedos-wasm/vibe-nt-admin.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'eventvwr.exe': { moduleUrl: '/vibedos-wasm/vibe-nt-admin.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'perfmon.exe': { moduleUrl: '/vibedos-wasm/vibe-nt-admin.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'winmsd.exe': { moduleUrl: '/vibedos-wasm/vibe-nt-admin.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'msinfo32.exe': { moduleUrl: '/vibedos-wasm/vibe-nt-admin.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'regedt32.exe': { moduleUrl: '/vibedos-wasm/vibe-nt-admin.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'mmc.exe': { moduleUrl: '/vibedos-wasm/vibe-nt-admin.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'ntbackup.exe': { moduleUrl: '/vibedos-wasm/vibe-nt-admin.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	// Windows CE 3.0..8.0 kernel & bundled apps (zero-import WASM).
	'gwes.exe': { moduleUrl: '/vibedos-wasm/vibe-wince.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'iesample.exe': { moduleUrl: '/vibedos-wasm/vibe-wince-apps.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'pword.exe': { moduleUrl: '/vibedos-wasm/vibe-wince-apps.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'pxl.exe': { moduleUrl: '/vibedos-wasm/vibe-wince-apps.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'activesync.exe': { moduleUrl: '/vibedos-wasm/vibe-wince-apps.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	// Windows 10 build 14354 Shared Source modern shell hosts (zero-import WASM).
	// Route shellexperiencehost.exe to the lifted Win10 PE32 WASM binary (8.49 MB)
	// rather than the 17 KB vibe-win10.wasm SSK kernel helper module.
	'shellexperiencehost.exe': { moduleUrl: '/vibedos-wasm/win10/ShellExperienceHost.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'startmenuexperiencehost.exe': { moduleUrl: '/vibedos-wasm/vibe-win10.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'searchui.exe': { moduleUrl: '/vibedos-wasm/vibe-win10.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'applicationframehost.exe': { moduleUrl: '/vibedos-wasm/vibe-win10.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'systemsettings.exe': { moduleUrl: '/vibedos-wasm/vibe-win10.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'powershell.exe': { moduleUrl: '/vibedos-wasm/vibe-win10.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	// MS-DOS 3.30 / 6.00 utilities & drivers (zero-import WASM).
	'command.exe': { moduleUrl: '/vibedos-wasm/vibe-dos330.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'fdisk.exe': { moduleUrl: '/vibedos-wasm/vibe-dos330.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'chkdsk.exe': { moduleUrl: '/vibedos-wasm/vibe-dos330.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'dblspace.exe': { moduleUrl: '/vibedos-wasm/vibe-dos60.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'memmaker.exe': { moduleUrl: '/vibedos-wasm/vibe-dos60.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'smartdrv.exe': { moduleUrl: '/vibedos-wasm/vibe-dos60.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'dosshell.exe': { moduleUrl: '/vibedos-wasm/vibe-dos-utils.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'edit.exe': { moduleUrl: '/vibedos-wasm/vibe-dos-utils.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'qbasic.exe': { moduleUrl: '/vibedos-wasm/vibe-dos-utils.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'defrag.exe': { moduleUrl: '/vibedos-wasm/vibe-dos-utils.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'scandisk.exe': { moduleUrl: '/vibedos-wasm/vibe-dos-utils.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'mscdex.exe': { moduleUrl: '/vibedos-wasm/vibe-dos-utils.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	// Windows 95 lifted PE32/NE WASM apps.
	'win95-calc.exe': { moduleUrl: '/vibedos-wasm/legacy/win95/calc.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win95-explorer.exe': { moduleUrl: '/vibedos-wasm/legacy/win95/explorer.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win95-mspaint.exe': { moduleUrl: '/vibedos-wasm/legacy/win95/mspaint.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win95-notepad.exe': { moduleUrl: '/vibedos-wasm/legacy/win95/notepad.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win95-progman.exe': { moduleUrl: '/vibedos-wasm/legacy/win95/progman.ne.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win95-sol.exe': { moduleUrl: '/vibedos-wasm/legacy/win95/sol.ne.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win95-winfile.exe': { moduleUrl: '/vibedos-wasm/legacy/win95/winfile.ne.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win95-winmine.exe': { moduleUrl: '/vibedos-wasm/legacy/win95/winmine.ne.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	// Windows Me lifted PE32/NE WASM apps.
	'winme-calc.exe': { moduleUrl: '/vibedos-wasm/legacy/winme/calc.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'winme-explorer.exe': { moduleUrl: '/vibedos-wasm/legacy/winme/explorer.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'winme-moviemk.exe': { moduleUrl: '/vibedos-wasm/legacy/winme/moviemk.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'winme-mspaint.exe': { moduleUrl: '/vibedos-wasm/legacy/winme/mspaint.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'winme-notepad.exe': { moduleUrl: '/vibedos-wasm/legacy/winme/notepad.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'winme-progman.exe': { moduleUrl: '/vibedos-wasm/legacy/winme/progman.ne.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'winme-rstrui.exe': { moduleUrl: '/vibedos-wasm/legacy/winme/rstrui.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'winme-winfile.exe': { moduleUrl: '/vibedos-wasm/legacy/winme/winfile.ne.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	// Windows NT 4.0 lifted PE32 WASM apps.
	'winnt4-calc.exe': { moduleUrl: '/vibedos-wasm/legacy/winnt4/calc.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'winnt4-cmd.exe': { moduleUrl: '/vibedos-wasm/legacy/winnt4/cmd.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'winnt4-explorer.exe': { moduleUrl: '/vibedos-wasm/legacy/winnt4/explorer.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'winnt4-notepad.exe': { moduleUrl: '/vibedos-wasm/legacy/winnt4/notepad.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'winnt4-progman.exe': { moduleUrl: '/vibedos-wasm/legacy/winnt4/progman.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'winnt4-regedit.exe': { moduleUrl: '/vibedos-wasm/legacy/winnt4/regedit.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'winnt4-taskmgr.exe': { moduleUrl: '/vibedos-wasm/legacy/winnt4/taskmgr.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'winnt4-winfile.exe': { moduleUrl: '/vibedos-wasm/legacy/winnt4/winfile.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'winnt4-mspaint.exe': { moduleUrl: '/vibedos-wasm/legacy/winnt4/mspaint.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	// Windows Vista SP1 (TinyVista Rev02) lifted PE32 WASM apps.
	'vista-notepad.exe': { moduleUrl: '/vibedos-wasm/vista/notepad.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'vista-calc.exe': { moduleUrl: '/vibedos-wasm/vista/calc.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'vista-charmap.exe': { moduleUrl: '/vibedos-wasm/vista/charmap.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'vista-mspaint.exe': { moduleUrl: '/vibedos-wasm/vista/mspaint.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'vista-cmd.exe': { moduleUrl: '/vibedos-wasm/vista/cmd.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'vista-taskmgr.exe': { moduleUrl: '/vibedos-wasm/vista/taskmgr.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'vista-regedit.exe': { moduleUrl: '/vibedos-wasm/vista/regedit.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'vista-control.exe': { moduleUrl: '/vibedos-wasm/vista/control.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'vista-wordpad.exe': { moduleUrl: '/vibedos-wasm/vista/wordpad.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'vista-iexplore.exe': { moduleUrl: '/vibedos-wasm/vista/iexplore.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'vista-mmc.exe': { moduleUrl: '/vibedos-wasm/vista/mmc.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'vista-mstsc.exe': { moduleUrl: '/vibedos-wasm/vista/mstsc.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'vista-sndvol.exe': { moduleUrl: '/vibedos-wasm/vista/sndvol.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'vista-snippingtool.exe': { moduleUrl: '/vibedos-wasm/vista/snippingtool.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'vista-explorer.exe': { moduleUrl: '/vibedos-wasm/vista/explorer.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'vista-dwm.exe': { moduleUrl: '/vibedos-wasm/vista/dwm.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'vista-wmplayer.exe': { moduleUrl: '/vibedos-wasm/vista/wmplayer.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	// Windows 1.01 lifted NE WASM apps.
	'win101-calc.exe': { moduleUrl: '/vibedos-wasm/win101/calc.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win101-calendar.exe': { moduleUrl: '/vibedos-wasm/win101/calendar.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win101-cardfile.exe': { moduleUrl: '/vibedos-wasm/win101/cardfile.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win101-clipbrd.exe': { moduleUrl: '/vibedos-wasm/win101/clipbrd.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win101-clock.exe': { moduleUrl: '/vibedos-wasm/win101/clock.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win101-control.exe': { moduleUrl: '/vibedos-wasm/win101/control.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win101-msdosd.exe': { moduleUrl: '/vibedos-wasm/win101/msdosd.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win101-notepad.exe': { moduleUrl: '/vibedos-wasm/win101/notepad.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win101-paint.exe': { moduleUrl: '/vibedos-wasm/win101/paint.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win101-reversi.exe': { moduleUrl: '/vibedos-wasm/win101/reversi.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win101-spooler.exe': { moduleUrl: '/vibedos-wasm/win101/spooler.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win101-terminal.exe': { moduleUrl: '/vibedos-wasm/win101/terminal.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win101-write.exe': { moduleUrl: '/vibedos-wasm/win101/write.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	// Windows 2.03 lifted NE WASM apps.
	'win203-calc.exe': { moduleUrl: '/vibedos-wasm/win203/calc.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win203-calendar.exe': { moduleUrl: '/vibedos-wasm/win203/calendar.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win203-cardfile.exe': { moduleUrl: '/vibedos-wasm/win203/cardfile.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win203-clipbrd.exe': { moduleUrl: '/vibedos-wasm/win203/clipbrd.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win203-clock.exe': { moduleUrl: '/vibedos-wasm/win203/clock.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win203-control.exe': { moduleUrl: '/vibedos-wasm/win203/control.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win203-cvtpaint.exe': { moduleUrl: '/vibedos-wasm/win203/cvtpaint.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win203-notepad.exe': { moduleUrl: '/vibedos-wasm/win203/notepad.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win203-paint.exe': { moduleUrl: '/vibedos-wasm/win203/paint.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win203-pifedit.exe': { moduleUrl: '/vibedos-wasm/win203/pifedit.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win203-reversi.exe': { moduleUrl: '/vibedos-wasm/win203/reversi.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win203-spooler.exe': { moduleUrl: '/vibedos-wasm/win203/spooler.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win203-terminal.exe': { moduleUrl: '/vibedos-wasm/win203/terminal.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win203-write.exe': { moduleUrl: '/vibedos-wasm/win203/write.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	// Windows 3.0 lifted NE WASM apps.
	'win30-calc.exe': { moduleUrl: '/vibedos-wasm/win30/calc.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win30-calendar.exe': { moduleUrl: '/vibedos-wasm/win30/calendar.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win30-cardfile.exe': { moduleUrl: '/vibedos-wasm/win30/cardfile.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win30-clipbrd.exe': { moduleUrl: '/vibedos-wasm/win30/clipbrd.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win30-clock.exe': { moduleUrl: '/vibedos-wasm/win30/clock.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win30-control.exe': { moduleUrl: '/vibedos-wasm/win30/control.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win30-notepad.exe': { moduleUrl: '/vibedos-wasm/win30/notepad.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win30-pbrush.exe': { moduleUrl: '/vibedos-wasm/win30/pbrush.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win30-printman.exe': { moduleUrl: '/vibedos-wasm/win30/printman.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win30-progman.exe': { moduleUrl: '/vibedos-wasm/win30/progman.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win30-recorder.exe': { moduleUrl: '/vibedos-wasm/win30/recorder.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win30-reversi.exe': { moduleUrl: '/vibedos-wasm/win30/reversi.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win30-sol.exe': { moduleUrl: '/vibedos-wasm/win30/sol.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win30-sysedit.exe': { moduleUrl: '/vibedos-wasm/win30/sysedit.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win30-terminal.exe': { moduleUrl: '/vibedos-wasm/win30/terminal.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win30-winfile.exe': { moduleUrl: '/vibedos-wasm/win30/winfile.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win30-winver.exe': { moduleUrl: '/vibedos-wasm/win30/winver.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win30-write.exe': { moduleUrl: '/vibedos-wasm/win30/write.exe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	// Windows 7 lifted PE32 WASM apps.
	'win7-calc.exe': { moduleUrl: '/vibedos-wasm/win7/calc.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win7-charmap.exe': { moduleUrl: '/vibedos-wasm/win7/charmap.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win7-cmd.exe': { moduleUrl: '/vibedos-wasm/win7/cmd.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win7-conhost.exe': { moduleUrl: '/vibedos-wasm/win7/conhost.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win7-control.exe': { moduleUrl: '/vibedos-wasm/win7/control.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win7-dwm.exe': { moduleUrl: '/vibedos-wasm/win7/dwm.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win7-explorer.exe': { moduleUrl: '/vibedos-wasm/win7/explorer.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win7-iexplore.exe': { moduleUrl: '/vibedos-wasm/win7/iexplore.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win7-magnify.exe': { moduleUrl: '/vibedos-wasm/win7/magnify.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win7-mmc.exe': { moduleUrl: '/vibedos-wasm/win7/mmc.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win7-mspaint.exe': { moduleUrl: '/vibedos-wasm/win7/mspaint.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win7-mstsc.exe': { moduleUrl: '/vibedos-wasm/win7/mstsc.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win7-notepad.exe': { moduleUrl: '/vibedos-wasm/win7/notepad.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win7-osk.exe': { moduleUrl: '/vibedos-wasm/win7/osk.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win7-regedit.exe': { moduleUrl: '/vibedos-wasm/win7/regedit.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win7-sndvol.exe': { moduleUrl: '/vibedos-wasm/win7/sndvol.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win7-snippingtool.exe': { moduleUrl: '/vibedos-wasm/win7/snippingtool.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win7-taskmgr.exe': { moduleUrl: '/vibedos-wasm/win7/taskmgr.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win7-wmplayer.exe': { moduleUrl: '/vibedos-wasm/win7/wmplayer.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win7-wordpad.exe': { moduleUrl: '/vibedos-wasm/win7/wordpad.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	// Windows 8.1 lifted PE32 WASM apps.
	'win81-cmd.exe': { moduleUrl: '/vibedos-wasm/win81/cmd.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win81-conhost.exe': { moduleUrl: '/vibedos-wasm/win81/conhost.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win81-control.exe': { moduleUrl: '/vibedos-wasm/win81/control.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win81-csrss.exe': { moduleUrl: '/vibedos-wasm/win81/csrss.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win81-dwm.exe': { moduleUrl: '/vibedos-wasm/win81/dwm.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win81-explorer.exe': { moduleUrl: '/vibedos-wasm/win81/explorer.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win81-mmc.exe': { moduleUrl: '/vibedos-wasm/win81/mmc.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win81-mspaint.exe': { moduleUrl: '/vibedos-wasm/win81/mspaint.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win81-notepad.exe': { moduleUrl: '/vibedos-wasm/win81/notepad.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win81-regedit.exe': { moduleUrl: '/vibedos-wasm/win81/regedit.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win81-smss.exe': { moduleUrl: '/vibedos-wasm/win81/smss.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win81-sndvol.exe': { moduleUrl: '/vibedos-wasm/win81/sndvol.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win81-taskmgr.exe': { moduleUrl: '/vibedos-wasm/win81/taskmgr.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win81-wordpad.exe': { moduleUrl: '/vibedos-wasm/win81/wordpad.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	// Windows 10 lifted PE32 WASM apps.
	'win10-calc.exe': { moduleUrl: '/vibedos-wasm/win10/calc.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win10-cmd.exe': { moduleUrl: '/vibedos-wasm/win10/cmd.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win10-conhost.exe': { moduleUrl: '/vibedos-wasm/win10/conhost.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win10-control.exe': { moduleUrl: '/vibedos-wasm/win10/control.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win10-dwm.exe': { moduleUrl: '/vibedos-wasm/win10/dwm.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win10-explorer.exe': { moduleUrl: '/vibedos-wasm/win10/explorer.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win10-mmc.exe': { moduleUrl: '/vibedos-wasm/win10/mmc.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win10-mspaint.exe': { moduleUrl: '/vibedos-wasm/win10/mspaint.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win10-notepad.exe': { moduleUrl: '/vibedos-wasm/win10/notepad.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win10-regedit.exe': { moduleUrl: '/vibedos-wasm/win10/regedit.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win10-shellexperiencehost.exe': { moduleUrl: '/vibedos-wasm/win10/ShellExperienceHost.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win10-sndvol.exe': { moduleUrl: '/vibedos-wasm/win10/sndvol.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win10-taskmgr.exe': { moduleUrl: '/vibedos-wasm/win10/taskmgr.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win10-wordpad.exe': { moduleUrl: '/vibedos-wasm/win10/wordpad.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	// Windows 11 lifted PE32+ WASM apps.
	'win11-calc.exe': { moduleUrl: '/vibedos-wasm/win11/calc.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win11-charmap.exe': { moduleUrl: '/vibedos-wasm/win11/charmap.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win11-cmd.exe': { moduleUrl: '/vibedos-wasm/win11/cmd.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win11-conhost.exe': { moduleUrl: '/vibedos-wasm/win11/conhost.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win11-control.exe': { moduleUrl: '/vibedos-wasm/win11/control.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win11-dwm.exe': { moduleUrl: '/vibedos-wasm/win11/dwm.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win11-explorer.exe': { moduleUrl: '/vibedos-wasm/win11/explorer.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win11-magnify.exe': { moduleUrl: '/vibedos-wasm/win11/magnify.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win11-mmc.exe': { moduleUrl: '/vibedos-wasm/win11/mmc.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win11-msedge.exe': { moduleUrl: '/vibedos-wasm/win11/msedge.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win11-mspaint.exe': { moduleUrl: '/vibedos-wasm/win11/mspaint.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win11-mstsc.exe': { moduleUrl: '/vibedos-wasm/win11/mstsc.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win11-notepad.exe': { moduleUrl: '/vibedos-wasm/win11/notepad.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win11-osk.exe': { moduleUrl: '/vibedos-wasm/win11/osk.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win11-powershell.exe': { moduleUrl: '/vibedos-wasm/win11/powershell.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win11-regedit.exe': { moduleUrl: '/vibedos-wasm/win11/regedit.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win11-shellexperiencehost.exe': { moduleUrl: '/vibedos-wasm/win11/ShellExperienceHost.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win11-sndvol.exe': { moduleUrl: '/vibedos-wasm/win11/sndvol.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win11-startmenuexperiencehost.exe': { moduleUrl: '/vibedos-wasm/win11/StartMenuExperienceHost.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win11-taskmgr.exe': { moduleUrl: '/vibedos-wasm/win11/taskmgr.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'win11-wordpad.exe': { moduleUrl: '/vibedos-wasm/win11/wordpad.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	// Windows CE 1.00..8.00 lifted EXE/CPL WASM modules (92 files, 23 unique names on disk under
	// public/vibedos-wasm/wince/; 19 newly routed beyond gwes/iesample/pword/pxl per exe-hunt-4 #47).
	// These modules import env.vibe_fallback (and env.vibe_hle_call when IAT-backed) via vibe-exe2c.
	// The 71 lifted WinCE DLLs (14 unique names) are excluded from this EXE route table.
	'wince100-filesys.exe': { moduleUrl: '/vibedos-wasm/wince/ce100/filesys.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince100-htmlview.exe': { moduleUrl: '/vibedos-wasm/wince/ce100/htmlview.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince100-iexplore.exe': { moduleUrl: '/vibedos-wasm/wince/ce100/htmlview.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince100-peghelp.exe': { moduleUrl: '/vibedos-wasm/wince/ce100/peghelp.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince100-shell32.exe': { moduleUrl: '/vibedos-wasm/wince/ce100/shell32.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince200-ctlpnl.exe': { moduleUrl: '/vibedos-wasm/wince/ce200/ctlpnl.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince200-device.exe': { moduleUrl: '/vibedos-wasm/wince/ce200/device.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince200-explorem.exe': { moduleUrl: '/vibedos-wasm/wince/ce200/explorem.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince200-filesys.exe': { moduleUrl: '/vibedos-wasm/wince/ce200/filesys.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince200-htmlview.exe': { moduleUrl: '/vibedos-wasm/wince/ce200/htmlview.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince200-peghelp.exe': { moduleUrl: '/vibedos-wasm/wince/ce200/peghelp.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince211-calc.exe': { moduleUrl: '/vibedos-wasm/wince/ce211/calc.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince211-ceshell.exe': { moduleUrl: '/vibedos-wasm/wince/ce211/ceshell.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince211-cmd.exe': { moduleUrl: '/vibedos-wasm/wince/ce211/cmd.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince211-ctlpnl.exe': { moduleUrl: '/vibedos-wasm/wince/ce211/ctlpnl.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince211-device.exe': { moduleUrl: '/vibedos-wasm/wince/ce211/device.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince211-explorer.exe': { moduleUrl: '/vibedos-wasm/wince/ce211/explorer.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince211-filesys.exe': { moduleUrl: '/vibedos-wasm/wince/ce211/filesys.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince211-gwes.exe': { moduleUrl: '/vibedos-wasm/wince/ce211/gwes.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince211-htmlview.exe': { moduleUrl: '/vibedos-wasm/wince/ce211/htmlview.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince211-iexplore.exe': { moduleUrl: '/vibedos-wasm/wince/ce211/iexplore.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince211-nk.exe': { moduleUrl: '/vibedos-wasm/wince/ce211/nk.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince211-peghelp.exe': { moduleUrl: '/vibedos-wasm/wince/ce211/peghelp.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince211-pword.exe': { moduleUrl: '/vibedos-wasm/wince/ce211/pword.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince211-pxl.exe': { moduleUrl: '/vibedos-wasm/wince/ce211/pxl.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince211-shell.exe': { moduleUrl: '/vibedos-wasm/wince/ce211/shell.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince211-solitare.exe': { moduleUrl: '/vibedos-wasm/wince/ce211/solitare.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince300-calc.exe': { moduleUrl: '/vibedos-wasm/wince/ce300/calc.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince300-cmd.exe': { moduleUrl: '/vibedos-wasm/wince/ce300/cmd.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince300-ctlpnl.exe': { moduleUrl: '/vibedos-wasm/wince/ce300/ctlpnl.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince300-device.exe': { moduleUrl: '/vibedos-wasm/wince/ce300/device.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince300-explorer.exe': { moduleUrl: '/vibedos-wasm/wince/ce300/explorer.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince300-filesys.exe': { moduleUrl: '/vibedos-wasm/wince/ce300/filesys.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince300-gwes.exe': { moduleUrl: '/vibedos-wasm/wince/ce300/gwes.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince300-htmlview.exe': { moduleUrl: '/vibedos-wasm/wince/ce300/htmlview.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince300-iexplore.exe': { moduleUrl: '/vibedos-wasm/wince/ce300/iexplore.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince300-nk.exe': { moduleUrl: '/vibedos-wasm/wince/ce300/nk.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince300-peghelp.exe': { moduleUrl: '/vibedos-wasm/wince/ce300/peghelp.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince300-pword.exe': { moduleUrl: '/vibedos-wasm/wince/ce300/pword.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince300-pxl.exe': { moduleUrl: '/vibedos-wasm/wince/ce300/pxl.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince300-shell.exe': { moduleUrl: '/vibedos-wasm/wince/ce300/shell.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince300-solitare.exe': { moduleUrl: '/vibedos-wasm/wince/ce300/solitare.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince420-ctlpnl.exe': { moduleUrl: '/vibedos-wasm/wince/ce420/ctlpnl.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince420-device.exe': { moduleUrl: '/vibedos-wasm/wince/ce420/device.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince420-explorer.exe': { moduleUrl: '/vibedos-wasm/wince/ce420/explorer.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince420-filesys.exe': { moduleUrl: '/vibedos-wasm/wince/ce420/filesys.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince420-gwes.exe': { moduleUrl: '/vibedos-wasm/wince/ce420/gwes.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince420-htmlview.exe': { moduleUrl: '/vibedos-wasm/wince/ce420/htmlview.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince420-iexplore.exe': { moduleUrl: '/vibedos-wasm/wince/ce420/iexplore.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince420-nk.exe': { moduleUrl: '/vibedos-wasm/wince/ce420/nk.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince420-peghelp.exe': { moduleUrl: '/vibedos-wasm/wince/ce420/peghelp.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince420-services.exe': { moduleUrl: '/vibedos-wasm/wince/ce420/services.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince500-cmd.exe': { moduleUrl: '/vibedos-wasm/wince/ce500/cmd.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince500-ctlpnl.exe': { moduleUrl: '/vibedos-wasm/wince/ce500/ctlpnl.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince500-device.exe': { moduleUrl: '/vibedos-wasm/wince/ce500/device.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince500-devmgr.exe': { moduleUrl: '/vibedos-wasm/wince/ce500/devmgr.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince500-explorer.exe': { moduleUrl: '/vibedos-wasm/wince/ce500/explorer.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince500-filesys.exe': { moduleUrl: '/vibedos-wasm/wince/ce500/filesys.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince500-gwes.exe': { moduleUrl: '/vibedos-wasm/wince/ce500/gwes.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince500-htmlview.exe': { moduleUrl: '/vibedos-wasm/wince/ce500/htmlview.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince500-iesample.exe': { moduleUrl: '/vibedos-wasm/wince/ce500/iesample.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince500-iexplore.exe': { moduleUrl: '/vibedos-wasm/wince/ce500/iexplore.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince500-nk.exe': { moduleUrl: '/vibedos-wasm/wince/ce500/nk.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince500-peghelp.exe': { moduleUrl: '/vibedos-wasm/wince/ce500/peghelp.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince500-pword.exe': { moduleUrl: '/vibedos-wasm/wince/ce500/pword.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince500-shell.exe': { moduleUrl: '/vibedos-wasm/wince/ce500/shell.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince600-cmd.exe': { moduleUrl: '/vibedos-wasm/wince/ce600/cmd.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince600-ctlpnl.exe': { moduleUrl: '/vibedos-wasm/wince/ce600/ctlpnl.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince600-device.exe': { moduleUrl: '/vibedos-wasm/wince/ce600/device.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince600-devmgr.exe': { moduleUrl: '/vibedos-wasm/wince/ce600/devmgr.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince600-explorer.exe': { moduleUrl: '/vibedos-wasm/wince/ce600/explorer.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince600-filesys.exe': { moduleUrl: '/vibedos-wasm/wince/ce600/filesys.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince600-gwes.exe': { moduleUrl: '/vibedos-wasm/wince/ce600/gwes.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince600-iesample.exe': { moduleUrl: '/vibedos-wasm/wince/ce600/iesample.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince600-nk.exe': { moduleUrl: '/vibedos-wasm/wince/ce600/nk.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince600-services.exe': { moduleUrl: '/vibedos-wasm/wince/ce600/services.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince600-shell.exe': { moduleUrl: '/vibedos-wasm/wince/ce600/shell.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince700-ceshell.exe': { moduleUrl: '/vibedos-wasm/wince/ce700/ceshell.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince700-cetsc.exe': { moduleUrl: '/vibedos-wasm/wince/ce700/cetsc.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince700-cmd.exe': { moduleUrl: '/vibedos-wasm/wince/ce700/cmd.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince700-compositor.exe': { moduleUrl: '/vibedos-wasm/wince/ce700/compositor.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince700-ctlpnl.exe': { moduleUrl: '/vibedos-wasm/wince/ce700/ctlpnl.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince700-device.exe': { moduleUrl: '/vibedos-wasm/wince/ce700/device.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince700-devmgr.exe': { moduleUrl: '/vibedos-wasm/wince/ce700/devmgr.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince700-explorer.exe': { moduleUrl: '/vibedos-wasm/wince/ce700/explorer.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince700-filesys.exe': { moduleUrl: '/vibedos-wasm/wince/ce700/filesys.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince700-gwes.exe': { moduleUrl: '/vibedos-wasm/wince/ce700/gwes.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince700-ieframe.exe': { moduleUrl: '/vibedos-wasm/wince/ce700/ieframe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince700-iesample.exe': { moduleUrl: '/vibedos-wasm/wince/ce700/iesample.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince700-nk.exe': { moduleUrl: '/vibedos-wasm/wince/ce700/nk.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince700-peghelp.exe': { moduleUrl: '/vibedos-wasm/wince/ce700/peghelp.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince700-pword.exe': { moduleUrl: '/vibedos-wasm/wince/ce700/pword.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince700-services.exe': { moduleUrl: '/vibedos-wasm/wince/ce700/services.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince800-cmd.exe': { moduleUrl: '/vibedos-wasm/wince/ce800/cmd.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince800-ctlpnl2.exe': { moduleUrl: '/vibedos-wasm/wince/ce800/ctlpnl2.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince800-device.exe': { moduleUrl: '/vibedos-wasm/wince/ce800/device.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince800-devmgr.exe': { moduleUrl: '/vibedos-wasm/wince/ce800/devmgr.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince800-filesys.exe': { moduleUrl: '/vibedos-wasm/wince/ce800/filesys.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince800-gwes.exe': { moduleUrl: '/vibedos-wasm/wince/ce800/gwes.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince800-htmlview.exe': { moduleUrl: '/vibedos-wasm/wince/ce800/htmlview.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	// CE 8.00 ships ieframe.wasm and htmlview.wasm without a separate iesample.wasm.
	'wince800-iesample.exe': { moduleUrl: '/vibedos-wasm/wince/ce800/ieframe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince800-iexplore.exe': { moduleUrl: '/vibedos-wasm/wince/ce800/ieframe.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince800-minshell.exe': { moduleUrl: '/vibedos-wasm/wince/ce800/minshell.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince800-nk.exe': { moduleUrl: '/vibedos-wasm/wince/ce800/nk.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wince800-services.exe': { moduleUrl: '/vibedos-wasm/wince/ce800/services.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	// WebView / V8-to-WASM hosted modern apps (no x86 emulator required).
	'claude.exe': {
		moduleUrl: '/vibedos-wasm/vibe-iexplore.wasm',
		kind: 'webview-wasm',
		runtime: 'ComWebViewDomHost+V8Js2WasmRuntime',
	},
	'antigravity.exe': {
		moduleUrl: '/vibedos-wasm/vibe-iexplore.wasm',
		kind: 'webview-wasm',
		runtime: 'ComWebViewDomHost+V8Js2WasmRuntime',
	},
	'darkmatter.exe': {
		moduleUrl: '/vibedos-wasm/vibe-iexplore.wasm',
		kind: 'webview-wasm',
		runtime: 'ComWebViewDomHost+V8Js2WasmRuntime',
	},
	'vscode.exe': {
		moduleUrl: '/vibedos-wasm/vibe-iexplore.wasm',
		kind: 'webview-wasm',
		runtime: 'ComWebViewDomHost+V8Js2WasmRuntime',
	},
	'code.exe': {
		moduleUrl: '/vibedos-wasm/vibe-iexplore.wasm',
		kind: 'webview-wasm',
		runtime: 'ComWebViewDomHost+V8Js2WasmRuntime',
	},
	'cursor.exe': {
		moduleUrl: '/vibedos-wasm/vibe-iexplore.wasm',
		kind: 'webview-wasm',
		runtime: 'ComWebViewDomHost+V8Js2WasmRuntime',
	},
	'opencode.exe': {
		moduleUrl: '/vibedos-wasm/vibe-iexplore.wasm',
		kind: 'webview-wasm',
		runtime: 'ComWebViewDomHost+V8Js2WasmRuntime',
	},
	'supermium.exe': {
		moduleUrl: '/vibedos-wasm/vibe-iexplore.wasm',
		kind: 'webview-wasm',
		runtime: 'ComWebViewDomHost+V8Js2WasmRuntime',
	},
};

export function normalizeXpExeName(exeName: string): string {
	let raw = String(exeName || '').trim();
	if (!raw) return '';
	if (raw.startsWith('"')) {
		const endQuote = raw.indexOf('"', 1);
		raw = endQuote > 1 ? raw.slice(1, endQuote) : raw.slice(1);
	} else {
		const exeMatch = raw.match(/^(.*?\.exe)(?:\s|$)/i);
		if (exeMatch) {
			raw = exeMatch[1];
		} else {
			const spaceIdx = raw.search(/\s/);
			if (spaceIdx > 0) {
				raw = raw.slice(0, spaceIdx);
			}
		}
	}
	const base = raw.replace(/^.*[/\\]/, '').toLowerCase();
	if (!base) return '';
	return base.endsWith('.exe') ? base : `${base}.exe`;
}

export function isX86EmulationForced(): boolean {
	try {
		return typeof localStorage !== 'undefined' && localStorage.getItem(FORCE_X86_EMULATION_FLAG) === '1';
	} catch {
		return false;
	}
}

export function resolveXpAppRoute(
	exeName: string,
	options?: { forceEmulation?: boolean }
): XpAppRoute {
	const normalized = normalizeXpExeName(exeName);
	if (!normalized) {
		return { mode: 'emulate', exe: '', reason: 'no-wasm-port' };
	}
	const forced = options?.forceEmulation ?? isX86EmulationForced();
	if (forced) {
		return { mode: 'emulate', exe: normalized, reason: 'forced-x86-emulation' };
	}
	const entry = NATIVE_WASM_XP_APPS[normalized];
	if (entry) {
		return {
			mode: 'wasm',
			exe: normalized,
			moduleUrl: entry.moduleUrl,
			kind: entry.kind,
			runtime: entry.runtime,
		};
	}
	return { mode: 'emulate', exe: normalized, reason: 'no-wasm-port' };
}

export function listCompiledXpWasmApps(): readonly string[] {
	return Object.keys(NATIVE_WASM_XP_APPS);
}

export type OsEraId =
	| 'win11'
	| 'win10'
	| 'win81'
	| 'win7'
	| 'vista'
	| 'winxp'
	| 'win2k'
	| 'winnt4'
	| 'winnt35'
	| 'winnt31'
	| 'winme'
	| 'win98'
	| 'win95'
	| 'win31'
	| 'win30'
	| 'win203'
	| 'win101'
	| 'wince800'
	| 'wince700'
	| 'wince600'
	| 'wince500'
	| 'wince420'
	| 'wince300'
	| 'wince211'
	| 'wince200'
	| 'wince100'
	| 'dos60'
	| 'dos40'
	| 'dos330';

// Forwards/backwards kernel compatibility fallback chains across OS families.
export const OS_WASM_COMPAT_CHAINS: Readonly<Record<OsEraId, readonly OsEraId[]>> = {
	win11: ['win11', 'win10', 'win81', 'win7', 'vista', 'winxp', 'win2k', 'winnt4', 'winnt35', 'winnt31'],
	win10: ['win10', 'win11', 'win81', 'win7', 'vista', 'winxp', 'win2k', 'winnt4', 'winnt35', 'winnt31'],
	win81: ['win81', 'win10', 'win7', 'win11', 'vista', 'winxp', 'win2k', 'winnt4', 'winnt35', 'winnt31'],
	win7: ['win7', 'win81', 'vista', 'win10', 'winxp', 'win11', 'win2k', 'winnt4', 'winnt35', 'winnt31'],
	vista: ['vista', 'win7', 'winxp', 'win81', 'win2k', 'win10', 'win11', 'winnt4', 'winnt35', 'winnt31'],
	winxp: ['winxp', 'vista', 'win2k', 'win7', 'winnt4', 'win81', 'winnt35', 'win10', 'winnt31', 'win11'],
	win2k: ['win2k', 'winxp', 'winnt4', 'vista', 'winnt35', 'win7', 'winnt31', 'win81', 'win10', 'win11'],
	winnt4: ['winnt4', 'win2k', 'winnt35', 'winxp', 'winnt31', 'vista', 'win7', 'win81', 'win10', 'win11'],
	winnt35: ['winnt35', 'winnt4', 'winnt31', 'win2k', 'winxp', 'vista', 'win7', 'win81', 'win10', 'win11'],
	winnt31: ['winnt31', 'winnt35', 'winnt4', 'win2k', 'winxp', 'vista', 'win7', 'win81', 'win10', 'win11'],
	winme: ['winme', 'win98', 'win95', 'winxp', 'win2k', 'win31'],
	win98: ['win98', 'winme', 'win95', 'winxp', 'win2k', 'win31'],
	win95: ['win95', 'win98', 'winme', 'winxp', 'win2k', 'win31'],
	win31: ['win31', 'win30', 'win101'],
	win30: ['win30', 'win31', 'win101'],
	win203: ['win203', 'win101', 'win30', 'win31'],
	win101: ['win101', 'win30', 'win31'],
	wince800: ['wince800', 'wince700', 'wince600', 'wince500', 'wince420', 'wince300', 'wince211', 'wince200', 'wince100'],
	wince700: ['wince700', 'wince800', 'wince600', 'wince500', 'wince420', 'wince300', 'wince211', 'wince200', 'wince100'],
	wince600: ['wince600', 'wince700', 'wince500', 'wince800', 'wince420', 'wince300', 'wince211', 'wince200', 'wince100'],
	wince500: ['wince500', 'wince600', 'wince420', 'wince700', 'wince300', 'wince211', 'wince200', 'wince100', 'wince800'],
	wince420: ['wince420', 'wince500', 'wince300', 'wince211', 'wince200', 'wince100', 'wince600', 'wince700', 'wince800'],
	wince300: ['wince300', 'wince420', 'wince211', 'wince200', 'wince100', 'wince500', 'wince600', 'wince700', 'wince800'],
	wince211: ['wince211', 'wince200', 'wince100', 'wince300', 'wince420', 'wince500', 'wince600', 'wince700', 'wince800'],
	wince200: ['wince200', 'wince211', 'wince100', 'wince300', 'wince420', 'wince500', 'wince600', 'wince700', 'wince800'],
	wince100: ['wince100', 'wince200', 'wince211', 'wince300', 'wince420', 'wince500', 'wince600', 'wince700', 'wince800'],
	dos60: ['dos60', 'dos40', 'dos330'],
	dos40: ['dos40', 'dos60', 'dos330'],
	dos330: ['dos330', 'dos40', 'dos60'],
};

export interface OsEraAppRoute extends XpWasmAppRoute {
	readonly requestedEra: OsEraId;
	readonly resolvedEra: OsEraId;
	readonly fallbackUrls: readonly string[];
}

export type OsAppRoute = OsEraAppRoute | XpEmulateAppRoute;

const WINCE_APP_FALLBACK_URL = '/vibedos-wasm/vibe-wince-apps.wasm';
const WINCE_KERNEL_FALLBACK_URL = '/vibedos-wasm/vibe-wince.wasm';

const ERA_APP_PREFIX: Readonly<Partial<Record<OsEraId, string>>> = {
	win11: 'win11-',
	win10: 'win10-',
	win81: 'win81-',
	win7: 'win7-',
	vista: 'vista-',
	winnt4: 'winnt4-',
	winme: 'winme-',
	win95: 'win95-',
	win30: 'win30-',
	win203: 'win203-',
	win101: 'win101-',
	wince800: 'wince800-',
	wince700: 'wince700-',
	wince600: 'wince600-',
	wince500: 'wince500-',
	wince420: 'wince420-',
	wince300: 'wince300-',
	wince211: 'wince211-',
	wince200: 'wince200-',
	wince100: 'wince100-',
};

const CROSS_ERA_BROWSER_EXES: Readonly<Record<string, CompiledAppEntry>> = {
	'msedge.exe': { moduleUrl: '/vibedos-wasm/vibe-edge.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'iexplore.exe': { moduleUrl: '/vibedos-wasm/vibe-iexplore.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'iesample.exe': { moduleUrl: '/vibedos-wasm/vibe-wince-apps.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'htmlview.exe': { moduleUrl: '/vibedos-wasm/wince/ce800/htmlview.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
};

function lookupEraCandidate(era: OsEraId, exe: string): CompiledAppEntry | null {
	const prefix = ERA_APP_PREFIX[era];
	if (prefix) {
		const prefixed = NATIVE_WASM_XP_APPS[`${prefix}${exe}`];
		if (prefixed) return prefixed;
	}
	if (era === 'winxp') {
		return NATIVE_WASM_XP_APPS[exe] ?? null;
	}
	if (era === 'win2k') {
		return NATIVE_WASM_XP_APPS[exe]?.moduleUrl === '/vibedos-wasm/vibe-nt-admin.wasm'
			? NATIVE_WASM_XP_APPS[exe]
			: null;
	}
	if (era === 'winnt35') {
		return NATIVE_WASM_XP_APPS[exe]?.moduleUrl === '/vibedos-wasm/vibe-nt35.wasm'
			? NATIVE_WASM_XP_APPS[exe]
			: null;
	}
	if (era === 'win30' || era === 'win31') {
		const browserFallback = CROSS_ERA_BROWSER_EXES[exe];
		if (browserFallback) return browserFallback;
	}
	if (era === 'win31') {
		const entry = NATIVE_WASM_XP_APPS[exe];
		if (
			entry &&
			(entry.moduleUrl === '/vibedos-wasm/vibe-win31.wasm' ||
				entry.moduleUrl === '/vibedos-wasm/vibe-win31-apps.wasm')
		) {
			return entry;
		}
		return null;
	}
	if (era.startsWith('wince')) {
		const entry = NATIVE_WASM_XP_APPS[exe];
		if (
			entry &&
			(entry.moduleUrl === WINCE_APP_FALLBACK_URL || entry.moduleUrl === WINCE_KERNEL_FALLBACK_URL)
		) {
			return entry;
		}
		return null;
	}
	if (era === 'dos60' || era === 'dos330' || era === 'dos40') {
		const entry = NATIVE_WASM_XP_APPS[exe];
		if (
			entry &&
			(entry.moduleUrl === '/vibedos-wasm/vibe-dos60.wasm' ||
				entry.moduleUrl === '/vibedos-wasm/vibe-dos330.wasm' ||
				entry.moduleUrl === '/vibedos-wasm/vibe-dos-utils.wasm')
		) {
			return entry;
		}
		return null;
	}
	return null;
}

export function resolveOsAppRoute(
	exeName: string,
	era: OsEraId,
	options?: { forceEmulation?: boolean; availableModules?: ReadonlySet<string> }
): OsAppRoute {
	const normalized = normalizeXpExeName(exeName);
	if (!normalized) {
		return { mode: 'emulate', exe: '', reason: 'no-wasm-port' };
	}
	const forced = options?.forceEmulation ?? isX86EmulationForced();
	if (forced) {
		return { mode: 'emulate', exe: normalized, reason: 'forced-x86-emulation' };
	}
	const chain = OS_WASM_COMPAT_CHAINS[era] ?? [era];
	const available = options?.availableModules;
	const matches: Array<{ era: OsEraId; entry: CompiledAppEntry }> = [];
	const seenUrls = new Set<string>();

	for (const candidateEra of chain) {
		const entry = lookupEraCandidate(candidateEra, normalized);
		if (!entry) continue;
		if (available && !available.has(entry.moduleUrl)) continue;
		if (seenUrls.has(entry.moduleUrl)) continue;
		seenUrls.add(entry.moduleUrl);
		matches.push({ era: candidateEra, entry });
	}

	if (matches.length === 0) {
		const direct = NATIVE_WASM_XP_APPS[normalized];
		if (direct && (!available || available.has(direct.moduleUrl))) {
			return {
				mode: 'wasm',
				exe: normalized,
				requestedEra: era,
				resolvedEra: era,
				moduleUrl: direct.moduleUrl,
				fallbackUrls: [],
				kind: direct.kind,
				runtime: direct.runtime,
			};
		}
		return { mode: 'emulate', exe: normalized, reason: 'no-wasm-port' };
	}

	const [primary, ...rest] = matches;
	return {
		mode: 'wasm',
		exe: normalized,
		requestedEra: era,
		resolvedEra: primary.era,
		moduleUrl: primary.entry.moduleUrl,
		fallbackUrls: rest.map((m) => m.entry.moduleUrl),
		kind: primary.entry.kind,
		runtime: primary.entry.runtime,
	};
}

export const compiledWasmModuleCache = new Map<string, Promise<WebAssembly.Module>>();

const CORE_SHARED_WASM_URLS: readonly string[] = [
	'/vibedos-wasm/vibe-explorer.wasm',
	'/vibedos-wasm/vibe-notepad.wasm',
	'/vibedos-wasm/vibe-calc.wasm',
	'/vibedos-wasm/vibe-mspaint.wasm',
	'/vibedos-wasm/vibe-cmd.wasm',
	'/vibedos-wasm/vibe-taskmgr.wasm',
	'/vibedos-wasm/vibe-regedit.wasm',
	'/vibedos-wasm/vibe-iexplore.wasm',
	'/vibedos-wasm/vibe-edge.wasm',
];

const XP_EXCLUDED_PRELOAD_EXES: ReadonlySet<string> = new Set([
	'shellexperiencehost.exe',
	'startmenuexperiencehost.exe',
	'searchui.exe',
	'applicationframehost.exe',
	'systemsettings.exe',
	'powershell.exe',
	'progman.exe',
	'control.exe',
	'winfile.exe',
	'write.exe',
	'calendar.exe',
	'cardfile.exe',
	'clock.exe',
	'winhelp.exe',
	'winhlp32.exe',
	'pifedit.exe',
	'recorder.exe',
	'terminal.exe',
	'sysedit.exe',
	'gwes.exe',
	'iesample.exe',
	'pword.exe',
	'pxl.exe',
	'activesync.exe',
	'command.exe',
	'fdisk.exe',
	'chkdsk.exe',
	'dblspace.exe',
	'memmaker.exe',
	'smartdrv.exe',
	'dosshell.exe',
	'edit.exe',
	'qbasic.exe',
	'defrag.exe',
	'scandisk.exe',
	'mscdex.exe',
]);

function normalizeEditionPrefix(editionOrPreset: string): string {
	const raw = String(editionOrPreset || '').toLowerCase().trim();
	const winceMatch = raw.match(/wince(\d+)/);
	if (winceMatch) {
		const digits = winceMatch[1];
		const normalized = digits.length === 1 ? `${digits}00` : digits;
		return `wince${normalized}-`;
	}
	if (raw.includes('winnt4') || raw.includes('nt4')) return 'winnt4-';
	if (raw.includes('win95')) return 'win95-';
	if (raw.includes('winme')) return 'winme-';
	if (raw.includes('tinyvista') || raw.includes('vista')) return 'vista-';
	if (raw.includes('tiny7') || raw.includes('win7')) return 'win7-';
	if (raw.includes('tiny81') || raw.includes('win81') || raw.includes('8.1')) return 'win81-';
	if (raw.includes('tiny10') || (raw.includes('win10') && !raw.includes('win101'))) return 'win10-';
	if (raw.includes('tiny11') || raw.includes('win11')) return 'win11-';
	if (raw.includes('win101') || raw.includes('1.01')) return 'win101-';
	if (raw.includes('win203') || raw.includes('2.03')) return 'win203-';
	if (raw.includes('win30') || raw.includes('3.0')) return 'win30-';
	if (raw.includes('wince')) return 'wince';
	return '';
}

export interface EditionWasmPreloadOptions {
	/** Skip eager CORE_SHARED_WASM_URLS (e.g. vibe-edge.wasm) when a preset resumes from a snapshot. */
	skipCoreShared?: boolean;
}

export function getEditionWasmModuleUrls(
	editionOrPreset: string,
	options?: EditionWasmPreloadOptions
): string[] {
	const prefix = normalizeEditionPrefix(editionOrPreset);
	const seen = new Set<string>();
	const urls: string[] = [];
	const push = (u: string): void => {
		if (!u || seen.has(u)) return;
		seen.add(u);
		urls.push(u);
	};
	for (const [exe, entry] of Object.entries(NATIVE_WASM_XP_APPS)) {
		if (prefix === 'wince') {
			if (entry.moduleUrl.includes('wince')) push(entry.moduleUrl);
		} else if (prefix) {
			if (exe.startsWith(prefix)) push(entry.moduleUrl);
		} else if (
			!/^(winnt4|win95|winme|vista|win7|win81|win10|win11|win101|win203|win30|wince\d+)-/.test(exe) &&
			!XP_EXCLUDED_PRELOAD_EXES.has(exe)
		) {
			push(entry.moduleUrl);
		}
	}
	if (!options?.skipCoreShared) {
		for (const coreUrl of CORE_SHARED_WASM_URLS) {
			push(coreUrl);
		}
	}
	return urls;
}

export function getPreloadedWasmModule(url: string): Promise<WebAssembly.Module> | undefined {
	return compiledWasmModuleCache.get(url);
}

export async function preloadEditionWasmModules(
	editionOrPreset: string,
	signal?: AbortSignal,
	concurrency = 8,
	options?: EditionWasmPreloadOptions
): Promise<number> {
	const urls = getEditionWasmModuleUrls(editionOrPreset, options);
	if (urls.length === 0) return 0;
	let loaded = 0;
	let nextIdx = 0;
	const workerCount = Math.max(1, Math.min(concurrency, urls.length));

	const loadOne = async (url: string): Promise<void> => {
		if (signal?.aborted) return;
		const existing = compiledWasmModuleCache.get(url);
		if (existing) {
			try {
				await existing;
				loaded++;
			} catch {}
			return;
		}
		const compilePromise = (async (): Promise<WebAssembly.Module> => {
			const res = await fetch(url, { signal });
			if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
			if (
				typeof WebAssembly.compileStreaming === 'function' &&
				(res.headers.get('content-type') || '').toLowerCase().includes('application/wasm')
			) {
				try {
					return await WebAssembly.compileStreaming(res);
				} catch {
					// If streaming fails, the response body is consumed; retry buffered below.
					const retry = await fetch(url, { signal });
					if (!retry.ok) throw new Error(`HTTP ${retry.status} loading ${url}`);
					return await WebAssembly.compile(await retry.arrayBuffer());
				}
			}
			const buf = await res.arrayBuffer();
			return await WebAssembly.compile(buf);
		})();
		compiledWasmModuleCache.set(url, compilePromise);
		try {
			await compilePromise;
			loaded++;
		} catch {
			if (compiledWasmModuleCache.get(url) === compilePromise) {
				compiledWasmModuleCache.delete(url);
			}
		}
	};

	const workers = Array.from({ length: workerCount }, async () => {
		while (nextIdx < urls.length && !signal?.aborted) {
			const url = urls[nextIdx++];
			await loadOne(url);
		}
	});
	await Promise.all(workers);
	return loaded;
}
