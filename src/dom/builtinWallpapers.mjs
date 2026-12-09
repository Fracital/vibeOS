// Built-in vibeOS wallpapers served lazily from /wallpapers/ and mounted
// under /usr/share/backgrounds/xfce without inflating rootfs.data.
export const WALLPAPER_GUEST_DIR = '/usr/share/backgrounds/xfce';
export const WALLPAPER_SHARE_DIR = '/usr/share/wallpapers';
export const WALLPAPER_USER_PARENT = '/home/user/Pictures';
export const WALLPAPER_USER_DIR = '/home/user/Pictures/wallpapers';
export const WALLPAPER_ROOTS = Object.freeze([WALLPAPER_SHARE_DIR, WALLPAPER_GUEST_DIR, WALLPAPER_USER_DIR]);
export const WALLPAPER_URL_PREFIX = '/wallpapers/';
export const DEFAULT_WALLPAPER_REL = "darcy/darcy's room.jpeg";
export const DEFAULT_WALLPAPER_PATH = WALLPAPER_SHARE_DIR + '/' + DEFAULT_WALLPAPER_REL;

/** @type {ReadonlyArray<{ readonly path: string; readonly size: number; readonly mime: string }>} */
export const BUILTIN_WALLPAPERS = Object.freeze([
	{ path: 'BlackSand.jpg', size: 2173081, mime: 'image/jpeg' },
	{ path: 'T-Mobile.png', size: 1976654, mime: 'image/png' },
	{ path: 'ai s5.png', size: 892837, mime: 'image/png' },
	{ path: 'black jew.png', size: 2063123, mime: 'image/png' },
	{ path: 'brian meidell wallpaper.png', size: 569340, mime: 'image/png' },
	{ path: 'cover.jpg', size: 1605674, mime: 'image/jpeg' },
	{ path: "darcy's bedroom.jpeg", size: 48347, mime: 'image/jpeg' },
	{ path: "darcy's living room.jpeg", size: 66843, mime: 'image/jpeg' },
	{ path: "darcy's room.jpeg", size: 220108, mime: 'image/jpeg' },
	{ path: "darcy/darcy's bedroom.jpeg", size: 309553, mime: 'image/jpeg' },
	{ path: "darcy/darcy's living room.jpeg", size: 392287, mime: 'image/jpeg' },
	{ path: "darcy/darcy's room.jpeg", size: 514726, mime: 'image/jpeg' },
	{ path: 'darcy/hi.jpg', size: 242654, mime: 'image/jpeg' },
	{ path: "darcy/low/darcy's bedroom.jpeg", size: 48347, mime: 'image/jpeg' },
	{ path: "darcy/low/darcy's living room.jpeg", size: 66843, mime: 'image/jpeg' },
	{ path: "darcy/low/darcy's room.jpeg", size: 220108, mime: 'image/jpeg' },
	{ path: 'look down.jpg', size: 5619889, mime: 'image/jpeg' },
	{ path: 'mr rape.png', size: 4068517, mime: 'image/png' },
	{ path: 'obsidian.jpg', size: 3043896, mime: 'image/jpeg' },
	{ path: 'rs-227969-kanye.webp', size: 178362, mime: 'image/webp' },
	{ path: 'spek/look1.png', size: 243139, mime: 'image/png' },
	{ path: 'spek/look2.png', size: 234319, mime: 'image/png' },
	{ path: 'spek/look3.png', size: 238165, mime: 'image/png' },
	{ path: 'spek/looktall1.jpg', size: 797518, mime: 'image/jpeg' },
	{ path: 'spek/looktall2-fixed-blur.jpg', size: 255381, mime: 'image/jpeg' },
	{ path: 'spek/looktall2-fixed.jpg', size: 898967, mime: 'image/jpeg' },
	{ path: 'spek/looktall2.jpg', size: 919787, mime: 'image/jpeg' },
	{ path: 'spek/looktall3.jpg', size: 806019, mime: 'image/jpeg' },
	{ path: 'spek/looktall3~2.jpg', size: 885355, mime: 'image/jpeg' },
	{ path: 'venetian_snares_songs_about_my_cats_3840_x_2160.png', size: 1049033, mime: 'image/png' },
	{ path: 'vibeOS/GardenTilesCT.png', size: 4078182, mime: 'image/png' },
	{ path: 'vibeOS/SysYA.png', size: 9668, mime: 'image/png' },
	{ path: 'vibeOS/SysYABranded.png', size: 42878, mime: 'image/png' },
	{ path: 'vibeOS/SysYADark.png', size: 9550, mime: 'image/png' },
	{ path: 'vibeOS/a.png', size: 1649456, mime: 'image/png' },
	{ path: 'vibeOS/b.png', size: 1054076, mime: 'image/png' },
	{ path: 'wall.gif', size: 5621956, mime: 'image/gif' },
	{ path: 'windows.png', size: 393579, mime: 'image/png' },
	{ path: 'windowsgayleft.png', size: 352354, mime: 'image/png' },
	{ path: 'ye stare.png', size: 327767, mime: 'image/png' },
	{ path: 'ye.jpg', size: 497175, mime: 'image/jpeg' },
	{ path: 'ye1.jpg', size: 513631, mime: 'image/jpeg' },
]);

