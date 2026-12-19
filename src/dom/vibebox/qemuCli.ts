// Real /bin/vibedos CLI host command launching standalone vibeDOS Rust VM windows.
import type { BootReplResult, FSBackend } from '@nightnetwork/dusk';
import type { DesktopAPI } from '../types';
import { v86Images as builtinDiskImages } from '../v86files';
import { createDefaultAdapters, vibeBoxStore } from './model';
import type { VmConfig, VmStorageSlot } from './model';
import type { QemuWindowHandle, StandaloneEngine } from './qemuWindow';

type ProcessManager = BootReplResult['processManager'];

const encoder = new TextEncoder();

let desktopApi: DesktopAPI | null = null;

export function setQemuCliDesktopApi(api: DesktopAPI): void {
	desktopApi = api;
}

function normalizePath(path: string, cwd: string): string {
	const raw = path.startsWith('/') ? path : `${cwd === '/' ? '' : cwd}/${path}`;
	const parts: string[] = [];
	for (const part of raw.split('/')) {
		if (!part || part === '.') continue;
		if (part === '..') parts.pop();
		else parts.push(part);
	}
	return '/' + parts.join('/');
}

function parseMemoryMb(raw: string): number | null {
	const match = /^(\d+(?:\.\d+)?)\s*([kmg]?)(?:i?b)?$/i.exec(raw.trim());
	if (!match) return null;
	const value = Number(match[1]);
	if (!Number.isFinite(value) || value <= 0) return null;
	const unit = match[2].toLowerCase();
	if (unit === 'g') return Math.round(value * 1024);
	if (unit === 'k') return Math.max(1, Math.round(value / 1024));
	return Math.round(value);
}

function parseBootOrder(raw: string): ('fda' | 'cdrom' | 'hda')[] | null {
	const cleaned = raw.trim().toLowerCase();
	if (!cleaned) return null;
	const map: Record<string, 'fda' | 'cdrom' | 'hda'> = {
		a: 'fda',
		c: 'hda',
		d: 'cdrom',
	};
	const order: ('fda' | 'cdrom' | 'hda')[] = [];
	for (const ch of cleaned) {
		const slot = map[ch];
		if (!slot) return null;
		if (!order.includes(slot)) order.push(slot);
	}
	for (const fallback of ['hda', 'cdrom', 'fda'] as const) {
		if (!order.includes(fallback)) order.push(fallback);
	}
	return order;
}

interface ParsedCliArgs {
	help: boolean;
	list: boolean;
	vmName?: string;
	ramMb?: number;
	vramMb?: number;
	hda?: string;
	fda?: string;
	cdrom?: string;
	bootOrder?: ('fda' | 'cdrom' | 'hda')[];
	acpi?: boolean;
	net?: boolean;
}

function cleanVmDisplayName(name: string): string {
	return name.replace(/\s*\(vibeDOS\)\s*$/i, '').trim() || name;
}

function formatUsage(engine: StandaloneEngine): string {
	const cmd = engine;
	const desc = 'Launch a standalone vibeDOS Rust x86 emulator window.';
	const examples = [
		'  vibedos',
		'  vibedos --vm "Windows 1.01"',
		'  vibedos --fda windows101.img',
		'  vibedos --fda msdos4.img',
	];
	return [
		`Usage: ${cmd} [options]`,
		'',
		desc,
		'',
		'Options:',
		'  -h, --help          Show this help text and exit',
		'  --list              List saved vibeBox VMs for this engine',
		'  --vm <name>         Boot a saved vibeBox VM by name or preset key',
		'  -m, --ram <MB|128M> Guest RAM size in MiB (supports M/G suffix)',
		'  --vram <MB|16M>     VGA video memory in MiB (default: 8-16M)',
		'  --hda <path|url>    Hard disk image (guest VFS path, built-in name, or URL)',
		'  --fda <path|url>    Floppy disk image (guest VFS path, built-in name, or URL)',
		'  --cdrom <path|url>  CD-ROM ISO image (guest VFS path, built-in name, or URL)',
		'  --boot <c|d|a>      Boot device order (c=hda, d=cdrom, a=fda)',
		'  --no-acpi           Disable ACPI support',
		'  --net               Enable Wisp NAT networking',
		'  --no-net            Disable guest networking',
		'',
		'Examples:',
		...examples,
		'',
	].join('\n');
}

