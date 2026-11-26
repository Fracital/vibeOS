// GTK gtk/gtkwindow.c and gtk/gtkdialog.c.
// Toplevel widgets are content only; the existing desktop WM owns frames.
import {syncDialogInset} from './dialogInset';
import {computeGtkWindowHints,setWindowGeometryHints,windowGeometryRequest,type GtkWindowGeometryHints} from './windowGeometry';
import {measureDecorationShadow,noWindowDecoration,provisionalWindowGeometry,type WindowDecoration,type ProvisionalWindowGeometry,type WindowSize} from './windowRequisition';
import { GtkBin, GtkContainer } from './container';
import { GtkBox } from './box';
import { GtkButtonBox } from './buttonBox';
import { GtkButton } from './button';
import { GtkLabel } from './label';
import { GtkWidget, type WidgetProperties } from './widget';
import { GtkSettings } from './misc';
import type {GtkWindowPosition} from '../platform/nativePorts';
import {registerWindowMoveTranslator,recordWindowMove,translateWindowMove,type GtkWindowGravity} from './windowPosition';
import {measurePangoText} from '../theme/paintText';

export class GtkWindow extends GtkBin {
	private readonly observer: ResizeObserver;
	private positionExplicit:boolean;
	constructor(properties: WidgetProperties = {}, node = 'window') {
		super({ title: '', modal: false, decorated: true, resizable: true, 'default-width': -1, 'default-height': -1,
			'keep-above': false, 'close-on-focus-out': false, gravity:'north-west', 'window-position':node==='dialog'?'center-on-parent':'none', ...properties }, node);
		this.positionExplicit=Object.prototype.hasOwnProperty.call(properties,'window-position');
		registerWindowMoveTranslator(this.element,position=>{const d=this.provisionalDecoration();return translateWindowMove(position,d.shadow,d.title.natural.height,this.getProperty<GtkWindowGravity>('gravity'));});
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
	// A transient measurement tree models GtkWindow's decoration CSS node
	// and create_titlebar() without ever allocating another visible frame.
	// The DOM client remains content-only under the existing native WM.
	private provisionalDecoration():WindowDecoration{
		if(!this.getProperty('decorated')||this.getProperty('fullscreen')||this.getProperty('maximized')||this.getProperty('type')==='popup')return noWindowDecoration();
		const host=this.element.parentElement;if(!host)throw Error('GtkWindow provisional geometry requires a themed host');
		const doc=this.element.ownerDocument,probe=doc.createElement('div');
		probe.className=this.element.className+' background csd';
		// Match the real window's inherited scope and state, not host CSS.
		Object.assign(probe.style,{position:'absolute',visibility:'hidden',pointerEvents:'none',left:'-100000px',top:'0',width:'max-content',height:'max-content',boxSizing:'content-box'});
		const decoration=doc.createElement('div');decoration.className='g-decoration';
		const header=doc.createElement('div');header.className='g-headerbar titlebar default-decoration';
		Object.assign(header.style,{display:'flex',alignItems:'center',boxSizing:'content-box',width:'max-content',height:'max-content'});
		const title=doc.createElement('span');title.className='g-label title';
		title.textContent=this.getProperty<string>('title')||'';
		Object.assign(title.style,{display:'block',whiteSpace:'nowrap',boxSizing:'content-box'});
		header.append(title);probe.append(decoration,header);
		const layout=GtkSettings.getDefault().getProperty<string>('gtk-decoration-layout')||'menu:minimize,maximize,close';
		const sovereign=!this.getProperty('modal')&&!this.getProperty('transient-for');
		const groups=layout.split(':',2);
		// gtkheaderbar.c default spacing and window-button eligibility.
		// Menus require an application menu; no invented app-menu button.
		for(const [i,group] of groups.entries()){
			const box=doc.createElement('div');box.className='g-box horizontal';
			Object.assign(box.style,{display:'flex',gap:'6px',alignItems:'center'});
			for(const name of group.split(',')){
				if(name!=='close'&&!(sovereign&&(name==='minimize'||name==='maximize'&&this.getProperty('resizable'))))continue;
				if(name==='close'&&this.getProperty('deletable')===false)continue;
				const button=doc.createElement('div');button.className='g-button titlebutton '+name;
				button.style.boxSizing='content-box';
				const image=doc.createElement('span');image.className='g-image';Object.assign(image.style,{display:'block',width:'16px',height:'16px'});
				button.append(image);box.append(button);
			}
			if(box.childElementCount){if(i===0)header.prepend(box);else header.append(box);}
		}
		header.style.gap='6px';
		host.append(probe);
		try{
			const shadow=measureDecorationShadow(decoration);
			const metrics=measurePangoText(title.textContent??'',{singleParagraph:true,naturalWidth:true,naturalHeight:true},title);
			if(metrics){title.style.width=metrics.logical.width+'px';title.style.height=metrics.logical.height+'px';}
			// GtkHeaderBar default title width-chars is 5; its sizing label
			// reserves height even for the empty title. GTK CSS minimum,
			// border and padding remain the authority for title height.
			const minimumText=measurePangoText(title.textContent??'',{singleParagraph:true,ellipsize:3,widthChars:5},title);
			const naturalRect=header.getBoundingClientRect();
			if(minimumText)title.style.width=minimumText.logical.width+'px';
			else title.style.width='min-content';
			const minimumRect=header.getBoundingClientRect();
			const size=(r:DOMRect):WindowSize=>({width:Math.ceil(r.width),height:Math.ceil(r.height)});
			return {shadow,title:{minimum:size(minimumRect),natural:size(naturalRect)}};
		}finally{probe.remove();}
	}
	/** GTK logical pre-map allocation, independent of the host frame.
	 * Call after constructing the child tree and installing its theme.
	 * In particular geometry-widget clients can observe the same
	 * toplevel minus content allocation difference as GTK realization. */
	getProvisionalGeometry(workarea?:WindowSize):ProvisionalWindowGeometry{
		const child=this.getChild(),visible=child?.getProperty('visible');
		const w=visible?child!.getPreferredWidth():{minimum:0,natural:0};
		const h=visible?child!.getPreferredHeight():{minimum:0,natural:0};
		const content={minimum:{width:w.minimum,height:h.minimum},natural:{width:w.natural,height:h.natural}};
		return provisionalWindowGeometry(content,this.provisionalDecoration(),this.getBorderWidth(),{width:this.getProperty('default-width'),height:this.getProperty('default-height')},workarea);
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
		if(this.positionExplicit&&this.getProperty('window-position')!=='none')this.element.dataset.vgtkWindowPosition=this.getProperty<string>('window-position');
		else delete this.element.dataset.vgtkWindowPosition;
	}
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if(name==='window-position')this.positionExplicit=true;
		if (['title','modal','decorated','default-width','default-height','window-position','border-width'].includes(name)) this.update();
	}
	present(): void { this.showAll(); this.grabFocus(); this.emit('present'); }
	close(): void { if (this.emit('delete-event') !== true) { this.hide(); this.emit('closed'); } }
	move(x: number, y: number): void { recordWindowMove(this.element,x,y);this.emit('move-request', x, y); this.element.dispatchEvent(new CustomEvent('vgtk:move-request',{bubbles:true,detail:{x,y}})); }
	setDefaultSize(width:number,height:number):void{
		this.freezeNotify();this.setProperty('default-width',width);this.setProperty('default-height',height);this.thawNotify();
	}
	resize(width: number, height: number): void {
		this.setDefaultSize(width,height);
		this.emit('resize-request', width, height);
		this.element.dispatchEvent(new CustomEvent('vgtk:resize-request',{bubbles:true,detail:{width,height}}));
	}
	setGeometryHints(hints?:GtkWindowGeometryHints):void{setWindowGeometryHints(this.element,hints);}
	/** GTK's logical GDK hints, including its requisition clamp. The
	 * native WM's existing client hints are stored separately. */
	getComputedGeometryHints():GtkWindowGeometryHints|undefined{
		const hints=windowGeometryRequest(this.element)?.hints;
		if(!hints)return;
		const req=this.getProvisionalGeometry().windowRequisition;
		return computeGtkWindowHints(hints,this.getProperty('resizable')?req.minimum:req.natural);
	}
	setPosition(position:GtkWindowPosition):void{this.positionExplicit=true;this.setProperty('window-position',position);this.update();}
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
		// gtk/ui/gtkdialog.ui sets GTK_WIN_POS_CENTER_ON_PARENT.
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
		// gtk_dialog_get_content_area() is the vbox containing action_area.
		// Expose its explicit spacing to both the content and action packing.
		this.content.connect('notify::spacing',()=>layout.setProperty('spacing',this.content.getProperty('spacing')));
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
