// xfce4-session f6e8535b, xfsm-global.c and settings/xfae-model.h.
// All paths and process launches belong to the guest session.
import type { DesktopEntry, FileSystem, Launcher } from '../../vgtk/platform/types';

export const RunHook = { Login: 0, Logout: 1, Shutdown: 2, Restart: 3, Suspend: 4, Hibernate: 5, HybridSleep: 6, SwitchUser: 7 } as const;
export type RunHook = typeof RunHook[keyof typeof RunHook];
type Services = { fs: Pick<FileSystem, 'readDir' | 'readFile' | 'stat'>; launcher: Pick<Launcher, 'launch'>; env: Readonly<Record<string, string>> };
const list = (s?: string): string[] => s?.split(';').filter(Boolean) ?? [];
const isTrue = (s?: string): boolean => s?.toLowerCase() === 'true';
const hasXfce = (s?: string): boolean => list(s).some(item => item.toLowerCase() === 'xfce');

function desktopGroup(text: string): Map<string, string> | undefined {
	let inGroup = false;
	let result: Map<string, string> | undefined;
	for (const line of text.split(/\r?\n/)) {
		const trim = line.trim();
		if (trim.startsWith('[')) {
			inGroup = trim === '[Desktop Entry]';
			if (inGroup) result ??= new Map();
		} else if (inGroup && trim && !trim.startsWith('#')) {
			const eq = trim.indexOf('=');
			if (eq > 0) result!.set(trim.slice(0, eq).trim(), trim.slice(eq + 1).trim()
				.replace(/\\([sntr\\])/g, (_, c: string) => ({s:' ',n:'\n',t:'\t',r:'\r','\\':'\\'}[c]!)));
		}
	}
	return result;
}

export async function checkValidExec(exec: string, services: Pick<Services, 'env' | 'fs'>): Promise<boolean> {
	const paths = exec.startsWith('/') ? [exec] : (services.env.PATH || '/usr/local/bin:/usr/bin:/bin').split(':')
		.map(dir => (dir || '.') + '/' + exec.split(' ')[0]);
	for (const path of paths) {
		try {
			const stat = await services.fs.stat(path);
			if (!stat.directory && stat.executable === true) return true;
		} catch { /* absent in this search directory */ }
	}
	return false;
}

// XDG config precedence: a local desktop entry, including Hidden=true,
// masks the same filename in lower-priority configuration directories.
export async function launchDesktopFilesOnRunHook(services: Services, startAtSpi: boolean, hook: RunHook): Promise<number> {
	const dirs = [services.env.XDG_CONFIG_HOME || services.env.HOME + '/.config', ...(services.env.XDG_CONFIG_DIRS || '/etc/xdg').split(':')];
	const seen = new Set<string>();
	let started = 0;
	for (const dir of dirs) {
		const folder = dir.replace(/\/$/, '') + '/autostart';
		let names: string[];
		try { names = await services.fs.readDir(folder); } catch { continue; }
		for (const name of names) {
			if (!name.endsWith('.desktop') || name.includes('/') || seen.has(name) || (startAtSpi && !name.startsWith('at-spi-'))) continue;
			seen.add(name);
			const path = folder + '/' + name;
			let rc: Map<string, string> | undefined;
			try { rc = desktopGroup(new TextDecoder().decode(await services.fs.readFile(path))); } catch { continue; }
			if (!rc) continue;
			const configured = rc.get('RunHook');
			const parsed = configured !== undefined && /^-?\d+$/.test(configured) ? Number(configured) : RunHook.Login;
			let skip = isTrue(rc.get('Hidden')) || hook !== parsed;
			if (!skip) {
				if (!isTrue(rc.get('X-XFCE-Autostart-Override')) && rc.has('OnlyShowIn')) skip = !hasXfce(rc.get('OnlyShowIn'));
				if (hasXfce(rc.get('NotShowIn'))) skip = true;
				if (name.startsWith('at-spi-')) skip = !startAtSpi;
			}
			const type = rc.get('Type');
			if (type && type.toLowerCase() !== 'application') skip = true;
			const tryExec = rc.get('TryExec');
			if (!skip && tryExec !== undefined && !await checkValidExec(tryExec, services)) skip = true;
			const exec = rc.get('Exec');
			if (skip || !exec) continue;
			const entry: DesktopEntry = {
				id: name, path, name: rc.get('Name') ?? name, exec, icon: rc.get('Icon'),
				terminal: isTrue(rc.get('Terminal')), startupNotify: isTrue(rc.get('StartupNotify')),
				categories: [], keywords: [],
			};
			try { await services.launcher.launch(entry); started++; }
			catch { /* failed launch does not stop other hooks */ }
		}
	}
	return started;
}
export function launchDesktopFilesOnLogin(services: Services, startAtSpi = false): Promise<number> {
	return launchDesktopFilesOnRunHook(services, startAtSpi, RunHook.Login);
}
export function launchDesktopFilesOnShutdown(services: Services, action: 'logout' | 'shutdown' | 'restart' | 'suspend' | 'hibernate' | 'hybrid-sleep' | 'switch-user'): Promise<number> {
	const hooks = {logout:RunHook.Logout,shutdown:RunHook.Shutdown,restart:RunHook.Restart,suspend:RunHook.Suspend,hibernate:RunHook.Hibernate,'hybrid-sleep':RunHook.HybridSleep,'switch-user':RunHook.SwitchUser} as const;
	return launchDesktopFilesOnRunHook(services, false, hooks[action]);
}
