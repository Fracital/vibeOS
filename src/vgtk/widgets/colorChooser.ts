// GTK 3.24 gtk/gtkcolorchooserdialog.c, gtkcolorchooserwidget.c,
// gtkcolorswatch.c, gtkcoloreditor.c, gtkcolorplane.c, gtkcolorutils.c
// and gdk/gdkrgba.c (/home/dev/src/xfce-demo/upstream/gtk3),
// LGPL-2.1-or-later. The org.gtk.Settings.ColorChooser keys
// (custom-colors, selected-color) live in colorChooserSettings, which
// keeps them for the page realm's lifetime like GSettings' memory backend;
// a host can install a persistent store with setColorChooserSettingsStore.
// Not ported: drag and drop between swatches, the eyedropper (no
// GtkColorPicker backend on Broadway), the editor's per-channel spin
// button popups, accessible names, and the pango_color_parse name table
// (gdkRgbaParse accepts '#' hex and rgb()/rgba() but not X11 names).
import {GtkBox} from './box';
import {GtkButton} from './button';
import {GtkEntry} from './entry';
import {GtkGrid} from './grid';
import {GtkImage} from './image';
import {GtkLabel} from './label';
import {GtkScale} from './scale';
import {GtkPopover} from './misc';
import {GtkDialog,type GtkWindow} from './window';
import {GtkWidget,type WidgetProperties} from './widget';
import {GtkContainer} from './container';
import type {GdkRGBA} from './colorButton';

export const GTK_RESPONSE_OK=-5,GTK_RESPONSE_CANCEL=-6;

// pango_color_parse for '#' specs: 3, 6, 9 or 12 hex digits, each channel
// widened to 16 bits by bit replication
function pangoHexColor(spec:string):[number,number,number]|undefined{
	const digits=spec.slice(1);
	if(!/^[0-9a-fA-F]+$/.test(digits)||digits.length%3||digits.length<3||digits.length>12)return;
	const n=digits.length/3,channels:number[]=[];
	for(let i=0;i<3;i++){
		let c=parseInt(digits.slice(i*n,i*n+n),16),bits=n*4;
		c<<=16-bits;
		while(bits<16){c|=c>>bits;bits*=2;}
		channels.push(c);
	}
	return channels as [number,number,number];
}
// gdk_rgba_parse
export function gdkRgbaParse(spec:string):GdkRGBA|undefined{
	let str=spec,hasAlpha:boolean;
	if(str.startsWith('rgba')){hasAlpha=true;str=str.slice(4);}
	else if(str.startsWith('rgb')){hasAlpha=false;str=str.slice(3);}
	else{
		const c=spec.startsWith('#')?pangoHexColor(spec):undefined;
		return c&&{red:c[0]/65535,green:c[1]/65535,blue:c[2]/65535,alpha:1};
	}
	// parse_rgb_value: a number, optionally a percentage
	const value=String.raw`\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*(%?)\s*`;
	const m=new RegExp('^\\s*\\('+value+','+value+','+value+(hasAlpha?','+String.raw`\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*`:'')+'\\)\\s*$').exec(str);
	if(!m)return;
	const channel=(v:string,percent:string)=>Number(v)/(percent?100:255);
	const clamp=(v:number)=>Math.min(1,Math.max(0,v));
	const a=hasAlpha?Number(m[7]):1;
	if(!Number.isFinite(a))return;
	return {red:clamp(channel(m[1],m[2])),green:clamp(channel(m[3],m[4])),blue:clamp(channel(m[5],m[6])),alpha:clamp(a)};
}
// gdk_rgba_to_string
export function gdkRgbaToString(rgba:GdkRGBA):string{
	const c=(v:number)=>Math.trunc(0.5+Math.min(1,Math.max(0,v))*255);
	if(rgba.alpha>0.999)return 'rgb('+c(rgba.red)+','+c(rgba.green)+','+c(rgba.blue)+')';
	// g_ascii_formatd "%g"
	return 'rgba('+c(rgba.red)+','+c(rgba.green)+','+c(rgba.blue)+','+String(Number(Math.min(1,Math.max(0,rgba.alpha)).toPrecision(6)))+')';
}
export function gdkRgbaEqual(a:GdkRGBA,b:GdkRGBA):boolean{return a.red===b.red&&a.green===b.green&&a.blue===b.blue&&a.alpha===b.alpha;}
// the swatches of a palette grid or of the custom box
const childrenOf=(w:GtkWidget):GtkWidget[]=>w instanceof GtkContainer?w.getChildren():[];
const copy=(c:GdkRGBA):GdkRGBA=>({red:c.red,green:c.green,blue:c.blue,alpha:c.alpha});

