// xfwm4 4.20, settings-dialogs/xfwm4-settings.c and xfwm4-dialog.glade, 7cadce332.
// GPL-2.0-or-later. Shared vgtk owns rendering; the missing GTK/libxfce4ui
// widgets are explicit dependencies, not substituted HTML controls.
import { GtkButton, GtkDialog, GtkImage, GtkLabel, GtkFontButton, GtkFontChooserDialog, GtkListStore, GtkScrolledWindow, GtkTreeView, GtkTreeViewColumn,
	type ViewContext } from '../../vgtk/index.ts';
import { DialogView, box, frame, label } from './dialog-view.ts';
import { XfwmSettings, doubleClickValues, titleAlignValues, type Theme, type ShortcutRow } from './xfwm4-settings.ts';
import { TitlebarLayout } from './titlebar-layout.ts';
import { DialogPresenter, acceleratorLabel, type DialogContext } from './shortcut-dialog.ts';
import type { FontFamily } from '../../vgtk/platform/choosers.ts';

export class XfwmSettingsView extends DialogView {
	private themes: Theme[] = [];
	private readonly themeStore = new GtkListStore(['s']);
	private readonly themeTree = new GtkTreeView({model: this.themeStore, 'headers-visible': false});
	private readonly shortcutStore = new GtkListStore(['s', 's', 's']);
	private readonly shortcutTree = new GtkTreeView({model: this.shortcutStore, 'selection-mode': 'multiple'});
	private readonly presenter: DialogPresenter;
	private readonly font: GtkFontButton;
	private editing = false;
	private validation?: {feature: string; shortcut: string; resolve: (accepted: boolean) => void};

