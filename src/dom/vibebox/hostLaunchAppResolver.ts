// Canonical guest-to-host app ID resolver for vibeOS.
// Normalizes appIds emitted by DOS .COM launchers (port 0x51A), Win32 PE32 .EXE
// launchers (CPUID 0x40000099), vibeapp.exe, and Rust vibe-win native shells
// (full_app_catalog.rs / app_catalog_launcher.rs) into real registered vibeOS
// app IDs or NT-kernel-backed vapp-* portable bundles.

export interface VabOsDefault {
	readonly osId: string;
	readonly versionId: string;
	readonly title?: string;
	readonly icon?: string;
}

export const KNOWN_VAB_OS_DEFAULTS: Readonly<Record<string, VabOsDefault>> = Object.freeze({
	// Internet & Communication
	'internet-explorer': { osId: 'win2k', versionId: 'win2k', title: 'Internet Explorer', icon: 'web-browser.png' },
	kmforwin2k: { osId: 'win2k', versionId: 'win2k', title: 'K-Meleon', icon: 'web-browser.png' },
	lynx: { osId: 'win2k', versionId: 'win2k', title: 'Lynx Browser', icon: 'applications-internet.png' },
	retrozilla: { osId: 'win2k', versionId: 'win2k', title: 'RetroZilla', icon: 'applications-internet.png' },
	'outlook-express': { osId: 'win2k', versionId: 'win2k', title: 'Outlook Express', icon: 'mail-client.png' },
	'windows-mail': { osId: 'win7', versionId: 'win7', title: 'Windows Mail', icon: 'mail-client.png' },
	'windows-messaging': { osId: 'win95', versionId: 'win95', title: 'Windows Messaging', icon: 'mail-client.png' },
	messenger: { osId: 'winme', versionId: 'winme', title: 'MSN Messenger', icon: 'applications-internet.png' },
	'microsoft-chat': { osId: 'win98', versionId: 'win98', title: 'Microsoft Chat', icon: 'applications-internet.png' },
	netmeeting: { osId: 'win2k', versionId: 'win2k', title: 'Microsoft NetMeeting', icon: 'camera-web.png' },
	hypertrm: { osId: 'win2k', versionId: 'win2k', title: 'HyperTerminal', icon: 'utilities-terminal.png' },
	atomicftp: { osId: 'win2k', versionId: 'win2k', title: 'AtomicFTP', icon: 'network-workgroup.png' },
	atomicweb: { osId: 'win2k', versionId: 'win2k', title: 'AtomicWeb', icon: 'preferences-system-network.png' },
	websvr: { osId: 'winme', versionId: 'winme', title: 'Personal Web Server', icon: 'preferences-system-network.png' },
	'online-services': { osId: 'winme', versionId: 'winme', title: 'Online Services', icon: 'applications-internet.png' },
	// Games
	skifree: { osId: 'win31', versionId: 'win32-freeware', title: 'SkiFree', icon: 'applications-games.png' },
	cavestory: { osId: 'win2k', versionId: 'win2k', title: 'Cave Story', icon: 'applications-games.png' },
	hover: { osId: 'win95', versionId: 'win95', title: 'Hover!', icon: 'applications-games.png' },
	nethack: { osId: 'win2k', versionId: 'win2k', title: 'NetHack', icon: 'applications-games.png' },
	freeciv: { osId: 'win2k', versionId: 'win2k-2.1.11', title: 'Freeciv', icon: 'applications-games.png' },
	bowep: { osId: 'win30', versionId: 'win30', title: 'Best of Windows Entertainment Pack', icon: 'applications-games.png' },
	'microsoft-games': { osId: 'win95', versionId: 'win95', title: 'Microsoft Games', icon: 'applications-games.png' },
	'msn-gaming-zone': { osId: 'winme', versionId: 'winme', title: 'MSN Gaming Zone', icon: 'applications-games.png' },
	'dos-games': { osId: 'msdos', versionId: 'msdos', title: 'DOS Games & Demos', icon: 'applications-games.png' },
	// Development
	'dev-cpp': { osId: 'win2k', versionId: 'win2k', title: 'Dev-C++', icon: 'applications-accessories.png' },
	notepadpp: { osId: 'win2k', versionId: 'win2k', title: 'Notepad++', icon: 'accessories-text-editor.png' },
	idafree: { osId: 'win2k', versionId: 'win2k', title: 'IDA Free', icon: 'application-x-executable.png' },
	fasm: { osId: 'win95', versionId: 'win95-17332', title: 'flat assembler (FASM)', icon: 'application-x-executable.png' },
	'frontpage-express': { osId: 'win95', versionId: 'win95', title: 'Microsoft FrontPage Express', icon: 'text-html.png' },
	jasspa: { osId: 'win2k', versionId: 'win2k', title: 'JASSPA MicroEmacs', icon: 'accessories-text-editor.png' },
	vfp: { osId: 'winnt351', versionId: 'winnt351', title: 'Visual FoxPro', icon: 'application-x-executable.png' },
	'oracle-java': { osId: 'win7', versionId: 'win7', title: 'Oracle Java', icon: 'application-x-executable.png' },
	python: { osId: 'win2k', versionId: 'win2k', title: 'Python 2.0 (IDLE)', icon: 'text-x-script.png' },
	borland: { osId: 'win2k', versionId: 'win2k', title: 'Borland Development Suite', icon: 'application-x-executable.png' },
	devstudio: { osId: 'winme', versionId: 'winme', title: 'Microsoft DevStudio', icon: 'application-x-executable.png' },
	actor: { osId: 'win30', versionId: 'win30', title: 'Actor for Windows', icon: 'application-x-executable.png' },
	vbados: { osId: 'win95', versionId: 'win95', title: 'VBA DOS', icon: 'application-x-executable.png' },
	// Graphics & Multimedia
	blender: { osId: 'win2k', versionId: 'win2k-1.60', title: 'Blender 1.60', icon: 'applications-graphics.png' },
	gimp: { osId: 'win2k', versionId: 'win2k-2.0', title: 'GIMP 2.0', icon: 'applications-graphics.png' },
	inkscape: { osId: 'win2k', versionId: 'win2k', title: 'Inkscape', icon: 'applications-graphics.png' },
	povray: { osId: 'win95', versionId: 'win95-3.5', title: 'POV-Ray 3.5', icon: 'applications-graphics.png' },
	xaos: { osId: 'win2k', versionId: 'win2k-3.1', title: 'XaoS', icon: 'applications-graphics.png' },
	audacity: { osId: 'win2k', versionId: 'win2k', title: 'Audacity', icon: 'applications-multimedia.png' },
	vlc: { osId: 'win2k', versionId: 'win2k', title: 'VLC Media Player', icon: 'applications-multimedia.png' },
	winamp: { osId: 'win2k', versionId: 'win2k', title: 'Winamp', icon: 'applications-multimedia.png' },
	milkytracker: { osId: 'win2k', versionId: 'win2k', title: 'MilkyTracker', icon: 'applications-multimedia.png' },
	'movie-maker': { osId: 'winxp', versionId: 'winxp', title: 'Windows Movie Maker', icon: 'applications-multimedia.png' },
	'windows-media-player': { osId: 'winxp', versionId: 'winxp', title: 'Windows Media Player', icon: 'applications-multimedia.png' },
	sndrec32: { osId: 'win2k', versionId: 'win2k', title: 'Sound Recorder', icon: 'media-record.png' },
	netshow: { osId: 'win95', versionId: 'win95', title: 'Microsoft NetShow', icon: 'applications-multimedia.png' },
	real: { osId: 'win95', versionId: 'win95', title: 'RealPlayer', icon: 'applications-multimedia.png' },
	'windows-photo-viewer': { osId: 'win7', versionId: 'win7', title: 'Windows Photo Viewer', icon: 'image-viewer.png' },
	// Office & Utilities
	'microsoft-office': { osId: 'winme', versionId: 'winme', title: 'Microsoft Office', icon: 'applications-office.png' },
	winzip: { osId: 'win2k', versionId: 'win2k', title: 'WinZip', icon: 'package-x-generic.png' },
	winrar: { osId: 'win7', versionId: 'win7', title: 'WinRAR', icon: 'system-file-manager.png' },
	everything: { osId: 'win7', versionId: 'win7', title: 'Everything Search', icon: 'edit-find.png' },
	foxit: { osId: 'win7', versionId: 'win7', title: 'Foxit Reader', icon: 'applications-office.png' },
	'windows-accessories': { osId: 'winxp', versionId: 'winxp', title: 'Windows Accessories', icon: 'applications-accessories.png' },
	'windows-sidebar': { osId: 'win7', versionId: 'win7', title: 'Windows Sidebar', icon: 'applications-accessories.png' },
	plus: { osId: 'winme', versionId: 'winme', title: 'Microsoft Plus!', icon: 'preferences-desktop-theme.png' },
	hpsw: { osId: 'win2k', versionId: 'win2k', title: 'HP Software', icon: 'applications-accessories.png' },
	hashtab: { osId: 'win7', versionId: 'win7', title: 'HashTab Shell Extension', icon: 'applications-accessories.png' },
	// System, Benchmarks & Emulators
	cinebench: { osId: 'win2k', versionId: 'win2k-2000', title: 'Cinebench 2000', icon: 'utilities-system-monitor.png' },
	madonion: { osId: 'win2k', versionId: 'win2k', title: 'MadOnion 3DMark', icon: 'utilities-system-monitor.png' },
	superpi: { osId: 'win95', versionId: 'win95', title: 'Super PI', icon: 'utilities-system-monitor.png' },
	pce: { osId: 'win2k', versionId: 'win2k', title: 'PCE Emulator', icon: 'computer.png' },
	picoxt: { osId: 'win2k', versionId: 'win2k', title: 'PicoXT', icon: 'computer.png' },
	inferno: { osId: 'win2k', versionId: 'win2k', title: 'Inferno OS', icon: 'computer.png' },
	'dos-shell': { osId: 'msdos', versionId: 'msdos', title: 'MS-DOS COMMAND.COM', icon: 'utilities-terminal.png' },
	// Inbox Win32 PE bundles in app-bundles/index.json
	notepad: { osId: 'winxp', versionId: 'winxp', title: 'Notepad', icon: 'accessories-text-editor.png' },
	mspaint: { osId: 'winxp', versionId: 'winxp', title: 'Paint', icon: 'applications-graphics.png' },
	wordpad: { osId: 'winxp', versionId: 'winxp', title: 'WordPad', icon: 'application-rtf.png' },
	charmap: { osId: 'winxp', versionId: 'winxp', title: 'Character Map', icon: 'accessories-character-map.png' },
	cmd: { osId: 'winxp', versionId: 'winxp', title: 'Command Prompt', icon: 'utilities-terminal.png' },
	taskmgr: { osId: 'winxp', versionId: 'winxp', title: 'Task Manager', icon: 'utilities-system-monitor.png' },
	regedit: { osId: 'winxp', versionId: 'winxp', title: 'Registry Editor', icon: 'preferences-system.png' },
	winver: { osId: 'winxp', versionId: 'winxp', title: 'About Windows', icon: 'help-about.png' },
	explorer: { osId: 'winxp', versionId: 'winxp', title: 'Windows Explorer', icon: 'system-file-manager.png' },
	dxdiag: { osId: 'winxp', versionId: 'winxp', title: 'DirectX Diagnostic Tool', icon: 'utilities-system-monitor.png' },
	sol: { osId: 'winxp', versionId: 'winxp', title: 'Solitaire', icon: 'applications-games.png' },
	winmine: { osId: 'winxp', versionId: 'winxp', title: 'Minesweeper', icon: 'applications-games.png' },
	freecell: { osId: 'winxp', versionId: 'winxp', title: 'FreeCell', icon: 'applications-games.png' },
	mshearts: { osId: 'winxp', versionId: 'winxp', title: 'Hearts', icon: 'applications-games.png' },
	spider: { osId: 'winxp', versionId: 'winxp', title: 'Spider Solitaire', icon: 'applications-games.png' },
	pinball: { osId: 'winxp', versionId: 'winxp', title: '3D Pinball', icon: 'applications-games.png' },
	sndvol32: { osId: 'winxp', versionId: 'winxp', title: 'Volume Control', icon: 'audio-volume-high.png' },
});