// gtkcolorutils.c hsv_to_rgb / rgb_to_hsv
export function gtkHsvToRgb(h:number,s:number,v:number):[number,number,number]{
	if(s===0)return [v,v,v];
	let hue=h*6;
	if(hue===6)hue=0;
	const i=Math.trunc(hue),f=hue-i,p=v*(1-s),q=v*(1-s*f),t=v*(1-s*(1-f));
	switch(i){
		case 0:return [v,t,p];
		case 1:return [q,v,p];
		case 2:return [p,v,t];
		case 3:return [p,q,v];
		case 4:return [t,p,v];
		default:return [v,p,q];
	}
}
export function gtkRgbToHsv(r:number,g:number,b:number):[number,number,number]{
	const max=r>g?(r>b?r:b):(g>b?g:b),min=r>g?(g<b?g:b):(r<b?r:b);
	const v=max,s=max!==0?(max-min)/max:0;
	let h=0;
	if(s!==0){
		const delta=max-min;
		if(r===max)h=(g-b)/delta;
		else if(g===max)h=2+(b-r)/delta;
		else h=4+(r-g)/delta;
		h/=6;
		if(h<0)h+=1;else if(h>1)h-=1;
	}
	return [h,s,v];
}

// org.gtk.Settings.ColorChooser
export interface ColorChooserSettingsStore {
	customColors:GdkRGBA[];
	selectedColor:{selected:boolean;color:GdkRGBA};
}
let settingsStore:ColorChooserSettingsStore={customColors:[],selectedColor:{selected:false,color:{red:1,green:1,blue:1,alpha:1}}};
export const colorChooserSettings={
	getCustomColors:():GdkRGBA[]=>settingsStore.customColors.map(copy),
	setCustomColors:(colors:readonly GdkRGBA[])=>{settingsStore.customColors=colors.map(copy);},
	getSelectedColor:()=>({selected:settingsStore.selectedColor.selected,color:copy(settingsStore.selectedColor.color)}),
	setSelectedColor:(selected:boolean,color:GdkRGBA)=>{settingsStore.selectedColor={selected,color:copy(color)};},
};
export function setColorChooserSettingsStore(store:ColorChooserSettingsStore):void{settingsStore=store;}

// gtkcolorswatch.c INTENSITY
const intensity=(c:GdkRGBA)=>c.red*0.30+c.green*0.59+c.blue*0.11;

