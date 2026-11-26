// GTK gtk/gtkwindow.c and gtk/gtkdialog.c.
// Toplevel widgets are content only; the existing desktop WM owns frames.
import {syncDialogInset} from './dialogInset';
import {setWindowGeometryHints,type GtkWindowGeometryHints} from './windowGeometry';
import { GtkBin, GtkContainer } from './container';
import { GtkBox } from './box';
import { GtkButtonBox } from './buttonBox';
import { GtkButton } from './button';
import { GtkLabel } from './label';
import { GtkWidget, type WidgetProperties } from './widget';
import { GtkSettings } from './misc';
import type {GtkWindowPosition} from '../platform/nativePorts';

export class GtkWindow extends GtkBin {
	private readonly observer: ResizeObserver;
	constructor(properties: WidgetProperties = {}, node = 'window') {
		super({ title: '', modal: false, decorated: true, resizable: true, 'default-width': -1, 'default-height': -1,
			'keep-above': false, 'close-on-focus-out': false, 'window-position':'none', ...properties }, node);
		this.element.tabIndex = -1;
		this.element.setAttribute('role', 'dialog');
		this.observer = new ResizeObserver(() => {
			const box = this.element.getBoundingClientRect();
			this.emit('configure-event', {x: box.x, y: box.y, width: box.width, height: box.height});
		});
		this.observer.observe(this.element);
		this.listen('focusout', event => {
			if (this.getProperty('close-on-focus-out') && !this.element.contains((event as FocusEvent).relatedTarget as Node | null)) this.close();
		});
		this.update();
	}
	private update(): void {
		this.element.setAttribute('aria-label', this.getProperty<string>('title'));
		this.element.setAttribute('aria-modal', String(this.getProperty('modal')));
		const width = this.getProperty<number>('default-width'), height = this.getProperty<number>('default-height');
		this.element.style.width = width >= 0 ? width + 'px' : '';
		this.element.style.height = height >= 0 ? height + 'px' : '';
		// Preserve GTK's explicit default client request even after the
		// desktop host replaces the allocation styles with percentages.
		for(const [key,value] of [['vgtkDefaultWidth',width],['vgtkDefaultHeight',height]] as const){
			if(Number.isFinite(value)&&value>0)this.element.dataset[key]=String(value);
			else delete this.element.dataset[key];
		}
		this.element.classList.toggle('csd', Boolean(this.getProperty('decorated')));
		this.element.style.setProperty('--vgtk-window-border-width',this.getBorderWidth()+'px');
		// An explicit widget property overrides the view's default position hint.
		if(this.getProperty('window-position')!=='none')this.element.dataset.vgtkWindowPosition=this.getProperty<string>('window-position');
		else delete this.element.dataset.vgtkWindowPosition;
	}
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if (['title','modal','decorated','default-width','default-height','window-position','border-width'].includes(name)) this.update();
	}
	present(): void { this.showAll(); this.grabFocus(); this.emit('present'); }
	close(): void { if (this.emit('delete-event') !== true) { this.hide(); this.emit('closed'); } }
	move(x: number, y: number): void { this.emit('move-request', x, y); this.element.dispatchEvent(new CustomEvent('vgtk:move-request',{bubbles:true,detail:{x,y}})); }
	resize(width: number, height: number): void {
		this.freezeNotify(); this.setProperty('default-width', width); this.setProperty('default-height', height); this.thawNotify();
		this.emit('resize-request', width, height);
		this.element.dispatchEvent(new CustomEvent('vgtk:resize-request',{bubbles:true,detail:{width,height}}));
	}
	setGeometryHints(hints?:GtkWindowGeometryHints):void{setWindowGeometryHints(this.element,hints);}
	setPosition(position:GtkWindowPosition):void{this.setProperty('window-position',position);}
	setKeepAbove(value: boolean): void { this.setProperty('keep-above', value); }
	setCloseOnFocusOut(value: boolean): void { this.setProperty('close-on-focus-out', value); }
	override dispose(): void { this.observer.disconnect(); super.dispose(); }
}

