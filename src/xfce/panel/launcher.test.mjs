import {test} from 'node:test';
import assert from 'node:assert/strict';
import {LauncherPlugin,LauncherArrow,defaultArrowType,sizeChanged,garconItemFromText} from './plugins/launcher/launcher.ts';

const enc=text=>new TextEncoder().encode(text);
const dir='/home/user/.config/xfce4/panel/launcher-2';

// a guest filesystem and the platform services LauncherPlugin uses
function services(files={},{menu=[],env={HOME:'/home/user',LANG:'C',PATH:'/usr/bin'}}={}){
	const fs=new Map(Object.entries(files));
	const calls={spawn:[],unlink:[],watch:[]};
	const service={
		env,
		fs:{
			readFile:async path=>{if(!fs.has(path))throw Error('ENOENT '+path);return enc(fs.get(path));},
			readDir:async path=>[...fs.keys()].filter(p=>p.startsWith(path+'/')&&!p.slice(path.length+1).includes('/')).map(p=>p.slice(path.length+1)),
			stat:async path=>{
				if(fs.has(path))return {size:fs.get(path).length,mtime:1,directory:false,executable:true};
				if([...fs.keys()].some(p=>p.startsWith(path+'/')))return {size:0,mtime:1,directory:true};
				throw Error('ENOENT '+path);
			},
			mkdir:async()=>{},
			writeFileAtomic:async(path,data)=>{fs.set(path,new TextDecoder().decode(data));},
			unlink:async path=>{calls.unlink.push(path);if(!fs.delete(path)&&![...fs.keys()].some(p=>p.startsWith(path+'/')))throw Error('ENOENT');},
			openUrl:async path=>({url:'blob:'+path,releaseId:path}),
			releaseUrl:()=>{},
			watch:(path,callback)=>{calls.watch.push([path,callback]);return ()=>{};},
		},
		garcon:{load:async()=>({id:'',name:'',children:menu.map(entry=>({kind:'item',entry}))}),listApplications:async()=>menu},
		icons:{lookup:async name=>({url:'icon:'+name})},
		launcher:{spawn:async(argv,options)=>{calls.spawn.push([argv,options?.cwd]);return 1;}},
	};
	return {service,fs,calls};
}
const callbacks=(saves=[],errors=[])=>({save:async items=>{saves.push(items);},changed:()=>{},error:(primary,secondary,dialog)=>errors.push([primary,secondary,dialog])});

test('launcher_plugin_default_arrow_type and launcher_plugin_size_changed',()=>{
	assert.equal(defaultArrowType(LauncherArrow.Default,true),LauncherArrow.East);
	assert.equal(defaultArrowType(LauncherArrow.Default,true,true),LauncherArrow.West);
	assert.equal(defaultArrowType(LauncherArrow.Default,false),LauncherArrow.South);
	assert.equal(defaultArrowType(LauncherArrow.Default,false,true),LauncherArrow.North);
	assert.equal(defaultArrowType(LauncherArrow.North,true),LauncherArrow.North);
	assert.deepEqual(sizeChanged(48,2,LauncherArrow.East,true,true),{width:36,height:24,arrowWidth:12,arrowHeight:-1});
	assert.deepEqual(sizeChanged(48,1,LauncherArrow.South,true,true),{width:48,height:48,arrowWidth:-1,arrowHeight:12});
	assert.deepEqual(sizeChanged(48,1,LauncherArrow.South,false,true),{width:48,height:60,arrowWidth:-1,arrowHeight:12});
	assert.deepEqual(sizeChanged(48,1,LauncherArrow.East,true,false),{width:48,height:48,arrowWidth:-1,arrowHeight:-1});
});

