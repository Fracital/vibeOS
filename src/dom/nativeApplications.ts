// The native session's applications in vibeOS's applications folder (full
// build only, src/dom/variant.ts): the upstream .desktop files of the
// session's read-only root file system (/usr/share/applications in
// public/native/session/rootfs.data, indexed by rootfs.json), its PATH
// (/usr/bin and /bin), and the icons those files name from its icon themes.
// Launching one spawns its Exec into the one shared session
// (src/dom/nativeSession.ts).
import type { DesktopAPI } from './types';
import { assetUrl } from './types';
import type { DesktopEntry } from './desktopEntry';
import { desktopEntryFromText } from './desktopEntry';
import { entryIcon, provideIcon, setNativeApplications, syncSystemFolder, systemApplicationsDir } from './appRegistry';
import { nativeSessionApps, nativeSessionBase, openNativeSessionApp } from './nativeSession';
import type { NativeSessionApp } from './nativeSession';

type RootfsFile = [path: string, mode: number, start: number, end: number];
interface RootfsIndex {
	size: number;
	files: RootfsFile[];
}

// Mousepad's own desktop file is not in the session's root file system (the
// Mousepad build installs none); this is upstream org.xfce.mousepad.desktop.in
// of Mousepad e9b6bebf (the pinned build), without translations. A root file
// system that has it wins.
const mousepadDesktop = `[Desktop Entry]
Version=1.0
Name=Mousepad
Comment=Simple Text Editor
GenericName=Text Editor
Exec=mousepad %U
Icon=org.xfce.mousepad
Terminal=false
StartupNotify=true
Type=Application
Categories=Utility;TextEditor;GTK;
MimeType=text/plain;application/x-zerosize;
Actions=preferences;
Keywords=Edit;Text;Simple;XFCE;Lightweight;Fast;

[Desktop Action preferences]
Name=Mousepad Preferences
Exec=mousepad --preferences
`;

// The session page fetches rootfs.data whole a moment later (vibeos-session.mjs),
// so this install reads it with the same plain request: the session then
// revalidates the cached copy instead of downloading it again. A copy fetched
// with a Range header is not reused that way (Firefox downloaded the 11 MB file
// twice per boot), and the live server ignores ranges anyway. One copy serves
// every read of this install.
const wholeFiles = new Map<string, Promise<Uint8Array>>();
const readRange = async (url: string, start: number, end: number): Promise<Uint8Array> => {
	let whole = wholeFiles.get(url);
	if (!whole) {
		whole = fetch(url).then(async (response) => {
			if (!response.ok) throw Error(`${url}: HTTP ${response.status}`);
			return new Uint8Array(await response.arrayBuffer());
		});
		wholeFiles.set(url, whole);
		whole.catch(() => wholeFiles.delete(url));
	}
	const bytes = await whole;
	if (bytes.length < end) throw Error(`${url}: ${bytes.length} bytes, a read up to ${end}`);
	return bytes.slice(start, end);
};

// where an icon theme name is in the session's themes at 16 px, as GTK looks
// it up (the hicolor fallback, then Tango)
const iconFile = (paths: ReadonlyMap<string, RootfsFile>, name: string): RootfsFile | null => {
	const candidates = [
		`/usr/share/icons/hicolor/16x16/apps/${name}.png`,
		`/usr/share/icons/hicolor/16x16/${name}.png`,
		...['apps', 'actions', 'categories', 'status', 'places', 'devices', 'mimetypes'].map(
			(context) => `/usr/share/icons/Tango/16x16/${context}/${name}.png`
		),
	];
	for (const candidate of candidates) {
		const file = paths.get(candidate);
		if (file) return file;
	}
	return null;
};

const identityFor = (argv0: string, entry: DesktopEntry | null): NativeSessionApp['identity'] => {
	const known = Object.values(nativeSessionApps).find((app) => app.argv[0] === argv0);
	return (
		known?.identity ?? { appId: 'native-' + argv0, title: entry?.name ?? argv0, icon: entryIcon(entry?.icon ?? '') }
	);
};

