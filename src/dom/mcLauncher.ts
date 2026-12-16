// Minecraft Launcher: version management, accounts, skins and the server list in front of the
// vibeDOS Java runner (src/dom/javaRunner.ts). The backend is rust/crates/vibe-mc-launcher, a
// wasm32 fork of RustLauncherMC's rlmc-core (MIT), loaded from ./mcLauncherWasm. Game files go
// to the guest filesystem under /home/user/.minecraft in the official launcher's layout.
//
// The runner executes the 1.12.2 client for every installation; other versions' files are
// downloaded and listed here, and servers on those versions need the Via translation layer.

import init, * as mc from './mcLauncherWasm/vibe_mc_launcher.js';
import type { McHost } from './mcLauncherWasm/vibe_mc_launcher.js';
import * as fsp from './fsPromises';
import {
	MINECRAFT_1122_ICON,
	MINECRAFT_1122_JAR_URL,
	openMinecraft1122,
	relayFetch,
	type MinecraftLaunchProfile,
} from './javaRunner';
import { getRelayUrl } from './relayEndpoints';
import type { DesktopAPI, DesktopWindow } from './types';
import './mcLauncher.css';

const STORAGE_PREFIX = 'vibeos.mcLauncher.';
const PREFS_KEY = `${STORAGE_PREFIX}prefs`;
const RUNNER_VERSION = '1.12.2';
const EDIT_ICON = '/tango/actions/16/document-properties.png';

// hosts known to send no CORS headers; asking them directly only adds a failed request
const RELAY_ONLY_HOSTS = new Set([
	'libraries.minecraft.net',
	'resources.download.minecraft.net',
	'sessionserver.mojang.com',
	'textures.minecraft.net',
	'login.microsoftonline.com',
	'user.auth.xboxlive.com',
	'xsts.auth.xboxlive.com',
	'api.minecraftservices.com',
]);

// what the launcher seeds into an empty server list; the vibe-mc entry is the vibeOS server
// (rust/crates/vibe-mc), which listens on 25565 by default
const DEFAULT_SERVERS = [{ name: 'vibeOS Server (vibe-mc)', ip: 'localhost:25565' }];

interface Settings {
	mode: 'offline' | 'microsoft';
	username: string;
	account: string | null;
	ramMb: number;
	gameDir: string;
	selectedVersion: string;
	showSnapshots: boolean;
}

interface Prefs {
	relayUrl: string;
	skinFile: string;
	slim: boolean;
}

interface VersionEntry {
	id: string;
	type: string;
	url: string;
	sha1: string;
	releaseTime: string;
}

interface ServerEntry {
	name: string;
	ip: string;
}

interface Account {
	uuid: string;
	name: string;
}

type View = 'play' | 'installations' | 'servers' | 'skins' | 'settings';

let wasmReady: Promise<unknown> | null = null;
const ensureWasm = (): Promise<unknown> => (wasmReady ??= init());

const readPrefs = (): Prefs => {
	const fallback: Prefs = { relayUrl: '', skinFile: 'Steve.png', slim: false };
	try {
		const raw = localStorage.getItem(PREFS_KEY);
		return raw ? { ...fallback, ...(JSON.parse(raw) as Partial<Prefs>) } : fallback;
	} catch {
		return fallback;
	}
};

const writePrefs = (prefs: Prefs): void => {
	try {
		localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
	} catch {
		// storage blocked: the choice lasts for this window only
	}
};

const ADJECTIVES = [
	'Swift',
	'Brave',
	'Lucky',
	'Mossy',
	'Frosty',
	'Rusty',
	'Sly',
	'Bold',
	'Witty',
	'Sunny',
	'Misty',
	'Quiet',
];
const NOUNS = [
	'Fox',
	'Creeper',
	'Miner',
	'Golem',
	'Otter',
	'Pickaxe',
	'Ocelot',
	'Builder',
	'Villager',
	'Badger',
	'Parrot',
	'Llama',
];

// a fresh install gets its own offline name instead of every player being "Player"
const randomName = (): string => {
	const pick = <T>(list: T[]): T => list[Math.floor(Math.random() * list.length)];
	const name = `${pick(ADJECTIVES)}${pick(NOUNS)}${Math.floor(Math.random() * 100)}`;
	return name.slice(0, 16);
};

const el = <K extends keyof HTMLElementTagNameMap>(
	tag: K,
	className?: string,
	text?: string
): HTMLElementTagNameMap[K] => {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text != null) node.textContent = text;
	return node;
};

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const parentDir = (path: string): string => path.slice(0, path.lastIndexOf('/')) || '/';

