// Thunar 4.21.7 c5787ce8, thunar-location-buttons.c,
// set_current_directory, clicked, detect_first/last_visible_button,
// size_allocate, update_sliders and scroll_left/right.
// GPL-2.0-or-later; see THUNAR.LICENSE.
import { ThunarFileCache, type ThunarFile } from './thunar-file';

export interface LocationButtonRow {uri:string;label:string;iconUrl:string;active:boolean;home:boolean}
export class ThunarLocationButtonsModel {
	private files:ThunarFile[]=[];
	private fileRetentions:(()=>void)[]=[];
	private current:ThunarFile|null=null;
	private generation=0;
	private readonly cache:ThunarFileCache;
	private readonly home:string;
	private readonly icon:(file:ThunarFile)=>Promise<string>;
	private desktop:string|null;
	constructor(cache:ThunarFileCache,home:string,icon:(file:ThunarFile)=>Promise<string>,desktop:string|null=null){this.cache=cache;this.home=home;this.icon=icon;this.desktop=desktop}
	setDesktop(path:string|null):void{this.desktop=path;}
	clear():void{this.generation++;for(const release of this.fileRetentions)release();this.fileRetentions=[];this.files=[];this.current=null;}
	async setCurrentDirectory(directory:ThunarFile|null,visible?:ReadonlySet<string>):Promise<LocationButtonRow[]>{
		const generation=++this.generation;
		if(directory!==this.current){
			if(directory&&this.files.includes(directory)&&(visible===undefined||visible.has(directory.uri)))this.current=directory;
			else{
				const next:ThunarFile[]=[];
				for(let file=directory;file!==null;){
					if(next.some(x=>x.uri===file!.uri))break;
					next.push(file);
					file=await this.cache.getParent(file).catch(()=>null);
				}
				if(generation!==this.generation)return [];
				const previous=this.fileRetentions;
				this.fileRetentions=next.map(file=>this.cache.retain(file));
				for(const release of previous)release();
				this.files=next;this.current=directory;
			}
		}
		const rows=await Promise.all(this.files.map(async file=>{
			const home=file.isHome(this.home),root=file.getParentLocation()===null,desktop=this.desktop!==null&&file.isDesktop(this.desktop);
			return {uri:file.uri,label:file.path==='/'?'':file.displayName,iconUrl:home||root||desktop?await this.icon(file):'',active:file===this.current,home};
		}));
		return generation===this.generation?rows:[];
	}
}
export interface ButtonRange {first:number;last:number;fakeRoot:number|null}
export interface ButtonAllocation extends ButtonRange {occupied:number;leftSensitive:boolean;rightSensitive:boolean}
export function allocateLocationButtons(widths:readonly number[],area:number,state:ButtonRange,active:number):ButtonAllocation {
	// List indices run from the leaf to the filesystem root, as in GList.
	const root=state.fakeRoot??widths.length-1;
	const total=widths.slice(0,root+1).reduce((a,b)=>a+b,0);
	let {first,last,fakeRoot}=state,occupied=0;
	const detectFirst=(from:number)=>{
		let i=from,used=0;
		while(i<widths.length&&(i===from||used+widths[i]<=area)){
			used+=widths[i];
			if(i===fakeRoot||i===widths.length-1)return i;
			i++;
		}
		return i-1;
	};
	const detectLast=(from:number)=>{
		let i=from,used=0;
		while(i>=0&&(i===from||used+widths[i]<=area)){used+=widths[i];i--}
		return i+1;
	};
	if(!widths.length)return {first:-1,last:-1,fakeRoot:null,occupied:0,leftSensitive:false,rightSensitive:false};
	if(total<=area){first=root;last=0}
	else{
		if(first<0&&last<0)last=0;
		if(last===active){first=detectFirst(last);last=detectLast(first)}
		else if(first<0)first=detectFirst(last);
		else last=detectLast(first);
	}
	for(let i=last;i<=first;i++)occupied+=widths[i]??0;
	return {first,last,fakeRoot,occupied,leftSensitive:first<widths.length-1||fakeRoot!==null,rightSensitive:last>0};
}
export function scrollLocationButtons(range:ButtonRange,count:number,direction:'left'|'right'):ButtonRange{
	const next={...range};
	if(direction==='left'&&range.first<count-1){
		if(range.first===range.fakeRoot)next.fakeRoot=null;
		next.first++;next.last=-1;
	}else if(direction==='right'&&range.last>0){next.last--;next.first=-1}
	return next;
}
