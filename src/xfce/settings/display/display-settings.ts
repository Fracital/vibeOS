// xfce4-settings/dialogs/display-settings/display-settings.c, aacc6077e924fc0947b906b5a45e1d86526bb6a1.
// GPL-2.0-or-later. Common geometry logic, using the actual vgtk DisplayInfo
// monitor model instead of XRandR or Wayland. Hardware mode changes are not
// supported by this read-only contract. No fake EDIDs, modes, refresh rates,
// monitor enable/disable or primary effects. UI, profile apply and scrollarea
// are pending an explicit host configuration API.
import type { DisplayInfo, MonitorInfo, Allocation } from '../../../vgtk/display';
import type { Unsubscribe } from '../../../vgtk/platform';
import type { CloneValue } from '../../../vgtk/shell';

export type MirroredState='none'|'mirrored'|'cloned';
export type ExtendedMode='none'|'right'|'left'|'up'|'down';
type Send=(type:string,payload?:CloneValue)=>void;
const equal=(a:Allocation,b:Allocation)=>a.x===b.x&&a.y===b.y&&a.width===b.width&&a.height===b.height;

export class XfceDisplaySettings {
	private outputs:MonitorInfo[]=[];
	private selectedId?:string;
	private unsubscribe?:Unsubscribe;
	constructor(private readonly display:DisplayInfo,private readonly send:Send){}
	init():void{
		this.setOutputs(this.display.monitors());
		this.unsubscribe=this.display.subscribe(monitors=>this.setOutputs(monitors));
	}
	// C 231-275: reload the output model; keep selection by stable host id.
	setOutputs(outputs:MonitorInfo[]):void{
		this.outputs=structuredClone(outputs);
		if(!this.outputs.some(output=>output.id===this.selectedId))this.selectedId=
			this.outputs.find(output=>output.id===this.display.activeMonitor())?.id??this.outputs[0]?.id;
		this.publish();
	}
	publish():void{this.send('outputs',{outputs:this.outputs.map(output=>({...output,workarea:{...output.workarea}})),selectedId:this.selectedId,mirrored:this.getMirroredState()});}
	dispose():void{this.unsubscribe?.();this.unsubscribe=undefined;}
	// C 673-710. DisplayInfo reports connected, active monitors only.
	getSelectedOutputId():number{return this.outputs.findIndex(output=>output.id===this.selectedId);}
	setSelectedOutputId(id:number):void{
		const output=this.outputs[id];if(output){this.selectedId=output.id;this.publish();}
	}
	getNOutputs():number{return this.outputs.length;}
	getNActiveOutputs():number{return this.outputs.length;}
	// C 719-757.
	getMirroredState():MirroredState{
		if(this.getNActiveOutputs()<=1)return 'none';
		const first=this.outputs[0];
		let cloned=true,mirrored=true;
		for(const output of this.outputs){
			mirrored&&=first.x===output.x&&first.y===output.y;
			cloned&&=equal(first,output);
			if(!mirrored)break;
		}
		return cloned?'cloned':mirrored?'mirrored':'none';
	}
	getMonitor(id:number):MonitorInfo|undefined{
		const output=this.outputs[id];return output?structuredClone(output):undefined;
	}
	getGeometry(id:number):Allocation|undefined{
		const output=this.outputs[id];if(!output)return undefined;
		const {x,y,width,height}=output;return {x,y,width,height};
	}
	getScale(id:number):number{return this.outputs[id]?.scale??0;}
	isActive(id:number):boolean{return this.outputs[id]!==undefined;}
	isPrimary(id:number):boolean{return this.outputs[id]?.primary??false;}
	// C 954-972.
	isMirrored(a:number,b:number):boolean{
		const x=this.getGeometry(a),y=this.getGeometry(b);
		return !!x&&!!y&&x.x===y.x&&x.y===y.y;
	}
	// C 974-1001: edge comparisons are in exactly this order.
	getExtendedMode(a:number,b:number):ExtendedMode{
		const x=this.getGeometry(a),y=this.getGeometry(b);
		if(!x||!y)return 'none';
		if(y.x===x.x+x.width)return 'right';
		if(x.x===y.x+y.width)return 'left';
		if(x.y===y.y+y.height)return 'up';
		if(y.y===x.y+x.height)return 'down';
		return 'none';
	}
}
