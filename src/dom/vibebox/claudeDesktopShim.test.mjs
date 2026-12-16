import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.')) {
			const parentDir = context.parentURL ? dirname(fileURLToPath(context.parentURL)) : process.cwd();
			if (specifier.endsWith('.js')) {
				const tsPath = resolve(parentDir, specifier.slice(0, -3) + '.ts');
				if (existsSync(tsPath)) {
					return next(specifier.slice(0, -3) + '.ts', context);
				}
			}
			if (!/\.[a-z]+$/i.test(specifier)) {
				const tsPath = resolve(parentDir, specifier + '.ts');
				if (existsSync(tsPath)) {
					return next(specifier + '.ts', context);
				}
				const indexTsPath = resolve(parentDir, specifier, 'index.ts');
				if (existsSync(indexTsPath)) {
					return next(specifier + '/index.ts', context);
				}
			}
		}
		return next(specifier, context);
	},
	load(url, context, next) {
		const clean = url.split('?')[0];
		if (clean.endsWith('.css')) {
			return { format: 'module', shortCircuit: true, source: 'export default "";' };
		}
		if (clean.endsWith('/dom/git.ts')) {
			return {
				format: 'module',
				shortCircuit: true,
				source: 'export const git = {}; export function registerGitCommand() {} export async function getGitStatus() { return []; }',
			};
		}
		return next(url, context);
	},
});

// Provide minimal DOM and localStorage mocks to verify persistence end-to-end.
globalThis.window ??= globalThis;
globalThis.document ??= { createElement: () => ({}), addEventListener: () => {}, removeEventListener: () => {} };
const storageMap = new Map();
globalThis.localStorage = {
	getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
	setItem: (k, v) => {
		storageMap.set(k, String(v));
	},
	removeItem: (k) => {
		storageMap.delete(k);
	},
	clear: () => {
		storageMap.clear();
	},
};

const {
	handleClaudeDesktopApiFetch,
	CLAUDE_DEMO_ORG_UUID,
} = await import('../../electron/claudeDesktopShim.ts');

const ORG_BASE = `https://claude.ai/api/organizations/${CLAUDE_DEMO_ORG_UUID}`;

async function apiJson(url, method = 'GET', body) {
	const init = {
		method,
		headers: { 'Content-Type': 'application/json' },
		...(body !== undefined ? { body: JSON.stringify(body) } : {}),
	};
	const res = await handleClaudeDesktopApiFetch(url, init);
	assert.ok(res, `expected response for ${method} ${url}`);
	if (res.status === 204) return { status: 204, data: null };
	return { status: res.status, data: await res.json() };
}

