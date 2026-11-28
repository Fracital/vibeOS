// com.canonical.dbusmenu client for sn_item_get_menu. Upstream builds this
// menu with libdbusmenu-gtk3 (dbusmenu_gtkmenu_new), which is not part of
// xfce4-panel; this is the protocol subset that library uses: GetLayout,
// LayoutUpdated, ItemsPropertiesUpdated, AboutToShow and Event. The worker
// keeps the tree; the view builds the GtkMenu from it.
import type { Bus, Unsubscribe, Variant } from '../../../../vgtk/platform/types.ts';
import { SnObject } from './sn-util.ts';

export const dbusmenuInterface = 'com.canonical.dbusmenu';

export interface SnMenuNode {
	id: number;
	type: string;
	label: string;
	enabled: boolean;
	visible: boolean;
	iconName: string;
	iconUrl: string;
	toggleType: string;
	toggleState: number;
	childrenDisplay: string;
	shortcut: string;
	children: SnMenuNode[];
}

export type SnMenuIconResolver = (name: string) => Promise<string>;

type RawLayout = [number, [string, Variant][], Variant[]];

// libdbusmenu-glib defaults for absent properties
function node(id: number): SnMenuNode {
	return {id, type: 'standard', label: '', enabled: true, visible: true, iconName: '', iconUrl: '',
		toggleType: '', toggleState: -1, childrenDisplay: '', shortcut: '', children: []};
}

function base64(bytes: readonly number[]): string {
	let text = '';
	for (const byte of bytes) text += String.fromCharCode(byte & 255);
	return btoa(text);
}

// dbusmenu shortcut "aas": each inner array is one key combination,
// modifiers first ("Control", "Shift", "Alt", "Super"), key last.
function shortcutLabel(value: unknown): string {
	if (!Array.isArray(value) || !Array.isArray(value[0])) return '';
	const names: Record<string, string> = {Control: 'Ctrl', Shift: 'Shift', Alt: 'Alt', Super: 'Super'};
	return (value[0] as unknown[]).filter((v): v is string => typeof v === 'string')
		.map(part => names[part] ?? (part.length === 1 ? part.toUpperCase() : part)).join('+');
}

export class DbusMenuClient extends SnObject {
	root: SnMenuNode | null = null;
	revision = -1;
	private readonly stops: Unsubscribe[] = [];
	private fetching = false;
	private dirty = false;

	constructor(private readonly bus: Bus, readonly busName: string, readonly objectPath: string, private readonly resolveIcon: SnMenuIconResolver) {
		super();
		const match = {sender: busName, path: objectPath, interfaceName: dbusmenuInterface};
		this.stops.push(bus.subscribe({...match, member: 'LayoutUpdated'}, () => this.refresh()));
		this.stops.push(bus.subscribe({...match, member: 'ItemsPropertiesUpdated'}, signal => void this.propertiesUpdated(signal.args)));
		this.refresh();
	}

	private refresh(): void {
		if (this.isFinalized) return;
		this.dirty = true;
		if (this.fetching) return;
		this.fetching = true;
		void (async () => {
			while (this.dirty && !this.isFinalized) {
				this.dirty = false;
				try {
					const [revision, layout] = await this.bus.call(this.busName, this.objectPath, dbusmenuInterface, 'GetLayout', 'iias', [0, -1, []]);
					const root = await this.parse(layout as RawLayout);
					if (this.isFinalized) return;
					this.revision = typeof revision === 'number' ? revision : -1;
					this.root = root;
					this.emit('layout-updated');
				} catch {}
			}
		})().finally(() => { this.fetching = false; });
	}

	private async apply(target: SnMenuNode, properties: readonly [string, Variant][]): Promise<void> {
		for (const [name, variant] of properties) {
			const value = variant?.value;
			switch (name) {
				case 'type': if (typeof value === 'string') target.type = value; break;
				case 'label': if (typeof value === 'string') target.label = value; break;
				case 'enabled': if (typeof value === 'boolean') target.enabled = value; break;
				case 'visible': if (typeof value === 'boolean') target.visible = value; break;
				case 'icon-name': if (typeof value === 'string') target.iconName = value; break;
				case 'icon-data': if (Array.isArray(value)) target.iconUrl = 'data:image/png;base64,' + base64(value as number[]); break;
				case 'toggle-type': if (typeof value === 'string') target.toggleType = value; break;
				case 'toggle-state': if (typeof value === 'number') target.toggleState = value; break;
				case 'children-display': if (typeof value === 'string') target.childrenDisplay = value; break;
				case 'shortcut': target.shortcut = shortcutLabel(value); break;
			}
		}
		if (target.iconName && !target.iconUrl) target.iconUrl = await this.resolveIcon(target.iconName).catch(() => '');
	}

	private async parse(raw: RawLayout): Promise<SnMenuNode> {
		if (!Array.isArray(raw) || typeof raw[0] !== 'number') throw Error('Invalid dbusmenu layout');
		const result = node(raw[0]);
		await this.apply(result, Array.isArray(raw[1]) ? raw[1] : []);
		for (const child of Array.isArray(raw[2]) ? raw[2] : [])
			if (child?.signature === '(ia{sv}av)') result.children.push(await this.parse(child.value as RawLayout));
		return result;
	}

	private find(id: number, from = this.root): SnMenuNode | undefined {
		if (!from) return undefined;
		if (from.id === id) return from;
		for (const child of from.children) {
			const found = this.find(id, child);
			if (found) return found;
		}
		return undefined;
	}

	private async propertiesUpdated(args: unknown[]): Promise<void> {
		const [updated, removed] = args as [[number, [string, Variant][]][], [number, string[]][]];
		for (const [id, names] of Array.isArray(removed) ? removed : []) {
			const target = this.find(id);
			if (!target) continue;
			const defaults = node(id) as unknown as Record<string, unknown>;
			const keys: Record<string, string> = {type: 'type', label: 'label', enabled: 'enabled', visible: 'visible', 'icon-name': 'iconName',
				'icon-data': 'iconUrl', 'toggle-type': 'toggleType', 'toggle-state': 'toggleState', 'children-display': 'childrenDisplay', shortcut: 'shortcut'};
			for (const name of names) if (keys[name]) (target as unknown as Record<string, unknown>)[keys[name]] = defaults[keys[name]];
		}
		for (const [id, properties] of Array.isArray(updated) ? updated : []) {
			const target = this.find(id);
			if (target) await this.apply(target, properties);
		}
		if (!this.isFinalized) this.emit('layout-updated');
	}

	// dbusmenu_menuitem_send_about_to_show: a true reply means the layout
	// below this item changed and is fetched again.
	async aboutToShow(id: number): Promise<void> {
		try {
			const [needUpdate] = await this.bus.call(this.busName, this.objectPath, dbusmenuInterface, 'AboutToShow', 'i', [id]);
			if (needUpdate === true) this.refresh();
		} catch {}
	}

	// dbusmenu_menuitem_handle_event: "clicked" with an int32 0 payload,
	// as libdbusmenu-gtk sends for an activated item.
	async event(id: number, eventId: string, timestamp: number): Promise<void> {
		try {
			await this.bus.call(this.busName, this.objectPath, dbusmenuInterface, 'Event', 'isvu', [id, eventId, {signature: 'i', value: 0}, timestamp >>> 0]);
		} catch {}
	}

	protected override finalize(): void {
		for (const stop of this.stops.splice(0)) stop();
		this.root = null;
	}
}
