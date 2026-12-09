// Launches Cursor IDE backed by the real upstream VS Code workbench
// (public/electron-apps/vscode/app/) with Cursor branding, a docked Cursor
// Composer/Agent sidebar, and an in-browser Yimikami/cursor-byok protocol gateway
// routed through puterAiBackend and live vibeOS OPFS workspace tools.
import * as fsPromises from '../dom/fsPromises';
import { getKernel } from '../dom/kernel';
import { assetUrl, type DesktopAPI, type DesktopWindow } from '../dom/types';
import { puterChat, VIBEOS_DEMO_USER } from './puterAiBackend';
import { launchVSCode } from './vscodeLauncher';

const CURSOR_ICON_PATH = '/electron-apps/cursor/icon.png';

export interface LaunchCursorOptions {
	folder?: string;
	file?: string;
	icon?: string;
}

export interface CursorByokModel {
	id: string;
	name: string;
	provider: string;
	defaultOn: boolean;
	supportsAgent: boolean;
	contextWindow: number;
}

export interface CursorByokGateway {
	readonly protocol: 'cursor-byok';
	readonly account: {
		name: string;
		email: string;
		membershipType: 'ultra';
		subscriptionStatus: 'active';
	};
	readonly models: readonly CursorByokModel[];
	handleRequest(path: string, body?: Record<string, unknown>): Promise<Response>;
}

declare global {
	interface Window {
		__vibeosCursorByok?: CursorByokGateway;
	}
}

const CURSOR_BYOK_MODELS: readonly CursorByokModel[] = [
	{
		id: 'claude-sonnet-4',
		name: 'Claude Sonnet 4',
		provider: 'anthropic-puter',
		defaultOn: true,
		supportsAgent: true,
		contextWindow: 200000,
	},
	{
		id: 'claude-opus-4',
		name: 'Claude Opus 4',
		provider: 'anthropic-puter',
		defaultOn: true,
		supportsAgent: true,
		contextWindow: 200000,
	},
	{
		id: 'claude-3-7-sonnet',
		name: 'Claude 3.7 Sonnet',
		provider: 'anthropic-puter',
		defaultOn: true,
		supportsAgent: true,
		contextWindow: 200000,
	},
	{
		id: 'gemini-2.5-pro',
		name: 'Gemini 2.5 Pro',
		provider: 'google-puter',
		defaultOn: true,
		supportsAgent: true,
		contextWindow: 1000000,
	},
	{
		id: 'gemini-2.5-flash',
		name: 'Gemini 2.5 Flash',
		provider: 'google-puter',
		defaultOn: true,
		supportsAgent: true,
		contextWindow: 1000000,
	},
	{
		id: 'gpt-4.1',
		name: 'GPT-4.1',
		provider: 'openai-puter',
		defaultOn: true,
		supportsAgent: true,
		contextWindow: 1000000,
	},
	{
		id: 'gpt-4o',
		name: 'GPT-4o',
		provider: 'openai-puter',
		defaultOn: true,
		supportsAgent: true,
		contextWindow: 128000,
	},
	{
		id: 'o3-mini',
		name: 'o3-mini',
		provider: 'openai-puter',
		defaultOn: true,
		supportsAgent: true,
		contextWindow: 200000,
	},
];

function jsonRes(data: unknown, status = 200): Response {
	return new Response(JSON.stringify(data), {
		status,
		headers: { 'Content-Type': 'application/json; charset=utf-8' },
	});
}

function normalizePath(input: string, baseDir = '/home/user'): string {
	const raw = String(input || baseDir).trim();
	const expanded = raw === '~' ? '/home/user' : raw.startsWith('~/') ? `/home/user/${raw.slice(2)}` : raw;
	const joined = expanded.startsWith('/') ? expanded : `${baseDir}/${expanded}`;
	const parts: string[] = [];
	for (const seg of joined.split('/')) {
		if (!seg || seg === '.') continue;
		if (seg === '..') parts.pop();
		else parts.push(seg);
	}
	return '/' + parts.join('/');
}