let started: Promise<void> | null = null;
const install = async (api: DesktopAPI): Promise<void> => {
	performance.mark('vibeos:apps-install');
	const base = assetUrl(nativeSessionBase);
	let index: RootfsIndex;
	try {
		const response = await fetch(base + 'rootfs.json');
		if (!response.ok) throw Error(`HTTP ${response.status}`);
		index = (await response.json()) as RootfsIndex;
	} catch (error) {
		// the runtime is not staged: no native applications
		console.warn('vibeOS: the native session is not available, its applications are not listed', error);
		return;
	}
	performance.mark('vibeos:apps-index');
	const paths = new Map(index.files.map((file) => [file[0], file]));
	const programs = index.files
		.filter(([path]) => /^\/(?:usr\/)?bin\/[^/]+$/.test(path))
		.map(([path]) => path.slice(path.lastIndexOf('/') + 1));
	const desktopFiles = index.files.filter(([path]) => /^\/usr\/share\/applications\/[^/]+\.desktop$/.test(path));
	const files: Array<{ path: string; text: string }> = [];
	if (desktopFiles.length) {
		const start = Math.min(...desktopFiles.map((file) => file[2]));
		const end = Math.max(...desktopFiles.map((file) => file[3]));
		const bytes = await readRange(base + 'rootfs.data', start, end);
		const decoder = new TextDecoder();
		for (const [path, , from, to] of desktopFiles)
			files.push({
				path: systemApplicationsDir + path.slice('/usr/share/applications'.length),
				text: decoder.decode(bytes.subarray(from - start, to - start)),
			});
	}
	if (!files.some((file) => file.path.endsWith('/org.xfce.mousepad.desktop')))
		files.push({ path: systemApplicationsDir + '/org.xfce.mousepad.desktop', text: mousepadDesktop });
	// gtk-client is the demo window. It is not a menu program.
	for (const file of files) {
		const leaf = file.path.slice(file.path.lastIndexOf('/') + 1);
		if (leaf !== 'vibeos-gtk-client.desktop' && leaf !== 'gtk3-demo.desktop') continue;
		if (/^NoDisplay=true\s*$/m.test(file.text)) continue;
		if (/^NoDisplay=/m.test(file.text)) file.text = file.text.replace(/^NoDisplay=.*$/m, 'NoDisplay=true');
		else file.text = file.text.replace(/\[Desktop Entry\][^\n]*\n/, (header) => header + 'NoDisplay=true\n');
	}
	setNativeApplications(files, programs, async (argv, entry) => {
		const pid = await openNativeSessionApp(api, {
			title: entry?.name ?? argv[0],
			genericName: entry?.genericName ?? '',
			argv,
			identity: identityFor(argv[0], entry),
		});
		return pid !== null;
	});
	// the icons the files name, from the session's own themes
	const names = new Set<string>();
	for (const file of files) {
		const entry = desktopEntryFromText('icon', file.path, file.text, 'C');
		if (entry?.icon && !entry.icon.includes('/')) names.add(entry.icon);
	}
	await Promise.all(
		[...names].map(async (name) => {
			const file = iconFile(paths, name);
			if (!file) return;
			try {
				const bytes = await readRange(base + 'rootfs.data', file[2], file[3]);
				provideIcon(name, URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'image/png' })));
			} catch {
				// the Tango counterpart stays
			}
		})
	);
	wholeFiles.clear();
	performance.mark('vibeos:apps-icons');
	// the panel has no file monitor, so Garcon only sees files already written
	await syncSystemFolder();
	performance.mark('vibeos:apps-synced');
	window.dispatchEvent(new Event('vibeos:apps-changed'));
};

// callers can await the one install, including the one registerApplications started
export const installNativeApplications = (api: DesktopAPI): Promise<void> => {
	started ??= install(api);
	return started;
};
