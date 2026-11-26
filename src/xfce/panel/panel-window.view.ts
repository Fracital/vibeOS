// xfce4-panel e801d6e2, panel/panel-window.c and panel-base-window.c.
// View adapter for the upstream geometry. Broadway seat grab becomes pointer
// capture; persistence is sent only on release. Autohide, image background,
// menus and multi-monitor drag remain pending.
import { GtkContainer, GtkWidget, type DisplayHost, type MonitorInfo, type DockStrut } from '../../vgtk/index.ts';
import { PanelWindow, PanelBorders, StrutsEdge } from './panel-window.ts';
import {PanelAutohide,AutohideState,hiddenAllocation} from './panel-autohide.ts';
import { PanelItembar, ChildOption } from './panel-itembar.ts';

// panel-base-window.c:PANEL_BASE_CSS, GTK_STYLE_PROVIDER_PRIORITY_APPLICATION.
// gtk_style_context_add_provider affects only the associated widget, not descendants.
// The window provider therefore does not suppress the theme backgrounds on buttons.
// Button providers are installed by the corresponding libxfce4panel constructors.
const panelStyles = new WeakSet<Document>();
function installPanelBaseCss(document: Document): void {
	if (panelStyles.has(document)) return;
	const style = document.createElement('style');
	style.textContent = `
.xfce4-panel.background[data-vgtk-theme-scope] { border-style: solid; }
.xfce4-panel.background[data-vgtk-theme-scope] .g-button.panel-arrow-button {
	padding: 0;
}
/* libxfce4panel/xfce-panel-convenience.c, widget-local application provider. */
.xfce4-panel.background[data-vgtk-theme-scope] .g-button.panel-convenience-button {
	padding: 1px;
	min-width: 16px;
	min-height: 16px;
}
.xfce4-panel.background[data-vgtk-theme-scope].marching-ants-dashed { border: 1px dashed #ff0000; }
.xfce4-panel.background[data-vgtk-theme-scope].marching-ants-dotted { border: 1px dotted #ff0000; }
`;
	document.head.append(style);
	panelStyles.add(document);
}


export class PanelItembarView extends GtkContainer {
	readonly model = new PanelItembar();
	private readonly items = new Map<number, { widget: GtkWidget; option: ChildOption }>();

	constructor() {
		super({ visible: true }, 'box');
		this.addCssClass('panel-itembar');
		this.element.style.position = 'relative';
	}

	insert(id: number, widget: GtkWidget, option: ChildOption): void {
		if (this.items.has(id)) throw new Error('Duplicate panel plugin ' + id);
		this.items.set(id, { widget, option });
		this.add(widget);
	}

	getWidget(id: number): GtkWidget | undefined { return this.items.get(id)?.widget; }

	measureChildren(): void {
		this.model.children = Array.from(this.items, ([id, { widget, option }]) => {
			const length = this.model.horizontal ? widget.getPreferredWidth() : widget.getPreferredHeight();
			return { id, option, visible: widget.getProperty<boolean>('visible'), minimumLength: length.minimum, naturalLength: length.natural, row: 0 };
		});
	}

	override getPreferredWidth() { return this.model.getPreferredWidth(); }
	override getPreferredHeight() { return this.model.getPreferredHeight(); }
	override sizeAllocate(rect: { x: number; y: number; width: number; height: number }): void {
		super.sizeAllocate(rect);
		const result = this.model.sizeAllocate({ ...rect, x: 0, y: 0 });
		for (const child of result.children) this.items.get(child.id)?.widget.sizeAllocate(child.rect);
	}
}

export class PanelWindowView extends GtkContainer {
	readonly model = new PanelWindow();
	readonly itembar = new PanelItembarView();
	private readonly handles: GtkWidget[] = [];
	private unmount: (() => void) | undefined;
	private lastStrut = '';
	private pointer: number | null = null;
	private autohide?:PanelAutohide;
	private readonly hiddenWindow=new GtkWidget({visible:false,name:'XfcePanelWindowHidden'},'window');
	private unmountHidden?:()=>void;
	private readonly refreshBorder = () => {
		// panel_base_window_reset_background_css: shade the actual GTK background.
		const background = getComputedStyle(this.element).backgroundColor;
		this.element.style.borderColor = `hsl(from ${background} h calc(s * 0.7) calc(l * 0.7) / alpha)`;
	};
	private enterOpacity=100;
	private leaveOpacity=100;
	private hiddenOffset?:{x:number;y:number};
	private resizeFrame?:number;
	private readonly requisitionNodes = new Set<Element>();
	private readonly requisitionObserver = new ResizeObserver(() => this.queueRelayout());

	private queueRelayout():void {
		if(this.resizeFrame!==undefined)return;
		this.resizeFrame=requestAnimationFrame(()=>{
			this.resizeFrame=undefined;
			if(this.element.isConnected)this.relayout();
		});
	}
	private observeRequisitions():void {
		// Guest Pango installs natural text widths after the first allocation.
		// Follow realized content changes rather than polling or measuring
		// temporary request clones; GTK queues a new size negotiation here.
		const current=new Set(this.itembar.element.querySelectorAll('[data-vgtk-pango-text],img'));
		for(const node of this.requisitionNodes)if(!current.has(node)){
			this.requisitionObserver.unobserve(node);this.requisitionNodes.delete(node);
		}
		for(const node of current)if(!this.requisitionNodes.has(node)){
			this.requisitionNodes.add(node);this.requisitionObserver.observe(node);
		}
	}