// draws the front and back of a skin side by side, 16x32 texels each, like the official
// launcher's skin page
export function drawSkinPreview(canvas: HTMLCanvasElement, skin: HTMLImageElement, slim: boolean): void {
	const scale = Math.max(1, Math.floor(Math.min(canvas.height / 32, (canvas.width - 8) / 36)));
	const ctx = canvas.getContext('2d');
	if (!ctx) return;
	ctx.clearRect(0, 0, canvas.width, canvas.height);
	ctx.imageSmoothingEnabled = false;
	const legacy = skin.naturalHeight === 32;
	const arm = slim ? 3 : 4;
	const gap = 4 * scale;
	const originX = Math.floor((canvas.width - (32 * scale + gap)) / 2);
	const part = (sx: number, sy: number, w: number, h: number, dx: number, dy: number, flip = false): void => {
		if (flip) {
			ctx.save();
			ctx.translate(dx * scale + w * scale, dy * scale);
			ctx.scale(-1, 1);
			ctx.drawImage(skin, sx, sy, w, h, 0, 0, w * scale, h * scale);
			ctx.restore();
			return;
		}
		ctx.drawImage(skin, sx, sy, w, h, dx * scale, dy * scale, w * scale, h * scale);
	};
	// texture layout per limb: front at (u+d, v+d), back at (u+2d+w, v+d), d = depth 4
	const view = (back: boolean, offset: number): void => {
		ctx.save();
		ctx.translate(originX + offset, 0);
		const s = (front: number, rear: number): number => (back ? rear : front);
		part(s(8, 24), 8, 8, 8, 4, 0);
		part(s(40, 56), 8, 8, 8, 4, 0);
		part(s(20, 32), 20, 8, 12, 4, 8);
		if (!legacy) part(s(20, 32), 36, 8, 12, 4, 8);
		// the right arm sits on the viewer's left from the front and on the right from behind
		const rightArmX = back ? 12 : 4 - arm;
		const leftArmX = back ? 4 - arm : 12;
		part(s(44, 48 + arm), 20, arm, 12, rightArmX, 8);
		if (legacy) {
			part(s(44, 48 + arm), 20, arm, 12, leftArmX, 8, true);
		} else {
			part(s(44, 48 + arm), 36, arm, 12, rightArmX, 8);
			part(s(36, 40 + arm), 52, arm, 12, leftArmX, 8);
			part(s(52, 56 + arm), 52, arm, 12, leftArmX, 8);
		}
		const rightLegX = back ? 8 : 4;
		const leftLegX = back ? 4 : 8;
		part(s(4, 12), 20, 4, 12, rightLegX, 20);
		if (legacy) {
			part(s(4, 12), 20, 4, 12, leftLegX, 20, true);
		} else {
			part(s(4, 12), 36, 4, 12, rightLegX, 20);
			part(s(20, 28), 52, 4, 12, leftLegX, 20);
			part(s(4, 12), 52, 4, 12, leftLegX, 20);
		}
		ctx.restore();
	};
	view(false, 0);
	view(true, 16 * scale + gap);
}

const loadImage = (bytes: Uint8Array): Promise<HTMLImageElement> =>
	new Promise((resolve, reject) => {
		const url = URL.createObjectURL(new Blob([bytes.slice().buffer], { type: 'image/png' }));
		const img = new Image();
		img.onload = () => {
			URL.revokeObjectURL(url);
			resolve(img);
		};
		img.onerror = () => {
			URL.revokeObjectURL(url);
			reject(new Error('not a PNG image'));
		};
		img.src = url;
	});

export function openMinecraftLauncher(api: DesktopAPI): DesktopWindow {
	return api.openWindow({
		title: 'Minecraft Launcher',
		icon: MINECRAFT_1122_ICON,
		width: 960,
		height: 600,
		minWidth: 640,
		minHeight: 420,
		resizable: true,
		render: (win) => mountLauncher(api, win),
	});
}

