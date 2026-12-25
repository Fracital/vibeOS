// LiberNT-inspired NT syscall layer, process table, PE loader, and unkernel runtime status.
// Implements NT file/registry/handle syscalls in TypeScript over the vibeOS VFS.
// Native x86/AMD64/ARM64 PE machine-code execution is not emulated here; that requires
// compiling a NT kernel WASM target on top of unkernel or running a guest VM.

import { NtObjectManager, DEFAULT_WINE_PREFIX } from './objectManager';
import { NtRegistry } from './registry';
import { formatPeSummary, parsePeImage, PeParseError } from './pe';
import {
	UnkernelBridge,
	UNKERNEL_DEFAULT_SDK_URL,
	UNKERNEL_DEFAULT_VERSION,
	UNKERNEL_DEFAULT_WASM_URL,
	type UnkernelBridgeStatus,
} from './unkernelBridge';
import {
	FileAttributes,
	INVALID_HANDLE_VALUE,
	NtAccessMask,
	NtFileDisposition,
	NtStatus,
	type NtDirectoryEntry,
	type NtFileDispositionValue,
	type NtFsLike,
	type NtHandle,
	type NtIoStreams,
	type NtProcessRecord,
	type NtStatusCode,
	type NtSystemInfo,
	type PeImageInfo,
	type RegValue,
	type UnkernelRuntimeInfo,
} from './types';

interface NtFileObject {
	posixPath: string;
	winPath: string;
	isDirectory: boolean;
	position: number;
}

interface NtKeyObject {
	keyPath: string;
}

// Matches public/unkernel/SOURCE when staged in this repository.
export const VENDORED_UNKERNEL_VERSION = UNKERNEL_DEFAULT_VERSION;
export const UNKERNEL_WASM_URL = UNKERNEL_DEFAULT_WASM_URL;
export const UNKERNEL_SDK_URL = UNKERNEL_DEFAULT_SDK_URL;

export function probeUnkernelRuntime(bridge?: UnkernelBridge | null): UnkernelRuntimeInfo {
	if (bridge) {
		const st = bridge.getStatus();
		if (st.state !== 'unprobed') {
			return {
				unkernelVersion: st.version,
				assetsPresentInRepo: st.wasmPresent && st.sdkPresent,
				wasmUrl: st.wasmUrl,
				sdkUrl: st.sdkUrl,
				ntKernelWasmBuilt: st.ntKernelWasmBuilt,
				mode: 'nt-compat-ts',
				detail: st.detail,
			};
		}
	}

	const g = globalThis as unknown as {
		window?: unknown;
		WebAssembly?: unknown;
	};
	const inBrowserWithWasm = typeof g.window !== 'undefined' && typeof g.WebAssembly === 'object' && g.WebAssembly !== null;

	return {
		unkernelVersion: VENDORED_UNKERNEL_VERSION,
		assetsPresentInRepo: inBrowserWithWasm,
		wasmUrl: UNKERNEL_WASM_URL,
		sdkUrl: UNKERNEL_SDK_URL,
		ntKernelWasmBuilt: false,
		mode: 'nt-compat-ts',
		detail: inBrowserWithWasm
			? `unkernel ${VENDORED_UNKERNEL_VERSION} Linux WASM runtime staged at /unkernel/; LiberNT NTOSKRNL WASM binary not yet built (running TS NT compatibility layer)`
			: `headless/Node environment; running TS NT compatibility layer (unkernel ${VENDORED_UNKERNEL_VERSION} Linux WASM runtime is browser-only)`,
	};
}

export class NtKernel {
	readonly fs: NtFsLike;
	readonly objectManager: NtObjectManager;
	readonly registry: NtRegistry;
	private readonly processes = new Map<number, NtProcessRecord>();
	private unkernelBridge: UnkernelBridge | null = null;
	private nextPid = 1200;
	private initialized = false;

	constructor(fs: NtFsLike, prefix = DEFAULT_WINE_PREFIX) {
		this.fs = fs;
		this.objectManager = new NtObjectManager(prefix);
		this.registry = new NtRegistry(this.objectManager.prefix);
		this.seedSystemProcesses();
	}

	attachUnkernelBridge(bridge: UnkernelBridge | null): void {
		this.unkernelBridge = bridge;
	}