export class GtkColorSwatch extends GtkWidget {
	private color?:GdkRGBA;
	private icon?:GtkImage;
	private popover?:GtkPopover;
	constructor(properties:WidgetProperties={}){
		super({selectable:true,'has-menu':true,'use-alpha':true,'can-drop':false,...properties},'colorswatch');
		Object.assign(this.element.style,{
			display:'inline-flex',
			alignItems:'center',
			justifyContent:'center',
			minWidth:'42px',
			minHeight:'28px',
			width:'42px',
			height:'28px',
			margin:'1px',
			border:'1px solid rgba(0,0,0,0.22)',
			borderRadius:'3px',
			boxSizing:'border-box',
			cursor:'pointer',
			position:'relative',
			flexShrink:'0',
		});
		this.element.tabIndex=0;
		this.element.setAttribute('role','radio');
		this.element.setAttribute('aria-checked','false');
		// tap_action: one primary press selects, a second one activates;
		// the secondary button opens the Customize popover
		this.listen('click',event=>{
			const e=event as MouseEvent;
			if(e.detail>1)this.emit('activate');
			else this.primaryAction();
		});
		this.listen('contextmenu',event=>{
			event.preventDefault();
			if(this.color&&this.getProperty('has-menu'))this.doPopup();
		});
		this.listen('keydown',event=>{
			const key=(event as KeyboardEvent).key;
			if(key!==' '&&key!=='Enter')return;
			// handled: the dialog must not also activate its default
			event.preventDefault();event.stopPropagation();
			// swatch_key_press
			if(this.color&&this.getProperty('selectable')&&!this.isSelected())this.setSelected(true);
			else this.emit('activate');
		});
	}
	// swatch_primary_action
	primaryAction():boolean{
		if(!this.color){this.emit('activate');return true;}
		if(this.getProperty('selectable')&&!this.isSelected()){this.setSelected(true);return true;}
		return false;
	}
	// do_popup
	private doPopup():void{
		if(!this.popover){
			const popover=new GtkPopover({'relative-to':this});
			const box=new GtkBox({orientation:'vertical',visible:true,'margin-top':10,'margin-bottom':10,'margin-start':10,'margin-end':10});
			const item=new GtkButton({label:'Customize',relief:'none',visible:true});
			item.connect('clicked',()=>{popover.popdown();this.emit('customize');});
			box.add(item);popover.add(box);
			this.popover=popover;
		}
		this.popover.popup();
	}
	isSelected():boolean{return this.element.classList.contains('selected');}
	// GTK_STATE_FLAG_SELECTED; the chooser listens to state-flags-changed
	setSelected(selected:boolean):void{
		if(this.isSelected()===selected)return;
		this.element.classList.toggle('selected',selected);
		this.element.setAttribute('aria-checked',String(selected));
		this.element.style.boxShadow=selected?'inset 0 0 0 2px #ffffff, 0 0 0 1px #000000':'';
		this.emit('state-flags-changed',!selected);
	}
	// gtk_color_swatch_set_rgba
	setRgba(color:GdkRGBA):void{
		this.color=copy(color);
		this.element.classList.toggle('light',intensity(color)>0.5);
		this.element.classList.toggle('dark',intensity(color)<=0.5);
		const {red,green,blue,alpha}=color;
		this.element.style.backgroundColor='rgba('+[red*255,green*255,blue*255,this.getProperty('use-alpha')?alpha:1].join(',')+')';
		this.notify('rgba');
	}
	// gtk_color_swatch_get_rgba: white when the swatch has no color
	getRgba():GdkRGBA{return this.color?copy(this.color):{red:1,green:1,blue:1,alpha:1};}
	hasColor():boolean{return Boolean(this.color);}
	setIcon(name:string):void{
		this.icon?.destroy();
		this.icon=new GtkImage({'icon-name':name,'pixel-size':16,visible:true});
		this.icon.parent=this;
		this.element.append(this.icon.element);
	}
	setSelectable(value:boolean):void{this.setProperty('selectable',value);}
	setUseAlpha(value:boolean):void{this.setProperty('use-alpha',value);if(this.color)this.setRgba(this.color);}
	setCanDrop(value:boolean):void{this.setProperty('can-drop',value);}
	override destroy():void{this.popover?.destroy();this.icon?.destroy();super.destroy();}
}

