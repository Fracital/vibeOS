// xfce4-panel e801d6e2, plugins/launcher/launcher.c.
import {GtkBox,GtkButton,GtkImage,GtkLabel,GtkMenu,GtkImageMenuItem,type MenuAnchor} from '../../../../vgtk/index.ts';
import {LauncherArrow,defaultArrowType,sizeChanged,type LauncherState} from './launcher.ts';

export class LauncherView extends GtkBox {
	private readonly menu=new GtkMenu();
	private timeout:ReturnType<typeof setTimeout>|undefined;
	private popped=false;
	private readonly popup:()=>void;
	constructor(state:LauncherState,mode:number,size:number,nrows:number,iconSize:number,a:MenuAnchor,b:MenuAnchor,
		private readonly send:(event:string,value:string)=>void){
		const pos=defaultArrowType(state.arrow,mode===0);
		super({visible:true,orientation:pos===LauncherArrow.West||pos===LauncherArrow.East?'horizontal':'vertical'});
		const first=state.items[0];
		const button=new GtkButton({visible:true,relief:'none',name:'launcher-button','tooltip-text':state.disableTooltips?'':first?[first.name,first.comment].filter(Boolean).join('\n'):''});
		button.addCssClass('panel-convenience-button');
		if(state.showLabel)button.add(new GtkLabel({visible:true,label:first?.name??'No items',angle:mode===1?270:0}));
		else button.add(new GtkImage({visible:true,src:first?.icon??state.fallbackIcon,'pixel-size':iconSize}));
		const inside=state.arrow===LauncherArrow.Internal&&state.items.length>1;
		const hasArrow=state.items.length>1&&!inside;
		const arrow=new GtkButton({visible:hasArrow,relief:'none',label:a.startsWith('north')?'\u25b4':a.startsWith('south')?'\u25be':a.includes('east')?'\u25b8':'\u25c2'});
		arrow.addCssClass('panel-arrow-button');
		if(hasArrow){
			if(pos===LauncherArrow.East||pos===LauncherArrow.West)arrow.setSizeRequest(12,-1);else arrow.setSizeRequest(-1,12);
			if(pos===LauncherArrow.West||pos===LauncherArrow.North){this.packStart(arrow,true,true);this.packStart(button);}
			else{this.packStart(button);this.packStart(arrow,true,true);}
		}else this.packStart(button,true,true);
		const dims=sizeChanged(size,nrows,pos,mode===0,hasArrow);
		if(!state.showLabel)this.setSizeRequest(dims.width,dims.height);
		const popup=this.popup=()=>{
			if(this.menu.getProperty<boolean>('visible'))return;
			this.popped=true;this.menu.popupAtWidget(hasArrow?arrow:button,a,b);
		};
		const items=inside?state.items:state.items.slice(1);
		for(const item of items){
			const mi=new GtkImageMenuItem({visible:true,label:item.name,src:item.icon,'tooltip-text':state.disableTooltips?'':item.comment});
			mi.connect('activate',()=>send('activate',item.key));this.menu.append(mi);
		}
		arrow.connect('clicked',popup);
		button.connect('button-press-event',(_,event:PointerEvent)=>{
			if(event.button!==0||event.ctrlKey)return false;
			this.popped=false;
			if(inside)popup();
			else if(hasArrow)this.timeout=setTimeout(popup,225);
			return false;
		});
		button.connect('button-release-event',()=>{
			clearTimeout(this.timeout);this.timeout=undefined;return false;
		});
		button.connect('clicked',()=>{
			if(inside){popup();return;}
			if(first&&!this.popped)send('activate',first.key);
		});
		button.element.addEventListener('dragover',event=>{if(first&&!inside&&event.dataTransfer?.types.includes('text/uri-list'))event.preventDefault();});
		button.element.addEventListener('drop',event=>{
			if(!first||inside)return;
			const uriList=event.dataTransfer?.getData('text/uri-list')??'';
			const uris=uriList.split(/\r?\n/).filter(uri=>uri&&!uri.startsWith('#'));
			if(uris.length){event.preventDefault();send('drop',JSON.stringify([first.key,uris]));}
		});
	}
	remotePopup():void{this.popup();}
	override destroy():void{clearTimeout(this.timeout);this.menu.popdown();this.menu.destroy();super.destroy();}
}