	getUnkernelBridge(): UnkernelBridge | null {
		return this.unkernelBridge;
	}

	getUnkernelStatus(): UnkernelBridgeStatus {
		if (this.unkernelBridge) {
			return this.unkernelBridge.getStatus();
		}
		return new UnkernelBridge().getStatus();
	}

	private seedSystemProcesses(): void {
		const now = Date.now();
		const base: Array<Omit<NtProcessRecord, 'startedAt' | 'exitCode'>> = [
			{ pid: 4, parentPid: 0, imageName: 'System', commandLine: 'ntoskrnl.exe', sessionName: 'Services', sessionId: 0, memUsageKb: 148 },
			{ pid: 260, parentPid: 4, imageName: 'smss.exe', commandLine: '\\SystemRoot\\System32\\smss.exe', sessionName: 'Services', sessionId: 0, memUsageKb: 1024 },
			{ pid: 340, parentPid: 260, imageName: 'csrss.exe', commandLine: 'C:\\Windows\\System32\\csrss.exe', sessionName: 'Console', sessionId: 1, memUsageKb: 4280 },
			{ pid: 412, parentPid: 260, imageName: 'wininit.exe', commandLine: 'C:\\Windows\\System32\\wininit.exe', sessionName: 'Services', sessionId: 0, memUsageKb: 3820 },
			{ pid: 488, parentPid: 412, imageName: 'services.exe', commandLine: 'C:\\Windows\\System32\\services.exe', sessionName: 'Services', sessionId: 0, memUsageKb: 7640 },
			{ pid: 1024, parentPid: 340, imageName: 'explorer.exe', commandLine: 'C:\\Windows\\explorer.exe', sessionName: 'Console', sessionId: 1, memUsageKb: 24576 },
		];
		for (const p of base) {
			this.processes.set(p.pid, { ...p, exitCode: null, startedAt: now });
		}
	}

	async init(): Promise<void> {
		if (this.initialized) return;
		await this.objectManager.bootstrapPrefix(this.fs);
		await this.registry.load(this.fs);
		await this.registry.save(this.fs);
		this.initialized = true;
	}

	spawnProcessRecord(imageName: string, commandLine: string, parentPid = 1024): NtProcessRecord {
		const pid = this.nextPid;
		this.nextPid += 4;
		const rec: NtProcessRecord = {
			pid,
			parentPid,
			imageName,
			commandLine,
			sessionName: 'Console',
			sessionId: 1,
			memUsageKb: 6144,
			exitCode: null,
			startedAt: Date.now(),
		};
		this.processes.set(pid, rec);
		return rec;
	}

	listProcesses(): NtProcessRecord[] {
		return [...this.processes.values()]
			.filter((p) => p.exitCode === null)
			.sort((a, b) => a.pid - b.pid);
	}

	// Resolve a POSIX path case-insensitively segment by segment (Windows semantics).
	// Only called when an exact-case lookup misses so exact-case hits pay zero overhead.
	private async resolveCaseInsensitivePath(posixPath: string): Promise<string> {
		const parts = posixPath.split('/').filter(Boolean);
		if (parts.length === 0) return '/';
		let current = '';
		for (let i = 0; i < parts.length; i++) {
			const seg = parts[i];
			const direct = `${current}/${seg}`;
			if (await this.fs.exists(direct)) {
				current = direct;
				continue;
			}
			const dirToScan = current || '/';
			try {
				const entries = await this.fs.readdir(dirToScan);
				const segLower = seg.toLowerCase();
				const match = entries.find((e) => e.toLowerCase() === segLower);
				if (match) {
					current = `${current}/${match}`;
					continue;
				}
			} catch {
				// Directory does not exist or cannot be read
			}
			// No match for this segment; append remaining segments as-is
			return `${current}/${parts.slice(i).join('/')}`;
		}
		return current || '/';
	}