// Aliases from guest launcher IDs, short names, 8.3 DOS stems, and executable
// names to canonical vibeOS application IDs.
export const GUEST_HOST_APP_ALIASES: Readonly<Record<string, string>> = Object.freeze({
	// Browsers & Settings
	edge: 'msedge',
	'legacy-edge': 'msedge',
	'microsoft-edge': 'msedge',
	'microsoft-edge-legacy': 'msedge',
	'microsoft-edge-web-browser': 'msedge',
	msedge: 'msedge',
	'win10-msedge': 'msedge',
	'win11-msedge': 'msedge',
	browser: 'browser',
	vibebrowser: 'browser',
	'vibe-browser': 'browser',
	iexplore: 'browser',
	'internet-explorer': 'browser',
	'vapp-internet-explorer': 'browser',
	'vista-iexplore': 'browser',
	'win7-iexplore': 'browser',
	iesample: 'browser',
	'wince200-iexplore': 'browser',
	'wince200-htmlview': 'browser',
	'wince211-iexplore': 'browser',
	'wince300-htmlview': 'browser',
	'wince300-iexplore': 'browser',
	'wince420-htmlview': 'browser',
	'wince420-iexplore': 'browser',
	'wince500-htmlview': 'browser',
	'wince500-iexplore': 'browser',
	'wince500-iesample': 'browser',
	'wince600-iesample': 'browser',
	'wince700-iesample': 'browser',
	'wince800-iesample': 'browser',
	'wince800-iexplore': 'browser',
	'wince100-htmlview': 'browser',
	'wince100-iexplore': 'browser',
	supermium: 'supermium',
	'supermium-web-browser': 'supermium',
	chrome: 'supermium',
	chromium: 'supermium',
	control: 'settings',
	'control-panel': 'settings',
	systemsettings: 'settings',
	settings: 'settings',
	// Electron & Native Host Apps
	prism: 'game-minecraft-launcher',
	'prism-launcher': 'game-minecraft-launcher',
	prismlauncher: 'game-minecraft-launcher',
	minecraft: 'game-minecraft-launcher',
	'minecraft-launcher': 'game-minecraft-launcher',
	'minecraft-game-launcher': 'game-minecraft-launcher',
	doom: 'game-doom-win32',
	freedoom: 'game-doom-win32',
	'doom-win32': 'game-doom-win32',
	roblox: 'roblox-player',
	'roblox-player': 'roblox-player',
	'roblox-player-beta': 'roblox-player',
	'roblox-3d-game-client': 'roblox-player',
	robloxplayerbeta: 'roblox-player',
	robloxplayerlauncher: 'roblox-player',
	'vapp-roblox-player': 'roblox-player',
	'roblox-studio': 'roblox-studio',
	'roblox-studio-beta': 'roblox-studio',
	'roblox-studio-3d-game-engine-ide': 'roblox-studio',
	robloxstudiobeta: 'roblox-studio',
	robloxstudiolauncherbeta: 'roblox-studio',
	robloxstudiolauncher: 'roblox-studio',
	'vapp-roblox-studio': 'roblox-studio',
	'roblox-web': 'game-roblox',
	code: 'vscode',
	vscode: 'vscode',
	'vs code': 'vscode',
	'vs-code': 'vscode',
	'visual-studio-code': 'vscode',
	'visual-studio-code-editor': 'vscode',
	claude: 'claude',
	'claude-desktop': 'claude',
	'claude ai': 'claude',
	'claude-ai': 'claude',
	'claude assistant': 'claude',
	'claude-assistant': 'claude',
	'claude ai assistant': 'claude',
	'claude-ai-assistant': 'claude',
	cursor: 'cursor',
	'cursor-ai': 'cursor',
	'cursor-code-editor': 'cursor',
	'cursor-ai-code-editor': 'cursor',
	opencode: 'opencode',
	'open-code': 'opencode',
	'opencode-ai': 'opencode',
	'opencode-ai-coding-agent': 'opencode',
	antigrav: 'antigravity',
	antigravity: 'antigravity',
	'antigravity-2-0': 'antigravity',
	'antigravity-2.0': 'antigravity',
	'antigravity-ide': 'antigravity',
	'antigravity-agentic-workspace': 'antigravity',
	jetski: 'antigravity',
	darkmatter: 'darkmatter',
	'darkmatter-ide': 'darkmatter',
	'darkmatter-agent': 'darkmatter',
	'darkmatter-client': 'darkmatter',
	'darkmatter-daemon': 'darkmatter',
	cantseegravity: 'darkmatter',
	csg: 'darkmatter',
	'kali-best': 'darkmatter',
	vesktop: 'vesktop',
	discord: 'vesktop',
	'discord-client': 'vesktop',
	'vesktop-discord-client': 'vesktop',
	// Built-in Win32 NT-kernel apps
	notepad: 'win2k-notepad',
	calc: 'win2k-calc',
	calculator: 'win2k-calc',
	winmine: 'win2k-winmine',
	minesweeper: 'win2k-winmine',
	sol: 'win2k-sol',
	solitaire: 'win2k-sol',
	freecell: 'win2k-freecell',
	regedit: 'win2k-regedit',
	taskmgr: 'win2k-taskmgr',
	mspaint: 'winxp-mspaint',
	paint: 'winxp-mspaint',
	wordpad: 'winxp-wordpad',
	write: 'winxp-wordpad',
	'ntvdm-write': 'winxp-wordpad',
	pbrush: 'winxp-mspaint',
	reversi: 'vapp-bowep',
	'ntvdm-reversi': 'vapp-bowep',
	cardfile: 'winxp-wordpad',
	'ntvdm-cardfile': 'winxp-wordpad',
	calendar: 'winxp-winver',
	'ntvdm-calendar': 'winxp-winver',
	clock: 'winxp-winver',
	'ntvdm-clock': 'winxp-winver',
	winfile: 'winxp-explorer',
	'ntvdm-winfile': 'winxp-explorer',
	progman: 'win31-desktop',
	'ntvdm-progman': 'win31-desktop',
	'win16-terminal': 'winxp-cmd',
	charmap: 'winxp-charmap',
	dxdiag: 'winxp-dxdiag',
	winver: 'winxp-winver',
	mplay32: 'winxp-mplay32',
	mshearts: 'winxp-mshearts',
	hearts: 'winxp-mshearts',
	spider: 'winxp-spider',
	pinball: 'winxp-pinball',
	'3dpinball': 'winxp-pinball',
	'3dpinbal': 'winxp-pinball',
	sndvol32: 'winxp-sndvol32',
	clipbrd: 'winxp-clipbrd',
	osk: 'winxp-osk',
	cmd: 'winxp-cmd',
	command: 'winxp-cmd',
	explorer: 'winxp-explorer',
	powershell: 'win11-powershell',
	snippingtool: 'win7-snippingtool',
	// Portable vapp-* short names & 8.3 DOS stems
	audacity: 'vapp-audacity',
	blender: 'vapp-blender',
	inkscape: 'vapp-inkscape',
	gimp: 'vapp-gimp',
	milkytracker: 'vapp-milkytracker',
	milkytrk: 'vapp-milkytracker',
	winamp: 'vapp-winamp',
	winzip: 'vapp-winzip',
	winrar: 'vapp-winrar',
	cinebench: 'vapp-cinebench',
	cinebnch: 'vapp-cinebench',
	'3dmark': 'vapp-madonion',
	madonion: 'vapp-madonion',
	'madonion-3dmark': 'vapp-madonion',
	superpi: 'vapp-superpi',
	foxit: 'vapp-foxit',
	everything: 'vapp-everything',
	everythg: 'vapp-everything',
	devcpp: 'vapp-dev-cpp',
	'dev-cpp': 'vapp-dev-cpp',
	'dev-c++': 'vapp-dev-cpp',
	fasm: 'vapp-fasm',
	idafree: 'vapp-idafree',
	idag: 'vapp-idafree',
	notepadpp: 'vapp-notepadpp',
	'notepad++': 'vapp-notepadpp',
	notepadp: 'vapp-notepadpp',
	jasspa: 'vapp-jasspa',
	vfp: 'vapp-vfp',
	kmeleon: 'vapp-kmforwin2k',
	'k-meleon': 'vapp-kmforwin2k',
	kmforwin2k: 'vapp-kmforwin2k',
	lynx: 'vapp-lynx',
	msimn: 'vapp-outlook-express',
	'outlook-express': 'vapp-outlook-express',
	msmsgs: 'vapp-messenger',
	messenger: 'vapp-messenger',
	cchat: 'vapp-microsoft-chat',
	'microsoft-chat': 'vapp-microsoft-chat',
	netmeet: 'vapp-netmeeting',
	netmeeting: 'vapp-netmeeting',
	fpxpress: 'vapp-frontpage-express',
	'frontpage-express': 'vapp-frontpage-express',
	atomicwb: 'vapp-atomicweb',
	atomicweb: 'vapp-atomicweb',
	atomicft: 'vapp-atomicftp',
	atomicftp: 'vapp-atomicftp',
	moviemk: 'vapp-movie-maker',
	moviemaker: 'vapp-movie-maker',
	'movie-maker': 'vapp-movie-maker',
	'vapp-moviemaker': 'vapp-movie-maker',
	cavestory: 'vapp-cavestory',
	cavestry: 'vapp-cavestory',
	doukutsu: 'vapp-cavestory',
	freeciv: 'vapp-freeciv',
	hover: 'vapp-hover',
	skifree: 'vapp-skifree',
	ski32: 'vapp-skifree',
	'win31-skifree': 'vapp-skifree',
	nethack: 'vapp-nethack',
	bowep: 'vapp-bowep',
	msnzone: 'vapp-msn-gaming-zone',
	'msn-gaming-zone': 'vapp-msn-gaming-zone',
	sndrec32: 'vapp-sndrec32',
	hypertrm: 'vapp-hypertrm',
	hyperterminal: 'vapp-hypertrm',
	xaos: 'vapp-xaos',
	picoxt: 'vapp-picoxt',
	pce: 'vapp-pce',
	netshow: 'vapp-netshow',
	real: 'vapp-real',
	realplay: 'vapp-real',
	realplayer: 'vapp-real',
	photovw: 'vapp-windows-photo-viewer',
	photoviewer: 'vapp-windows-photo-viewer',
	'windows-photo-viewer': 'vapp-windows-photo-viewer',
	winmail: 'vapp-windows-mail',
	'windows-mail': 'vapp-windows-mail',
	sidebar: 'vapp-windows-sidebar',
	'windows-sidebar': 'vapp-windows-sidebar',
	plus: 'vapp-plus',
	online: 'vapp-online-services',
	'online-services': 'vapp-online-services',
	java: 'vapp-oracle-java',
	'oracle-java': 'vapp-oracle-java',
	wmplayer: 'vapp-windows-media-player',
	'windows-media-player': 'vapp-windows-media-player',
	vlc: 'vapp-vlc',
	povray: 'vapp-povray',
	retrozilla: 'vapp-retrozilla',
	python: 'vapp-python',
	borland: 'vapp-borland',
	devstudio: 'vapp-devstudio',
	actor: 'vapp-actor',
	vbados: 'vapp-vbados',
	inferno: 'vapp-inferno',
	hpsw: 'vapp-hpsw',
	hashtab: 'vapp-hashtab',
	websvr: 'vapp-websvr',
	'microsoft-office': 'vapp-microsoft-office',
	'windows-accessories': 'vapp-windows-accessories',
	'windows-messaging': 'vapp-windows-messaging',
	'microsoft-games': 'vapp-microsoft-games',
	'dos-games': 'vapp-dos-games',
});