test('garcon_menu_item_new needs Name and Exec or URL, not Type',()=>{
	assert.equal(garconItemFromText('/a.desktop','[Desktop Entry]\nName=A\n','C'),undefined);
	const link=garconItemFromText('/a.desktop','[Desktop Entry]\nType=Link\nName=Docs\nURL=https://x/%20y\n','C');
	assert.equal(link.command,'xfce-open \'https://x/%%20y\'');
	const app=garconItemFromText('/a.desktop','[Desktop Entry]\nName=A\nName[de]=B\nExec=a\nX-KDE-StartupNotify=true\nActions=new;bad;\n[Desktop Action new]\nName=New\nExec=a --new\n[Desktop Action bad]\nName=Bad\n','de_DE.UTF-8');
	assert.equal(app.name,'B');
	assert.equal(app.startupNotify,true);
	assert.deepEqual(app.actions,[{id:'new',name:'New',command:'a --new',icon:''}]);
});

test('items_load keeps config files, duplicates outside files and pool ids',async()=>{
	const {service,fs}=services({
		[dir+'/local.desktop']:'[Desktop Entry]\nName=Local\nExec=local %U\nIcon=local\n',
		'/usr/share/applications/term.desktop':'# comment\n[Desktop Entry]\nName=Term\nName[fr]=Terminal\nExec=xterm\n',
		'/opt/abs.desktop':'[Desktop Entry]\nName=Abs\nExec=abs\n',
	},{menu:[{id:'term.desktop',path:'/usr/share/applications/term.desktop',name:'Term',categories:[],keywords:[]}]});
	const saves=[];
	const plugin=new LauncherPlugin(service,2,1,24,callbacks(saves));
	await plugin.construct({items:['local.desktop','term.desktop','/opt/abs.desktop','gone.desktop','not-desktop.txt','/missing.desktop']});
	const items=plugin.getItemsProperty();
	assert.equal(items[0],'local.desktop');
	assert.match(items[1],/^\d+\d\.desktop$/);
	assert.match(items[2],/^\d+\d\.desktop$/);
	// vibeOS deviation: the unresolved desktop id stays in the saved list
	assert.equal(items[3],'gone.desktop');
	assert.equal(items.length,4);
	const copy=fs.get(dir+'/'+items[1]);
	assert.equal(copy,'[Desktop Entry]\nName=Term\nExec=xterm\nX-XFCE-Source=file:///usr/share/applications/term.desktop\n');
	assert.equal(plugin.hasPendingSave(),true);
	await plugin.flushSave();
	assert.deepEqual(saves,[items]);
	const state=await plugin.snapshot();
	assert.deepEqual(state.items.map(item=>[item.name,item.icon,item.editable]),[['Local','icon:local',true],['Term','',true],['Abs','',true]]);
	assert.equal(state.items[0].markup,'<b>Local</b>');
	plugin.dispose();
});

test('items_load deletes configs of items that left the list',async()=>{
	const {service,calls}=services({[dir+'/a.desktop']:'[Desktop Entry]\nName=A\nExec=a\n',[dir+'/b.desktop']:'[Desktop Entry]\nName=B\nExec=b\n'});
	const plugin=new LauncherPlugin(service,2,1,24,callbacks());
	await plugin.construct({items:['a.desktop','b.desktop']});
	await plugin.updateProperties({items:['b.desktop']},1,24);
	assert.deepEqual(calls.unlink,[dir+'/a.desktop']);
	assert.deepEqual(plugin.getItemsProperty(),['b.desktop']);
	// our own save is the binding's echo and is not loaded again
	await plugin.updateProperties({items:['b.desktop']},1,24);
	assert.deepEqual(calls.unlink,[dir+'/a.desktop']);
	plugin.dispose();
});

test('item_exec expands field codes and runs once per URI without %F/%U',async()=>{
	const {service,calls}=services({
		[dir+'/one.desktop']:'[Desktop Entry]\nName=One Two\nExec=view %f %c %i %k %%\nIcon=img\nPath=/tmp/none\n',
		[dir+'/many.desktop']:'[Desktop Entry]\nName=Many\nExec=edit %U\nTerminal=true\n',
	});
	const errors=[];
	const plugin=new LauncherPlugin(service,2,1,24,callbacks([],errors));
	await plugin.construct({items:['one.desktop','many.desktop']});
	const state=await plugin.snapshot();
	await plugin.handleEvent('drop',JSON.stringify([null,['file:///a%20b','file:///c']]));
	assert.deepEqual(calls.spawn,[
		[['view','/a b','One Two','--icon','img','file://'+dir+'/one.desktop','%'],undefined],
		[['view','/c','One Two','--icon','img','file://'+dir+'/one.desktop','%'],undefined],
	]);
	calls.spawn.length=0;
	await plugin.handleEvent('drop',JSON.stringify([state.items[1].serial,['file:///a','http://x/']]));
	// no xfce-open on PATH: exo-open opens the terminal
	assert.deepEqual(calls.spawn,[[['exo-open','--launch','TerminalEmulator','edit','file:///a','http://x/'],undefined]]);
	assert.deepEqual(errors,[]);
	plugin.dispose();
});