	async NtCreateFile(
		winOrNtPath: string,
		accessMask: number = NtAccessMask.GENERIC_READ,
		disposition: NtFileDispositionValue = NtFileDisposition.FILE_OPEN,
		isDirectory = false,
		cwdPosix?: string,
	): Promise<{ status: NtStatusCode; handle: NtHandle }> {
		let posixPath = this.objectManager.windowsToPosix(winOrNtPath, cwdPosix);
		let exists = await this.fs.exists(posixPath);
		if (!exists) {
			const resolved = await this.resolveCaseInsensitivePath(posixPath);
			if (resolved !== posixPath && (await this.fs.exists(resolved))) {
				posixPath = resolved;
				exists = true;
			}
		}
		const winPath = this.objectManager.posixToWindows(posixPath);

		if (exists) {
			const st = await this.fs.stat(posixPath);
			if (disposition === NtFileDisposition.FILE_CREATE) {
				return { status: NtStatus.STATUS_OBJECT_NAME_COLLISION, handle: INVALID_HANDLE_VALUE };
			}
			if (isDirectory && !st.isDirectory) {
				return { status: NtStatus.STATUS_NOT_A_DIRECTORY, handle: INVALID_HANDLE_VALUE };
			}
			if (
				!isDirectory &&
				st.isDirectory &&
				(accessMask & (NtAccessMask.GENERIC_WRITE | NtAccessMask.FILE_WRITE_DATA)) !== 0
			) {
				return { status: NtStatus.STATUS_FILE_IS_A_DIRECTORY, handle: INVALID_HANDLE_VALUE };
			}
			if (
				!st.isDirectory &&
				(disposition === NtFileDisposition.FILE_SUPERSEDE ||
					disposition === NtFileDisposition.FILE_OVERWRITE ||
					disposition === NtFileDisposition.FILE_OVERWRITE_IF)
			) {
				await this.fs.writeFileBytes(posixPath, new Uint8Array(0));
			}
			const handle = this.objectManager.handles.allocate<NtFileObject>(
				st.isDirectory ? 'Directory' : 'File',
				{ posixPath, winPath, isDirectory: st.isDirectory, position: 0 },
				accessMask,
			);
			return { status: NtStatus.STATUS_SUCCESS, handle };
		}

		if (disposition === NtFileDisposition.FILE_OPEN || disposition === NtFileDisposition.FILE_OVERWRITE) {
			return { status: NtStatus.STATUS_OBJECT_NAME_NOT_FOUND, handle: INVALID_HANDLE_VALUE };
		}

		const parentDir = posixPath.slice(0, posixPath.lastIndexOf('/')) || '/';
		if (parentDir !== '/' && !(await this.fs.exists(parentDir))) {
			return { status: NtStatus.STATUS_OBJECT_PATH_NOT_FOUND, handle: INVALID_HANDLE_VALUE };
		}

		if (isDirectory) {
			await this.fs.mkdir(posixPath, { recursive: false });
		} else {
			await this.fs.writeFileBytes(posixPath, new Uint8Array(0));
		}
		const handle = this.objectManager.handles.allocate<NtFileObject>(
			isDirectory ? 'Directory' : 'File',
			{ posixPath, winPath, isDirectory, position: 0 },
			accessMask,
		);
		return { status: NtStatus.STATUS_SUCCESS, handle };
	}

	async NtReadFile(
		handle: NtHandle,
		length?: number,
		offset?: number,
	): Promise<{ status: NtStatusCode; data: Uint8Array; bytesRead: number }> {
		const entry = this.objectManager.handles.get<NtFileObject>(handle, 'File');
		if (!entry) {
			return { status: NtStatus.STATUS_INVALID_HANDLE, data: new Uint8Array(0), bytesRead: 0 };
		}
		if (!(await this.fs.exists(entry.object.posixPath))) {
			return { status: NtStatus.STATUS_NO_SUCH_FILE, data: new Uint8Array(0), bytesRead: 0 };
		}
		const all = await this.fs.readFileBytes(entry.object.posixPath);
		const pos = offset !== undefined ? Math.max(0, offset) : entry.object.position;
		if (pos >= all.length) {
			return { status: NtStatus.STATUS_END_OF_FILE, data: new Uint8Array(0), bytesRead: 0 };
		}
		const end = length !== undefined ? Math.min(all.length, pos + Math.max(0, length)) : all.length;
		const slice = all.slice(pos, end);
		entry.object.position = end;
		return { status: NtStatus.STATUS_SUCCESS, data: slice, bytesRead: slice.length };
	}

