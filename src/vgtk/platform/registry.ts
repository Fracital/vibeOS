/// <reference types="vite/client" />
// Vite expands these lazy imports at build time. An absent component has
// no entry and can never cause a wasm binary or service to be suppressed.
import { NativePortRegistry, enabledNativePorts, type NativePortDescriptor, type NativePortId } from './nativePorts';

const modules = import.meta.glob('../../xfce/**/port.ts') as Record<string, () => Promise<{ port: NativePortDescriptor }>>;

interface LazyPortMeta {
	id: NativePortId;
	optInKeys?: readonly string[];
	replaces: readonly string[];
	busNames: readonly string[];
	instancePolicy?: 'singleton' | 'per-launch';
	closePolicy?: 'dispose' | 'keep-running';
	hasView: boolean;
	cliNames?: readonly string[];
	cliMatches?(argv: readonly string[]): boolean;
}

const lazyMeta: Partial<Record<NativePortId, LazyPortMeta>> = {
	taskmanager: {
		id: 'taskmanager',
		optInKeys: ['taskmanager-identify'],
		replaces: ['xfce4-taskmanager'],
		busNames: ['xfce.taskmanager'],
		hasView: true,
	},
	appfinder: {
		id: 'appfinder',
		replaces: ['xfce4-appfinder', 'xfrun4'],
		busNames: ['org.xfce.Appfinder'],
		closePolicy: 'keep-running',
		hasView: true,
		cliNames: ['xfce4-appfinder', 'xfrun4'],
		cliMatches: argv => argv.slice(1).some(a => a === '-h' || a === '--help' || a === '-?' || a === '--help-all' || a === '--help-gtk' || a === '-V' || a === '--version' || a === '-q' || a === '--quit'),
	},
	settings: {
		id: 'settings',
		replaces: ['xfce4-settings-manager', 'xfce4-appearance-settings', 'xfce4-keyboard-settings', 'xfce4-mouse-settings', 'xfce4-settings-editor'],
		busNames: [],
		instancePolicy: 'per-launch',
		hasView: true,
		cliNames: ['xfce4-settings-manager', 'xfce4-appearance-settings', 'xfce4-keyboard-settings', 'xfce4-mouse-settings', 'xfce4-settings-editor'],
	},
	'xfwm4-settings': {
		id: 'xfwm4-settings',
		replaces: ['xfwm4-settings', 'xfwm4-tweaks-settings', 'xfwm4-workspace-settings'],
		busNames: [],
		instancePolicy: 'per-launch',
		hasView: true,
		cliNames: ['xfwm4-settings', 'xfwm4-tweaks-settings', 'xfwm4-workspace-settings'],
	},
	'xfdesktop-settings': {
		id: 'xfdesktop-settings',
		replaces: ['xfdesktop-settings'],
		busNames: [],
		instancePolicy: 'per-launch',
		hasView: true,
		cliNames: ['xfdesktop-settings'],
	},
	about: {
		id: 'about',
		replaces: ['xfce4-about'],
		busNames: [],
		instancePolicy: 'per-launch',
		hasView: true,
		cliNames: ['xfce4-about'],
	},
	'xfconf-query': {
		id: 'xfconf-query',
		replaces: ['xfconf-query'],
		busNames: [],
		hasView: false,
		cliNames: ['xfconf-query'],
	},
	'notifyd-config': {
		id: 'notifyd-config',
		replaces: ['xfce4-notifyd-config'],
		busNames: [],
		instancePolicy: 'per-launch',
		hasView: true,
		cliNames: ['xfce4-notifyd-config'],
		cliMatches: argv => argv.slice(1).some(a => a.startsWith('-')),
	},
	thunar: {
		id: 'thunar',
		replaces: ['thunar', 'Thunar'],
		busNames: [],
		instancePolicy: 'per-launch',
		hasView: true,
		cliNames: ['thunar', 'Thunar'],
	},
	terminal: {
		id: 'terminal',
		replaces: ['xfce4-terminal'],
		busNames: [],
		instancePolicy: 'per-launch',
		hasView: true,
		cliNames: ['xfce4-terminal'],
		cliMatches: argv => argv.slice(1).some(a => a === '-h' || a === '--help' || a === '-V' || a === '--version' || a === '--color-table'),
	},
	mousepad: {
		id: 'mousepad',
		replaces: ['mousepad'],
		busNames: [],
		instancePolicy: 'per-launch',
		hasView: true,
		cliNames: ['mousepad'],
	},
	fastfetch: {
		id: 'fastfetch',
		replaces: ['fastfetch'],
		busNames: [],
		hasView: false,
		cliNames: ['fastfetch'],
	},
	busybox: {
		id: 'busybox',
		replaces: [],
		busNames: [],
		hasView: false,
	},
	screenshooter: {
		id: 'screenshooter',
		replaces: ['xfce4-screenshooter'],
		busNames: [],
		instancePolicy: 'per-launch',
		hasView: true,
		cliNames: ['xfce4-screenshooter'],
	},
	'desktop-item-edit': {
		id: 'desktop-item-edit',
		replaces: ['exo-desktop-item-edit', 'xfce-desktop-item-edit'],
		busNames: [],
		instancePolicy: 'per-launch',
		hasView: true,
		cliNames: ['exo-desktop-item-edit', 'xfce-desktop-item-edit'],
	},
};

