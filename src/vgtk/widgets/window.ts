// GTK gtk/gtkwindow.c and gtk/gtkdialog.c.
// Toplevel widgets are content only; the existing desktop WM owns frames.
import { GtkBin, GtkContainer } from './container';
import { GtkBox } from './box';
import { GtkButtonBox } from './buttonBox';
import { GtkButton } from './button';
import { GtkWidget, type WidgetProperties } from './widget';
import { GtkSettings } from './misc';

export class GtkWindow extends GtkBin {
	private readonly observer: ResizeObserver;
	constructor(properties: WidgetProperties = {}, node = 'window') {
		super({ title: '', modal: false, decorated: true, resizable: true, 'default-width': -1, 'default-height': -1,
			'keep-above': false, 'close-on-focus-out': false, ...properties }, node);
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
		this.element.classList.toggle('csd', Boolean(this.getProperty('decorated')));
	}
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if (['title','modal','decorated','default-width','default-height'].includes(name)) this.update();
	}
	present(): void { this.showAll(); this.grabFocus(); this.emit('present'); }
	close(): void { if (this.emit('delete-event') !== true) { this.hide(); this.emit('closed'); } }
	move(x: number, y: number): void { this.emit('move-request', x, y); this.element.dispatchEvent(new CustomEvent('vgtk:move-request',{bubbles:true,detail:{x,y}})); }
	resize(width: number, height: number): void {
		this.freezeNotify(); this.setProperty('default-width', width); this.setProperty('default-height', height); this.thawNotify();
		this.emit('resize-request', width, height);
		this.element.dispatchEvent(new CustomEvent('vgtk:resize-request',{bubbles:true,detail:{width,height}}));
	}
	setKeepAbove(value: boolean): void { this.setProperty('keep-above', value); }
	setCloseOnFocusOut(value: boolean): void { this.setProperty('close-on-focus-out', value); }
	override dispose(): void { this.observer.disconnect(); super.dispose(); }
}

export class GtkDialog extends GtkWindow {
	private readonly content: GtkBox;
	private readonly actions: GtkButtonBox;
	private readonly buttons = new Map<number, GtkButton>();
	private previousFocus?: HTMLElement;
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
		layout.packEnd(this.actions, false, true);
		super.add(layout);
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
	override destroy(): void {
		super.destroy();
		if (this.previousFocus?.isConnected) this.previousFocus.focus({preventScroll: true});
	}
	override add(child: GtkWidget): void { this.content.add(child); }
}