function parseCliArgs(args: string[], engine: StandaloneEngine): { parsed?: ParsedCliArgs; error?: string } {
	const parsed: ParsedCliArgs = { help: false, list: false };
	const takeValue = (flag: string, inline: string | undefined, idx: number): { value?: string; nextIdx: number; err?: string } => {
		if (inline !== undefined) return { value: inline, nextIdx: idx };
		const next = args[idx + 1];
		if (next === undefined) return { nextIdx: idx, err: `missing argument for ${flag}` };
		return { value: next, nextIdx: idx + 1 };
	};

	for (let i = 0; i < args.length; i++) {
		const raw = args[i];
		const eqIdx = raw.startsWith('--') ? raw.indexOf('=') : -1;
		const flag = eqIdx > 0 ? raw.slice(0, eqIdx) : raw;
		const inline = eqIdx > 0 ? raw.slice(eqIdx + 1) : undefined;

		if (flag === '-h' || flag === '--help') {
			parsed.help = true;
			return { parsed };
		}
		if (flag === '--list' || flag === '--list-vms') {
			parsed.list = true;
			return { parsed };
		}
		if (flag === '--vm') {
			const res = takeValue(flag, inline, i);
			if (res.err) return { error: res.err };
			parsed.vmName = res.value;
			i = res.nextIdx;
			continue;
		}
		if (flag === '-m' || flag === '--ram') {
			const res = takeValue(flag, inline, i);
			if (res.err) return { error: res.err };
			const mb = parseMemoryMb(res.value!);
			if (mb === null || mb < 4 || mb > 2048) {
				return { error: `invalid RAM size '${res.value}'` };
			}
			parsed.ramMb = mb;
			i = res.nextIdx;
			continue;
		}
		if (flag === '--vram') {
			const res = takeValue(flag, inline, i);
			if (res.err) return { error: res.err };
			const mb = parseMemoryMb(res.value!);
			if (mb === null || mb < 1 || mb > 256) {
				return { error: `invalid VRAM size '${res.value}'` };
			}
			parsed.vramMb = mb;
			i = res.nextIdx;
			continue;
		}
		if (flag === '--hda' || flag === '--fda' || flag === '--cdrom') {
			const res = takeValue(flag, inline, i);
			if (res.err) return { error: res.err };
			if (flag === '--hda') parsed.hda = res.value;
			else if (flag === '--fda') parsed.fda = res.value;
			else parsed.cdrom = res.value;
			i = res.nextIdx;
			continue;
		}
		if (flag === '--boot') {
			const res = takeValue(flag, inline, i);
			if (res.err) return { error: res.err };
			const order = parseBootOrder(res.value!);
			if (!order) return { error: `invalid boot order '${res.value}' (use c, d, or a)` };
			parsed.bootOrder = order;
			i = res.nextIdx;
			continue;
		}
		if (flag === '--no-acpi') {
			parsed.acpi = false;
			continue;
		}
		if (flag === '--acpi') {
			parsed.acpi = true;
			continue;
		}
		if (flag === '--net') {
			parsed.net = true;
			continue;
		}
		if (flag === '--no-net') {
			parsed.net = false;
			continue;
		}
		if (!raw.startsWith('-') && !parsed.vmName && !parsed.hda && !parsed.fda && !parsed.cdrom) {
			// Treat a bare positional image path or VM name cleanly
			if (/\.(img|iso|vhd|zip|bin|raw)$/i.test(raw) || raw.includes('/') || /^https?:\/\//i.test(raw)) {
				if (/\.iso$/i.test(raw)) parsed.cdrom = raw;
				else parsed.hda = raw;
			} else {
				parsed.vmName = raw;
			}
			continue;
		}
		return { error: `unknown option '${raw}' (try '${engine} --help')` };
	}

	return { parsed };
}