test('a failed spawn shows xfce_dialog_show_error with the expanded command',async()=>{
	const {service}=services({[dir+'/x.desktop']:'[Desktop Entry]\nName=X\nExec=x "unclosed\n'});
	const errors=[];
	const plugin=new LauncherPlugin(service,2,1,24,callbacks([],errors));
	await plugin.construct({items:['x.desktop']});
	await plugin.handleEvent('release','1');
	assert.equal(errors.length,1);
	assert.equal(errors[0][0],'Failed to execute command "x "unclosed".');
	plugin.dispose();
});

test('move-first reorders in memory only and middle click runs nothing',async()=>{
	const {service,calls}=services({[dir+'/a.desktop']:'[Desktop Entry]\nName=A\nExec=a\n',[dir+'/b.desktop']:'[Desktop Entry]\nName=B\nExec=b\n'});
	const saves=[];
	const plugin=new LauncherPlugin(service,2,1,24,callbacks(saves));
	await plugin.construct({items:['a.desktop','b.desktop'],'move-first':true});
	const b=(await plugin.snapshot()).items[1].serial;
	await plugin.handleEvent('menu-activate',JSON.stringify([b,2]));
	assert.deepEqual(calls.spawn,[]);
	assert.deepEqual((await plugin.snapshot()).items.map(item=>item.name),['B','A']);
	await plugin.handleEvent('menu-activate',JSON.stringify([b,1]));
	assert.deepEqual(calls.spawn,[[['b'],undefined]]);
	assert.deepEqual(saves,[]);
	plugin.dispose();
});

test('desktop actions toggle as launcher_plugin_button_update_action_menu does',async()=>{
	const {service,calls}=services({[dir+'/a.desktop']:'[Desktop Entry]\nName=A\nExec=a\nIcon=ai\nActions=win;\n[Desktop Action win]\nName=New Window\nExec=a --window %c\n'});
	const plugin=new LauncherPlugin(service,2,1,24,callbacks());
	await plugin.construct({items:['a.desktop']});
	assert.deepEqual((await plugin.snapshot()).actions,[{id:'win',name:'New Window'}]);
	await plugin.handleEvent('action','win');
	assert.deepEqual(calls.spawn,[[['a','--window','A'],undefined]]);
	// the next items change destroys the action menu without a rebuild
	await plugin.setProperty('items',['a.desktop']);
	assert.equal((await plugin.snapshot()).actions,null);
	await plugin.setProperty('items',['a.desktop']);
	assert.deepEqual((await plugin.snapshot()).actions,[{id:'win',name:'New Window'}]);
	plugin.dispose();
});

test('file monitor adds, reloads and drops desktop files of the config directory',async()=>{
	const {service,fs,calls}=services({[dir+'/a.desktop']:'[Desktop Entry]\nName=A\nExec=a\n'});
	const saves=[];
	const plugin=new LauncherPlugin(service,2,1,24,callbacks(saves));
	await plugin.construct({items:['a.desktop']});
	assert.equal(calls.watch[0][0],dir);
	const changed=(await plugin.snapshot()).itemsChanged;
	fs.set(dir+'/new.desktop','[Desktop Entry]\nName=New\nExec=n\n');
	fs.set(dir+'/note.txt','x');
	await plugin.monitorChanged();
	assert.deepEqual(plugin.getItemsProperty(),['a.desktop','new.desktop']);
	assert.equal((await plugin.snapshot()).itemsChanged,changed+1);
	fs.set(dir+'/a.desktop','[Desktop Entry]\nName=Renamed\nExec=a\nComment=c\n');
	await plugin.monitorChanged();
	assert.equal((await plugin.snapshot()).items[0].markup,'<b>Renamed</b>\nc');
	fs.delete(dir+'/new.desktop');
	await plugin.monitorChanged();
	assert.deepEqual(plugin.getItemsProperty(),['a.desktop']);
	await plugin.flushSave();
	assert.deepEqual(saves.at(-1),['a.desktop']);
	plugin.dispose();
});

