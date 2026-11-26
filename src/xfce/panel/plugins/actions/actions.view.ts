// xfce4-panel e801d6e2, plugins/actions/actions.c.
// Widget tree and session action confirmation content.
import {GtkBox,GtkGrid,GtkButton,GtkToggleButton,GtkLabel,GtkImage,GtkMenu,GtkImageMenuItem,GtkSeparator,GtkDialog,type MenuAnchor} from '../../../../vgtk/index.ts';
import type {ActionsState,ActionConfirmation} from './actions.ts';

export class ActionsView extends GtkBox {
	private readonly menu=new GtkMenu();
	constructor(state:ActionsState,mode:number,size:number,nrows:number,iconSize:number,widgetAnchor:MenuAnchor,menuAnchor:MenuAnchor,activate:(name:string)=>void){
		super({visible:true,orientation:mode===0?'horizontal':'vertical'});
		if(state.appearance===0){
			const grid=mode===2?new GtkGrid({visible:true}):undefined;
			if(grid)this.add(grid);
			let left=0,top=0;
			for(const item of state.items){
				let widget;
				if(item.name==='separator')widget=new GtkSeparator({visible:true,orientation:mode===0?'horizontal':'vertical'});
				else{
					const button=new GtkButton({visible:true,relief:'none',sensitive:item.allowed,'tooltip-text':item.label});
					button.addCssClass('panel-convenience-button');
					button.setSizeRequest(Math.trunc(size/nrows),Math.trunc(size/nrows));
					button.add(new GtkImage({visible:true,src:item.icon,'pixel-size':iconSize}));
					button.connect('clicked',()=>activate(item.name));widget=button;
				}
				if(grid){
					if(item.name==='separator'){if(left>0)top++;grid.attach(widget,0,top++,nrows,1);left=0;}
					else{grid.attach(widget,left++,top);if(left>=nrows){left=0;top++;}}
				}else this.packStart(widget);
			}
		}else{
			const button=new GtkToggleButton({visible:true,name:'actions-button',relief:'none'});
			button.addCssClass('panel-arrow-button');
			button.add(new GtkLabel({visible:true,label:state.title,angle:mode===1?270:0,ellipsize:mode===2?'end':'none'}));
			this.add(button);
			for(const item of state.items){
				if(item.name==='separator')this.menu.append(new GtkSeparator({visible:true}));
				else{
					const mi=new GtkImageMenuItem({visible:true,label:item.label,src:item.icon,sensitive:item.allowed});
					mi.connect('activate',()=>activate(item.name));this.menu.append(mi);
				}
			}
			button.connect('toggled',()=>{if(button.getActive())this.menu.popupAtWidget(button,widgetAnchor,menuAnchor);});
			this.menu.connect('deactivate',()=>button.setActive(false));
		}
	}
	override destroy():void{this.menu.popdown();this.menu.destroy();super.destroy();}
}

export class ActionConfirmationView extends GtkDialog {
	private readonly status:GtkLabel;
	constructor(state:ActionConfirmation,respond:(accept:boolean)=>void){
		super({title:state.title,modal:true,'keep-above':true,visible:true});
		this.add(new GtkLabel({visible:true,label:state.question,wrap:true}));
		this.status=new GtkLabel({visible:true,label:state.status});this.add(this.status);
		this.addButton('Cancel',-6);this.addButton(state.title,-3);this.setDefaultResponse(-3);
		this.connect('response',(_,response:number)=>respond(response===-3));
	}
	updateConfirmation(state:ActionConfirmation):void{this.status.setText(state.status);}
}
