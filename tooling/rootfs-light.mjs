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
	'/usr/share/icons/Adwaita/index.theme',
	'/usr/share/icons/Adwaita/16x16/',
	'/usr/share/icons/Adwaita/24x24/',
	'/usr/share/icons/Adwaita/32x32/',
	'/usr/share/icons/Adwaita/symbolic/',
];

const under = (path, prefix) => path.startsWith(prefix);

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
