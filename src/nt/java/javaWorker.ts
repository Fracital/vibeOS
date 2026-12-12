// Dedicated Web Worker running vibeDOS Java 8 JVM + LWJGL2 WebGL2 OffscreenCanvas.
// Streams rendered ImageBitmaps back to the main thread on every Display.update() so the
// browser UI thread never blocks and every WebGL2 frame composites immediately.

import { JarClassPath } from './jarLoader';
import { JavaVm } from './jvm';
import { JavaNetClient, registerJavaNetNatives } from './javaNet';
import type { JavaVm as JavaVmType, JObject } from './jvm';
import { importJvmSnapshot } from './jvmSnapshot';
import { LwjglBridge } from './lwjglBridge';

const JAVA8_RT_JAR_URL = 'https://pages.eli.gift/vibedos/java8/lib/rt.jar';
const MINECRAFT_1122_MANIFEST_URL = 'https://pages.eli.gift/vibedos/minecraft/1.12.2/manifest.json';
const MINECRAFT_1122_JAR_URL = 'https://pages.eli.gift/vibedos/minecraft/1.12.2/1.12.2.jar';
const MINECRAFT_1122_LIBS_BASE = 'https://pages.eli.gift/vibedos/minecraft/1.12.2/libs/';
const MINECRAFT_1122_SNAPSHOT_URL = 'https://pages.eli.gift/vibedos/minecraft/1.12.2/mc-1122-menu.jvmsnap.gz';

interface ManifestArtifact {
	url?: string;
	filename?: string;
	name?: string;
}

interface MinecraftManifest {
	mainClass?: string;
	clientJar?: string | ManifestArtifact;
	rtJar?: string | ManifestArtifact;
	libraries?: Array<string | ManifestArtifact>;
}

export interface JavaWorkerBootMsg {
	type: 'boot';
	mode: 'minecraft' | 'jar';
	width: number;
	height: number;
	jarUrl?: string;
	mainClass?: string;
	args?: string[];
	extraArgs?: string[];
	sharedInput?: SharedArrayBuffer | null;
	// TCP over the Wisp relay (src/nt/java/javaNet.ts); without it the guest has no network
	netShared?: SharedArrayBuffer | null;
	// what the launcher (src/dom/mcLauncher.ts) chose; the plain app entry sends none of these
	launch?: MinecraftLaunchProfile;
	// the main thread's AudioContext rate; 0 when it has none, and the mixer then only keeps time
	audioSampleRate?: number;
}

export interface MinecraftLaunchProfile {
	username: string;
	uuid: string;
	accessToken: string;
	userType: string;
	server?: { host: string; port: number } | null;
	// files placed under the guest's .minecraft before the game reads them (servers.dat)
	files?: Array<{ name: string; data: Uint8Array }>;
}

const GUEST_MC_DIR = 'C:\\Users\\Player\\.minecraft';

// the menu snapshot was taken as "Player"; swap the 1.12.2 client's Session (bib.af, class bii)
// so the chosen name and token reach the server, then open Direct Connect's screen (bkr) when a
// server was picked
function applyLaunchProfile(vm: JavaVmType, mc: JObject, launch: MinecraftLaunchProfile): void {
	if (mc.cls.name !== 'bib') return;
	const session = vm.createObject('bii');
	vm.invokeSpecial('bii', '<init>', '(Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;)V', [
		session,
		vm.createString(launch.username),
		vm.createString(launch.uuid.replace(/-/g, '')),
		vm.createString(launch.accessToken),
		vm.createString(launch.userType === 'msa' ? 'mojang' : 'legacy'),
	]);
	mc.fields.set('af:Lbii;', session);
	if (launch.server) {
		const screen = vm.createObject('bkr');
		vm.invokeSpecial('bkr', '<init>', '(Lblk;Lbib;Ljava/lang/String;I)V', [
			screen,
			(mc.fields.get('m:Lblk;') as JObject | null | undefined) ?? null,
			mc,
			vm.createString(launch.server.host),
			launch.server.port,
		]);
		vm.invokeVirtual('bib', 'a', '(Lblk;)V', [mc, screen]);
	}
}