	constructor(
		readonly id: string,
		private readonly display: DisplayHost,
		private monitor: MonitorInfo,
		private readonly positionChanged: (value: string) => void,
	) {
		super({ visible: true, name: 'XfcePanelWindow' }, 'window');
		installPanelBaseCss(this.element.ownerDocument);
		this.addCssClass('xfce4-panel');
		this.addCssClass('panel');
		this.addCssClass('background');
		this.element.ownerDocument.addEventListener('vgtk:theme-changed', this.refreshBorder);
		this.add(this.itembar);
		this.connect('queue-resize',()=>this.queueRelayout());
		this.model.area = monitor;
		for (let i = 0; i < 2; i++) {
			const handle = new GtkWidget({ visible: true }, 'widget');
			handle.addCssClass('panel-handle');
			handle.element.style.cursor = 'move';
			handle.element.style.touchAction = 'none';
			this.add(handle);
			this.handles.push(handle);
			handle.connect('button-press-event', (_, arg) => this.press(arg as PointerEvent));
			handle.connect('motion-notify-event', (_, arg) => this.motion(arg as PointerEvent));
			handle.connect('button-release-event', (_, arg) => this.release(arg as PointerEvent));
			handle.element.addEventListener('lostpointercapture', () => this.finish());
			handle.element.addEventListener('pointercancel', () => this.finish());
		}
		this.unmount = display.mountDock(id, this.element, monitor.id);
		this.hiddenWindow.addCssClass('xfce4-panel');this.hiddenWindow.addCssClass('panel');this.hiddenWindow.addCssClass('background');
		this.hiddenWindow.element.addEventListener('pointerenter',()=>this.autohide?.hiddenEnter());
		this.hiddenWindow.element.addEventListener('pointerleave',()=>this.autohide?.hiddenLeave());
		this.hiddenWindow.element.addEventListener('dragover',()=>this.autohide?.hiddenEnter());
		this.hiddenWindow.element.addEventListener('dragleave',()=>this.autohide?.hiddenLeave());
		this.element.addEventListener('pointerenter',()=>this.autohide?.enter());
		this.element.addEventListener('pointerleave',()=>this.autohide?.leave());
	}

	configureAutohide(enter:number,leave:number,speed:number):void {
		this.enterOpacity=enter;this.leaveOpacity=leave;this.element.style.opacity=String(leave/100);
		this.autohide?.dispose();
		this.autohide=new PanelAutohide(this.model,(state,offset)=>{
			this.hiddenOffset=offset;this.updateAutohide(state);
		},enter=>{this.element.style.opacity=String((enter?this.enterOpacity:this.leaveOpacity)/100);},undefined,speed);
		if(this.model.autohideBehavior!==0&&!this.unmountHidden)
			this.unmountHidden=this.display.mountDock(this.id+'-hidden',this.hiddenWindow.element,this.monitor.id);
		this.autohide.setBehavior();
	}
	activeWindowChanged(window:import('./panel-window.ts').Rectangle|undefined):void{this.autohide?.activeWindowChanged(window);}
	freezeAutohide():void{this.autohide?.freeze();}
	thawAutohide():void{this.autohide?.thaw();}
	private updateAutohide(state:AutohideState):void {
		const hidden=state===AutohideState.Hidden||state===AutohideState.Popup;
		this.hiddenWindow.setVisible(hidden);
		if(hidden)this.hiddenWindow.sizeAllocate(hiddenAllocation(this.model));
		const rect=this.model.alloc;
		if(hidden&&!this.hiddenOffset)this.setVisible(false);
		else{
			this.setVisible(true);
			if(this.hiddenOffset)this.sizeAllocate({...rect,x:rect.x+this.hiddenOffset.x,y:rect.y+this.hiddenOffset.y});
			else this.sizeAllocate(rect);
		}
	}
	updateMonitor(monitor: MonitorInfo): void {
		if (monitor.id !== this.monitor.id) {
			this.display.clearStrut(this.id);
			this.unmount?.();
			this.lastStrut = '';
			this.unmount = this.display.mountDock(this.id, this.element, monitor.id);
			if(this.unmountHidden){this.unmountHidden();this.unmountHidden=this.display.mountDock(this.id+'-hidden',this.hiddenWindow.element,monitor.id);}
		}
		this.monitor = monitor;
		this.model.area = monitor;
		this.relayout();
	}

