// vibeDOS Java 8 Runtime & Minecraft 1.12.2 WebGL2 runner for vibeOS.
// Executes the JVM inside a dedicated Web Worker with an OffscreenCanvas WebGL2 context and
// transfers rendered ImageBitmap frames on every Display.update() so the browser UI thread
// never blocks and frames composite immediately.

import {
	SAB_BYTE_LENGTH,
	SAB_EVENT_STRIDE,
	SAB_HEADER_INTS,
	SAB_KEY_CODES,
	SAB_RING_CAPACITY,
	type JavaWorkerBootMsg,
	type MinecraftLaunchProfile,
} from '../nt/java/javaWorker';
import { JavaNetHost, type JavaNetFetch, type JavaNetLocalTarget, type JavaNetMessage } from '../nt/java/javaNet';
import { JavaAudioOutput } from './javaAudioOutput';
import { fetchMinecraftObject, loadMinecraftAssets, type AssetSet } from './mcAssets';
import { getRelayUrl } from './relayEndpoints';
import type { DesktopAPI, DesktopWindow } from './types';

export type { MinecraftLaunchProfile };

export interface JavaNetOptions {
	// Wisp relay for guest TCP; defaults to the shared vibeOS relay
	relayUrl?: string;
	// in-page servers that take a connection before the relay is tried
	localTarget?: JavaNetLocalTarget;
}

// Mojang's session server sends no CORS headers, so authlib's requests go through the
// relay-backed fetch the Stomp browser installs, when it is loaded
export const relayFetch: JavaNetFetch = async (url, init) => {
	const proxied = (globalThis as { __vibeosWispProxyFetch?: (url: string, init?: RequestInit) => Promise<Response> })
		.__vibeosWispProxyFetch;
	if (proxied) return proxied(url, init);
	const { wispFetch } = await import('../electron/wispNet');
	return wispFetch(url, init);
};

export const MINECRAFT_1122_MANIFEST_URL = 'https://pages.eli.gift/vibedos/minecraft/1.12.2/manifest.json';
export const MINECRAFT_1122_JAR_URL = 'https://pages.eli.gift/vibedos/minecraft/1.12.2/1.12.2.jar';
export const MINECRAFT_1122_LIBS_BASE = 'https://pages.eli.gift/vibedos/minecraft/1.12.2/libs/';
export const MINECRAFT_1122_SNAPSHOT_URL = 'https://pages.eli.gift/vibedos/minecraft/1.12.2/mc-1122-menu.jvmsnap.gz';
export const MINECRAFT_1122_MOJANG_SPLASH = '/catalogs/mc-1122-mojang.png';
export const MINECRAFT_1122_MOJANG_SPLASH_FALLBACK = 'https://pages.eli.gift/vibedos/minecraft/1.12.2/mojang.png';
export const JAVA8_RT_JAR_URL = 'https://pages.eli.gift/vibedos/java8/lib/rt.jar';
export const MINECRAFT_1122_ICON = '/icons/minecraft-1.12.2.png';
export const MINECRAFT_1122_FALLBACK_ICON = '/tango/categories/24/applications-games.png';

const KEY_CODE_TO_INDEX = new Map<string, number>(SAB_KEY_CODES.map((code, i) => [code, i]));

function pushSabEvent(sab: Int32Array | null, kind: number, a: number, b: number, c: number, d: number): void {
	if (!sab) return;
	const w = Atomics.load(sab, 3);
	const r = Atomics.load(sab, 4);
	if (w - r >= SAB_RING_CAPACITY - 1) return;
	const slot = SAB_HEADER_INTS + (w % SAB_RING_CAPACITY) * SAB_EVENT_STRIDE;
	sab[slot] = kind;
	sab[slot + 1] = a | 0;
	sab[slot + 2] = b | 0;
	sab[slot + 3] = c | 0;
	sab[slot + 4] = d | 0;
	Atomics.store(sab, 3, (w + 1) & 0x7fffffff);
}

interface AssetRequestMsg {
	type: 'assetRequest';
	hash: string;
	sab: SharedArrayBuffer;
}

// what the window last measured, kept on globalThis.__vibeosJavaStats for probes
interface JavaRunStats {
	engine: 'rust' | 'ts';
	frameCount: number;
	ms: number;
	startedAt: number;
	firstFrameMs: number;
	// audio sample count, and how many of every 64th sample were non-zero
	audioSamples: number;
	audioNonZero: number;
	fallback?: string;
}

const JAVA_ENGINE_KEY = 'vibeos.java.engine';

