// xfwm4 4.20, settings-dialogs/xfwm4-settings.c 7cadce332.
// Copyright (c) 2008 Stephan Arts, Jannis Pohlmann.
// GPL-2.0-or-later. Active/hidden frame DnD and Cairo insertion indicator.
// GdkDragContext and Cairo replaced by vgtk local DnD and canvas.
import {GtkBox, GtkButton, GtkDrawingArea, GtkFrame, GtkImage, GtkLabel, dragSourceSet, dragDestSet} from '../../vgtk/index.ts';
import {box} from './dialog-view.ts';
import {XfwmSettings} from './xfwm4-settings.ts';

const icons: Record<string,string> = {O:'menu', T:'stick', S:'shade', H:'minimize', M:'maximize', C:'close'};
const iconUrls: Record<string,string> = {
	menu:new URL('./icons/xfce-wm-menu.png',import.meta.url).href,
	stick:new URL('./icons/xfce-wm-stick.png',import.meta.url).href,
	shade:new URL('./icons/xfce-wm-shade.png',import.meta.url).href,
	minimize:new URL('./icons/xfce-wm-minimize.png',import.meta.url).href,
	maximize:new URL('./icons/xfce-wm-maximize.png',import.meta.url).href,
	close:new URL('./icons/xfce-wm-close.png',import.meta.url).href,
};
const target = '_xfwm4_button_layout';
const activeTarget = '_xfwm4_active_layout';

export function insertionIndex(midpoints: readonly number[], x: number): number {
	const index = midpoints.findIndex(midpoint => x < midpoint);
	return index < 0 ? midpoints.length : index;
}

export function moveButton(active: readonly string[], key: string, index: number, hidden = false): string[] {
	if (!Object.hasOwn(icons,key) && key !== '|') return [...active];
	if (hidden && key === '|') return [...active];
	const result = active.filter(item => item !== key);
	if (!hidden) result.splice(Math.max(0, Math.min(result.length,index)),0,key);
	return result;
}

export class TitlebarLayout extends GtkBox {
	private readonly activeBox = box(false, 6, 6);
	private readonly hiddenBox = box(false, 6, 6);
	private readonly activeFrame = new GtkFrame({label:'Active'});
	private readonly hiddenFrame = new GtkFrame({label:'Hidden'});
	private readonly indicator = new GtkDrawingArea({'no-show-all':true});
	private readonly buttons = new Map<string,GtkButton>();
	private readonly title = new GtkLabel({label:'Title', visible:true});
	private readonly release: (()=>void)[] = [];
	private active: string[] = ['|'];
	private hidden = Object.keys(icons);
	private propertyValue?: string;
	private dragging?: string;
	private position = -1;
	private readonly changed: (layout:string)=>void;

	constructor(changed: (layout:string)=>void) {
		super({orientation:'vertical', spacing:6});
		this.changed = changed;
		this.activeFrame.add(this.activeBox);
		this.hiddenFrame.add(this.hiddenBox);
		this.packStart(this.activeFrame);
		this.packStart(this.hiddenFrame);
		// Upstream GtkFrame draw signal paints over the active box.
		this.activeFrame.element.style.position = 'relative';
		Object.assign(this.indicator.element.style,{position:'absolute',inset:'0',width:'100%',height:'100%',pointerEvents:'none'});
		this.activeFrame.element.append(this.indicator.element);
		this.indicator.connect('draw', (_widget, cr:CanvasRenderingContext2D) => this.activeFrameDraw(cr));
		for (const key of ['|', ...Object.keys(icons)]) {
			const button = new GtkButton({name:'button-layout-'+key, visible:true});
			if (key === '|') button.add(this.title);
			else {
				const icon = icons[key];
				const image = new GtkImage({'pixel-size':16,'icon-name':'xfce-wm-'+icon,
					src:iconUrls[icon], visible:true});
				button.add(image);
			}
			button.connect('drag-begin', () => this.titleButtonDragBegin(key));
			button.connect('drag-end', () => this.titleButtonDragEnd(key));
			this.release.push(dragSourceSet(button, () => ({
				type:key==='|' ? activeTarget : target,value:key,
			})));
			this.buttons.set(key,button);
		}
		this.release.push(dragDestSet(this.activeFrame,[target,activeTarget],({data,x})=>this.activeFrameDragData(data.value,x)));
		this.release.push(dragDestSet(this.hiddenFrame,[target],({data})=>this.hiddenFrameDragData(data.value)));
		const abort = new AbortController();
		this.activeFrame.element.addEventListener('dragover',event=>{
			if (this.dragging) this.activeFrameDragMotion(event.clientX-this.activeFrame.element.getBoundingClientRect().left);
		},{signal:abort.signal});
		this.activeFrame.element.addEventListener('dragleave',event=>{
			if (!this.activeFrame.element.contains(event.relatedTarget as Node|null)) this.activeFrameDragLeave();
		},{signal:abort.signal});
		this.release.push(()=>abort.abort());
		this.setLayout(this.active,this.hidden);
	}