	async NtWriteFile(
		handle: NtHandle,
		data: Uint8Array,
		offset?: number,
	): Promise<{ status: NtStatusCode; bytesWritten: number }> {
		const entry = this.objectManager.handles.get<NtFileObject>(handle, 'File');
		if (!entry) {
			return { status: NtStatus.STATUS_INVALID_HANDLE, bytesWritten: 0 };
		}
		const existing = (await this.fs.exists(entry.object.posixPath))
			? await this.fs.readFileBytes(entry.object.posixPath)
			: new Uint8Array(0);
		const pos = offset !== undefined ? Math.max(0, offset) : entry.object.position;
		const needed = Math.max(existing.length, pos + data.length);
		const next = new Uint8Array(needed);
		next.set(existing, 0);
		next.set(data, pos);
		await this.fs.writeFileBytes(entry.object.posixPath, next);
		entry.object.position = pos + data.length;
		return { status: NtStatus.STATUS_SUCCESS, bytesWritten: data.length };
	}

	NtClose(handle: NtHandle): NtStatusCode {
		return this.objectManager.handles.close(handle);
	}

	async NtQueryDirectoryFile(handle: NtHandle): Promise<{ status: NtStatusCode; entries: NtDirectoryEntry[] }> {
		const entry = this.objectManager.handles.get<NtFileObject>(handle, 'Directory');
		if (!entry) {
			return { status: NtStatus.STATUS_INVALID_HANDLE, entries: [] };
		}
		if (!(await this.fs.exists(entry.object.posixPath))) {
			return { status: NtStatus.STATUS_OBJECT_PATH_NOT_FOUND, entries: [] };
		}
		const names = await this.fs.readdir(entry.object.posixPath);
		const entries: NtDirectoryEntry[] = [];
		for (const name of names) {
			const childPath = entry.object.posixPath === '/' ? `/${name}` : `${entry.object.posixPath}/${name}`;
			try {
				const st = await this.fs.stat(childPath);
				entries.push({
					name,
					isDirectory: st.isDirectory,
					size: st.size,
					mtimeMs: st.mtimeMs,
					attributes: st.isDirectory ? FileAttributes.FILE_ATTRIBUTE_DIRECTORY : FileAttributes.FILE_ATTRIBUTE_ARCHIVE,
				});
			} catch {
				// Skip entries that cannot be stated
			}
		}
		entries.sort((a, b) => a.name.localeCompare(b.name));
		return { status: NtStatus.STATUS_SUCCESS, entries };
	}

	NtQuerySystemInformation(): { status: NtStatusCode; info: NtSystemInfo } {
		const cv = 'HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion';
		const productName = this.registry.queryString(cv, 'ProductName', 'LiberNT 11 Pro (vibeOS NT)');
		const version = this.registry.queryString(cv, 'CurrentVersion', '10.0');
		const buildNumber = this.registry.queryString(cv, 'CurrentBuild', '26100');
		const systemRoot = this.registry.queryString(cv, 'SystemRoot', 'C:\\Windows');
		const g = globalThis as unknown as { navigator?: { hardwareConcurrency?: number } };
		const processorCount =
			typeof g.navigator?.hardwareConcurrency === 'number' && g.navigator.hardwareConcurrency > 0
				? g.navigator.hardwareConcurrency
				: 4;
		return {
			status: NtStatus.STATUS_SUCCESS,
			info: {
				osName: 'LiberNT / Windows NT',
				productName,
				version,
				buildNumber,
				architecture: 'AMD64',
				processorCount,
				systemRoot,
				winePrefix: this.objectManager.prefix,
				unkernel: probeUnkernelRuntime(this.unkernelBridge),
			},
		};
	}

	NtOpenKey(keyPath: string): { status: NtStatusCode; handle: NtHandle } {
		if (!this.registry.hasKey(keyPath)) {
			return { status: NtStatus.STATUS_OBJECT_NAME_NOT_FOUND, handle: INVALID_HANDLE_VALUE };
		}
		const handle = this.objectManager.handles.allocate<NtKeyObject>(
			'Key',
			{ keyPath },
			NtAccessMask.KEY_ALL_ACCESS,
		);
		return { status: NtStatus.STATUS_SUCCESS, handle };
	}

	NtCreateKey(keyPath: string): { status: NtStatusCode; handle: NtHandle; created: boolean } {
		const res = this.registry.createKey(keyPath);
		if (!res) {
			return { status: NtStatus.STATUS_OBJECT_NAME_INVALID, handle: INVALID_HANDLE_VALUE, created: false };
		}
		const handle = this.objectManager.handles.allocate<NtKeyObject>(
			'Key',
			{ keyPath },
			NtAccessMask.KEY_ALL_ACCESS,
		);
		return { status: NtStatus.STATUS_SUCCESS, handle, created: res.created };
	}