// "ts" in localStorage keeps Minecraft on the TS JVM
function preferredJavaEngine(): 'rust' | 'ts' {
	try {
		return localStorage.getItem(JAVA_ENGINE_KEY) === 'ts' ? 'ts' : 'rust';
	} catch {
		return 'rust';
	}
}

interface WorkerOutMsg {
	type: 'status' | 'title' | 'grab' | 'frame' | 'error' | 'audio' | 'exit' | 'assetRequest';
	samples?: Float32Array;
	text?: string;
	title?: string;
	grabbed?: boolean;
	bitmap?: ImageBitmap;
	frameCount?: number;
	drawCalls?: number;
	vertices?: number;
	message?: string;
}

function createJavaWindow(
	api: DesktopAPI,
	title: string,
	icon: string,
	bootConfig: Omit<JavaWorkerBootMsg, 'type' | 'width' | 'height' | 'sharedInput' | 'netShared' | 'audioSampleRate'>,
	netOptions: JavaNetOptions = {}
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
			const isMinecraft = bootConfig.mode === 'minecraft';
			win.content.style.padding = '0';
			win.content.style.overflow = 'hidden';
			win.content.style.background = isMinecraft ? '#fff' : '#000';
			win.content.style.position = 'relative';

			const canvas = document.createElement('canvas');
			canvas.width = 854;
			canvas.height = 480;
			canvas.tabIndex = 0;
			canvas.style.width = '100%';
			canvas.style.height = '100%';
			canvas.style.display = 'block';
			canvas.style.outline = 'none';
			canvas.style.background = isMinecraft ? '#fff' : '#000';
			canvas.style.imageRendering = 'pixelated';

			const overlay = document.createElement('div');
			overlay.style.position = 'absolute';
			overlay.style.inset = '0';
			overlay.style.display = isMinecraft ? 'none' : 'flex';
			overlay.style.flexDirection = 'column';
			overlay.style.alignItems = 'center';
			overlay.style.justifyContent = 'center';
			overlay.style.gap = '8px';
			overlay.style.background = '#111';
			overlay.style.color = '#eee';
			overlay.style.fontFamily = 'monospace';
			overlay.style.fontSize = '13px';
			overlay.style.padding = '16px';
			overlay.style.textAlign = 'center';
			overlay.style.pointerEvents = 'none';
			overlay.textContent = `Starting ${title}...`;

			win.content.append(canvas, overlay);

			const ctx2d = canvas.getContext('2d');
			let hasRenderedFrame = false;
			let mojangSplashImg: HTMLImageElement | null = null;

			// Exact Minecraft 1.12.2 drawSplashScreen (bib.a(Lcdr;)V + ScaledResolution bit.class):
			// #FFFFFF fill with assets/minecraft/textures/gui/title/mojang.png (256x256) centered
			// at the exact ScaledResolution auto scale factor.
			const paintMinecraftMojangSplash = (): void => {
				if (!ctx2d || hasRenderedFrame) return;
				const w = canvas.width || 854;
				const h = canvas.height || 480;
				ctx2d.fillStyle = '#ffffff';
				ctx2d.fillRect(0, 0, w, h);
				if (mojangSplashImg && mojangSplashImg.complete && mojangSplashImg.naturalWidth > 0) {
					let scale = 1;
					while (w / (scale + 1) >= 320 && h / (scale + 1) >= 240) scale++;
					const scaledW = Math.ceil(w / scale);
					const scaledH = Math.ceil(h / scale);
					const x = Math.floor((scaledW - 256) / 2) * scale;
					const y = Math.floor((scaledH - 256) / 2) * scale;
					ctx2d.imageSmoothingEnabled = false;
					ctx2d.drawImage(mojangSplashImg, x, y, 256 * scale, 256 * scale);
				}
			};

			if (isMinecraft) {
				paintMinecraftMojangSplash();
				const img = new Image();
				img.crossOrigin = 'anonymous';
				img.onload = () => {
					mojangSplashImg = img;
					paintMinecraftMojangSplash();
				};
				img.onerror = () => {
					if (img.src !== MINECRAFT_1122_MOJANG_SPLASH_FALLBACK) {
						img.src = MINECRAFT_1122_MOJANG_SPLASH_FALLBACK;
					}
				};
				img.src = MINECRAFT_1122_MOJANG_SPLASH;
			}

			let mouseGrabbed = false;
			let disposed = false;

			const sharedBuf = typeof SharedArrayBuffer !== 'undefined' ? new SharedArrayBuffer(SAB_BYTE_LENGTH) : null;
			const sab = sharedBuf ? new Int32Array(sharedBuf) : null;

			const netHost = sharedBuf
				? new JavaNetHost(
						JavaNetHost.createBuffer(),
						() => netOptions.relayUrl || getRelayUrl(),
						relayFetch,
						netOptions.localTarget ?? null
					)
				: null;

			// the worker mixes OpenAL and javax.sound at this context's rate; the context starts
			// suspended until a gesture unless the page already has sticky user activation
			const audioOut = JavaAudioOutput.create();
			const resumeAudio = (): void => audioOut?.resume();
			win.content.addEventListener('pointerdown', resumeAudio, true);
			win.content.addEventListener('keydown', resumeAudio, true);

			// Minecraft runs on the Rust JVM (rust/crates/vibe-jvm) unless it joins a server (the Rust
			// JVM has no guest networking yet) or vibeos.java.engine is "ts"; a Rust failure before the
			// first frame hands the window to the TS JVM with the same boot message
			let engine: 'rust' | 'ts' = isMinecraft && !bootConfig.launch?.server && preferredJavaEngine() === 'rust' ? 'rust' : 'ts';
			let worker: Worker;
			const stats: JavaRunStats = { engine, frameCount: 0, ms: 0, startedAt: performance.now(), firstFrameMs: 0, audioSamples: 0, audioNonZero: 0 };
			(globalThis as { __vibeosJavaStats?: JavaRunStats }).__vibeosJavaStats = stats;
			const onWorkerMessage = (ev: MessageEvent<WorkerOutMsg | JavaNetMessage>): void => {
				const msg = ev.data;
				if (!msg || disposed) {
					if (msg && msg.type === 'frame' && msg.bitmap) msg.bitmap.close();
					return;
				}
				if (msg.type === 'net') {
					netHost?.handle(msg);
					return;
				}
				if (msg.type === 'assetRequest') {
					void answerAssetRequest(msg as unknown as AssetRequestMsg);
					return;
				}
				if (msg.type === 'audio') {
					if (msg.samples) {
						stats.audioSamples += msg.samples.length;
						for (let i = 0; i < msg.samples.length; i += 64) if (msg.samples[i] !== 0) stats.audioNonZero++;
						audioOut?.push(msg.samples);
					}
					return;
				}
				if (msg.type === 'exit') {
					audioOut?.close();
					return;
				}
				if (msg.type === 'status' && msg.text) {
					overlay.textContent = msg.text;
				} else if (msg.type === 'title' && msg.title) {
					win.setTitle(msg.title);
				} else if (msg.type === 'grab') {
					mouseGrabbed = Boolean(msg.grabbed);
					if (mouseGrabbed && document.pointerLockElement !== canvas) {
						try {
							const p = canvas.requestPointerLock?.() as unknown as Promise<void> | undefined;
							p?.catch?.(() => undefined);
						} catch {
							// Pointer lock may require an active user gesture
						}
					} else if (!mouseGrabbed && document.pointerLockElement === canvas) {
						document.exitPointerLock?.();
					}
				} else if (msg.type === 'frame' && msg.bitmap) {
					stats.frameCount = msg.frameCount ?? stats.frameCount + 1;
					stats.ms = performance.now() - stats.startedAt;
					if (!hasRenderedFrame) {
						stats.firstFrameMs = stats.ms;
						hasRenderedFrame = true;
						win.content.style.background = '#000';
						canvas.style.background = '#000';
					}
					if (overlay.style.display !== 'none') {
						overlay.style.display = 'none';
					}
					if (canvas.width !== msg.bitmap.width || canvas.height !== msg.bitmap.height) {
						canvas.width = msg.bitmap.width;
						canvas.height = msg.bitmap.height;
					}
					ctx2d?.drawImage(msg.bitmap, 0, 0);
					msg.bitmap.close();
				} else if (msg.type === 'error') {
					if (engine === 'rust' && !hasRenderedFrame) {
						fallBackToTs(msg.message ?? 'unknown error');
						return;
					}
					audioOut?.close();
					overlay.style.display = 'flex';
					overlay.style.color = '#ff8080';
					overlay.textContent = `Boot failed: ${msg.message ?? 'Unknown error'}`;
				}
			};
			const onWorkerError = (err: ErrorEvent): void => {
				if (disposed) return;
				if (engine === 'rust' && !hasRenderedFrame) {
					fallBackToTs(err.message || 'worker error');
					return;
				}
				console.error('[vibeDOS JVM] Worker error:', err);
				overlay.style.display = 'flex';
				overlay.style.color = '#ff8080';
				overlay.textContent = `Worker error: ${err.message || 'Failed to start JVM worker'}`;
			};

			const toLwjglMouseButton = (domButton: number): number => {
				if (domButton === 2) return 1; // right-click -> LWJGL button 1 (place/use)
				if (domButton === 1) return 2; // middle-click -> LWJGL button 2 (pick block)
				return domButton;
			};

			let lastMouseX = -1;
			let lastMouseY = -1;
			let wasPointerLocked = false;

			const onCanvasClick = (): void => {
				canvas.focus();
				if (document.pointerLockElement !== canvas && mouseGrabbed) {
					try {
						const p = canvas.requestPointerLock?.() as unknown as Promise<void> | undefined;
						p?.catch?.(() => undefined);
					} catch {
						// Fallback to relative mouse-move tracking when pointer lock is unavailable
					}
				}
			};
			const onPointerLockChange = (): void => {
				const locked = document.pointerLockElement === canvas;
				if (wasPointerLocked && !locked && mouseGrabbed) {
					// User exited pointer lock via Escape: forward Escape to pause the game
					const escIdx = KEY_CODE_TO_INDEX.get('Escape');
					if (escIdx !== undefined) {
						pushSabEvent(sab, 1, escIdx, 1, 27, 0);
						pushSabEvent(sab, 1, escIdx, 0, 27, 0);
					}
				}
				wasPointerLocked = locked;
			};
			const onContextMenu = (e: MouseEvent): void => {
				e.preventDefault();
			};
			const onKeyDown = (e: KeyboardEvent): void => {
				const idx = KEY_CODE_TO_INDEX.get(e.code);
				if (idx !== undefined) {
					pushSabEvent(sab, 1, idx, 1, e.key.length === 1 ? e.key.charCodeAt(0) : 0, 0);
				}
				if (e.code === 'Space' || e.code === 'Tab' || e.code === 'Backspace' || e.code.startsWith('Arrow')) {
					e.preventDefault();
				}
			};
			const onKeyUp = (e: KeyboardEvent): void => {
				const idx = KEY_CODE_TO_INDEX.get(e.code);
				if (idx !== undefined) {
					pushSabEvent(sab, 1, idx, 0, e.key.length === 1 ? e.key.charCodeAt(0) : 0, 0);
				}
			};
			const onMouseMove = (e: MouseEvent): void => {
				const rect = canvas.getBoundingClientRect();
				const scaleX = rect.width > 0 ? canvas.width / rect.width : 1;
				const scaleY = rect.height > 0 ? canvas.height / rect.height : 1;
				const x = Math.round((e.clientX - rect.left) * scaleX);
				const y = Math.round((e.clientY - rect.top) * scaleY);
				let dx = Math.round(e.movementX);
				let dy = Math.round(e.movementY);
				if (document.pointerLockElement !== canvas && dx === 0 && dy === 0 && lastMouseX >= 0) {
					dx = x - lastMouseX;
					dy = y - lastMouseY;
				}
				lastMouseX = x;
				lastMouseY = y;
				pushSabEvent(sab, 2, x, y, dx, dy);
			};
			const onMouseDown = (e: MouseEvent): void => {
				canvas.focus();
				pushSabEvent(sab, 3, toLwjglMouseButton(e.button), 1, 0, 0);
			};
			const onMouseUp = (e: MouseEvent): void => {
				pushSabEvent(sab, 3, toLwjglMouseButton(e.button), 0, 0, 0);
			};
			const onWheel = (e: WheelEvent): void => {
				pushSabEvent(sab, 4, e.deltaY > 0 ? -120 : 120, 0, 0, 0);
			};

			canvas.addEventListener('click', onCanvasClick);
			canvas.addEventListener('contextmenu', onContextMenu);
			canvas.addEventListener('keydown', onKeyDown);
			canvas.addEventListener('keyup', onKeyUp);
			canvas.addEventListener('mousemove', onMouseMove);
			canvas.addEventListener('mousedown', onMouseDown);
			canvas.addEventListener('mouseup', onMouseUp);
			canvas.addEventListener('wheel', onWheel, { passive: true });
			document.addEventListener('pointerlockchange', onPointerLockChange);

			const resizeObserver = new ResizeObserver((entries) => {
				for (const entry of entries) {
					const w = Math.max(1, Math.floor(entry.contentRect.width));
					const h = Math.max(1, Math.floor(entry.contentRect.height));
					if (sab) {
						Atomics.store(sab, 1, w);
						Atomics.store(sab, 2, h);
					}
					if (isMinecraft && !hasRenderedFrame) {
						canvas.width = w;
						canvas.height = h;
						paintMinecraftMojangSplash();
					}
				}
			});
			resizeObserver.observe(win.content);

			const bootMsg: JavaWorkerBootMsg = {
				type: 'boot',
				...bootConfig,
				width: canvas.width,
				height: canvas.height,
				sharedInput: sharedBuf,
				netShared: netHost?.sab ?? null,
				audioSampleRate: audioOut?.sampleRate ?? 0,
			};
			// Mojang's sound assets, downloaded for the player while the JVM boots (src/dom/mcAssets.ts)
			const assets: Promise<AssetSet | null> = isMinecraft
				? loadMinecraftAssets((done, total) => {
						if (!hasRenderedFrame && done % 50 === 0) overlay.textContent = `Downloading game sounds (${done} / ${total})...`;
					}).catch((err) => {
						console.warn('[vibeDOS JVM] game assets unavailable:', err);
						return null;
					})
				: Promise.resolve(null);
			const sendAssets = async (target: Worker): Promise<void> => {
				const set = await assets;
				if (!set || disposed || target !== worker) return;
				// copies: the same bytes go to the TS JVM again if the Rust JVM falls back
				const eager = [...set.eager].map(([hash, bytes]) => ({ hash, bytes: bytes.slice() }));
				target.postMessage(
					{ type: 'assets', indexId: set.indexId, index: set.index.slice(), objects: set.objects, eager },
					eager.map((e) => e.bytes.buffer)
				);
			};
			// a guest read of a lazily registered object (music): fetch it and hand it over through the
			// worker's shared buffer, [0] state (1 done, 2 failed), [1] length, bytes from offset 8
			const answerAssetRequest = async (req: AssetRequestMsg): Promise<void> => {
				const ctl = new Int32Array(req.sab, 0, 2);
				try {
					const bytes = await fetchMinecraftObject(req.hash);
					if (bytes.length > req.sab.byteLength - 8) throw new Error('object larger than the transfer buffer');
					new Uint8Array(req.sab, 8, bytes.length).set(bytes);
					Atomics.store(ctl, 1, bytes.length);
					Atomics.store(ctl, 0, 1);
				} catch (err) {
					console.warn('[vibeDOS JVM] asset request failed:', err);
					Atomics.store(ctl, 0, 2);
				}
				Atomics.notify(ctl, 0);
			};
			const spawn = (): void => {
				worker =
					engine === 'rust'
						? new Worker(new URL('../nt/java/rustJavaWorker.ts', import.meta.url), { type: 'module' })
						: new Worker(new URL('../nt/java/javaWorker.ts', import.meta.url), { type: 'module' });
				worker.onmessage = onWorkerMessage;
				worker.onerror = onWorkerError;
				worker.postMessage(bootMsg);
				void sendAssets(worker);
			};
			const fallBackToTs = (why: string): void => {
				if (disposed) return;
				console.warn(`[vibeDOS JVM] Rust JVM failed (${why}); starting the TS JVM`);
				worker.terminate();
				engine = 'ts';
				stats.engine = 'ts';
				stats.fallback = why;
				stats.startedAt = performance.now();
				spawn();
			};
			spawn();

			return () => {
				disposed = true;
				if (sab) Atomics.store(sab, 0, 1);
				if (document.pointerLockElement === canvas) {
					document.exitPointerLock?.();
				}
				worker.terminate();
				audioOut?.close();
				win.content.removeEventListener('pointerdown', resumeAudio, true);
				win.content.removeEventListener('keydown', resumeAudio, true);
				netHost?.dispose();
				resizeObserver.disconnect();
				canvas.removeEventListener('click', onCanvasClick);
				canvas.removeEventListener('contextmenu', onContextMenu);
				canvas.removeEventListener('keydown', onKeyDown);
				canvas.removeEventListener('keyup', onKeyUp);
				canvas.removeEventListener('mousemove', onMouseMove);
				canvas.removeEventListener('mousedown', onMouseDown);
				canvas.removeEventListener('mouseup', onMouseUp);
				canvas.removeEventListener('wheel', onWheel);
				document.removeEventListener('pointerlockchange', onPointerLockChange);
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
		{
			mode: 'jar',
			jarUrl,
			mainClass,
			args: [...args],
		}
	);
}

export function openMinecraft1122(
	api: DesktopAPI,
	extraArgs: readonly string[] = [],
	launch?: MinecraftLaunchProfile,
	netOptions: JavaNetOptions = {}
): DesktopWindow {
	return createJavaWindow(
		api,
		'Minecraft 1.12.2',
		MINECRAFT_1122_ICON,
		{
			mode: 'minecraft',
			extraArgs: [...extraArgs],
			launch,
		},
		netOptions
	);
}