function mountLauncher(api: DesktopAPI, win: DesktopWindow): () => void {
	let disposed = false;
	let cancelled = false;
	let progressSink: (step: string, done: number, total: number) => void = () => {};
	const relayHosts = new Set(RELAY_ONLY_HOSTS);

	const host: McHost = {
		async fetch(method, url, headers, body) {
			const init: RequestInit = { method, headers, body: body ? body.slice().buffer : undefined };
			const target = new URL(url).host;
			let res: Response | null = null;
			if (!relayHosts.has(target)) {
				try {
					res = await fetch(url, { ...init, mode: 'cors' });
				} catch {
					relayHosts.add(target);
				}
			}
			res ??= await relayFetch(url, init);
			return { status: res.status, body: new Uint8Array(await res.arrayBuffer()) };
		},
		async readFile(path) {
			try {
				return await fsp.readFile(path);
			} catch {
				return null;
			}
		},
		async writeFile(path, bytes) {
			await fsp.mkdir(parentDir(path), { recursive: true });
			await fsp.writeFile(path, bytes);
		},
		async listDir(path) {
			try {
				return await fsp.readdir(path);
			} catch {
				return [];
			}
		},
		storageGet(key) {
			try {
				return localStorage.getItem(STORAGE_PREFIX + key);
			} catch {
				return null;
			}
		},
		storageSet(key, value) {
			try {
				localStorage.setItem(STORAGE_PREFIX + key, value);
			} catch {
				// storage blocked: the value lasts for this window only
			}
		},
		storageDelete(key) {
			try {
				localStorage.removeItem(STORAGE_PREFIX + key);
			} catch {
				// nothing stored
			}
		},
		sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
		progress: (step, done, total) => progressSink(step, done, total),
		isCancelled: () => cancelled || disposed,
	};

	let settings: Settings = {
		mode: 'offline',
		username: 'Player',
		account: null,
		ramMb: 2048,
		gameDir: '/home/user/.minecraft',
		selectedVersion: RUNNER_VERSION,
		showSnapshots: false,
	};
	const prefs = readPrefs();
	let accounts: Account[] = [];
	let manifest: VersionEntry[] | null = null;
	let installed = new Set<string>();
	let servers: ServerEntry[] = [];
	let busy = false;
	let view: View = 'play';
	let skinBytes: Uint8Array | null = null;
	let jarBytes: Promise<Uint8Array> | null = null;
	let headUrl = '';

	win.content.classList.add('mclauncher');
	win.content.style.padding = '0';

	const sidebar = el('nav', 'mclauncher-sidebar');
	const main = el('main', 'mclauncher-main');
	const footer = el('footer', 'mclauncher-footer');
	const body = el('div', 'mclauncher-body');
	body.append(sidebar, main);
	win.content.append(body, footer);

	const profileCard = el('div', 'mclauncher-profile');
	const profileHead = el('img', 'mclauncher-head');
	profileHead.alt = '';
	profileHead.hidden = true;
	const profileText = el('div', 'mclauncher-profile-text');
	const profileName = el('div', 'mclauncher-profile-name');
	const profileMode = el('div', 'mclauncher-profile-mode');
	profileText.append(profileName, profileMode);
	profileCard.append(profileHead, profileText);
	sidebar.append(profileCard);

	const navItems: Array<[View, string]> = [
		['play', 'Play'],
		['installations', 'Installations'],
		['servers', 'Servers'],
		['skins', 'Skins'],
		['settings', 'Settings'],
	];
	const navButtons = new Map<View, HTMLButtonElement>();
	for (const [id, label] of navItems) {
		const button = el('button', 'mclauncher-nav', label);
		button.type = 'button';
		button.addEventListener('click', () => show(id));
		navButtons.set(id, button);
		sidebar.append(button);
	}

	const versionSelect = el('select', 'mclauncher-select');
	versionSelect.title = 'Version';
	const serverSelect = el('select', 'mclauncher-select');
	serverSelect.title = 'Start in';
	const progressBox = el('div', 'mclauncher-progress');
	const progressText = el('div', 'mclauncher-progress-text');
	const progressBar = el('div', 'mclauncher-progress-bar');
	const progressFill = el('div', 'mclauncher-progress-fill');
	progressBar.append(progressFill);
	progressBox.append(progressText, progressBar);
	const playButton = el('button', 'mclauncher-play', 'PLAY');
	playButton.type = 'button';
	playButton.disabled = true;
	const footerLeft = el('div', 'mclauncher-footer-left');
	footerLeft.append(versionSelect, serverSelect);
	footer.append(footerLeft, progressBox, playButton);

	const setProgress = (step: string, done = 0, total = 0): void => {
		progressText.textContent = total > 0 ? `${step} (${done} / ${total})` : step;
		progressFill.style.width = total > 0 ? `${Math.min(100, (done / total) * 100).toFixed(1)}%` : '0%';
	};
	progressSink = (step, done, total) => setProgress(step, done, total);

	const saveSettings = (): void => {
		settings = JSON.parse(mc.saveSettings(host, JSON.stringify(settings))) as Settings;
	};

	const currentAccount = (): Account | null =>
		settings.mode === 'microsoft' ? (accounts.find((a) => a.uuid === settings.account) ?? null) : null;
	const playerName = (): string => currentAccount()?.name ?? settings.username;
	const skinsDir = (): string => `${settings.gameDir}/skins`;

	const clientJar = (): Promise<Uint8Array> =>
		(jarBytes ??= (async () => {
			const local = await host.readFile(`${settings.gameDir}/versions/${RUNNER_VERSION}/${RUNNER_VERSION}.jar`);
			if (local) return local;
			const res = await fetch(MINECRAFT_1122_JAR_URL, { mode: 'cors' });
			if (!res.ok) throw new Error(`HTTP ${res.status} for the ${RUNNER_VERSION} client`);
			return new Uint8Array(await res.arrayBuffer());
		})());

	// Steve and Alex come out of the game's own jar the first time the skins folder lacks them
	const ensureDefaultSkins = async (): Promise<void> => {
		const names = await host.listDir(skinsDir());
		if (names.includes('Steve.png') && names.includes('Alex.png')) return;
		const jar = await clientJar();
		await host.writeFile(`${skinsDir()}/Steve.png`, mc.skinFromJar(jar, false));
		await host.writeFile(`${skinsDir()}/Alex.png`, mc.skinFromJar(jar, true));
	};

	const loadSkin = async (): Promise<void> => {
		const account = currentAccount();
		if (account) {
			try {
				skinBytes = await mc.playerSkin(host, account.uuid);
				return;
			} catch (err) {
				console.warn('[mcLauncher] account skin unavailable:', err);
			}
		}
		try {
			await ensureDefaultSkins();
			skinBytes =
				(await host.readFile(`${skinsDir()}/${prefs.skinFile}`)) ??
				(await host.readFile(`${skinsDir()}/Steve.png`));
		} catch (err) {
			console.warn('[mcLauncher] default skins unavailable:', err);
			skinBytes = null;
		}
	};

	const refreshProfile = (): void => {
		profileName.textContent = playerName();
		profileMode.textContent = currentAccount() ? 'Microsoft account' : 'Offline';
		if (headUrl) URL.revokeObjectURL(headUrl);
		headUrl = '';
		if (skinBytes) {
			try {
				headUrl = URL.createObjectURL(
					new Blob([mc.headFromSkin(skinBytes).slice().buffer], { type: 'image/png' })
				);
			} catch {
				headUrl = '';
			}
		}
		profileHead.hidden = !headUrl;
		if (headUrl) profileHead.src = headUrl;
	};

	const refreshVersions = (): void => {
		const ids = new Set<string>([RUNNER_VERSION, ...installed]);
		versionSelect.replaceChildren(
			...[...ids].map((id) => {
				const opt = el('option', undefined, id === RUNNER_VERSION ? `${id} (vibeOS runtime)` : id);
				opt.value = id;
				return opt;
			})
		);
		versionSelect.value = ids.has(settings.selectedVersion) ? settings.selectedVersion : RUNNER_VERSION;
		playButton.textContent = versionSelect.value === RUNNER_VERSION ? 'PLAY' : `PLAY (${RUNNER_VERSION} CLIENT)`;
	};

	const refreshServerSelect = (): void => {
		const menu = el('option', undefined, 'Main menu');
		menu.value = '';
		const previous = serverSelect.value;
		serverSelect.replaceChildren(
			menu,
			...servers.map((s, i) => {
				const opt = el('option', undefined, `Join ${s.name}`);
				opt.value = String(i);
				return opt;
			})
		);
		if (previous && Number(previous) < servers.length) serverSelect.value = previous;
	};

	const saveServers = async (): Promise<void> => {
		await host.writeFile(`${settings.gameDir}/servers.dat`, mc.writeServersDat(JSON.stringify(servers)));
		refreshServerSelect();
	};

	const loadServers = async (): Promise<void> => {
		const bytes = await host.readFile(`${settings.gameDir}/servers.dat`);
		if (bytes) {
			try {
				servers = JSON.parse(mc.readServersDat(bytes)) as ServerEntry[];
			} catch (err) {
				console.warn('[mcLauncher] servers.dat unreadable:', err);
				servers = [];
			}
			refreshServerSelect();
			return;
		}
		servers = DEFAULT_SERVERS.map((s) => ({ ...s }));
		await saveServers();
	};

	const setBusy = (value: boolean): void => {
		busy = value;
		playButton.disabled = value;
		win.content.classList.toggle('mclauncher-busy', value);
	};

	const play = async (server?: ServerEntry): Promise<void> => {
		if (busy) return;
		setBusy(true);
		try {
			let launch: MinecraftLaunchProfile;
			const account = currentAccount();
			if (account) {
				setProgress(`Checking ${account.name}`);
				const session = JSON.parse(await mc.msPrepareLaunch(host, account.uuid)) as {
					offline?: boolean;
					name: string;
					uuid: string;
					access_token?: string;
				};
				launch = session.offline
					? { username: session.name, uuid: session.uuid, accessToken: 'offline', userType: 'legacy' }
					: {
							username: session.name,
							uuid: session.uuid,
							accessToken: session.access_token ?? '',
							userType: 'msa',
						};
			} else {
				mc.validateUsername(settings.username);
				launch = {
					username: settings.username,
					uuid: mc.offlineUuid(settings.username),
					accessToken: 'offline',
					userType: 'legacy',
				};
			}
			if (server) {
				const address = JSON.parse(mc.parseAddress(server.ip)) as { host: string; port: number | null };
				launch.server = { host: address.host, port: address.port ?? 25565 };
			}
			launch.files = [{ name: 'servers.dat', data: mc.writeServersDat(JSON.stringify(servers)) }];
			if (disposed) return;
			setProgress(
				server
					? `Started Minecraft ${RUNNER_VERSION}, joining ${server.name}`
					: `Started Minecraft ${RUNNER_VERSION}`
			);
			const jvmArgs = settings.ramMb > 0 ? [`-Xmx${settings.ramMb}M`] : [];
			openMinecraft1122(api, jvmArgs, launch, { relayUrl: prefs.relayUrl || undefined });
		} catch (err) {
			setProgress(`Could not start: ${errorText(err)}`);
		} finally {
			setBusy(false);
		}
	};

	playButton.addEventListener('click', () => {
		const index = serverSelect.value === '' ? -1 : Number(serverSelect.value);
		void play(index >= 0 ? servers[index] : undefined);
	});
	versionSelect.addEventListener('change', () => {
		settings.selectedVersion = versionSelect.value;
		saveSettings();
		refreshVersions();
	});

	const renderPlay = (): void => {
		const hero = el('section', 'mclauncher-hero');
		const canvas = el('canvas', 'mclauncher-skin');
		canvas.width = 288;
		canvas.height = 256;
		const nameRow = el('div', 'mclauncher-name-row');
		nameRow.append(el('span', 'mclauncher-name', playerName()));
		if (!currentAccount()) {
			const edit = el('button', 'mclauncher-icon-button');
			edit.type = 'button';
			edit.title = 'Change name';
			const icon = el('img');
			icon.src = EDIT_ICON;
			icon.alt = 'Change name';
			edit.append(icon);
			edit.addEventListener('click', () => {
				const input = el('input', 'mclauncher-input');
				input.value = settings.username;
				input.maxLength = 16;
				input.setAttribute('aria-label', 'Player name');
				const hint = el('div', 'mclauncher-hint');
				const commit = (): void => {
					try {
						mc.validateUsername(input.value.trim());
						settings.username = input.value.trim();
						saveSettings();
						refreshProfile();
						render();
					} catch (err) {
						hint.textContent = errorText(err);
						input.focus();
					}
				};
				const saveBtn = el('button', 'mclauncher-button mclauncher-button-green', 'Save');
				saveBtn.type = 'button';
				saveBtn.addEventListener('click', commit);
				const cancelBtn = el('button', 'mclauncher-button', 'Cancel');
				cancelBtn.type = 'button';
				cancelBtn.addEventListener('click', () => render());
				input.addEventListener('keydown', (e) => {
					if (e.key === 'Enter') commit();
					if (e.key === 'Escape') render();
				});
				nameRow.replaceChildren(input, saveBtn, cancelBtn, hint);
				input.focus();
				input.select();
			});
			nameRow.append(edit);
		}
		const changeSkin = el('button', 'mclauncher-button', 'Change Skin');
		changeSkin.type = 'button';
		changeSkin.addEventListener('click', () => show('skins'));
		const caption = el(
			'p',
			'mclauncher-caption',
			currentAccount()
				? 'Signed in with Microsoft: online-mode servers see this account and its skin.'
				: 'Offline mode: no sign-in. Joins servers that run in offline mode.'
		);
		hero.append(canvas, nameRow, changeSkin, caption);
		main.replaceChildren(hero);
		if (skinBytes) {
			const slim = currentAccount() ? false : prefs.slim;
			loadImage(skinBytes).then(
				(img) => drawSkinPreview(canvas, img, slim),
				() => undefined
			);
		}
	};

	const installVersion = async (v: VersionEntry): Promise<void> => {
		if (busy) return;
		setBusy(true);
		cancelled = false;
		const cancel = el('button', 'mclauncher-button', 'Cancel');
		cancel.type = 'button';
		cancel.addEventListener('click', () => {
			cancelled = true;
		});
		footerLeft.append(cancel);
		if (view === 'installations') render();
		try {
			setProgress(`Installing ${v.id}`);
			const result = JSON.parse(
				await mc.installVersion(host, JSON.stringify(v), settings.gameDir, 'windows', 8)
			) as {
				files: number;
				bytes: number;
				skipped: number;
			};
			installed.add(v.id);
			setProgress(
				`Installed ${v.id}: ${result.files} files, ${(result.bytes / 1048576).toFixed(1)} MB downloaded, ${result.skipped} already present`,
				1,
				1
			);
			refreshVersions();
		} catch (err) {
			setProgress(`${v.id} not installed: ${errorText(err)}`);
		} finally {
			cancel.remove();
			setBusy(false);
			if (view === 'installations') render();
		}
	};

	const renderInstallations = (): void => {
		const page = el('section', 'mclauncher-page');
		const header = el('div', 'mclauncher-page-header');
		header.append(el('h2', undefined, 'Installations'));
		const snapToggle = el('label', 'mclauncher-check');
		const snapBox = el('input');
		snapBox.type = 'checkbox';
		snapBox.checked = settings.showSnapshots;
		snapBox.addEventListener('change', () => {
			settings.showSnapshots = snapBox.checked;
			saveSettings();
			render();
		});
		snapToggle.append(snapBox, document.createTextNode(' Snapshots'));
		header.append(snapToggle);
		page.append(
			header,
			el(
				'p',
				'mclauncher-caption',
				`vibeOS runs the ${RUNNER_VERSION} client for every installation. Other versions download into ${settings.gameDir}; servers on those versions need the Via translation layer.`
			)
		);
		const list = el('div', 'mclauncher-list');
		page.append(list);
		main.replaceChildren(page);
		if (!manifest) {
			list.append(el('div', 'mclauncher-empty', 'Loading versions from Mojang...'));
			void (async () => {
				try {
					manifest = (JSON.parse(await mc.versionManifest(host)) as { versions: VersionEntry[] }).versions;
					if (view === 'installations') render();
				} catch (err) {
					list.replaceChildren(
						el('div', 'mclauncher-empty', `Could not load the version list: ${errorText(err)}`)
					);
				}
			})();
			return;
		}
		const shown = manifest.filter((v) => v.type === 'release' || (settings.showSnapshots && v.type === 'snapshot'));
		for (const v of shown) {
			const row = el('div', 'mclauncher-row');
			const info = el('div', 'mclauncher-row-info');
			info.append(
				el('div', 'mclauncher-row-title', v.id),
				el('div', 'mclauncher-row-sub', `${v.type}, ${v.releaseTime.slice(0, 10)}`)
			);
			row.append(info);
			if (installed.has(v.id)) {
				row.append(el('span', 'mclauncher-badge', 'Installed'));
			} else {
				const install = el('button', 'mclauncher-button', 'Install');
				install.type = 'button';
				install.disabled = busy;
				install.addEventListener('click', () => void installVersion(v));
				row.append(install);
			}
			list.append(row);
		}
	};

	const renderServers = (): void => {
		const page = el('section', 'mclauncher-page');
		page.append(
			el('h2', undefined, 'Servers'),
			el(
				'p',
				'mclauncher-caption',
				`The game's Multiplayer list (servers.dat). Connections go through the Wisp relay ${prefs.relayUrl || getRelayUrl()}.`
			)
		);
		const list = el('div', 'mclauncher-list');
		servers.forEach((s, i) => {
			const row = el('div', 'mclauncher-row');
			const info = el('div', 'mclauncher-row-info');
			info.append(el('div', 'mclauncher-row-title', s.name), el('div', 'mclauncher-row-sub', s.ip));
			const join = el('button', 'mclauncher-button mclauncher-button-green', 'Join');
			join.type = 'button';
			join.disabled = busy;
			join.addEventListener('click', () => void play(s));
			const remove = el('button', 'mclauncher-button', 'Remove');
			remove.type = 'button';
			remove.addEventListener('click', async () => {
				servers.splice(i, 1);
				await saveServers();
				render();
			});
			row.append(info, join, remove);
			list.append(row);
		});
		if (servers.length === 0) list.append(el('div', 'mclauncher-empty', 'No servers yet.'));
		const form = el('form', 'mclauncher-form');
		const nameInput = el('input', 'mclauncher-input');
		nameInput.placeholder = 'Server name';
		const ipInput = el('input', 'mclauncher-input');
		ipInput.placeholder = 'Address (host or host:port)';
		const add = el('button', 'mclauncher-button', 'Add Server');
		add.type = 'submit';
		const hint = el('div', 'mclauncher-hint');
		form.append(nameInput, ipInput, add, hint);
		form.addEventListener('submit', async (e) => {
			e.preventDefault();
			try {
				mc.parseAddress(ipInput.value);
				servers.push({ name: nameInput.value.trim() || 'Minecraft Server', ip: ipInput.value.trim() });
				await saveServers();
				render();
			} catch (err) {
				hint.textContent = errorText(err);
			}
		});
		page.append(list, form);
		main.replaceChildren(page);
	};

	const renderSkins = (): void => {
		const page = el('section', 'mclauncher-page');
		page.append(el('h2', undefined, 'Skins'));
		if (currentAccount()) {
			page.append(
				el(
					'p',
					'mclauncher-caption',
					'Signed in with Microsoft: the skin comes from the account and is changed on minecraft.net.'
				)
			);
			main.replaceChildren(page);
			return;
		}
		page.append(
			el(
				'p',
				'mclauncher-caption',
				`Offline skins live in ${skinsDir()}. Pick one, or upload a 64x64 or 64x32 PNG.`
			)
		);
		const grid = el('div', 'mclauncher-skin-grid');
		const modelRow = el('label', 'mclauncher-check');
		const slimBox = el('input');
		slimBox.type = 'checkbox';
		slimBox.checked = prefs.slim;
		slimBox.addEventListener('change', () => {
			prefs.slim = slimBox.checked;
			writePrefs(prefs);
			render();
		});
		modelRow.append(slimBox, document.createTextNode(' Slim arms'));
		const upload = el('input');
		upload.type = 'file';
		upload.accept = 'image/png';
		upload.hidden = true;
		const uploadButton = el('button', 'mclauncher-button', 'Upload PNG');
		uploadButton.type = 'button';
		uploadButton.addEventListener('click', () => upload.click());
		const hint = el('div', 'mclauncher-hint');
		upload.addEventListener('change', async () => {
			const file = upload.files?.[0];
			if (!file) return;
			try {
				const bytes = new Uint8Array(await file.arrayBuffer());
				// headFromSkin rejects anything that is not a 64x64 or 64x32 PNG before it is saved
				mc.headFromSkin(bytes);
				const stem = file.name.replace(/\.png$/i, '').replace(/[^A-Za-z0-9_.-]/g, '_') || 'skin';
				const name = `${stem}.png`;
				await host.writeFile(`${skinsDir()}/${name}`, bytes);
				prefs.skinFile = name;
				writePrefs(prefs);
				skinBytes = bytes;
				refreshProfile();
				render();
			} catch (err) {
				hint.textContent = `That file is not a Minecraft skin: ${errorText(err)}`;
			} finally {
				upload.value = '';
			}
		});
		const tools = el('div', 'mclauncher-form');
		tools.append(uploadButton, modelRow, upload, hint);
		page.append(tools, grid);
		main.replaceChildren(page);
		void (async () => {
			try {
				await ensureDefaultSkins();
			} catch (err) {
				hint.textContent = `Default skins unavailable: ${errorText(err)}`;
			}
			const names = (await host.listDir(skinsDir())).filter((n) => n.toLowerCase().endsWith('.png')).sort();
			for (const name of names) {
				const bytes = await host.readFile(`${skinsDir()}/${name}`);
				if (!bytes || view !== 'skins') continue;
				const tile = el('button', 'mclauncher-skin-tile');
				tile.type = 'button';
				tile.classList.toggle('mclauncher-selected', name === prefs.skinFile);
				const canvas = el('canvas');
				canvas.width = 80;
				canvas.height = 64;
				tile.append(canvas, el('span', undefined, name.replace(/\.png$/i, '')));
				tile.addEventListener('click', () => {
					prefs.skinFile = name;
					if (name === 'Alex.png') prefs.slim = true;
					if (name === 'Steve.png') prefs.slim = false;
					writePrefs(prefs);
					skinBytes = bytes;
					refreshProfile();
					render();
				});
				grid.append(tile);
				loadImage(bytes).then(
					(img) =>
						drawSkinPreview(canvas, img, name === 'Alex.png' || (name === prefs.skinFile && prefs.slim)),
					() => tile.remove()
				);
			}
		})();
	};

	const signInFlow = async (status: HTMLElement, button: HTMLButtonElement): Promise<void> => {
		button.disabled = true;
		cancelled = false;
		try {
			status.textContent = 'Asking Microsoft for a code...';
			const codeJson = await mc.msDeviceCode(host);
			const code = JSON.parse(codeJson) as { user_code: string; verification_uri: string };
			const link = el('a', undefined, code.verification_uri);
			link.href = code.verification_uri;
			link.target = '_blank';
			link.rel = 'noopener';
			const copy = el('button', 'mclauncher-button', 'Copy Code');
			copy.type = 'button';
			copy.addEventListener('click', () => void navigator.clipboard?.writeText(code.user_code));
			const stop = el('button', 'mclauncher-button', 'Cancel');
			stop.type = 'button';
			stop.addEventListener('click', () => {
				cancelled = true;
			});
			const line = el('p', 'mclauncher-caption');
			line.append(document.createTextNode('Open '), link, document.createTextNode(' and enter this code:'));
			status.replaceChildren(line, el('div', 'mclauncher-code', code.user_code), copy, stop);
			const tokens = await mc.msWaitForSignIn(host, codeJson);
			status.textContent = 'Checking the Minecraft account...';
			const account = JSON.parse(await mc.msAddAccount(host, tokens)) as Account;
			accounts = (JSON.parse(mc.msAccounts(host)) as { accounts: Account[] }).accounts;
			settings.mode = 'microsoft';
			settings.account = account.uuid;
			saveSettings();
			await loadSkin();
			refreshProfile();
			render();
		} catch (err) {
			status.textContent = errorText(err);
		} finally {
			button.disabled = false;
		}
	};

	const renderSettings = (): void => {
		const page = el('section', 'mclauncher-page');
		page.append(el('h2', undefined, 'Settings'));

		const accountBox = el('fieldset', 'mclauncher-fieldset');
		accountBox.append(el('legend', undefined, 'Account'));
		const radio = (
			label: string,
			checked: boolean,
			disabled: boolean,
			onPick: () => Promise<void>
		): HTMLLabelElement => {
			const row = el('label', 'mclauncher-check');
			const input = el('input');
			input.type = 'radio';
			input.name = 'mclauncher-mode';
			input.checked = checked;
			input.disabled = disabled;
			input.addEventListener('change', () => void onPick());
			row.append(input, document.createTextNode(` ${label}`));
			return row;
		};
		accountBox.append(
			radio('Play Offline (pick a username, no sign-in)', settings.mode === 'offline', false, async () => {
				settings.mode = 'offline';
				saveSettings();
				await loadSkin();
				refreshProfile();
				render();
			}),
			radio(
				'Microsoft account (online-mode servers)',
				settings.mode === 'microsoft',
				accounts.length === 0,
				async () => {
					settings.mode = 'microsoft';
					settings.account ??= accounts[0]?.uuid ?? null;
					saveSettings();
					await loadSkin();
					refreshProfile();
					render();
				}
			)
		);
		for (const account of accounts) {
			const row = el('div', 'mclauncher-row');
			const info = el('div', 'mclauncher-row-info');
			info.append(el('div', 'mclauncher-row-title', account.name), el('div', 'mclauncher-row-sub', account.uuid));
			const isActive = settings.mode === 'microsoft' && settings.account === account.uuid;
			const useAccount = el('button', 'mclauncher-button', isActive ? 'Active' : 'Use');
			useAccount.type = 'button';
			useAccount.disabled = isActive;
			useAccount.addEventListener('click', async () => {
				settings.mode = 'microsoft';
				settings.account = account.uuid;
				saveSettings();
				await loadSkin();
				refreshProfile();
				render();
			});
			const signOut = el('button', 'mclauncher-button', 'Sign Out');
			signOut.type = 'button';
			signOut.addEventListener('click', async () => {
				mc.msSignOut(host, account.uuid);
				accounts = (JSON.parse(mc.msAccounts(host)) as { accounts: Account[] }).accounts;
				if (settings.account === account.uuid) {
					settings.account = accounts[0]?.uuid ?? null;
					if (!settings.account) settings.mode = 'offline';
					saveSettings();
				}
				await loadSkin();
				refreshProfile();
				render();
			});
			row.append(info, useAccount, signOut);
			accountBox.append(row);
		}
		const signIn = el('button', 'mclauncher-button', 'Sign In with Microsoft');
		signIn.type = 'button';
		const signInStatus = el('div', 'mclauncher-signin');
		signIn.addEventListener('click', () => void signInFlow(signInStatus, signIn));
		accountBox.append(signIn, signInStatus);

		const gameBox = el('fieldset', 'mclauncher-fieldset');
		gameBox.append(el('legend', undefined, 'Game'));
		const ramLabel = el('label', 'mclauncher-field');
		const ramValue = el('span', undefined, `${settings.ramMb} MB`);
		const ram = el('input');
		ram.type = 'range';
		ram.min = '512';
		ram.max = '8192';
		ram.step = '256';
		ram.value = String(settings.ramMb);
		ram.addEventListener('input', () => {
			ramValue.textContent = `${ram.value} MB`;
		});
		ram.addEventListener('change', () => {
			settings.ramMb = Number(ram.value);
			saveSettings();
		});
		ramLabel.append(el('span', undefined, 'Memory (-Xmx)'), ram, ramValue);
		const dirLabel = el('label', 'mclauncher-field');
		const dir = el('input', 'mclauncher-input');
		dir.value = settings.gameDir;
		dir.addEventListener('change', async () => {
			settings.gameDir = dir.value.trim() || '/home/user/.minecraft';
			saveSettings();
			jarBytes = null;
			installed = new Set(JSON.parse(await mc.installedVersions(host, settings.gameDir)) as string[]);
			refreshVersions();
			await loadServers();
		});
		dirLabel.append(el('span', undefined, 'Game directory'), dir);
		const relayLabel = el('label', 'mclauncher-field');
		const relay = el('input', 'mclauncher-input');
		relay.placeholder = getRelayUrl();
		relay.value = prefs.relayUrl;
		relay.addEventListener('change', () => {
			prefs.relayUrl = relay.value.trim();
			writePrefs(prefs);
		});
		relayLabel.append(el('span', undefined, 'Wisp relay'), relay);
		gameBox.append(ramLabel, dirLabel, relayLabel);

		page.append(accountBox, gameBox);
		main.replaceChildren(page);
	};

	const render = (): void => {
		if (disposed) return;
		for (const [id, button] of navButtons) button.classList.toggle('mclauncher-nav-active', id === view);
		if (view === 'play') renderPlay();
		else if (view === 'installations') renderInstallations();
		else if (view === 'servers') renderServers();
		else if (view === 'skins') renderSkins();
		else renderSettings();
	};

	const show = (next: View): void => {
		view = next;
		render();
	};

	main.append(el('div', 'mclauncher-empty', 'Loading...'));
	void (async () => {
		try {
			await ensureWasm();
			const firstRun = host.storageGet('settings') == null;
			settings = JSON.parse(mc.loadSettings(host)) as Settings;
			if (firstRun) {
				settings.username = randomName();
				saveSettings();
			}
			accounts = (JSON.parse(mc.msAccounts(host)) as { accounts: Account[] }).accounts;
			installed = new Set(JSON.parse(await mc.installedVersions(host, settings.gameDir)) as string[]);
			refreshVersions();
			await loadServers();
			setProgress('Ready');
			playButton.disabled = false;
			refreshProfile();
			render();
			await loadSkin();
			refreshProfile();
			if (view === 'play') render();
		} catch (err) {
			main.replaceChildren(el('div', 'mclauncher-empty', `The launcher could not start: ${errorText(err)}`));
		}
	})();

	return () => {
		disposed = true;
		cancelled = true;
		if (headUrl) URL.revokeObjectURL(headUrl);
	};
}
