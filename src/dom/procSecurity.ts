// Protect guest process environments in Dusk's synthetic /proc mount.
// The upstream text read IPC path omits the caller PID, so an unscoped
// read of /proc/<pid>/environ must not succeed.
import type { FSBackend } from '@nightnetwork/dusk';

interface GuestCaller {
	pid: number;
}

const normalize = (path: string): string => {
	const parts: string[] = [];
	for (const part of path.split('/')) {
		if (!part || part === '.') continue;
		if (part === '..') parts.pop();
		else parts.push(part);
	}
	return '/' + parts.join('/');
};

const environmentOwner = (path: string): string | null => {
	const match = /^\/proc\/(self|[0-9]+)\/environ$/.exec(normalize(path));
	return match?.[1] ?? null;
};

const checkEnvironmentAccess = (path: string, caller?: GuestCaller): void => {
	const owner = environmentOwner(path);
	if (owner === null) return;
	if (
		caller &&
		Number.isSafeInteger(caller.pid) &&
		caller.pid > 0 &&
		(owner === 'self' || Number(owner) === caller.pid)
	)
		return;
	const error = new Error('EACCES: access denied to guest process environment');
	(error as Error & { code: string }).code = 'EACCES';
	throw error;
};

export const guardProcEnvironments = (fs: FSBackend): void => {
	const readFile = fs.readFile.bind(fs);
	const readFileBytes = fs.readFileBytes.bind(fs);
	fs.readFile = (path, caller) => {
		checkEnvironmentAccess(path, caller);
		return readFile(path, caller);
	};
	fs.readFileBytes = (path, caller) => {
		checkEnvironmentAccess(path, caller);
		return readFileBytes(path, caller);
	};
};
