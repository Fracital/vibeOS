// The page mounts a running VM's disk into its virtual file system (/mnt/vm) for the file
// manager; native vibeBox has no page file system to mount it in.
export function registerRunningVmDisk(_vm: unknown, _opts?: unknown): null {
	return null;
}
export function unregisterRunningVmDisk(_vmId: string, _opts?: unknown): boolean {
	return false;
}
export function notifyVmDiskWrite(_vmId: string, _relPath?: string): void {}
export function isVextUrl(url: string | undefined): boolean {
	return Boolean(url && /\.vext(\.br)?(\?|$)/.test(url));
}
