// rootfs-light: the part of the session's root image that the all-JS boot
// reads, packed at stage time so the page does not fetch the 10.1 MB
// rootfs.data.gz before any wasm program runs. vibeos-session.mjs mounts it
// as the root image and loads the full rootfs.data only when a wasm process
// starts or a JS program reads the bytes of a file the light image left out.
//
// The light image uses the rootfs.json / rootfs.data format (rootfs.py):
// every directory and link of the full image, and the files the prefixes
// below select, at offsets into rootfs-light.data. "absent" lists every
// other file of the full image as [path, mode, size], so a stat, an exists
// or a directory listing (GTK's icon lookup does many) gives the same
// answer as the full image without loading it.

// The Fontconfig configuration and fonts, GTK and xfwm4 themes, the
// shared-mime-info database, /etc (skel, xdg defaults, passwd), the
// session's data files the JS ports read at boot (xfce4 defaults, GSettings
// schemas, backgrounds, menus, .desktop files), the default Tango icon
// theme (xsettings.xml IconThemeName) and its hicolor fallback at the
// 16 to 48 px sizes the panel and desktop draw, and every executable
// (program descriptors of a few bytes each, which the kernel resolves on
// every spawn). The 64 px and larger icons and the Adwaita and HighContrast
// icon themes stay in rootfs.data: 6.6 MB of the 19.1 MB image.
const iconSizes = ['16x16', '22x22', '24x24', '32x32', '44x44', '48x48'];
// Desktop icons use 64 px for tooltips (DEFAULT_TOOLTIP_ICON_SIZE) and HiDPI
// lookups; include the 64 px desktop/file/category icons and the default Panel 2
// 44px@2x (88x88 / 96x96) dock icons so xfdesktop and xfce4-panel never pull
// the full 19 MiB rootfs on boot or hover.
const tango64Categories = ['places', 'devices', 'mimetypes', 'apps', 'status', 'categories'];
const panelDock88Icons = [
	'/usr/share/icons/Tango/88x88/actions/edit-find.png',
	'/usr/share/icons/Tango/88x88/apps/system-file-manager.png',
	'/usr/share/icons/Tango/88x88/apps/utilities-terminal.png',
	'/usr/share/icons/Tango/88x88/apps/web-browser.png',
	'/usr/share/icons/Tango/88x88/places/folder.png',
	'/usr/share/icons/Tango/88x88/places/user-home.png',
	'/usr/share/icons/hicolor/128x128/apps/org.xfce.appfinder.png',
];
export const rootfsLightPrefixes = [
	'/etc/',
	'/usr/share/fonts/',
	'/usr/share/themes/',
	'/usr/share/mime/',
	'/usr/share/xfce4/',
	'/usr/share/glib-2.0/',
	'/usr/share/backgrounds/',
	'/usr/share/applications/',
	'/usr/share/desktop-directories/',
	'/usr/share/pixmaps/',
	'/usr/lib/',
	...['Tango', 'hicolor'].flatMap((theme) => [`/usr/share/icons/${theme}/index.theme`, ...iconSizes.map((size) => `/usr/share/icons/${theme}/${size}/`)]),
	...tango64Categories.map((cat) => `/usr/share/icons/Tango/64x64/${cat}/`),
	...panelDock88Icons,
	'/usr/share/icons/hicolor/64x64/',
	'/usr/share/icons/hicolor/96x96/',
	'/usr/share/icons/Adwaita/index.theme',
	'/usr/share/icons/Adwaita/16x16/',
	'/usr/share/icons/Adwaita/24x24/',
	'/usr/share/icons/Adwaita/32x32/',
	'/usr/share/icons/Adwaita/symbolic/',
];

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

const under = (path, prefix) => path.startsWith(prefix);

// Merge a gzipped binary theme pack (uint32 headerLen + JSON {files:[[path,off,len],...]} + payload)
// into a rootfs index + data buffer, deduplicating identical file payloads and adding parent dirs.
export function mergeRootfsOverlay(index, data, packPath) {
	const raw = gunzipSync(readFileSync(packPath));
	const headerLen = raw.readUInt32LE(0);
	const header = JSON.parse(raw.subarray(4, 4 + headerLen).toString('utf8'));
	const payload = raw.subarray(4 + headerLen);

	const dirMap = new Map(index.dirs);
	const existingByPath = new Map();
	const dedup = new Map();
	for (const entry of index.files) {
		const [path, , start, end] = entry;
		existingByPath.set(path, entry);
		const hash = createHash('sha256').update(data.subarray(start, end)).digest('hex');
		if (!dedup.has(hash)) dedup.set(hash, [start, end]);
	}

	const extraChunks = [];
	let size = data.byteLength;
	const mergedFiles = [...index.files];
	const replaceIndex = new Map();
	mergedFiles.forEach((entry, i) => replaceIndex.set(entry[0], i));

	for (const [vfsPath, offset, length] of header.files) {
		// Ensure all parent directories exist in index.dirs
		let slash = vfsPath.indexOf('/', 1);
		while (slash !== -1) {
			const parentDir = vfsPath.slice(0, slash);
			if (!dirMap.has(parentDir)) dirMap.set(parentDir, 0o040755);
			slash = vfsPath.indexOf('/', slash + 1);
		}
		const bytes = payload.subarray(offset, offset + length);
		const hash = createHash('sha256').update(bytes).digest('hex');
		let range = dedup.get(hash);
		if (!range) {
			range = [size, size + bytes.byteLength];
			dedup.set(hash, range);
			extraChunks.push(bytes);
			size += bytes.byteLength;
		}
		const entry = [vfsPath, 0o100644, range[0], range[1]];
		const prev = replaceIndex.get(vfsPath);
		if (prev !== undefined) mergedFiles[prev] = entry;
		else {
			replaceIndex.set(vfsPath, mergedFiles.length);
			mergedFiles.push(entry);
		}
	}

	mergedFiles.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
	const outData = new Uint8Array(size);
	outData.set(data, 0);
	let at = data.byteLength;
	for (const chunk of extraChunks) {
		outData.set(chunk, at);
		at += chunk.byteLength;
	}
	return {
		index: {
			...index,
			size,
			dirs: [...dirMap.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)),
			files: mergedFiles,
		},
		data: outData,
	};
}

export function buildRootfsLight(index, data, prefixes = rootfsLightPrefixes) {
	const keep = ([path, mode]) => (mode & 0o111) !== 0 || prefixes.some((prefix) => under(path, prefix));
	// several paths can share one byte range (rootfs.py dedupes identical
	// files); the light image keeps that sharing
	const moved = new Map();
	const chunks = [];
	let size = 0;
	const files = [];
	const absent = [];
	for(const entry of index.files) {
		const [path, mode, start, end] = entry;
		if(!keep(entry)) {
			absent.push([path, mode, end - start]);
			continue;
		}
		const key = start + ':' + end;
		let at = moved.get(key);
		if(at === undefined) {
			at = size;
			moved.set(key, at);
			chunks.push(data.subarray(start, end));
			size += end - start;
		}
		files.push([path, mode, at, at + end - start]);
	}
	const bytes = new Uint8Array(size);
	let at = 0;
	for(const chunk of chunks) {
		bytes.set(chunk, at);
		at += chunk.length;
	}
	const light = {
		size,
		dirs: index.dirs,
		files,
		links: index.links,
		full: { size: index.size, files: index.files.length },
		absent,
	};
	return { index: light, data: bytes };
}
