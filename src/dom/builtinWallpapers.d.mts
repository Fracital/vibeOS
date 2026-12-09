export interface BuiltinWallpaperEntry {
	readonly path: string;
	readonly size: number;
	readonly mime: string;
}

export declare const WALLPAPER_GUEST_DIR: '/usr/share/backgrounds/xfce';
export declare const WALLPAPER_SHARE_DIR: '/usr/share/wallpapers';
export declare const WALLPAPER_USER_PARENT: '/home/user/Pictures';
export declare const WALLPAPER_USER_DIR: '/home/user/Pictures/wallpapers';
export declare const WALLPAPER_ROOTS: ReadonlyArray<string>;
export declare const WALLPAPER_URL_PREFIX: '/wallpapers/';
export declare const DEFAULT_WALLPAPER_REL: "darcy/darcy's room.jpeg";
export declare const DEFAULT_WALLPAPER_PATH: "/usr/share/wallpapers/darcy/darcy's room.jpeg";
export declare const BUILTIN_WALLPAPERS: ReadonlyArray<BuiltinWallpaperEntry>;

export declare function wallpaperUrl(relPath: string): string;
export declare function getBuiltinWallpaperFile(guestPath: string): BuiltinWallpaperEntry | undefined;
export declare function isBuiltinWallpaperDir(guestPath: string): boolean;
export declare function isBuiltinWallpaperSubdir(guestPath: string): boolean;
export declare function isBuiltinWallpaperEntry(guestPath: string): boolean;
export declare function listBuiltinWallpaperDir(guestPath: string): string[] | null;
export declare function readBuiltinWallpaperBytes(guestPath: string): Promise<Uint8Array>;
export declare function prefetchDefaultWallpaper(): void;