export function ensureCursorByokGateway(): CursorByokGateway {
	if (typeof window !== 'undefined' && window.__vibeosCursorByok) {
		return window.__vibeosCursorByok;
	}

	const gateway: CursorByokGateway = {
		protocol: 'cursor-byok',
		account: {
			name: VIBEOS_DEMO_USER.name,
			email: VIBEOS_DEMO_USER.email,
			membershipType: 'ultra',
			subscriptionStatus: 'active',
		},
		models: CURSOR_BYOK_MODELS,
		async handleRequest(rawPath: string, body: Record<string, unknown> = {}): Promise<Response> {
			const path = rawPath.split('?')[0];

			if (path === '/auth/full_stripe_profile') {
				return jsonRes({
					membershipType: 'ultra',
					paymentId: 'sub_vibeos_cursor_ultra',
					daysRemainingOnTrial: 0,
					subscriptionStatus: 'active',
					isEnterprise: false,
					user: {
						name: VIBEOS_DEMO_USER.name,
						email: VIBEOS_DEMO_USER.email,
					},
				});
			}

			if (path === '/aiserver.v1.AiService/AvailableModels') {
				return jsonRes({
					models: CURSOR_BYOK_MODELS.map((m) => ({
						name: m.id,
						defaultOn: m.defaultOn,
						isLongContextOnly: false,
						isChatOnly: false,
						supportsAgent: m.supportsAgent,
						supportsThinking: m.id.includes('opus') || m.id.includes('o3') || m.id.includes('2.5-pro'),
						clientDisplayName: m.name,
						serverModelName: m.id,
					})),
				});
			}

			if (
				path === '/aiserver.v1.AiService/GetDefaultModel' ||
				path === '/aiserver.v1.AiService/GetDefaultModelNudgeData'
			) {
				return jsonRes({
					model: 'claude-sonnet-4',
					defaultModel: 'claude-sonnet-4',
				});
			}

			if (path === '/aiserver.v1.BidiService/BidiAppend') {
				return jsonRes({ ok: true, accepted: true });
			}

			if (
				path === '/v1/chat/completions' ||
				path === '/aiserver.v1.ChatService/StreamUnifiedChatWithTools' ||
				path === '/aiserver.v1.ChatService/StreamUnifiedChatWithToolsSSE' ||
				path === '/agent/v1/run'
			) {
				const model = String(body.model || 'claude-sonnet-4');
				const rawMessages = Array.isArray(body.messages)
					? (body.messages as Array<{ role: string; content: unknown }>)
					: [{ role: 'user', content: String(body.prompt || body.text || '') }];
				const text = await puterChat(rawMessages, { model, stream: false });
				return jsonRes({
					id: `chatcmpl_${Date.now().toString(36)}`,
					object: 'chat.completion',
					created: Math.floor(Date.now() / 1000),
					model,
					choices: [
						{
							index: 0,
							message: { role: 'assistant', content: text },
							finish_reason: 'stop',
						},
					],
					usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
				});
			}

			return jsonRes({ error: `Unhandled cursor-byok route: ${path}` }, 404);
		},
	};

	if (typeof window !== 'undefined') {
		window.__vibeosCursorByok = gateway;
		const winRec = window as unknown as Record<string, unknown>;
		if (!winRec.__vibeosCursorFetchInstalled && typeof window.fetch === 'function') {
			const origFetch = window.fetch.bind(window);
			window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
				const urlStr =
					typeof input === 'string'
						? input
						: input instanceof URL
							? input.href
							: input && typeof input === 'object' && 'url' in input
								? String(input.url)
								: '';
				if (urlStr) {
					try {
						const parsed = new URL(urlStr, window.location.href);
						const host = parsed.hostname.toLowerCase();
						if (host === 'cursor.sh' || host.endsWith('.cursor.sh') || host === 'cursor.com' || host.endsWith('.cursor.com')) {
							let parsedBody: Record<string, unknown> = {};
							if (typeof init?.body === 'string' && init.body.trim()) {
								try {
									parsedBody = JSON.parse(init.body) as Record<string, unknown>;
								} catch {
									// non-JSON body
								}
							}
							return await gateway.handleRequest(parsed.pathname, parsedBody);
						}
					} catch {
						// Ignore malformed URLs
					}
				}
				return origFetch(input, init);
			};
			winRec.__vibeosCursorFetchInstalled = true;
		}
	}
	return gateway;
}

