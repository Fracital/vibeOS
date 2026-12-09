// xfce4-settings/xfce4-settings-editor/xfce-settings-editor-box.c
// and xfce-settings-prop-dialog.c, aacc6077e924fc0947b906b5a45e1d86526bb6a1.
// Copyright (c) 2012 Nick Schermer. GPL-2.0-only.
// vgtk view. Inline mixed GtkCellRenderer text/toggle parity, exact GValue
// string transforms and the native GTK numeric spin controls remain pending.
import { GtkBox,GtkButton,GtkCheckButton,GtkComboBoxText,GtkDialog,GtkEntry,GtkGrid,GtkLabel,GtkListStore,GtkMenu,GtkMenuItem,GtkSeparator,GtkMessageDialog,GtkPaned,GtkScrolledWindow,GtkSearchEntry,GtkTextBuffer,GtkTextView,GtkTreeStore,GtkTreeView,GtkTreeViewColumn,GtkCellRendererToggle,type TreeIter,type ViewContext,type ViewProgram } from '../../../vgtk';
import { propertyValidationError,propertyValue,valueTypes,type PropertyType } from './xfce-settings-prop-dialog';
type Row={name:string;path:string;locked:boolean;type:string;signature?:PropertyType|string;value?:unknown;text:string;children:Row[]};
export function createEditorView(context:ViewContext):ViewProgram{
	const dialog=new GtkDialog({title:'Settings Editor',visible:true,decorated:false});
	dialog.addCssClass('xfce4-editor-dialog');
	Object.assign(dialog.element.style,{width:'100%',height:'100%',minWidth:'0',minHeight:'0'});
	const css=dialog.element.ownerDocument.createElement('style');
	css.textContent='.xfce4-editor-dialog .dialog-action-area{padding:6px 12px 12px 12px !important;gap:8px;box-sizing:border-box}'
		+'.xfce4-editor-dialog .dialog-action-area>button{min-width:72px;flex:0 0 auto}';
	dialog.element.append(css);
	dialog.addButton('Help',-11);dialog.addButton('Close',-5);
	dialog.connect('response',(_,r)=>r===-11?context.send('help'):context.requestClose());
	const contentArea=dialog.getContentArea();
	Object.assign(contentArea.element.style,{minWidth:'0',minHeight:'0'});
	const paned=new GtkPaned({position:180,visible:true,'margin-start':6,'margin-end':6,'margin-top':6,'margin-bottom':6});
	Object.assign(paned.element.style,{minWidth:'0',minHeight:'0'});
	contentArea.packStart(paned,true,true);
	let applying=false;
	paned.connect('notify::position',()=>{if(!applying)context.send('paned',paned.getProperty<number>('position'));});
	const channels=new GtkListStore(['string']);
	const channelView=new GtkTreeView({model:channels,visible:true});
	channelView.appendColumn(new GtkTreeViewColumn({title:'Channel',textColumn:0,expand:true}));
	const left=new GtkScrolledWindow({visible:true});Object.assign(left.element.style,{minWidth:'0',minHeight:'0'});left.add(channelView);paned.pack1(left);
	const right=new GtkBox({orientation:'vertical',spacing:6,visible:true});Object.assign(right.element.style,{minWidth:'0',minHeight:'0'});paned.pack2(right);
	const search=new GtkSearchEntry({visible:true,'placeholder-text':'Search'});right.packStart(search,false,true);
	search.connect('changed',()=>context.send('search',search.getText()));
	const model=new GtkTreeStore(['string','string','boolean','string','string','boolean']);
	const properties=new GtkTreeView({model,visible:true,'selection-mode':'single'});
	const nameCol=new GtkTreeViewColumn({title:'Property',textColumn:0,expand:true});
	const typeCol=new GtkTreeViewColumn({title:'Type',textColumn:1});
	const lockCol=new GtkTreeViewColumn({title:'Locked',textColumn:-1,toggleColumn:2,toggleRenderer:new GtkCellRendererToggle({activatable:false})});
	const valueCol=new GtkTreeViewColumn({title:'Value',textColumn:3,expand:true,editableColumn:5});
	for(const column of [nameCol,typeCol,lockCol,valueCol])properties.appendColumn(column);
	const scroll=new GtkScrolledWindow({visible:true});Object.assign(scroll.element.style,{minWidth:'0',minHeight:'0'});scroll.add(properties);right.packStart(scroll,true,true);
	const buttons=new GtkBox({orientation:'horizontal',spacing:6,visible:true});Object.assign(buttons.element.style,{flexWrap:'wrap',rowGap:'6px'});right.packStart(buttons,false,true);
	const add=new GtkButton({label:'Add',visible:true,sensitive:false}),edit=new GtkButton({label:'Edit',visible:true,sensitive:false}),reset=new GtkButton({label:'Reset',visible:true,sensitive:false});
	for(const b of [add,edit,reset]){Object.assign(b.element.style,{minWidth:'68px',flex:'0 0 auto'});buttons.packStart(b,false,false);}
	let channelName:string|undefined,locked=true;
	const rows=new Map<string,Row>();
	function selectedChannel():string|undefined{const path=channelView.getSelectedPaths()[0],iter=path&&channels.getIter(path);return iter?channels.get<string>(iter,0):undefined;}
	function selected():Row|undefined{const path=properties.getSelectedPaths()[0],iter=path&&model.getIter(path);return iter?rows.get(model.get<string>(iter,4)):undefined;}
	function sensitivity(){const r=selected();add.setSensitive(!!channelName&&!locked);edit.setSensitive(!!r&&!locked&&!r.locked&&r.type!=='Array');reset.setSensitive(!!r?.signature&&!locked&&!r.locked);}
	channelView.connect('selection-changed',()=>{const name=selectedChannel();if(!applying&&name){channelName=name;context.send('select-channel',name);}});
	properties.connect('selection-changed',sensitivity);
	const childReleases=new Set<()=>void>();
	function mount(child:GtkDialog):()=>void{
		const off=context.mountTransient?.(child);if(!off)context.root.append(child.element);
		let closed=false;const release=()=>{if(closed)return;closed=true;childReleases.delete(release);off?.();child.destroy();};childReleases.add(release);child.present();return release;
	}
	function message(text:string,secondary:string,confirm?:(yes:boolean)=>void){
		const msg=new GtkMessageDialog({text,'secondary-text':secondary,buttons:confirm?'yes-no':'close',modal:true,visible:true});let release=()=>{};
		msg.connect('response',(_,r)=>{release();confirm?.(r===-8);});release=mount(msg);
	}
	function propertyDialog(row?:Row){
		const child=new GtkDialog({title:row?'Edit Property':'New Property',modal:true,visible:true,'default-width':340,'default-height':190});
		child.getActionArea().element.style.padding='6px 12px 12px 12px';
		child.addButton('Cancel',-6);const save=child.addButton('Save',-5);child.setDefaultResponse(-5);
		const grid=new GtkGrid({visible:true,'column-spacing':12,'row-spacing':6,'margin-start':6,'margin-end':6,'margin-top':6,'margin-bottom':6});child.getContentArea().add(grid);
		const name=new GtkEntry({visible:true,text:row?.path??(selected()?.path?selected()!.path+'/':'/'),editable:!row?.signature,hexpand:true});
		grid.attach(new GtkLabel({label:'Property:',xalign:0,visible:true}),0,0);grid.attach(name,1,0);
		const types=new GtkComboBoxText({visible:true});
		for(const type of valueTypes)types.append(type.signature,type.label);
		grid.attach(new GtkLabel({label:'Type:',xalign:0,visible:true}),0,1);grid.attach(types,1,1);
		const value=new GtkEntry({visible:true,hexpand:true}),bool=new GtkCheckButton({label:'FALSE',visible:false});
		grid.attach(new GtkLabel({label:'Value:',xalign:0,visible:true}),0,2);grid.attach(value,1,2);grid.attach(bool,1,2);
		function signature(){return (types.getProperty<string>('active-id')??'') as PropertyType;}
		function validate(){let valid=!propertyValidationError(name.getText());try{valid=valid&&!!propertyValue(signature(),signature()==='b'?bool.getActive():value.getText());}catch{valid=false;}save.setSensitive(valid);}
		function typeChanged(){const t=signature();value.setVisible(t!==''&&t!=='b');bool.setVisible(t==='b');value.setText(t===row?.signature?String(row?.value??''):t==='s'?'':'0');bool.setActive(t===row?.signature&&row?.value===true);validate();}
		name.connect('changed',validate);value.connect('changed',validate);bool.connect('toggled',()=>{bool.setProperty('label',bool.getActive()?'TRUE':'FALSE');validate();});types.connect('changed',typeChanged);
		types.setProperty('active-id',valueTypes.some(t=>t.signature===row?.signature)?row?.signature:'');typeChanged();
		let release=()=>{};child.connect('response',(_,r)=>{if(r===-5){if(!save.getProperty('sensitive'))return;context.send('set-property',{path:name.getText(),signature:signature(),value:signature()==='b'?bool.getActive():value.getText()});}release();});release=mount(child);name.grabFocus();
	}
	add.connect('clicked',()=>propertyDialog());edit.connect('clicked',()=>{const r=selected();if(r&&!locked&&!r.locked&&r.type!=='Array')propertyDialog(r);});
	reset.connect('clicked',()=>{const r=selected();if(!r?.signature)return;message('Are you sure you want to reset property "'+r.path+'"?','Resetting a property will permanently remove those custom settings.',yes=>{if(yes)context.send('reset-property',{path:r.path,confirmed:true});});});
	properties.connect('row-activated',()=>{if(edit.getProperty('sensitive'))propertyDialog(selected());});
	valueCol.connect('edited',(_,path,text)=>{const iter=model.getIter(path),r=iter&&rows.get(model.get<string>(iter,4));if(r?.signature&&!locked&&!r.locked&&selected()?.path===r.path)context.send('set-inline',{path:r.path,signature:r.signature,text});});
	let monitorId=0;
	const monitors=new Map<number,GtkTextBuffer>();
	function monitor(name:string){
		const id=++monitorId,child=new GtkDialog({title:'Monitor '+name,visible:true,'default-width':520,'default-height':360});
		child.getActionArea().element.style.padding='6px 12px 12px 12px';
		child.addButton('Clear',-2);child.addButton('Close',-7);child.setDefaultResponse(-7);
		const buffer=new GtkTextBuffer();monitors.set(id,buffer);
		const view=new GtkTextView({buffer,editable:false,monospace:true,visible:true});const sc=new GtkScrolledWindow({visible:true});sc.add(view);child.getContentArea().packStart(sc,true,true);
		let release=()=>{};child.connect('response',(_,r)=>{if(r===-2)buffer.setText('');else{context.send('monitor-stop',id);monitors.delete(id);release();buffer.dispose();}});release=mount(child);context.send('monitor-start',{id,name});
	}
	let menu:GtkMenu|undefined;
	channelView.element.addEventListener('contextmenu',event=>{
		const name=selectedChannel();if(!name)return;event.preventDefault();menu?.destroy();menu=new GtkMenu();
		const append=(label:string,action:()=>void,sensitive=true)=>{const item=new GtkMenuItem({label,visible:true,sensitive});item.connect('activate',action);menu!.append(item);};
		append(name,()=>{},false);menu.append(new GtkSeparator({visible:true}));
		append('Reset',()=>message('Are you sure you want to reset channel "'+name+'" and all its properties?','Resetting a channel will permanently remove those custom settings.',yes=>{if(yes)context.send('reset-channel',true);}),!locked);
		append('Monitor',()=>monitor(name));menu.append(new GtkSeparator({visible:true}));append('Refresh',()=>context.send('refresh'));menu.popupAtPointer(event);
	});
	context.root.append(dialog.element);dialog.show();context.send('ready');
	return {
		receive({type,payload}){
			if(type==='paned'){applying=true;try{paned.setProperty('position',payload);}finally{applying=false;}}
			else if(type==='channels'){
				const {names,selected}=payload as {names:string[];selected?:string};
				const old=selected??selectedChannel()??names[0];applying=true;
				try{channelView.unselectAll();channels.clear();for(const n of names){const iter=channels.append([n]);if(n===old)channelView.selectPath(channels.getPath(iter));}}finally{applying=false;}
				if(old&&names.includes(old)){channelName=old;context.send('select-channel',old);}else if(names.length){channelName=names[0];context.send('select-channel',names[0]);}else{channelName=undefined;model.clear();rows.clear();locked=true;sensitivity();}
			}else if(type==='properties'){
				const data=payload as unknown as {channel?:string;locked:boolean;rows:Row[]};if(data.channel!==channelName)return;
				const old=selected()?.path;locked=data.locked;properties.unselectAll();model.clear();rows.clear();
				function append(list:Row[],parent?:TreeIter){for(const row of list){rows.set(row.path,row);const iter=model.append([row.name,row.type,row.locked,row.text,row.path,!!row.signature&&!row.locked&&!locked&&!['Array','Boolean'].includes(row.type)],parent);if(row.path===old)properties.selectPath(model.getPath(iter));append(row.children,iter);}}
				append(data.rows);properties.expandAll();sensitivity();
			}else if(type==='monitor-line'){const {id,text}=payload as {id:number;text:string};const buf=monitors.get(id);if(buf)buf.insert(buf.getStartIter(),text);}
			else if(type==='error')message('Settings Editor',String(payload));
		},
		dispose(){menu?.destroy();for(const [id,buffer] of monitors){context.send('monitor-stop',id);buffer.dispose();}monitors.clear();for(const release of [...childReleases])release();dialog.destroy();channels.dispose();model.dispose();}
	};
}