export class GtkDialog extends GtkWindow {
	private readonly content: GtkBox;
	private readonly actions: GtkButtonBox;
	private readonly buttons = new Map<number, GtkButton>();
	private previousFocus?: HTMLElement;
	private readonly insetObserver:ResizeObserver;
	private readonly insetThemeChanged=()=>syncDialogInset(this.element);
	constructor(properties: WidgetProperties = {}) {
		super({ 'default-response': -1, ...properties }, 'dialog');
		const layout = new GtkBox({ orientation: 'vertical', visible: true });
		layout.element.style.height='100%';layout.element.style.minHeight='0';
		layout.element.style.boxSizing='border-box';
		this.content = new GtkBox({ orientation: 'vertical', visible: true });
		this.content.element.style.minHeight='0';
		this.actions = new GtkButtonBox({ orientation: 'horizontal', spacing: 6, visible: true, 'layout-style':'end' });
		this.actions.element.style.justifyContent = 'flex-end';
		this.actions.element.classList.add('dialog-action-area');
		layout.packStart(this.content, true, true);
		// GTK's content vbox owns the action area as well. Preserve the public
		// content packing API while routing its border-width to the outer vbox.
		this.content.connect('notify::border-width',()=>{layout.setBorderWidth(this.content.getBorderWidth());this.content.element.style.padding='0';});
		layout.packEnd(this.actions, false, true);
		super.add(layout);
		this.insetObserver=new ResizeObserver(()=>syncDialogInset(this.element));
		this.insetObserver.observe(this.element);
		this.element.ownerDocument.addEventListener('vgtk:theme-changed',this.insetThemeChanged);
		this.listen('keydown', event => {
			const key = event as KeyboardEvent;
			if (key.key === 'Escape') { this.response(-6); key.preventDefault(); }
			else if (key.key === 'Enter' && !(key.target instanceof HTMLButtonElement) && !(key.target instanceof HTMLTextAreaElement)) {
				const id = this.getProperty<number>('default-response');
				if (this.buttons.get(id)?.getProperty('sensitive')) { this.response(id); key.preventDefault(); }
			} else if (key.key === 'Tab' && this.getProperty('modal')) {
				const nodes = [...this.element.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]')]
					.filter(node => node.getClientRects().length > 0);
				const index = nodes.indexOf(this.element.ownerDocument.activeElement as HTMLElement);
				if (nodes.length && ((key.shiftKey && index <= 0) || (!key.shiftKey && index === nodes.length - 1))) {
					nodes[key.shiftKey ? nodes.length - 1 : 0].focus(); key.preventDefault();
				}
			}
		});
	}
	getContentArea(): GtkBox { return this.content; }
	addButton(label: string, responseId: number): GtkButton {
		const button = new GtkButton({label, visible: true});
		button.connect('clicked', () => this.response(responseId));
		this.actions.packStart(button);
		this.buttons.set(responseId, button);
		this.layoutActions();
		return button;
	}
	getActionArea():GtkButtonBox{return this.actions;}
	private layoutActions():void{
		const help=this.buttons.get(-11);
		if(help)this.actions.setChildSecondary(help,true);
	}
	setAlternativeButtonOrder(...ids:number[]):void{
		if(!GtkSettings.getDefault().getProperty('gtk-alternative-button-order'))return;
		let index=0;
		for(const id of ids){if(id===-1)break;const button=this.buttons.get(id);if(button)this.actions.reorderChild(button,index++);}
		this.layoutActions();
	}
	setDefaultResponse(id: number): void { this.setProperty('default-response', id); }
	response(id: number): void { this.emit('response', id); }
	override present(): void {
		this.previousFocus = this.element.ownerDocument.activeElement as HTMLElement | null ?? undefined;
		super.present();
		this.buttons.get(this.getProperty<number>('default-response'))?.grabFocus();
	}
	override close(): void { this.response(-4); super.close(); }
	protected override propertyChanged(name:string,value:unknown):void{
		super.propertyChanged(name,value);
		if(name==='decorated'&&this.getChild())syncDialogInset(this.element);
	}
	override dispose():void{this.insetObserver.disconnect();this.element.ownerDocument.removeEventListener('vgtk:theme-changed',this.insetThemeChanged);super.dispose();}
	override destroy(): void {
		super.destroy();
		if (this.previousFocus?.isConnected) this.previousFocus.focus({preventScroll: true});
	}
	override add(child: GtkWidget): void { this.content.add(child); }
}

