/* tslint:disable */
/* eslint-disable */
/**
 * servers.dat bytes from `[{"name","ip","icon"?,"acceptTextures"?}]`.
 */
export function writeServersDat(servers_json: string): Uint8Array;
export function readServersDat(bytes: Uint8Array): string;
export function sha1Hex(bytes: Uint8Array): string;
/**
 * Mojang's version list: `{"latest":{"release","snapshot"},"versions":[{"id","type","url","sha1","releaseTime"}]}`.
 */
export function versionManifest(host: McHost): Promise<string>;
/**
 * Installs one manifest entry into `gameDir`; resolves `{"id","files","bytes","skipped"}`.
 */
export function installVersion(host: McHost, manifest_entry_json: string, game_dir: string, os: string, jobs: number): Promise<string>;
/**
 * Ids under `gameDir/versions` with both a version file and a client jar, as a JSON array.
 */
export function installedVersions(host: McHost, game_dir: string): Promise<string>;
/**
 * `{"accounts":[{"uuid","name"}],"selected"}`.
 */
export function msAccounts(host: McHost): string;
/**
 * Saved settings with defaults filled in and bad values fixed.
 */
export function loadSettings(host: McHost): string;
/**
 * Normalizes and saves settings; returns what was saved.
 */
export function saveSettings(host: McHost, settings_json: string): string;
/**
 * `{"custom":[{"id","name","version","gameDir"?,"ramMb"?}],"selected"}`.
 */
export function loadInstallations(host: McHost): string;
export function saveInstallations(host: McHost, installations_json: string): void;
/**
 * A 64x64 PNG of the face and hat cut from a skin PNG.
 */
export function headFromSkin(png: Uint8Array): Uint8Array;
/**
 * Steve (or Alex for `slim`) out of a client jar.
 */
export function skinFromJar(jar: Uint8Array, slim: boolean): Uint8Array;
/**
 * A signed-in player's skin PNG from Mojang's profile service; resolves a Uint8Array.
 */
export function playerSkin(host: McHost, uuid: string): Promise<Uint8Array>;
/**
 * `{"host","port"}` (port null when not given), or throws with a player-readable reason.
 */
export function parseAddress(input: string): string;
/**
 * `{"mainClass","classpath","jvmArgs","gameArgs","assetIndex","javaMajor"}` for a version file.
 */
export function launchSpec(version_json: string, options_json: string): string;
export function offlineUuid(name: string): string;
export function validateUsername(name: string): void;
/**
 * Starts a device-code sign-in; resolves DeviceCode JSON with `user_code` and `verification_uri`.
 */
export function msDeviceCode(host: McHost, client_id?: string | null): Promise<string>;
/**
 * Polls until the player entered the code; resolves MsTokens JSON. Stops on `isCancelled()`.
 */
export function msWaitForSignIn(host: McHost, device_code_json: string, client_id?: string | null): Promise<string>;
/**
 * Checks the account with Xbox Live and Minecraft, stores it; resolves `{"uuid","name"}`.
 */
export function msAddAccount(host: McHost, ms_tokens_json: string): Promise<string>;
/**
 * Before Play: `{"name","uuid","access_token","user_type":"msa","xuid"?}` online, or
 * `{"offline":true,"name","uuid"}` when Minecraft is unreachable but the account owned the game.
 */
export function msPrepareLaunch(host: McHost, uuid: string, client_id?: string | null): Promise<string>;
export function msSignOut(host: McHost, uuid: string): void;

/** What the launcher backend needs from the page. */
export interface McHost {
	/** Rejects only when no answer came back (offline, relay down); 4xx and 5xx resolve. */
	fetch(method: string, url: string, headers: [string, string][], body: Uint8Array | null): Promise<{ status: number; body: Uint8Array }>;
	/** Resolves null when the file does not exist. */
	readFile(path: string): Promise<Uint8Array | null>;
	/** Creates missing parent folders. */
	writeFile(path: string, bytes: Uint8Array): Promise<void>;
	/** Resolves [] when the folder does not exist. */
	listDir(path: string): Promise<string[]>;
	storageGet(key: string): string | null;
	storageSet(key: string, value: string): void;
	storageDelete(key: string): void;
	sleep(ms: number): Promise<void>;
	progress(step: string, done: number, total: number): void;
	isCancelled(): boolean;
}



export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
  readonly memory: WebAssembly.Memory;
  readonly headFromSkin: (a: number, b: number) => [number, number, number, number];
  readonly installVersion: (a: any, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => any;
  readonly installedVersions: (a: any, b: number, c: number) => any;
  readonly launchSpec: (a: number, b: number, c: number, d: number) => [number, number, number, number];
  readonly loadInstallations: (a: any) => [number, number, number, number];
  readonly loadSettings: (a: any) => [number, number, number, number];
  readonly msAccounts: (a: any) => [number, number, number, number];
  readonly msAddAccount: (a: any, b: number, c: number) => any;
  readonly msDeviceCode: (a: any, b: number, c: number) => any;
  readonly msPrepareLaunch: (a: any, b: number, c: number, d: number, e: number) => any;
  readonly msSignOut: (a: any, b: number, c: number) => [number, number];
  readonly msWaitForSignIn: (a: any, b: number, c: number, d: number, e: number) => any;
  readonly offlineUuid: (a: number, b: number) => [number, number];
  readonly parseAddress: (a: number, b: number) => [number, number, number, number];
  readonly playerSkin: (a: any, b: number, c: number) => any;
  readonly readServersDat: (a: number, b: number) => [number, number, number, number];
  readonly saveInstallations: (a: any, b: number, c: number) => [number, number];
  readonly saveSettings: (a: any, b: number, c: number) => [number, number, number, number];
  readonly sha1Hex: (a: number, b: number) => [number, number];
  readonly skinFromJar: (a: number, b: number, c: number) => [number, number, number, number];
  readonly validateUsername: (a: number, b: number) => [number, number];
  readonly versionManifest: (a: any) => any;
  readonly writeServersDat: (a: number, b: number) => [number, number, number, number];
  readonly wasm_bindgen_2eab4b4e37a00600___convert__closures_____invoke___wasm_bindgen_2eab4b4e37a00600___JsValue_____: (a: number, b: number, c: any) => void;
  readonly wasm_bindgen_2eab4b4e37a00600___closure__destroy___dyn_core_d941ad8722425d2e___ops__function__FnMut__wasm_bindgen_2eab4b4e37a00600___JsValue____Output_______: (a: number, b: number) => void;
  readonly wasm_bindgen_2eab4b4e37a00600___convert__closures_____invoke___wasm_bindgen_2eab4b4e37a00600___JsValue__wasm_bindgen_2eab4b4e37a00600___JsValue_____: (a: number, b: number, c: any, d: any) => void;
  readonly __wbindgen_malloc: (a: number, b: number) => number;
  readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
  readonly __wbindgen_exn_store: (a: number) => void;
  readonly __externref_table_alloc: () => number;
  readonly __wbindgen_externrefs: WebAssembly.Table;
  readonly __externref_table_dealloc: (a: number) => void;
  readonly __wbindgen_free: (a: number, b: number, c: number) => void;
  readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;
/**
* Instantiates the given `module`, which can either be bytes or
* a precompiled `WebAssembly.Module`.
*
* @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
*
* @returns {InitOutput}
*/
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
* If `module_or_path` is {RequestInfo} or {URL}, makes a request and
* for everything else, calls `WebAssembly.instantiate` directly.
*
* @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
*
* @returns {Promise<InitOutput>}
*/
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