	relayout(): void {
		const model = this.model;
		this.itembar.model.mode = model.mode;
		this.observeRequisitions();
		this.itembar.measureChildren();
		const width = model.getPreferredWidth(this.itembar.getPreferredWidth()).natural;
		const height = model.getPreferredHeight(this.itembar.getPreferredHeight()).natural;
		model.alloc = model.sizeAllocateSetXy(width, height);
		this.sizeAllocate(model.alloc);
		const borders = model.screenUpdateBorders();
		for (const [name, bit] of [['left', PanelBorders.Left], ['right', PanelBorders.Right], ['top', PanelBorders.Top], ['bottom', PanelBorders.Bottom]] as const)
			this.element.style.setProperty('border-' + name + '-width', borders & bit ? '1px' : '0px');
		// GTK child coordinates are relative to the outer allocation. CSS absolute
		// positioning is relative to the padding box, after the border.
		this.refreshBorder();
		const child = model.childAllocation();
		this.itembar.sizeAllocate({ ...child, x: child.x - (borders & PanelBorders.Left ? 1 : 0), y: child.y - (borders & PanelBorders.Top ? 1 : 0) });
		this.drawHandles();
		this.screenStrutsSet();
		if(this.autohide)this.updateAutohide(this.autohide.state);
	}

	private drawHandles(): void {
		const { width, height } = this.model.alloc;
		const horizontal = this.model.horizontal;
		for (let i = 0; i < this.handles.length; i++) {
			const handle = this.handles[i];
			handle.setVisible(!this.model.positionLocked);
			handle.sizeAllocate(horizontal
				? { x: i ? width - 13 : 0, y: 0, width: 13, height }
				: { x: 0, y: i ? height - 13 : 0, width, height: 13 });
			// Cairo handle dots from panel_window_draw, represented by CSS boxes.
			handle.element.replaceChildren();
			const hw = horizontal ? 5 : Math.trunc(width / 2);
			const hh = horizontal ? Math.trunc(height / 2) : 5;
			const x = horizontal ? (i ? 3 : 5) : Math.trunc((width - hw) / 2);
			const y = horizontal ? Math.trunc((height - hh) / 2) : (i ? 3 : 5);
			for (let xx = 0; xx < hw; xx += 3) {
				for (let yy = 0; yy < hh; yy += 3) {
					const dot = document.createElement('span');
					Object.assign(dot.style, { position: 'absolute', left: (x + xx) + 'px', top: (y + yy) + 'px', width: '2px', height: '2px', background: 'currentColor', opacity: '0.5', pointerEvents: 'none' });
					handle.element.append(dot);
				}
			}
		}
	}

	private screenStrutsSet(): void {
		const edge = this.model.screenStrutsEdge();
		const rect = this.model.alloc;
		const monitor = this.monitor;
		let strut: DockStrut | undefined;
		if (edge === StrutsEdge.Top || edge === StrutsEdge.Bottom) {
			strut = { monitorId: monitor.id, edge: edge === StrutsEdge.Top ? 'top' : 'bottom', size: rect.height, start: rect.x - monitor.x, end: rect.x - monitor.x + rect.width };
		} else if (edge === StrutsEdge.Left || edge === StrutsEdge.Right) {
			strut = { monitorId: monitor.id, edge: edge === StrutsEdge.Left ? 'left' : 'right', size: rect.width, start: rect.y - monitor.y, end: rect.y - monitor.y + rect.height };
		}
		const next = strut ? JSON.stringify(strut) : '';
		if (next === this.lastStrut) return;
		this.lastStrut = next;
		if (strut) this.display.setStrut(this.id, strut);
		else this.display.clearStrut(this.id);
	}

	private press(event: PointerEvent): boolean {
		const rect = this.element.getBoundingClientRect();
		if (!this.model.buttonPressEvent(event.button + 1, event.altKey || event.ctrlKey || event.shiftKey || event.metaKey, Math.trunc(event.clientX - rect.left), Math.trunc(event.clientY - rect.top), Math.trunc(event.timeStamp))) return false;
		try {
			(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
		} catch {
			this.model.buttonReleaseEvent();
			return false;
		}
		this.pointer = event.pointerId;this.freezeAutohide();
		return true;
	}

	private motion(event: PointerEvent): boolean {
		if (this.pointer !== event.pointerId) return false;
		if (!this.model.motionNotifyEvent(Math.trunc(event.clientX), Math.trunc(event.clientY))) return false;
		this.relayout();
		return true;
	}

	private release(event: PointerEvent): boolean {
		if (this.pointer !== event.pointerId) return false;
		this.finish();
		const target = event.currentTarget as HTMLElement;
		if (target.hasPointerCapture(event.pointerId)) target.releasePointerCapture(event.pointerId);
		return true;
	}

	private finish(): void {
		this.pointer = null;
		if (this.model.buttonReleaseEvent()) {this.positionChanged(this.model.getPositionProperty());this.thawAutohide();}
	}

	override destroy(): void {
		this.requisitionObserver.disconnect();this.requisitionNodes.clear();
		if(this.resizeFrame!==undefined)cancelAnimationFrame(this.resizeFrame);
		this.element.ownerDocument.removeEventListener('vgtk:theme-changed', this.refreshBorder);
		this.autohide?.dispose();this.unmountHidden?.();this.hiddenWindow.destroy();
		this.display.clearStrut(this.id);
		this.unmount?.();
		this.unmount = undefined;
		super.destroy();
	}
}