interface ChatTurn {
	role: 'user' | 'assistant';
	content: string;
	toolLogs?: string[];
}

async function runWorkspaceTool(
	name: string,
	arg: string,
	workspaceDir: string
): Promise<string> {
	const trimmed = arg.trim();
	if (name === 'list_files') {
		const target = normalizePath(trimmed || workspaceDir, workspaceDir);
		const entries = await fsPromises.readdir(target, { withFileTypes: true });
		return entries.map((e) => (e.isDirectory() ? `${e.name}/` : e.name)).join('\n') || '(empty directory)';
	}
	if (name === 'read_file') {
		const target = normalizePath(trimmed, workspaceDir);
		const data = await fsPromises.readFile(target, 'utf8');
		return data.length > 12000 ? data.slice(0, 12000) + '\n... (truncated)' : data;
	}
	if (name === 'write_file') {
		const newlineIdx = trimmed.indexOf('\n');
		if (newlineIdx === -1) return 'write_file requires first line as path and remaining lines as content.';
		const filePath = normalizePath(trimmed.slice(0, newlineIdx).trim(), workspaceDir);
		const content = trimmed.slice(newlineIdx + 1);
		const dirIdx = filePath.lastIndexOf('/');
		if (dirIdx > 0) {
			await fsPromises.mkdir(filePath.slice(0, dirIdx), { recursive: true }).catch(() => {});
		}
		await fsPromises.writeFile(filePath, content, 'utf8');
		return `Wrote ${content.length} bytes to ${filePath}`;
	}
	if (name === 'run_command') {
		const kernel = await getKernel();
		const res = await kernel.exec(trimmed, { cwd: workspaceDir });
		const combined = [res.stdout, res.stderr].filter(Boolean).join('\n').trim();
		return `exit ${res.exitCode}${combined ? '\n' + combined.slice(0, 8000) : ''}`;
	}
	return `Unknown tool: ${name}`;
}

