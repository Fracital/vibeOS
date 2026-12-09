// xfce4-appfinder src/main.c and appfinder-window.c, 1ce6be94.
// Worker lifecycle and structured message adapter for vgtk.
// No D-Bus name is acquired here until the opt-in shell host owns appfinder routing.

import type { CloneValue, ProgramMessage, WorkerContext, WorkerProgram } from '../../vgtk';
import { XfceAppfinderActions } from './appfinder-actions';
import { localFileUri, itemTooltip, XfceAppfinderModel, ModelFiles, type ModelItem } from './appfinder-model';
import { XfceAppfinderCategoryModel, allApplications } from './appfinder-category-model';
import { XfceAppfinderPreferences, XfceHelpRc, defaults, findProgramInPath, helpUri, iconSizes, isBoundPath, type Preference } from './appfinder-preferences';
import { XfceAppfinderWindow, shellParseArgv } from './appfinder-window';
import { editCommandLine } from './appfinder-window-ui';
import type { Variant } from '../../vgtk/platform';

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
	// window->last_window_height: the expanded height saved while collapsed
	let lastWindowHeight: number | undefined;
	// window->image: a new window starts with icon_find
	let lastImage = { icon: 'edit-find-symbolic', size: 32 };
	let menuTimer: ReturnType<typeof setTimeout> | undefined;
	const icons = new Map<string, Promise<string | undefined>>();
	const unsubscribes: (() => void)[] = [];
	const onError = (error: unknown) => {
		if (!disposed) context.send('error', error instanceof Error ? error.message : String(error));
	};
	const preferences = new XfceAppfinderPreferences(channel, path => {
		// property_changed puts the side pane cursor on row 0, which runs
		// category_changed (refilter, and /last/category when remembered).
		if (path === '/hide-category-pane' && preferences.values[path]) {
			void schedule(async () => {
				await window.categoryChanged(allApplications.id);
				refresh();
			}).catch(() => {});
		}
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

	const displayScale = () => services.display.monitors().find(monitor => monitor.id === services.display.activeMonitor())?.scale ?? 1;
	function iconThemeChanged(): void {
		icons.clear();
		refresh();
	}

	function lookup(name: string | undefined, size: number, modelFallback = false): Promise<string | undefined> {
		const scale = displayScale();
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
					const icon = await services.icons.lookup(candidate, size, scale, { gicon: true });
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
		// item_changed and entry_changed_idle: a desktop row (or the desktop item
		// for the typed command) shows its 48 px icon, nothing selected shows
		// the 32 px find icon, and a command row has no large icon, so the
		// image stays as it was.
		const commandItem = !window.expanded && window.text ? model.getIconForCommand(window.text) : undefined;
		if (window.expanded) {
			if (!selected) lastImage = { icon: 'edit-find-symbolic', size: 32 };
			else if (selected.item) lastImage = { icon: rowIcon(selected), size: 48 };
		} else lastImage = commandItem?.item ? { icon: rowIcon(commandItem), size: 48 } : { icon: 'edit-find-symbolic', size: 32 };
		const imageIcon = lastImage.icon;
		const imageSize = lastImage.size;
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
			// drag_begin without a selection: gtk_drag_set_icon_name at the
			// DND size (32 px).
			lookup('dialog-error-symbolic', 32).then(url => ({ id: 'dnd:dialog-error-symbolic', url })),
		]).then(results => {
			if (!disposed && open && generation === iconGeneration) context.send('icons', { generation, results });
		}).catch(onError);
	}

	// The preferences dialog sees channel signals in order. selfWrite is the
	// property a dialog binding is writing (C blocks that binding's channel
	// handler); blockActions is action_save's g_signal_handler_block.
	let selfWrite: string | undefined;
	let blockActions = false;
	let helpPending: string | undefined;
	let preferencesQueue: Promise<void> = Promise.resolve();
	const helpRc = new XfceHelpRc(services.fs, services.env);
	function preferencesSend(payload: () => Promise<Record<string, unknown>> | Record<string, unknown>): void {
		preferencesQueue = preferencesQueue.then(async () => {
			const value = await payload();
			if (preferencesOpen && !disposed) context.send('preferences', value as unknown as CloneValue);
		}).catch(onError);
	}

	function preferencesForward(path: string, value: Variant | undefined): void {
		if (!preferencesOpen || disposed || !isBoundPath(path)) return;
		const self = path === selfWrite;
		const blocked = path === '/actions' && blockActions;
		preferencesSend(async () => ({
			kind: 'property', path, value: value ?? null, self, blocked,
			fields: path === '/actions' && !blocked ? await preferences.actionFieldValues(value) : undefined,
		}));
	}

	async function preferencesActionSave(ids: unknown): Promise<void> {
		if (!Array.isArray(ids) || !ids.every(id => Number.isInteger(id))) return;
		blockActions = true;
		try { await preferences.actionSave(ids as number[]); } finally { blockActions = false; }
	}

	// libxfce4ui xfce_dialog_show_help_uri: xfce-open from PATH through
	// xfce_spawn_command_line, else gtk_show_uri_on_window.
	async function showHelpUri(uri: string): Promise<void> {
		try {
			const program = await findProgramInPath(services.fs, services.env, 'xfce-open');
			if (program) await services.launcher.spawn(shellParseArgv(program + " --launch WebBrowser '" + uri + "'"));
			else await services.launcher.openUri(uri);
		} catch (error) {
			preferencesSend(() => ({ kind: 'help-error', message: error instanceof Error ? error.message : String(error) }));
		}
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
		// a new window creates a new GtkTreeModelSort over the shared model
		window.resetView();
		lastImage = { icon: 'edit-find-symbolic', size: 32 };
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
			const menu = await services.garcon.load(undefined, { pool: true });
			const selected = model.items.find(row => row.id === window.selected);
			// garcon_menu_item_get_element_visible needs TryExec and Exec in PATH.
			await model.resolvePrograms(menu, services.fs, services.env);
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
		const menuInit = collectMenu(true);
		await preferences.init();
		await Promise.all([menuInit, files.collectThread(preferences.values['/sort-by-frecency'])]);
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
		const preferenceWatch = channel.connect('property-changed-variant', (_, path, value) => preferencesForward(path, value));
		unsubscribes.push(() => channel.disconnect(preferenceWatch));
		unsubscribes.push(services.icons.subscribe(iconThemeChanged));
		let scale = displayScale();
		unsubscribes.push(services.display.subscribe(() => {
			const next = displayScale();
			if (next === scale) return;
			scale = next;
			iconThemeChanged();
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
							// a new XfceAppfinderWindow reads /last/window-height again
							if (!open) lastWindowHeight = undefined;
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
							// set_expanded (FALSE) on a visible window keeps its height
							if (data.expanded !== true && typeof data.height === 'number' && data.height > 0) lastWindowHeight = Math.trunc(data.height);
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
							if (typeof data.action === 'string') {
								await window.launchAction(data.action);
								break;
							}
							// The view only knows its own selection; launch sensitivity
							// follows item_changed and entry_changed_idle as in refresh.
							const canLaunch = window.expanded ? window.selected !== undefined : window.text.length > 0;
							const { result, icon } = await window.execute(canLaunch);
							if (icon) context.send('entry-icon', icon);
							// window_execute (window, close_on_succeed); the popup's Launch passes FALSE.
							if (result && data.keepOpen !== true) {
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
							// xfce_dialog_show_error from popup_menu_edit and popup_menu_revert
							const desktopError = async (primary: string, secondary: string) => context.send('desktop-error', {
								primary, secondary, icon: await lookup('dialog-error', 48), buttonIcon: await lookup('window-close-symbolic', 16),
							});
							if (message.type === 'desktop-edit') {
								// xfce_appfinder_window_popup_menu_edit: g_spawn_command_line_async
								try {
									await services.launcher.spawn(shellParseArgv(editCommandLine(localFileUri(row.path))));
								} catch (error) {
									await desktopError('Failed to launch desktop item editor', error instanceof Error ? error.message : String(error));
								}
								return;
							}
							if (data.confirmed !== true) {
								// the view runs xfce_dialog_confirm with these icons
								context.send('desktop-confirm', {
									id: String(data.id), action: message.type === 'desktop-revert' ? 'revert' : 'hide',
									icon: await lookup('dialog-question', 48),
									buttonIcon: message.type === 'desktop-revert' ? await lookup('document-revert-symbolic', 16) : undefined,
								});
								return;
							}
							if (message.type === 'desktop-revert') {
								if (!row.path.startsWith(dataHome + '/applications/')) return;
								try {
									await services.fs.unlink(row.path);
								} catch (error) {
									await desktopError('Failed to remove desktop file', row.path + ': ' + strerror(error));
									return;
								}
							} else {
								const root = dataDirs.find(dir => row.path.startsWith(dir + '/applications/'));
								if (!root) return;
								const path = dataHome + row.path.slice(root.length);
								// popup_menu_hide reports nothing; XfceRc failures stay silent
								try {
									const original = new TextDecoder().decode(await services.fs.readFile(row.path));
									await services.fs.mkdir(path.slice(0, path.lastIndexOf('/')), true);
									await services.fs.writeFileAtomic(path, new TextEncoder().encode(hideDesktopEntry(original)));
								} catch (error) {
									console.warn('xfce4-appfinder: failed to hide ' + row.path + ':', error);
									return;
								}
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
							// xfce_appfinder_window_preferences preloads the actions so
							// the defaults exist; a second click presents the dialog.
							await actions.init();
							// preferences->appfinder: the window that asks becomes the
							// attached one and keeps open until the dialog goes.
							if (open) context.send('keep-open', { value: true });
							if (!preferencesOpen) {
								preferencesOpen = true;
								preferencesSend(async () => ({ kind: 'open', properties: await preferences.snapshot() }));
							} else preferencesSend(() => ({ kind: 'open', properties: {} }));
							return;
						case 'preferences-help':
							helpPending = helpUri(services.env, 'xfce4-appfinder', 'preferences');
							if (await helpRc.autoOnline()) await showHelpUri(helpPending);
							else preferencesSend(() => ({ kind: 'help', uri: helpPending! }));
							return;
						case 'preferences-help-open':
							if (helpPending) await showHelpUri(helpPending);
							return;
						case 'preferences-help-auto':
							await helpRc.setAutoOnline(data.active === true);
							return;
						case 'preferences-icons': {
							const keys = Array.isArray(data.icons) ? data.icons.filter((key): key is string => typeof key === 'string' && key.includes('@')) : [];
							const results = await Promise.all(keys.map(async id => ({ id, url: await lookup(id.slice(0, id.lastIndexOf('@')), Number(id.slice(id.lastIndexOf('@') + 1))) })));
							preferencesSend(() => ({ kind: 'icons', results }));
							return;
						}
						case 'preferences-close':
							// xfce_appfinder_preferences_response: keep_open (FALSE)
							// on the attached window, if it still exists.
							if (preferencesOpen && open) context.send('keep-open', { value: false });
							preferencesOpen = false;
							return;
						case 'action-add': {
							const id = await preferences.actionAdd(actions);
							preferencesSend(() => ({ kind: 'add', id }));
							return;
						}
						case 'action-save':
							await preferencesActionSave(data.ids);
							return;
						case 'action-remove':
							if (typeof data.id === 'number' && Number.isInteger(data.id)) {
								await preferences.actionRemove(data.id);
								await preferencesActionSave(data.ids);
							}
							return;
						case 'action-edit':
							if (typeof data.id === 'number' && typeof data.field === 'string' &&
								(typeof data.value === 'number' || typeof data.value === 'boolean' || typeof data.value === 'string')) {
								selfWrite = '/actions/action-' + data.id + '/' + data.field;
								try { await preferences.actionChanged(data.id, data.field, data.value); } finally { selfWrite = undefined; }
							}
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
								selfWrite = path;
								// The preferences watch handles /hide-category-pane like property_changed.
							try { await preferences.set(path, data.value); } finally { selfWrite = undefined; }
							}
							break;
						}
						case 'icon-theme-changed':
							// the page owns the process-local GTK theme, including
							// gtk-application-prefer-dark-theme.
							iconThemeChanged();
							return;
						case 'collapsed-resize':
							// window_state_event: a sensible width, 80 high (the WM corrects it)
							context.send('resize', { width: preferences.values['/last/window-width'], height: 80 });
							return;
						case 'configure':
							if (typeof data.width === 'number' && data.width > 0) await preferences.set('/last/window-width', Math.trunc(data.width));
							// xfce_appfinder_window_unmap: a collapsed window saves last_window_height
							if (typeof data.height === 'number' && data.height > 0) {
								// (init reads it from /last/window-height, so an unexpanded
								// window writes that value back)
								const height = window.expanded ? Math.trunc(data.height) : lastWindowHeight ?? preferences.values['/last/window-height'];
								await preferences.set('/last/window-height', height);
							}
							if (typeof data.pane === 'number' && data.pane >= 0) await preferences.set('/last/pane-position', Math.trunc(data.pane));
							// unmap writes the pane position every time, creating the
							// property with the glade default when it was never moved.
							else if (data.unmap === true) await preferences.set('/last/pane-position', preferences.values['/last/pane-position']);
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


// g_strerror for the errno values a failed g_unlink reports.
const errnoText: Record<string, string> = {
	ENOENT: 'No such file or directory', EACCES: 'Permission denied', EPERM: 'Operation not permitted',
	EISDIR: 'Is a directory', EROFS: 'Read-only file system', EBUSY: 'Device or resource busy', ENOTDIR: 'Not a directory',
};
export function strerror(error: unknown): string {
	const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
	if (typeof code === 'string' && Object.hasOwn(errnoText, code)) return errnoText[code];
	return error instanceof Error ? error.message : String(error);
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
