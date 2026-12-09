// GTK gtkstackswitcher.c, gtkrevealer.c, gtkinfobar.c, gtklistbox.c,
// gtkexpander.c. Core child ownership and signal APIs; not exact CSS gadgets.
import {GtkBox} from './box';
import {GtkBin,GtkContainer} from './container';
import {GtkButton} from './button';
import {GtkToggleButton} from './toggleButton';
import {GtkStack} from './stack';
import {GtkWidget,type WidgetProperties} from './widget';

export class GtkStackSwitcher extends GtkBox{
	private stack?:GtkStack;
	private ids:number[]=[];
	private switching=false;
	constructor(properties:WidgetProperties={}){
		super({orientation:'horizontal',...properties});this.element.classList.add('g-stackswitcher','stack-switcher','linked'); // gtk_stack_switcher_init style classes
		if(properties.stack instanceof GtkStack)this.setStack(properties.stack);
	}
	setStack(stack?:GtkStack):void{
		if(this.stack)for(const id of this.ids)this.stack.disconnect(id);
		this.stack=stack;this.ids=[];
		if(stack)this.ids=['pages-changed','notify::visible-child-name'].map(name=>stack.connect(name,()=>this.rebuild()));
		this.rebuild();
	}
	getStack():GtkStack|undefined{return this.stack;}
	private rebuild():void{
		if(this.switching)return;
		this.switching=true;
		try{
			for(const child of this.getChildren())child.destroy();
			const stack=this.stack;if(!stack)return;
			for(const page of stack.getPages()){
				const button=new GtkToggleButton({label:page.title??page.name,active:page.name===stack.getProperty('visible-child-name'),visible:true});
				button.connect('clicked',()=>{stack.setVisibleChildName(page.name);this.rebuild();});
				this.packStart(button,true,true);
			}
		}finally{this.switching=false;}
	}
	override dispose():void{this.setStack(undefined);super.dispose();}
}
export class GtkRevealer extends GtkBin{
	private timer?:ReturnType<typeof setTimeout>;
	constructor(properties:WidgetProperties={}){
		super({'reveal-child':false,'child-revealed':false,'transition-type':'slide-down','transition-duration':250,...properties},'revealer');
		this.element.style.overflow='hidden';
	}
	override add(child:GtkWidget):void{super.add(child);this.sync(false);}
	setRevealChild(value:boolean):void{this.setProperty('reveal-child',value);}
	getRevealChild():boolean{return this.getProperty('reveal-child');}
	getChildRevealed():boolean{return this.getProperty('child-revealed');}
	protected override propertyChanged(name:string,value:unknown):void{
		super.propertyChanged(name,value);if(name==='reveal-child')this.sync(true);
	}
	private sync(animate:boolean):void{
		clearTimeout(this.timer);const child=this.getChild(),reveal=this.getRevealChild(),duration=Number(this.getProperty('transition-duration'));
		if(!child)return;
		const finish=()=>{child.element.toggleAttribute('data-vgtk-inactive',!reveal);super.setProperty('child-revealed',reveal);};
		// Transition endpoint behavior only. Exact GTK animation curves and
		// intermediate allocations are not implemented.
		if(reveal)child.element.removeAttribute('data-vgtk-inactive');
		if(reveal&&animate&&duration>0&&this.getProperty('transition-type')!=='none')this.timer=setTimeout(finish,duration);else finish();
	}
	override dispose():void{clearTimeout(this.timer);super.dispose();}
}
export class GtkInfoBar extends GtkBox{
	private content:GtkBox;
	private actions:GtkBox;
	private closeButton:GtkButton;
	constructor(properties:WidgetProperties={}){
		super({orientation:'horizontal',spacing:6,'message-type':'info','show-close-button':false,revealed:true,...properties});
		this.element.classList.add('g-infobar');
		this.content=new GtkBox({orientation:'horizontal',visible:true,spacing:6});this.actions=new GtkBox({orientation:'horizontal',visible:true,spacing:6});
		this.closeButton=new GtkButton({label:'\u00d7',visible:!!this.getProperty('show-close-button')});
		this.closeButton.connect('clicked',()=>{this.emit('close');this.response(-7);});
		this.packStart(this.content,true,true);this.packEnd(this.closeButton);this.packEnd(this.actions);
		this.sync();
	}
	getContentArea():GtkBox{return this.content;}
	getActionArea():GtkBox{return this.actions;}
	addButton(label:string,responseId:number):GtkButton{const button=new GtkButton({label,visible:true});this.addActionWidget(button,responseId);return button;}
	addActionWidget(widget:GtkWidget,responseId:number):void{this.actions.add(widget);widget.connect('clicked',()=>this.response(responseId));}
	response(responseId:number):void{this.emit('response',responseId);}
	setMessageType(type:string):void{this.setProperty('message-type',type);}
	setRevealed(reveal:boolean):void{this.setProperty('revealed',reveal);}
	protected override propertyChanged(name:string,value:unknown):void{super.propertyChanged(name,value);if(this.closeButton&&['message-type','show-close-button','revealed'].includes(name))this.sync();}
	private sync():void{
		for(const cls of ['info','warning','question','error','other'])this.element.classList.toggle(cls,cls===this.getProperty('message-type'));
		this.closeButton.setVisible(!!this.getProperty('show-close-button'));
		this.element.toggleAttribute('data-vgtk-inactive',!this.getProperty('revealed'));
	}
}
export class GtkListBoxRow extends GtkBin{
	constructor(properties:WidgetProperties={}){super({selectable:true,activatable:true,...properties},'row');this.element.tabIndex=0;this.element.setAttribute('role','option');}
	getIndex():number{return this.parent instanceof GtkListBox?this.parent.getChildren().indexOf(this):-1;}
	isSelected():boolean{return this.parent instanceof GtkListBox&&this.parent.getSelectedRows().includes(this);}
}
export class GtkListBox extends GtkContainer{
	private selected=new Set<GtkListBoxRow>();
	private placeholder?:GtkWidget;
	private rowSignals=new Map<GtkWidget,number>();
	private filter?:(row:GtkListBoxRow)=>boolean;
	constructor(properties:WidgetProperties={}){super({'selection-mode':'single','activate-on-single-click':true,...properties},'list');this.element.setAttribute('role','listbox');Object.assign(this.element.style,{display:'flex',flexDirection:'column'});}
	override add(child:GtkWidget):void{this.insert(child,-1);}
	insert(child:GtkWidget,index:number):void{
		const row=child instanceof GtkListBoxRow?child:new GtkListBoxRow({visible:true});
		if(row!==child)row.add(child);
		super.add(row);
		this.rowSignals.set(row,row.connect('notify::visible',()=>this.updatePlaceholder()));
		if(index>=0&&index<this.children.length-1){this.children.pop();this.children.splice(index,0,row);this.element.insertBefore(row.element,this.element.children[index]);}
		row.element.addEventListener('click',event=>{if(row.getProperty('selectable')){if(this.getProperty('selection-mode')==='multiple'&&(event.ctrlKey||event.metaKey)&&row.isSelected())this.unselectRow(row);else this.selectRow(row);}if(row.getProperty('activatable')&&this.getProperty('activate-on-single-click'))this.emit('row-activated',row);});
		row.element.addEventListener('dblclick',()=>{if(row.getProperty('activatable')&&!this.getProperty('activate-on-single-click'))this.emit('row-activated',row);});
		row.element.addEventListener('keydown',event=>{if(event.key==='Enter'&&row.getProperty('activatable'))this.emit('row-activated',row);});
		this.invalidateFilter();
	}
	getRowAtIndex(index:number):GtkListBoxRow|undefined{return this.children[index] as GtkListBoxRow|undefined;}
	getSelectedRows():GtkListBoxRow[]{return this.children.filter(row=>this.selected.has(row as GtkListBoxRow)) as GtkListBoxRow[];}
	getSelectedRow():GtkListBoxRow|undefined{return this.getSelectedRows()[0];}
	selectRow(row?:GtkListBoxRow|null):void{
		const mode=this.getProperty<string>('selection-mode');if(mode==='none')return;
		if(row&&!this.children.includes(row)||row&&!row.getProperty('selectable'))return;
		const old=[...this.selected];if(mode!=='multiple'||!row)this.selected.clear();
		if(row)this.selected.add(row);
		this.updateSelection(old,row??undefined);
	}
	unselectRow(row:GtkListBoxRow):void{const old=[...this.selected];this.selected.delete(row);this.updateSelection(old);}
	unselectAll():void{const old=[...this.selected];this.selected.clear();this.updateSelection(old);}
	selectAll():void{if(this.getProperty('selection-mode')!=='multiple')return;const old=[...this.selected];for(const row of this.children as GtkListBoxRow[])if(row.getProperty('selectable'))this.selected.add(row);this.updateSelection(old);}
	private updateSelection(old:GtkListBoxRow[],row?:GtkListBoxRow):void{
		for(const child of this.children){child.element.classList.toggle('selected',this.selected.has(child as GtkListBoxRow));child.element.setAttribute('aria-selected',String(this.selected.has(child as GtkListBoxRow)));}
		if(old.length!==this.selected.size||old.some(r=>!this.selected.has(r))){this.emit('row-selected',row??null);this.emit('selected-rows-changed');}
	}
	setFilterFunc(filter?:(row:GtkListBoxRow)=>boolean):void{this.filter=filter;this.invalidateFilter();}
	invalidateFilter():void{for(const row of this.children as GtkListBoxRow[])row.element.toggleAttribute('data-vgtk-inactive',this.filter?!this.filter(row):false);this.updatePlaceholder();}
	setPlaceholder(widget?:GtkWidget|null):void{if(widget===this.placeholder)return;if(widget?.parent)throw Error('Widget already has a parent');if(this.placeholder){this.placeholder.parent=undefined;this.placeholder.element.remove();}this.placeholder=widget??undefined;if(widget){widget.parent=this;widget.element.style.flex='1 0 auto';widget.element.style.alignSelf='stretch';this.element.append(widget.element);}this.updatePlaceholder();}
	getPlaceholder():GtkWidget|undefined{return this.placeholder;}
	private updatePlaceholder():void{this.placeholder?.element.toggleAttribute('data-vgtk-inactive',this.children.some(row=>row.getProperty('visible')&&!row.element.hasAttribute('data-vgtk-inactive')));this.queueResize();}
	override showAll():void{super.showAll();this.placeholder?.showAll();this.updatePlaceholder();}
	override destroy():void{this.placeholder?.destroy();super.destroy();}
	override remove(child:GtkWidget):void{if(child===this.placeholder){this.setPlaceholder(undefined);return;}if(child instanceof GtkListBoxRow)this.unselectRow(child);const signal=this.rowSignals.get(child);if(signal!==undefined)child.disconnect(signal);this.rowSignals.delete(child);super.remove(child);this.updatePlaceholder();}
	protected override propertyChanged(name:string,value:unknown):void{super.propertyChanged(name,value);if(name==='selection-mode'&&value!=='multiple'&&this.selected){if(value==='none')this.unselectAll();else this.selectRow(this.getSelectedRow());}}
}
export class GtkExpander extends GtkBin{
	private header:HTMLButtonElement;
	private area:HTMLElement;
	constructor(properties:WidgetProperties={}){
		super({label:'',expanded:false,...properties},'expander');
		Object.assign(this.element.style,{display:'flex',flexDirection:'column',alignItems:'stretch',gap:'4px'});
		this.header=document.createElement('button');this.header.type='button';this.header.className='g-title';
		Object.assign(this.header.style,{display:'inline-flex',alignItems:'center',alignSelf:'flex-start',gap:'4px',border:'0',background:'none',padding:'0',margin:'0',boxShadow:'none',textAlign:'left',color:'inherit',font:'inherit',cursor:'default'});
		this.header.onclick=()=>this.setExpanded(!this.getExpanded());
		this.area=document.createElement('div');this.area.className='g-content';this.element.append(this.header,this.area);this.sync();
	}
	protected override childHost():HTMLElement{return this.area;}
	setExpanded(expanded:boolean):void{this.setProperty('expanded',expanded);}
	getExpanded():boolean{return this.getProperty('expanded');}
	setLabel(label:string):void{this.setProperty('label',label);}
	protected override propertyChanged(name:string,value:unknown):void{super.propertyChanged(name,value);if(this.header&&['label','expanded'].includes(name))this.sync();}
	private sync():void{const expanded=this.getExpanded();this.header.textContent=(expanded?'\u25be ':'\u25b8 ')+this.getProperty<string>('label');this.header.setAttribute('aria-expanded',String(expanded));this.area.hidden=!expanded;}
}