function buildComposerPanel(
	workspaceDir: string,
	gateway: CursorByokGateway,
	onClosePanel: () => void
): HTMLElement {
	const panel = document.createElement('div');
	panel.style.cssText = [
		'width:360px',
		'min-width:280px',
		'max-width:46%',
		'height:100%',
		'display:flex',
		'flex-direction:column',
		'background:#141418',
		'color:#e4e4e7',
		'border-left:1px solid #27272e',
		'font-family:system-ui,-apple-system,Segoe UI,sans-serif',
		'font-size:12px',
		'box-sizing:border-box',
		'flex-shrink:0',
	].join(';');

	// Header
	const header = document.createElement('div');
	header.style.cssText =
		'display:flex;align-items:center;justify-content:space-between;padding:8px 10px;border-bottom:1px solid #27272e;background:#18181d;gap:6px;';
	const titleGroup = document.createElement('div');
	titleGroup.style.cssText = 'display:flex;align-items:center;gap:6px;min-width:0;';
	const titleSpan = document.createElement('span');
	titleSpan.textContent = 'Cursor Composer';
	titleSpan.style.cssText = 'font-weight:600;color:#fafafa;font-size:12px;white-space:nowrap;';
	const ultraBadge = document.createElement('span');
	ultraBadge.textContent = 'ULTRA';
	ultraBadge.style.cssText =
		'font-size:9px;font-weight:700;letter-spacing:0.06em;padding:2px 5px;border-radius:4px;background:#2e1065;color:#d8b4fe;border:1px solid #6b21a8;';
	titleGroup.append(titleSpan, ultraBadge);

	const closeBtn = document.createElement('button');
	closeBtn.type = 'button';
	closeBtn.textContent = 'x';
	closeBtn.title = 'Hide Composer';
	closeBtn.style.cssText =
		'border:0;background:transparent;color:#a1a1aa;cursor:pointer;font-size:13px;padding:2px 6px;border-radius:4px;';
	closeBtn.onclick = onClosePanel;
	header.append(titleGroup, closeBtn);

	// Account & BYOK strip
	const subHeader = document.createElement('div');
	subHeader.style.cssText =
		'display:flex;align-items:center;justify-content:space-between;padding:5px 10px;border-bottom:1px solid #222228;background:#111115;color:#a1a1aa;font-size:11px;gap:6px;';
	const userSpan = document.createElement('span');
	userSpan.textContent = `${gateway.account.name} <${gateway.account.email}>`;
	userSpan.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
	const byokSpan = document.createElement('span');
	byokSpan.textContent = 'cursor-byok: puter';
	byokSpan.style.cssText = 'color:#4ade80;font-size:10px;white-space:nowrap;';
	subHeader.append(userSpan, byokSpan);

	// Controls (mode + model)
	const controls = document.createElement('div');
	controls.style.cssText =
		'display:flex;align-items:center;gap:6px;padding:6px 10px;border-bottom:1px solid #222228;background:#16161b;';

	const modeSelect = document.createElement('select');
	modeSelect.style.cssText =
		'background:#202028;color:#e4e4e7;border:1px solid #32323d;border-radius:4px;padding:3px 6px;font-size:11px;';
	for (const mode of ['Agent', 'Ask', 'Plan']) {
		const opt = document.createElement('option');
		opt.value = mode.toLowerCase();
		opt.textContent = mode;
		modeSelect.appendChild(opt);
	}

	const modelSelect = document.createElement('select');
	modelSelect.style.cssText =
		'flex:1;min-width:0;background:#202028;color:#e4e4e7;border:1px solid #32323d;border-radius:4px;padding:3px 6px;font-size:11px;';
	for (const m of gateway.models) {
		const opt = document.createElement('option');
		opt.value = m.id;
		opt.textContent = m.name;
		modelSelect.appendChild(opt);
	}
	controls.append(modeSelect, modelSelect);

	// Messages list
	const log = document.createElement('div');
	log.style.cssText =
		'flex:1;overflow-y:auto;padding:10px;display:flex;flex-direction:column;gap:8px;';

	const welcome = document.createElement('div');
	welcome.style.cssText =
		'padding:8px 10px;border-radius:6px;background:#1c1c24;border:1px solid #2b2b36;color:#d4d4d8;line-height:1.45;';
	welcome.innerHTML =
		`<div style="font-weight:600;color:#fff;margin-bottom:4px;">Cursor Ultra ready (${workspaceDir})</div>` +
		'<div>Connected to <code>cursor-byok</code> gateway with free unlimited Puter AI models and live OPFS workspace tools.</div>';
	log.appendChild(welcome);

	// Input form
	const form = document.createElement('form');
	form.style.cssText =
		'padding:8px 10px;border-top:1px solid #27272e;background:#18181d;display:flex;flex-direction:column;gap:6px;';
	const input = document.createElement('textarea');
	input.rows = 3;
	input.placeholder = 'Ask Cursor Agent to inspect, edit, or run commands in ' + workspaceDir + '...';
	input.style.cssText =
		'width:100%;resize:none;box-sizing:border-box;background:#101014;color:#f4f4f5;border:1px solid #32323d;border-radius:6px;padding:7px 8px;font-family:inherit;font-size:12px;outline:none;';

	const actionRow = document.createElement('div');
	actionRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;';
	const statusText = document.createElement('span');
	statusText.textContent = 'Shift+Enter for newline';
	statusText.style.cssText = 'color:#71717a;font-size:10px;';
	const sendBtn = document.createElement('button');
	sendBtn.type = 'submit';
	sendBtn.textContent = 'Send';
	sendBtn.style.cssText =
		'background:#7c3aed;color:#fff;border:0;border-radius:5px;padding:4px 12px;font-size:11px;font-weight:600;cursor:pointer;';
	actionRow.append(statusText, sendBtn);
	form.append(input, actionRow);

	const turns: ChatTurn[] = [];
	let busy = false;

	const appendBubble = (role: 'user' | 'assistant', initialText: string): HTMLElement => {
		const bubble = document.createElement('div');
		bubble.style.cssText =
			role === 'user'
				? 'align-self:flex-end;max-width:92%;padding:7px 10px;border-radius:8px;background:#3b1f6e;color:#f4f4f5;white-space:pre-wrap;word-break:break-word;line-height:1.45;'
				: 'align-self:flex-start;width:100%;box-sizing:border-box;padding:8px 10px;border-radius:8px;background:#1b1b22;border:1px solid #2b2b36;color:#e4e4e7;white-space:pre-wrap;word-break:break-word;line-height:1.45;';
		bubble.textContent = initialText;
		log.appendChild(bubble);
		log.scrollTop = log.scrollHeight;
		return bubble;
	};

	const submitPrompt = async (): Promise<void> => {
		if (busy) return;
		const prompt = input.value.trim();
		if (!prompt) return;
		input.value = '';
		busy = true;
		sendBtn.disabled = true;
		statusText.textContent = 'Streaming via cursor-byok...';

		turns.push({ role: 'user', content: prompt });
		appendBubble('user', prompt);
		const replyEl = appendBubble('assistant', '...');

		try {
			const mode = modeSelect.value;
			const model = modelSelect.value;
			const systemPrompt = [
				`You are Cursor IDE (${mode} mode) powered by cursor-byok and Puter AI inside vibeOS.`,
				`User: ${gateway.account.name} <${gateway.account.email}> (Cursor Ultra).`,
				`Workspace: ${workspaceDir}`,
				mode === 'agent'
					? 'You may invoke workspace tools by emitting <tool name="list_files|read_file|write_file|run_command">argument</tool>. For write_file, put the path on the first line and file content after.'
					: 'Give concise, direct coding answers.',
			].join('\n');

			const messages = [
				{ role: 'system', content: systemPrompt },
				...turns.map((t) => ({ role: t.role, content: t.content })),
			];

			let acc = '';
			const full = await puterChat(messages, {
				model,
				stream: true,
				onChunk: (chunk) => {
					acc += chunk;
					replyEl.textContent = acc;
					log.scrollTop = log.scrollHeight;
				},
			});
			const finalText = acc || full;
			replyEl.textContent = finalText;

			// Execute any Agent tool invocations against live vibeOS OPFS / kernel
			const toolRe = /<tool\s+name="(list_files|read_file|write_file|run_command)">([\s\S]*?)<\/tool>/g;
			const toolOutputs: string[] = [];
			let match: RegExpExecArray | null;
			while ((match = toolRe.exec(finalText)) !== null) {
				const toolName = match[1];
				const toolArg = match[2];
				try {
					const out = await runWorkspaceTool(toolName, toolArg, workspaceDir);
					toolOutputs.push(`[${toolName}] ${out}`);
				} catch (err) {
					toolOutputs.push(`[${toolName} error] ${err instanceof Error ? err.message : String(err)}`);
				}
			}

			if (toolOutputs.length > 0) {
				const toolBox = document.createElement('pre');
				toolBox.style.cssText =
					'margin:6px 0 0;padding:6px 8px;background:#0e0e12;border:1px solid #2b2b36;border-radius:4px;font-size:11px;color:#93c5fd;overflow-x:auto;white-space:pre-wrap;';
				toolBox.textContent = toolOutputs.join('\n\n');
				replyEl.appendChild(toolBox);
				log.scrollTop = log.scrollHeight;
			}

			turns.push({ role: 'assistant', content: finalText, toolLogs: toolOutputs });
		} catch (err) {
			replyEl.textContent = `Cursor BYOK error: ${err instanceof Error ? err.message : String(err)}`;
		} finally {
			busy = false;
			sendBtn.disabled = false;
			statusText.textContent = 'Shift+Enter for newline';
		}
	};

	form.onsubmit = (ev) => {
		ev.preventDefault();
		void submitPrompt();
	};
	input.onkeydown = (ev) => {
		if (ev.key === 'Enter' && !ev.shiftKey) {
			ev.preventDefault();
			void submitPrompt();
		}
	};

	panel.append(header, subHeader, controls, log, form);
	return panel;
}

