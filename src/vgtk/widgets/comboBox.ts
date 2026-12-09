// GTK 3.24.53 gtk/gtkcombobox.c and gtk/gtktreemenu.c (f90db028), LGPL-2.1-or-later:
// a GtkComboBox over a GtkTreeModel (GtkListStore or GtkTreeStore) with one
// GtkCellRendererText bound to text-column, in menu mode (appears-as-list is
// FALSE in the themes vibeOS ships, wrap-width 0). The popup is a GtkMenu
// built as GtkTreeMenu builds it: one item per row, a submenu for a row with
// children (only leaves activate), a separator item where the row separator
// function says so.
//
// Skipped:
// - list mode (the GtkTreeView popup of appears-as-list themes) and
//   wrap-width grid menus: no shipped theme or caller uses them.
// - has-entry combos (GtkComboBox with a GtkEntry child): no caller.
// - GtkCellLayout with arbitrary renderers: a single text renderer, which
//   is what gtk_combo_box_text_new packs and what the callers set.
// - tearoff items (deprecated) and the add-tearoffs property.
import {GtkWidget,type WidgetProperties} from './widget';
import {GtkMenu,GtkMenuItem,GtkSeparatorMenuItem} from './menu';
import type {GtkTreeStore,TreeIter,TreePath} from './treeStore';
import {paintPangoText,clearPangoText} from '../theme/paintText';
import {paintPixbuf,clearPixbuf} from '../theme/pixbufPaint';

export type RowSeparatorFunc=(model:GtkTreeStore,iter:TreeIter)=>boolean;

// gtk_tree_model_foreach order: depth first, parents before children
function* foreachRow(model:GtkTreeStore,parent?:TreeIter):Generator<TreeIter>{
	for(const iter of model.getRows(parent)){yield iter;yield* foreachRow(model,iter);}
}
const samePath=(a:TreePath,b:TreePath)=>a.length===b.length&&a.every((v,i)=>v===b[i]);

