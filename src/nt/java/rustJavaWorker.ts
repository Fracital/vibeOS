// Web Worker running Minecraft 1.12.2 (and plain jars) on the Rust JVM, rust/crates/vibe-jvm built
// for wasm32 (bindings in ./vibeJvmWasm). It speaks the same protocol as the TS JVM's worker
// (javaWorkerProtocol.ts), so src/dom/javaRunner.ts can start either one and fall back to the TS
// JVM when this one fails before its first frame. Frames go out as ImageBitmaps from the
// OffscreenCanvas on every Display.update, input arrives through the shared ring, and the mixed
// OpenAL / javax.sound output goes to the main thread's AudioWorklet.

import init, { JavaVm, lwjglKey } from './vibeJvmWasm/vibe_jvm.js';
import { RustGl } from './rustGl';
import {
	SAB_EVENT_STRIDE,
	SAB_HEADER_INTS,
	SAB_KEY_CODES,
	SAB_RING_CAPACITY,
	GUEST_ASSETS_DIR,
	guestObjectPath,
	waitForAssets,
	type JavaWorkerBootMsg,
} from './javaWorkerProtocol';

// the largest 1.12 asset object (music/game/end/end.ogg) is 9.9 MB
const ASSET_TRANSFER_BYTES = 16 * 1024 * 1024;

const JAVA8_RT_JAR_URL = 'https://pages.eli.gift/vibedos/java8/lib/rt.jar';
const MINECRAFT_1122_MANIFEST_URL = 'https://pages.eli.gift/vibedos/minecraft/1.12.2/manifest.json';
const MINECRAFT_1122_JAR_URL = 'https://pages.eli.gift/vibedos/minecraft/1.12.2/1.12.2.jar';
const MINECRAFT_1122_LIBS_BASE = 'https://pages.eli.gift/vibedos/minecraft/1.12.2/libs/';
const GUEST_MC_DIR = 'C:\\Users\\Player\\.minecraft';

type Artifact = string | { url?: string; filename?: string; name?: string };

interface MinecraftManifest {
	mainClass?: string;
	clientJar?: Artifact;
	rtJar?: Artifact;
	libraries?: Artifact[];
}

const workerScope = self as unknown as Worker;

function post(msg: Record<string, unknown>, transfer: Transferable[] = []): void {
	workerScope.postMessage({ engine: 'rust', ...msg }, transfer);
}

