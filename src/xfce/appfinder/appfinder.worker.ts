// xfce4-appfinder src/main.c and appfinder-window.c, 1ce6be94.
// Worker lifecycle and structured message adapter for vgtk.
// No D-Bus name is acquired here until the opt-in shell host owns appfinder routing.

import type { CloneValue, ProgramMessage, WorkerContext, WorkerProgram } from '../../vgtk';
import { XfceAppfinderActions } from './appfinder-actions';
import { localFileUri, itemTooltip, XfceAppfinderModel, ModelFiles, type ModelItem } from './appfinder-model';
import { XfceAppfinderCategoryModel, allApplications } from './appfinder-category-model';
import { XfceAppfinderPreferences, defaults, iconSizes, type Preference } from './appfinder-preferences';
import { XfceAppfinderWindow } from './appfinder-window';

export async function createWorker(context: WorkerContext): Promise<WorkerProgram> {
	const { services } = context;
	const model = new XfceAppfinderModel();
	const categories = new XfceAppfinderCategoryModel();
	const channel = services.xfconf.channel('xfce4-appfinder');
	const dataHome = services.env.XDG_DATA_HOME || (services.env.HOME + '/.local/share');
	const dataDirs = [dataHome, ...(services.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':')];
	let open = false;
	let preferencesOpen = false;
	let disposed = false;
	let queue: Promise<void> = Promise.resolve();
	let iconGeneration = 0;
	let firstWindow = true;
	let menuTimer: ReturnType<typeof setTimeout> | undefined;
	const icons = new Map<string, Promise<string | undefined>>();
	const unsubscribes: (() => void)[] = [];
	const onError = (error: unknown) => {
		if (!disposed) context.send('error', error instanceof Error ? error.message : String(error));
	};
	const preferences = new XfceAppfinderPreferences(channel, path => {
		if (path === '/hide-category-pane' && preferences.values[path]) window.category = allApplications.id;
		refresh();
	});
	const actions = new XfceAppfinderActions(channel, onError);
	const files = new ModelFiles(model, services.fs, services.env, () => refresh(), onError);
	const window = new XfceAppfinderWindow(model, categories, preferences, actions, files, services);

	function schedule(task: () => Promise<void>): Promise<void> {
		const next = queue.then(async () => {
			if (!disposed) await task();
		});
		queue = next.catch(onError);
		return next;
	}

	function lookup(name: string | undefined, size: number, modelFallback = false): Promise<string | undefined> {
		const scale = services.display.monitors().find(monitor => monitor.id === services.display.activeMonitor())?.scale ?? 1;
		const key = JSON.stringify([name, size, scale, modelFallback]);
		let pending = icons.get(key);
		if (!pending) {
			pending = (async () => {
				// xfce_appfinder_model_load_pixbuf: try the requested icon, strip
				// an extension, try the XDG pixmaps path, then applications-other.
				const candidates = name ? [name] : [];
				if (modelFallback && name && !name.startsWith('/') && name.includes('.')) {
					candidates.push(name.slice(0, name.lastIndexOf('.')));
					for (const dir of dataDirs) candidates.push(dir + '/pixmaps/' + name);
				}
				if (modelFallback) candidates.push('applications-other');
				for (const candidate of [...new Set(candidates)]) {
					const icon = await services.icons.lookup(candidate, size, scale);
					if (icon) return icon.url;
				}
				return undefined;
			})().catch(error => {
				icons.delete(key);
				onError(error);
				return undefined;
			});
			icons.set(key, pending);
		}
		return pending;
	}

	function refresh(): void {
		if (!open || disposed) return;
		const generation = ++iconGeneration;
		const rows = window.visibleItems();
		const pref = preferences.values;
		const itemSize = iconSizes[pref['/item-icon-size']];
		const categorySize = iconSizes[pref['/category-icon-size']];
		const rowIcon = (item: ModelItem) => item.item ? item.item.icon || 'applications-other' : 'system-run-symbolic';
		if (!rows.some(row => row.id === window.selected)) window.selected = undefined;
		const selected = rows.find(row => row.id === window.selected);
		const commandItem = !window.expanded && window.text ? model.getIconForCommand(window.text) : undefined;
		const imageItem = window.expanded ? selected : commandItem;
		const imageIcon = imageItem ? rowIcon(imageItem) : 'edit-find-symbolic';
		const imageSize = imageItem ? 48 : 32;
		const rowsPayload = rows.map(row => ({
			id: row.id, title: window.title(row), comment: row.item?.comment ?? '',
			command: row.command ?? '', uri: row.item ? localFileUri(row.item.path) : '', tooltip: itemTooltip(row.item), favorite: row.isFavorite, desktop: !!row.item,
			actions: (row.item?.actions ?? []).map(action => ({ id: action.id, name: action.name })),
			iconName: rowIcon(row),
			local: row.item?.path.startsWith('/') ?? false,
			canRevert: row.item?.path.startsWith(dataHome + '/applications/') ?? false,
		}));
		context.send('state', {
			generation, expanded: window.expanded, text: window.text, selected: window.selected,
			category: window.category, canLaunch: window.expanded ? window.selected !== undefined : window.text.length > 0,
			settings: { ...pref }, applicationsDirectory: dataHome + '/applications/',
			categories: categories.categories.map(category => category ? { id: category.id, name: category.name, iconName: category.icon } : null),
			rows: rowsPayload,
			imageIcon, imageSize,
		});
		// GTK model icon values are lazy. Keep the first state immediate and deliver
		// resolved icon URLs separately. A newer filter invalidates old batches.
		void Promise.all([
			...rows.map(async row => ({ id: row.id, url: await lookup(rowIcon(row), itemSize, true) })),
			...categories.categories.filter(category => category !== null).map(async category => ({
				id: 'category:' + category.id, url: await lookup(category.icon, categorySize, true),
			})),
			lookup(imageIcon, imageSize, true).then(url => ({ id: 'image', url })),
			...['system-run-symbolic', 'preferences-system-symbolic', 'bookmark-new-symbolic', 'list-remove-symbolic', 'document-properties-symbolic', 'document-revert-symbolic', 'list-add-symbolic', 'edit-delete-symbolic', 'edit-clear-symbolic', 'window-close-symbolic', 'help-browser-symbolic'].map(async name => ({ id: 'chrome:' + name, url: await lookup(name, 16) })),
		]).then(results => {
			if (!disposed && open && generation === iconGeneration) context.send('icons', { generation, results });
		}).catch(onError);
	}

	function preferencesChanged(): void {
		if (preferencesOpen && !disposed) context.send('preferences', { settings: { ...preferences.values }, actions: preferences.actionPopulate().map(id => preferences.actionSelectionChanged(id)) });
	}

	function close(notify = true): void {
		if (!open) return;
		open = false;
		iconGeneration++;
		if (notify) context.send('close');
	}

	function openWindow(expanded: boolean, toggle: boolean): void {
		if (open && preferences.values['/enable-service'] && preferences.values['/single-window']) {
			if (toggle) close();
			else context.send('present');
			return;
		}
		open = true;
		window.text = '';
		window.selected = undefined;
		window.category = allApplications.id;
		window.categorySetCategories(true);
		window.setExpanded(expanded);
		// GTK's initial async model is empty when the cursor is set.
		// Collecting the native model eagerly must not select its first row.
		if (firstWindow) window.selected = undefined;
		firstWindow = false;
		// Broadway's initial expanded map has no explicit client move;
		// the collapsed map sends the GTK_WIN_POS_CENTER configure.
		context.send('open', { expanded, position: !expanded && preferences.values['/always-center'] ? 'center' : 'none', width: preferences.values['/last/window-width'], height: expanded ? preferences.values['/last/window-height'] : 80 });
		refresh();
	}

	async function collectMenu(initial = false): Promise<void> {
		try {
			const menu = await services.garcon.load();
			const selected = model.items.find(row => row.id === window.selected);
			if (initial) model.collectMenu(menu);
			else model.menuChangedIdle(menu);
			if (selected && !model.items.includes(selected)) window.selected = undefined;
			window.categorySetCategories();
		} catch (error) {
			console.warn('Failed to ' + (initial ? 'load' : 'reload') + ' the root menu:', error);
		}
	}

	function cancelMenuReload(): void {
		if (menuTimer !== undefined) clearTimeout(menuTimer);
		menuTimer = undefined;
	}

	try {
		await preferences.init();
		await collectMenu(true);
		await files.collectThread(preferences.values['/sort-by-frecency']);
		window.categorySetCategories();
		unsubscribes.push(services.garcon.subscribe(() => {
			if (menuTimer !== undefined) return;
			menuTimer = setTimeout(() => {
				menuTimer = undefined;
				void schedule(async () => {
					await collectMenu();
					refresh();
				}).catch(() => {});
			}, 1000);
		}));
		const preferenceWatch = channel.connect('property-changed', () => preferencesChanged());
		unsubscribes.push(() => channel.disconnect(preferenceWatch));
		unsubscribes.push(services.icons.subscribe(() => {
			icons.clear();
			refresh();
		}));
		context.send('ready');
	} catch (error) {
		cancelMenuReload();
		files.dispose();
		actions.dispose();
		preferences.dispose();
		for (const unsubscribe of unsubscribes.splice(0)) unsubscribe();
		throw error;
	}

	return {
		receive(message: ProgramMessage): Promise<void> {
			return schedule(async () => {
				const data = asRecord(message.payload);
				try {
					switch (message.type) {
						case 'open':
							openWindow(data.expanded !== false, data.toggle === true);
							return;
						case 'view-closed':
							close(false);
							return;
						case 'close':
							close();
							return;
						case 'search':
							window.entryChangedIdle(typeof data.text === 'string' ? data.text : '');
							break;
						case 'set-expanded':
							window.setExpanded(data.expanded === true);
							break;
						case 'select':
							window.selected = typeof data.id === 'string' && window.visibleItems().some(row => row.id === data.id) ? data.id : undefined;
							break;
						case 'category':
							if (typeof data.id === 'string') await window.categoryChanged(data.id);
							break;
						case 'activate': {
							if (typeof data.id === 'string' && window.visibleItems().some(row => row.id === data.id)) window.selected = data.id;
							if (typeof data.text === 'string') window.entryChangedIdle(data.text);
							const success = await window.execute(typeof data.action === 'string' ? data.action : undefined);
							if (success && data.keepOpen !== true) {
								close();
								return;
							}
							break;
						}
						case 'desktop-edit':
						case 'desktop-revert':
						case 'desktop-hide': {
							const row = model.items.find(row => row.id === data.id)?.item;
							if (!row) return;
							if (message.type === 'desktop-edit') {
								await services.launcher.spawn(['xfce-desktop-item-edit', localFileUri(row.path)]);
								return;
							}
							if (data.confirmed !== true) return;
							if (message.type === 'desktop-revert') {
								if (!row.path.startsWith(dataHome + '/applications/')) return;
								await services.fs.unlink(row.path);
							} else {
								const root = dataDirs.find(dir => row.path.startsWith(dir + '/applications/'));
								if (!root) return;
								const path = dataHome + row.path.slice(root.length);
								const original = new TextDecoder().decode(await services.fs.readFile(row.path));
								await services.fs.mkdir(path.slice(0, path.lastIndexOf('/')), true);
								await services.fs.writeFileAtomic(path, new TextEncoder().encode(hideDesktopEntry(original)));
							}
							cancelMenuReload();
							await collectMenu();
							break;
						}
						case 'favorite':
							if (typeof data.id === 'string') {
								const item = model.items.find(row => row.id === data.id || row.item?.id === data.id)?.item;
								if (item) {
									try { await files.favoriteToggle(item.path.split('/').pop()!); }
									catch (error) { console.error('xfce4-appfinder: failed to save favorites:', error); }
								}
							}
							break;
						case 'preferences':
							await actions.init();
							preferencesOpen = true;
							preferencesChanged();
							return;
						case 'preferences-help':
							await services.launcher.openUri('https://docs.xfce.org/xfce/xfce4-appfinder/preferences');
							return;
						case 'preferences-close':
							preferencesOpen = false;
							return;
						case 'action-add': {
							const id = await preferences.actionAdd(actions);
							await actions.reloadNow();
							preferencesChanged();
							context.send('action-added', { id });
							return;
						}
						case 'action-remove':
							if (typeof data.id === 'number' && data.confirmed === true) {
								await preferences.actionRemove(data.id);
								await actions.reloadNow();
							}
							preferencesChanged();
							return;
						case 'action-edit':
							if (typeof data.id === 'number' && typeof data.field === 'string' &&
								(typeof data.value === 'number' || typeof data.value === 'boolean' || typeof data.value === 'string')) {
								await preferences.actionChanged(data.id, data.field, data.value);
							}
							preferencesChanged();
							return;
						case 'clear-history':
							await files.clearCommandHistory();
							break;
						case 'clear-frecency':
							await files.clearFrecencyHistory();
							break;
						case 'setting': {
							if (typeof data.path !== 'string' || !Object.hasOwn(defaults, data.path)) return;
							const path = data.path as Preference;
							if (typeof data.value === 'boolean' || typeof data.value === 'number' || typeof data.value === 'string') {
								await preferences.set(path, data.value);
								if (path === '/hide-category-pane' && preferences.values[path]) window.category = allApplications.id;
							}
							break;
						}
						case 'configure':
							if (typeof data.width === 'number' && data.width > 0) await preferences.set('/last/window-width', Math.trunc(data.width));
							if (window.expanded && typeof data.height === 'number' && data.height > 0) await preferences.set('/last/window-height', Math.trunc(data.height));
							if (typeof data.pane === 'number' && data.pane >= 0) await preferences.set('/last/pane-position', Math.trunc(data.pane));
							break;
						default:
							return;
					}
					refresh();
				} catch (error) {
					onError(error);
				}
			});
		},
		dispose() {
			disposed = true;
			cancelMenuReload();
			open = false;
			files.dispose();
			actions.dispose();
			preferences.dispose();
			for (const unsubscribe of unsubscribes.splice(0)) unsubscribe();
			icons.clear();
		},
	};
}

function asRecord(value: CloneValue | undefined): Record<string, CloneValue> {
	return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, CloneValue> : {};
}


// XfceRc writes Hidden=true in the Desktop Entry group, preserving other groups.
export function hideDesktopEntry(contents: string): string {
	const lines = contents.split('\n');
	const start = lines.findIndex(line => /^\s*\[Desktop Entry\]\s*$/.test(line));
	if (start < 0) throw new Error('Desktop Entry group missing');
	const next = lines.findIndex((line, i) => i > start && /^\s*\[.*\]\s*$/.test(line));
	const end = next < 0 ? lines.length : next;
	const existing = lines.findIndex((line, i) => i > start && i < end && /^\s*Hidden\s*=/.test(line));
	if (existing < 0) lines.splice(start + 1, 0, 'Hidden=true');
	else lines[existing] = 'Hidden=true';
	return lines.join('\n');
}
