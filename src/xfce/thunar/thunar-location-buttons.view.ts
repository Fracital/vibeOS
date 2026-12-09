// Thunar 4.21.7 c5787ce8, thunar-location-button.c and
// thunar-location-buttons.c. GPL-2.0-or-later; see THUNAR.LICENSE.
// Uses vgtk preferred-size measurement; exact Pango middle ellipsis,
// button hold scrolling and drag/drop still require shared primitives.
import { GtkBox } from '../../vgtk/widgets/box';
import { GtkButton } from '../../vgtk/widgets/button';
import { GtkToggleButton } from '../../vgtk/widgets/toggleButton';
import { GtkLabel } from '../../vgtk/widgets/label';
import { GtkImage } from '../../vgtk/widgets/image';
import type { CloneValue } from '../../vgtk/shell';
import type { GtkWidget } from '../../vgtk/widgets/widget';
import { allocateLocationButtons, scrollLocationButtons, type ButtonRange, type LocationButtonRow } from './thunar-location-buttons';

const escapeMarkup=(s:string)=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
interface Button {button:GtkToggleButton;label:GtkLabel;row:LocationButtonRow}
export class ThunarLocationButtonsView {
	readonly root=new GtkBox({orientation:'horizontal',visible:true,hexpand:true,valign:'center'});
	private readonly left=new GtkButton({visible:true});
	private readonly right=new GtkButton({visible:true});
	private readonly filler=new GtkButton({visible:true,hexpand:true});
	private readonly leftImage=new GtkImage({visible:true,'pixel-size':16});
	private readonly rightImage=new GtkImage({visible:true,'pixel-size':16});
	private readonly editImage=new GtkImage({visible:true,'pixel-size':16,halign:'end'});
	private readonly observer:ResizeObserver;
	private buttons:Button[]=[];
	private range:ButtonRange={first:-1,last:-1,fakeRoot:null};
	private applying=false;
	private frame=0;
	private visibleKey='';
	private readonly send:(type:string,payload?:CloneValue)=>void;
	// the window's request for a location button context menu
	contextMenu?:(uri:string,button:GtkWidget,pointer?:{clientX:number;clientY:number})=>void;
	constructor(send:(type:string,payload?:CloneValue)=>void,requestEntry:()=>void){
		this.send=send;
		this.root.addCssClass('linked');this.root.addCssClass('path-bar');
		for(const button of [this.left,this.right,this.filler]){button.addCssClass('location-button');button.addCssClass('path-bar-button')}
		this.left.add(this.leftImage);this.right.add(this.rightImage);this.filler.add(this.editImage);
		this.root.packStart(this.left);this.root.packStart(this.filler,true,true);this.root.packStart(this.right);
		this.left.connect('clicked',()=>this.scroll('left'));this.right.connect('clicked',()=>this.scroll('right'));
		this.filler.connect('clicked',requestEntry);
		this.observer=new ResizeObserver(()=>this.queueAllocate());this.observer.observe(this.root.element);
	}
	setIcons(icons:Record<string,string>):void {
		this.leftImage.setProperty('src',icons['path-left']??'');
		this.rightImage.setProperty('src',icons['path-right']??'');
		this.editImage.setProperty('src',icons['path-edit']??'');this.queueAllocate();
	}
	applyRows(rows:readonly LocationButtonRow[]):void {
		const same=rows.length===this.buttons.length&&rows.every((row,i)=>row.uri===this.buttons[i].row.uri);
		this.applying=true;
		try{
			if(!same){
				for(const {button} of this.buttons)button.destroy();
				this.buttons=rows.map(row=>{
					const button=new GtkToggleButton({visible:true,active:row.active,'tooltip-text':row.label});
					button.addCssClass('location-button');button.addCssClass('path-bar-button');
					const box=new GtkBox({orientation:'horizontal',spacing:4,visible:true});
					const image=new GtkImage({src:row.iconUrl,visible:!!row.iconUrl,'pixel-size':16});
					const label=new GtkLabel({label:row.label,visible:!!row.label,ellipsize:'middle'});
					box.packStart(image);box.packStart(label,true,true);button.add(box);
					button.connect('clicked',()=>{
						if(!this.applying){this.applying=true;try{button.setActive(true)}finally{this.applying=false}this.send('open',row.uri)}
					});
					this.root.packStart(button);
					const entry={button,label,row};
					// thunar_location_button_button_press_event emits
					// "popup-menu" for button 3, as the keyboard does:
					// thunar_location_buttons_context_menu
					button.connect('button-press-event',(_sender,event:PointerEvent)=>{
						if(event.button===1){
							event.preventDefault();
							this.send('open-uri-in-new-tab',entry.row.uri);
							return true;
						}
						if(event.button!==2||!this.contextMenu)return false;
						this.contextMenu(entry.row.uri,button,{clientX:event.clientX,clientY:event.clientY});return true;
					});
					button.connect('popup-menu',(_sender,event:MouseEvent)=>{
						if(event.button!==2)this.contextMenu?.(entry.row.uri,button);
						return true;
					});
					return entry;
				});
				// GTK displays root-to-leaf, though the model stores leaf-to-root.
				for(let i=0;i<this.buttons.length;i++)this.root.reorderChild(this.buttons[this.buttons.length-1-i].button,i+1);
				this.root.reorderChild(this.filler,this.buttons.length+1);this.root.reorderChild(this.right,this.buttons.length+2);
				const home=rows.findIndex(row=>row.home);
				this.range={first:-1,last:-1,fakeRoot:home<0?null:home};
			}
			for(let i=0;i<rows.length;i++){
				const entry=this.buttons[i],row=rows[i];entry.row=row;entry.button.setActive(row.active);
				entry.label.setMarkup(row.active?'<b>'+escapeMarkup(row.label)+'</b>':escapeMarkup(row.label));
				entry.label.setVisible(!!row.label);
				const image=(entry.button.getChild() as GtkBox).getChildren()[0];image.setProperty('src',row.iconUrl);image.setVisible(!!row.iconUrl);
			}
		}finally{this.applying=false}
		this.queueAllocate();
	}
	private scroll(direction:'left'|'right'):void{
		this.range=scrollLocationButtons(this.range,this.buttons.length,direction);this.allocate();
	}
	private queueAllocate():void {
		if(!this.frame)this.frame=requestAnimationFrame(()=>{this.frame=0;this.allocate()});
	}
	private allocate():void {
		const width=this.root.element.clientWidth;
		if(!width||!this.root.element.isConnected)return;
		const slider=Math.max(this.left.getPreferredWidth().minimum,this.right.getPreferredWidth().minimum);
		const area=Math.max(1,width-slider*2-this.filler.getPreferredWidth().minimum);
		const cap=Math.max(1,Math.min(350,Math.trunc(area*.9)));
		const widths=this.buttons.map(({button,label,row})=>{
			label.setSizeRequest(-1,-1);
			const actual=label.getPreferredWidth().natural;
			label.setMarkup('<b>'+escapeMarkup(row.label)+'</b>');
			const bold=label.getPreferredWidth().natural;
			label.setMarkup(row.active?'<b>'+escapeMarkup(row.label)+'</b>':escapeMarkup(row.label));
			label.setSizeRequest(Math.min(cap,Math.max(actual,bold)),-1);
			return button.getPreferredWidth().minimum;
		});
		const allocation=allocateLocationButtons(widths,area,this.range,this.buttons.findIndex(b=>b.row.active));
		this.range=allocation;this.left.setSensitive(allocation.leftSensitive);this.right.setSensitive(allocation.rightSensitive);
		const visible:string[]=[];
		this.buttons.forEach(({button,row},i)=>{const show=i>=allocation.last&&i<=allocation.first;button.setVisible(show);if(show)visible.push(row.uri)});
		const key=JSON.stringify(visible);
		if(key!==this.visibleKey){this.visibleKey=key;this.send('path-buttons-visible',visible)}
	}
	dispose():void{this.observer.disconnect();if(this.frame)cancelAnimationFrame(this.frame);this.root.destroy()}
}
