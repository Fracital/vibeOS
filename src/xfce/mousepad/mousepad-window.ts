// Mousepad 0.7.0 e9b6bebf, mousepad/mousepad-window.c.
// SPDX-License-Identifier: GPL-2.0-or-later
// Document/tab lifecycle and close-window action. Remaining window actions,
// session history, settings and multiple WM windows are not yet ported.
import {MousepadDocument} from './mousepad-document';
export type CloseDocument=(document:MousepadDocument)=>Promise<boolean>;
export class CloseWindowAction{
	// Retained by caller across activation; window destruction drops its own
	// reference, not this object's result. 231192f lifetime ordering.
	private state=false;
	constructor(private activateClose:()=>Promise<boolean>){}
	async activate():Promise<void>{this.state=true;this.state=await this.activateClose();}
	getState():boolean{return this.state;}
}
export class MousepadWindow{
	readonly documents:MousepadDocument[]=[];
	active:number|null=null;
	private closeAction:CloseWindowAction|null;
	private destroyed=false;
	constructor(private readonly closeDocument:CloseDocument,private readonly onDestroy:()=>void){
		this.closeAction=new CloseWindowAction(()=>this.actionCloseWindow());
	}
	lookupCloseAction():CloseWindowAction|null{return this.closeAction;}
	addDocument(document:MousepadDocument):void{
		if(this.destroyed)throw Error('Mousepad window destroyed');
		const active=this.documents.findIndex(d=>d.id===this.active);
		this.documents.splice(active+1,0,document);this.active=document.id;
	}
	getActive():MousepadDocument|undefined{return this.documents.find(d=>d.id===this.active);}
	select(id:number):void{if(this.documents.some(d=>d.id===id))this.active=id;}
	// gtk_notebook page order, used by insertion, close and tab actions.
	reorder(id:number,index:number):void{
		const from=this.documents.findIndex(d=>d.id===id);
		if(from<0||!Number.isInteger(index)||index<0||index>=this.documents.length||from===index)return;
		this.documents.splice(index,0,this.documents.splice(from,1)[0]);
	}
	goToTab(index:number):void{if(Number.isInteger(index)&&index>=0&&index<this.documents.length)this.active=this.documents[index].id;}
	stepTab(direction:-1|1,cycle:boolean):void{
		const current=this.documents.findIndex(d=>d.id===this.active),count=this.documents.length;
		if(current<0||count<2)return;
		const next=current+direction;
		this.goToTab(cycle?(next+count)%count:next);
	}
	// mousepad_document_set_filename: $HOME becomes a tilde for a non-root user
	home:string|null=null;
	getTitle():string{
		const doc=this.getActive();
		if(!doc)return 'Mousepad';
		const home=this.home?.replace(/\/+$/,'');
		const path=doc.path&&home&&doc.path.startsWith(home)?'~'+doc.path.slice(home.length):doc.path;
		return (doc.modified?'*':'')+(path??doc.getBasename())+' - Mousepad';
	}
	async removeDocument(document:MousepadDocument):Promise<boolean>{
		if(!await this.closeDocument(document))return false;
		const i=this.documents.indexOf(document);if(i<0)return true;
		this.documents.splice(i,1);
		if(this.active===document.id)this.active=(this.documents[i]??this.documents[i-1])?.id??null;
		if(!this.documents.length)this.destroy();
		return true;
	}
	private async actionCloseWindow():Promise<boolean>{
		for(const doc of [...this.documents].reverse())if(!await this.removeDocument(doc))return false;
		this.destroy();return true;
	}
	destroy():void{
		if(this.destroyed)return;
		this.destroyed=true;this.closeAction=null;this.documents.length=0;this.active=null;this.onDestroy();
	}
}
