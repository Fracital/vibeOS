// Thunar 4.21.7 c5787ce8, thunar/thunar-preferences-dialog.c: the widgets of
// thunar_preferences_dialog_init, thunar_preferences_dialog_response and the
// dialogs it raises (thunar_dialogs_show_error from
// thunar_preferences_dialog_configure, xfce_dialog_show_help), with
// libxfce4ui's XfceNotebook scroll handler (xfce-notebook.c).
// GPL-2.0-or-later; see THUNAR.LICENSE.
//
// View side. The worker (thunar-preferences-dialog.ts) sends the widget tree
// of thunar_preferences_dialog_init as a PrefsDialogSpec and the values of
// its bindings; this file builds it on vgtk and reports widget changes.
// vgtk has no gtk_scale_add_mark and no pango_attr_scale_new: the three
// marks under the delay slider are not drawn and the "Disabled", "Medium"
// and "Long" labels are italic at the normal size.
import { GtkDialog } from '../../vgtk/widgets/window';
import { GtkNotebook, GtkComboBoxText, GtkFrame } from '../../vgtk/widgets/misc';
import { GtkBox } from '../../vgtk/widgets/box';
import { GtkGrid } from '../../vgtk/widgets/grid';
import { GtkLabel } from '../../vgtk/widgets/label';
import { GtkCheckButton } from '../../vgtk/widgets/checkButton';
import { GtkRadioButton } from '../../vgtk/widgets/radioButton';
import { GtkSpinButton } from '../../vgtk/widgets/spinButton';
import { GtkScale } from '../../vgtk/widgets/scale';
import { GtkEntry } from '../../vgtk/widgets/entry';
import { GtkImage } from '../../vgtk/widgets/image';
import { GtkInfoBar } from '../../vgtk/widgets/extra';
import { PangoAttrList, pangoAttrWeightNew, pangoAttrStyleNew, PANGO_WEIGHT_BOLD, PANGO_STYLE_ITALIC } from '../../vgtk/widgets/pangoAttributes';
import type { GtkWidget } from '../../vgtk/widgets/widget';
import type { CloneValue, ProgramMessage, ViewContext } from '../../vgtk/shell';
import { xfceShortcutsEditorNew } from '../libxfce4ui/xfce-shortcuts-editor';
import { xfceMessageDialogNew, runXfceMessageDialog } from '../libxfce4ui/xfce-dialogs.view';
import type { XfceMessageDialogSpec } from '../libxfce4ui/xfce-dialogs';
import { labelSetA11yRelation } from './thunar-gtk-extensions.view';
import { showErrorDialog } from './thunar-dialogs.view';
import { GTK_RESPONSE_HELP, type PrefsDialogSpec, type PrefsWidgetSpec, type PrefsWidgetValue } from './thunar-preferences-dialog';

// thunar_pango_attr_list_bold and thunar_pango_attr_list_small_italic
// (PANGO_SCALE_SMALL has no vgtk attribute)
function attrList(kind: 'bold' | 'small-italic'): PangoAttrList {
	const list = new PangoAttrList();
	list.insert(kind === 'bold' ? pangoAttrWeightNew(PANGO_WEIGHT_BOLD) : pangoAttrStyleNew(PANGO_STYLE_ITALIC));
	return list;
}

interface OpenDialog {dialog: GtkDialog; apply(values: Record<string, PrefsWidgetValue>): void; close(): void}