// a JVM snapshot carries neither cooperative threads nor OpenAL state, so a restored paulscode
// SoundSystem is dead; start the 1.12.2 SoundManager (bib.aL is the SoundHandler cho, its f the
// SoundManager chm, g its loaded flag) again from scratch
function restartSoundEngine(vm: JavaVmType, mc: JObject): void {
	if (mc.cls.name !== 'bib') return;
	const handler = mc.fields.get('aL:Lcho;') as JObject | null | undefined;
	const manager = handler?.fields.get('f:Lchm;') as JObject | null | undefined;
	if (!manager) return;
	for (const key of ['i:Ljava/util/Map;', 'm:Ljava/util/Map;', 'n:Ljava/util/Map;', 'l:Ljava/util/List;', 'k:Lcom/google/common/collect/Multimap;']) {
		const coll = manager.fields.get(key) as JObject | null | undefined;
		if (coll) vm.invokeVirtual(coll.cls.name, 'clear', '()V', [coll]);
	}
	manager.fields.set('g:Z', 0);
	vm.invokeVirtual('chm', 'i', '()V', [manager]);
}

// after main() returns, keep the mixer running until queued sound has played out
function drainAudioThenExit(bridge: LwjglBridge, workerScope: Worker): void {
	const timer = setInterval(() => {
		bridge.audio.pump(true);
		if (bridge.audio.audible()) return;
		clearInterval(timer);
		workerScope.postMessage({ type: 'exit' });
	}, 20);
}

function seedGuestFiles(vm: JavaVmType, launch: MinecraftLaunchProfile | undefined): void {
	for (const file of launch?.files ?? []) {
		vm.virtualFiles.set(`${GUEST_MC_DIR}\\${file.name.replace(/\//g, '\\')}`, file.data);
	}
}

function attachNet(vm: JavaVmType, msg: JavaWorkerBootMsg, workerScope: Worker): void {
	if (!msg.netShared) return;
	const net = new JavaNetClient(msg.netShared, (m, transfer) => workerScope.postMessage(m, transfer ?? []));
	registerJavaNetNatives(vm, net, (t) => console.debug(t));
}

// SharedArrayBuffer ring buffer layout (Int32Array):
// [0] = closeRequested (0/1)
// [1] = resizeWidth (0 = none)
// [2] = resizeHeight (0 = none)
// [3] = writeIdx
// [4] = readIdx
// [8..] = event records of 5 int32s each: [kind, a, b, c, d]
//   kind 1 = key (a=domCodeIndex, b=state 0/1, c=charCode, d=0)
//   kind 2 = mouseMove (a=x, b=y, c=dx, d=dy)
//   kind 3 = mouseButton (a=button, b=state 0/1, c=0, d=0)
//   kind 4 = mouseWheel (a=delta, b=0, c=0, d=0)
export const SAB_HEADER_INTS = 8;
export const SAB_EVENT_STRIDE = 5;
export const SAB_RING_CAPACITY = 256;
export const SAB_BYTE_LENGTH = (SAB_HEADER_INTS + SAB_RING_CAPACITY * SAB_EVENT_STRIDE) * 4;

export const SAB_KEY_CODES: readonly string[] = [
	'Escape', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0',
	'Minus', 'Equal', 'Backspace', 'Tab',
	'KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY', 'KeyU', 'KeyI', 'KeyO', 'KeyP', 'BracketLeft', 'BracketRight', 'Enter',
	'ControlLeft', 'KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL', 'Semicolon', 'Quote', 'Backquote',
	'ShiftLeft', 'Backslash', 'KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'KeyN', 'KeyM', 'Comma', 'Period', 'Slash', 'ShiftRight',
	'AltLeft', 'Space', 'CapsLock',
	'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12',
	'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Delete',
];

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
	if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
	return new Uint8Array(await res.arrayBuffer());
}

async function gunzipBytes(compressed: Uint8Array): Promise<Uint8Array> {
	if (typeof DecompressionStream !== 'undefined') {
		const copy = new Uint8Array(compressed.byteLength);
		copy.set(compressed);
		const ds = new DecompressionStream('gzip');
		const stream = new Blob([copy]).stream().pipeThrough(ds);
		return new Uint8Array(await new Response(stream).arrayBuffer());
	}
	throw new Error('DecompressionStream unavailable');
}

function postStatus(text: string): void {
	(self as unknown as Worker).postMessage({ type: 'status', text });
}

