// xfce4-settings/common/resources/mouse-dialog.glade, aacc6077e924fc.
// Behavior and cursor theme controls. The Devices page must be populated by
// a real device provider; no fabricated pointer, touchscreen or tablet.
import {GtkBox,GtkCheckButton,GtkDialog,GtkFrame,GtkGrid,GtkLabel,GtkNotebook,GtkScale,GtkListStore,GtkTreeView,GtkTreeViewColumn,GtkScrolledWindow,GtkMessageDialog,type ViewContext,type ViewProgram} from '../../../vgtk';
import {bindings,mouseSettingsFormatValuePx,mouseSettingsFormatValueMs,type BindingPath,type CursorTheme} from './main';
export function createMouseView(context:ViewContext):ViewProgram{
	const dialog=new GtkDialog({title:'Mouse and Touchpad',visible:true,decorated:false});
	dialog.addCssClass('xfce4-mouse-dialog');
	Object.assign(dialog.element.style,{width:'100%',height:'100%',minWidth:'0',minHeight:'0'});
	const css=dialog.element.ownerDocument.createElement('style');
	css.textContent='.xfce4-mouse-dialog .dialog-action-area{padding:6px 12px 12px 12px !important;gap:8px;box-sizing:border-box}'
		+'.xfce4-mouse-dialog .dialog-action-area>button{min-width:72px;flex:0 0 auto}'
		+'.xfce4-mouse-dialog .g-grid{min-width:0;max-width:100%}';
	dialog.element.append(css);
	const contentArea=dialog.getContentArea();
	Object.assign(contentArea.element.style,{minWidth:'0',minHeight:'0'});
	const notebook=new GtkNotebook({visible:true,'margin-start':6,'margin-end':6,'margin-top':6,'margin-bottom':6});
	Object.assign(notebook.element.style,{minWidth:'0',minHeight:'0'});
	contentArea.packStart(notebook,true,true);dialog.addButton('Help',-11);dialog.addButton('Close',-7);
	dialog.connect('response',(_,r)=>r===-11?context.send('help'):context.requestClose());
	let applying=false;
	const apply=new Map<BindingPath,(value:number|boolean)=>void>();
	const set=(path:BindingPath,value:number|boolean)=>{if(!applying)context.send('set-binding',{path,value});};
	const page=()=>{const b=new GtkBox({orientation:'vertical',spacing:12,visible:true,'margin-start':12,'margin-end':12,'margin-top':12,'margin-bottom':12});Object.assign(b.element.style,{minWidth:'0',minHeight:'0',overflowY:'auto',overflowX:'hidden'});return b;};
	const devices=page();notebook.appendPage(devices,'Devices');
	devices.packStart(new GtkLabel({label:'Pointer device controls are unavailable without a device provider.',wrap:true,visible:true}),false,true);
	const behavior=page();notebook.appendPage(behavior,'Behavior');
	function section(parent:GtkBox,title:string){
		const lbl=new GtkLabel({label:title,visible:true,xalign:0});lbl.element.style.fontWeight='700';
		const frame=new GtkFrame({'label-widget':lbl,'shadow-type':'none',visible:true}),grid=new GtkGrid({visible:true,'margin-start':12,'margin-top':6,'row-spacing':6,'column-spacing':12});
		frame.add(grid);parent.packStart(frame,false,true);return grid;
	}
	function scale(grid:GtkGrid,path:BindingPath,row:number,label:string,min:number,max:number,format:(v:number)=>string){
		grid.attach(new GtkLabel({label,visible:true,xalign:0}),0,row);
		const control=new GtkScale({min,max,step:1,value:bindings[path].fallback,digits:0,hexpand:true,visible:true});
		control.connect('format-value',(_,value)=>format(Number(value)));control.refreshValue();
		control.connect('value-changed',()=>set(path,control.getValue()));grid.attach(control,1,row);apply.set(path,v=>control.setValue(Number(v)));
	}
	scale(section(behavior,'Drag and Drop'),'/Net/DndDragThreshold',0,'Threshold:',1,50,mouseSettingsFormatValuePx);
	const click=section(behavior,'Double Click');
	scale(click,'/Net/DoubleClickTime',0,'Time:',100,2000,mouseSettingsFormatValueMs);
	scale(click,'/Net/DoubleClickDistance',1,'Distance:',0,20,mouseSettingsFormatValuePx);
	const paste=new GtkCheckButton({label:'Paste selection on middle click',visible:true,active:true});
	section(behavior,'Paste').attach(paste,0,0);paste.connect('toggled',()=>set('/Gtk/EnablePrimaryPaste',paste.getActive()));apply.set('/Gtk/EnablePrimaryPaste',v=>paste.setActive(v===true));
	const theme=page();notebook.appendPage(theme,'Theme');
	const model=new GtkListStore(['string','string','string']),tree=new GtkTreeView({model,visible:true,'headers-visible':false,'tooltip-column':2});
	tree.appendColumn(new GtkTreeViewColumn({textColumn:1,expand:true}));const scroll=new GtkScrolledWindow({visible:true});Object.assign(scroll.element.style,{minHeight:'120px',minWidth:'0'});scroll.add(tree);theme.packStart(scroll,true,true);
	tree.connect('selection-changed',()=>{if(applying)return;const p=tree.getSelectedPaths()[0],iter=p&&model.getIter(p);if(iter)context.send('set-theme',model.get<string>(iter,0));});
	scale(section(theme,'Size'),'/Gtk/CursorThemeSize',0,'Cursor size:',16,72,mouseSettingsFormatValuePx);
	const preview=new GtkLabel({label:'Cursor previews require Xcursor decoding.',visible:true,wrap:true});section(theme,'Preview').attach(preview,0,0);
	context.root.append(dialog.element);dialog.show();context.send('ready');
	return {receive({type,payload}){
		applying=true;try{
			if(type==='property'){const {path,value}=payload as {path:BindingPath;value:number|boolean};apply.get(path)?.(value);}
			else if(type==='themes'){const {themes,selected}=payload as unknown as {themes:CursorTheme[];selected:string};tree.unselectAll();model.clear();for(const t of themes){const i=model.append([t.id,t.name,t.comment]);if(t.id===selected)tree.selectPath(model.getPath(i));}}
			else if(type==='error'){const error=new GtkMessageDialog({message:String(payload),'message-type':'error',buttons:'close',visible:true});const release=context.mountTransient?.(error);if(!release)context.root.append(error.element);error.connect('response',()=>{release?.();error.destroy();});error.show();}
		}finally{applying=false;}
	},dispose(){dialog.destroy();model.dispose();}};
}
