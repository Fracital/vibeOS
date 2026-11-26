// VTE 0.76.6 widget.cc notify_scroll_bounds_changed,
// notify_scroll_value_changed and vteinternal.hh scroll_limit_*.
// SPDX-License-Identifier: LGPL-3.0-or-later
import type {Terminal} from './vte.ts';
export interface ScrollAdjustment {
	getValue():number;
	setValue(value:number):void;
	setProperty(name:string,value:unknown):void;
	connect(name:'value-changed',callback:()=>void):number;
	disconnect(id:number):void;
}
export class VteScrollAdjustment {
	private syncing=false;
	private readonly signal:number;
	constructor(readonly terminal:Terminal,readonly adjustment:ScrollAdjustment){
		this.signal=adjustment.connect('value-changed',()=>{
			if(!this.syncing)terminal.setScrollValue(terminal.screen.rowData.delta()+adjustment.getValue());
		});
		this.sync();
	}
	sync():void{
		const t=this.terminal,s=t.screen,lower=s.rowData.delta();
		this.syncing=true;
		try{
			this.adjustment.setProperty('lower',0);
			this.adjustment.setProperty('upper',s.insertDelta+t.rows-lower);
			this.adjustment.setProperty('step-increment',1);
			this.adjustment.setProperty('page-size',t.rows);
			this.adjustment.setProperty('page-increment',t.rows);
			this.adjustment.setValue(s.scrollDelta-lower);
		}finally{this.syncing=false;}
	}
	dispose():void{this.adjustment.disconnect(this.signal);}
}
