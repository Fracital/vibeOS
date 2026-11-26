// xfce4-panel e801d6e2, plugins/systray/sn-box.c and sn-button.c.
import { GtkContainer,GtkButton,GtkToggleButton,GtkImage } from '../../../../vgtk/index.ts';
import { SnConfig } from './sn-config.ts';
import { measureAndAllocate } from './sn-box.ts';
import type { SnState } from './sn-plugin.ts';
import type { PanelProperties } from '../../panel-application.ts';

export class SnPluginView extends GtkContainer {
	private config:SnConfig;
	private state:SnState={items:[],known:[],hidden:[]};
	private buttons=new Map<string,GtkButton>();
	private readonly arrow:GtkToggleButton;
	private showHidden=false;
	constructor(properties:PanelProperties,size:number,nrows:number,iconSize:number,private readonly horizontal:boolean,
		private readonly send:(event:string,value:string)=>void,private readonly changed:()=>void){
		super({visible:true},'box');
		this.config=new SnConfig(properties,size,nrows,iconSize);
		this.arrow=new GtkToggleButton({visible:false,relief:'none',label:horizontal?'\u25b8':'\u25be'});
		this.arrow.addCssClass('panel-arrow-button');
		this.add(this.arrow);
		this.arrow.connect('toggled',()=>{
			this.showHidden=this.arrow.getActive();
			this.arrow.setLabel(this.horizontal?(this.showHidden?'\u25c2':'\u25b8'):(this.showHidden?'\u25b4':'\u25be'));
			this.changed();
		});
	}
	update(state:SnState):void{
		this.state=state;
		this.config.knownItems=state.known;
		this.config.hiddenItems=new Set(state.hidden);
		for(const widget of this.buttons.values())widget.destroy();
		this.buttons.clear();
		for(const item of state.items){
			const button=new GtkButton({visible:true,relief:'none',name:'sn-button','tooltip-text':item.tooltip??item.title});
			button.element.style.padding='0';button.element.style.borderWidth='0';
			button.add(new GtkImage({visible:true,src:item.url,'pixel-size':this.config.getDimensions().iconSize}));
			button.connect('button-release-event',(_,event:PointerEvent)=>{
				if(event.ctrlKey&&event.button===2)return false;
				const rect=button.element.getBoundingClientRect();
				if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)return false;
				this.send('button',JSON.stringify([item.id,event.button+1,event.screenX,event.screenY]));return true;
			});
			button.connect('popup-menu',()=>!this.config.menuIsPrimary&&Boolean(item.menuPath));
			button.connect('scroll-event',(_,event:WheelEvent)=>{
				this.send('scroll',JSON.stringify([item.id,Math.sign(event.deltaX),Math.sign(event.deltaY)]));return true;
			});
			this.add(button);this.buttons.set(item.id,button);
		}
	}
	private layout(){
		const dim=this.config.getDimensions();
		return measureAndAllocate(this.config,this.state.items.map(i=>({id:i.id,name:i.name,width:dim.iconSize,height:dim.iconSize})),this.showHidden,this.horizontal);
	}
	private length(){
		const l=this.layout();
		const length=l.length+(l.hidden?13+(l.length?1:0):0);
		return {minimum:length,natural:length};
	}
	override getPreferredWidth(){return this.horizontal?this.length():{minimum:this.config.panelSize,natural:this.config.panelSize};}
	override getPreferredHeight(){return this.horizontal?{minimum:this.config.panelSize,natural:this.config.panelSize}:this.length();}
	override sizeAllocate(rect:{x:number;y:number;width:number;height:number}):void{
		super.sizeAllocate(rect);
		const l=this.layout(),visible=new Set(l.allocations.map(a=>a.id));
		for(const [id,button] of this.buttons)button.setVisible(visible.has(id));
		for(const a of l.allocations)this.buttons.get(a.id)?.sizeAllocate(a);
		this.arrow.setVisible(l.hidden>0);
		const end=l.length+(l.length?1:0);
		if(l.hidden)this.arrow.sizeAllocate(this.horizontal?{x:end,y:0,width:13,height:rect.height}:{x:0,y:end,width:rect.width,height:13});
	}
}
