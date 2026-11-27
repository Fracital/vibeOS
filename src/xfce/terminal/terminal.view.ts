// xfce4-terminal c99590fe terminal-window.c and terminal-screen.c:
// first single-tab GTK view, VTE input, allocation and paint lifecycle.
// SPDX-License-Identifier: GPL-2.0-or-later
import type {ViewContext,ViewProgram,ProgramMessage} from '../../vgtk/shell';
import {GtkWindow} from '../../vgtk/widgets/window';
import {GtkBox} from '../../vgtk/widgets/box';
import {GtkScrolledWindow,type GtkScrollable} from '../../vgtk/widgets/scrolledWindow';
import type {GtkAdjustment} from '../../vgtk/widgets/adjustment';
import {VteScrollAdjustment} from './vte/scroll-adjustment.ts';
import {GtkMenu,GtkMenuItem} from '../../vgtk/widgets/menu';
import {GtkDrawingArea,GtkNotebook} from '../../vgtk/widgets/misc';
import {getGuestPageText} from '../../vgtk/theme/guestText';
import {parseFontDescription} from '../../vgtk/theme/fontDescription';
import {Terminal} from './vte/vte.ts';
import {TerminalKeyboard,type TerminalClipboard} from './vte/keyboard.ts';
import {TerminalMouse} from './vte/mouse.ts';
import {modifiers} from './vte/keymap.ts';
import {WidgetGrid} from './vte/widget-grid.ts';
import {allocateGrid} from './vte/grid.ts';
import {terminalScreenGeometryHints,terminalScreenForceResizeWindow} from './screen-geometry.ts';
import {VteDrawingArea} from './vte/widget-drawing-area.ts';
import type {GuestFontLayouts} from './vte/fonts-pangocairo.ts';
import {parseColor} from './vte/palette.ts';
import {childExit} from './screen-command.ts';
import type {ScreenSettings} from './application.ts';