// GtkColorPlane: saturation runs left to right, value bottom to top
interface ColorPlaneModel {getSv():[number,number];setSv(s:number,v:number):void;getHue():number}
export class GtkColorPlane extends GtkWidget {
	private readonly editor:ColorPlaneModel;
	constructor(editor:ColorPlaneModel,properties:WidgetProperties={}){
		super({'width-request':300,'height-request':300,...properties},'plane');
		this.editor=editor;
		this.element.tabIndex=0;
		this.element.style.position='relative';
		const update=(e:PointerEvent)=>{
			const box=this.element.getBoundingClientRect();
			if(!box.width||!box.height)return;
			const s=Math.min(1,Math.max(0,(e.clientX-box.left)/box.width)),v=Math.min(1,Math.max(0,1-(e.clientY-box.top)/box.height));
			this.editor.setSv(s,v);
		};
		this.listen('pointerdown',event=>{const e=event as PointerEvent;this.element.setPointerCapture?.(e.pointerId);this.grabFocus();update(e);});
		this.listen('pointermove',event=>{const e=event as PointerEvent;if(e.buttons&1)update(e);});
		this.listen('keydown',event=>{
			const e=event as KeyboardEvent,step=e.altKey?0.1:0.01;
			const moves:Record<string,[number,number]>={ArrowUp:[step,0],ArrowDown:[-step,0],ArrowLeft:[0,-step],ArrowRight:[0,step]};
			const move=moves[e.key];
			if(!move)return;
			e.preventDefault();
			this.svMove(move[0],move[1]);
		});
		this.paint();
	}
	// sv_move, which upstream calls with (ds, dv) swapped for Up/Down:
	// Up and Down change saturation, Left and Right change value
	svMove(ds:number,dv:number):boolean{
		let [s,v]=this.editor.getSv();
		const step=(x:number,d:number)=>x+d>1?(x<1?1:undefined):x+d<0?(x>0?0:undefined):x+d;
		const ns=step(s,ds),nv=step(v,dv);
		if(ns===undefined||nv===undefined)return false;
		s=ns;v=nv;
		this.editor.setSv(s,v);
		return true;
	}
	paint():void{
		const [r,g,b]=gtkHsvToRgb(this.editor.getHue(),1,1);
		this.element.style.background='linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, rgb('+[r*255,g*255,b*255].join(',')+'))';
	}
}

export class GtkColorEditor extends GtkBox {
	private h=0;
	private s=0;
	private v=0;
	private a=1;
	private textChanged=false;
	private readonly swatch:GtkColorSwatch;
	private readonly entry:GtkEntry;
	private readonly plane:GtkColorPlane;
	private readonly hueSlider:GtkScale;
	private readonly alphaSlider:GtkScale;
	private syncing=false;
	constructor(properties:WidgetProperties={}){
		super({orientation:'vertical','use-alpha':true,...properties});
		this.element.classList.add('g-coloreditor');
		const grid=new GtkGrid({visible:true,'row-spacing':12,'column-spacing':12});
		this.hueSlider=new GtkScale({orientation:'vertical',min:0,max:1,step:0.01,value:0,'draw-value':false,visible:true});
		this.hueSlider.addCssClass('marks-before');
		this.plane=new GtkColorPlane({getSv:()=>[this.s,this.v],setSv:(s,v)=>{this.s=s;this.v=v;this.hsvChanged();},getHue:()=>this.h},{visible:true,hexpand:true,vexpand:true});
		this.alphaSlider=new GtkScale({orientation:'horizontal',min:0,max:1,step:0.01,value:1,'draw-value':false,visible:true,'no-show-all':true});
		const row=new GtkBox({orientation:'horizontal',spacing:12,visible:true});
		this.swatch=new GtkColorSwatch({visible:true,selectable:false,'has-menu':false,'width-request':48,'height-request':32});
		this.entry=new GtkEntry({visible:true,'width-chars':10,'max-width-chars':10,hexpand:true});
		row.packStart(this.swatch,false,false);row.packStart(this.entry,true,true);
		grid.attach(this.hueSlider,0,0,1,1);grid.attach(this.plane,1,0,1,1);
		grid.attach(this.alphaSlider,1,1,1,1);grid.attach(row,1,2,1,1);
		this.packStart(grid,true,true);
		this.hueSlider.connect('value-changed',()=>{if(this.syncing)return;this.h=this.hueSlider.getValue();this.hsvChanged();});
		this.alphaSlider.connect('value-changed',()=>{if(this.syncing)return;this.a=this.alphaSlider.getValue();this.hsvChanged();});
		this.entry.connect('changed',()=>{this.textChanged=true;});
		this.entry.connect('activate',()=>this.entryApply());
		this.entry.connect('focus-out-event',()=>{this.entryApply();return false;});
		this.updateAlphaVisible();
	}
	private updateAlphaVisible():void{this.alphaSlider.setVisible(Boolean(this.getProperty('use-alpha')));}
	protected override propertyChanged(name:string,value:unknown):void{
		super.propertyChanged(name,value);
		if(name==='use-alpha'&&this.alphaSlider)this.updateAlphaVisible();
	}
	setUseAlpha(value:boolean):void{this.setProperty('use-alpha',Boolean(value));}
	// entry_set_rgba
	private entrySetRgba(color:GdkRGBA):void{
		const round=(v:number)=>Math.min(255,Math.max(0,Math.floor(v*255+0.5))).toString(16).toUpperCase().padStart(2,'0');
		this.entry.setText('#'+round(color.red)+round(color.green)+round(color.blue));
		this.textChanged=false;
	}
	// entry_apply
	entryApply():void{
		if(!this.textChanged)return;
		const color=gdkRgbaParse(this.entry.getText());
		if(color){color.alpha=this.a;this.setRgba(color);}
		this.textChanged=false;
	}
	getEntry():GtkEntry{return this.entry;}
	getPlane():GtkColorPlane{return this.plane;}
	private syncScales():void{
		this.syncing=true;
		try{this.hueSlider.setValue(this.h);this.alphaSlider.setValue(this.a);}
		finally{this.syncing=false;}
		this.plane.paint();
	}
	// hsv_changed
	private hsvChanged():void{
		const color=this.getRgba();
		this.swatch.setRgba(color);
		this.syncScales();
		this.entrySetRgba(color);
		this.notify('rgba');
	}
	// gtk_color_editor_get_rgba
	getRgba():GdkRGBA{
		const [red,green,blue]=gtkHsvToRgb(this.h,this.s,this.v);
		return {red,green,blue,alpha:this.a};
	}
	// gtk_color_editor_set_rgba
	setRgba(color:GdkRGBA):void{
		[this.h,this.s,this.v]=gtkRgbToHsv(color.red,color.green,color.blue);
		this.a=color.alpha;
		this.syncScales();
		this.swatch.setRgba(color);
		this.entrySetRgba(color);
		this.notify('rgba');
	}
}

