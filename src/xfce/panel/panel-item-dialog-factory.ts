// xfce4-panel e801d6e2, panel/panel-item-dialog.c over panel-module-factory.c
// and panel-module.c: the PanelModuleFactory and PanelModule calls the Add New
// Items dialog makes, as the ItemDialogFactory interface of panel-item-dialog.ts.
import type { PanelModuleFactory } from './panel-module-factory.ts';
import type { PanelModule } from './panel-module.ts';
import type { ItemDialogFactory, PanelItemModule } from './panel-item-dialog.ts';

export class ModuleFactoryItemDialogFactory implements ItemDialogFactory {
	private modules: PanelModule[] = [];
	// one PanelItemModule per PanelModule, so the dialog's identity checks hold
	private readonly items = new Map<PanelModule, PanelItemModule>();
	private readonly handlers = new Map<number, () => void>();
	private next = 1;

	constructor(private readonly factory: PanelModuleFactory) {}

	private item(module: PanelModule): PanelItemModule {
		let item = this.items.get(module);
		if (!item) {
			// panel_module_new_from_desktop_file sets UNIQUE_SCREEN only on X11, so a
			// unique module is UNIQUE_TRUE here
			item = { name: module.getName(), displayName: module.getDisplayName(), comment: module.getComment(),
				iconName: module.getIconName(), uniqueMode: module.isUnique() ? 'true' : 'false' };
			this.items.set(module, item);
		}
		return item;
	}

	private module(item: PanelItemModule): PanelModule | undefined {
		for (const [module, entry] of this.items) if (entry === item) return module;
		return undefined;
	}

	// panel_module_factory_get_modules: rescan the data dirs, drop modules gone from disk
	async refresh(): Promise<void> {
		this.modules = await this.factory.getModules();
		for (const module of [...this.items.keys()]) if (!this.modules.includes(module)) this.items.delete(module);
	}

	getModules(): readonly PanelItemModule[] {
		return this.modules.map(module => this.item(module));
	}

	// panel_module_factory_has_launcher
	hasLauncher(): boolean {
		return this.factory.hasLauncher();
	}

	// panel_module_is_valid: refresh () already dropped the modules whose file is gone
	isValid(item: PanelItemModule): boolean {
		const module = this.module(item);
		return module !== undefined && this.modules.includes(module);
	}

	// panel_module_is_usable
	isUsable(item: PanelItemModule): boolean {
		return this.module(item)?.isUsable() ?? false;
	}

	// "unique-changed" of the factory
	connect(_name: 'unique-changed', callback: (module: PanelItemModule) => void): number {
		const id = this.next++;
		this.handlers.set(id, this.factory.connectUniqueChanged(module => callback(this.item(module))));
		return id;
	}

	disconnect(id: number): void {
		this.handlers.get(id)?.();
		this.handlers.delete(id);
	}
}