// gtkmessagedialog.ui and gtk_message_dialog_add_buttons. Text is laid
// out with the current theme font; exact Pango rasterization is pending.
export class GtkMessageDialog extends GtkDialog {
	private readonly area:GtkBox;
	private readonly primary:GtkLabel;
	private readonly secondary:GtkLabel;
	constructor(properties:WidgetProperties={}){
		super({title:'',resizable:false,'message-type':'info',buttons:'none',text:'','secondary-text':'','use-markup':false,'secondary-use-markup':false,...properties});
		this.element.classList.add('g-messagedialog');
		(this.getChild() as GtkBox).setProperty('spacing',20);
		const row=new GtkBox({visible:true,spacing:30,'margin-start':30,'margin-end':30});
		this.area=new GtkBox({visible:true,orientation:'vertical',spacing:10});
		this.primary=new GtkLabel({visible:true,wrap:true,'max-width-chars':60,justify:'center'});
		this.secondary=new GtkLabel({visible:false,'no-show-all':true,wrap:true,'max-width-chars':60,justify:'center','margin-bottom':2});
		this.area.packStart(this.primary,false,false);
		this.area.packStart(this.secondary,true,true);
		row.packStart(this.area,true,true);
		this.getContentArea().packStart(row,false,false);
		this.getActionArea().setLayout('expand');
		this.updateText();
		const buttons=String(this.getProperty('buttons'));
		switch(buttons){
			case 'ok':this.addButton('OK',-5);break;
			case 'close':this.addButton('Close',-7);break;
			case 'cancel':this.addButton('Cancel',-6);break;
			case 'yes-no':this.addButton('No',-9);this.addButton('Yes',-8);this.setAlternativeButtonOrder(-8,-9,-1);break;
			case 'ok-cancel':this.addButton('Cancel',-6);this.addButton('OK',-5);this.setAlternativeButtonOrder(-5,-6,-1);break;
		}
	}
	private updateText():void{
		if(!this.primary)return;
		const primary=String(this.getProperty('text')??'');
		const secondary=String(this.getProperty('secondary-text')??'');
		const markup=Boolean(this.getProperty('use-markup'));
		if(markup)this.primary.setMarkup(primary);else this.primary.setText(primary);
		if(this.getProperty('secondary-use-markup'))this.secondary.setMarkup(secondary);else this.secondary.setText(secondary);
		this.secondary.setProperty('visible',Boolean(secondary));
		this.primary.element.style.fontWeight=markup?'':'bold';
		this.primary.element.style.fontSize=!markup&&secondary?'120%':'';
	}
	protected override propertyChanged(name:string,value:unknown):void{
		super.propertyChanged(name,value);
		if(['text','secondary-text','use-markup','secondary-use-markup'].includes(name))this.updateText();
	}
	getMessageArea():GtkBox{return this.area;}
	setMarkup(text:string):void{this.setProperty('use-markup',true);this.setProperty('text',text);}
	setSecondaryText(text:string):void{this.setProperty('secondary-use-markup',false);this.setProperty('secondary-text',text);}
	setSecondaryMarkup(text:string):void{this.setProperty('secondary-use-markup',true);this.setProperty('secondary-text',text);}
}