function findSavedVm(name: string, _engine: StandaloneEngine): VmConfig | undefined {
	const needle = name.trim().toLowerCase();
	if (!needle) return undefined;
	const all = vibeBoxStore.getVms();
	const search = (list: VmConfig[]): VmConfig | undefined =>
		list.find((vm) => vm.id.toLowerCase() === needle || vm.presetKey?.toLowerCase() === needle) ??
		list.find((vm) => vm.name.toLowerCase() === needle || cleanVmDisplayName(vm.name).toLowerCase() === needle) ??
		list.find(
			(vm) =>
				vm.name.toLowerCase().includes(needle) ||
				cleanVmDisplayName(vm.name).toLowerCase().includes(needle) ||
				(vm.presetKey?.toLowerCase().includes(needle) ?? false)
		);

	const direct = search(all) ?? vibeBoxStore.resolveVm(name);
	if (direct) return direct;
	const stripped = needle.replace(/^(?:v86|vibedos-ts|vibedos-rust|vibedos-native)-/, '');
	if (stripped && stripped !== needle) {
		return vibeBoxStore.resolveVm(`vibedos-${stripped}`) ?? vibeBoxStore.resolveVm(stripped);
	}
	return undefined;
}

function findPresetStorageSlot(kind: 'hda' | 'fda' | 'cdrom', bareName: string): VmStorageSlot | undefined {
	const lower = bareName.toLowerCase();
	for (const vm of vibeBoxStore.getVms()) {
		const slots = [vm.storage.hda, vm.storage.fda, vm.storage.cdrom];
		for (const slot of slots) {
			if (!slot) continue;
			if (slot.image?.toLowerCase() === lower || slot.label.toLowerCase() === lower) {
				return { ...slot, kind };
			}
		}
	}
	return undefined;
}

async function resolveStorageSlot(
	kind: 'hda' | 'fda' | 'cdrom',
	spec: string,
	cwd: string,
	fs: FSBackend
): Promise<VmStorageSlot> {
	const trimmed = spec.trim();
	if (/^https?:\/\//i.test(trimmed)) {
		const label = trimmed.split('/').pop() || trimmed;
		return {
			kind,
			source: 'remote',
			label,
			url: trimmed,
			async: false,
		};
	}

	const bareName = trimmed.replace(/^.*\//, '');
	if (!trimmed.startsWith('/') && !trimmed.startsWith('./') && !trimmed.startsWith('../')) {
		const presetSlot = findPresetStorageSlot(kind, bareName);
		if (presetSlot) return presetSlot;
		if (Object.hasOwn(builtinDiskImages, bareName)) {
			return {
				kind,
				source: 'preset',
				label: bareName,
				image: bareName,
				size: builtinDiskImages[bareName].size,
			};
		}
	}

	const fullPath = normalizePath(trimmed, cwd);
	const raw = (await fs.readFile(fullPath)) as Uint8Array | string;
	const bytes = typeof raw === 'string' ? encoder.encode(raw) : raw;
	const copy = new Uint8Array(bytes.byteLength);
	copy.set(bytes);
	const uploadId = `cli-${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
	vibeBoxStore.uploadedFiles.set(uploadId, { name: bareName || fullPath, buffer: copy.buffer });
	return {
		kind,
		source: 'upload',
		label: bareName || fullPath,
		size: copy.byteLength,
		uploadId,
	};
}

function buildBaseConfig(engine: StandaloneEngine, name: string): VmConfig {
	return {
		id: `cli-${engine}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
		name,
		group: 'DOS',
		osFamily: 'dos',
		osLabel: 'vibeDOS Custom',
		description: `Launched from /bin/${engine}`,
		engine,
		cpuCount: 2,
		memoryMb: 16,
		vgaMemoryMb: 2,
		vramMb: 2,
		bootOrder: ['fda', 'hda', 'cdrom'],
		acpi: true,
		fastBoot: false,
		bootMenu: false,
		scalePercent: 100,
		audioEnabled: true,
		audioController: 'sb16',
		storage: {},
		adapters: createDefaultAdapters(),
		serialPorts: [{ port: 1, enabled: true }],
		usbEnabled: false,
		sharedFolders: [],
		showMenubar: true,
		showStatusbar: true,
		hostKey: 'ControlRight',
	};
}

