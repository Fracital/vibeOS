// Windows NT Userinit Logon Application (userinit.exe).
// Loads the user profile into HKCU and user environment variables, runs
// HKLM/HKCU Run and RunOnce startup hooks, launches the era shell
// (progman.exe on Win3.1, explorer.exe on Win95..Win11), and exits with code 0.

import type { NtRegistry } from './registry';
import { RegValueType, type NtProcessRecord } from './types';
import { normalizeWindowsEra, type WindowsEra } from './services';
import type { AccessToken } from './lsass';

export const RUN_REGISTRY_KEYS = {
	HKLM_RUN: 'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
	HKLM_RUN_ONCE: 'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce',
	HKCU_RUN: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
	HKCU_RUN_ONCE: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce',
	WINLOGON: 'HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon',
	HKCU_ENV: 'HKCU\\Environment',
} as const;

export interface EraShellSpec {
	era: WindowsEra;
	imageName: string;
	commandLine: string;
	systemRoot: string;
}

export interface UserProfilePaths {
	homeDrive: string;
	homePath: string;
	userProfile: string;
	appData: string;
	localAppData: string;
	tempDir: string;
}

export interface UserinitRunHook {
	source: 'HKLM\\Run' | 'HKLM\\RunOnce' | 'HKCU\\Run' | 'HKCU\\RunOnce' | 'extra';
	name: string;
	commandLine: string;
}

export interface UserinitRunHookResult extends UserinitRunHook {
	executed: boolean;
	pid: number;
	exitCode: number;
	removedFromRegistry: boolean;
}

export interface UserinitShellLaunch {
	imageName: string;
	commandLine: string;
	pid: number;
	parentPid: number;
}

export interface UserinitKernelLike {
	spawnProcessRecord(imageName: string, commandLine: string, parentPid?: number): NtProcessRecord;
}

export interface UserinitOptions {
	era?: WindowsEra | string;
	username?: string;
	domain?: string;
	userSid?: string;
	token?: AccessToken | null;
	registry?: NtRegistry | null;
	kernel?: UserinitKernelLike | null;
	parentPid?: number;
	userinitPid?: number;
	extraRunHooks?: Array<{ name: string; commandLine: string }>;
	onLaunchCommand?: (
		hook: UserinitRunHook,
		env: Record<string, string>,
	) => Promise<{ pid?: number; exitCode?: number } | void> | { pid?: number; exitCode?: number } | void;
	onLaunchShell?: (
		shell: EraShellSpec,
		env: Record<string, string>,
	) => Promise<{ pid?: number } | void> | { pid?: number } | void;
}

export interface UserinitResult {
	exitCode: 0;
	era: WindowsEra;
	username: string;
	domain: string;
	userSid: string;
	profileLoaded: boolean;
	profile: UserProfilePaths;
	env: Record<string, string>;
	executedHooks: UserinitRunHookResult[];
	shell: UserinitShellLaunch;
	userinitPid: number;
	startedAt: number;
	exitedAt: number;
}

export function getEraShellSpec(eraInput?: WindowsEra | string): EraShellSpec {
	const era = normalizeWindowsEra(eraInput);
	if (era === 'win31') {
		return {
			era,
			imageName: 'progman.exe',
			commandLine: 'C:\\WINDOWS\\PROGMAN.EXE',
			systemRoot: 'C:\\WINDOWS',
		};
	}
	if (era === 'win95' || era === 'win98') {
		return {
			era,
			imageName: 'explorer.exe',
			commandLine: 'C:\\WINDOWS\\EXPLORER.EXE',
			systemRoot: 'C:\\WINDOWS',
		};
	}
	if (era === 'win2k') {
		return {
			era,
			imageName: 'explorer.exe',
			commandLine: 'C:\\WINNT\\explorer.exe',
			systemRoot: 'C:\\WINNT',
		};
	}
	return {
		era,
		imageName: 'explorer.exe',
		commandLine: 'C:\\Windows\\explorer.exe',
		systemRoot: 'C:\\Windows',
	};
}