const BUILTIN_WIN_BUNDLE_PREFIX_RE = /^(win2k|winxp|win7|win10|win11)-[a-z0-9-]+$/i;
const KNOWN_OS_PREFIXES = new Set([
	'msdos',
	'win30',
	'win31',
	'win95',
	'win98',
	'winme',
	'winnt31',
	'winnt351',
	'winnt4',
	'win2k',
	'winxp',
	'win7',
	'win81',
	'win10',
	'win11',
	'wince500',
]);

export type ResolvedHostLaunchTarget =
	| { readonly kind: 'alias'; readonly appId: string }
	| {
			readonly kind: 'vapp';
			readonly appId: string;
			readonly pkgId: string;
			readonly versionId?: string;
			readonly osId?: string;
			readonly title: string;
			readonly icon: string;
	  };

export function inferOsIdFromVersionId(versionId: string | undefined): string | undefined {
	if (!versionId) return undefined;
	const prefix = versionId.toLowerCase().split('-')[0];
	return prefix && KNOWN_OS_PREFIXES.has(prefix) ? prefix : undefined;
}

/**
 * Resolves a guest-emitted appId (with optional path, `.exe`/`.com` extension,
 * or `@<version>` bundle qualifier) into either a canonical registered vibeOS
 * appId alias or a fully-specified `vapp-*` portable Win32 bundle target.
 */