async function buildVmConfigFromCli(
	engine: StandaloneEngine,
	parsed: ParsedCliArgs,
	cwd: string,
	fs: FSBackend
): Promise<VmConfig | null> {
	const hasExplicitLaunch = Boolean(
		parsed.vmName ||
			parsed.hda ||
			parsed.fda ||
			parsed.cdrom ||
			parsed.ramMb !== undefined ||
			parsed.vramMb !== undefined ||
			parsed.bootOrder ||
			parsed.acpi !== undefined ||
			parsed.net !== undefined
	);
	if (!hasExplicitLaunch) return null;

	let config: VmConfig;
	if (parsed.vmName) {
		const matched = findSavedVm(parsed.vmName, engine);
		if (!matched) {
			throw new Error(`VM '${parsed.vmName}' not found (run '${engine} --list' to see available VMs)`);
		}
		config = {
			...matched,
			id: `cli-${engine}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
			engine,
			bootOrder: [...matched.bootOrder],
			storage: {
				...(matched.storage.fda ? { fda: { ...matched.storage.fda } } : {}),
				...(matched.storage.hda ? { hda: { ...matched.storage.hda } } : {}),
				...(matched.storage.cdrom ? { cdrom: { ...matched.storage.cdrom } } : {}),
			},
			adapters: matched.adapters.map((a) => ({
				...a,
				portForwarding: a.portForwarding.map((pf) => ({ ...pf })),
			})),
			serialPorts: matched.serialPorts.map((s) => ({ ...s })),
			sharedFolders: matched.sharedFolders.map((f) => ({ ...f })),
		};
		delete config.vibeDosEngine;
	} else {
		const fallbackName =
			parsed.hda?.split('/').pop() ||
			parsed.cdrom?.split('/').pop() ||
			parsed.fda?.split('/').pop() ||
			'vibeDOS Custom';
		config = buildBaseConfig(engine, fallbackName);
	}

	if (parsed.ramMb !== undefined) config.memoryMb = parsed.ramMb;
	if (parsed.vramMb !== undefined) config.vgaMemoryMb = parsed.vramMb;
	if (parsed.acpi !== undefined) config.acpi = parsed.acpi;
	if (parsed.net !== undefined && config.adapters.length > 0) {
		config.adapters[0] = {
			...config.adapters[0],
			enabled: parsed.net,
			attachment: parsed.net ? 'wisp-nat' : 'none',
		};
	}

	if (parsed.hda) config.storage.hda = await resolveStorageSlot('hda', parsed.hda, cwd, fs);
	if (parsed.fda) config.storage.fda = await resolveStorageSlot('fda', parsed.fda, cwd, fs);
	if (parsed.cdrom) config.storage.cdrom = await resolveStorageSlot('cdrom', parsed.cdrom, cwd, fs);

	if (parsed.bootOrder) {
		config.bootOrder = parsed.bootOrder;
	} else if (!parsed.vmName) {
		if (parsed.cdrom && !parsed.hda && !parsed.fda) config.bootOrder = ['cdrom', 'hda', 'fda'];
		else if (parsed.fda && !parsed.hda) config.bootOrder = ['fda', 'hda', 'cdrom'];
	}

	return config;
}

async function drainStream(stream: ReadableStream<Uint8Array>): Promise<string> {
	const reader = stream.getReader();
	const decoder = new TextDecoder();
	let out = '';
	try {
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			if (value) out += decoder.decode(value, { stream: true });
		}
		out += decoder.decode();
	} finally {
		reader.releaseLock();
	}
	return out;
}

export function registerEmulatorCommands(manager: ProcessManager, fs: FSBackend): void {
	const registerOne = (engine: StandaloneEngine): void => {
		const binPath = `/bin/${engine}`;
		const usrBinPath = `/usr/bin/${engine}`;

		manager.registerStreamingHostBinary(binPath, ({ args, cwd, stdout, stderr }) => {
			let handle: QemuWindowHandle | null = null;
			let killed = false;

			const exit = (async (): Promise<number> => {
				const { parsed, error } = parseCliArgs(args, engine);
				if (error || !parsed) {
					await stderr(encoder.encode(`${engine}: ${error ?? 'invalid arguments'}\n`)).catch(() => undefined);
					return 2;
				}
				if (parsed.help) {
					await stdout(encoder.encode(formatUsage(engine))).catch(() => undefined);
					return 0;
				}
				if (parsed.list) {
					const list = vibeBoxStore.getVms();
					const lines = list.map((vm) => `${cleanVmDisplayName(vm.name)} (${vm.memoryMb}M, key=${vm.presetKey ?? vm.id})`);
					await stdout(encoder.encode((lines.length ? lines.join('\n') : '(no VMs found)') + '\n')).catch(
						() => undefined
					);
					return 0;
				}
				if (!desktopApi) {
					await stderr(encoder.encode(`${engine}: desktop display is not available\n`)).catch(() => undefined);
					return 1;
				}

				let vmConfig: VmConfig | null = null;
				try {
					vmConfig = await buildVmConfigFromCli(engine, parsed, cwd || '/home/user', fs);
				} catch (err) {
					const msg = err instanceof Error ? err.message : String(err);
					await stderr(encoder.encode(`${engine}: ${msg}\n`)).catch(() => undefined);
					return 1;
				}

				const { openQemuWindow } = await import('./qemuWindow');
				if (killed) return 130;

				handle = openQemuWindow(desktopApi, {
					engine,
					config: vmConfig ?? undefined,
					autoStart: Boolean(vmConfig),
					processMeta: {
						cmdline: [engine, ...args],
						execPath: binPath,
						cwd: cwd || '/home/user',
					},
				});

				return await handle.exitPromise;
			})();

			return {
				exit,
				kill: () => {
					killed = true;
					handle?.close(130);
				},
			};
		});

		manager.registerHostBinary(binPath, async ({ args, cwd, env, stdin }) => {
			const proc = await manager.spawn(binPath, args, { cwd, env, stdin });
			const [stdout, stderr, status] = await Promise.all([
				drainStream(proc.stdout),
				drainStream(proc.stderr),
				proc.exit,
			]);
			return { stdout, stderr, status };
		});

		manager.registerAlias(engine, binPath);
		manager.registerAlias(usrBinPath, binPath);
	};

	registerOne('vibedos');

	const vibeboxBinPath = '/bin/vibebox';
	const vibeboxUsrBinPath = '/usr/bin/vibebox';
	manager.registerStreamingHostBinary(vibeboxBinPath, ({ args, stdout, stderr }) => {
		const exit = (async (): Promise<number> => {
			if (args.includes('-h') || args.includes('--help') || args[0] === 'help') {
				const usage = [
					'Usage: vibebox [command] [options] [preset|vm-name]',
					'Open vibeBox Manager or start a VM inside the vibeOS desktop.',
					'',
					'Commands:',
					'  gui [preset]        Open vibeBox Manager (optionally starting a VM)',
					'  run <preset>        Start a saved vibeBox VM by preset or name',
					'  list                List saved vibeBox VMs',
					'',
					'Options:',
					'  --list              List saved vibeBox VMs',
					'  --vm <name>         Select and start a saved vibeBox VM',
					'  -V, --version       Show version information',
					'  -h, --help          Show this help message',
				].join('\n');
				await stdout(encoder.encode(usage + '\n')).catch(() => undefined);
				return 0;
			}
			if (args.includes('-V') || args.includes('--version') || args[0] === 'version') {
				await stdout(encoder.encode('vibebox 0.1.0 (vibeOS in-browser CLI)\n')).catch(() => undefined);
				return 0;
			}
			if (args.includes('--list') || args[0] === 'list') {
				const list = vibeBoxStore.getVms();
				const lines = list.map((vm) => `${cleanVmDisplayName(vm.name)} (${vm.memoryMb}M, key=${vm.presetKey ?? vm.id})`);
				await stdout(encoder.encode((lines.length ? lines.join('\n') : '(no VMs found)') + '\n')).catch(
					() => undefined
				);
				return 0;
			}
			if (!desktopApi) {
				await stderr(encoder.encode('vibebox: desktop display is not available\n')).catch(() => undefined);
				return 1;
			}
			let profile: string | undefined;
			for (let i = 0; i < args.length; i++) {
				const arg = args[i];
				if (!arg) continue;
				if (arg === '--vm' && args[i + 1]) {
					profile = args[i + 1];
					break;
				}
				if (arg.startsWith('--vm=')) {
					profile = arg.slice(5) || undefined;
					break;
				}
				if (arg === 'gui' || arg === 'run' || arg.startsWith('-')) continue;
				profile = arg;
				break;
			}
			desktopApi.openEmulator(profile);
			return 0;
		})();
		return { exit, kill: () => {} };
	});
	manager.registerHostBinary(vibeboxBinPath, async ({ args, cwd, env, stdin }) => {
		const proc = await manager.spawn(vibeboxBinPath, args, { cwd, env, stdin });
		const [stdout, stderr, status] = await Promise.all([
			drainStream(proc.stdout),
			drainStream(proc.stderr),
			proc.exit,
		]);
		return { stdout, stderr, status };
	});
	manager.registerAlias('vibebox', vibeboxBinPath);
	manager.registerAlias(vibeboxUsrBinPath, vibeboxBinPath);
}