const loadersById = new Map<NativePortId, { path: string; load: () => Promise<{ port: NativePortDescriptor }> }>();
for (const [path, load] of Object.entries(modules)) {
	const id = path.split('/').at(-2) as NativePortId | undefined;
	if (id) loadersById.set(id, { path, load });
}

const loadedDescriptors = new Map<NativePortId, NativePortDescriptor>();
const loadingDescriptors = new Map<NativePortId, Promise<NativePortDescriptor>>();

function ensurePortLoaded(id: NativePortId): Promise<NativePortDescriptor> {
	const ready = loadedDescriptors.get(id);
	if (ready) return Promise.resolve(ready);
	let pending = loadingDescriptors.get(id);
	if (!pending) {
		const entry = loadersById.get(id);
		if (!entry) return Promise.reject(Error('Missing native port module: ' + id));
		pending = entry.load().then(({ port }) => {
			if (!port || port.id !== id) throw Error('Invalid native descriptor at ' + entry.path);
			loadedDescriptors.set(id, port);
			return port;
		}, (error) => {
			loadingDescriptors.delete(id);
			throw error;
		});
		loadingDescriptors.set(id, pending);
	}
	return pending;
}

function createLazyDescriptor(meta: LazyPortMeta): NativePortDescriptor {
	const descriptor: NativePortDescriptor = {
		id: meta.id,
		optInKeys: meta.optInKeys,
		replaces: meta.replaces,
		busNames: meta.busNames,
		startup: 'on-demand',
		instancePolicy: meta.instancePolicy,
		closePolicy: meta.closePolicy,
		load: () => ensurePortLoaded(meta.id),
		...(meta.hasView ? {
			view(context) {
				const real = loadedDescriptors.get(meta.id);
				if (!real?.view) throw Error('Lazy native port view not loaded: ' + meta.id);
				return real.view(context);
			},
		} : {}),
		...(meta.cliNames ? {
			cli: {
				names: meta.cliNames,
				...(meta.cliMatches ? {
					matches: (argv: readonly string[]) => {
						const real = loadedDescriptors.get(meta.id);
						if (real?.cli?.matches) return real.cli.matches(argv);
						return meta.cliMatches!(argv);
					},
				} : {}),
				async run(io, services, view, process) {
					const real = await ensurePortLoaded(meta.id);
					if (!real.cli) throw Error('Native port has no CLI runner: ' + meta.id);
					return real.cli.run(io, services, view, process);
				},
			},
		} : {}),
		async start(host, context) {
			const real = await ensurePortLoaded(meta.id);
			return real.start(host, context);
		},
	};
	return descriptor;
}

export function forwardPortOptIns(pageQuery: URLSearchParams, sessionQuery: URLSearchParams): void {
	const enabled = new Set(enabledNativePorts(sessionQuery.toString()));
	for (const id of enabled) {
		if (!loadersById.has(id)) continue;
		const keys = lazyMeta[id]?.optInKeys;
		if (!keys) continue;
		for (const key of keys) {
			if (pageQuery.get(key) === '1') sessionQuery.set(key, '1');
		}
	}
}

export async function prefetchPorts(ids: readonly NativePortId[], search = ''): Promise<void> {
	const enabled = search ? new Set(enabledNativePorts(search)) : null;
	await Promise.allSettled(
		ids
			.filter(id => loadersById.has(id) && (!enabled || enabled.has(id)))
			.map(id => ensurePortLoaded(id))
	);
}

export async function loadRegistry(search: string): Promise<NativePortRegistry> {
	const enabled = new Set(enabledNativePorts(search));
	const targets = [...loadersById.keys()].filter(id => enabled.has(id));
	const descriptors = await Promise.all(targets.map(async (id) => {
		const meta = lazyMeta[id];
		if (meta) return createLazyDescriptor(meta);
		return ensurePortLoaded(id);
	}));
	const registry = new NativePortRegistry(descriptors);
	registry.select(search);
	return registry;
}