	constructor(context: ViewContext) {
		super(context);
		this.presenter = new DialogPresenter(context as DialogContext);

		// Style tab
		const style = this.page('_Style', false);
		this.themeTree.appendColumn(new GtkTreeViewColumn({textColumn: 0}));
		const themeScroll = new GtkScrolledWindow({'width-request':200});
		themeScroll.add(this.themeTree);
		style.setProperty('spacing',12);
		style.packStart(frame('The_me', themeScroll));
		this.themeTree.connect('selection-changed', () => {
			const selected = this.themeTree.getSelectedPaths()[0];
			const theme = selected && this.themes[selected[0]];
			if (theme) this.set('theme', theme.name);
		});
		const styleOptions = box();
		const font = this.font = new GtkFontButton();
		font.connect('choose-font', () => this.context.send('font-list'));
		font.connect('font-set', () => this.set('title_font', font.getFontName()));
		this.updateWith(values => font.setFontName(String(values.title_font)));
		styleOptions.packStart(frame('Title fon_t', font));
		const alignment = box();
		this.combo(alignment, 'title_alignment', titleAlignValues);
		styleOptions.packStart(frame('Title _alignment', alignment));
		const layout = box();
		layout.packStart(label('Click and drag the buttons to change the layout'));
		const titlebar = new TitlebarLayout(value => this.set('button_layout', value));
		layout.packStart(titlebar);
		styleOptions.packStart(frame('Button layout', layout));
		style.packStart(styleOptions, true, true);
		this.updateWith(values => {
			const index = this.themes.findIndex(theme => theme.name === values.theme);
			if (index >= 0) this.themeTree.selectPath([index]);
			const theme = this.themes[index];
			alignment.setSensitive(theme?.titleAlignment ?? false);
			layout.setSensitive(theme?.buttonLayout ?? false);
			titlebar.applyProperty(String(values.button_layout));
			titlebar.setTitleAlignment(String(values.title_alignment));
		});

		// Keyboard tab
		const keyboard = this.page('_Keyboard');
		keyboard.packStart(label('Define shortcuts to perform _window manager actions:'));
		this.shortcutTree.appendColumn(new GtkTreeViewColumn({title: 'Action', textColumn: 0, expand: true}));
		this.shortcutTree.appendColumn(new GtkTreeViewColumn({title: 'Shortcut', textColumn: 1}));
		const shortcuts = new GtkScrolledWindow();
		shortcuts.add(this.shortcutTree);
		keyboard.packStart(shortcuts, true, true);
		const actions = box(false);
		const edit = new GtkButton({label: 'Edit'});
		const clear = new GtkButton({label: 'Clear'});
		const reset = new GtkButton({label: 'Reset to Defaults'});
		actions.packStart(edit); actions.packStart(clear); actions.packStart(reset);
		keyboard.packStart(actions);
		edit.setSensitive(false); clear.setSensitive(false);
		this.shortcutTree.connect('selection-changed', () => {
			const count = this.shortcutTree.getSelectedPaths().length;
			edit.setSensitive(count > 0);
			clear.setSensitive(count > 0);
		});
		this.shortcutTree.connect('row-activated', (_widget, path) => { void this.editShortcut(path as number[]); });
		edit.connect('clicked', () => { void this.editSelectedShortcuts(); });
		clear.connect('clicked', () => {
			const features = this.shortcutTree.getSelectedPaths().flatMap(path => {
				const iter = this.shortcutStore.getIter(path);
				return iter ? [this.shortcutStore.get<string>(iter, 2)] : [];
			});
			this.context.send('shortcut-clear', features);
		});
		reset.connect('clicked', () => this.context.send('shortcut-reset-confirm'));

		// Focus tab
		const focus = this.page('_Focus');
		const focusModel = box();
		const focusRadios = box(false, 12);
		focusRadios.setProperty('homogeneous',true);
		const click = this.radio(focusRadios, 'click_to_focus', 'Click to foc_us', true);
		this.radio(focusRadios, 'click_to_focus', 'Focus follows _mouse', false, click);
		focusModel.packStart(focusRadios);
		const delay = box();
		this.scale(delay, 'focus_delay', '_Delay before window receives focus:', 5, 2000, 'Short', 'Long');
		focusModel.packStart(delay);
		this.updateWith(values => delay.setSensitive(!XfwmSettings.clickToFocusPropertyChanged(values.click_to_focus)));
		focus.packStart(frame('Focus model', focusModel));
		const newFocus = box();
		this.check(newFocus, 'focus_new', 'Automatically give focus to _newly created windows');
		focus.packStart(frame('New window focus', newFocus));
		const raise = box();
		this.check(raise, 'raise_on_focus', 'Automatically _raise windows when they receive focus');
		this.scale(raise, 'raise_delay', 'Delay _before raising focused window:', 5, 2000, 'Short', 'Long');
		focus.packStart(frame('Raise on focus', raise));
		const raiseClick = box();
		this.check(raiseClick, 'raise_on_click', 'Raise window when clicking _inside application window');
		focus.packStart(frame('Raise on click', raiseClick));

		// Advanced tab
		const advanced = this.page('Ad_vanced');
		const snap = box();
		const snapChecks = box(false, 0);
		this.check(snapChecks, 'snap_to_border', 'To screen _borders', false, true);
		this.check(snapChecks, 'snap_to_windows', 'To other _windows', false, true);
		snap.packStart(snapChecks);
		this.scale(snap, 'snap_width', 'Dis_tance:', 5, 100, 'Small', 'Wide');
		advanced.packStart(frame('Windows snapping', snap));
		const wrap = box();
		const wrapChecks = box(false, 0);
		this.check(wrapChecks, 'wrap_workspaces', 'With the mouse _pointer', false, true);
		this.check(wrapChecks, 'wrap_windows', 'With a _dragged window', false, true);
		wrap.packStart(wrapChecks);
		this.scale(wrap, 'wrap_resistance', '_Edge resistance:', 5, 100, 'Small', 'Wide');
		advanced.packStart(frame('Wrap workspaces when reaching the screen edge', wrap));
		const hide = box(false, 0);
		this.check(hide, 'box_move', 'When _moving', false, true);
		this.check(hide, 'box_resize', 'When _resizing', false, true);
		advanced.packStart(frame('Hide content of windows', hide));
		const doubleClick = box();
		this.combo(doubleClick, 'double_click_action', doubleClickValues);
		advanced.packStart(frame('Double click _action', doubleClick));
		this.mount();
	}