function drainSharedInput(sab: Int32Array | null, bridge: LwjglBridge, offscreen: OffscreenCanvas): void {
	if (!sab) return;
	if (Atomics.load(sab, 0) !== 0) {
		bridge.closeRequested = true;
	}
	const rw = Atomics.exchange(sab, 1, 0);
	const rh = Atomics.exchange(sab, 2, 0);
	if (rw > 0 && rh > 0) {
		offscreen.width = rw;
		offscreen.height = rh;
		bridge.resize(rw, rh);
	}
	let r = Atomics.load(sab, 4);
	const w = Atomics.load(sab, 3);
	while (r !== w) {
		const slot = SAB_HEADER_INTS + (r % SAB_RING_CAPACITY) * SAB_EVENT_STRIDE;
		const kind = sab[slot];
		const a = sab[slot + 1];
		const b = sab[slot + 2];
		const c = sab[slot + 3];
		const d = sab[slot + 4];
		if (kind === 1) {
			const code = SAB_KEY_CODES[a] ?? '';
			if (code) bridge.pushKeyEvent(code, b !== 0, c > 0 ? String.fromCharCode(c) : '');
		} else if (kind === 2) {
			bridge.pushMouseMove(a, b, c, d);
		} else if (kind === 3) {
			bridge.pushMouseButton(a, b !== 0);
		} else if (kind === 4) {
			bridge.pushMouseWheel(a);
		}
		r = (r + 1) & 0x7fffffff;
	}
	Atomics.store(sab, 4, r);
}

