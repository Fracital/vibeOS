// The native CLI adapter supplies these facts from the *session* kernel.
// No browser globals, host filesystem, or hardcoded device facts.
export interface Uname {
	sysname: string;
	nodename: string;
	release: string;
	version: string;
	machine: string;
}
export interface GuestStatvfs {
	bsize: number;
	frsize: number;
	blocks: number;
	bfree: number;
	bavail: number;
	files: number;
	ffree: number;
	flags: number;
}
export interface GuestIdentity {
	uid: number;
	userName: string;
	fullUserName: string;
	homeDir: string;
	userShell: string;
	exePath: string;
	pid: number;
	ppid: number;
	cwd: string;
}
export interface Guest {
	readonly env: Readonly<Record<string, string | undefined>>;
	readonly identity: GuestIdentity;
	readonly isTTY: boolean;
	readonly cols: number;
	readonly pageSize: number;
	readonly terminalLightTheme?: boolean;
	uname(): Promise<Uname>;
	readText(path: string): Promise<string | undefined>;
	readLink?(path: string): Promise<string | undefined>;
	readDir(path: string): Promise<readonly string[] | undefined>;
	statvfs(path: string): Promise<GuestStatvfs | undefined>;
	xfconf(channel: string, property: string): Promise<string | number | boolean | undefined>;
	run(argv: readonly string[]): Promise<{ code: number; stdout: string; stderr: string }>;
	now(): number;
	// The libc local time zone in the session, minutes east of UTC.
	timezoneOffset(epoch: number): number;
}
export type Failure = { error: string };
export type Detection<T> = T | Failure;
export function failed(value: object): value is Failure { return 'error' in value; }
export const property = (text: string, key: string, separator = ':'): string => {
	for (const line of text.split('\n')) {
		const i = line.indexOf(separator);
		if (i < 0 || line.slice(0, i).trim() !== key) continue;
		const value = line.slice(i + 1).trim();
		return value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.at(-1) === value[0] ? value.slice(1, -1) : value;
	}
	return '';
};