	setThemes(themes: Theme[]): void {
		this.themes = themes;
		this.themeStore.clear();
		for (const theme of themes) this.themeStore.append([theme.name]);
		this.apply(this.values);
	}
	setShortcuts(rows: ShortcutRow[]): void {
		const existing=new Map(this.shortcutStore.getRows().map(iter=>[this.shortcutStore.get<string>(iter,2),iter]));
		for(const row of rows){
			const iter=existing.get(row.feature);
			if(iter){
				this.shortcutStore.set(iter,0,row.name);
				this.shortcutStore.set(iter,1,acceleratorLabel(row.shortcut));
				existing.delete(row.feature);
			}else this.shortcutStore.append([row.name,acceleratorLabel(row.shortcut),row.feature]);
		}
		for(const iter of existing.values())this.shortcutStore.remove(iter);
	}
	private async editShortcut(path: number[] | undefined): Promise<void> {
		const iter = path && this.shortcutStore.getIter(path);
		if (!iter) return;
		await this.editFeatures([{feature:this.shortcutStore.get<string>(iter,2),name:this.shortcutStore.get<string>(iter,0)}]);
	}
	private async editSelectedShortcuts():Promise<void> {
		const rows=this.shortcutTree.getSelectedPaths().flatMap(path=>{
			const iter=this.shortcutStore.getIter(path);
			return iter?[{feature:this.shortcutStore.get<string>(iter,2),name:this.shortcutStore.get<string>(iter,0)}]:[];
		});
		await this.editFeatures(rows);
	}
	private async editFeatures(rows: {feature:string;name:string}[]):Promise<void> {
		if(this.editing)return;
		this.editing=true;
		try {
			for(const {feature,name} of rows) {
				for(;;) {
					const shortcut=await this.presenter.capture(name);
					if(shortcut===null){this.context.send('shortcut-clear',[feature]);break;}
					if(!shortcut)break;
					const accepted=await new Promise<boolean>(resolve=>{
						this.validation={feature,shortcut,resolve};
						this.context.send('shortcut-validate',{feature,shortcut});
					});
					if(accepted||!this.editing)break;
				}
				if(!this.editing)break;
			}
		} finally {this.editing=false;}
	}

	showReset(icon:string):void {
		const dialog=new GtkDialog({title:'Window Manager',modal:true});
		const row=box(false,12,12);
		row.packStart(new GtkImage({src:icon,'pixel-size':48}));
		const text=box(true,6);
		text.packStart(new GtkLabel({label:'<big><b>Reset to Defaults</b></big>','use-markup':true,xalign:0}));
		text.packStart(new GtkLabel({label:'This will reset all shortcuts to their default values. Do you really want to do this?',wrap:true,xalign:0}));
		row.packStart(text,true,true);
		dialog.getContentArea().packStart(row,true,true);
		dialog.addButton('No',-9);dialog.addButton('Yes',-8);
		dialog.setDefaultResponse(-9);
		this.presenter.show(dialog,response=>{if(response===-8)this.context.send('shortcut-reset',true);});
	}

	setFonts(families:FontFamily[]):void {
		const chooser=new GtkFontChooserDialog({title:'Pick a Font'});
		chooser.setFonts(families);
		let name:string|undefined;
		chooser.connect('response',(_sender,response)=>{if(response===-3)name=chooser.getFont();});
		this.presenter.show(chooser,response=>{if(response===-3&&name)this.font.chooseFont(name);});
	}
	override dispose():void {this.editing=false;this.validation?.resolve(false);this.validation=undefined;this.presenter.cancel();super.dispose();}
	async shortcutValidated(feature: string, shortcut: string, conflict: {command: string} | null): Promise<void> {
		const pending=this.validation;
		if(!pending||pending.feature!==feature||pending.shortcut!==shortcut)return;
		const accepted=!conflict||await this.presenter.confirm('Conflicting actions for '+acceleratorLabel(shortcut), 'The shortcut is already used for '+conflict.command+'. Use it for this action instead?', 'Use this action');
		if(this.validation!==pending)return;
		this.validation=undefined;
		if(accepted)this.context.send('shortcut-edit',{feature,shortcut,replace:!!conflict});
		pending.resolve(accepted);
	}
}