test('the dialog saves URIs, runs the item editor and lists the menu pool',async()=>{
	const {service,calls}=services({
		[dir+'/a.desktop']:'[Desktop Entry]\nName=A\nExec=a\n',
		'/usr/share/applications/t.desktop':'[Desktop Entry]\nName=T\nComment=<term>\nExec=t\n',
	},{menu:[{id:'t.desktop',path:'/usr/share/applications/t.desktop',name:'T',comment:'<term>',icon:'t',categories:[],keywords:[]}]});
	const saves=[],errors=[];
	const plugin=new LauncherPlugin(service,2,1,24,callbacks(saves,errors));
	await plugin.construct({items:['a.desktop']});
	const pool=await plugin.handleEvent('dialog-pool','');
	assert.deepEqual(pool,{type:'launcher-pool',payload:{id:2,rows:[{uri:'file:///usr/share/applications/t.desktop',name:'T',markup:'<b>T</b>\n&lt;term&gt;',icon:'icon:t',tooltip:'/usr/share/applications/t.desktop'}]}});
	const changed=(await plugin.snapshot()).itemsChanged;
	await plugin.handleEvent('dialog-items',JSON.stringify(['file://'+dir+'/a.desktop','file:///usr/share/applications/t.desktop']));
	const items=plugin.getItemsProperty();
	assert.equal(items[0],'a.desktop');
	assert.match(items[1],/^\d+\.desktop$/);
	assert.deepEqual(saves,[items]);
	// the dialog's own items-changed handler is blocked during tree_save
	assert.equal((await plugin.snapshot()).itemsChanged,changed);
	await plugin.handleEvent('dialog-edit','file://'+dir+'/a.desktop');
	await plugin.handleEvent('dialog-new','Link');
	assert.deepEqual(calls.spawn[0],[['xfce-desktop-item-edit','file://'+dir+'/a.desktop'],undefined]);
	assert.equal(calls.spawn[1][0].slice(0,4).join(' '),'xfce-desktop-item-edit -t Link -c');
	assert.match(calls.spawn[1][0][4],new RegExp('^'+dir+'/\\d+\\.desktop$'));
	service.launcher.spawn=async()=>{throw Error('Failed to execute child process "xfce-desktop-item-edit" (No such file or directory)');};
	await plugin.handleEvent('dialog-new','Application');
	assert.deepEqual(errors,[['Failed to open desktop item editor','Failed to execute child process "xfce-desktop-item-edit" (No such file or directory)',true]]);
	plugin.dispose();
});

test('launcher_plugin_removed deletes the item files and the directory',async()=>{
	const {service,calls}=services({[dir+'/a.desktop']:'[Desktop Entry]\nName=A\nExec=a\n'});
	const plugin=new LauncherPlugin(service,2,1,24,callbacks());
	await plugin.construct({items:['a.desktop']});
	await plugin.removed();
	assert.deepEqual(calls.unlink,[dir+'/a.desktop',dir]);
	plugin.dispose();
});

test('removing a property resets it to the default, but not items',async()=>{
	const {service}=services({[dir+'/a.desktop']:'[Desktop Entry]\nName=A\nExec=a\n'});
	const plugin=new LauncherPlugin(service,2,1,24,callbacks());
	await plugin.construct({items:['a.desktop'],'show-label':true,'arrow-position':5});
	assert.equal(plugin.state.showLabel,true);
	await plugin.updateProperties({},1,24);
	assert.deepEqual(plugin.state,{disableTooltips:false,moveFirst:false,showLabel:false,arrowPosition:LauncherArrow.Default});
	assert.deepEqual(plugin.getItemsProperty(),['a.desktop']);
	plugin.dispose();
});
