// Messages and the shared input ring between src/dom/javaRunner.ts and the JVM workers (the TS
// JVM in javaWorker.ts and the Rust JVM in rustJavaWorker.ts), in a module of its own so a
// worker can import them without pulling in the other JVM.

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

// Mojang's assets for the guest's .minecraft\assets (src/dom/mcAssets.ts): the index, every
// object by size, and the bytes of the small ones; the rest arrive through assetRequest
export interface JavaWorkerAssetsMsg {
	type: 'assets';
	indexId: string;
	index: Uint8Array;
	objects: Array<{ name: string; hash: string; size: number }>;
	eager: Array<{ hash: string; bytes: Uint8Array }>;
}

export const GUEST_ASSETS_DIR = 'C:\\Users\\Player\\.minecraft\\assets';
export const guestObjectPath = (hash: string): string => `${GUEST_ASSETS_DIR}\\objects\\${hash.slice(0, 2)}\\${hash}`;

// resolves with the assets message, or null after timeoutMs (the game then runs without sound)
export function waitForAssets(timeoutMs: number): Promise<JavaWorkerAssetsMsg | null> {
	return new Promise((resolve) => {
		const timer = setTimeout(() => {
			self.removeEventListener('message', onMsg);
			resolve(null);
		}, timeoutMs);
		const onMsg = (ev: MessageEvent): void => {
			if (ev.data?.type !== 'assets') return;
			clearTimeout(timer);
			self.removeEventListener('message', onMsg);
			resolve(ev.data as JavaWorkerAssetsMsg);
		};
		self.addEventListener('message', onMsg);
	});
}