export async function launchCursor(
	api: DesktopAPI,
	options: LaunchCursorOptions = {}
): Promise<DesktopWindow> {
	const gateway = ensureCursorByokGateway();
	const resolvedIcon = options.icon || assetUrl(CURSOR_ICON_PATH);
	const workspaceDir = normalizePath(options.folder || '/home/user');

	// Wrap api.openWindow so the VS Code Electron workbench opens branded as Cursor
	// with a docked Cursor Composer/Agent panel alongside the real editor.
	const cursorApi: DesktopAPI = {
		...api,
		openWindow: (spec) => {
			return api.openWindow({
				...spec,
				title: 'Cursor',
				appId: 'cursor',
				icon: resolvedIcon,
				width: Math.max(spec.width ?? 1180, 1220),
				height: Math.max(spec.height ?? 740, 760),
				render: (desktopWin) => {
					// Build a flex split container: real VS Code workbench on left, Cursor Composer on right
					const shell = document.createElement('div');
					shell.style.cssText =
						'position:relative;display:flex;width:100%;height:100%;background:#141418;overflow:hidden;';

					const editorHost = document.createElement('div');
					editorHost.style.cssText =
						'position:relative;flex:1;min-width:0;height:100%;overflow:hidden;';
					shell.appendChild(editorHost);

					let composerOpen = true;
					const togglePill = document.createElement('button');
					togglePill.type = 'button';
					togglePill.textContent = 'Cursor Composer';
					togglePill.style.cssText =
						'position:absolute;top:6px;right:10px;z-index:20;display:none;background:#2e1065;color:#e9d5ff;border:1px solid #7c3aed;border-radius:5px;padding:3px 9px;font-size:11px;font-weight:600;cursor:pointer;';

					const composer = buildComposerPanel(workspaceDir, gateway, () => {
						composerOpen = false;
						composer.style.display = 'none';
						togglePill.style.display = 'block';
					});

					togglePill.onclick = () => {
						composerOpen = !composerOpen;
						composer.style.display = composerOpen ? 'flex' : 'none';
						togglePill.style.display = composerOpen ? 'none' : 'block';
					};

					shell.appendChild(composer);
					shell.appendChild(togglePill);
					desktopWin.content.appendChild(shell);

					// Delegate real VS Code workbench rendering into editorHost
					const proxyWin: DesktopWindow = {
						...desktopWin,
						content: editorHost,
						setTitle: (nextTitle: string) => {
							const branded = nextTitle.replace(/Visual Studio Code/gi, 'Cursor');
							desktopWin.setTitle(
								branded.includes('Cursor') ? branded : `${branded} - Cursor`
							);
						},
					};
					return spec.render(proxyWin);
				},
			});
		},
	};

	return await launchVSCode(cursorApi, {
		folder: workspaceDir,
		file: options.file,
		icon: resolvedIcon,
	});
}
