// vibeDOS Java 8 Runtime & Minecraft 1.12.2 WebGL2 runner for vibeOS.

import { JarClassPath } from '../nt/java/jarLoader';
import { JavaVm } from '../nt/java/jvm';
import { LwjglBridge } from '../nt/java/lwjglBridge';
import type { DesktopAPI, DesktopWindow } from './types';

export const MINECRAFT_1122_MANIFEST_URL = 'https://pages.eli.gift/vibedos/minecraft/1.12.2/manifest.json';
export const MINECRAFT_1122_JAR_URL = 'https://pages.eli.gift/vibedos/minecraft/1.12.2/1.12.2.jar';
export const MINECRAFT_1122_LIBS_BASE = 'https://pages.eli.gift/vibedos/minecraft/1.12.2/libs/';
export const JAVA8_RT_JAR_URL = 'https://pages.eli.gift/vibedos/java8/lib/rt.jar';
export const MINECRAFT_1122_ICON = '/icons/minecraft-1.12.2.png';
export const MINECRAFT_1122_FALLBACK_ICON = '/tango/categories/24/applications-games.png';

interface ManifestArtifact {
	url?: string;
	filename?: string;
	name?: string;
	size?: number;
	sha1?: string;
}

interface MinecraftManifest {
	mainClass?: string;
	clientJar?: string | ManifestArtifact;
	rtJar?: string | ManifestArtifact;
	libraries?: Array<string | ManifestArtifact>;
}

function resolveArtifactUrl(
	entry: string | ManifestArtifact | undefined,
	fallbackUrl: string,
	baseUrl?: string
): string {
	if (!entry) return fallbackUrl;
	const raw = typeof entry === 'string' ? entry : entry.url ?? entry.filename ?? '';
	if (!raw) return fallbackUrl;
	if (raw.startsWith('http://') || raw.startsWith('https://') || raw.startsWith('/')) {
		return raw;
	}
	return baseUrl ? `${baseUrl}${raw}` : raw;
}

function resolveArtifactName(entry: string | ManifestArtifact, fallbackName: string): string {
	if (typeof entry === 'string') return entry.split('/').pop() || fallbackName;
	return entry.filename ?? entry.name ?? entry.url?.split('/').pop() ?? fallbackName;
}

async function fetchBytes(url: string): Promise<Uint8Array> {
	const res = await fetch(url, { mode: 'cors' });
	if (!res.ok) {
		throw new Error(`HTTP ${res.status} fetching ${url}`);
	}
	return new Uint8Array(await res.arrayBuffer());
}

function createJavaWindow(
	api: DesktopAPI,
	title: string,
	icon: string,
	onLaunch: (ctx: {
		win: DesktopWindow;
		canvas: HTMLCanvasElement;
		bridge: LwjglBridge;
	}) => Promise<void>
): DesktopWindow {
	return api.openWindow({
		title,
		icon,
		width: 854,
		height: 480,
		minWidth: 320,
		minHeight: 240,
		resizable: true,
		render: (win) => {
			win.content.style.padding = '0';
			win.content.style.overflow = 'hidden';
			win.content.style.background = '#000';

			const canvas = document.createElement('canvas');
			canvas.width = 854;
			canvas.height = 480;
			canvas.tabIndex = 0;
			canvas.style.width = '100%';
			canvas.style.height = '100%';
			canvas.style.display = 'block';
			canvas.style.outline = 'none';
			canvas.style.background = '#000';
			win.content.append(canvas);

			const bridge = new LwjglBridge();
			bridge.attachCanvas(canvas);
			bridge.onTitleChange = (nextTitle) => win.setTitle(nextTitle);
			bridge.onGrabChange = (grabbed) => {
				if (grabbed && document.pointerLockElement !== canvas) {
					canvas.requestPointerLock?.();
				} else if (!grabbed && document.pointerLockElement === canvas) {
					document.exitPointerLock?.();
				}
			};

			const onCanvasClick = (): void => {
				canvas.focus();
				if (document.pointerLockElement !== canvas && bridge.mouseGrabbed) {
					canvas.requestPointerLock?.();
				}
			};
			const onKeyDown = (e: KeyboardEvent): void => {
				bridge.pushKeyEvent(e.code, true, e.key);
				if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
			};
			const onKeyUp = (e: KeyboardEvent): void => {
				bridge.pushKeyEvent(e.code, false, e.key);
			};
			const onMouseMove = (e: MouseEvent): void => {
				const rect = canvas.getBoundingClientRect();
				bridge.pushMouseMove(e.clientX - rect.left, e.clientY - rect.top, e.movementX, e.movementY);
			};
			const onMouseDown = (e: MouseEvent): void => {
				bridge.pushMouseButton(e.button, true);
			};
			const onMouseUp = (e: MouseEvent): void => {
				bridge.pushMouseButton(e.button, false);
			};
			const onWheel = (e: WheelEvent): void => {
				bridge.pushMouseWheel(e.deltaY > 0 ? -120 : 120);
			};

			canvas.addEventListener('click', onCanvasClick);
			canvas.addEventListener('keydown', onKeyDown);
			canvas.addEventListener('keyup', onKeyUp);
			canvas.addEventListener('mousemove', onMouseMove);
			canvas.addEventListener('mousedown', onMouseDown);
			canvas.addEventListener('mouseup', onMouseUp);
			canvas.addEventListener('wheel', onWheel, { passive: true });

			const resizeObserver = new ResizeObserver((entries) => {
				for (const entry of entries) {
					const w = Math.max(1, Math.floor(entry.contentRect.width));
					const h = Math.max(1, Math.floor(entry.contentRect.height));
					bridge.resize(w, h);
				}
			});
			resizeObserver.observe(win.content);

			void onLaunch({ win, canvas, bridge });

			return () => {
				bridge.closeRequested = true;
				resizeObserver.disconnect();
				canvas.removeEventListener('click', onCanvasClick);
				canvas.removeEventListener('keydown', onKeyDown);
				canvas.removeEventListener('keyup', onKeyUp);
				canvas.removeEventListener('mousemove', onMouseMove);
				canvas.removeEventListener('mousedown', onMouseDown);
				canvas.removeEventListener('mouseup', onMouseUp);
				canvas.removeEventListener('wheel', onWheel);
			};
		},
	});
}

