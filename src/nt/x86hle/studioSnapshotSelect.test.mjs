import test from 'node:test';
import assert from 'node:assert/strict';

import {
	STUDIO_AUTH_SNAPSHOT_MANIFEST_URL,
	STUDIO_MENU_SNAPSHOT_MANIFEST_URL,
	STUDIO_SIDEBAR_SNAPSHOT_MANIFEST_URL,
	probeAuthenticatedStudioUser,
	resolveStudioSnapshotPlan,
} from './studioSnapshotSelect.ts';

test('resolveStudioSnapshotPlan selects sidebar auth snapshot by default for guest id=1', () => {
	const plan = resolveStudioSnapshotPlan({
		user: { id: 1, name: 'Roblox', displayName: 'Roblox' },
	});
	assert.equal(plan.manifestUrl, STUDIO_SIDEBAR_SNAPSHOT_MANIFEST_URL);
	assert.equal(plan.fallbackManifestUrl, STUDIO_AUTH_SNAPSHOT_MANIFEST_URL);
	assert.equal(plan.authMode, 'guest-prebaked-auth');
	assert.equal(plan.autoLogin, false);
	assert.deepEqual(plan.user, { id: 1, name: 'Roblox', displayName: 'Roblox' });
});

test('resolveStudioSnapshotPlan selects sidebar auth snapshot when user probe returns null', () => {
	const plan = resolveStudioSnapshotPlan({ user: null });
	assert.equal(plan.manifestUrl, STUDIO_SIDEBAR_SNAPSHOT_MANIFEST_URL);
	assert.equal(plan.fallbackManifestUrl, STUDIO_AUTH_SNAPSHOT_MANIFEST_URL);
	assert.equal(plan.authMode, 'guest-prebaked-auth');
	assert.equal(plan.autoLogin, false);
	assert.equal(plan.user?.id, 1);
});

test('resolveStudioSnapshotPlan selects sidebar auth snapshot for signed-in user id > 1', () => {
	const plan = resolveStudioSnapshotPlan({
		user: { id: 42069, name: 'vida', displayName: 'vida' },
	});
	assert.equal(plan.manifestUrl, STUDIO_SIDEBAR_SNAPSHOT_MANIFEST_URL);
	assert.equal(plan.fallbackManifestUrl, STUDIO_AUTH_SNAPSHOT_MANIFEST_URL);
	assert.equal(plan.authMode, 'guest-prebaked-auth');
	assert.equal(plan.autoLogin, false);
	assert.deepEqual(plan.user, { id: 42069, name: 'vida', displayName: 'vida' });
});

test('resolveStudioSnapshotPlan honors ?snapshot=menu and maps legacy ?snapshot=auth to sidebar', () => {
	const menuPlan = resolveStudioSnapshotPlan({
		snapshotParam: 'menu',
		user: { id: 1, name: 'Roblox', displayName: 'Roblox' },
	});
	assert.equal(menuPlan.manifestUrl, STUDIO_MENU_SNAPSHOT_MANIFEST_URL);
	assert.equal(menuPlan.authMode, 'menu-manual');
	assert.equal(menuPlan.autoLogin, false);

	const authPlan = resolveStudioSnapshotPlan({
		snapshotParam: 'auth',
		user: { id: 99, name: 'alice', displayName: 'Alice' },
	});
	assert.equal(authPlan.manifestUrl, STUDIO_SIDEBAR_SNAPSHOT_MANIFEST_URL);
	assert.equal(authPlan.fallbackManifestUrl, STUDIO_AUTH_SNAPSHOT_MANIFEST_URL);
	assert.equal(authPlan.authMode, 'guest-prebaked-auth');
	assert.equal(authPlan.autoLogin, false);

	const sidebarPlan = resolveStudioSnapshotPlan({
		snapshotParam: 'sidebar',
		user: { id: 99, name: 'alice', displayName: 'Alice' },
	});
	assert.equal(sidebarPlan.manifestUrl, STUDIO_SIDEBAR_SNAPSHOT_MANIFEST_URL);
	assert.equal(sidebarPlan.fallbackManifestUrl, STUDIO_AUTH_SNAPSHOT_MANIFEST_URL);
	assert.equal(sidebarPlan.authMode, 'guest-prebaked-auth');
	assert.equal(sidebarPlan.autoLogin, false);
});

test('probeAuthenticatedStudioUser sends credentials:include and parses JSON user', async () => {
	let seenUrl = '';
	let seenCreds = '';
	const user = await probeAuthenticatedStudioUser(async (url, init) => {
		seenUrl = url;
		seenCreds = String(init?.credentials ?? '');
		return new Response(JSON.stringify({ id: 777, name: 'darcy', displayName: 'vida' }), {
			status: 200,
			headers: { 'content-type': 'application/json' },
		});
	}, 'https://roblox.int.eli.gift');
	assert.equal(seenUrl, 'https://roblox.int.eli.gift/v1/users/authenticated');
	assert.equal(seenCreds, 'include');
	assert.deepEqual(user, { id: 777, name: 'darcy', displayName: 'vida' });
});

test('probeAuthenticatedStudioUser returns null on non-200 or network error', async () => {
	const u1 = await probeAuthenticatedStudioUser(async () => new Response('err', { status: 500 }));
	assert.equal(u1, null);
	const u2 = await probeAuthenticatedStudioUser(async () => {
		throw new Error('offline');
	});
	assert.equal(u2, null);
});