self.onmessage = async (ev: MessageEvent<JavaWorkerBootMsg>) => {
	const msg = ev.data;
	if (!msg || msg.type !== 'boot') return;

	const workerScope = self as unknown as Worker;
	const sab = msg.sharedInput ? new Int32Array(msg.sharedInput) : null;
	const width = Math.max(1, msg.width || 854);
	const height = Math.max(1, msg.height || 480);

	try {
		const offscreen = new OffscreenCanvas(width, height);
		const bridge = new LwjglBridge();
		bridge.attachCanvas(offscreen);
		bridge.onTitleChange = (title) => workerScope.postMessage({ type: 'title', title });
		bridge.onGrabChange = (grabbed) => workerScope.postMessage({ type: 'grab', grabbed });
		if (msg.audioSampleRate && msg.audioSampleRate > 0) {
			bridge.audio.setOutput(msg.audioSampleRate, (samples) => workerScope.postMessage({ type: 'audio', samples }, [samples.buffer]));
		}
		bridge.onFrame = () => {
			drainSharedInput(sab, bridge, offscreen);
			bridge.gl?.flush();
			const bitmap = offscreen.transferToImageBitmap();
			workerScope.postMessage(
				{
					type: 'frame',
					bitmap,
					frameCount: bridge.frameCount,
					drawCalls: bridge.drawCalls,
					vertices: bridge.verticesSubmitted,
				},
				[bitmap]
			);
		};

		const cp = new JarClassPath();

		if (msg.mode === 'jar') {
			postStatus('Downloading Java 8 runtime & JAR...');
			try {
				const rtBytes = await fetchBytes(JAVA8_RT_JAR_URL);
				cp.addJar(rtBytes, 'rt.jar');
			} catch {
				// Continue with built-in JDK 8 core intrinsics.
			}
			const jarUrl = msg.jarUrl ?? '';
			const jarBytes = await fetchBytes(jarUrl);
			const jar = cp.addJar(jarBytes, jarUrl.split('/').pop() ?? 'app.jar');
			const manifest = jar.readManifest();
			const entryClass = msg.mainClass ?? manifest['Main-Class'];
			if (!entryClass) {
				throw new Error('No mainClass specified and no Main-Class in META-INF/MANIFEST.MF');
			}

			postStatus(`Launching ${entryClass}...`);
			const vm = new JavaVm(cp, {
				jitThreshold: 12,
				maxInstructions: Number.MAX_SAFE_INTEGER,
				stdout: (t) => console.debug('[vibeDOS JVM]', t),
				stderr: (t) => console.warn('[vibeDOS JVM]', t),
			});
			vm.attachLwjgl(bridge);
			attachNet(vm, msg, workerScope);
			try {
				vm.runMain(entryClass, msg.args ?? []);
			} catch (err) {
				if (!(err instanceof Error && err.message === 'System.exit(0)')) throw err;
			}
			drainAudioThenExit(bridge, workerScope);
			return;
		}

		// Minecraft 1.12.2 mode
		postStatus('Fetching Minecraft 1.12.2 manifest...');
		let manifest: MinecraftManifest = {};
		try {
			const res = await fetch(MINECRAFT_1122_MANIFEST_URL, { mode: 'cors' });
			if (res.ok) manifest = (await res.json()) as MinecraftManifest;
		} catch {
			// Fall back to direct hosted JAR URLs.
		}

		const rtUrl = resolveArtifactUrl(manifest.rtJar, JAVA8_RT_JAR_URL);
		const clientUrl = resolveArtifactUrl(manifest.clientJar, MINECRAFT_1122_JAR_URL);
		const launch = msg.launch;
		const useSnapshot = !(msg.extraArgs && msg.extraArgs.length > 0);

		postStatus('Downloading rt.jar, Minecraft 1.12.2.jar & boot snapshot...');
		const [rtBytes, clientBytes, snapGzBytes] = await Promise.all([
			fetchBytes(rtUrl).catch(() => null),
			fetchBytes(clientUrl),
			useSnapshot ? fetchBytes(MINECRAFT_1122_SNAPSHOT_URL).catch(() => null) : Promise.resolve(null),
		]);
		if (rtBytes) cp.addJar(rtBytes, 'rt.jar');
		cp.addJar(clientBytes, '1.12.2.jar');

		if (Array.isArray(manifest.libraries) && manifest.libraries.length > 0) {
			postStatus(`Downloading ${manifest.libraries.length} libraries...`);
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

		postStatus('Booting Minecraft 1.12.2 JVM...');
		const vm = new JavaVm(cp, {
			jitThreshold: 8,
			maxInstructions: Number.MAX_SAFE_INTEGER,
			stdout: (t) => console.debug('[Minecraft]', t),
			stderr: (t) => console.warn('[Minecraft]', t),
			systemProperties: {
				'user.name': launch?.username ?? 'Player',
				'org.lwjgl.opengl.Display.allowSoftwareOpenGL': 'false',
			},
		});
		vm.attachLwjgl(bridge);
		attachNet(vm, msg, workerScope);
		seedGuestFiles(vm, launch);

		if (snapGzBytes) {
			try {
				const rawSnap = await gunzipBytes(snapGzBytes);
				const restored = importJvmSnapshot(vm, bridge, rawSnap);
				if (width !== bridge.width || height !== bridge.height) {
					offscreen.width = width;
					offscreen.height = height;
					bridge.resize(width, height);
				}
				// the snapshot's client thread (bib.aR) is not the object Thread.currentThread() returns
				// after restore, so every packet handler would think it runs off-thread and requeue
				// itself forever (multiplayer stuck at "Logging in...")
				if (restored.rootObj.cls.name === 'bib') {
					restored.rootObj.fields.set(
						'aR:Ljava/lang/Thread;',
						vm.invokeStatic('java/lang/Thread', 'currentThread', '()Ljava/lang/Thread;', [])
					);
				}
				if (launch) applyLaunchProfile(vm, restored.rootObj, launch);
				try {
					restartSoundEngine(vm, restored.rootObj);
				} catch (soundErr) {
					console.warn('[Minecraft] Sound engine restart failed:', soundErr);
				}
				while (!bridge.closeRequested) {
					vm.invokeSpecial(restored.runLoopClass, restored.runLoopMethod, restored.runLoopDesc, [restored.rootObj]);
					const running = restored.rootObj.fields.get('D:Z');
					if (running === 0) break;
				}
				return;
			} catch (snapErr) {
				console.warn('[Minecraft] Snapshot restore failed, falling back to cold boot:', snapErr);
			}
		}

		const mainClass = manifest.mainClass ?? 'net.minecraft.client.main.Main';
		const launchArgs = [
			'--username', launch?.username ?? 'Player',
			'--version', '1.12.2',
			'--gameDir', 'C:\\Users\\Player\\.minecraft',
			'--assetsDir', 'C:\\Users\\Player\\.minecraft\\assets',
			'--assetIndex', '1.12',
			'--uuid', launch?.uuid ?? '00000000-0000-0000-0000-000000000000',
			'--accessToken', launch?.accessToken ?? 'offline',
			'--userType', launch?.userType === 'msa' ? 'mojang' : 'legacy',
			...(launch?.server ? ['--server', launch.server.host, '--port', String(launch.server.port)] : []),
			'--width', String(width),
			'--height', String(height),
			...(msg.extraArgs ?? []),
		];

		vm.runMain(mainClass, launchArgs);
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		if (message === 'System.exit(0)') {
			workerScope.postMessage({ type: 'exit' });
			return;
		}
		console.error('[Minecraft] Boot failed:', err);
		workerScope.postMessage({ type: 'error', message });
	}
};
