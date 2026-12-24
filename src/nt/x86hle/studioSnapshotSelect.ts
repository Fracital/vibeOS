// Snapshot selection policy for Roblox Studio web runtime (/studio, /studiowin).
// Every user (signed-in id > 1, guest id === 1, or unauthenticated) receives
// the pre-baked authenticated snapshot (studio-auth.manifest.json) so nobody
// lands on the "Logging in..." menu shell unless ?snapshot=menu is explicitly
// requested.

export const STUDIO_AUTH_SNAPSHOT_MANIFEST_URL =
	'/roblox-studio/auth-snapshot/studio-auth.manifest.json';
export const STUDIO_SIDEBAR_SNAPSHOT_MANIFEST_URL =
	'/roblox-studio/auth-snapshot-sidebar-only/studio-auth-sidebar-only.manifest.json';
export const STUDIO_MENU_SNAPSHOT_MANIFEST_URL =
	'/roblox-studio/menu-snapshot/studio-menu.manifest.json';

export interface StudioAuthenticatedUser {
	id: number;
	name: string;
	displayName: string;
}

export type StudioAuthMode =
	| 'guest-prebaked-auth'
	| 'signed-in-auto-oauth'
	| 'menu-manual';

export interface StudioSnapshotPlan {
	manifestUrl: string;
	fallbackManifestUrl: string | null;
	authMode: StudioAuthMode;
	autoLogin: boolean;
	user: StudioAuthenticatedUser | null;
}

export async function probeAuthenticatedStudioUser(
	fetchImpl: (input: string, init?: RequestInit) => Promise<Response>,
	origin = '',
	timeoutMs = 4000,
): Promise<StudioAuthenticatedUser | null> {
	const controller = typeof AbortController === 'function' ? new AbortController() : null;
	const timer =
		controller && timeoutMs > 0
			? setTimeout(() => {
					controller.abort();
				}, timeoutMs)
			: null;
	try {
		const url = origin ? `${origin.replace(/\/+$/, '')}/v1/users/authenticated` : '/v1/users/authenticated';
		const res = await fetchImpl(url, {
			method: 'GET',
			credentials: 'include',
			cache: 'no-store',
			signal: controller?.signal,
		});
		if (!res.ok) return null;
		const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
		if (!body || typeof body !== 'object') return null;
		const rawId = Number(body.id);
		if (!Number.isFinite(rawId) || rawId <= 0) return null;
		const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : 'Roblox';
		const displayName =
			typeof body.displayName === 'string' && body.displayName.trim()
				? body.displayName.trim()
				: name;
		return { id: Math.trunc(rawId), name, displayName };
	} catch {
		return null;
	} finally {
		if (timer !== null) clearTimeout(timer);
	}
}

export function resolveStudioSnapshotPlan(opts: {
	snapshotParam?: string | null;
	user: StudioAuthenticatedUser | null;
}): StudioSnapshotPlan {
	const param = (opts.snapshotParam ?? '').trim().toLowerCase();
	if (param === 'menu') {
		return {
			manifestUrl: STUDIO_MENU_SNAPSHOT_MANIFEST_URL,
			fallbackManifestUrl: null,
			authMode: 'menu-manual',
			autoLogin: false,
			user: opts.user,
		};
	}
	if (param === 'sidebar') {
		return {
			manifestUrl: STUDIO_SIDEBAR_SNAPSHOT_MANIFEST_URL,
			fallbackManifestUrl: STUDIO_AUTH_SNAPSHOT_MANIFEST_URL,
			authMode: 'guest-prebaked-auth',
			autoLogin: false,
			user: opts.user ?? { id: 1, name: 'Roblox', displayName: 'Roblox' },
		};
	}
	if (param === 'auth') {
		return {
			manifestUrl: STUDIO_AUTH_SNAPSHOT_MANIFEST_URL,
			fallbackManifestUrl: STUDIO_MENU_SNAPSHOT_MANIFEST_URL,
			authMode: 'guest-prebaked-auth',
			autoLogin: false,
			user: opts.user ?? { id: 1, name: 'Roblox', displayName: 'Roblox' },
		};
	}
	return {
		manifestUrl: STUDIO_AUTH_SNAPSHOT_MANIFEST_URL,
		fallbackManifestUrl: STUDIO_MENU_SNAPSHOT_MANIFEST_URL,
		authMode: 'guest-prebaked-auth',
		autoLogin: false,
		user: opts.user ?? { id: 1, name: 'Roblox', displayName: 'Roblox' },
	};
}
