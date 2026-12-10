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

interface MinecraftManifest {
	mainClass?: string;
	clientJar?: string;
	rtJar?: string;
	libraries?: string[];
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
	initialUsername: string,
	onLaunch: (ctx: {
		win: DesktopWindow;
		canvas: HTMLCanvasElement;
		bridge: LwjglBridge;
		log: (line: string, isErr?: boolean) => void;
		setStatus: (text: string) => void;
		setStats: (fps: number, jitCount: number, classes: number) => void;
		getUsername: () => string;
	}) => Promise<void>
): DesktopWindow {
	return api.openWindow({
		title,
		icon,
		width: 900,
		height: 560,
		minWidth: 520,
		minHeight: 360,
		resizable: true,
		render: (win) => {
			const root = document.createElement('div');
			root.style.display = 'flex';
			root.style.flexDirection = 'column';
			root.style.width = '100%';
			root.style.height = '100%';
			root.style.background = '#111418';
			root.style.color = '#e6edf3';
			root.style.fontFamily = "'Open Sans', sans-serif";
			root.style.fontSize = '12px';
			root.style.overflow = 'hidden';

			const toolbar = document.createElement('div');
			toolbar.style.display = 'flex';
			toolbar.style.alignItems = 'center';
			toolbar.style.gap = '8px';
			toolbar.style.padding = '6px 10px';
			toolbar.style.background = '#1a2029';
			toolbar.style.borderBottom = '1px solid #2b3442';
			toolbar.style.flexShrink = '0';

			const userLabel = document.createElement('span');
			userLabel.textContent = 'Player:';
			userLabel.style.opacity = '0.8';

			const userInput = document.createElement('input');
			userInput.type = 'text';
			userInput.value = initialUsername;
			userInput.maxLength = 16;
			userInput.style.width = '110px';
			userInput.style.padding = '2px 6px';
			userInput.style.background = '#0d1117';
			userInput.style.color = '#e6edf3';
			userInput.style.border = '1px solid #30363d';
			userInput.style.borderRadius = '3px';
			userInput.style.fontSize = '12px';

			const statusEl = document.createElement('span');
			statusEl.textContent = 'Ready';
			statusEl.style.flex = '1';
			statusEl.style.overflow = 'hidden';
			statusEl.style.textOverflow = 'ellipsis';
			statusEl.style.whiteSpace = 'nowrap';
			statusEl.style.color = '#8b949e';

			const metricsEl = document.createElement('span');
			metricsEl.textContent = '0 FPS | JIT: 0';
			metricsEl.style.fontFamily = "'Roboto Mono', monospace";
			metricsEl.style.fontSize = '11px';
			metricsEl.style.color = '#58a6ff';

			const consoleBtn = document.createElement('button');
			consoleBtn.textContent = 'Console';
			consoleBtn.style.padding = '3px 8px';
			consoleBtn.style.background = '#21262d';
			consoleBtn.style.color = '#e6edf3';
			consoleBtn.style.border = '1px solid #30363d';
			consoleBtn.style.borderRadius = '3px';
			consoleBtn.style.cursor = 'pointer';

			toolbar.append(userLabel, userInput, statusEl, metricsEl, consoleBtn);

			const stage = document.createElement('div');
			stage.style.position = 'relative';
			stage.style.flex = '1';
			stage.style.minHeight = '0';
			stage.style.background = '#000';

			const canvas = document.createElement('canvas');
			canvas.width = 854;
			canvas.height = 480;
			canvas.tabIndex = 0;
			canvas.style.width = '100%';
			canvas.style.height = '100%';
			canvas.style.display = 'block';
			canvas.style.outline = 'none';
			stage.append(canvas);

			const consolePanel = document.createElement('pre');
			consolePanel.style.margin = '0';
			consolePanel.style.padding = '8px 10px';
			consolePanel.style.height = '140px';
			consolePanel.style.overflow = 'auto';
			consolePanel.style.background = '#0d1117';
			consolePanel.style.borderTop = '1px solid #2b3442';
			consolePanel.style.fontFamily = "'Roboto Mono', monospace";
			consolePanel.style.fontSize = '11px';
			consolePanel.style.lineHeight = '1.4';
			consolePanel.style.color = '#c9d1d9';
			consolePanel.style.display = 'block';

			let consoleVisible = true;
			consoleBtn.addEventListener('click', () => {
				consoleVisible = !consoleVisible;
				consolePanel.style.display = consoleVisible ? 'block' : 'none';
			});

			root.append(toolbar, stage, consolePanel);
			win.content.append(root);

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

			const log = (line: string, isErr = false): void => {
				const span = document.createElement('div');
				span.textContent = line;
				if (isErr) span.style.color = '#f85149';
				consolePanel.append(span);
				consolePanel.scrollTop = consolePanel.scrollHeight;
			};

			const setStatus = (text: string): void => {
				statusEl.textContent = text;
			};

			const setStats = (fps: number, jitCount: number, classes: number): void => {
				metricsEl.textContent = `${fps} FPS | JIT: ${jitCount} | Cls: ${classes}`;
			};

			// Pointer Lock + mouse + keyboard forwarding to LWJGL2
			const onCanvasClick = (): void => {
				canvas.focus();
				if (document.pointerLockElement !== canvas && bridge.mouseGrabbed) {
					canvas.requestPointerLock?.();
				}
			};
			const onKeyDown = (e: KeyboardEvent): void => {
				if (document.activeElement === userInput) return;
				bridge.pushKeyEvent(e.code, true, e.key);
				if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
			};
			const onKeyUp = (e: KeyboardEvent): void => {
				if (document.activeElement === userInput) return;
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
			resizeObserver.observe(stage);

			void onLaunch({
				win,
				canvas,
				bridge,
				log,
				setStatus,
				setStats,
				getUsername: () => userInput.value.trim() || 'Player',
			});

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
		`vibeDOS Java 8 - ${mainClass ?? jarUrl.split('/').pop() ?? 'app.jar'}`,
		MINECRAFT_1122_FALLBACK_ICON,
		'Player',
		async ({ bridge, log, setStatus, setStats }) => {
			try {
				const cp = new JarClassPath();
				setStatus('Loading JRE 8 rt.jar...');
				try {
					const rtBytes = await fetchBytes(JAVA8_RT_JAR_URL);
					cp.addJar(rtBytes, 'rt.jar');
					log(`[vibeDOS JVM] Loaded Temurin JRE 8 rt.jar (${(rtBytes.byteLength / 1048576).toFixed(1)} MiB)`);
				} catch {
					log('[vibeDOS JVM] Remote rt.jar unavailable; using built-in JDK 8 native bootstrap');
				}

				setStatus(`Downloading ${jarUrl}...`);
				const jarBytes = await fetchBytes(jarUrl);
				const jar = cp.addJar(jarBytes, jarUrl.split('/').pop() ?? 'app.jar');
				const manifest = jar.readManifest();
				const entryClass = mainClass ?? manifest['Main-Class'];
				if (!entryClass) {
					throw new Error('No mainClass specified and no Main-Class in META-INF/MANIFEST.MF');
				}

				const vm = new JavaVm(cp, {
					jitThreshold: 12,
					stdout: (t) => log(t),
					stderr: (t) => log(t, true),
				});
				vm.attachLwjgl(bridge);

				setStatus(`Running ${entryClass}...`);
				log(`[vibeDOS JVM] Starting ${entryClass} ${args.join(' ')}`);
				vm.runMain(entryClass, args);
				setStats(60, vm.stats.compiledMethods, vm.stats.classesLoaded);
				setStatus(`Finished ${entryClass}`);
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				setStatus(`Error: ${msg}`);
				log(`[vibeDOS JVM] Error: ${msg}`, true);
			}
		}
	);
}

export function openMinecraft1122(api: DesktopAPI, extraArgs: readonly string[] = []): DesktopWindow {
	return createJavaWindow(
		api,
		'Minecraft 1.12.2 (vibeDOS Java 8 WebGL2)',
		MINECRAFT_1122_ICON,
		'Steve',
		async ({ bridge, log, setStatus, setStats, getUsername }) => {
			let rafId = 0;
			try {
				const cp = new JarClassPath();
				setStatus('Fetching Minecraft 1.12.2 manifest...');
				let manifest: MinecraftManifest = {};
				try {
					const res = await fetch(MINECRAFT_1122_MANIFEST_URL, { mode: 'cors' });
					if (res.ok) {
						manifest = (await res.json()) as MinecraftManifest;
						log(`[Minecraft] Loaded manifest from ${MINECRAFT_1122_MANIFEST_URL}`);
					}
				} catch {
					log('[Minecraft] Manifest unavailable; falling back to direct JAR URLs');
				}

				const rtUrl = manifest.rtJar ?? JAVA8_RT_JAR_URL;
				setStatus('Loading Temurin JRE 8 rt.jar...');
				try {
					const rtBytes = await fetchBytes(rtUrl);
					cp.addJar(rtBytes, 'rt.jar');
					log(`[vibeDOS JVM] Loaded rt.jar (${(rtBytes.byteLength / 1048576).toFixed(1)} MiB)`);
				} catch {
					log('[vibeDOS JVM] rt.jar not reachable; using built-in JDK 8 core intrinsics');
				}

				const clientUrl = manifest.clientJar ?? MINECRAFT_1122_JAR_URL;
				setStatus('Downloading Minecraft 1.12.2 client JAR...');
				const clientBytes = await fetchBytes(clientUrl);
				const clientJar = cp.addJar(clientBytes, '1.12.2.jar');
				log(
					`[Minecraft] Loaded 1.12.2.jar (${(clientBytes.byteLength / 1048576).toFixed(2)} MiB, ${clientJar.entries.size} entries)`
				);

				if (Array.isArray(manifest.libraries)) {
					for (let i = 0; i < manifest.libraries.length; i++) {
						const lib = manifest.libraries[i];
						const libUrl = lib.startsWith('http') ? lib : `${MINECRAFT_1122_LIBS_BASE}${lib}`;
						setStatus(`Loading library ${i + 1}/${manifest.libraries.length}: ${lib}`);
						try {
							const bytes = await fetchBytes(libUrl);
							cp.addJar(bytes, lib);
						} catch {
							log(`[Minecraft] Skipped optional library ${lib}`);
						}
					}
				}

				const vm = new JavaVm(cp, {
					jitThreshold: 8,
					stdout: (t) => log(t),
					stderr: (t) => log(t, true),
					systemProperties: {
						'user.name': getUsername(),
						'org.lwjgl.opengl.Display.allowSoftwareOpenGL': 'false',
					},
				});
				vm.attachLwjgl(bridge);

				const mainClass = manifest.mainClass ?? 'net.minecraft.client.main.Main';
				const launchArgs = [
					'--username',
					getUsername(),
					'--version',
					'1.12.2',
					'--gameDir',
					'/home/user/.minecraft',
					'--assetsDir',
					'/home/user/.minecraft/assets',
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

				let frames = 0;
				let lastFpsTick = performance.now();
				const tickHud = (): void => {
					if (bridge.closeRequested) return;
					frames++;
					const now = performance.now();
					if (now - lastFpsTick >= 500) {
						const fps = Math.round((frames * 1000) / (now - lastFpsTick));
						setStats(fps, vm.stats.compiledMethods, vm.stats.classesLoaded);
						frames = 0;
						lastFpsTick = now;
					}
					rafId = requestAnimationFrame(tickHud);
				};
				rafId = requestAnimationFrame(tickHud);

				setStatus(`Booting ${mainClass}...`);
				log(`[Minecraft] Invoking ${mainClass}.main(${launchArgs.join(' ')})`);
				vm.runMain(mainClass, launchArgs);
				setStats(60, vm.stats.compiledMethods, vm.stats.classesLoaded);
				setStatus('Running');
			} catch (err) {
				if (rafId) cancelAnimationFrame(rafId);
				const msg = err instanceof Error ? err.message : String(err);
				setStatus(`Boot halted: ${msg}`);
				log(`[Minecraft] ${msg}`, true);
			}
		}
	);
}
