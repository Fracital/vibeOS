// xfce4-panel e801d6e2, plugins/systray/sn-box.c.
// Copyright (c) 2012-2013 Andrzej Radecki <andrzejr@xfce.org>.
// Copyright (c) 2017 Viktor Odintsev <ninetls@xfce.org>. GPL-2.0-or-later.
import { SnConfig } from './sn-config.ts';

export interface SnChild { id:string; name:string; width:number; height:number }
export function measureAndAllocate(config:SnConfig, children:SnChild[], showHidden:boolean, horizontal:boolean) {
	const panelSize=config.panelSize;
	const hx=config.squareIcons ? Math.trunc(panelSize/(config.singleRow?1:Math.max(1,config.nrows))) : Math.max(1,Math.min(config.getIconSize(),panelSize));
	const nrows=config.singleRow?1:config.squareIcons?Math.max(1,config.nrows):Math.max(1,Math.trunc(panelSize/hx));
	const hy=Math.trunc(panelSize/nrows);
	let totalLength=0,columnLength=0,row=0,hidden=0,visible=0;
	const allocations:{id:string;x:number;y:number;width:number;height:number}[]=[];
	for(const name of config.knownItems) {
		for(const child of children.filter(c=>c.name===name)) {
			if(config.isHidden(name)){hidden++;if(!showHidden)continue;}
			visible++;
			const rectChild=child.width>child.height;
			let itemLength:number,singleHorizontal:boolean;
			if(horizontal){
				itemLength=config.squareIcons&&(!rectChild||(config.nrows>=2&&!config.singleRow))?hx:Math.max(hx,child.width);
				columnLength=Math.max(columnLength,itemLength);
				singleHorizontal=false;
			}else{
				columnLength=hx;
				singleHorizontal=rectChild;
				itemLength=config.squareIcons?(singleHorizontal?panelSize:hy):Math.max(Math.min(panelSize,child.width),hy);
			}
			if(singleHorizontal){if(row>0)totalLength+=hx;row=-1;}
			allocations.push(horizontal?{id:child.id,x:totalLength,y:row*hy,width:itemLength,height:hy}:{id:child.id,x:singleHorizontal?0:row*hy,y:totalLength,width:itemLength,height:hx});
			row=(row+1)%nrows;
			if(row===0){totalLength+=columnLength;columnLength=0;}
		}
	}
	return {length:totalLength+columnLength,hidden,visible,allocations};
}