export class GtkComboBox extends GtkWidget {
	private model:GtkTreeStore|null=null;
	private modelHandlers:number[]=[];
	private activeRow:TreeIter|null=null;
	// priv->active: an index set before a model exists
	private pendingActive=-1;
	private rowSeparatorFunc:RowSeparatorFunc|null=null;
	private popupMenu?:GtkMenu;
	private readonly button:HTMLButtonElement;
	private readonly cell:HTMLElement;
	private readonly arrow:HTMLElement;
	private readonly cellResize:ResizeObserver;
	constructor(properties:WidgetProperties={}){
		const {model,...rest}=properties as WidgetProperties&{model?:GtkTreeStore|null};
		super({'text-column':-1,'id-column':-1,'button-sensitivity':'auto',...rest},'combobox');
		const doc=this.element.ownerDocument;
		this.element.style.maxWidth='100%';
		this.element.style.boxSizing='border-box';
		if(this.getProperty<number>('width-request')<0)this.element.style.minWidth='0';
		this.button=doc.createElement('button');this.button.type='button';this.button.className='g-button combo';
		this.button.setAttribute('aria-haspopup','menu');this.button.setAttribute('aria-expanded','false');
		Object.assign(this.button.style,{position:'relative',display:'flex',alignItems:'center',flex:'1 1 auto',minWidth:'0',maxWidth:'100%',overflow:'hidden',boxSizing:'border-box'});
		const box=doc.createElement('span');box.className='g-box horizontal linked';Object.assign(box.style,{display:'flex',minWidth:'0',maxWidth:'100%',width:'100%',overflow:'hidden',boxSizing:'border-box'});
		const inner=doc.createElement('span');inner.className='g-box horizontal';Object.assign(inner.style,{display:'flex',flex:'1 1 auto',minWidth:'0',maxWidth:'100%',overflow:'hidden',alignItems:'stretch',alignSelf:'stretch',gap:'0px'});
		this.cell=doc.createElement('span');this.cell.className='g-cellview';Object.assign(this.cell.style,{display:'grid',gridTemplateColumns:'minmax(0, 1fr)',alignContent:'start',flex:'1 1 auto',minWidth:'0',maxWidth:'100%',overflow:'hidden',textAlign:'start'});
		this.arrow=doc.createElement('span');this.arrow.className='g-arrow vgtk-sort-arrow';this.arrow.dataset.iconName='pan-down-symbolic';Object.assign(this.arrow.style,{display:'block',width:'16px',height:'16px',flex:'0 0 auto',alignSelf:'start',position:'relative'});
		paintPixbuf(this.arrow,'entry-icon');
		this.cellResize=new ResizeObserver(()=>this.alignCells());
		this.cellResize.observe(this.cell);this.cellResize.observe(this.arrow);
		inner.append(this.cell,this.arrow);this.button.append(inner);box.append(this.button);this.element.append(box);
		this.listen('click',()=>this.popup(),this.button);
		this.listen('keydown',event=>this.keyPress(event as KeyboardEvent),this.button);
		this.listen('wheel',event=>{const e=event as WheelEvent;if(!e.deltaY)return;e.preventDefault();this.moveActive(e.deltaY<0?'step-up':'step-down');},this.button);
		if(model)this.setModel(model);
		this.sync();
	}
	// gtk_combo_box_set_model
	setModel(model:GtkTreeStore|null):void{
		if(model===this.model)return;
		this.unsetModel();
		if(model){
			this.model=model;
			this.modelHandlers=[
				model.connect('row-inserted',()=>this.modelChanged()),
				model.connect('row-deleted',()=>this.rowDeleted()),
				model.connect('rows-reordered',()=>this.modelChanged()),
				model.connect('row-changed',()=>this.modelChanged()),
			];
			if(this.pendingActive!==-1){this.setActive(this.pendingActive);this.pendingActive=-1;}
		}
		this.sync();
		this.notify('model');
	}
	getModel():GtkTreeStore|null{return this.model;}
	// gtk_combo_box_unset_model
	private unsetModel():void{
		if(this.model)for(const id of this.modelHandlers)this.model.disconnect(id);
		this.modelHandlers=[];this.model=null;this.activeRow=null;
		this.popupMenu?.destroy();this.popupMenu=undefined;
	}
	private modelChanged():void{this.popupMenu?.popdown();this.popupMenu?.destroy();this.popupMenu=undefined;this.sync();}
	// gtk_combo_box_model_row_deleted: the active row reference went invalid
	private rowDeleted():void{
		const lost=this.activeRow!==null&&!this.model?.has(this.activeRow);
		if(lost)this.activeRow=null;
		this.modelChanged();
		if(lost)this.emit('changed');
	}
	setRowSeparatorFunc(func:RowSeparatorFunc|null):void{this.rowSeparatorFunc=func;this.modelChanged();}
	getRowSeparatorFunc():RowSeparatorFunc|null{return this.rowSeparatorFunc;}
	private isSeparator(iter:TreeIter):boolean{return !!this.rowSeparatorFunc&&!!this.model&&this.rowSeparatorFunc(this.model,iter);}
	private rowText(iter:TreeIter):string{
		const column=this.getProperty<number>('text-column');
		if(!this.model||column<0)return '';
		const value=this.model.get(iter,column);
		return value==null?'':String(value);
	}
	// gtk_combo_box_get_active_iter
	getActiveIter():TreeIter|null{return this.activeRow&&this.model?.has(this.activeRow)?this.activeRow:null;}
	// gtk_combo_box_set_active_iter
	setActiveIter(iter:TreeIter|null):void{this.setActiveInternal(iter&&this.model?this.model.getPath(iter):null);}
	// gtk_combo_box_get_active: the top level index of the active row
	getActive():number{const iter=this.getActiveIter();return iter&&this.model?this.model.getPath(iter)[0]:-1;}
	// gtk_combo_box_set_active
	setActive(index:number):void{
		if(index<-1)return;
		if(!this.model){this.pendingActive=index;return;}
		this.setActiveInternal(index===-1?null:[index]);
	}
	// gtk_combo_box_set_active_internal
	private setActiveInternal(path:TreePath|null):void{
		const current=this.getActiveIter();
		if(path&&current&&this.model&&samePath(path,this.model.getPath(current)))return;
		const iter=path&&this.model?this.model.getIter(path)??null:null;
		this.activeRow=iter;
		// unsetting an already unset row emits nothing
		if(!path&&!current){this.sync();return;}
		this.sync();
		this.emit('changed');
		this.notify('active');
		if(this.getProperty<number>('id-column')>=0)this.notify('active-id');
	}
	// gtk_combo_box_get_active_id: NULL unless id-column is a string column
	getActiveId():string|null{
		const column=this.getProperty<number>('id-column'),iter=this.getActiveIter();
		if(column<0||!this.model||!this.idColumnIsString(column)||!iter)return null;
		const id=this.model.get(iter,column);
		return id==null?null:String(id);
	}
	// gtk_combo_box_set_active_id: top level rows only (gtk_tree_model_iter_next)
	setActiveId(id:string|null):boolean{
		if(id===null){this.setActive(-1);return true;}
		const column=this.getProperty<number>('id-column');
		if(column<0||!this.model||!this.idColumnIsString(column))return false;
		let match=false;
		for(const iter of this.model.getRows()){
			const value=this.model.get(iter,column);
			if(value!=null&&String(value)===id){match=true;this.setActiveIter(iter);break;}
		}
		this.notify('active-id');
		return match;
	}
	private idColumnIsString(column:number):boolean{
		const type=this.model?.columnTypes[column];
		return type===undefined||/^(string|gchararray|G_TYPE_STRING)$/i.test(type);
	}
	// gtk_combo_box_real_move_active over gtk_tree_model_foreach, skipping
	// separator rows (tree_column_row_is_sensitive)
	moveActive(scroll:'step-up'|'step-down'|'page-up'|'page-down'|'start'|'end'):void{
		if(!this.model)return;
		const rows=[...foreachRow(this.model)],usable=rows.filter(r=>!this.isSeparator(r));
		const active=this.getActiveIter();
		let next:TreeIter|undefined;
		if(active&&scroll==='step-up'){const i=rows.indexOf(active);next=rows.slice(0,i).filter(r=>!this.isSeparator(r)).at(-1);}
		else if(active&&scroll==='step-down'){const i=rows.indexOf(active);next=rows.slice(i+1).find(r=>!this.isSeparator(r));}
		else if(scroll==='step-up'||scroll==='page-down'||scroll==='end')next=usable.at(-1);
		else next=usable[0];
		if(next&&next!==active)this.setActiveIter(next);
	}
	// the move-active and popup key bindings of gtk_combo_box_class_init
	private keyPress(e:KeyboardEvent):void{
		const map:Record<string,'step-up'|'step-down'|'page-up'|'page-down'|'start'|'end'>={ArrowUp:'step-up',ArrowDown:'step-down',PageUp:'page-up',PageDown:'page-down',Home:'start',End:'end'};
		if(e.altKey&&e.key==='ArrowDown'){e.preventDefault();this.popup();return;}
		if(e.altKey&&e.key==='ArrowUp'){e.preventDefault();this.popdown();return;}
		if(e.ctrlKey||e.altKey||e.metaKey||!map[e.key])return;
		e.preventDefault();this.moveActive(map[e.key]);
	}
	// gtk_tree_menu_create_item and gtk_tree_menu_create_submenu
	private buildMenu(parent?:TreeIter):GtkMenu{
		const menu=new GtkMenu({'reserve-toggle-size':false});
		for(const iter of this.model!.getRows(parent)){
			if(this.isSeparator(iter)){menu.append(new GtkSeparatorMenuItem({visible:true}));continue;}
			const item=new GtkMenuItem({label:this.rowText(iter),visible:true});
			if(this.model!.getRows(iter).length)item.setSubmenu(this.buildMenu(iter));
			// item_activated_cb: only leaves activate (gtk_combo_box_menu_activate)
			else item.connect('activate',()=>{this.setActiveIter(iter);this.popdown();});
			menu.append(item);
		}
		return menu;
	}
	// gtk_combo_box_popup (menu mode)
	popup():void{
		if(!this.getProperty('sensitive')||!this.model||!this.model.getRows().length)return;
		if(this.popupMenu?.getProperty('visible')){this.popupMenu.popdown();return;}
		this.popupMenu?.destroy();
		const menu=this.buildMenu();this.popupMenu=menu;
		menu.connect('deactivate',()=>{this.button.setAttribute('aria-expanded','false');this.notify('popup-shown');});
		menu.element.style.minWidth=this.element.getBoundingClientRect().width+'px';
		this.button.setAttribute('aria-expanded','true');
		menu.popupAtWidget(this);
		// gtk_menu_set_active on the top level index of the active row
		const active=this.getActive(),item=active>=0?menu.getChildren()[active]:undefined;
		if(item?.getProperty('sensitive'))item.grabFocus();
		this.notify('popup-shown');
	}
	popdown():void{this.popupMenu?.popdown();}
	getPopupMenu():GtkMenu|undefined{return this.popupMenu;}
	// gtk_combo_box_update_sensitivity with GTK_SENSITIVITY_AUTO and the
	// fit-model GtkCellView: one label per row, all rows sized, only the
	// active one visible
	private sync():void{
		for(const label of this.cell.children){this.cellResize.unobserve(label);clearPangoText(label as HTMLElement);}
		this.cell.replaceChildren();
		const active=this.getActiveIter(),doc=this.element.ownerDocument;
		if(this.model)for(const iter of foreachRow(this.model)){
			if(this.isSeparator(iter))continue;
			const label=doc.createElement('span');label.className='g-label';label.textContent=this.rowText(iter);
			Object.assign(label.style,{gridArea:'1 / 1',whiteSpace:'nowrap',visibility:iter===active?'':'hidden',boxSizing:'border-box',padding:'2px',position:'relative',minWidth:'0',maxWidth:'100%',overflow:'hidden',textOverflow:'ellipsis'});
			this.cell.append(label);
			paintPangoText(label,{singleParagraph:true,ellipsize:3,naturalHeight:true,xalign:0,yalign:0.5});this.cellResize.observe(label);
		}
		const mode=this.getProperty<string>('button-sensitivity');
		const sensitive=mode==='on'||mode!=='off'&&!!this.model&&this.model.getRows().length>0;
		this.button.disabled=!this.getProperty('sensitive')||!sensitive;
		this.button.setAttribute('aria-label',active?this.rowText(active):'');
		this.alignCells();this.queueResize();
	}
	private alignCells():void{
		if(!this.cell.getClientRects().length)return;
		const height=this.cell.getBoundingClientRect().height;
		for(const node of [...this.cell.children,this.arrow] as HTMLElement[]){
			const offset=Math.max(0,Math.trunc((height-node.getBoundingClientRect().height)/2))+'px';
			if(node.style.top!==offset)node.style.top=offset;
		}
	}
	protected override propertyChanged(name:string,value:unknown):void{
		super.propertyChanged(name,value);
		if(name==='sensitive'||name==='text-column'||name==='button-sensitivity')this.sync();
	}
	override getProperty<T=unknown>(name:string):T{
		if(name==='active')return this.getActive() as T;
		if(name==='active-id')return this.getActiveId() as T;
		if(name==='model')return this.model as T;
		if(name==='popup-shown')return (this.popupMenu?.getProperty('visible')??false) as T;
		return super.getProperty<T>(name);
	}
	override setProperty(name:string,value:unknown):void{
		if(name==='active'){this.setActive(Number(value));return;}
		if(name==='active-id'){this.setActiveId(value==null?null:String(value));return;}
		if(name==='model'){this.setModel((value as GtkTreeStore|null)??null);return;}
		super.setProperty(name,value);
	}
	override grabFocus():void{this.button.focus({preventScroll:true});}
	override destroy():void{
		this.cellResize.disconnect();clearPixbuf(this.arrow);
		for(const label of this.cell.children)clearPangoText(label as HTMLElement);
		this.popupMenu?.popdown();this.popupMenu?.destroy();this.unsetModel();super.destroy();
	}
}