// The preferences dialogs of one Thunar window view.
export function createPreferencesDialogHost(context: ViewContext): {receive(message: ProgramMessage): boolean; dispose(): void} {
	const dialogs = new Map<number, OpenDialog>();
	let disposed = false;

	// thunar_preferences_dialog_new, gtk_widget_show
	function open(id: number, spec: PrefsDialogSpec, values: Record<string, PrefsWidgetValue>): void {
		if (!context.mountTransient) { context.send('preferences-closed', {id}); return; }
		const send = (type: string, payload: Record<string, CloneValue>) => { if (!disposed && dialogs.has(id)) context.send(type, {id, ...payload}); };
		// the parent is only used to center the dialog (bug #3586); the
		// D-Bus dialog has none
		const dialog = new GtkDialog({title: spec.title, 'icon-name': spec.iconName, resizable: spec.resizable, 'default-width': 480, 'default-height': 460, 'window-position': spec.centerOnParent ? 'center-on-parent' : 'none'});
		for (const [label, iconName, response] of spec.buttons) {
			const button = dialog.addButton(label, response);
			button.setProperty('image', new GtkImage({'icon-name': iconName, 'icon-size': 'button', visible: true}));
		}
		Object.assign(dialog.getActionArea().element.style, {padding: '6px 10px 10px 10px', boxSizing: 'border-box'});

		// xfce_notebook_new
		const notebook = new GtkNotebook({'border-width': spec.notebookBorderWidth, visible: true});
		Object.assign(notebook.element.style, {minWidth: '0', minHeight: '0'});
		notebook.connect('scroll-event', (_sender: unknown, event: WheelEvent) => notebookScroll(notebook, event));
		dialog.getContentArea().packStart(notebook, true, true, 0);

		const setters = new Map<string, ((value: PrefsWidgetValue) => void)[]>();
		const bindSetter = (property: string, setter: (value: PrefsWidgetValue) => void) => setters.set(property, [...setters.get(property) ?? [], setter]);
		const ids = new Map<string, GtkWidget>();
		const groups = new Map<string, GtkRadioButton>();
		const late: (() => void)[] = [];
		// GBinding is_frozen: a transfer from the preference does not echo back
		let applying = false;
		const changed = (property: string, value: PrefsWidgetValue) => { if (!applying) send('preferences-set', {name: property, value}); };

		const build = (node: PrefsWidgetSpec): GtkWidget => {
			let widget: GtkWidget;
			switch (node.type) {
				case 'check': {
					const button = new GtkCheckButton({label: node.label, 'use-underline': true});
					bindSetter(node.bind.property, value => button.setActive(Boolean(value)));
					button.connect('toggled', () => changed(node.bind.property, button.getActive()));
					widget = button;
					break;
				}
				case 'radio': {
					const peer = node.group ? groups.get(node.group) : undefined;
					const button = new GtkRadioButton({label: node.label, 'use-underline': true, ...(peer ? {group: peer} : {})});
					if (node.group && !peer) groups.set(node.group, button);
					bindSetter(node.bind.property, value => button.setActive(node.invert ? !value : Boolean(value)));
					if (!node.oneWay) button.connect('toggled', () => changed(node.bind.property, node.invert ? !button.getActive() : button.getActive()));
					widget = button;
					break;
				}
				case 'label': {
					const label = new GtkLabel({label: '', ...(node.xalign === undefined ? {} : {xalign: node.xalign}), ...(node.yalign === undefined ? {} : {yalign: node.yalign})});
					if (node.markup) label.setMarkup(node.label);
					else label.setProperty('label', node.label);
					if (node.mnemonic) label.setProperty('use-underline', true);
					if (node.attributes) label.setAttributes(attrList(node.attributes));
					if (node.activateLink) label.connect('activate-link', (_sender: unknown, href: string) => {
						// an insensitive GtkLabel gets no button events
						if (!label.getProperty<boolean>('sensitive')) return true;
						if (node.activateLink === 'configure') send('preferences-configure', {});
						// gtk_label_activate_link: gtk_show_uri_on_window
						else send('preferences-open-uri', {uri: href});
						return true;
					});
					if (node.mnemonicWidget || node.a11yFor) late.push(() => {
						const target = ids.get(node.mnemonicWidget ?? node.a11yFor!);
						if (!target) return;
						if (node.a11yFor) labelSetA11yRelation(label, target);
						if (node.mnemonicWidget) label.setProperty('mnemonic-widget', target);
					});
					widget = label;
					break;
				}
				case 'combo': {
					const combo = new GtkComboBoxText({});
					Object.assign(combo.element.style, {minWidth: '0', maxWidth: '100%'});
					for (const [itemId, text] of node.items) combo.append(itemId ?? text, text);
					const rowIds = node.items.map(([itemId]) => itemId);
					bindSetter(node.bind.property, value => {
						if (node.bindProperty === 'active') combo.setProperty('active', Number(value));
						// gtk_combo_box_set_active_id leaves the row unchanged when
						// no row has the id
						else if (rowIds.includes(String(value))) combo.setProperty('active-id', String(value));
					});
					combo.connect('changed', () => {
						if (node.bindProperty === 'active') changed(node.bind.property, combo.getProperty<number>('active'));
						else { const activeId = combo.getProperty<string | undefined>('active-id'); if (activeId !== undefined) changed(node.bind.property, activeId); }
					});
					widget = combo;
					break;
				}
				case 'spin': {
					// gtk_spin_button_new_with_range: page 10 * step, digits 0 for step 1
					const spin = new GtkSpinButton({lower: node.lower, upper: node.upper, step: node.step, digits: 0});
					bindSetter(node.bind.property, value => spin.setValue(Number(value)));
					spin.connect('value-changed', () => changed(node.bind.property, spin.getValue()));
					widget = spin;
					break;
				}
				case 'scale': {
					// gtk_scale_new_with_range: page 10 * step; draw-value FALSE
					// leaves round-digits at -1, so the value is not rounded
					const scale = new GtkScale({min: node.lower, max: node.upper, step: node.step, 'page-increment': 10 * node.step, digits: 0, 'draw-value': node.drawValue});
					bindSetter(node.bind.property, value => scale.setValue(Number(value)));
					scale.connect('value-changed', () => changed(node.bind.property, scale.getValue()));
					widget = scale;
					break;
				}
				case 'entry': {
					// shown by the combo's handler only: showAll must not map it
					const entry = new GtkEntry({'no-show-all': true});
					Object.assign(entry.element.style, {minWidth: '0', maxWidth: '100%'});
					Object.assign(entry.input.style, {minWidth: '0', width: '100%'});
					bindSetter(node.bind.property, value => { if (entry.getText() !== String(value)) entry.setText(String(value)); });
					entry.connect('changed', () => changed(node.bind.property, entry.getText()));
					late.push(() => {
						const combo = ids.get(node.visibleWhen.combo) as GtkComboBoxText | undefined;
						entry.setVisible(node.visible || (!!combo && node.visibleWhen.active.includes(combo.getProperty<number>('active'))));
						combo?.connect('changed', () => entry.setVisible(node.visibleWhen.active.includes(combo.getProperty<number>('active'))));
					});
					widget = entry;
					break;
				}
				case 'image': {
					const image = new GtkImage({'icon-name': node.iconName, 'pixel-size': node.pixelSize, 'no-show-all': true});
					late.push(() => {
						image.setVisible(node.visible);
						const combo = ids.get(node.visibleWhen.combo) as GtkComboBoxText | undefined;
						combo?.connect('changed', () => image.setVisible(!node.visibleWhen.notActive.includes(combo.getProperty<number>('active'))));
					});
					widget = image;
					break;
				}
				case 'box': {
					const box = new GtkBox({orientation: node.orientation, spacing: node.spacing, homogeneous: node.homogeneous ?? false});
					for (const {child, expand, fill} of node.children) box.packStart(build(child), expand, fill, 0);
					widget = box;
					break;
				}
				case 'grid': {
					const grid = new GtkGrid({'column-spacing': node.columnSpacing, 'row-spacing': node.rowSpacing, 'column-homogeneous': node.columnHomogeneous ?? false});
					Object.assign(grid.element.style, {minWidth: '0', maxWidth: '100%', boxSizing: 'border-box'});
					for (const {child, left, top, width, height} of node.cells) grid.attach(build(child), left, top, width, height);
					widget = grid;
					break;
				}
				case 'infobar': {
					const infobar = new GtkInfoBar({'message-type': node.messageType, 'border-width': node.borderWidth});
					infobar.getContentArea().add(build(node.child));
					widget = infobar;
					break;
				}
				case 'shortcuts': {
					// xfce_shortcuts_editor_new over the five entry tables; a
					// changed entry is gtk_accel_map_change_entry
					widget = xfceShortcutsEditorNew(node.sections.map(section => ({name: section.name, entries: section.entries.map(entry => ({
						path: entry.path, label: entry.label, defaultAccel: entry.defaultAccel, hasCallback: entry.hasCallback,
						...(entry.path && node.accels[entry.path] !== undefined ? {currentAccel: node.accels[entry.path]} : {}),
					}))})), {
						changed: (path, accel) => send('preferences-accel-changed', {path, accel}),
						host: {...(context.mountTransient ? {mountTransient: context.mountTransient} : {}), ...(context.keyboardGrab ? {keyboardGrab: context.keyboardGrab} : {})},
					});
					break;
				}
			}
			if (node.id) ids.set(node.id, widget);
			if (node.tooltip !== undefined) widget.setProperty('tooltip-text', node.tooltip);
			if (node.hexpand) widget.setProperty('hexpand', true);
			if (node.halign) widget.setProperty('halign', node.halign);
			if (node.marginStart !== undefined) widget.setProperty('margin-start', node.marginStart);
			if (node.marginTop !== undefined) widget.setProperty('margin-top', node.marginTop);
			if (node.marginBottom !== undefined) widget.setProperty('margin-bottom', node.marginBottom);
			if (node.sensitive === false) widget.setSensitive(false);
			const source = node.sensitiveFrom;
			if (source && 'property' in source) bindSetter(source.property, value => widget.setSensitive(Boolean(value)));
			else if (source) late.push(() => {
				const from = ids.get(source.widget) as GtkCheckButton | undefined;
				if (!from) return;
				widget.setSensitive(from.getActive());
				from.connect('toggled', () => widget.setSensitive(from.getActive()));
			});
			return widget;
		};

		for (const page of spec.pages) {
			const vbox = new GtkBox({orientation: 'vertical', 'border-width': page.borderWidth, spacing: page.spacing});
			Object.assign(vbox.element.style, {minWidth: '0', minHeight: '0', overflowY: 'auto', boxSizing: 'border-box'});
			notebook.appendPage(vbox, new GtkLabel({label: page.label, visible: true}));
			for (const frameSpec of page.frames) {
				const frame = new GtkFrame({'border-width': 0, 'shadow-type': frameSpec.shadow});
				if (frameSpec.label !== undefined) {
					const label = new GtkLabel({label: frameSpec.label});
					label.setAttributes(attrList('bold'));
					frame.setLabelWidget(label);
				}
				frame.add(build(frameSpec.child));
				vbox.packStart(frame, frameSpec.expand, true, 0);
			}
		}

		const apply = (next: Record<string, PrefsWidgetValue>) => {
			applying = true;
			try { for (const [property, value] of Object.entries(next)) for (const setter of setters.get(property) ?? []) setter(value); }
			finally { applying = false; }
		};
		// G_BINDING_SYNC_CREATE, then the handlers connected after it
		apply(values);
		for (const run of late) run();

		let closed = false, release: () => void = () => {};
		const close = () => {
			if (closed) return;
			closed = true;
			dialogs.delete(id);
			release();
			dialog.destroy();
			if (!disposed) context.send('preferences-closed', {id});
		};
		// thunar_preferences_dialog_response
		dialog.connect('response', (_sender: unknown, response: number) => {
			if (response === GTK_RESPONSE_HELP) send('preferences-help', {});
			else close();
		});
		// the window's view went away with its transient children
		dialog.connect('destroy', () => close());
		dialogs.set(id, {dialog, apply, close});
		try { release = context.mountTransient(dialog); dialog.present(); }
		catch (error) { close(); throw error; }
	}

	// xfce-notebook.c xfce_notebook_scroll_event. GtkNotebook's event window
	// covers the tab strip only, so the content does not switch pages.
	function notebookScroll(notebook: GtkNotebook, event: WheelEvent): boolean {
		const header = event.target instanceof Element ? event.target.closest('.g-header') : null;
		if (!header || header.parentElement !== notebook.element) return false;
		if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return false;
		const forward = event.deltaY > 0 || (event.deltaY === 0 && event.deltaX > 0);
		const backward = event.deltaY < 0 || (event.deltaY === 0 && event.deltaX < 0);
		const page = notebook.getCurrentPage();
		// gtk_notebook_next_page and _prev_page stop at the ends
		if (forward && page + 1 < notebook.getNPages()) notebook.setCurrentPage(page + 1);
		else if (backward && page > 0) notebook.setCurrentPage(page - 1);
		return true;
	}

	return {
		receive(message: ProgramMessage): boolean {
			if (disposed) return false;
			const data = (message.payload ?? {}) as Record<string, unknown>;
			const id = typeof data.id === 'number' ? data.id : -1;
			switch (message.type) {
				case 'preferences-dialog': open(id, data.spec as PrefsDialogSpec, data.values as Record<string, PrefsWidgetValue>); return true;
				case 'preferences-values': dialogs.get(id)?.apply(data.values as Record<string, PrefsWidgetValue>); return true;
				case 'preferences-error':
					// thunar_dialogs_show_error, run while the preferences stay open
					if (dialogs.has(id)) showErrorDialog(context, String(data.primary), String(data.secondary), () => {});
					return true;
				case 'preferences-message': {
					// xfce_dialog_show_help's question and its error dialog
					const qid = Number(data.qid);
					const respond = (response: number) => { if (!disposed) context.send('preferences-message-response', {qid, response}); };
					if (!context.mountTransient || !dialogs.has(id)) { respond(-4); return true; }
					const mount = context.mountTransient;
					const {dialog} = xfceMessageDialogNew(data.spec as XfceMessageDialogSpec, {toggled: active => { if (!disposed) context.send('preferences-message-toggled', {qid, active}); }});
					void runXfceMessageDialog(dialog, d => { mount(d); }).then(respond);
					return true;
				}
			}
			return false;
		},
		dispose(): void {
			disposed = true;
			for (const open of [...dialogs.values()]) open.close();
		},
	};
}