function artifactUrl(entry: Artifact | undefined, fallback: string, base = ''): string {
	if (!entry) return fallback;
	const raw = typeof entry === 'string' ? entry : (entry.url ?? entry.filename ?? '');
	if (!raw) return fallback;
	if (/^(https?:)?\//.test(raw)) return raw;
	return base + raw;
}

function artifactName(entry: Artifact, fallback: string): string {
	if (typeof entry === 'string') return entry.split('/').pop() || fallback;
	return entry.filename ?? entry.name ?? entry.url?.split('/').pop() ?? fallback;
}

async function fetchBytes(url: string): Promise<Uint8Array> {
	const res = await fetch(url, { mode: 'cors' });
	if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
	return new Uint8Array(await res.arrayBuffer());
}

// SAB key index -> LWJGL key code, computed once from the Rust table
let keyTable: Int32Array | null = null;

function drainInput(sab: Int32Array | null): Int32Array | null {
	if (!sab) return null;
	keyTable ??= Int32Array.from(SAB_KEY_CODES, (code) => lwjglKey(code));
	const out: number[] = [];
	if (Atomics.load(sab, 0) !== 0) out.push(6, 0, 0, 0, 0);
	const rw = Atomics.exchange(sab, 1, 0);
	const rh = Atomics.exchange(sab, 2, 0);
	if (rw > 0 && rh > 0) out.push(5, rw, rh, 0, 0);
	let r = Atomics.load(sab, 4);
	const w = Atomics.load(sab, 3);
	while (r !== w) {
		const slot = SAB_HEADER_INTS + (r % SAB_RING_CAPACITY) * SAB_EVENT_STRIDE;
		const kind = sab[slot];
		if (kind === 1) out.push(1, keyTable[sab[slot + 1]] ?? 0, sab[slot + 2], sab[slot + 3], 0);
		else out.push(kind, sab[slot + 1], sab[slot + 2], sab[slot + 3], sab[slot + 4]);
		r = (r + 1) & 0x7fffffff;
	}
	Atomics.store(sab, 4, r);
	return out.length > 0 ? Int32Array.from(out) : null;
}

self.onmessage = async (ev: MessageEvent<JavaWorkerBootMsg>) => {
	const msg = ev.data;
	if (!msg || msg.type !== 'boot') return;
	const sab = msg.sharedInput ? new Int32Array(msg.sharedInput) : null;
	const width = Math.max(1, msg.width || 854);
	const height = Math.max(1, msg.height || 480);
	const t0 = performance.now();
	let frames = 0;
	// listen from the start: the runner sends the assets as soon as they are downloaded
	const assetsReady = msg.mode === 'minecraft' ? waitForAssets(180000) : Promise.resolve(null);
	try {
		post({ type: 'status', text: 'Loading the Rust JVM...' });
		await init({ module_or_path: new URL('./vibeJvmWasm/vibe_jvm_bg.wasm', import.meta.url) });
		const offscreen = new OffscreenCanvas(width, height);
		const gl = new RustGl(offscreen);
		const vm = new JavaVm();
		vm.setLog((text: string, isErr: boolean) => (isErr ? console.warn : console.debug)('[Rust JVM]', text));

		let mainClass: string;
		let args: string[];
		if (msg.mode === 'jar') {
			post({ type: 'status', text: 'Downloading Java 8 runtime & JAR...' });
			const [rt, jar] = await Promise.all([fetchBytes(JAVA8_RT_JAR_URL).catch(() => null), fetchBytes(msg.jarUrl ?? '')]);
			if (rt) vm.addJar(rt, 'rt.jar');
			vm.addJar(jar, msg.jarUrl?.split('/').pop() ?? 'app.jar');
			if (!msg.mainClass) throw new Error('the Rust JVM needs an explicit main class for a jar');
			mainClass = msg.mainClass;
			args = msg.args ?? [];
		} else {
			post({ type: 'status', text: 'Fetching Minecraft 1.12.2 manifest...' });
			let manifest: MinecraftManifest = {};
			try {
				const res = await fetch(MINECRAFT_1122_MANIFEST_URL, { mode: 'cors' });
				if (res.ok) manifest = (await res.json()) as MinecraftManifest;
			} catch {
				// hosted jar URLs below
			}
			post({ type: 'status', text: 'Downloading rt.jar, Minecraft 1.12.2.jar & libraries...' });
			const libs = manifest.libraries ?? [];
			const [rt, client, ...libBytes] = await Promise.all([
				fetchBytes(artifactUrl(manifest.rtJar, JAVA8_RT_JAR_URL)),
				fetchBytes(artifactUrl(manifest.clientJar, MINECRAFT_1122_JAR_URL)),
				...libs.map((l) => fetchBytes(artifactUrl(l, '', MINECRAFT_1122_LIBS_BASE)).catch(() => null)),
			]);
			vm.addJar(rt, 'rt.jar');
			vm.addJar(client, '1.12.2.jar');
			libBytes.forEach((b, i) => {
				if (b) vm.addJar(b, artifactName(libs[i], `lib-${i}.jar`));
			});
			const launch = msg.launch;
			vm.setProperty('user.name', launch?.username ?? 'Player');
			for (const f of launch?.files ?? []) vm.addFile(`${GUEST_MC_DIR}\\${f.name.replace(/\//g, '\\')}`, f.data);
			post({ type: 'status', text: 'Waiting for the game sounds...' });
			const assets = await assetsReady;
			if (assets) {
				vm.addFile(`${GUEST_ASSETS_DIR}\\indexes\\${assets.indexId}.json`, assets.index);
				const have = new Set<string>();
				for (const e of assets.eager) {
					vm.addFile(guestObjectPath(e.hash), e.bytes);
					have.add(e.hash);
				}
				const byPath = new Map<string, string>();
				for (const o of assets.objects) {
					if (have.has(o.hash)) continue;
					const path = guestObjectPath(o.hash);
					vm.addLazyFile(path, o.size);
					byPath.set(path, o.hash);
				}
				// music and records: block this worker until the runner has fetched the object
				const sab = new SharedArrayBuffer(ASSET_TRANSFER_BYTES + 8);
				const ctl = new Int32Array(sab, 0, 2);
				vm.setFileProvider((path: string) => {
					const hash = byPath.get(path);
					if (!hash) return undefined;
					Atomics.store(ctl, 0, 0);
					post({ type: 'assetRequest', hash, sab });
					if (Atomics.wait(ctl, 0, 0, 120000) === 'timed-out' || Atomics.load(ctl, 0) !== 1) return undefined;
					return new Uint8Array(sab, 8, Atomics.load(ctl, 1)).slice();
				});
			}
			mainClass = manifest.mainClass ?? 'net.minecraft.client.main.Main';
			args = [
				'--username', launch?.username ?? 'Player',
				'--version', '1.12.2',
				'--gameDir', GUEST_MC_DIR,
				'--assetsDir', `${GUEST_MC_DIR}\\assets`,
				'--assetIndex', '1.12',
				'--uuid', launch?.uuid ?? '00000000-0000-0000-0000-000000000000',
				'--accessToken', launch?.accessToken ?? 'offline',
				'--userType', launch?.userType === 'msa' ? 'mojang' : 'legacy',
				'--width', String(width),
				'--height', String(height),
				...(msg.extraArgs ?? []),
			];
		}

		vm.attachLwjgl(gl, width, height, (frameCount: number, drawCalls: number, vertices: number) => {
			const input = drainInput(sab);
			gl.flush();
			frames = frameCount;
			const bitmap = offscreen.transferToImageBitmap();
			post({ type: 'frame', bitmap, frameCount, drawCalls, vertices, ms: performance.now() - t0 }, [bitmap]);
			return input;
		});
		if (msg.audioSampleRate && msg.audioSampleRate > 0) {
			vm.setAudioSink(msg.audioSampleRate, (samples: Float32Array) => post({ type: 'audio', samples }, [samples.buffer]));
		}
		post({ type: 'status', text: `Starting ${mainClass} on the Rust JVM...` });
		vm.runMain(mainClass, args);
		post({ type: 'exit' });
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		if (message.startsWith('System.exit(')) {
			post({ type: 'exit' });
			return;
		}
		console.error('[Rust JVM] failed:', err);
		// frames tells the runner whether the TS JVM may still take over
		post({ type: 'error', message, frames });
	}
};