	NtQueryValueKey(keyHandle: NtHandle, valueName: string): { status: NtStatusCode; value: RegValue | null } {
		const entry = this.objectManager.handles.get<NtKeyObject>(keyHandle, 'Key');
		if (!entry) {
			return { status: NtStatus.STATUS_INVALID_HANDLE, value: null };
		}
		const value = this.registry.queryValue(entry.object.keyPath, valueName);
		if (!value) {
			return { status: NtStatus.STATUS_OBJECT_NAME_NOT_FOUND, value: null };
		}
		return { status: NtStatus.STATUS_SUCCESS, value };
	}

	async NtSetValueKey(keyHandle: NtHandle, valueName: string, value: RegValue): Promise<NtStatusCode> {
		const entry = this.objectManager.handles.get<NtKeyObject>(keyHandle, 'Key');
		if (!entry) return NtStatus.STATUS_INVALID_HANDLE;
		const ok = this.registry.setValue(entry.object.keyPath, valueName, value);
		if (!ok) return NtStatus.STATUS_OBJECT_NAME_INVALID;
		await this.registry.save(this.fs);
		return NtStatus.STATUS_SUCCESS;
	}

	NtTerminateProcess(pid: number, exitCode: number): NtStatusCode {
		const rec = this.processes.get(pid);
		if (!rec) return NtStatus.STATUS_INVALID_PARAMETER;
		rec.exitCode = exitCode;
		return NtStatus.STATUS_SUCCESS;
	}

	/**
	 * Inspect a PE32/PE32+ image on the VFS and check its imports against the Win32 shim table.
	 * When inspectOnly is false, exits with 126 (STATUS_NOT_IMPLEMENTED) because native CPU
	 * execution of arbitrary PE machine code requires a compiled LiberNT/NTOSKRNL WASM kernel
	 * or a guest VM (vibeBox unkernel/v86).
	 */
	async executePeImage(
		posixPath: string,
		_args: string[],
		io: NtIoStreams,
		resolveImport?: (dll: string, fn: string) => boolean,
		inspectOnly = false,
	): Promise<number> {
		if (!(await this.fs.exists(posixPath))) {
			await io.error(`wine: cannot find '${posixPath}'\n`);
			return 2;
		}
		const bytes = await this.fs.readFileBytes(posixPath);
		let pe: PeImageInfo;
		try {
			pe = parsePeImage(bytes);
		} catch (err) {
			const msg = err instanceof PeParseError ? err.message : String(err);
			await io.error(`wine: invalid PE image '${posixPath}': ${msg} (STATUS_INVALID_IMAGE_FORMAT)\n`);
			return 193;
		}

		const unkernel = probeUnkernelRuntime(this.unkernelBridge);
		const winPath = this.objectManager.posixToWindows(posixPath);
		const lines: string[] = [
			`LiberNT PE Loader (${unkernel.mode})`,
			formatPeSummary(pe, winPath),
		];
		if (resolveImport && pe.imports.length > 0) {
			let resolved = 0;
			let total = 0;
			const missing: string[] = [];
			for (const imp of pe.imports) {
				for (const fn of imp.functions) {
					total++;
					if (resolveImport(imp.dllName, fn)) {
						resolved++;
					} else {
						missing.push(`${imp.dllName}!${fn}`);
					}
				}
			}
			lines.push(`Win32 Shims:  ${resolved}/${total} imported symbols recognized`);
			if (missing.length > 0) {
				lines.push(`Unbound:      ${missing.slice(0, 8).join(', ')}${missing.length > 8 ? ' ...' : ''}`);
			}
		}
		await io.write(lines.join('\n') + '\n');

		if (inspectOnly) {
			return 0;
		}

		await io.error(
			`wine: cannot execute native ${pe.machineName} machine code in '${winPath}' yet ` +
			`(STATUS_NOT_IMPLEMENTED): public/unkernel/ currently ships Linux 7.x WASM (${unkernel.unkernelVersion}), ` +
			`not a compiled LiberNT NTOSKRNL WASM kernel.\n`,
		);
		return 126;
	}
}
