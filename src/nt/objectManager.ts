// NT Object Manager, drive-letter path translator, prefix bootstrap, and handle table.

import {
	NtStatus,
	type NtFsLike,
	type NtHandle,
	type NtObjectType,
	type NtStatusCode,
} from './types';

export const DEFAULT_WINE_PREFIX = '/home/user/.wine';

export interface NtHandleEntry<T = unknown> {
	handle: NtHandle;
	type: NtObjectType;
	refCount: number;
	accessMask: number;
	object: T;
	closed: boolean;
}

export class NtHandleTable {
	private nextHandle = 0x100;
	private readonly entries = new Map<NtHandle, NtHandleEntry>();

	allocate<T>(type: NtObjectType, object: T, accessMask = 0): NtHandle {
		const handle = this.nextHandle;
		this.nextHandle += 4;
		this.entries.set(handle, {
			handle,
			type,
			refCount: 1,
			accessMask,
			object,
			closed: false,
		});
		return handle;
	}

	get<T>(handle: NtHandle, expectedType?: NtObjectType): NtHandleEntry<T> | undefined {
		const entry = this.entries.get(handle);
		if (!entry || entry.closed) return undefined;
		if (expectedType && entry.type !== expectedType) return undefined;
		return entry as NtHandleEntry<T>;
	}

	addRef(handle: NtHandle): NtStatusCode {
		const entry = this.entries.get(handle);
		if (!entry || entry.closed) return NtStatus.STATUS_INVALID_HANDLE;
		entry.refCount += 1;
		return NtStatus.STATUS_SUCCESS;
	}

	close(handle: NtHandle): NtStatusCode {
		const entry = this.entries.get(handle);
		if (!entry || entry.closed) return NtStatus.STATUS_INVALID_HANDLE;
		entry.refCount -= 1;
		if (entry.refCount <= 0) {
			entry.closed = true;
			this.entries.delete(handle);
		}
		return NtStatus.STATUS_SUCCESS;
	}

	list(): NtHandleEntry[] {
		return [...this.entries.values()].filter((e) => !e.closed);
	}
}

export function normalizePosixPath(path: string): string {
	const raw = path.replace(/\\/g, '/');
	const parts = raw.split('/');
	const out: string[] = [];
	for (const part of parts) {
		if (!part || part === '.') continue;
		if (part === '..') {
			out.pop();
		} else {
			out.push(part);
		}
	}
	return '/' + out.join('/');
}

export class NtObjectManager {
	readonly prefix: string;
	private readonly drives = new Map<string, string>();
	readonly handles = new NtHandleTable();
	private bootstrapped = false;

	constructor(prefix = DEFAULT_WINE_PREFIX) {
		this.prefix = normalizePosixPath(prefix || DEFAULT_WINE_PREFIX);
		this.drives.set('C', `${this.prefix}/drive_c`);
		this.drives.set('Z', '/');
	}

	setDrive(letter: string, posixRoot: string): void {
		const key = letter.trim().toUpperCase().replace(/:$/, '');
		if (!/^[A-Z]$/.test(key)) {
			throw new Error(`Invalid drive letter: ${letter}`);
		}
		this.drives.set(key, normalizePosixPath(posixRoot));
	}

	getDrive(letter: string): string | undefined {
		const key = letter.trim().toUpperCase().replace(/:$/, '');
		return this.drives.get(key);
	}

	listDrives(): Array<{ letter: string; target: string }> {
		return [...this.drives.entries()]
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
			.map(([letter, target]) => ({ letter: `${letter}:`, target }));
	}