export function runJavaJar(
	api: DesktopAPI,
	jarUrl: string,
	mainClass?: string,
	args: readonly string[] = []
): DesktopWindow {
	return createJavaWindow(
		api,
		mainClass ?? jarUrl.split('/').pop() ?? 'Java Application',
		MINECRAFT_1122_FALLBACK_ICON,
		async ({ bridge }) => {
			try {
				const cp = new JarClassPath();
				try {
					const rtBytes = await fetchBytes(JAVA8_RT_JAR_URL);
					cp.addJar(rtBytes, 'rt.jar');
				} catch {
					// Continue with built-in JDK 8 core intrinsics.
				}

				const jarBytes = await fetchBytes(jarUrl);
				const jar = cp.addJar(jarBytes, jarUrl.split('/').pop() ?? 'app.jar');
				const manifest = jar.readManifest();
				const entryClass = mainClass ?? manifest['Main-Class'];
				if (!entryClass) {
					throw new Error('No mainClass specified and no Main-Class in META-INF/MANIFEST.MF');
				}

				const vm = new JavaVm(cp, {
					jitThreshold: 12,
					stdout: (t) => console.debug('[vibeDOS JVM]', t),
					stderr: (t) => console.warn('[vibeDOS JVM]', t),
				});
				vm.attachLwjgl(bridge);
				vm.runMain(entryClass, args);
			} catch (err) {
				console.error('[vibeDOS JVM] Failed to run JAR:', err);
			}
		}
	);
}

export function openMinecraft1122(api: DesktopAPI, extraArgs: readonly string[] = []): DesktopWindow {
	return createJavaWindow(
		api,
		'Minecraft 1.12.2',
		MINECRAFT_1122_ICON,
		async ({ bridge }) => {
			try {
				const cp = new JarClassPath();
				let manifest: MinecraftManifest = {};
				try {
					const res = await fetch(MINECRAFT_1122_MANIFEST_URL, { mode: 'cors' });
					if (res.ok) {
						manifest = (await res.json()) as MinecraftManifest;
					}
				} catch {
					// Fall back to direct hosted JAR URLs.
				}

				const rtUrl = resolveArtifactUrl(manifest.rtJar, JAVA8_RT_JAR_URL);
				const clientUrl = resolveArtifactUrl(manifest.clientJar, MINECRAFT_1122_JAR_URL);

				const [rtBytes, clientBytes] = await Promise.all([
					fetchBytes(rtUrl).catch(() => null),
					fetchBytes(clientUrl),
				]);
				if (rtBytes) {
					cp.addJar(rtBytes, 'rt.jar');
				}
				cp.addJar(clientBytes, '1.12.2.jar');

				if (Array.isArray(manifest.libraries) && manifest.libraries.length > 0) {
					const fetched = await Promise.all(
						manifest.libraries.map(async (lib, idx) => {
							const libUrl = resolveArtifactUrl(lib, '', MINECRAFT_1122_LIBS_BASE);
							const libName = resolveArtifactName(lib, `lib-${idx}.jar`);
							if (!libUrl) return null;
							try {
								const bytes = await fetchBytes(libUrl);
								return { bytes, name: libName };
							} catch {
								return null;
							}
						})
					);
					for (const item of fetched) {
						if (item) cp.addJar(item.bytes, item.name);
					}
				}

				const vm = new JavaVm(cp, {
					jitThreshold: 8,
					stdout: (t) => console.debug('[Minecraft]', t),
					stderr: (t) => console.warn('[Minecraft]', t),
					systemProperties: {
						'user.name': 'Player',
						'org.lwjgl.opengl.Display.allowSoftwareOpenGL': 'false',
					},
				});
				vm.attachLwjgl(bridge);

				const mainClass = manifest.mainClass ?? 'net.minecraft.client.main.Main';
				const launchArgs = [
					'--username',
					'Player',
					'--version',
					'1.12.2',
					'--gameDir',
					'C:\\Users\\Player\\.minecraft',
					'--assetsDir',
					'C:\\Users\\Player\\.minecraft\\assets',
					'--assetIndex',
					'1.12',
					'--uuid',
					'00000000-0000-0000-0000-000000000000',
					'--accessToken',
					'offline',
					'--userType',
					'legacy',
					'--width',
					String(bridge.width),
					'--height',
					String(bridge.height),
					...extraArgs,
				];

				vm.runMain(mainClass, launchArgs);
			} catch (err) {
				console.error('[Minecraft] Boot failed:', err);
			}
		}
	);
}
