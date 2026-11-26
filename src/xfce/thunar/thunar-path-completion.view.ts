// Thunar 4.21.7 thunar-path-entry.c:270-292; GTK gtkentrycompletion.c.
// The popup window's frame, scrolled window and packed cell layout are
// represented by shared vGTK widgets. The entry retains DOM keyboard focus.
import {GtkBox} from '../../vgtk/widgets/box';
import {GtkFrame} from '../../vgtk/widgets/misc';
import {GtkScrolledWindow} from '../../vgtk/widgets/scrolledWindow';
import {GtkTreeView,GtkTreeViewColumn} from '../../vgtk/widgets/treeView';
import {GtkListStore} from '../../vgtk/widgets/treeStore';
import {applyThemeScope,themeScopeOf,defaultThemeScope} from '../../vgtk/theme/scope';
import type {GtkEntry} from '../../vgtk/widgets/entry';
import type {CompletionMatch} from './thunar-path-entry';
import {completionSelection,type CompletionMove} from './thunar-path-completion';
let serial=0;
export class ThunarPathCompletionView{
	private readonly surface:HTMLElement;
	private readonly frame=new GtkFrame({visible:true,'shadow-type':'etched-in'});
	private readonly box=new GtkBox({visible:true,orientation:'vertical',spacing:0});
	private readonly scroll=new GtkScrolledWindow({visible:true,'hscrollbar-policy':'never','vscrollbar-policy':'automatic'});
	private readonly model=new GtkListStore();
	private readonly tree=new GtkTreeView({visible:true,'headers-visible':false,'selection-mode':'single','activate-on-single-click':true});
	private readonly listeners=new AbortController();
	private matches:readonly CompletionMatch[]=[];
	private current=-1;
	private frameId=0;
	private ignoreHover=true;
	constructor(private readonly entry:GtkEntry,private readonly accept:(match:CompletionMatch)=>void){
		const doc=entry.element.ownerDocument;
		this.surface=doc.createElement('div');this.surface.className='g-window background popup thunar-path-completion';
		Object.assign(this.surface.style,{position:'fixed',zIndex:'10000',display:'none',boxSizing:'border-box'});
		this.surface.id='thunar-path-completion-'+(++serial);
		this.surface.append(this.frame.element);this.frame.add(this.box);this.box.packStart(this.scroll,true,true,0);this.scroll.add(this.tree);
		Object.assign(this.frame.element.style,{margin:'0',display:'flex',flexDirection:'column',boxSizing:'border-box'});
		this.box.element.style.flex='1 1 auto';this.scroll.element.style.flex='1 1 auto';this.scroll.element.style.minHeight='0';
		const column=new GtkTreeViewColumn({expand:true});column.packStart({kind:'pixbuf',iconColumn:1,size:16,xpad:1,ypad:1},false);column.packStart({kind:'text',textColumn:0,xpad:2,ypad:2},true);this.tree.appendColumn(column);this.tree.setModel(this.model);this.tree.element.tabIndex=-1;
		entry.input.setAttribute('aria-autocomplete','list');entry.input.setAttribute('aria-controls',this.surface.id);entry.input.setAttribute('aria-expanded','false');
		const opts={signal:this.listeners.signal};
		const rowIndex=(target:EventTarget|null)=>{const row=target instanceof Element?target.closest('tbody tr'):null;return row?Array.from(this.tree.element.querySelectorAll('tbody tr')).indexOf(row):-1};
		this.surface.addEventListener('pointerdown',event=>{const i=rowIndex(event.target);if(i<0)return;event.preventDefault();event.stopPropagation();this.choose(i)},opts);
		this.surface.addEventListener('pointermove',event=>{if(this.ignoreHover){this.ignoreHover=false;return}const i=rowIndex(event.target);if(i>=0)this.select(i)},opts);
		doc.addEventListener('pointerdown',event=>{if(this.visible&&!this.surface.contains(event.target as Node)&&!this.entry.element.contains(event.target as Node))this.hide()}, {...opts,capture:true});
		doc.defaultView?.addEventListener('resize',()=>this.hide(),opts);
	}
	get visible():boolean{return this.matches.length>1;}
	get selected():number{return this.current;}
	show(matches:readonly CompletionMatch[]):void{
		this.hide();if(matches.length<=1)return;
		this.matches=matches;this.ignoreHover=true;this.model.clear();for(const match of matches)this.model.append([match.displayName,match.iconUrl]);
		const doc=this.entry.element.ownerDocument;applyThemeScope(this.surface,themeScopeOf(this.entry.element)??defaultThemeScope);
		doc.body.append(this.surface);this.surface.style.display='block';this.surface.style.visibility='hidden';this.frame.showAll();this.entry.input.setAttribute('aria-expanded','true');
		this.place();this.frameId=requestAnimationFrame(()=>{this.frameId=0;if(this.visible){this.place();this.surface.style.visibility='visible'}});
	}
	private place():void{
		const rect=this.entry.element.getBoundingClientRect(),view=this.entry.element.ownerDocument.defaultView!;
		const row=this.tree.element.querySelector('tbody tr');const height=row?.getBoundingClientRect().height??0;
		const availableBelow=view.innerHeight-rect.bottom,availableAbove=rect.top;
		const frameStyle=getComputedStyle(this.frame.element),px=(v:string)=>parseFloat(v)||0;
		const edges=px(frameStyle.borderTopWidth)+px(frameStyle.borderBottomWidth)+px(frameStyle.paddingTop)+px(frameStyle.paddingBottom);
		const desired=this.matches.length*height+edges;
		const below=desired<=availableBelow||availableBelow>=availableAbove;
		const available=Math.max(0,below?availableBelow:availableAbove);
		const items=height?Math.max(1,Math.min(this.matches.length,Math.floor((available-edges)/height))):this.matches.length;
		const width=Math.min(rect.width,view.innerWidth),left=Math.max(0,Math.min(rect.left,view.innerWidth-width));
		this.surface.style.width=Math.round(width)+'px';this.frame.element.style.width='100%';
		this.frame.element.style.height=height?Math.min(available,items*height+edges)+'px':'auto';
		const popupHeight=this.frame.element.getBoundingClientRect().height;
		Object.assign(this.surface.style,{left:Math.round(left)+'px',top:Math.round(below?rect.bottom:rect.top-popupHeight)+'px'});
	}
	move(key:CompletionMove):void{this.select(completionSelection(this.current,this.matches.length,key));}
	private select(index:number):void{
		this.current=index;this.tree.unselectAll();
		if(index>=0){this.tree.selectPath([index]);this.tree.scrollToCell([index]);const row=this.tree.element.querySelectorAll('tbody tr')[index];if(row){row.id=this.surface.id+'-row-'+index;this.entry.input.setAttribute('aria-activedescendant',row.id)}}
		else this.entry.input.removeAttribute('aria-activedescendant');
	}
	choose(index=this.current):boolean{
		const match=this.matches[index];if(!match)return false;this.hide();this.accept(match);return true;
	}
	hide():void{
		if(this.frameId)cancelAnimationFrame(this.frameId);this.frameId=0;
		this.matches=[];this.current=-1;this.tree.unselectAll();this.surface.style.display='none';this.surface.remove();
		this.entry.input.setAttribute('aria-expanded','false');this.entry.input.removeAttribute('aria-activedescendant');
	}
	dispose():void{this.hide();this.listeners.abort();this.tree.setModel(undefined);this.model.dispose();this.frame.destroy();}
}