	/**
	 * Translate a Windows or NT namespace path into a POSIX VFS path.
	 * Supports C:\..., Z:\..., \??\C:\..., \\?\C:\..., \DosDevices\C:\...,
	 * \Device\HarddiskVolume1\..., relative Windows paths, and POSIX paths.
	 */
	windowsToPosix(inputPath: string, cwdPosix = `${this.prefix}/drive_c/Users/user`): string {
		let p = inputPath.trim();
		if (!p) return normalizePosixPath(cwdPosix);

		// Strip Win32 extended-length and NT DosDevices prefixes
		if (p.startsWith('\\\\?\\') || p.startsWith('\\??\\')) {
			p = p.slice(4);
		} else if (/^\\DosDevices\\/i.test(p)) {
			p = p.slice('\\DosDevices\\'.length);
		} else if (/^\\Device\\HarddiskVolume1(\\|$)/i.test(p)) {
			const rest = p.slice('\\Device\\HarddiskVolume1'.length);
			p = 'C:' + (rest.startsWith('\\') ? rest : '\\' + rest);
		}

		// Already an absolute POSIX path (not starting with a drive letter)
		if (p.startsWith('/') && !/^\/[A-Za-z]:/.test(p)) {
			return normalizePosixPath(p);
		}

		// Drive-letter path: C:, C:\foo, C:/foo, C:relative
		const driveMatch = /^([A-Za-z]):(.*)$/.exec(p);
		if (driveMatch) {
			const letter = driveMatch[1].toUpperCase();
			const rest = driveMatch[2].replace(/\\/g, '/');
			const root = this.drives.get(letter) ?? `${this.prefix}/drive_${letter.toLowerCase()}`;
			if (!rest || rest === '/') {
				return normalizePosixPath(root);
			}
			const trimmedRest = rest.startsWith('/') ? rest.slice(1) : rest;
			if (root === '/') {
				return normalizePosixPath('/' + trimmedRest);
			}
			return normalizePosixPath(`${root}/${trimmedRest}`);
		}

		// Rooted on current drive (e.g. \Windows\System32)
		if (p.startsWith('\\')) {
			const curWin = this.posixToWindows(cwdPosix);
			const curDrive = curWin[0]?.toUpperCase() || 'C';
			const root = this.drives.get(curDrive) ?? `${this.prefix}/drive_c`;
			const rest = p.replace(/\\/g, '/').replace(/^\/+/, '');
			return normalizePosixPath(root === '/' ? `/${rest}` : `${root}/${rest}`);
		}

		// Relative path
		const rel = p.replace(/\\/g, '/');
		const base = normalizePosixPath(cwdPosix);
		return normalizePosixPath(base === '/' ? `/${rel}` : `${base}/${rel}`);
	}

	/**
	 * Translate a POSIX VFS path into a Windows drive-letter path.
	 * Maps ${prefix}/drive_c -> C:\ and other paths -> Z:\ (or matching custom drive).
	 */
	posixToWindows(posixPath: string, cwdPosix = '/home/user'): string {
		let abs = posixPath.trim();
		if (!abs) abs = cwdPosix;
		if (!abs.startsWith('/')) {
			abs = `${normalizePosixPath(cwdPosix)}/${abs}`;
		}
		abs = normalizePosixPath(abs);

		// Prefer the longest non-root drive match first (e.g. C: before Z:)
		const candidates = [...this.drives.entries()]
			.filter(([, target]) => target !== '/')
			.sort(([, a], [, b]) => b.length - a.length);

		for (const [letter, target] of candidates) {
			if (abs === target) {
				return `${letter}:\\`;
			}
			if (abs.startsWith(target + '/')) {
				const rel = abs.slice(target.length + 1).replace(/\//g, '\\');
				return `${letter}:\\${rel}`;
			}
		}

		// Fallback to Z: mapped to /
		if (abs === '/') return 'Z:\\';
		return `Z:\\${abs.slice(1).replace(/\//g, '\\')}`;
	}

	/**
	 * Auto-bootstrap the Wine/LiberNT prefix directory tree in the VFS.
	 */
	async bootstrapPrefix(fs: NtFsLike): Promise<void> {
		if (this.bootstrapped) {
			if (await fs.exists(`${this.prefix}/drive_c/Windows/System32`)) {
				return;
			}
		}

		const driveC = `${this.prefix}/drive_c`;
		const dirs = [
			this.prefix,
			`${this.prefix}/dosdevices`,
			driveC,
			`${driveC}/Windows`,
			`${driveC}/Windows/System32`,
			`${driveC}/Windows/System32/drivers`,
			`${driveC}/Windows/System32/drivers/etc`,
			`${driveC}/Windows/SysWOW64`,
			`${driveC}/Windows/Temp`,
			`${driveC}/Program Files`,
			`${driveC}/Program Files (x86)`,
			`${driveC}/ProgramData`,
			`${driveC}/Users`,
			`${driveC}/Users/user`,
			`${driveC}/Users/user/Desktop`,
			`${driveC}/Users/user/Documents`,
			`${driveC}/Users/user/AppData`,
			`${driveC}/Users/user/AppData/Local`,
			`${driveC}/Users/user/AppData/Local/Temp`,
			`${driveC}/Temp`,
		];

		for (const dir of dirs) {
			if (!(await fs.exists(dir))) {
				await fs.mkdir(dir, { recursive: true });
			}
		}

		const winIni = `${driveC}/Windows/win.ini`;
		if (!(await fs.exists(winIni))) {
			await fs.writeFile(
				winIni,
				'[windows]\r\nload=\r\nrun=\r\n[Desktop]\r\nWallpaper=(None)\r\n[LiberNT]\r\nRuntime=nt-compat-ts\r\n',
			);
		}

		const hostsPath = `${driveC}/Windows/System32/drivers/etc/hosts`;
		if (!(await fs.exists(hostsPath))) {
			await fs.writeFile(hostsPath, '127.0.0.1 localhost\r\n::1 localhost\r\n');
		}

		this.bootstrapped = true;
	}
}
