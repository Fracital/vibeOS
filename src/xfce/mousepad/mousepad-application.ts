// Mousepad 0.7.0 e9b6bebf, mousepad/mousepad-application.c.
// SPDX-License-Identifier: GPL-2.0-or-later
// Activation, document creation and action_quit. GApplication uniqueness,
// session restore, preferences and remote command line remain pending.
import {MousepadDocument} from './mousepad-document';
import {MousepadWindow,type CloseDocument} from './mousepad-window';
export class MousepadApplication{
	readonly windows:MousepadWindow[]=[];
	private nextId=1;
	private untitled=0;
	quitting=false;
	constructor(private readonly saveSession:()=>void=()=>{}){}
	createWindow(close:CloseDocument):MousepadWindow{
		const window=new MousepadWindow(close,()=>{const i=this.windows.indexOf(window);if(i>=0)this.windows.splice(i,1);});
		this.windows.push(window);return window;
	}
	createDocument(path:string|null=null,text=''):MousepadDocument{return new MousepadDocument(this.nextId++,path?0:++this.untitled,path,text);}
	async actionQuit():Promise<boolean>{
		this.quitting=true;
		for(const window of [...this.windows]){
			// Equivalent to g_object_ref(close) before activation in 231192f.
			const close=window.lookupCloseAction();
			if(!close)continue;
			await close.activate();
			if(!close.getState()){
				this.quitting=false;this.saveSession();return false;
			}
		}
		return true;
	}
	dispose():void{for(const window of [...this.windows])window.destroy();}
}
