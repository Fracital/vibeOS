// Single canonical source for Windows user profile and LOCALAPPDATA paths
// across Win32 HLE surfaces (SHGetFolderPathW, SHGetKnownFolderPath,
// SHGetFolderLocation, CreateEnvironmentBlock, ExpandEnvironmentStrings,
// and Winlogon).
//
// Chosen from observed guest behavior: RobloxStudioBeta.exe creates and reads
// C:\Users\user\AppData\Local\Roblox, matching the default lowercase 'user'
// profile already used in win32Hle.ts and runner.ts.

export const CANONICAL_USER_NAME = 'user';
export const CANONICAL_USER_PROFILE = `C:\\Users\\${CANONICAL_USER_NAME}`;
export const CANONICAL_LOCAL_APPDATA = `${CANONICAL_USER_PROFILE}\\AppData\\Local`;
export const CANONICAL_ROAMING_APPDATA = `${CANONICAL_USER_PROFILE}\\AppData\\Roaming`;

export type EnvLookup =
	| ReadonlyMap<string, string>
	| ((name: string) => string | undefined);

export function resolveCanonicalLocalAppData(env?: EnvLookup): string {
	if (env) {
		const read = (key: string): string | undefined =>
			typeof env === 'function'
				? env(key)
				: (env.get(key) ?? env.get(key.toUpperCase()));
		const explicit = read('LOCALAPPDATA')?.trim();
		if (explicit) return explicit;
		const profile = read('USERPROFILE')?.trim();
		if (profile) return `${profile.replace(/\\+$/, '')}\\AppData\\Local`;
	}
	return CANONICAL_LOCAL_APPDATA;
}
