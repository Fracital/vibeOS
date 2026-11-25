// xfce4-panel e801d6e2, plugins/systray/sn-plugin.c, sn-button.c.
// StatusNotifier item I/O goes through the real session StatusIcons service.
// DBusMenu tree and pixmap/overlay support still require host adapter.
import type { IconLookup, StatusIcon, StatusIcons } from '../../../../vgtk/platform/index.ts';
import { SnConfig } from './sn-config.ts';

export interface SnEntry extends StatusIcon { name:string; url:string }
export interface SnState { items:SnEntry[]; known:string[]; hidden:string[] }
export class SnPlugin {
	constructor(readonly config:SnConfig, private readonly status:StatusIcons, private readonly icons:IconLookup, private readonly scale:number) {}
	async snapshot():Promise<SnState> {
		const items:SnEntry[]=[];
		for(const item of this.status.list()){
			// API id is the only available stable key; host must expose SNI Id separately if it is a bus key.
			const name=item.id;
			this.config.addKnownItem(name);
			const icon=item.attentionIconName&&item.status==='NeedsAttention'?item.attentionIconName:item.iconName;
			const url=icon?(await this.icons.lookup(icon,this.config.getDimensions().iconSize,this.scale,{symbolic:this.config.symbolicIcons}))?.url??item.iconUrl??'':item.iconUrl??'';
			items.push({...item,name,url});
		}
		return {items,known:[...this.config.knownItems],hidden:[...this.config.hiddenItems]};
	}
	async buttonRelease(id:string,button:number,x:number,y:number):Promise<void>{
		const item=this.status.list().find(i=>i.id===id);
		if(!item)return;
		if(button===1){
			if(item.menuPath&&(item.itemIsMenu||this.config.menuIsPrimary))await this.status.contextMenu(id,x,y);
			else await this.status.activate(id,x,y);
		}else if(button===2){
			if(this.config.menuIsPrimary&&!item.itemIsMenu)await this.status.activate(id,x,y);
			else await this.status.secondaryActivate(id,x,y);
		}else if(button===3&&!this.config.menuIsPrimary&&item.menuPath)await this.status.contextMenu(id,x,y);
	}
	async scrollEvent(id:string,dx:number,dy:number):Promise<void>{
		const convert=(n:number)=>Math.sign(n)*Math.max(1,Math.trunc(Math.abs(n)+0.5));
		if(dx)await this.status.scroll(id,convert(dx),'horizontal');
		if(dy)await this.status.scroll(id,convert(dy),'vertical');
	}
}
