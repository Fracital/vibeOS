// xfce4-settings/common/resources/appearance-dialog.glade and
// dialogs/appearance-settings/main.c, aacc6077e924fc0947b906b5a45e1d86526bb6a1.
// Copyright (c) 2008 Stephan Arts, Jannis Pohlmann. GPL-2.0-or-later.
// Style/Icons/Fonts/Settings widget slice. Guest file/font choosers and
// composite Cairo icon cells remain pending. No production registration.
import {
	GtkBox, GtkButton, GtkCheckButton, GtkDialog, GtkFontButton, GtkLabel,
	GtkListStore, GtkNotebook, GtkScrolledWindow, GtkSwitch, GtkTreeView,
	GtkTreeViewColumn, type ViewContext, type ViewProgram,
} from '../../../vgtk';
import { bindings, type BindingPath, type ThemeRow } from './main';

const escapeMarkup=(s:string)=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
type ThemeSnapshot = {rows: ThemeRow[]; selected?: string};

const appearanceCss = `
.vgtk-theme .xfce4-appearance-list-frame:not([hidden]),
.xfce4-appearance-list-frame:not([hidden]) {
	display: flex;
	flex-direction: column;
	width: 100%;
	box-sizing: border-box !important;
	gap: 0 !important;
	min-height: 0;
}
.vgtk-theme .xfce4-appearance-list-scroll,
.xfce4-appearance-list-scroll {
	width: 100%;
	margin: 0 !important;
	border: 1px solid var(--vgtk-color-borders, #cfd6e6);
	border-bottom: none;
	border-radius: 2px 2px 0 0;
	background-color: var(--vgtk-color-theme_base_color, var(--gtk-base, #ffffff));
	box-sizing: border-box !important;
}
.vgtk-theme .xfce4-appearance-inline-toolbar:not([hidden]),
.xfce4-appearance-inline-toolbar:not([hidden]) {
	display: flex;
	flex-direction: row;
	align-items: center;
	width: 100%;
	margin: 0 !important;
	padding: 4px 6px;
	box-sizing: border-box !important;
	background-color: var(--vgtk-color-theme_bg_color, var(--gtk-bg, #eceff1));
	border: 1px solid var(--vgtk-color-borders, #cfd6e6);
	border-radius: 0 0 2px 2px;
}
.vgtk-theme .xfce4-appearance-inline-toolbar > button,
.xfce4-appearance-inline-toolbar > button {
	min-height: 26px;
	min-width: 0;
	padding: 2px 10px;
	box-sizing: border-box !important;
}
.vgtk-theme .xfce4-appearance-sync-row:not([hidden]),
.xfce4-appearance-sync-row:not([hidden]) {
	display: flex;
	flex-direction: row;
	align-items: center;
	justify-content: space-between;
	width: 100%;
	min-width: 0;
	gap: 12px;
	box-sizing: border-box !important;
}
.vgtk-theme .xfce4-appearance-sync-labels:not([hidden]),
.xfce4-appearance-sync-labels:not([hidden]) {
	display: flex !important;
	flex-direction: row;
	flex-wrap: wrap;
	align-items: baseline;
	flex: 1 1 0 !important;
	min-width: 0 !important;
	row-gap: 2px;
	column-gap: 4px;
}
.vgtk-theme .xfce4-appearance-link-button,
.xfce4-appearance-link-button {
	color: var(--vgtk-color-link_color, #5294e2) !important;
	text-decoration: underline !important;
	background: transparent !important;
	border: none !important;
	box-shadow: none !important;
	padding: 0 !important;
	margin: 0 !important;
	min-width: 0 !important;
	min-height: 0 !important;
	height: auto !important;
	font: inherit !important;
	cursor: pointer;
}
.vgtk-theme .xfce4-appearance-link-button:hover,
.xfce4-appearance-link-button:hover {
	opacity: 0.85;
}
.vgtk-theme .xfce4-appearance-dialog .dialog-action-area,
.xfce4-appearance-dialog .dialog-action-area {
	padding: 6px 12px 12px 12px !important;
	gap: 8px;
	box-sizing: border-box;
}
.vgtk-theme .xfce4-appearance-dialog .dialog-action-area > button,
.xfce4-appearance-dialog .dialog-action-area > button {
	min-width: 72px;
	flex: 0 0 auto;
}
`;