export function resolveHostLaunchTarget(rawAppId: string): ResolvedHostLaunchTarget | null {
	const trimmed = rawAppId
		.replace(/[\u0000-\u001f\u007f]+/g, '')
		.trim()
		.replace(/^["']|["']$/g, '')
		.trim();
	if (!trimmed) return null;

	const lower = trimmed.toLowerCase();
	const cleaned = lower
		.replace(/\s*\((vibeos(?:\s+suite)?|vibebox|vibedos(?:\s+suite)?)\)\s*$/i, '')
		.trim();
	const basename = cleaned.split(/[\\/]/).pop() ?? cleaned;
	const withoutExt = basename.replace(/\.(exe|com|bat|cmd|cpl|msc)$/i, '');
	const slug = withoutExt.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

	// Built-in Win32 bundle keys like "win2k-calc@winxp", "win11-powershell@win11",
	// or "vapp-win2k-calc@winxp" (from openVabBundleApp) map to their registered Win32 app.
	const strippedVappWin = lower.startsWith('vapp-') ? lower.slice('vapp-'.length) : lower;
	const atIdx = strippedVappWin.indexOf('@');
	const beforeAt = atIdx >= 0 ? strippedVappWin.slice(0, atIdx) : strippedVappWin;
	if (BUILTIN_WIN_BUNDLE_PREFIX_RE.test(beforeAt)) {
		// Only return as an alias if the caller passed a qualifier or vapp- wrapper.
		if (atIdx >= 0 || lower.startsWith('vapp-')) {
			return { kind: 'alias', appId: beforeAt };
		}
	}

	// Direct alias match (full lower, suite-stripped, basename, extension-stripped stem, or slug).
	const aliased =
		GUEST_HOST_APP_ALIASES[lower] ??
		GUEST_HOST_APP_ALIASES[cleaned] ??
		GUEST_HOST_APP_ALIASES[basename] ??
		GUEST_HOST_APP_ALIASES[withoutExt] ??
		GUEST_HOST_APP_ALIASES[slug];
	if (aliased) {
		if (aliased.startsWith('vapp-')) {
			return buildVappTarget(aliased.slice('vapp-'.length), undefined);
		}
		return { kind: 'alias', appId: aliased };
	}

	// Explicit vapp-<pkg>[@<ver>] token.
	if (lower.startsWith('vapp-')) {
		const raw = trimmed.slice('vapp-'.length);
		const [rawPkg, explicitVer] = raw.split('@');
		const pkgId = rawPkg?.trim().toLowerCase();
		if (!pkgId) return null;
		if (pkgId === 'doom') {
			return { kind: 'alias', appId: 'game-doom-win32' };
		}
		return buildVappTarget(pkgId, explicitVer?.trim() || undefined);
	}

	return null;
}

function buildVappTarget(pkgId: string, explicitVersionId: string | undefined): ResolvedHostLaunchTarget {
	const defaults = KNOWN_VAB_OS_DEFAULTS[pkgId];
	const versionId = explicitVersionId || defaults?.versionId;
	const osId = defaults?.osId ?? inferOsIdFromVersionId(versionId);
	return {
		kind: 'vapp',
		appId: `vapp-${pkgId}`,
		pkgId,
		versionId,
		osId,
		title: defaults?.title ?? pkgId,
		icon: defaults?.icon ?? 'applications-system.png',
	};
}