test('Claude Desktop project CRUD, instructions, docs, starring, archiving, and project chats persist cleanly', async () => {
	// 1. Create a new project
	const created = await apiJson(`${ORG_BASE}/projects`, 'POST', {
		name: 'vibeOS Parity',
		description: '1:1 Windows compatibility',
		prompt_template: 'Always verify with unit tests.',
		is_private: true,
	});
	assert.equal(created.status, 201);
	const projId = created.data.uuid;
	assert.ok(projId);
	assert.equal(created.data.name, 'vibeOS Parity');
	assert.equal(created.data.prompt_template, 'Always verify with unit tests.');

	// 2. Update project instructions and metadata
	const updated = await apiJson(`${ORG_BASE}/projects/${projId}`, 'PATCH', {
		name: 'vibeOS Parity v2',
		prompt_template: 'Run cargo test and tsc.',
	});
	assert.equal(updated.status, 200);
	assert.equal(updated.data.name, 'vibeOS Parity v2');
	assert.equal(updated.data.prompt_template, 'Run cargo test and tsc.');

	// 3. Add, list, and delete project knowledge files
	const addedDoc = await apiJson(`${ORG_BASE}/projects/${projId}/docs`, 'POST', {
		file_name: 'architecture.md',
		content: '# Architecture\nReal EXE parity.',
	});
	assert.equal(addedDoc.status, 201);
	const docId = addedDoc.data.uuid;
	const docsList = await apiJson(`${ORG_BASE}/projects/${projId}/docs`, 'GET');
	assert.equal(docsList.data.length, 1);
	assert.equal(docsList.data[0].file_name, 'architecture.md');

	// 4. Star and filter starred projects
	const starred = await apiJson(`${ORG_BASE}/projects/${projId}/star`, 'POST');
	assert.equal(starred.data.is_starred, true);
	const starredList = await apiJson(`${ORG_BASE}/projects_v2?starred=true`, 'GET');
	assert.equal(starredList.data.data.length, 1);
	assert.equal(starredList.data.data[0].uuid, projId);

	// 5. Start a chat inside this project and verify project conversation listing
	const conv = await apiJson(`${ORG_BASE}/chat_conversations`, 'POST', {
		name: 'Fix Control Panel',
		project_uuid: projId,
	});
	assert.equal(conv.status, 201);
	assert.equal(conv.data.project_uuid, projId);
	const projConvs = await apiJson(`${ORG_BASE}/projects/${projId}/conversations`, 'GET');
	assert.equal(projConvs.data.length, 1);
	assert.equal(projConvs.data[0].uuid, conv.data.uuid);

	// 6. Archive and unarchive project
	const archived = await apiJson(`${ORG_BASE}/projects/${projId}/archive`, 'POST');
	assert.ok(archived.data.archived_at);
	const activeOnly = await apiJson(`${ORG_BASE}/projects_v2`, 'GET');
	assert.equal(activeOnly.data.data.some((p) => p.uuid === projId), false);
	const withArchived = await apiJson(`${ORG_BASE}/projects_v2?include_archived=true`, 'GET');
	assert.equal(withArchived.data.data.some((p) => p.uuid === projId), true);
	const unarchived = await apiJson(`${ORG_BASE}/projects/${projId}/unarchive`, 'POST');
	assert.equal(unarchived.data.archived_at, null);

	// 7. Delete project knowledge doc and delete project
	const delDoc = await apiJson(`${ORG_BASE}/projects/${projId}/docs/${docId}`, 'DELETE');
	assert.equal(delDoc.status, 204);
	const docsAfter = await apiJson(`${ORG_BASE}/projects/${projId}/docs`, 'GET');
	assert.equal(docsAfter.data.length, 0);

	const delProj = await apiJson(`${ORG_BASE}/projects/${projId}`, 'DELETE');
	assert.equal(delProj.status, 204);
	assert.ok(storageMap.has('vibeos.claude.projects.v1'));
});

test('Claude Desktop settings (profile, org settings, overage, connectors, remote MCP) mutate and persist', async () => {
	// Account profile & appearance preferences
	const accUpdate = await apiJson('https://claude.ai/api/account', 'PATCH', {
		display_name: 'Darcy Reed',
		settings: {
			theme: 'light',
			font: 'serif',
			preview_feature_uses_artifacts: true,
			code_execution_enabled: true,
		},
	});
	assert.equal(accUpdate.status, 200);
	assert.equal(accUpdate.data.settings.theme, 'light');
	assert.equal(accUpdate.data.settings.font, 'serif');

	// Org settings
	const orgSettings = await apiJson(`${ORG_BASE}/settings`, 'PATCH', {
		notifications_enabled: false,
		claude_console_privacy: 'strict',
	});
	assert.equal(orgSettings.data.notifications_enabled, false);
	assert.equal(orgSettings.data.claude_console_privacy, 'strict');

	// Overage spend limit
	const overage = await apiJson(`${ORG_BASE}/overage_spend_limit`, 'PATCH', {
		enabled: true,
		monthly_credit_limit: 5000,
	});
	assert.equal(overage.data.enabled, true);
	assert.equal(overage.data.monthly_credit_limit, 5000);

	// Directory connector toggle (GitHub)
	const toggleGh = await apiJson(`${ORG_BASE}/directory/mcp-servers/github`, 'PATCH', {
		is_installed: true,
		enabled: true,
	});
	assert.equal(toggleGh.data.is_installed, true);
	assert.equal(toggleGh.data.enabled, true);

	// Add and remove custom remote MCP server
	const addMcp = await apiJson(`${ORG_BASE}/mcp/remote_servers`, 'POST', {
		name: 'Local Tools',
		url: 'https://vibeos.local/mcp/custom',
	});
	assert.equal(addMcp.status, 201);
	const listMcp = await apiJson(`${ORG_BASE}/mcp/remote_servers`, 'GET');
	assert.equal(listMcp.data.length, 1);
	const delMcp = await apiJson(`${ORG_BASE}/mcp/remote_servers/${addMcp.data.uuid}`, 'DELETE');
	assert.equal(delMcp.status, 204);

	assert.ok(storageMap.has('vibeos.claude.account.v1'));
	assert.ok(storageMap.has('vibeos.claude.overage.v1'));
	assert.ok(storageMap.has('vibeos.claude.connectors.v1'));
});