function ensureAppearanceStyle(doc: Document | null): void {
	const head = doc?.head;
	if (!head || typeof head.querySelector !== 'function') return;
	if (head.querySelector('style[data-xfce4-appearance-css]')) return;
	const style = doc.createElement('style');
	style.setAttribute('data-xfce4-appearance-css', '');
	style.textContent = appearanceCss;
	head.append(style);
}

export function createAppearanceView(context: ViewContext): ViewProgram {
	const dialog = new GtkDialog({title:'Appearance', visible:true, decorated:false});
	dialog.addCssClass('xfce4-appearance-dialog');
	ensureAppearanceStyle(dialog.element.ownerDocument);
	dialog.element.style.width = '100%';
	dialog.element.style.height = '100%';
	dialog.element.style.minWidth = '0';
	dialog.element.style.minHeight = '0';
	const content = dialog.getContentArea();
	content.element.style.minHeight = '0';
	content.element.style.minWidth = '0';
	const notebook = new GtkNotebook({visible:true, 'margin-start':6, 'margin-end':6, 'margin-top':6, 'margin-bottom':6});
	notebook.element.style.minHeight = '0';
	notebook.element.style.minWidth = '0';
	content.packStart(notebook,true,true);
	dialog.addButton('Help',-11);
	dialog.addButton('Close',-7);
	dialog.connect('response',(_,response) => response === -11 ? context.send('help') : context.requestClose());

	const bound = new Map<BindingPath, (value:boolean|string)=>void>();
	let applying = false;
	function sendBinding(path:BindingPath, value:boolean|string):void {
		if (!applying) context.send('set-property',{path,value});
	}
	function page(label:string):GtkBox {
		const box = new GtkBox({orientation:'vertical',spacing:6,visible:true,
			'margin-start':6,'margin-end':6,'margin-top':6,'margin-bottom':6});
		Object.assign(box.element.style, {minHeight:'0', minWidth:'0', overflowY:'auto', overflowX:'hidden'});
		notebook.appendPage(box,label);
		return box;
	}
	function themeList(container:GtkBox, kind:'ui'|'icon') {
		const model = new GtkListStore(['string','string','string']);
		const tree = new GtkTreeView({model,visible:true,'headers-visible':false,'tooltip-column':2});
		const column = new GtkTreeViewColumn({markupColumn:1,expand:true});
		tree.appendColumn(column);
		const frame = new GtkBox({orientation:'vertical',spacing:0,visible:true});
		frame.addCssClass('xfce4-appearance-list-frame');
		const scroll = new GtkScrolledWindow({visible:true,'hscrollbar-policy':'never','vscrollbar-policy':'automatic'});
		scroll.addCssClass('xfce4-appearance-list-scroll');
		scroll.add(tree);
		frame.packStart(scroll,true,true);
		let updating=false;
		tree.connect('selection-changed',()=>{
			if(updating)return;
			const path=tree.getSelectedPaths()[0];const iter=path&&model.getIter(path);
			if(iter)context.send(kind==='ui'?'select-ui-theme':'select-icon-theme',model.get<string>(iter,0));
		});
		const buttons = new GtkBox({orientation:'horizontal',visible:true});
		buttons.addCssClass('inline-toolbar');
		buttons.addCssClass('xfce4-appearance-inline-toolbar');
		const add = new GtkButton({label:'Add',visible:true});
		add.connect('clicked',()=>context.send('install-theme',kind));
		buttons.packStart(add,false,false);
		frame.packStart(buttons,false,true);
		container.packStart(frame,true,true);
		return {
			model,
			update(snapshot:ThemeSnapshot) {
				updating=true;
				try{
					tree.unselectAll();model.clear();
					for(const row of snapshot.rows){
						const iter=model.append([row.name,'<b>'+escapeMarkup(row.displayName)+'</b>\n'+escapeMarkup(row.description),row.comment]);
						if(row.name===snapshot.selected)tree.selectPath(model.getPath(iter));
					}
				}finally{updating=false;}
			},
		};
	}
	// Style: exact label and boolean binding, default off. The custom URI
	// xfwm4-settings: is not yet supported by GtkLabel's safe markup links.
	// Use a local GtkButton action (never browser navigation) until that API lands.
	const stylePage = page('Style');
	const style = themeList(stylePage,'ui');
	const syncRow = new GtkBox({orientation:'horizontal',visible:false,hexpand:true,'margin-top':8});
	syncRow.addCssClass('xfce4-appearance-sync-row');
	const labelBox = new GtkBox({orientation:'horizontal',spacing:4,visible:true,halign:'start',valign:'center'});
	labelBox.addCssClass('xfce4-appearance-sync-labels');
	labelBox.packStart(new GtkLabel({label:'Set matching',visible:true}),false,false);
	const link = new GtkButton({label:'Xfwm4 theme',relief:'none',visible:true});
	link.addCssClass('xfce4-appearance-link-button');
	link.element.style.textDecoration = 'underline';
	link.element.style.color = 'var(--vgtk-color-link_color, #5294e2)';
	link.connect('clicked',()=>context.send('xfwm4-link'));
	labelBox.packStart(link,false,false);
	labelBox.packStart(new GtkLabel({label:'if there is one',visible:true}),false,false);
	syncRow.packStart(labelBox,true,true);
	const sync = new GtkSwitch({active:false,visible:true,valign:'center'});
	sync.element.style.flexShrink = '0';
	sync.element.setAttribute('aria-label','Set matching Xfwm4 theme if there is one');
	syncRow.packEnd(sync,false,false);
	stylePage.packStart(syncRow,false,true);
	sync.connect('notify::active',()=>sendBinding('/Xfce/SyncThemes',sync.getActive()));
	bound.set('/Xfce/SyncThemes',value=>sync.setActive(value === true));

	const icons = themeList(page('Icons'),'icon');
	const fonts = page('Fonts');
	for (const [index, [path,label,title]] of ([
		['/Gtk/FontName','Default Font','Select a default font'],
		['/Gtk/MonospaceFontName','Default Monospace Font','Select a default monospace font'],
	] as const).entries()) {
		const heading = new GtkLabel({label,visible:true,xalign:0,'margin-top':index > 0 ? 6 : 0});
		heading.element.style.fontWeight = 'bold';
		fonts.packStart(heading,false,true);
		const button = new GtkFontButton({title,visible:true,'margin-start':12});
		button.connect('choose-font',()=>context.send('choose-font',{path,current:button.getFontName()}));
		button.connect('font-set',()=>sendBinding(path,button.getFontName()));
		fonts.packStart(button,false,true);
		bound.set(path,value=>button.setFontName(String(value)));
	}

	const settings = page('Settings');
	const settingsHeading = new GtkLabel({label:'Menus and Buttons',visible:true,xalign:0});
	settingsHeading.element.style.fontWeight = 'bold';
	settings.packStart(settingsHeading,false,true);
	for (const [path,label] of [
		['/Gtk/ButtonImages','Show images on buttons'],
		['/Gtk/MenuImages','Show images in menus'],
		['/Gtk/CanChangeAccels','Enable editable accelerators'],
		['/Gtk/DialogsUseHeader','Enable header bars in dialogs'],
	] as const) {
		const check = new GtkCheckButton({label,visible:true,halign:'start','margin-start':12});
		check.connect('toggled',()=>sendBinding(path,check.getActive()));
		settings.packStart(check,false,true);
		bound.set(path,value=>check.setActive(value === true));
	}
	let error:GtkDialog|undefined;
	let errorRelease:(()=>void)|undefined;
	function showError(message:string):void {
		errorRelease?.();
		errorRelease = undefined;
		error?.destroy();
		error = new GtkDialog({title:'Appearance',modal:true,visible:true});
		error.getContentArea().add(new GtkLabel({label:message,visible:true,wrap:true}));
		error.addButton('Close',-7);
		error.connect('response',()=>{errorRelease?.();errorRelease=undefined;error?.destroy();error=undefined;});
		errorRelease = context.mountTransient?.(error);
		if (!errorRelease) context.root.append(error.element);
		error.present();
	}
	context.root.append(dialog.element);
	dialog.show();
	context.send('ready');
	return {
		receive({type,payload}) {
			if (type === 'ui-themes') style.update(payload as ThemeSnapshot);
			else if (type === 'icon-themes') icons.update(payload as ThemeSnapshot);
			else if (type === 'sync-visible') syncRow.setVisible(payload === true);
			else if (type === 'property') {
				const {path,value} = payload as {path:BindingPath;value:boolean|string};
				if (!Object.hasOwn(bindings,path)) return;
				applying = true;
				try { bound.get(path)?.(value); } finally { applying = false; }
			} else if (type === 'error' && typeof payload === 'string') showError(payload);
		},
		dispose() {errorRelease?.();errorRelease=undefined;error?.destroy();dialog.destroy();style.model.dispose();icons.model.dispose();},
	};
}