/** @type {Map<string, { readonly path: string; readonly size: number; readonly mime: string }>} */
const filesByGuestPath = new Map();
/** @type {Map<string, Set<string>>} */
const dirSets = new Map(WALLPAPER_ROOTS.map((root) => [root, new Set()]));

for (const root of WALLPAPER_ROOTS) {
	for (const entry of BUILTIN_WALLPAPERS) {
		const fullPath = root + '/' + entry.path;
		filesByGuestPath.set(fullPath, entry);
		const parts = entry.path.split('/');
		let currentDir = root;
		for (let i = 0; i < parts.length; i++) {
			const name = parts[i];
			let set = dirSets.get(currentDir);
			if (!set) {
				set = new Set();
				dirSets.set(currentDir, set);
			}
			set.add(name);
			if (i < parts.length - 1) {
				currentDir += '/' + name;
				if (!dirSets.has(currentDir)) dirSets.set(currentDir, new Set());
			}
		}
	}
}

/** @type {Map<string, ReadonlyArray<string>>} */
const dirsByGuestPath = new Map();
for (const [dir, children] of dirSets) {
	dirsByGuestPath.set(dir, Object.freeze([...children].sort()));
}

/** @type {Map<string, Uint8Array>} */
const byteCache = new Map();
/** @type {Map<string, Promise<Uint8Array>>} */
const inflight = new Map();
let defaultPrefetched = false;

export function wallpaperUrl(relPath) {
	return WALLPAPER_URL_PREFIX + relPath.split('/').map(encodeURIComponent).join('/');
}

export function getBuiltinWallpaperFile(guestPath) {
	return filesByGuestPath.get(guestPath);
}

export function isBuiltinWallpaperDir(guestPath) {
	return dirsByGuestPath.has(guestPath);
}

export function isBuiltinWallpaperSubdir(guestPath) {
	return guestPath !== WALLPAPER_GUEST_DIR && dirsByGuestPath.has(guestPath);
}

export function isBuiltinWallpaperEntry(guestPath) {
	return filesByGuestPath.has(guestPath) || isBuiltinWallpaperSubdir(guestPath);
}

export function listBuiltinWallpaperDir(guestPath) {
	const entries = dirsByGuestPath.get(guestPath);
	return entries ? [...entries] : null;
}

export async function readBuiltinWallpaperBytes(guestPath) {
	const entry = filesByGuestPath.get(guestPath);
	if (!entry) {
		throw Object.assign(new Error('ENOENT: ' + guestPath), { code: 'ENOENT', errno: 44, path: guestPath });
	}
	const key = entry.path;
	const cached = byteCache.get(key);
	if (cached) return cached.slice();
	let pending = inflight.get(key);
	if (!pending) {
		const url = wallpaperUrl(entry.path);
		pending = fetch(url).then(async (response) => {
			if (!response.ok) {
				throw Object.assign(new Error(`EIO: wallpaper fetch failed (${response.status}): ${url}`), {
					code: 'EIO',
					errno: 29,
					path: guestPath,
				});
			}
			const bytes = new Uint8Array(await response.arrayBuffer());
			byteCache.set(key, bytes);
			return bytes;
		}).finally(() => {
			inflight.delete(key);
		});
		inflight.set(key, pending);
	}
	const bytes = await pending;
	return bytes.slice();
}

export function prefetchDefaultWallpaper() {
	if (defaultPrefetched) return;
	if (typeof fetch !== 'function' || typeof globalThis.location === 'undefined') return;
	defaultPrefetched = true;
	void readBuiltinWallpaperBytes(DEFAULT_WALLPAPER_PATH).catch(() => {
		defaultPrefetched = false;
	});
}