export function buildUserProfilePaths(
	username: string,
	eraInput?: WindowsEra | string,
): UserProfilePaths {
	const era = normalizeWindowsEra(eraInput);
	const cleanUser = username.trim() || 'user';
	const homeDrive = 'C:';

	if (era === 'win31') {
		return {
			homeDrive,
			homePath: '\\WINDOWS',
			userProfile: 'C:\\WINDOWS',
			appData: 'C:\\WINDOWS',
			localAppData: 'C:\\WINDOWS',
			tempDir: 'C:\\WINDOWS\\TEMP',
		};
	}

	if (era === 'win95' || era === 'win98') {
		const homePath = `\\WINDOWS\\Profiles\\${cleanUser}`;
		const userProfile = `${homeDrive}${homePath}`;
		return {
			homeDrive,
			homePath,
			userProfile,
			appData: `${userProfile}\\Application Data`,
			localAppData: `${userProfile}\\Local Settings\\Application Data`,
			tempDir: 'C:\\WINDOWS\\TEMP',
		};
	}

	if (era === 'win2k' || era === 'winxp') {
		const homePath = `\\Documents and Settings\\${cleanUser}`;
		const userProfile = `${homeDrive}${homePath}`;
		return {
			homeDrive,
			homePath,
			userProfile,
			appData: `${userProfile}\\Application Data`,
			localAppData: `${userProfile}\\Local Settings\\Application Data`,
			tempDir: `${userProfile}\\Local Settings\\Temp`,
		};
	}

	const homePath = `\\Users\\${cleanUser}`;
	const userProfile = `${homeDrive}${homePath}`;
	return {
		homeDrive,
		homePath,
		userProfile,
		appData: `${userProfile}\\AppData\\Roaming`,
		localAppData: `${userProfile}\\AppData\\Local`,
		tempDir: `${userProfile}\\AppData\\Local\\Temp`,
	};
}

function extractImageName(commandLine: string): string {
	const trimmed = commandLine.trim();
	const token = trimmed.startsWith('"')
		? trimmed.slice(1, trimmed.indexOf('"', 1) > 0 ? trimmed.indexOf('"', 1) : undefined)
		: trimmed.split(/\s+/)[0];
	const parts = token.split(/[\\/]/);
	return parts[parts.length - 1] || trimmed;
}

function collectRegistryHooks(
	registry: NtRegistry,
	keyPath: string,
	source: UserinitRunHook['source'],
): UserinitRunHook[] {
	const entries = registry.enumValues(keyPath);
	if (!entries) return [];
	const hooks: UserinitRunHook[] = [];
	for (const { name, value } of entries) {
		if (
			(value.type === RegValueType.REG_SZ || value.type === RegValueType.REG_EXPAND_SZ) &&
			value.data.trim().length > 0
		) {
			hooks.push({
				source,
				name,
				commandLine: value.data.trim(),
			});
		}
	}
	return hooks;
}

