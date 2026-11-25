// Shared worker-side xfconf binding adapter. No local persistence or WM writes.
export type SettingValue = string | boolean | number | string[];
export type SettingMap = Record<string, SettingValue>;
export interface Binding {
	key: string;
	signature: 'b' | 'i' | 's';
	fallback: string | boolean | number;
}
export interface SettingsChannel {
	getProperties(base?: string): Promise<Record<string, unknown>>;
	getProperty<T>(path: string, fallback?: T): Promise<T | undefined>;
	setProperty(path: string, value: SettingValue, signature?: string): Promise<void>;
	resetProperty(path: string, recursive?: boolean): Promise<void>;
	connect(name: string, callback: (channel: unknown, path: string, value: unknown) => void): number;
	disconnect(id: number): void;
}
export const general = (key: string): string => '/general/' + key;

export class SettingsBindings {
	private signal = 0;
	private disposed = false;
	private readonly values: SettingMap = {};
	private readonly bindings: Map<string, Binding>;

	private readonly channel: SettingsChannel;
	private readonly publish: (values: SettingMap) => void;
	private readonly changed?: (key: string, value: SettingValue) => void;
	constructor(channel: SettingsChannel, bindings: readonly Binding[], publish: (values: SettingMap) => void,
		changed?: (key: string, value: SettingValue) => void) {
		this.channel = channel;
		this.publish = publish;
		this.changed = changed;
		this.bindings = new Map(bindings.map(binding => [general(binding.key), binding]));
		for (const binding of bindings) this.values[binding.key] = binding.fallback;
	}

	async start(): Promise<void> {
		let changed: Set<string> | undefined = new Set<string>();
		this.signal = this.channel.connect('property-changed', (_channel, path, value) => {
			if (!this.bindings.has(path) || this.disposed) return;
			changed?.add(path);
			if (this.update(path, value) && !changed) {
				const key = this.bindings.get(path)!.key;
				this.changed?.(key, this.values[key]);
				this.publish(this.snapshot());
			}
		});
		try {
			const properties = await this.channel.getProperties('/general');
			for (const [path, value] of Object.entries(properties)) {
				if (!changed?.has(path)) this.update(path, value);
			}
			changed = undefined;
			if (!this.disposed) this.publish(this.snapshot());
		} catch (error) {
			this.dispose();
			throw error;
		}
	}

	private update(path: string, value: unknown): boolean {
		const binding = this.bindings.get(path);
		if (!binding) return false;
		const next = typeof value === typeof binding.fallback &&
			(binding.signature !== 'i' || Number.isInteger(value)) ? value as SettingValue : binding.fallback;
		if (Object.is(this.values[binding.key], next)) return false;
		this.values[binding.key] = next;
		return true;
	}

	snapshot(): SettingMap { return {...this.values}; }

	async set(key: string, value: SettingValue): Promise<void> {
		const binding = this.bindings.get(general(key));
		if (!binding || typeof value !== typeof binding.fallback ||
			(binding.signature === 'i' && !Number.isInteger(value))) throw Error('Invalid setting: ' + key);
		await this.channel.setProperty(general(key), value, binding.signature);
	}

	dispose(): void {
		this.disposed = true;
		if (this.signal) this.channel.disconnect(this.signal);
		this.signal = 0;
	}
}
