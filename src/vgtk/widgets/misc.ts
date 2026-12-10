// GTK gtk/gtkcomboboxtext.c, gtk/gtkframe.c, gtk/gtktoolbar.c,
// gtk/gtknotebook.c, gtk/gtkdrawingarea.c, gtk/gtkpopover.c, gtk/gtktooltip.c.
import { GObject } from '../object';
import { GtkWidget, registerTooltipType, type WidgetProperties, type TooltipArea, type TooltipWindowHost } from './widget';
import {applyThemeScope,themeScopeOf,defaultThemeScope} from '../theme/scope';
import { GtkBin, GtkContainer } from './container';
import { GtkBox } from './box';
import { GtkLabel } from './label';
import { GtkButton } from './button';
import { GtkImage } from './image';
import {paintPangoText,clearPangoText} from '../theme/paintText';
import {paintPixbuf,clearPixbuf} from '../theme/pixbufPaint';
import { GtkMenu, GtkMenuItem, type MenuAnchor } from './menu';
import { GtkEntry } from './entry';

export class GtkComboBoxText extends GtkWidget {
	readonly select: HTMLSelectElement;
	private readonly button: HTMLButtonElement;
	private readonly cell: HTMLElement;
	private readonly arrow:HTMLElement;
	private readonly cellResize:ResizeObserver;
	private popup?:GtkMenu;
	// gtk_combo_box_text_new_with_entry: the GtkEntry child of a has-entry combo
	private readonly entry?:GtkEntry;
	private entryBlocked=false;
	private quiet=false;
	constructor(properties: WidgetProperties = {}) {
		super({active: -1, 'active-id': undefined, 'has-entry': false, ...properties}, 'combobox');
		if(this.getProperty<number>('width-request')<0)this.element.style.minWidth='0';
		this.select = document.createElement('select');this.select.hidden=true;
		this.button=document.createElement('button');this.button.type='button';this.button.className='g-button combo';
		this.button.setAttribute('aria-haspopup','menu');this.button.setAttribute('aria-expanded','false');
		Object.assign(this.button.style,{position:'relative',display:'flex',alignItems:'center',flex:'1 1 auto',minWidth:'0',maxWidth:'100%',overflow:'hidden',boxSizing:'border-box'});
		const box=document.createElement('span');box.className='g-box horizontal linked';Object.assign(box.style,{display:'flex',minWidth:'0',maxWidth:'100%',width:'100%',overflow:'hidden',boxSizing:'border-box'});
		const inner=document.createElement('span');inner.className='g-box horizontal';Object.assign(inner.style,{display:'flex',flex:'1 1 auto',minWidth:'0',maxWidth:'100%',overflow:'hidden',alignItems:'stretch',alignSelf:'stretch',gap:'0px'});
		this.cell=document.createElement('span');this.cell.className='g-cellview';Object.assign(this.cell.style,{display:'grid',gridTemplateColumns:'minmax(0, 1fr)',alignContent:'start',flex:'1 1 auto',minWidth:'0',maxWidth:'100%',overflow:'hidden',textAlign:'start'});
		this.arrow=document.createElement('span');this.arrow.className='g-arrow vgtk-sort-arrow';this.arrow.dataset.iconName='pan-down-symbolic';Object.assign(this.arrow.style,{display:'block',width:'16px',height:'16px',flex:'0 0 auto',alignSelf:'start',position:'relative'});
		paintPixbuf(this.arrow,'entry-icon');
		this.cellResize=new ResizeObserver(()=>this.alignCells());
		this.cellResize.observe(this.cell);this.cellResize.observe(this.arrow);
		inner.append(this.cell,this.arrow);this.button.append(inner);box.append(this.button);this.element.append(box,this.select);
		this.listen('change', () => this.setProperty('active', this.select.selectedIndex),this.select);
		this.listen('click',()=>this.openPopup(),this.button);
		this.listen('keydown',event=>{const e=event as KeyboardEvent;if(e.key!=='ArrowDown'&&e.key!=='ArrowUp')return;e.preventDefault();const direction=e.key==='ArrowDown'?1:-1;for(let i=this.select.selectedIndex+direction;i>=0&&i<this.select.options.length;i+=direction)if(!this.select.options[i].disabled){this.setProperty('active',i);break;}},this.button);
		if(this.getProperty('has-entry')){
			// gtkcombobox.c: the entry is a linked sibling of the arrow button,
			// which then holds no cell view
			const entry=new GtkEntry({visible:true});this.entry=entry;
			entry.addCssClass('combo');entry.element.style.flex='1 1 auto';
			this.button.style.flex='0 0 auto';
			this.cell.style.display='none';
			box.prepend(entry.element);
			// gtk_combo_box_entry_contents_changed
			entry.connect('changed',()=>{
				if(this.entryBlocked)return;
				if(this.getProperty<number>('active')===-1)this.emit('changed');
				else this.setProperty('active',-1);
			});
			// gtk_combo_box_class_init key bindings reached from the entry:
			// Alt+Down pops up, Up/Down/Page Up/Page Down move the active row
			this.listen('keydown',event=>{
				const e=event as KeyboardEvent;
				if(e.ctrlKey||e.metaKey||e.shiftKey)return;
				if(e.altKey){if(e.key==='ArrowDown'){e.preventDefault();this.openPopup();}return;}
				const scroll=({ArrowUp:'step-up',ArrowDown:'step-down',PageUp:'page-up',PageDown:'page-down'} as Record<string,string>)[e.key];
				if(!scroll)return;
				e.preventDefault();this.moveActive(scroll);
			},entry.input);
		}
		this.sync();
	}
	// gtk_combo_box_real_move_active over a flat list
	private moveActive(scroll:string):void{
		const n=this.select.options.length;
		if(!n)return;
		const active=this.getProperty<number>('active');
		let next:number;
		if(scroll==='step-up'&&active>=0)next=active-1;
		else if(scroll==='step-down'&&active>=0)next=active+1;
		else if(scroll==='step-up'||scroll==='page-down')next=n-1;
		else next=0;
		if(next<0||next>=n||next===active)return;
		this.setProperty('active',next);
	}
	getChild():GtkEntry|undefined{return this.entry;}
	// gtk_combo_box_text_insert: a row before position, -1 appends
	insert(position:number,id:string|null,text:string):void{
		const option=document.createElement('option');
		option.value=id??text;option.textContent=text;
		const before=position<0?null:this.select.options[position]??null;
		const active=this.getProperty<number>('active');
		this.select.insertBefore(option,before);
		const index=option.index;
		// the active row keeps its row reference, not its index
		if(active>=0&&index<=active)this.silentActive(active+1);
		else this.select.selectedIndex=active;
		this.sync();
	}
	prepend(text:string):void{this.insert(0,null,text);}
	// gtk_combo_box_text_remove
	remove(position:number):void{
		const option=this.select.options[position];
		if(!option||position<0)return;
		const active=this.getProperty<number>('active');
		option.remove();
		if(position===active)this.setProperty('active',-1);
		else if(position<active)this.silentActive(active-1);
		else this.select.selectedIndex=active;
		this.sync();
	}
	private silentActive(index:number):void{
		this.quiet=true;
		try{this.setProperty('active',index);}finally{this.quiet=false;}
	}
	// gtk_combo_box_set_row_separator_func: GTK calls it with the model and
	// iter; vgtk's GtkComboBoxText has rows, read with getRowText/getRowId
	private rowSeparatorFunc?:(combo:GtkComboBoxText,index:number)=>boolean;
	setRowSeparatorFunc(func?:(combo:GtkComboBoxText,index:number)=>boolean):void{this.rowSeparatorFunc=func;this.sync();}
	getRowText(index:number):string|undefined{return this.select.options[index]?.text;}
	getRowId(index:number):string|undefined{return this.select.options[index]?.value;}
	// tree_column_row_is_sensitive is FALSE for a separator row, so the
	// keyboard skips it; the row's own disabled state comes back without one
	private syncSeparators():void{
		for(const option of this.select.options){
			const separator=this.rowSeparatorFunc?.(this,option.index)===true;
			if(separator){if(option.dataset.vgtkSeparator===undefined)option.dataset.vgtkSeparator=option.disabled?'disabled':'';option.disabled=true;}
			else if(option.dataset.vgtkSeparator!==undefined){option.disabled=option.dataset.vgtkSeparator==='disabled';delete option.dataset.vgtkSeparator;}
		}
	}
	private sync():void{
		this.syncSeparators();
		for(const label of this.cell.children){this.cellResize.unobserve(label);clearPangoText(label as HTMLElement);}
		this.cell.replaceChildren();
		for(const option of this.select.options){const label=document.createElement('span');label.className='g-label';label.textContent=option.text;Object.assign(label.style,{gridArea:'1 / 1',whiteSpace:'nowrap',visibility:option.selected?'':'hidden',boxSizing:'border-box',padding:'2px',position:'relative',minWidth:'0',maxWidth:'100%',overflow:'hidden',textOverflow:'ellipsis'});this.cell.append(label);
			// GtkCellView fits the largest row's GtkCellRendererText requisition.
			// Renderer xpad/ypad=2 on each side, no box spacing in gtkcombobox.ui.
			paintPangoText(label,{singleParagraph:true,ellipsize:3,naturalHeight:true,xalign:0,yalign:0.5});this.cellResize.observe(label);}
		this.button.disabled=!this.getProperty('sensitive');
		this.button.setAttribute('aria-label',this.getActiveText()??'');
		this.alignCells();this.queueResize();
	}
	// gtk_cell_renderer_text_get_size uses gint y_offset and its 2px
	// ypad inside the allocated GtkCellView. The GtkBox arrow is also
	// integer-centered. Relative offsets affect paint, not requisition.
	private alignCells():void{
		if(!this.cell.getClientRects().length)return;
		const height=this.cell.getBoundingClientRect().height;
		for(const node of [...this.cell.children,this.arrow] as HTMLElement[]){
			const offset=Math.max(0,Math.trunc((height-node.getBoundingClientRect().height)/2))+'px';
			if(node.style.top!==offset)node.style.top=offset;
		}
	}
	private openPopup():void{
		if(!this.getProperty('sensitive')||!this.select.options.length)return;
		if(this.popup?.getProperty('visible')){this.popup.popdown();return;}
		this.popup?.destroy();const menu=new GtkMenu({'reserve-toggle-size':false});this.popup=menu;
		for(const option of this.select.options){
			// gtktreemenu.c: a GtkSeparatorMenuItem (css name "separator") for a separator row
			if(option.dataset.vgtkSeparator!==undefined){const separator=new GtkWidget({visible:true},'separator');separator.element.classList.add('horizontal');separator.element.setAttribute('role','separator');menu.append(separator);continue;}
			const row=new GtkMenuItem({label:option.text,visible:true,sensitive:!option.disabled});row.connect('activate',()=>this.setProperty('active',option.index));menu.append(row);
		}
		menu.connect('deactivate',()=>this.button.setAttribute('aria-expanded','false'));
		menu.element.style.minWidth=this.element.getBoundingClientRect().width+'px';this.button.setAttribute('aria-expanded','true');menu.popupAtWidget(this);
		const active=menu.getChildren()[this.select.selectedIndex];if(active?.getProperty('sensitive'))active.grabFocus();
	}
	append(id: string, text: string): void {
		const option = document.createElement('option');
		option.value = id; option.textContent = text; this.select.append(option);
		this.select.selectedIndex = this.getProperty<number>('active');
		if (this.getProperty('active-id') === id) this.setProperty('active', option.index);
		this.sync();
	}
	appendText(text: string): void { this.append(text, text); }
	removeAll(): void { this.select.replaceChildren(); this.setProperty('active', -1);this.sync(); }
	// gtk_combo_box_text_get_active_text: the entry text of a has-entry combo
	getActiveText(): string | undefined { return this.entry?this.entry.getText():this.select.selectedOptions[0]?.textContent ?? undefined; }
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if (name === 'active') {
			this.select.selectedIndex = Number(value);
			const id = this.select.selectedOptions[0]?.value;
			if (this.getProperty('active-id') !== id) super.setProperty('active-id', id);
			if(this.quiet)return;
			// gtk_combo_box_entry_active_changed, with the contents handler blocked
			const text=this.select.selectedOptions[0]?.textContent;
			if(this.entry&&Number(value)>=0&&text!=null){
				this.entryBlocked=true;
				try{this.entry.setText(text);}finally{this.entryBlocked=false;}
			}
			this.sync();this.emit('changed');
		} else if (name === 'active-id') {
			const index = [...this.select.options].findIndex(option => option.value === value);
			if (index !== this.getProperty('active')) this.setProperty('active', index);
		}else if(name==='sensitive'){this.entry?.setSensitive(Boolean(value));this.sync();}
	}
	override grabFocus():void{if(this.entry)this.entry.grabFocus();else this.button.focus({preventScroll:true});}
	override destroy():void{this.entry?.destroy();this.cellResize.disconnect();clearPixbuf(this.arrow);for(const label of this.cell.children)clearPangoText(label as HTMLElement);this.popup?.popdown();this.popup?.destroy();super.destroy();}
}
export class GtkFrame extends GtkBin {
	private readonly labelElement: HTMLElement;
	private labelWidget?:GtkWidget;
	constructor(properties: WidgetProperties = {}) {
		super({label: '', 'label-xalign':0, 'shadow-type': 'etched-in', ...properties}, 'frame', 'fieldset');
		this.labelElement = document.createElement('legend');
		this.labelElement.className = 'g-label';
		this.element.prepend(this.labelElement);
		this.update();
	}
	private update(): void {
		if(!this.labelWidget)this.labelElement.textContent = this.getProperty<string>('label');
		this.labelElement.hidden = !this.labelWidget&&!this.labelElement.textContent;
		const align=this.getProperty<number>('label-xalign');
		this.labelElement.style.marginInlineStart=align===0?'0':'auto';
		this.labelElement.style.marginInlineEnd=align===1?'0':'auto';
		const flat=this.getProperty('shadow-type')==='none';
		this.element.style.border=flat?'0':'';
		this.element.style.padding=flat?'0':'';
		this.element.style.minWidth='0';
		this.element.classList.toggle('flat', this.getProperty('shadow-type') === 'none');
	}
	setLabelWidget(widget?:GtkWidget):void{
		if(this.labelWidget===widget)return;
		if(widget?.parent)throw Error('Frame label already parented');
		if(this.labelWidget){this.labelWidget.parent=undefined;this.labelWidget.element.remove();}
		this.labelWidget=widget;
		this.labelElement.replaceChildren();
		if(widget){widget.parent=this;this.labelElement.append(widget.element);}
		this.update();
	}
	getLabelWidget():GtkWidget|undefined{return this.labelWidget;}
	override remove(child:GtkWidget):void{if(child===this.labelWidget)this.setLabelWidget(undefined);else super.remove(child);}
	override showAll():void{super.showAll();this.labelWidget?.showAll();}
	override dispose():void{this.labelWidget?.destroy();super.dispose();}
	protected override propertyChanged(name: string, value: unknown): void { super.propertyChanged(name,value); if (name === 'label' || name === 'shadow-type' || name==='label-xalign') this.update(); }
}
export class GtkToolItem extends GtkBin {
	constructor(properties:WidgetProperties={}){super({expand:false,homogeneous:false,'is-important':false,'border-width':0,...properties},'toolitem');this.element.style.display='flex';this.element.style.alignItems='stretch';this.updateBorderWidth();}
	// gtk_tool_item_size_allocate gives its visible GtkBin child the
	// full item allocation; GtkWidget's margins/alignment then apply.
	override add(child:GtkWidget):void{
		super.add(child);
		child.element.style.flex='1 1 auto';
		child.setToolItemChildMargin(true);
	}
	override remove(child:GtkWidget):void{
		if(child===this.getChild())child.setToolItemChildMargin(false);
		super.remove(child);
	}
	// GtkContainer handles border_width before gtk_tool_item_size_allocate.
	private updateBorderWidth():void{this.element.style.padding=this.getBorderWidth()+'px';}
	setBorderWidth(value:number):void{this.setProperty('border-width',Math.max(0,Math.trunc(value)||0));}
	getBorderWidth():number{return Math.max(0,Math.trunc(this.getProperty<number>('border-width'))||0);}
	setExpand(value:boolean):void{this.setProperty('expand',value);}
	getExpand():boolean{return this.getProperty('expand');}
	setHomogeneous(value:boolean):void{this.setProperty('homogeneous',value);}
	getHomogeneous():boolean{return this.getProperty('homogeneous');}
	protected override propertyChanged(name:string,value:unknown):void{super.propertyChanged(name,value);if(name==='border-width'){this.updateBorderWidth();this.queueResize();}if(['expand','homogeneous','is-important'].includes(name))this.emit('toolbar-reconfigured');}
	reconfigure(_toolbar:GtkToolbar):void{}
}
export class GtkToolButton extends GtkToolItem {
	private readonly button:GtkButton;
	private readonly content:GtkBox;
	private readonly defaultLabel:GtkLabel;
	private icon?:GtkWidget;
	private labelWidget?:GtkWidget;
	private toolbar?:GtkToolbar;
	private managedIcon?:GtkImage;
	private directIcon?:GtkWidget;
	private directStyle?:{flex:string;alignSelf:string;height:string};
	constructor(icon?:GtkWidget,label?:string);
	constructor(properties?:WidgetProperties);
	constructor(arg:GtkWidget|WidgetProperties={},label=''){
		const properties=arg instanceof GtkWidget?{label}:arg;
		super({label:'',homogeneous:true,...properties});
		this.element.classList.remove('g-toolitem');this.element.classList.add('g-toolbutton');
		this.button=new GtkButton({visible:true,'focus-on-click':false});this.button.element.style.flex='1 1 auto';
		this.content=new GtkBox({visible:true});this.content.element.style.gap='var(--vgtk-toolbutton-icon-spacing, 3px)';
		this.defaultLabel=new GtkLabel({visible:true,label:String(this.getProperty('label'))});
		this.button.add(this.content);super.add(this.button);
		this.button.connect('clicked',()=>this.emit('clicked'));
		if(arg instanceof GtkWidget)this.icon=arg;
		if(this.icon instanceof GtkImage&&this.icon.getProperty<number>('pixel-size')<0)this.managedIcon=this.icon;
		this.refresh();
	}
	setIconWidget(widget?:GtkWidget):void{if(widget?.parent&&widget!==this.icon)throw Error('Tool button icon already parented');this.unmountContents();this.icon=widget;this.managedIcon=widget instanceof GtkImage&&widget.getProperty<number>('pixel-size')<0?widget:undefined;this.refresh();}
	getIconWidget():GtkWidget|undefined{return this.icon;}
	setLabelWidget(widget?:GtkWidget):void{if(widget?.parent&&widget!==this.labelWidget)throw Error('Tool button label already parented');this.unmountContents();this.labelWidget=widget;this.refresh();}
	setLabel(label:string):void{this.setProperty('label',label);}
	getLabel():string{return String(this.getProperty('label')??'');}
	override reconfigure(toolbar:GtkToolbar):void{this.toolbar=toolbar;this.refresh();}
	private unmountContents():void{
		if(this.directIcon&&this.directStyle)Object.assign(this.directIcon.element.style,this.directStyle);
		this.directIcon=undefined;this.directStyle=undefined;
		const child=this.button.getChild();if(child)this.button.remove(child);
		for(const widget of this.content.getChildren())this.content.remove(widget);
		this.button.element.style.display='';this.button.element.style.flexDirection='';this.button.element.style.alignItems='';this.content.element.style.justifyContent='';this.content.element.style.flex='';
	}
	private refresh():void{
		if(!this.content)return;
		this.unmountContents();
		let style=this.toolbar?.getProperty<string>('toolbar-style')??'both';
		const horizontal=this.toolbar?.getProperty('orientation')!=='vertical';
		const label=this.labelWidget??this.defaultLabel;
		this.defaultLabel.setText(this.getLabel());
		const hasLabel=!!this.labelWidget||!!this.getLabel(),hasIcon=!!this.icon;
		// gtk_tool_button_construct_contents: missing icon/text falls back
		// to the available content. BOTH_HORIZ only shows important labels.
		if(style!=='text'&&!hasIcon)style='text';
		else if(style==='text'&&!hasLabel&&hasIcon)style='icons';
		const showIcon=hasIcon&&style!=='text';
		const showLabel=style==='text'||style==='both'||style==='both-horiz'&&(!horizontal||!!this.getProperty('is-important'));
		this.content.setProperty('orientation',style==='both'?'vertical':'horizontal');
		if(showIcon&&this.icon&&this.managedIcon===this.icon&&this.toolbar)this.icon.setProperty(this.icon.getProperty('icon-size')!==undefined?'icon-size':'pixel-size',this.toolbar.getIconSizePixels());
		// gtk_tool_button_construct_contents: ICONS adds the image directly
		// to GtkButton, centered in the cross axis and filling its height.
		if(showIcon&&!showLabel&&this.icon){
			const icon=this.icon;this.directIcon=icon;
			const {flex,alignSelf,height}=icon.element.style;
			this.directStyle={flex,alignSelf,height};
			Object.assign(this.button.element.style,{display:'flex',flexDirection:'column',alignItems:'center'});
			Object.assign(icon.element.style,{flex:'1 1 auto',alignSelf:'center'});
			if(style==='both-horiz'){
				// GTK uses a horizontal GtkBox even when no label is requested.
				this.content.packStart(icon,false,true);this.content.element.style.justifyContent='center';
				this.content.element.style.flex='1 1 auto';
				Object.assign(icon.element.style,{flex:'0 0 auto',alignSelf:'stretch',height:'auto'});
				this.button.add(this.content);
			}else this.button.add(icon);
			icon.show();
		}else{
			if(showIcon&&this.icon){this.content.packStart(this.icon,false,true);this.icon.show();}
			if(showLabel){this.content.packStart(label,false,true);label.show();}
			this.button.add(this.content);
		}
		this.content.element.style.gap='var(--vgtk-toolbutton-icon-spacing, 3px)';
		this.button.element.classList.toggle('image-button',style!=='text');
		this.button.element.classList.toggle('text-button',style!=='icons');
		this.button.setProperty('relief',this.toolbar?.getReliefStyle()??'none');
	}
	protected override propertyChanged(name:string,value:unknown):void{super.propertyChanged(name,value);if(name==='label'||name==='is-important')this.refresh();}
	override destroy():void{
		const detached=[this.icon,this.labelWidget,this.defaultLabel,this.content].filter((w):w is GtkWidget=>!!w&&!w.parent);
		for(const widget of detached)widget.destroy();super.destroy();
	}
}
export class GtkToolbar extends GtkBox {
	private readonly itemSignals=new Map<GtkToolItem,number>();
	private observer?:ResizeObserver;
	private readonly themeChanged=()=>{for(const item of this.getChildren())if(item instanceof GtkToolItem)this.configureItem(item);};
	constructor(properties: WidgetProperties = {}) {
		super({orientation:'horizontal','toolbar-style':'both','icon-size':'large-toolbar','button-relief':undefined,...properties});
		// GtkToolbar's CSS node is toolbar, not a GtkBox node.
		this.element.classList.remove('g-box');this.element.classList.add('g-toolbar');
		this.observer=new ResizeObserver(()=>this.updateHomogeneous());this.observer.observe(this.element);this.element.ownerDocument.addEventListener('vgtk:theme-changed',this.themeChanged);
	}
	getIconSizePixels():number{
		const size=this.getProperty<string|number>('icon-size');
		if(typeof size==='number')return size>0?size:24;
		return ({menu:16,'small-toolbar':16,'large-toolbar':24,button:16,dnd:32,dialog:48} as Record<string,number>)[size]??24;
	}
	getReliefStyle():string{return this.getProperty<string>('button-relief')??(getComputedStyle(this.element).getPropertyValue('--vgtk-toolbar-button-relief').trim()||'none');}
	setStyle(style:'icons'|'text'|'both'|'both-horiz'):void{this.setProperty('toolbar-style',style);}
	setIconSize(size:string|number):void{this.setProperty('icon-size',size);}
	insert(child:GtkWidget,position:number):void{
		this.packStart(child,child instanceof GtkToolItem?child.getExpand():Boolean(child.getProperty('hexpand')),true);this.reorderChild(child,position);
		if(child instanceof GtkToolItem){this.itemSignals.set(child,child.connect('toolbar-reconfigured',()=>this.configureItem(child)));child.reconfigure(this);}
		this.updateHomogeneous();
	}
	private configureItem(item:GtkToolItem):void{this.setChildPacking(item,item.getExpand(),true);item.reconfigure(this);this.updateHomogeneous();}
	private updateHomogeneous():void{
		if(!this.element.isConnected)return;
		const vertical=this.getProperty('orientation')==='vertical',key=vertical?'minHeight':'minWidth';
		const items=this.getChildren().filter((child):child is GtkToolItem=>child instanceof GtkToolItem&&child.getHomogeneous()&&child.getProperty('visible'));
		let size=0;
		for(const item of items){
			const probe=item.element.cloneNode(true) as HTMLElement;
			Object.assign(probe.style,{position:'absolute',visibility:'hidden',width:'max-content',height:'max-content',minWidth:'0',minHeight:'0',flex:'none'});this.element.append(probe);
			const rect=probe.getBoundingClientRect();size=Math.max(size,Math.ceil(vertical?rect.height:rect.width));probe.remove();
		}
		for(const item of this.getChildren())if(item instanceof GtkToolItem){const value=items.includes(item)?size+'px':'';if(item.element.style[key]!==value)item.element.style[key]=value;}
	}
	protected override propertyChanged(name:string,value:unknown):void{super.propertyChanged(name,value);if(['orientation','toolbar-style','icon-size','button-relief'].includes(name)){for(const item of this.getChildren())if(item instanceof GtkToolItem)this.configureItem(item);}}
	override remove(child:GtkWidget):void{if(child instanceof GtkToolItem){const signal=this.itemSignals.get(child);if(signal!==undefined)child.disconnect(signal);this.itemSignals.delete(child);}super.remove(child);}
	override dispose():void{this.observer?.disconnect();this.element.ownerDocument.removeEventListener('vgtk:theme-changed',this.themeChanged);super.dispose();}
}
// gtkstatusbar.c and gtk/ui/gtkstatusbar.ui.
export class GtkStatusbar extends GtkBox {
	private readonly contexts=new Map<string,number>();
	private messages:{contextId:number;messageId:number;text:string}[]=[];
	private nextContext=1;
	private nextMessage=1;
	private readonly messageArea:GtkBox;
	private readonly label:GtkLabel;
	constructor(properties:WidgetProperties={}){
		super({orientation:'horizontal',spacing:2,'margin-start':10,'margin-end':10,'margin-top':6,'margin-bottom':6,...properties});
		this.element.classList.remove('g-box');this.element.classList.add('g-statusbar');this.element.style.minWidth='0';
		const frame=new GtkBin({visible:true},'frame');frame.element.style.minWidth='0';frame.element.classList.add('flat');
		this.messageArea=new GtkBox({visible:true,spacing:4,'margin-start':4,'margin-end':4,'margin-top':4,'margin-bottom':4});
		this.messageArea.element.style.minWidth='0';
		this.label=new GtkLabel({visible:true,halign:'start',valign:'center',xalign:0,ellipsize:'end','single-line-mode':true});
		this.messageArea.packStart(this.label,true,true);frame.add(this.messageArea);this.packStart(frame,true,true);
	}
	getMessageArea():GtkBox{return this.messageArea;}
	getContextId(description:string):number{let id=this.contexts.get(description);if(id===undefined){id=this.nextContext++;this.contexts.set(description,id);}return id;}
	push(contextId:number,text:string):number{const messageId=this.nextMessage++;this.messages.unshift({contextId,messageId,text});this.update('text-pushed');return messageId;}
	pop(contextId:number):void{const i=this.messages.findIndex(msg=>msg.contextId===contextId);if(i>=0)this.messages.splice(i,1);this.update('text-popped');}
	remove(contextId:number,messageId:number):void;
	override remove(child:GtkWidget):void;
	override remove(arg:GtkWidget|number,messageId?:number):void{
		if(arg instanceof GtkWidget){super.remove(arg);return;}
		const i=this.messages.findIndex(msg=>msg.contextId===arg&&msg.messageId===messageId);if(i===0)this.pop(arg);else if(i>0)this.messages.splice(i,1);
	}
	removeAll(contextId:number):void{const top=this.messages[0]?.contextId===contextId;this.messages=this.messages.filter(msg=>msg.contextId!==contextId);if(top)this.update('text-popped');}
	private update(signal:string):void{const top=this.messages[0];this.label.setText(top?.text??'');this.emit(signal,top?.contextId??0,top?.text??'');}
}
// gtknotebook.c: insertion, page identity, reorder and real_remove.
// Tab labels may contain interactive widgets; a tab is not an HTML button.
interface NotebookTab {
	child:GtkWidget; label:GtkWidget; element:HTMLElement;
	reorderable:boolean; visibleSignal:number; mnemonicSignal:number;
}
export class GtkNotebook extends GtkContainer {
	private readonly tabs: HTMLElement;
	private readonly tabStrip:HTMLElement;
	private readonly pages: HTMLElement;
	private readonly records:NotebookTab[]=[];
	private selected?:GtkWidget;
	private syncingPage=false;
	private destroying=false;
	private drag?:{record:NotebookTab;pointer:number;startX:number;startY:number;active:boolean};
	constructor(properties: WidgetProperties = {}) {
		super({page: -1, 'show-tabs': true, 'show-border': true, ...properties}, 'notebook');
		this.element.style.display='flex';this.element.style.flexDirection='column';
		this.element.style.minHeight='0';this.element.style.minWidth='0';this.element.style.boxSizing='border-box';
		this.tabs = document.createElement('div'); this.tabs.className = 'g-header top';
		this.tabs.style.minWidth='0';this.tabs.style.overflow='hidden';this.tabs.style.boxSizing='border-box';
		this.tabStrip=document.createElement('div');this.tabStrip.className='g-tabs';this.tabStrip.style.display='flex';this.tabStrip.style.minWidth='0';this.tabStrip.style.overflow='hidden';this.tabs.append(this.tabStrip);
		this.tabs.style.flex='0 0 auto'; this.tabs.setAttribute('role','tablist');
		this.pages = document.createElement('div'); this.pages.className = 'g-stack';
		// gtk_notebook_measure_stack includes visible, unmapped pages.
		this.pages.style.display = 'grid';
		this.pages.style.gridTemplateAreas = '"page"';
		this.pages.style.gridTemplateRows='minmax(0,1fr)';
		this.pages.style.gridTemplateColumns='minmax(0,1fr)';
		this.pages.style.flex='1 1 auto';this.pages.style.minHeight='0';this.pages.style.minWidth='0';this.pages.style.overflowX='hidden';this.pages.style.overflowY='auto';
		this.element.append(this.tabs,this.pages);
		this.update();
	}
	protected override childHost(): HTMLElement { return this.pages; }
	private record(child:GtkWidget):NotebookTab|undefined{return this.records.find(record=>record.child===child);}
	private labelWidget(label:GtkWidget|string):GtkWidget{
		const widget=typeof label==='string'?new GtkLabel({label,visible:true}):label;
		if(widget.parent||widget===this)throw Error('Notebook tab label already has a parent');
		return widget;
	}
	private interactive(event:Event,tab:HTMLElement):boolean{
		const target=event.target;
		return target instanceof Element&&target!==tab&&Boolean(target.closest('button,input,select,textarea,a,[role=button],[contenteditable=true]'));
	}
	private visible(child:GtkWidget):boolean{return child.getProperty<boolean>('visible');}
	private nextVisible(index:number):GtkWidget|undefined{
		return this.children.slice(index+1).find(child=>this.visible(child))??this.children.slice(0,index).reverse().find(child=>this.visible(child));
	}
	private select(child:GtkWidget|undefined):void{
		const previous=this.selected;this.selected=child;
		this.syncingPage=true;
		try{this.setProperty('page',child?this.pageNum(child):-1);}finally{this.syncingPage=false;}
		this.update();
		if(previous!==child&&child&&!this.destroying)this.emit('switch-page',child,this.pageNum(child));
	}
	private makeTab(child:GtkWidget,label:GtkWidget):NotebookTab{
		const tab=document.createElement('div');tab.className='g-tab';tab.setAttribute('role','tab');tab.tabIndex=-1;
		Object.assign(tab.style,{display:'flex',alignItems:'center',justifyContent:'center',flexShrink:'0',whiteSpace:'nowrap'});
		label.parent=this;tab.append(label.element);label.showAll();
		const record:NotebookTab={child,label,element:tab,reorderable:false,visibleSignal:0,mnemonicSignal:0};
		record.mnemonicSignal=this.connectTabMnemonic(record);
		tab.addEventListener('click',event=>{
			if(!this.interactive(event,tab)&&!this.drag?.active)this.setCurrentPage(this.pageNum(child));
		});
		tab.addEventListener('keydown',event=>{
			if(event.target!==tab||this.interactive(event,tab))return;
			const visible=this.records.filter(r=>this.visible(r.child));
			let index=visible.indexOf(record);
			if(event.key==='ArrowRight')index=(index+1)%visible.length;
			else if(event.key==='ArrowLeft')index=(index+visible.length-1)%visible.length;
			else if(event.key==='Home')index=0;
			else if(event.key==='End')index=visible.length-1;
			else if(event.key===' '||event.key==='Enter'){this.setCurrentPage(this.pageNum(child));event.preventDefault();return;}
			else return;
			if(visible[index]){this.setCurrentPage(this.pageNum(visible[index].child));visible[index].element.focus();event.preventDefault();}
		});
		tab.addEventListener('pointerdown',event=>{
			if(event.button!==0||this.interactive(event,tab))return;
			this.setCurrentPage(this.pageNum(child));
			if(record.reorderable)this.drag={record,pointer:event.pointerId,startX:event.clientX,startY:event.clientY,active:false};
		});
		tab.addEventListener('pointermove',event=>{
			const drag=this.drag;
			if(!drag||drag.record!==record||event.pointerId!==drag.pointer)return;
			if(!drag.active){
				if(Math.abs(event.clientX-drag.startX)+Math.abs(event.clientY-drag.startY)<8)return;
				drag.active=true;tab.setPointerCapture(event.pointerId);this.setCurrentPage(this.pageNum(child));
			}
			const others=this.records.filter(r=>r!==record&&this.visible(r.child));
			const target=others.find(r=>event.clientX<r.element.getBoundingClientRect().left+r.element.getBoundingClientRect().width/2);
			let position=target?this.records.indexOf(target):this.records.length;
			if(position>this.records.indexOf(record))position--;
			this.reorderChild(child,position);event.preventDefault();
		});
		const finish=(event:PointerEvent)=>{
			const drag=this.drag;if(drag?.record!==record||drag.pointer!==event.pointerId)return;
			// Keep the active flag until the synthetic click from this pointerup.
			if(drag.active){event.preventDefault();setTimeout(()=>{if(this.drag===drag)this.drag=undefined;},0);}
			else this.drag=undefined;
		};
		tab.addEventListener('pointerup',finish);tab.addEventListener('pointercancel',finish);tab.addEventListener('lostpointercapture',finish);
		record.visibleSignal=child.connect('notify::visible',()=>{
			if(this.selected===child&&!this.visible(child))this.select(this.nextVisible(this.pageNum(child)));
			else if(!this.selected&&this.visible(child))this.select(child);
			else this.update();
		});
		return record;
	}
	// gtk_notebook_mnemonic_activate_switch_page, connected to each tab
	// label's mnemonic-activate; returning true skips the label's handler.
	private connectTabMnemonic(record:NotebookTab):number{
		return record.label.connect('mnemonic-activate',()=>{
			this.setCurrentPage(this.pageNum(record.child));
			if(this.selected===record.child)record.element.focus({preventScroll:true});
			return true;
		});
	}
	appendPage(child: GtkWidget, label: GtkWidget | string): number {return this.insertPage(child,label,-1);}
	insertPage(child:GtkWidget,label:GtkWidget|string,position:number):number{
		const widget=this.labelWidget(label);
		if(widget===child)throw Error('Notebook page cannot be its own tab label');
		position=position<0||position>this.children.length?this.children.length:Math.trunc(position);
		super.add(child);
		this.children.splice(this.children.length-1,1);this.children.splice(position,0,child);
		const record=this.makeTab(child,widget);
		this.records.splice(position,0,record);
		this.tabStrip.insertBefore(record.element,this.tabStrip.children[position]??null);
		this.pages.insertBefore(child.element,this.pages.children[position]??null);
		this.emit('page-added',child,position);
		this.select(this.selected??(this.visible(child)?child:undefined));
		return position;
	}
	getCurrentPage():number{return this.selected?this.pageNum(this.selected):-1;}
	getNPages():number{return this.children.length;}
	getNthPage(index:number):GtkWidget|undefined{return this.children[index<0?this.children.length-1:index];}
	pageNum(child:GtkWidget):number{return this.children.indexOf(child);}
	setCurrentPage(index:number):void {
		const child=this.getNthPage(index);
		if(child&&this.visible(child))this.select(child);
	}
	setTabReorderable(child:GtkWidget,reorderable:boolean):void{
		const record=this.record(child);if(!record)return;
		record.reorderable=Boolean(reorderable);record.element.toggleAttribute('data-reorderable',record.reorderable);
	}
	getTabReorderable(child:GtkWidget):boolean{return this.record(child)?.reorderable??false;}
	getTabLabel(child:GtkWidget):GtkWidget|undefined{return this.record(child)?.label;}
	setTabLabel(child:GtkWidget,label:GtkWidget|string):void{
		const record=this.record(child);if(!record||record.label===label)return;
		const widget=this.labelWidget(label);if(widget===child)throw Error('Notebook page cannot be its own tab label');
		record.label.disconnect(record.mnemonicSignal);record.label.parent=undefined;record.label.element.remove();
		record.label=widget;widget.parent=this;record.element.append(widget.element);widget.showAll();
		record.mnemonicSignal=this.connectTabMnemonic(record);this.queueResize();
	}
	reorderChild(child:GtkWidget,position:number):void{
		const index=this.pageNum(child);if(index<0)return;
		position=position<0||position>=this.children.length?this.children.length-1:Math.trunc(position);
		if(index===position)return;
		const [record]=this.records.splice(index,1);this.records.splice(position,0,record);
		this.children.splice(index,1);this.children.splice(position,0,child);
		const next=this.records[position+1];
		this.tabStrip.insertBefore(record.element,next?.element??null);
		this.pages.insertBefore(child.element,next?.child.element??null);
		this.select(this.selected);this.emit('page-reordered',child,position);this.queueResize();
	}
	private applyNotebookBorderWidth():void{
		const bw=this.getBorderWidth();
		if(!bw&&this.element.dataset.vgtkNotebookBorder===undefined)return;
		this.element.dataset.vgtkNotebookBorder='';
		const side=(prop:string)=>((Number(this.getProperty(prop))||0)+bw)+'px';
		this.element.style.marginTop=side('margin-top');
		this.element.style.marginBottom=side('margin-bottom');
		this.element.style.marginInlineStart=side('margin-start');
		this.element.style.marginInlineEnd=side('margin-end');
	}
	private update():void{
		this.tabs.hidden=!this.getProperty('show-tabs');
		this.element.classList.toggle('frame',this.getProperty('show-border')!==false);
		this.applyNotebookBorderWidth();
		for(const record of this.records){
			const {child,element:tab}=record,active=this.selected===child;
			child.element.style.gridArea='page';
			child.element.style.visibility=active?'':'hidden';
			child.element.style.opacity=active?'':'0';
			child.element.style.pointerEvents=active?'':'none';
			child.element.style.zIndex=active?'1':'0';
			child.element.toggleAttribute('inert',!active||!child.getProperty('sensitive'));
			child.element.setAttribute('aria-hidden',String(!active));
			tab.hidden=!this.visible(child);
			tab.classList.toggle('checked',active);tab.setAttribute('aria-selected',String(active));tab.tabIndex=active?0:-1;
		}
	}
	protected override propertyChanged(name:string,value:unknown):void{
		super.propertyChanged(name,value);
		if(name==='page'&&!this.syncingPage){
			const child=this.getNthPage(Number(value));this.select(child&&this.visible(child)?child:this.selected);
		}else if(name==='show-tabs'||name==='show-border'||name==='border-width'||name==='margin-top'||name==='margin-bottom'||name==='margin-start'||name==='margin-end')this.update();
	}
	removePage(position:number):void{const child=this.getNthPage(position);if(child)this.remove(child);}
	override remove(child:GtkWidget):void{
		const index=this.pageNum(child);
		if(index<0){
			const record=this.records.find(r=>r.label===child);
			if(record)this.setTabLabel(record.child,'');
			return;
		}
		const [record]=this.records.splice(index,1);
		const selected=this.selected===child?(this.destroying?undefined:this.nextVisible(index)):this.selected;
		child.disconnect(record.visibleSignal);record.label.disconnect(record.mnemonicSignal);
		child.element.style.removeProperty('grid-area');child.element.style.removeProperty('visibility');child.element.style.removeProperty('opacity');child.element.style.removeProperty('pointer-events');child.element.style.removeProperty('z-index');
		child.element.toggleAttribute('inert',!child.getProperty('sensitive'));child.element.removeAttribute('aria-hidden');
		record.label.parent=undefined;record.label.element.remove();record.element.remove();
		if(this.drag?.record===record)this.drag=undefined;
		super.remove(child);
		this.select(selected);this.emit('page-removed',child,index);
	}
	override showAll():void{super.showAll();for(const {label} of this.records)label.showAll();}
	override destroy():void{
		this.destroying=true;
		const labels=this.records.map(r=>r.label);super.destroy();
		for(const label of labels)label.destroy();
	}
}
export class GtkDrawingArea extends GtkWidget {
	readonly canvas: HTMLCanvasElement;
	private readonly observer: ResizeObserver;
	private frame?: number;
	private inDrawNow = false;
	constructor(properties: WidgetProperties = {}) {
		super(properties,'drawingarea','canvas');
		this.canvas = this.element as HTMLCanvasElement;
		this.canvas.classList.add('g-widget');
		this.canvas.style.display = 'block';
		this.canvas.style.width = '100%'; this.canvas.style.height = '100%';
		// Redraw synchronously inside ResizeObserver (before browser paint) so
		// the backing surface matches the resized CSS box without 1-frame stretching.
		this.observer = new ResizeObserver(() => this.drawNow());
		this.observer.observe(this.canvas);
	}
	private drawNow(): void {
		if (this.inDrawNow) return;
		if (this.frame !== undefined) { cancelAnimationFrame(this.frame); this.frame = undefined; }
		const width = this.canvas.clientWidth, height = this.canvas.clientHeight;
		if (!width || !height) return;
		const scale = this.canvas.ownerDocument.defaultView?.devicePixelRatio ?? 1;
		if (this.canvas.width !== Math.round(width*scale)) this.canvas.width = Math.round(width*scale);
		if (this.canvas.height !== Math.round(height*scale)) this.canvas.height = Math.round(height*scale);
		const context = this.canvas.getContext('2d');
		if (!context) return;
		context.setTransform(scale,0,0,scale,0,0);
		this.inDrawNow = true;
		try { this.emit('draw',context,width,height); }
		finally { this.inDrawNow = false; }
	}
	queueDraw(): void {
		if (this.frame !== undefined) return;
		this.frame = requestAnimationFrame(() => {
			this.frame = undefined;
			this.drawNow();
		});
	}
	override dispose(): void { this.observer.disconnect(); if (this.frame !== undefined) cancelAnimationFrame(this.frame); super.dispose(); }
}
export class GtkPopover extends GtkMenu {
	constructor(properties: WidgetProperties = {}) { super({position:'bottom',...properties}); this.element.classList.add('g-popover'); }
	popup(): void {
		const relative = this.getProperty<GtkWidget>('relative-to');
		if (!relative) throw Error('GtkPopover requires relative-to');
		const pairs: Record<string,[MenuAnchor,MenuAnchor]> = { top:['north','south'], bottom:['south','north'], left:['west','east'], right:['east','west'] };
		this.popupAtWidget(relative, ...pairs[this.getProperty<string>('position')] ?? ['south','north']);
	}
	override popdown(): void { const visible = this.getProperty('visible'); super.popdown(); if (visible) this.emit('closed'); }
}
// GtkIconSize (gtkiconfactory.c icon_sizes): menu, small toolbar, large
// toolbar, button, dnd, dialog
export type GtkIconSize='menu'|'small-toolbar'|'large-toolbar'|'button'|'dnd'|'dialog'|number;
const iconSizePixels:Record<string,number>={menu:16,'small-toolbar':16,'large-toolbar':24,button:16,dnd:32,dialog:48};
const iconSizeEnum=[0,16,16,24,16,32,48];
function iconPixels(size:GtkIconSize):number{return typeof size==='number'?iconSizeEnum[size]??-1:iconSizePixels[size]??-1;}