// add_default_palette
const defaultColors=[
	['#99c1f1','#62a0ea','#3584e4','#1c71d8','#1a5fb4'],
	['#8ff0a4','#57e389','#33d17a','#2ec27e','#26a269'],
	['#f9f06b','#f8e45c','#f6d32d','#f5c211','#e5a50a'],
	['#ffbe6f','#ffa348','#ff7800','#e66100','#c64600'],
	['#f66151','#ed333b','#e01b24','#c01c28','#a51d2d'],
	['#dc8add','#c061cb','#9141ac','#813d9c','#613583'],
	['#cdab8f','#b5835a','#986a44','#865e3c','#63452c'],
	['#ffffff','#f6f5f4','#deddda','#c0bfbc','#9a9996'],
	['#77767b','#5e5c64','#3d3846','#241f31','#000000'],
];
export const GTK_COLOR_CHOOSER_DEFAULT_PALETTE:readonly string[]=defaultColors.flat();
export const GTK_COLOR_CHOOSER_DEFAULT_NAMES:readonly string[]=['Very Light Blue','Light Blue','Blue','Dark Blue','Very Dark Blue',
	'Very Light Green','Light Green','Green','Dark Green','Very Dark Green','Very Light Yellow','Light Yellow','Yellow','Dark Yellow','Very Dark Yellow',
	'Very Light Orange','Light Orange','Orange','Dark Orange','Very Dark Orange','Very Light Red','Light Red','Red','Dark Red','Very Dark Red',
	'Very Light Purple','Light Purple','Purple','Dark Purple','Very Dark Purple','Very Light Brown','Light Brown','Brown','Dark Brown','Very Dark Brown',
	'White','Light Gray 1','Light Gray 2','Light Gray 3','Light Gray 4','Dark Gray 1','Dark Gray 2','Dark Gray 3','Dark Gray 4','Black'];