// VTE implements GtkScrollable: the parent owns the adjustments, while
// terminal row offsets (not DOM scroll extents) drive the vertical range.
class TerminalScrollableArea extends GtkDrawingArea implements GtkScrollable {
	private h:GtkAdjustment|null=null;
	private v:GtkAdjustment|null=null;
	private binding?:VteScrollAdjustment;
	grid?:WidgetGrid;
	premapSize?:{width:number;height:number};
	private preferred(axis:'width'|'height'){
		const minimum=this.grid?.requisition(2,1)[axis]??0;
		const natural=(this.premapSize??this.grid?.requisition())?.[axis]??minimum;
		return {minimum,natural:Math.max(minimum,natural)};
	}
	override getPreferredWidth(){return this.preferred('width');}
	override getPreferredHeight(){return this.preferred('height');}
	constructor(private readonly terminal:Terminal){
		super({visible:true,hexpand:true,vexpand:true,'can-focus':true});
	}
	getHadjustment(){return this.h;}
	getVadjustment(){return this.v;}
	setHadjustment(a:GtkAdjustment|null){this.h=a;}
	setVadjustment(a:GtkAdjustment|null){
		if(a===this.v)return;
		this.binding?.dispose();this.v=a;
		this.binding=a?new VteScrollAdjustment(this.terminal,a):undefined;
	}
	syncAdjustment(){this.binding?.sync();}
	override dispose(){this.setVadjustment(null);this.setHadjustment(null);super.dispose();}
}
function descriptions(font:string){
	const desc=parseFontDescription(font);
	const family=desc.families.join(', '),size=desc.size+(desc.absolute?'px':'');
	const stretch=desc.stretch==='normal'?'':desc.stretch+' ';
	return {normal:font,bold:family+' '+stretch+'Bold '+size,
		italic:family+' '+stretch+'Italic '+size,'bold-italic':family+' '+stretch+'Bold Italic '+size};
}
export function createTerminalView(ctx:ViewContext):ViewProgram{
	let window:GtkWindow|undefined,area:TerminalScrollableArea|undefined,draw:VteDrawingArea|undefined;
	let terminal:Terminal|undefined,keyboard:TerminalKeyboard|undefined,mouse:TerminalMouse|undefined,dead=false;
	let blink:ReturnType<typeof setInterval>|undefined,blinkState=true,erase:number|undefined;
	const listeners=new AbortController(),menus:GtkMenu[]=[];
	const report=(e:unknown)=>console.error('Terminal view:',e);
	const clipboard:TerminalClipboard={
		readText:selection=>{
			const service=ctx.clipboard;
			return service?service.readText(selection):Promise.reject(Error('Shared GTK clipboard unavailable'));
		},
		writeText:(selection,text)=>{
			const service=ctx.clipboard;
			return service?service.writeText(selection,text):Promise.reject(Error('Shared GTK clipboard unavailable'));
		},
	};
	function mount(s:ScreenSettings){
		if(window)throw Error('Terminal view already initialized');
		const service=getGuestPageText();
		if(!service)throw Error('Native terminal requires initialized guest Pango text service');
		const queue=()=>{area?.syncAdjustment();draw?.queueDraw();};
		const t=terminal=new Terminal(s.columns,s.rows,s.scrollback,{send:bytes=>ctx.send('input',bytes),changed:queue,title:title=>ctx.send('title',title)});
		t.palette.setColors(parseColor(s.foreground),parseColor(s.background),s.palette.split(';').filter(Boolean).map(c=>{
			const parsed=parseColor(c);if(!parsed)throw Error('Invalid terminal palette color: '+c);return parsed;
		}));
		t.boldIsBright=s.boldIsBright;t.scrollOnOutput=s.scrollOnOutput;
		const w=window=new GtkWindow({title:s.title,visible:true,decorated:true});
		const box=new GtkBox({orientation:'vertical',visible:true,hexpand:true,vexpand:true});
		Object.assign(box.element.style,{width:'100%',height:'100%',minWidth:'0',minHeight:'0'});
		w.add(box);ctx.root.append(w.element);
		// The VTE widget is its own scrollable viewport, not DOM overflow.
		ctx.root.style.overflow='hidden';
		Object.assign(w.element.style,{width:'100%',height:'100%',minWidth:'0',minHeight:'0'});
		const bar=new GtkBox({orientation:'horizontal',visible:s.menubar});
		// Shared vgtk GTK menubar CSS node and GtkMenuItem popup machinery.
		// Standalone GtkMenuBar class is not present in the supplied owner tree.
		bar.addCssClass('g-menubar');box.packStart(bar,false,true);
		const menuEntries:readonly [string,readonly [string,(()=>void)?][]][]=[
			['File',[['Open Tab'],['Open Terminal'],['Close Tab',()=>ctx.requestClose()],['Close Window',()=>ctx.requestClose()]]],
			['Edit',[['Copy',()=>keyboard?.copy()],['Paste',()=>keyboard?.paste()],['Select All'],['Preferences...']]],
			['View',[['Show Menubar',()=>bar.hide()],['Show Toolbar'],['Show Scrollbar'],['Fullscreen']]],
			['Terminal',[['Set Title...'],['Reset'],['Reset and Clear']]],
			['Tabs',[['Previous Tab'],['Next Tab']]],
			['Help',[['Contents'],['About']]],
		];
		for(const [label,entries] of menuEntries){
			const heading=new GtkMenuItem({label,visible:true}),menu=new GtkMenu({visible:false});
			menus.push(menu);
			for(const [name,action] of entries){
				const item=new GtkMenuItem({label:name,visible:true,sensitive:!!action});
				if(action)item.connect('activate',action);menu.append(item);
			}
			heading.connect('activate',()=>{for(const m of menus)if(m!==menu)m.popdown();menu.popupAtWidget(heading);});
			bar.packStart(heading,false,true);
		}
		const notebook=new GtkNotebook({visible:true,'show-tabs':false,'show-border':false,hexpand:true,vexpand:true});
		box.packStart(notebook,true,true);
		const screen=new GtkBox({orientation:'horizontal',visible:true,hexpand:true,vexpand:true});
		Object.assign(screen.element.style,{width:'100%',height:'100%',minWidth:'0',minHeight:'0'});
		notebook.appendPage(screen,s.title);
		const drawing=area=new TerminalScrollableArea(t);
		const canvas=drawing.canvas;
		canvas.tabIndex=0;canvas.setAttribute('aria-label','Terminal');
		canvas.style.outline='none';canvas.style.minWidth='0';canvas.style.minHeight='0';
		const scrolled=new GtkScrolledWindow({visible:true,hexpand:true,vexpand:true,
			'overlay-scrolling':s.overlay,'hscrollbar-policy':'never','vscrollbar-policy':s.scrollbar===0?'never':'always',
			'propagate-natural-width':true,'propagate-natural-height':true});
		scrolled.setPlacement(s.scrollbar===1?'top-right':'top-left');
		screen.packStart(scrolled,true,true);scrolled.add(drawing);
		const scroll=s.scrollbar!==0&&!s.overlay?scrolled.getVscrollbar():undefined;
		// Shared guest renderer must expose the raw layout API; no host font
		// or canvas fillText fallback. Use the owning scope when available.
		const layouts:GuestFontLayouts={createLayout:overrides=>{
			const layout=(service.createLayout as (o:unknown,node?:Element)=>unknown).call(service,overrides,canvas) as ReturnType<GuestFontLayouts['createLayout']>;
			if(typeof layout.measureUnits!=='function'||typeof layout.contextMetrics!=='function'){
				layout.dispose();throw Error('Native terminal requires raw guest Pango metrics');
			}
			return layout;
		}};
		const grid=new WidgetGrid(canvas,t,layouts,descriptions(s.font),{left:1,right:1,top:1,bottom:1},
			size=>ctx.send('size',{...size}),undefined,s.widthScale,s.heightScale,false);
		drawing.grid=grid;
		draw=new VteDrawingArea(drawing,grid,()=>({allowBold:s.allowBold,cursorBlinkState:blinkState,cursorShape:s.cursorShape}));
		keyboard=new TerminalKeyboard(t,{clipboard,ttyErase:()=>erase,scrollOnKeystroke:s.scrollOnKey,error:report});
		const point=(event:MouseEvent)=>{const r=canvas.getBoundingClientRect();return {x:event.clientX-r.x-grid.styleBorder.left,y:event.clientY-r.y-grid.styleBorder.top,modifiers:modifiers(event as unknown as Parameters<typeof modifiers>[0])};};
		mouse=new TerminalMouse(t,{geometry:()=>({cellWidth:grid.metrics.cellWidth,cellHeight:grid.metrics.cellHeight,usableHeight:draw?.allocation?.usableHeight??0}),
			pastePrimary:()=>keyboard?.paste('primary'),copyPrimary:text=>void clipboard.writeText('primary',text).catch(report),
			focus:()=>canvas.focus({preventScroll:true}),contextMenu:()=>false,selectionReading:enabled=>ctx.send('read-enabled',enabled)});
		const signal=listeners.signal;
		canvas.addEventListener('keydown',e=>{
			blinkState=true;
			if(keyboard!.keyPress(e)){e.preventDefault();e.stopPropagation();queue();}
		},{signal});
		canvas.addEventListener('compositionend',e=>keyboard?.commitText(e.data),{signal});
		canvas.addEventListener('paste',e=>{const text=e.clipboardData?.getData('text/plain');if(text!==undefined){e.preventDefault();keyboard?.pasteText(text);}},{signal});
		canvas.addEventListener('focus',()=>{keyboard?.focus(true);blinkState=true;queue();},{signal});
		canvas.addEventListener('blur',()=>keyboard?.focus(false),{signal});
		canvas.addEventListener('pointerdown',e=>{
			if(e.button>2)return;
			const button=(e.button+1) as 1|2|3,count=Math.max(1,Math.min(3,e.detail)) as 1|2|3;
			if(mouse!.press({...point(e),button,count})){e.preventDefault();canvas.setPointerCapture(e.pointerId);}
		},{signal});
		canvas.addEventListener('pointermove',e=>{if(mouse!.motion(point(e)))e.preventDefault();},{signal});
		canvas.addEventListener('pointerup',e=>{if(e.button<3&&mouse!.release({...point(e),button:(e.button+1) as 1|2|3}))e.preventDefault();},{signal});
		canvas.addEventListener('wheel',e=>{const dy=e.deltaMode===0?e.deltaY/grid.metrics.cellHeight:e.deltaY;if(mouse!.scroll(dy,point(e)))e.preventDefault();},{signal,passive:false});
		if(s.cursorBlink)blink=setInterval(()=>{blinkState=!blinkState;queue();},600);
		// VTE first realizes at its minimum before force_resize_window
		// requests the saved grid. Derive the provisional allocation
		// from the actual themed widgets, not the captured dimensions.
		const minimum=grid.requisition(2,1);
		// Pre-map requisition measures the actual GTK child tree before
		// any host percentage allocation. Do not let the browser's
		// provisional WM client size become VTE's natural request.
		const premap=[box.element,screen.element,scrolled.element,canvas];
		const allocationStyles=premap.map(e=>({width:e.style.width,height:e.style.height}));
		for(const e of premap){e.style.width='';e.style.height='';}
		const measureDrawing=(size:{width:number;height:number})=>{
			drawing.premapSize=size;
			scrolled.getPreferredWidth();scrolled.getPreferredHeight();
		};
		measureDrawing(minimum);
		// GtkScrollbar realizes its themed gadget requisition after
		// attachment. Query it before measuring the parent, not after.
		const scrollWidth=scroll?.getPreferredWidth().natural??0;
		const scrollHeight=scroll?.getPreferredHeight().natural??0;
		const menuHeight=s.menubar?bar.getPreferredHeight().natural:0;
		const initial=w.getProvisionalGeometry();
		const provisional=allocateGrid(grid.metrics,grid.styleBorder,
			Math.max(minimum.width,initial.contentAllocation.width-scrollWidth-(scroll?parseFloat(scrolled.element.style.columnGap)||0:0)),
			Math.max(minimum.height,initial.contentAllocation.height-menuHeight));
		const terminalRequest=grid.requisition(provisional.columns,provisional.rows);
		measureDrawing(terminalRequest);
		const measured=w.getProvisionalGeometry();
		const hints=terminalScreenGeometryHints(grid.metrics,provisional,measured.contentRequisition,
			initial.contentAllocation,initial.windowAllocation);
		const request=terminalScreenForceResizeWindow(grid.metrics,grid.styleBorder,s.columns,s.rows,
			provisional,measured.contentRequisition,terminalRequest);
		drawing.premapSize=undefined;
		premap.forEach((e,i)=>Object.assign(e.style,allocationStyles[i]));
		canvas.style.minWidth='0';canvas.style.minHeight='0';
		scrolled.getPreferredWidth();scrolled.getPreferredHeight();
		w.setGeometryHints(hints);
		w.setDefaultSize(request.width,request.height);
		Object.assign(w.element.style,{width:'100%',height:'100%'});
		w.element.dataset.terminalGeometry=JSON.stringify({minimum,initial,provisional,terminalRequest,measured,hints,request,scrollWidth,scrollHeight,menuHeight});
		canvas.focus({preventScroll:true});keyboard.focus(document.activeElement===canvas);
		draw.queueDraw();
	}
	return {
		receive(message:ProgramMessage){
			if(dead)return;
			switch(message.type){
				case 'settings':mount(message.payload as unknown as ScreenSettings);break;
				case 'data':if(message.payload instanceof Uint8Array){terminal?.feed(message.payload);draw?.queueDraw();}break;
				case 'pty-ready':erase=(message.payload as {erase?:number})?.erase;break;
				case 'title':if(typeof message.payload==='string')window?.setProperty('title',message.payload);break;
				case 'child-exit':{
					const result=message.payload as {status:number;hold:boolean};
					if(childExit(result.status,result.hold,false).destroy)ctx.requestClose();
					break;
				}
				case 'request-close':ctx.requestClose();break;
				case 'error':report(message.payload);break;
			}
		},
		dispose(){
			if(dead)return;dead=true;listeners.abort();if(blink!==undefined)clearInterval(blink);
			mouse?.dispose();draw?.dispose();for(const menu of menus)menu.destroy();window?.destroy();
			area=undefined;terminal=undefined;
		},
	};
}
