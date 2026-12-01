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
import { entryIcon, provideIcon, setNativeApplications, systemApplicationsDir } from './appRegistry';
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

// rootfs.data is staged a second time as rootfs.data.gz (tooling/stage-native.mjs):
// the CDN sends a file without a compressible Content-Type as it is, 13.0 MB
// against 6.1 MB gzip -9. This install reads the .gz with DecompressionStream and
// leaves the bytes for the session frame (window.vibeosNativeRootfs, taken by
// vibeos-session.mjs), which fetched the file again before: Firefox did not
// reuse this page's copy and downloaded it twice per cold boot. One copy
// serves every read of this install.
export interface NativeRootfsShare {
	// the absolute URL of the rootfs.data the bytes are
	url: string;
	bytes: Promise<Uint8Array>;
}
declare global {
	interface Window {
		vibeosNativeRootfs?: NativeRootfsShare | null;
	}
}
// a CDN that decoded a .gz on its own (Content-Encoding) hands over the plain bytes
const gunzip = async (buffer: ArrayBuffer): Promise<Uint8Array> => {
	const head = new Uint8Array(buffer, 0, Math.min(2, buffer.byteLength));
	if (head[0] !== 0x1f || head[1] !== 0x8b) return new Uint8Array(buffer);
	const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'));
	return new Uint8Array(await new Response(stream).arrayBuffer());
};
// credentials:'omit' matches the head preload's crossorigin="anonymous",
// so the browser reuses the preloaded bytes instead of downloading again
// (astro.config.mjs preloadHints, src/pages/index.astro).
const fetchWhole = async (url: string): Promise<Uint8Array> => {
	if (url.endsWith('/rootfs.data') && typeof DecompressionStream === 'function') {
		try {
			const response = await fetch(url + '.gz', { credentials: 'omit' });
			if (!response.ok) throw Error(`HTTP ${response.status}`);
			return await gunzip(await response.arrayBuffer());
		} catch (error) {
			console.warn(`vibeOS: ${url}.gz did not load, fetching ${url}`, error);
		}
	}
	const response = await fetch(url, { credentials: 'omit' });
	if (!response.ok) throw Error(`${url}: HTTP ${response.status}`);
	return new Uint8Array(await response.arrayBuffer());
};
const wholeFiles = new Map<string, Promise<Uint8Array>>();
const readRange = async (url: string, start: number, end: number): Promise<Uint8Array> => {
	let whole = wholeFiles.get(url);
	if (!whole) {
		whole = fetchWhole(url);
		wholeFiles.set(url, whole);
		whole.catch(() => wholeFiles.delete(url));
		if (url.endsWith('/rootfs.data')) window.vibeosNativeRootfs = { url: new URL(url, location.href).href, bytes: whole };
	}
	const bytes = await whole;
	if (bytes.length < end) throw Error(`${url}: ${bytes.length} bytes, a read up to ${end}`);
	return bytes.slice(start, end);
};

// The native host publishes selected packed launchers in Dusk's synthetic
// /bin. Verify their bytes with the same shared root-image reader as icons.
export const readNativeLaunchers = async (base: string, paths: readonly string[]): Promise<Map<string, string>> => {
	const response = await fetch(base + 'rootfs.json', { credentials: 'omit' });
	if (!response.ok) throw Error(`rootfs.json: HTTP ${response.status}`);
	const index = (await response.json()) as RootfsIndex;
	const result = new Map<string, string>();
	for (const path of paths) {
		const entry = index.files.find(file => file[0] === path);
		if (!entry || entry[1] !== 0o100755) throw Error('Native launcher missing: ' + path);
		const text = new TextDecoder().decode(await readRange(base + 'rootfs.data', entry[2], entry[3]));
		if (text !== '#!vibeos-wasm busybox\n') throw Error('Unexpected BusyBox launcher: ' + path);
		result.set(path, text);
	}
	return result;
};

// where an icon theme name is in the session's themes at 16 px, as GTK looks
// it up (the hicolor fallback, then Tango)
// an icon's files in the session's themes, 16 px first: the hicolor icons
// Xfce installs (48, 96 and 128 px beside 16) or Tango's (44 and 88 px, the
// HTML panel's launchers at 1x and 2x, beside 16), so a launcher drawn at
// 44 px is not the 16 px file scaled up
const iconFiles = (paths: ReadonlyMap<string, RootfsFile>, name: string): Array<readonly [RootfsFile, number]> => {
	const themes: Array<Array<readonly [string, number]>> = [
		[['hicolor/16x16/apps', 16], ['hicolor/48x48/apps', 48], ['hicolor/96x96/apps', 96], ['hicolor/128x128/apps', 128]],
		[['hicolor/16x16', 16]],
		...['apps', 'actions', 'categories', 'status', 'places', 'devices', 'mimetypes'].map((context) => [
			[`Tango/16x16/${context}`, 16] as const,
			[`Tango/44x44/${context}`, 44] as const,
			[`Tango/88x88/${context}`, 88] as const,
		]),
	];
	for (const theme of themes) {
		if (!paths.has(`/usr/share/icons/${theme[0][0]}/${name}.png`)) continue;
		return theme.flatMap(([dir, size]) => {
			const file = paths.get(`/usr/share/icons/${dir}/${name}.png`);
			return file ? [[file, size] as const] : [];
		});
	}
	return [];
};

const identityFor = (argv0: string, entry: DesktopEntry | null): NativeSessionApp['identity'] => {
	const known = Object.values(nativeSessionApps).find((app) => app.argv[0] === argv0);
	return (
		{ ...(known?.identity ?? { appId: 'native-' + argv0, title: entry?.name ?? argv0, icon: entryIcon(entry?.icon ?? '') }),
			desktopId: entry?.id, program: argv0 }
	);
};

let started: Promise<void> | null = null;
const install = async (api: DesktopAPI): Promise<void> => {
	performance.mark('vibeos:apps-install');
	const base = assetUrl(nativeSessionBase);
	let index: RootfsIndex;
	try {
		const response = await fetch(base + 'rootfs.json', { credentials: 'omit' });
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
	const written = setNativeApplications(files, programs, async (argv, entry) => {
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
			const found = iconFiles(paths, name);
			if (!found.length) return;
			try {
				const urls = await Promise.all(
					found.map(async ([file, size]) => {
						const bytes = await readRange(base + 'rootfs.data', file[2], file[3]);
						return [URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'image/png' })), size] as const;
					})
				);
				provideIcon(name, urls[0][0], urls.slice(1));
			} catch {
				// the Tango counterpart stays
			}
		})
	);
	wholeFiles.clear();
	performance.mark('vibeos:apps-icons');
	// the panel has no file monitor, so Garcon only sees files already written.
	// The icons do not change the folder (its Icon= names do not depend on them),
	// so the sync setNativeApplications started covers it: a new full pass here
	// rewrote nothing and, once rootfs.data.gz made the icons come after that
	// sync, cost 0.9 s in Firefox while the session booted
	await written;
	performance.mark('vibeos:apps-synced');
	window.dispatchEvent(new Event('vibeos:apps-changed'));
};

// callers can await the one install, including the one registerApplications started
export const installNativeApplications = (api: DesktopAPI): Promise<void> => {
	started ??= install(api);
	return started;
};