export class GtkColorChooserWidget extends GtkBox {
	private readonly palette:GtkBox;
	private readonly editor:GtkColorEditor;
	private readonly customLabel:GtkLabel;
	private readonly custom:GtkBox;
	private readonly button:GtkColorSwatch;
	private current?:GtkColorSwatch;
	private useAlpha=true;
	private hasDefaultPalette=false;
	constructor(properties:WidgetProperties={}){
		const {rgba,'use-alpha':useAlpha,'show-editor':showEditor,...rest}=properties;
		super({orientation:'vertical',...rest});
		this.element.classList.add('g-colorchooser');
		this.palette=new GtkBox({orientation:'vertical',spacing:0,visible:true});
		this.add(this.palette);
		this.addDefaultPalette();
		this.custom=new GtkBox({orientation:'horizontal',spacing:4,'margin-top':12,visible:true});
		this.palette.packEnd(this.custom,false,true);
		this.customLabel=new GtkLabel({label:'Custom',halign:'start',visible:true});
		this.palette.packEnd(this.customLabel,false,true);
		this.button=new GtkColorSwatch({name:'add-color-button',visible:true,'tooltip-text':'Create a custom color'});
		this.button.connect('activate',()=>this.buttonActivate());
		this.button.setIcon('list-add-symbolic');
		this.button.setSelectable(false);
		this.custom.add(this.button);
		let i=0;
		for(const color of colorChooserSettings.getCustomColors()){
			i++;
			const p=new GtkColorSwatch({visible:true});
			p.setRgba(color);p.setCanDrop(true);
			this.connectCustomSignals(p);
			this.custom.add(p);
			if(i===9)break;
		}
		this.editor=new GtkColorEditor({halign:'center',hexpand:true,'no-show-all':true});
		this.editor.connect('notify::rgba',()=>{if(this.editor.getProperty('visible'))this.notify('rgba');});
		const box=new GtkBox({orientation:'horizontal',visible:true});
		box.add(this.editor);
		this.add(box);
		const selected=colorChooserSettings.getSelectedColor();
		if(selected.selected)this.setRgba(selected.color);
		this.palette.setProperty('no-show-all',true);
		if(useAlpha!==undefined)this.setUseAlpha(Boolean(useAlpha));
		if(rgba)this.setRgba(rgba as GdkRGBA);
		if(showEditor)this.setShowEditor(true);
	}
	private connectSwatchSignals(p:GtkColorSwatch):void{
		// swatch_activate: _gtk_color_chooser_color_activated
		p.connect('activate',()=>this.emit('color-activated',p.getRgba()));
		p.connect('customize',()=>this.swatchCustomize(p));
		p.connect('state-flags-changed',()=>{if(p.isSelected())this.selectSwatch(p);});
	}
	private connectCustomSignals(p:GtkColorSwatch):void{
		this.connectSwatchSignals(p);
		p.connect('notify::rgba',()=>this.saveCustomColors());
	}
	// select_swatch
	private selectSwatch(swatch:GtkColorSwatch):void{
		if(this.current===swatch)return;
		const previous=this.current;
		this.current=swatch;
		previous?.setSelected(false);
		swatch.setSelected(true);
		const color=swatch.getRgba();
		colorChooserSettings.setSelectedColor(true,color);
		if(this.editor.getProperty('visible'))this.editor.setRgba(color);
		else this.notify('rgba');
	}
	// swatch_customize
	private swatchCustomize(swatch:GtkColorSwatch):void{
		this.editor.setRgba(swatch.getRgba());
		this.palette.hide();this.editor.show();
		this.notify('show-editor');
	}
	// button_activate: "somewhat random, makes the hairline nicely visible"
	private buttonActivate():void{
		this.editor.setRgba({red:0.75,green:0.25,blue:0.25,alpha:1});
		this.palette.hide();this.editor.show();
		this.notify('show-editor');
	}
	// save_custom_colors: every custom swatch after the "+" button
	private saveCustomColors():void{
		const colors=this.custom.getChildren().slice(1).filter(c=>(c as GtkColorSwatch).hasColor()).map(c=>(c as GtkColorSwatch).getRgba());
		colorChooserSettings.setCustomColors(colors);
	}
	// add_palette
	private addPaletteInternal(orientation:'horizontal'|'vertical',colorsPerLine:number,colors:readonly GdkRGBA[],names?:readonly string[]):void{
		const grid=new GtkGrid({'margin-bottom':12,'row-spacing':2,'column-spacing':4,visible:true});
		this.palette.add(grid);
		const rtl=Boolean(this.element.closest('[dir="rtl"]'));
		const left=rtl?colorsPerLine-1:0,right=rtl?0:colorsPerLine-1;
		colors.forEach((color,i)=>{
			const p=new GtkColorSwatch({visible:true,'tooltip-text':names?names[i]:undefined});
			p.setRgba(color);
			this.connectSwatchSignals(p);
			const line=Math.trunc(i/colorsPerLine),pos=i%colorsPerLine;
			if(orientation==='horizontal'){
				if(pos===left)p.addCssClass('left');else if(pos===right)p.addCssClass('right');
				grid.attach(p,pos,line,1,1);
			}else{
				if(pos===0)p.addCssClass('top');else if(pos===colorsPerLine-1)p.addCssClass('bottom');
				grid.attach(p,line,pos,1,1);
			}
		});
		grid.showAll();
	}
	// remove_palette
	private removePalette():void{
		if(this.current&&this.current.parent!==this.custom)this.current=undefined;
		for(const child of this.palette.getChildren())if(child!==this.customLabel&&child!==this.custom)child.destroy();
	}
	private addDefaultPalette():void{
		const colors=defaultColors.flat().map(spec=>gdkRgbaParse(spec)!);
		this.addPaletteInternal('vertical',5,colors,GTK_COLOR_CHOOSER_DEFAULT_NAMES);
		this.hasDefaultPalette=true;
	}
	// gtk_color_chooser_add_palette; null colors removes the palettes
	addPalette(orientation:'horizontal'|'vertical',colorsPerLine:number,colors:readonly GdkRGBA[]|null):void{
		if(this.hasDefaultPalette){this.removePalette();this.hasDefaultPalette=false;}
		if(colors==null){this.removePalette();return;}
		this.addPaletteInternal(orientation,colorsPerLine,colors);
	}
	// gtk_color_chooser_widget_get_rgba
	getRgba():GdkRGBA{
		let color:GdkRGBA;
		if(this.editor.getProperty('visible'))color=this.editor.getRgba();
		else if(this.current)color=this.current.getRgba();
		else color={red:1,green:1,blue:1,alpha:1};
		if(!this.useAlpha)color.alpha=1;
		return color;
	}
	// add_custom_color
	private addCustomColor(color:GdkRGBA):void{
		const children=this.custom.getChildren();
		if(children.length>=9){
			const last=children.at(-1) as GtkColorSwatch;
			if(last===this.current)this.current=undefined;
			last.destroy();
		}
		const p=new GtkColorSwatch({visible:true});
		p.setRgba(color);p.setCanDrop(true);
		this.connectCustomSignals(p);
		this.custom.add(p);
		this.custom.reorderChild(p,1);
		this.selectSwatch(p);
		this.saveCustomColors();
	}
	// gtk_color_chooser_widget_set_rgba
	setRgba(color:GdkRGBA):void{
		for(const w of this.palette.getChildren()){
			if(w===this.customLabel)continue;
			for(const child of childrenOf(w)){
				const swatch=child as GtkColorSwatch,c=swatch.getRgba();
				if(!this.useAlpha)c.alpha=color.alpha;
				if(gdkRgbaEqual(color,c)){this.selectSwatch(swatch);return;}
			}
		}
		this.addCustomColor(color);
	}
	// gtk_color_chooser_widget_set_use_alpha
	setUseAlpha(useAlpha:boolean):void{
		if(this.useAlpha===useAlpha)return;
		this.useAlpha=useAlpha;
		this.editor.setUseAlpha(useAlpha);
		for(const grid of this.palette.getChildren()){
			if(grid===this.customLabel)continue;
			for(const swatch of childrenOf(grid))(swatch as GtkColorSwatch).setUseAlpha(useAlpha);
		}
		this.notify('use-alpha');
	}
	getUseAlpha():boolean{return this.useAlpha;}
	// gtk_color_chooser_widget_set_show_editor
	setShowEditor(showEditor:boolean):void{
		if(showEditor){
			const color=this.current?this.current.getRgba():{red:0.75,green:0.25,blue:0.25,alpha:1};
			this.editor.setRgba(color);
		}
		this.editor.setVisible(showEditor);
		this.palette.setVisible(!showEditor);
		this.notify('show-editor');
	}
	getShowEditor():boolean{return Boolean(this.editor.getProperty('visible'));}
	getEditor():GtkColorEditor{return this.editor;}
	getCustomSwatches():GtkColorSwatch[]{return this.custom.getChildren().slice(1) as GtkColorSwatch[];}
	getAddButton():GtkColorSwatch{return this.button;}
	getPaletteSwatches():GtkColorSwatch[]{
		return this.palette.getChildren().filter(w=>w!==this.customLabel&&w!==this.custom).flatMap(grid=>childrenOf(grid) as GtkColorSwatch[]);
	}
	getSelectedSwatch():GtkColorSwatch|undefined{return this.current;}
}