// gtk/gtktooltip.c and gtk/gtktooltipwindow.c. The text and markup
// properties hold the label (markup wins); the icon is a resolved URL as
// for GtkImage, since icon lookup happens in the worker. The
// GtkTooltipWindow (gtktooltipwindow.ui: a GtkBox with spacing 6 and margin
// 6 holding a GtkImage and a wrapping GtkLabel of at most 70 chars, the
// "tooltip" CSS node with background and csd) is built on first use.
export class GtkTooltip extends GObject implements TooltipWindowHost {
	private window?:{root:HTMLElement;box:GtkBox;image:GtkImage;label:GtkLabel};
	private tipArea?:TooltipArea;
	constructor(properties: Record<string,unknown> = {}) { super({text:'',markup:'','icon-name':'','icon-url':'','icon-size':-1,...properties}); }
	setText(text: string): void { this.setProperty('text',text); this.setProperty('markup',''); }
	setMarkup(markup: string): void { this.setProperty('markup',markup); }
	// gtk_tooltip_set_icon: GTK takes a GdkPixbuf, vgtk its URL; NULL hides
	setIcon(url?:string|null):void{this.setImage('',url??'',-1);}
	// gtk_tooltip_set_icon_from_icon_name; url is the worker's lookup result
	setIconFromIconName(iconName:string|null|undefined,size:GtkIconSize,url?:string):void{this.setImage(iconName??'',iconName?url??'':'',iconPixels(size));}
	// gtk_tooltip_set_icon_from_gicon: a GThemedIcon or GFileIcon, resolved to url
	setIconFromGicon(url:string|null|undefined,size:GtkIconSize):void{this.setImage('',url??'',iconPixels(size));}
	private setImage(name:string,url:string,size:number):void{
		this.freezeNotify();
		this.setProperty('icon-name',name);this.setProperty('icon-url',url);this.setProperty('icon-size',size);
		this.thawNotify();
	}
	// gtk_tooltip_set_tip_area, in widget coordinates; undefined unsets it
	setTipArea(rect?:TooltipArea|null):void{this.tipArea=rect?{...rect}:undefined;}
	getTipArea():TooltipArea|undefined{return this.tipArea;}
	reset():void{
		this.setMarkup('');this.setProperty('text','');
		this.setIcon(undefined);
		this.setTipArea(undefined);
	}
	protected override propertyChanged(name:string,value:unknown):void{
		super.propertyChanged(name,value);
		if(this.window&&['text','markup','icon-name','icon-url','icon-size'].includes(name))this.syncWindow();
	}
	// gtk_tooltip_window_set_label_markup / _text and set_image_icon*:
	// a NULL label or icon hides that child
	private syncWindow():void{
		const window=this.window;if(!window)return;
		const markup=this.getProperty<string>('markup'),text=this.getProperty<string>('text');
		if(markup){window.label.setMarkup(markup);window.label.show();}
		else if(text){window.label.setText(text);window.label.show();}
		else window.label.hide();
		const name=this.getProperty<string>('icon-name'),url=this.getProperty<string>('icon-url');
		if(name||url){
			window.image.freezeNotify();
			window.image.setProperty('icon-name',name);window.image.setProperty('src',url);window.image.setProperty('pixel-size',this.getProperty<number>('icon-size'));
			window.image.thawNotify();
			window.image.show();
		}else window.image.hide();
	}
	presentWindow(widget:GtkWidget):HTMLElement{
		if(!this.window){
			const root=document.createElement('div');
			root.className='g-tooltip background csd';
			root.setAttribute('role','tooltip');
			root.setAttribute('data-vgtk','');
			Object.assign(root.style,{position:'fixed',left:'0',top:'0',zIndex:'10001',pointerEvents:'none',display:'flex',boxSizing:'border-box'});
			const box=new GtkBox({orientation:'horizontal',spacing:6,'margin-top':6,'margin-bottom':6,'margin-start':6,'margin-end':6,visible:true});
			const image=new GtkImage({'icon-name':'image-missing'});
			const label=new GtkLabel({wrap:true,'max-width-chars':70});
			box.packStart(image,false,false,0);box.packStart(label,false,false,0);
			root.append(box.element);
			this.window={root,box,image,label};
		}
		const root=this.window.root;
		root.hidden=false;
		root.style.display='flex';
		applyThemeScope(root,themeScopeOf(widget.element)??defaultThemeScope);
		if(!root.isConnected)widget.element.ownerDocument.body.append(root);
		this.syncWindow();
		return root;
	}
	hideWindow():void{if(this.window){this.window.root.hidden=true;this.window.root.style.display='none';}}
	override dispose():void{
		if(this.window){this.window.box.destroy();this.window.root.remove();this.window=undefined;}
		super.dispose();
	}
}
registerTooltipType(GtkTooltip);
export { GtkSettings } from './settings';