export async function runUserinit(options: UserinitOptions = {}): Promise<UserinitResult> {
	const startedAt = Date.now();
	const era = normalizeWindowsEra(options.era);
	const username = options.username ?? options.token?.username ?? 'user';
	const domain = options.domain ?? options.token?.domain ?? 'VIBEOS-PC';
	const userSid =
		options.userSid ??
		options.token?.user.user.sid ??
		'S-1-5-21-3623811015-3361044348-30300820-1000';
	const parentPid = options.parentPid ?? 560;
	const registry = options.registry ?? null;
	const kernel = options.kernel ?? null;

	let userinitPid = options.userinitPid ?? 920;
	let userinitProc: NtProcessRecord | null = null;
	const defaultShellSpec = getEraShellSpec(era);

	if (kernel) {
		userinitProc = kernel.spawnProcessRecord(
			'userinit.exe',
			`${defaultShellSpec.systemRoot}\\System32\\userinit.exe`,
			parentPid,
		);
		userinitPid = userinitProc.pid;
	}

	// Step 1: Load user profile paths and populate HKCU\Environment.
	const profile = buildUserProfilePaths(username, era);
	const env: Record<string, string> = {
		USERPROFILE: profile.userProfile,
		APPDATA: profile.appData,
		LOCALAPPDATA: profile.localAppData,
		HOMEDRIVE: profile.homeDrive,
		HOMEPATH: profile.homePath,
		USERNAME: username,
		USERDOMAIN: domain,
		TEMP: profile.tempDir,
		TMP: profile.tempDir,
		SystemRoot: defaultShellSpec.systemRoot,
		WINDIR: defaultShellSpec.systemRoot,
	};

	if (registry) {
		registry.setValue(RUN_REGISTRY_KEYS.HKCU_ENV, 'USERPROFILE', {
			type: RegValueType.REG_SZ,
			data: profile.userProfile,
		});
		registry.setValue(RUN_REGISTRY_KEYS.HKCU_ENV, 'APPDATA', {
			type: RegValueType.REG_SZ,
			data: profile.appData,
		});
		registry.setValue(RUN_REGISTRY_KEYS.HKCU_ENV, 'LOCALAPPDATA', {
			type: RegValueType.REG_SZ,
			data: profile.localAppData,
		});
		registry.setValue(RUN_REGISTRY_KEYS.HKCU_ENV, 'HOMEDRIVE', {
			type: RegValueType.REG_SZ,
			data: profile.homeDrive,
		});
		registry.setValue(RUN_REGISTRY_KEYS.HKCU_ENV, 'HOMEPATH', {
			type: RegValueType.REG_SZ,
			data: profile.homePath,
		});
		registry.setValue(RUN_REGISTRY_KEYS.HKCU_ENV, 'TEMP', {
			type: RegValueType.REG_EXPAND_SZ,
			data: profile.tempDir,
		});
		registry.setValue(RUN_REGISTRY_KEYS.HKCU_ENV, 'TMP', {
			type: RegValueType.REG_EXPAND_SZ,
			data: profile.tempDir,
		});
		registry.setValue(
			`HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion\\ProfileList\\${userSid}`,
			'ProfileImagePath',
			{ type: RegValueType.REG_EXPAND_SZ, data: profile.userProfile },
		);
	}

	// Step 2: Collect and execute HKLM/HKCU Run and RunOnce startup hooks.
	const pendingHooks: UserinitRunHook[] = [];
	if (registry) {
		pendingHooks.push(
			...collectRegistryHooks(registry, RUN_REGISTRY_KEYS.HKLM_RUN, 'HKLM\\Run'),
			...collectRegistryHooks(registry, RUN_REGISTRY_KEYS.HKLM_RUN_ONCE, 'HKLM\\RunOnce'),
			...collectRegistryHooks(registry, RUN_REGISTRY_KEYS.HKCU_RUN, 'HKCU\\Run'),
			...collectRegistryHooks(registry, RUN_REGISTRY_KEYS.HKCU_RUN_ONCE, 'HKCU\\RunOnce'),
		);
	}
	for (const extra of options.extraRunHooks ?? []) {
		pendingHooks.push({
			source: 'extra',
			name: extra.name,
			commandLine: extra.commandLine,
		});
	}

	let nextHookPid = userinitPid + 16;
	const executedHooks: UserinitRunHookResult[] = [];

	for (const hook of pendingHooks) {
		let pid = nextHookPid;
		nextHookPid += 4;
		let exitCode = 0;

		if (options.onLaunchCommand) {
			const res = await options.onLaunchCommand(hook, { ...env });
			if (res && typeof res.pid === 'number') pid = res.pid;
			if (res && typeof res.exitCode === 'number') exitCode = res.exitCode;
		} else if (kernel) {
			const proc = kernel.spawnProcessRecord(
				extractImageName(hook.commandLine),
				hook.commandLine,
				userinitPid,
			);
			pid = proc.pid;
		}

		let removedFromRegistry = false;
		if (registry && hook.source === 'HKLM\\RunOnce') {
			removedFromRegistry = registry.deleteValue(RUN_REGISTRY_KEYS.HKLM_RUN_ONCE, hook.name);
		} else if (registry && hook.source === 'HKCU\\RunOnce') {
			removedFromRegistry = registry.deleteValue(RUN_REGISTRY_KEYS.HKCU_RUN_ONCE, hook.name);
		}

		executedHooks.push({
			...hook,
			executed: true,
			pid,
			exitCode,
			removedFromRegistry,
		});
	}

	// Step 3: Resolve and launch the era shell (honoring Winlogon\Shell override if set).
	const shellSpec: EraShellSpec = { ...defaultShellSpec };
	if (registry) {
		const configuredShell = registry.queryString(RUN_REGISTRY_KEYS.WINLOGON, 'Shell', '').trim();
		if (configuredShell) {
			shellSpec.imageName = extractImageName(configuredShell);
			shellSpec.commandLine = configuredShell.includes('\\')
				? configuredShell
				: `${shellSpec.systemRoot}\\${configuredShell}`;
		}
	}

	let shellPid = nextHookPid + 4;
	if (options.onLaunchShell) {
		const res = await options.onLaunchShell(shellSpec, { ...env });
		if (res && typeof res.pid === 'number') shellPid = res.pid;
	} else if (kernel) {
		const proc = kernel.spawnProcessRecord(shellSpec.imageName, shellSpec.commandLine, userinitPid);
		shellPid = proc.pid;
	}

	// Step 4: Exit userinit.exe cleanly with code 0 after shell handoff.
	if (userinitProc) {
		userinitProc.exitCode = 0;
	}
	const exitedAt = Date.now();

	return {
		exitCode: 0,
		era,
		username,
		domain,
		userSid,
		profileLoaded: true,
		profile,
		env,
		executedHooks,
		shell: {
			imageName: shellSpec.imageName,
			commandLine: shellSpec.commandLine,
			pid: shellPid,
			parentPid: userinitPid,
		},
		userinitPid,
		startedAt,
		exitedAt,
	};
}
