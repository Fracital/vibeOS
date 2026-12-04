// GTK gtk/gtkbutton.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// Native button focus and activation replace GtkButton's GDK input window.
import { GtkBin } from './container';
import { GtkLabel } from './label';
import { GtkBox } from './box';
import { GtkSettings } from './settings';
import {IntegerAlignment} from './integerAlignment';
import type { GtkWidget, WidgetProperties } from './widget';

export class GtkButton extends GtkBin {
	private labelWidget?: GtkLabel;
	private imageContent?: GtkBox;
	private managedImage?: GtkWidget;
	private imageObserver?:ResizeObserver;
	private imageSettingId?:number;
	private imageLayoutStyle?:{display:string;alignItems:string;justifyContent:string};
	private readonly imageThemeChanged=()=>this.updateImageVisibility();
	private readonly integerAlignment:IntegerAlignment;
	private customBoxDisplay?:string;
	private allocated=false;
	constructor(properties: WidgetProperties = {}, node = 'button') {
		super({ label: '', 'use-underline': false, relief: 'normal', image:undefined, 'image-position':'left', 'always-show-image':false, ...properties }, node, 'button');
		this.integerAlignment=new IntegerAlignment(this.element);
		(this.element as HTMLButtonElement).type = 'button';
		this.listen('click', () => this.clicked());
		this.listen('pointerdown', () => this.emit('pressed'));
		this.listen('pointerup', () => this.emit('released'));
		this.updateLabel();
		this.updateRelief();
	}
	private updateLabel(): void {
		const image=this.getProperty<GtkWidget|undefined>('image');
		if(image||this.imageContent){this.rebuildImageChild(image);return;}
		const label = this.getProperty<string>('label');
		if (!label) {
			if (this.labelWidget) {
				this.labelWidget.destroy();
				this.labelWidget = undefined;
			}
			this.element.classList.remove('text-button');
			return;
		}
		if (!this.labelWidget) {
			this.getChild()?.destroy();
			this.labelWidget = this.newLabel({ visible: true, label });
			super.add(this.labelWidget);
			this.integerAlignment.set(this.labelWidget.element,true,true);
		} else if (this.getProperty('use-underline')) {
			this.labelWidget.setTextWithMnemonic(label);
			this.labelWidget.setMnemonicWidget(this);
		} else {
			this.labelWidget.setText(label);
			this.labelWidget.setMnemonicWidget(undefined);
		}
		this.element.classList.add('text-button');
	}
	// gtk_button_construct_child: image+label uses the ordinary button
	// gadget, not text-button or image-button. The latter are exclusive.
	private rebuildImageChild(image:GtkWidget|undefined):void{
		if(this.imageContent){
			if(this.managedImage?.parent===this.imageContent)this.imageContent.remove(this.managedImage);
			this.imageContent.destroy();this.imageContent=undefined;this.labelWidget=undefined;
		}
		this.managedImage=image;
		this.element.classList.remove('text-button','image-button');
		if(!image){this.stopImageWatch();this.restoreImageLayout();this.updateLabel();return;}
		this.getChild()?.destroy();this.labelWidget=undefined;
		const label=this.getProperty<string>('label'),position=this.getProperty<string>('image-position');
		const vertical=position==='top'||position==='bottom';
		const content=new GtkBox({visible:true,halign:'center',valign:'center',orientation:vertical?'vertical':'horizontal'});
		this.imageContent=content;
		image.setProperty('no-show-all',true);
		image.setProperty('valign','center');
		image.setProperty('halign','center');
		const trailing=position==='right'||position==='bottom';
		if(label)this.labelWidget=this.newLabel({visible:true,label,valign:'center',halign:'center'});
		const children=trailing?[this.labelWidget,image]:[image,this.labelWidget];
		for(const child of children)if(child)content.packStart(child,false,false);
		if(!this.imageLayoutStyle)this.imageLayoutStyle={display:this.element.style.display,alignItems:this.element.style.alignItems,justifyContent:this.element.style.justifyContent};
		Object.assign(this.element.style,{display:'inline-flex',alignItems:'center',justifyContent:'center'});
		content.element.style.display='inline-flex';
		content.element.style.verticalAlign='middle';
		content.element.style.gap='var(--vgtk-button-image-spacing, 2px)';
		super.add(content);this.integerAlignment.set(content.element,true,true);
		if(!label)this.element.classList.add('image-button');
		if(!this.imageObserver){
			this.imageObserver=new ResizeObserver(this.imageThemeChanged);this.imageObserver.observe(this.element);
			this.imageSettingId=GtkSettings.getDefault().connect('notify::gtk-button-images',this.imageThemeChanged);
			this.element.ownerDocument.addEventListener('vgtk:theme-changed',this.imageThemeChanged);
		}
		this.updateImageVisibility();this.queueResize();
	}
	// gtk_button_construct_child: with use-underline the label is
	// gtk_label_new_with_mnemonic and its mnemonic widget is the button.
	private newLabel(properties:WidgetProperties):GtkLabel{
		const underline=Boolean(this.getProperty('use-underline'));
		return new GtkLabel({...properties,'use-underline':underline,'mnemonic-widget':underline?this:undefined});
	}
	private updateImageVisibility():void{
		if(!this.managedImage)return;
		const scoped=getComputedStyle(this.element).getPropertyValue('--vgtk-button-images').trim();
		const setting=scoped?scoped==='1':GtkSettings.getDefault().getProperty<boolean>('gtk-button-images');
		this.managedImage.setVisible(!this.getProperty('label')||!!this.getProperty('always-show-image')||setting);
	}
	private restoreImageLayout():void{if(this.imageLayoutStyle){Object.assign(this.element.style,this.imageLayoutStyle);this.imageLayoutStyle=undefined;}}
	private stopImageWatch():void{
		this.imageObserver?.disconnect();this.imageObserver=undefined;
		if(this.imageSettingId!==undefined)GtkSettings.getDefault().disconnect(this.imageSettingId);
		this.imageSettingId=undefined;
		this.element.ownerDocument.removeEventListener('vgtk:theme-changed',this.imageThemeChanged);
	}
	setImage(image?:GtkWidget):void{this.setProperty('image',image);}
	getImage():GtkWidget|undefined{return this.getProperty('image');}
	setImagePosition(position:'left'|'right'|'top'|'bottom'):void{this.setProperty('image-position',position);}
	setAlwaysShowImage(value:boolean):void{this.setProperty('always-show-image',value);}
	private updateRelief(): void {
		this.element.classList.toggle('flat', this.getProperty('relief') === 'none');
	}
	override add(child: GtkWidget): void {
		if(this.imageContent){this.setImage(undefined);}
		if (this.labelWidget) {
			this.labelWidget.destroy();
			this.labelWidget = undefined;
			this.element.classList.remove('text-button');
		}
		super.add(child);
		if(child instanceof GtkBox){
			// gtk_button_allocate passes the full gadget content allocation
			// to a custom child. A native HTML button otherwise centers its
			// anonymous content box at a fractional CSS position.
			this.customBoxDisplay=this.element.style.display;
			this.element.style.display='inline-grid';
			this.integerAlignment.set(child.element,child.getProperty('halign')==='center',child.getProperty('valign')==='center');
			this.setChildAllocated(this.allocated);
		}else this.integerAlignment.set(child.element,true,true);
	}
	override remove(child:GtkWidget):void{
		if(child===this.getChild()&&this.customBoxDisplay!==undefined){
			this.element.style.display=this.customBoxDisplay;this.customBoxDisplay=undefined;
			this.setChildAllocated(false);
		}
		this.integerAlignment.remove(child.element);super.remove(child);
	}
	// gtk_button_size_allocate gives the child the whole content allocation,
	// even below the child's minimum: a 26 px panel's clock button gets 22 px
	// for its two 13 px rows, and a 200 px tasklist button its label width,
	// which the label then ellipsizes. An auto grid track would instead grow
	// to the child's min-content and overflow the button. Only an allocated
	// button does this; measurement clones restore the auto tracks
	// (prepareRequisitionClone), so the requisition stays the child's.
	override sizeAllocate(allocation:{x:number;y:number;width:number;height:number}):void{
		super.sizeAllocate(allocation);
		this.allocated=true;
		this.setChildAllocated(this.customBoxDisplay!==undefined);
	}
	private setChildAllocated(allocated:boolean):void{
		const style=this.element.style;
		if(allocated){
			if(style.gridTemplateColumns!=='minmax(0px, 1fr)')style.gridTemplateColumns='minmax(0,1fr)';
			if(style.gridTemplateRows!=='minmax(0px, 1fr)')style.gridTemplateRows='minmax(0,1fr)';
			this.element.setAttribute('data-vgtk-button-allocated','');
		}else if(this.element.hasAttribute('data-vgtk-button-allocated')){
			style.gridTemplateColumns='';style.gridTemplateRows='';
			this.element.removeAttribute('data-vgtk-button-allocated');
		}
	}
	override dispose():void{this.stopImageWatch();this.integerAlignment.dispose();super.dispose();}
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if (name === 'label'||name==='use-underline'||name==='image'||name==='image-position') this.updateLabel();
		if(name==='always-show-image')this.updateImageVisibility();
		if (name === 'relief') this.updateRelief();
	}
	setLabel(label: string): void { this.setProperty('label', label); }
	setUseUnderline(value:boolean):void{this.setProperty('use-underline',Boolean(value));}
	getUseUnderline():boolean{return Boolean(this.getProperty('use-underline'));}
	clicked(): void { this.emit('clicked'); }
	// gtk_widget_activate on GtkButton's activate_signal. gtk_real_button_activate
	// shows the button pressed for ACTIVATE_TIMEOUT (250 ms) before clicked;
	// the native button has no settable :active state, so clicked runs now.
	activate():void{
		if(!this.getProperty('sensitive'))return;
		this.emit('activate');this.clicked();
	}
}