	private visibleButtons(): GtkButton[] {
		return this.active.filter(key=>key!==this.dragging).map(key=>this.buttons.get(key)!);
	}
	private positionAt(x:number): number {
		const offset=this.activeFrame.element.getBoundingClientRect().left;
		return insertionIndex(this.visibleButtons().map(button=>{
			const rect=button.element.getBoundingClientRect();
			return rect.left-offset+rect.width/2;
		}),x);
	}
	// xfwm_settings_active_frame_drag_data
	activeFrameDragData(key:string,x:number): boolean {
		if (!this.buttons.has(key)) return false;
		const active=moveButton(this.active,key,this.positionAt(x));
		this.setLayout(active,[...this.hidden.filter(item=>item!==key)]);
		this.saveButtonLayout();
		this.activeFrameDragLeave();
		return true;
	}
	// xfwm_settings_active_frame_drag_motion / drag_leave
	activeFrameDragMotion(x:number): void {
		this.position=this.positionAt(x);
		this.indicator.show();
		this.indicator.queueDraw();
	}
	activeFrameDragLeave(): void {
		this.position=-1;
		this.indicator.hide();
	}
	// xfwm_settings_hidden_frame_drag_data
	hiddenFrameDragData(key:string): boolean {
		if (key==='|' || !this.buttons.has(key)) return false;
		if (this.active.includes(key)) {
			this.setLayout(moveButton(this.active,key,0,true),[...this.hidden,key]);
			this.saveButtonLayout();
		}
		return true;
	}
	titleButtonDragBegin(key:string): void {
		this.dragging=key;
		// Keep native drag source connected until dragend, but exclude it
		// from hit testing and from the layout's allocated width.
		const button=this.buttons.get(key)!;
		button.element.style.visibility='hidden';
		button.element.style.position='absolute';
	}
	titleButtonDragEnd(key:string): void {
		this.dragging=undefined;
		const button=this.buttons.get(key)!;
		button.element.style.visibility='';
		button.element.style.position='';
		this.activeFrameDragLeave();
	}
	// xfwm_settings_active_frame_draw: port the Cairo polygon coordinates.
	activeFrameDraw(cr:CanvasRenderingContext2D): void {
		cr.clearRect(0,0,this.indicator.canvas.clientWidth,this.indicator.canvas.clientHeight);
		if(this.position<0)return;
		const frame=this.activeFrame.element.getBoundingClientRect();
		const row=this.activeBox.element.getBoundingClientRect();
		const spacing=6, hshift=Math.trunc(spacing*5/3);
		const visible=this.visibleButtons();
		let x=this.position===0?row.left-spacing:visible[Math.min(this.position,visible.length)-1]?.element.getBoundingClientRect().right??row.left-spacing;
		x-=frame.left+(hshift-spacing)/2;
		const y=row.top-frame.top-spacing;
		const dx=hshift/2-1;
		cr.fillStyle=getComputedStyle(this.activeFrame.element).color;
		cr.beginPath();cr.moveTo(x,y);cr.lineTo(x+hshift,y);cr.lineTo(x+hshift-dx,y+spacing);
		cr.lineTo(x+hshift-dx,y+spacing+row.height);cr.lineTo(x+hshift,y+2*spacing+row.height);
		cr.lineTo(x,y+2*spacing+row.height);cr.lineTo(x+dx,y+spacing+row.height);
		cr.lineTo(x+dx,y+spacing);cr.closePath();cr.fill();
	}
	// xfwm_settings_button_layout_property_changed
	applyProperty(value: string): void {
		if (this.propertyValue === value) return;
		this.propertyValue = value;
		const {active, hidden} = XfwmSettings.buttonLayoutPropertyChanged(value, {active: this.active, hidden: this.hidden});
		this.setLayout(active, hidden);
	}
	setLayout(active:string[],hidden:string[]): void {
		const nextHidden=[...new Set([...hidden,...this.hidden,...Object.keys(icons)])].filter(key=>!active.includes(key)&&Object.hasOwn(icons,key));
		if (this.active.join('')===active.join('') && this.hidden.join('')===nextHidden.join('') && this.activeBox.getChildren().length) return;
		this.active=[...active];this.hidden=nextHidden;
		for(const button of this.buttons.values()) {
			const parent=button.parent;
			if(parent===this.activeBox)this.activeBox.remove(button);
			else if(parent===this.hiddenBox)this.hiddenBox.remove(button);
		}
		for(const key of this.active)this.activeBox.packStart(this.buttons.get(key)!,key==='|',key==='|');
		for(const key of this.hidden)this.hiddenBox.packStart(this.buttons.get(key)!);
	}
	// xfwm_settings_save_button_layout
	saveButtonLayout(): void { this.changed(this.active.join('')); }
	// xfwm_settings_title_button_alignment_changed
	setTitleAlignment(value:string): void {
		this.title.setProperty('xalign',value==='left'?0:value==='right'?1:0.5);
		this.title.element.style.width='100%';
	}
	override destroy():void {
		for(const release of this.release)release();
		this.indicator.destroy();
		super.destroy();
	}
}