export class GtkColorChooserDialog extends GtkDialog {
	private readonly chooser:GtkColorChooserWidget;
	constructor(properties:WidgetProperties={}){
		const {rgba,'use-alpha':useAlpha,'show-editor':showEditor,...rest}=properties;
		// gtkcolorchooserdialog.ui
		super({title:'Select a Color',resizable:false,'border-width':5,modal:false,...rest});
		this.element.classList.add('g-colorchooserdialog');
		this.getContentArea().setProperty('spacing',2);
		this.chooser=new GtkColorChooserWidget({visible:true,'border-width':5,rgba:{red:1,green:1,blue:1,alpha:1}});
		this.chooser.connect('color-activated',()=>{this.saveColor();this.response(GTK_RESPONSE_OK);});
		this.chooser.connect('notify::rgba',()=>this.notify('rgba'));
		this.chooser.connect('notify::show-editor',()=>this.notify('show-editor'));
		this.getContentArea().packStart(this.chooser,true,true);
		this.addButton('Cancel',GTK_RESPONSE_CANCEL);
		this.addButton('Select',GTK_RESPONSE_OK);
		this.setDefaultResponse(GTK_RESPONSE_OK);
		this.setAlternativeButtonOrder(GTK_RESPONSE_OK,GTK_RESPONSE_CANCEL,-1);
		if(useAlpha!==undefined)this.chooser.setUseAlpha(Boolean(useAlpha));
		if(rgba)this.chooser.setRgba(rgba as GdkRGBA);
		if(showEditor)this.chooser.setShowEditor(true);
	}
	// save_color: setting the current color again adds an edited color to
	// the custom row and stores selected-color and custom-colors
	private saveColor():void{this.setRgba(this.getRgba());}
	// gtk_color_chooser_dialog_response
	override response(id:number):void{
		if(id===GTK_RESPONSE_OK)this.saveColor();
		super.response(id);
	}
	override hide():void{
		super.hide();
		// gtk_color_chooser_dialog_unmap: never reopen on the editor
		this.chooser.setShowEditor(false);
	}
	getRgba():GdkRGBA{return this.chooser.getRgba();}
	setRgba(color:GdkRGBA):void{this.chooser.setRgba(color);}
	getUseAlpha():boolean{return this.chooser.getUseAlpha();}
	setUseAlpha(useAlpha:boolean):void{
		if(this.chooser.getUseAlpha()===useAlpha)return;
		this.chooser.setUseAlpha(useAlpha);
		this.notify('use-alpha');
	}
	getShowEditor():boolean{return this.chooser.getShowEditor();}
	setShowEditor(value:boolean):void{this.chooser.setShowEditor(value);}
	addPalette(orientation:'horizontal'|'vertical',colorsPerLine:number,colors:readonly GdkRGBA[]|null):void{this.chooser.addPalette(orientation,colorsPerLine,colors);}
	getChooser():GtkColorChooserWidget{return this.chooser;}
}

// gtk_color_chooser_dialog_new
export function gtkColorChooserDialogNew(title:string|null,parent:GtkWindow|null):GtkColorChooserDialog{
	return new GtkColorChooserDialog({...(title!=null?{title}:{}),...(parent?{'transient-for':parent}:{})});
}
