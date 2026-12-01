// Menu model tests: each expected list is traced by hand through Thunar
// 4.21.7 c5787ce8 (thunar_menu_add_sections, thunar_action_manager_append_*,
// thunar_menu_reorder and thunar_menu_insert_separators with the default
// ThunarContextMenuOrderModel), in the wasm build's environment: no GVfs,
// `misc-show-delete-action` TRUE, the staged uca.xml.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as m from '../thunar-menu.ts';

// thunar-uca/uca.xml.in as the wasm build stages it (/etc/xdg/Thunar/uca.xml)
const ucaXml=`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE actions [
  <!ELEMENT actions (action)+>
]>
<actions>
  <action>
    <icon>utilities-terminal</icon>
    <patterns>*</patterns>
    <range></range>
    <name>Open Terminal Here</name>
    <command>xfce-open --working-directory %f --launch TerminalEmulator</command>
    <description>Open a terminal in this folder (example Thunar custom action)</description>
    <startup-notify/>
    <directories/>
  </action>
</actions>`;
const uca=m.parseUcaXml(ucaXml);
const twpAll=[{name:'Twp_setwallpaper',label:'Set as wallpaper',tooltip:null,icon:'preferences-desktop-wallpaper'}];
const order=m.contextMenuOrderModelLoad(null,m.pluginOrderItems([m.ucaAllMenuItems(uca),twpAll]));

const file=(name,over={})=>({uri:'file:///home/user/'+name,displayName:name,directory:false,canExecute:false,desktopFile:false,writable:true,local:true,contentType:'text/plain',...over});
const dir=(path,over={})=>({uri:'file://'+path,displayName:path.split('/').pop()||'/',directory:true,canExecute:false,desktopFile:false,writable:true,local:true,contentType:'inode/directory',...over});
const home=dir('/home/user');
const mousepad={id:'org.xfce.mousepad.desktop',name:'Mousepad'};
// the custom actions the providers return for the files to process
const customFor=(files)=>[
	...m.ucaFileMenuItems(uca,files.map(f=>({name:f.displayName,mimeType:f.contentType,local:f.local}))),
	...(files.length===1?m.wallpaperFileMenuItems([{local:f0(files).local,directory:f0(files).directory,mimeType:f0(files).contentType,hasMimeType:t=>t===f0(files).contentType}]):[]),
];
const f0=files=>files[0];
function manager(over){
	const current=over.currentDirectory??home,selected=over.selectedFiles??[];
	return new m.ActionManagerModel({
		widget:'window',currentDirectory:current,selectedFiles:selected,parentFolder:current,searchMode:false,
		canPaste:false,showDeleteAction:true,applications:[],hasShortcutSidepane:true,
		templatesPath:'/home/user/Templates',templates:null,templatesLimitReached:false,
		customActions:customFor(selected.length?selected:[current]),...over,
	});
}
// a readable dump: separators, insensitive and toggle state, submenus
function dump(menu){
	return menu.map(node=>{
		if(node.kind==='separator')return '--';
		let text=node.label;
		if(node.kind==='check'||node.kind==='radio')text=(node.active?'[x] ':'[ ] ')+text;
		if(!node.sensitive)text+=' (insensitive)';
		if(node.accel)text+=' <'+node.accel+'>';
		return node.submenu?{[text]:dump(node.submenu)}:text;
	});
}
const view={sortColumn:'THUNAR_COLUMN_NAME',sortOrder:'ascending',foldersFirst:true,hiddenLast:false,currentDirectoryTrashed:false,detailsView:true,expandableFolders:false};
const window={zoomLevel:1,zoomLevels:12};
const sendToFile={'_Send To':['Desktop (Create Link)','--','--']};
const sendToFolder={'_Send To':['Side Pane (Add Bookmark)','Desktop (Create Link)','--','--']};

test('order model: default order, plugin position and a user order with hidden and new items',()=>{
	assert.deepEqual(order.items.slice(0,6).map(i=>i.id),['create-folder','create-document','separator','execute','separator','edit-launcher']);
	assert.equal(order.items.filter(i=>m.isPluginActionId(i.id)).length,2);
	assert.equal(order.items[order.pluginActionsPosition-1].id,'plugin-action-Twp_setwallpaper');
	assert.equal(order.items.at(-1).id,'properties');
	// thunar_context_menu_order_model_load: listed items keep the user order,
	// "0" hides, the default items missing from the string follow hidden,
	// unknown ids and the leftover separators are dropped
	const user=m.contextMenuOrderModelLoad('properties:1,separator:1,open:0,bogus:1,copy:1',[]);
	assert.deepEqual(user.items.slice(0,4),[{id:'properties',visibility:true},{id:'separator',visibility:true},{id:'open',visibility:false},{id:'copy',visibility:true}]);
	assert.ok(user.items.slice(4).every(i=>!i.visibility&&i.id!=='separator'));
	assert.equal(user.items.length,4+order.items.filter(i=>i.id!=='separator').length-3-2);
});

test('a text file with one application in a writable folder',()=>{
	const menu=m.standardViewContextMenu(manager({selectedFiles:[file('a.txt')],applications:[mousepad]}),view,order,window);
	assert.deepEqual(dump(menu),['_Open With "Mousepad"','--','Ope_n With Other Application...','--','Set Defa_ult Application...','--',sendToFile,'--','Cu_t','_Copy','--','Mo_ve to Trash','_Delete','--','_Rename...','--','_Properties...']);
	// context menus hide the accelerators; the open item keeps the open id
	assert.equal(menu[0].id,'open');assert.equal(menu[0].action,'open-with-app');assert.equal(menu[0].arg,mousepad.id);
	assert.equal(menu[0].tooltip,'Use "Mousepad" to open the selected file');
	assert.ok(menu.every(n=>n.kind==='separator'||n.accel===''));
});

test('a folder: open in tab and window, paste into folder, the terminal custom action',()=>{
	const documents=dir('/home/user/Documents');
	const menu=m.standardViewContextMenu(manager({selectedFiles:[documents],canPaste:true}),view,order,window);
	assert.deepEqual(dump(menu),['_Open','Open in 1 new _Tab','Open in 1 new _Window','--','Ope_n With Other Application...','--','Set Defa_ult Application...','--',sendToFolder,'--','Cu_t','_Copy','_Paste Into Folder','--','Mo_ve to Trash','_Delete','--','_Rename...','--','Open Terminal Here','--','_Properties...']);
	const terminal=menu.find(n=>n.label==='Open Terminal Here');
	assert.equal(terminal.id,'uca-action-generated-0');assert.equal(terminal.action,'custom-action');
	assert.deepEqual(terminal.icon,{kind:'name',name:'utilities-terminal'});
	// nothing on the clipboard: Paste Into Folder stays, insensitive
	const empty=m.standardViewContextMenu(manager({selectedFiles:[documents]}),view,order,window);
	assert.equal(empty.find(n=>n.label==='_Paste Into Folder').sensitive,false);
});

test('several files: the default application and Bulk Rename',()=>{
	const menu=m.standardViewContextMenu(manager({selectedFiles:[file('a.txt'),file('b.txt')],applications:[mousepad]}),view,order,window);
	assert.deepEqual(dump(menu),['_Open With "Mousepad"','--',{'_Send To':['Desktop (Create Links)','--','--']},'--','Cu_t','_Copy','--','Mo_ve to Trash','_Delete','--','Bulk _Rename...','--','_Properties...']);
	assert.equal(menu[0].tooltip,'Use "Mousepad" to open the selected files');
	// no application for both: the generic open item
	const none=m.standardViewContextMenu(manager({selectedFiles:[file('a.txt'),file('b.png',{contentType:'image/png'})]}),view,order,window);
	assert.equal(none[0].label,'_Open With Default Applications');assert.equal(none[0].action,'open');
	// two folders: plural tab and window items, no open with
	const two=m.standardViewContextMenu(manager({selectedFiles:[dir('/home/user/A'),dir('/home/user/B')]}),view,order,window);
	assert.deepEqual(dump(two).slice(0,4),['_Open','Open in 2 New _Tabs','Open in 2 New _Windows','--']);
});

test('an executable and a desktop file: Execute, Edit Launcher, Open With submenu',()=>{
	const script=file('run.sh',{canExecute:true,contentType:'application/x-shellscript'});
	const menu=m.standardViewContextMenu(manager({selectedFiles:[script],applications:[mousepad]}),view,order,window);
	assert.deepEqual(dump(menu).slice(0,4),['_Execute','--',{'Ope_n With':['Mousepad','--','Ope_n With Other Application...','--','Set Defa_ult Application...']},'--']);
	assert.equal(menu[0].id,'execute');assert.equal(menu[2].id,'open-with-other');
	const launcher=file('app.desktop',{desktopFile:true,contentType:'application/x-desktop'});
	const desktop=m.standardViewContextMenu(manager({selectedFiles:[launcher]}),view,order,window);
	assert.deepEqual(dump(desktop).slice(0,8),['_Execute','--','Edit _Launcher','--','Ope_n With Other Application...','--','Set Defa_ult Application...','--']);
});

test('an image adds Set as wallpaper in the plugin position',()=>{
	const image=file('p.png',{contentType:'image/png'});
	const menu=m.standardViewContextMenu(manager({selectedFiles:[image]}),view,order,window);
	assert.deepEqual(dump(menu).slice(-5),['_Rename...','--','Set as wallpaper','--','_Properties...']);
	assert.equal(menu.at(-3).id,'plugin-action-Twp_setwallpaper');
});

test('the empty area in a writable folder, details and icon views',()=>{
	const menu=m.standardViewContextMenu(manager({canPaste:true}),view,order,window);
	assert.deepEqual(dump(menu),[
		'Create _Folder...',{'Create _Document':['No templates installed in\n"/home/user/Templates" (insensitive)','--','_Empty File']},'--',
		'_Paste','_Paste Link','--','Open Terminal Here','--',
		{'Arran_ge Items':['[x] By _Name','[ ] By _Size','[ ] By _Type','[ ] By _Modification Date','--','[x] _Ascending','[ ] _Descending','--','[x] _Folders First','[ ] _Hidden Files Last']},
		'Configure _Columns...','[ ] E_xpandable Folders','--','Zoom I_n','Zoom _Out','Normal Si_ze','--','_Properties...',
	]);
	assert.equal(menu[1].action,undefined);assert.equal(menu[1].submenu.at(-1).action,'create-document');
	const icons=m.standardViewContextMenu(manager({}),{...view,detailsView:false,sortColumn:'THUNAR_COLUMN_SIZE',sortOrder:'descending'},order,{zoomLevel:11,zoomLevels:12});
	assert.deepEqual(dump(icons).slice(3),['_Paste (insensitive)','_Paste Link (insensitive)','--','Open Terminal Here','--',
		{'Arran_ge Items':['[ ] By _Name','[x] By _Size','[ ] By _Type','[ ] By _Modification Date','--','[ ] _Ascending','[x] _Descending','--','[x] _Folders First','[ ] _Hidden Files Last']},
		'--','Zoom I_n (insensitive)','Zoom _Out','Normal Si_ze','--','_Properties...']);
});

test('a read-only folder: insensitive creation, paste and removal; rename hidden',()=>{
	const readonly=dir('/usr/share',{writable:false});
	const empty=m.standardViewContextMenu(manager({currentDirectory:readonly,canPaste:true}),{...view,detailsView:false},order,window);
	assert.deepEqual(dump(empty).slice(0,5),['Create _Folder... (insensitive)',{'Create _Document (insensitive)':['No templates installed in\n"/home/user/Templates" (insensitive)','--','_Empty File']},'--','_Paste (insensitive)','_Paste Link (insensitive)']);
	const doc=file('doc.txt',{writable:false});
	const files=m.standardViewContextMenu(manager({currentDirectory:readonly,selectedFiles:[doc]}),view,order,window);
	assert.deepEqual(dump(files),['Ope_n With Other Application...','--','Set Defa_ult Application...','--',sendToFile,'--','Cu_t (insensitive)','_Copy','--','Mo_ve to Trash (insensitive)','_Delete (insensitive)','--','_Properties...']);
});

test('templates: folders become submenus, the scan limit adds the warning',()=>{
	const t=(path,directory=false)=>({uri:'file:///home/user/Templates/'+path,parentUri:'file:///home/user/Templates'+(path.includes('/')?'/'+path.slice(0,path.lastIndexOf('/')):''),displayName:path.split('/').pop(),directory});
	const templates=[t('b.txt'),t('Office',true),t('Office/letter.odt'),t('a.md')];
	const menu=m.standardViewContextMenu(manager({templates,templatesLimitReached:true}),{...view,detailsView:false},order,window);
	assert.deepEqual(dump([menu[1]]),[{'Create _Document':[{'Office':['letter.odt']},'a.md','b.txt','--','_Empty File','--',"The maximum number of templates was exceeded.\nAdjust 'misc-max-number-of-templates' if required."]}]);
	assert.equal(menu[1].submenu[1].action,'create-document');assert.equal(menu[1].submenu[1].arg,'file:///home/user/Templates/a.md');
});

test('the delete item follows misc-show-delete-action',()=>{
	const menu=m.standardViewContextMenu(manager({selectedFiles:[file('a.txt')],showDeleteAction:false}),view,order,window);
	assert.ok(!dump(menu).includes('_Delete'));assert.ok(dump(menu).includes('Mo_ve to Trash'));
});

test('a location button: other folder and the current folder',()=>{
	const parent=dir('/home');
	const other=m.locationButtonsContextMenu(manager({widget:'location-buttons',currentDirectory:parent,parentFolder:dir('/'),selectedFiles:[parent],canPaste:true}),false,order);
	assert.deepEqual(dump(other),['_Open','Open in 1 new _Tab','Open in 1 new _Window','--','Ope_n With Other Application...','--','Set Defa_ult Application...','--',sendToFolder,'--','_Copy','_Paste Into Folder','--','Open Terminal Here','--','_Properties...']);
	const current=m.locationButtonsContextMenu(manager({widget:'location-buttons',currentDirectory:home,selectedFiles:[home]}),true,order);
	assert.deepEqual(dump(current),['Create _Folder...',{'Create _Document':['No templates installed in\n"/home/user/Templates" (insensitive)','--','_Empty File']},'--','Open in 1 new _Tab','Open in 1 new _Window','--','Ope_n With Other Application...','--','Set Defa_ult Application...','--',sendToFolder,'--','_Copy','_Paste Into Folder (insensitive)','--','Open Terminal Here','--','_Properties...']);
	// a read-only folder button
	const root=dir('/',{writable:false});
	const ro=m.locationButtonsContextMenu(manager({widget:'location-buttons',currentDirectory:root,parentFolder:null,selectedFiles:[root],canPaste:true}),false,order);
	assert.equal(ro.find(n=>n.label==='_Paste Into Folder').sensitive,false);
});

test('a shortcut row: places, a bookmark and the file system',()=>{
	const row=(group,file)=>({group,file,location:null,device:null});
	const mgr=f=>manager({widget:'shortcuts-view',currentDirectory:f,selectedFiles:[f]});
	const expected=['Create _Folder...','--','_Open','Open in 1 new _Tab','Open in 1 new _Window','--','Ope_n With Other Application...','--','Set Defa_ult Application...','--',sendToFolder,'--','_Copy','_Paste Into Folder (insensitive)','--','Open Terminal Here','--','_Properties...'];
	assert.deepEqual(dump(m.shortcutsViewContextMenu(mgr(home),row('places-default',home),order)),expected);
	const bookmark=dir('/home/user/Projects');
	const menu=m.shortcutsViewContextMenu(mgr(bookmark),row('places-bookmarks',bookmark),order);
	assert.deepEqual(dump(menu),[...expected,'--','_Remove Shortcut','Re_name Shortcut']);
	assert.deepEqual(menu.slice(-2).map(n=>n.action),['remove-bookmark','rename-bookmark']);
	const root=dir('/',{writable:false});
	const fs=m.shortcutsViewContextMenu(manager({widget:'shortcuts-view',currentDirectory:root,parentFolder:null,selectedFiles:[root]}),row('devices-filesystem',root),order);
	assert.deepEqual(dump(fs).slice(0,2),['Create _Folder... (insensitive)','--']);
	assert.equal(fs.find(n=>n.label==='Cu_t'),undefined);
});

test('the shortcuts visibility menu lists every header, Network empty',()=>{
	const menu=m.shortcutsVisibilityMenu([
		{group:'places-header',name:'Places',visible:true,uri:''},
		{group:'places-default',name:'user',visible:true,uri:'file:///home/user'},
		{group:'places-default',name:'Desktop',visible:false,uri:'file:///home/user/Desktop'},
		{group:'places-bookmarks',name:'my_dir',visible:true,uri:'file:///home/user/my_dir'},
		{group:'devices-header',name:'Devices',visible:true,uri:''},
		{group:'devices-filesystem',name:'File System',visible:true,uri:'file:///'},
		{group:'network-header',name:'Network',visible:true,uri:''},
	]);
	assert.deepEqual(dump(menu),[{Places:['[x] user','[ ] Desktop','[x] my_dir']},{Devices:['[x] File System']},{Network:[]}]);
	// gtk_check_menu_item_new_with_label: no mnemonic
	assert.equal(menu[0].submenu[2].useUnderline,false);
	assert.equal(menu[0].submenu[1].arg,'file:///home/user/Desktop');
});

test('tab, toolbar and statusbar menus keep their accelerators and toggles',()=>{
	assert.deepEqual(dump(m.notebookTabMenu()),['New _Tab <<Primary>t>','--','Detac_h Tab','_Previous Tab <<Primary>Page_Up>','_Next Tab <<Primary>Page_Down>','--','Close Ta_b <<Primary>w>']);
	assert.deepEqual(m.notebookTabMenu().filter(n=>n.kind!=='separator').map(n=>n.action),['new-tab','detach-tab','switch-previous-tab','switch-next-tab','close-tab']);
	assert.deepEqual(dump(m.toolbarMenu(true)),['Configure _Toolbar...','[x] _Menubar <<Primary>m>']);
	// misc-status-bar-active-info default 15: size, size in bytes, filetype, display name
	assert.deepEqual(dump(m.statusbarMenu(15)),['[x] Display Name','[x] Size','[x] Size in bytes','[x] Filetype','[ ] Last Modified','--','[ ] Hidden Files Count']);
	assert.deepEqual(dump(m.statusbarMenu(m.statusBarInfo.displayName)),['[x] Display Name','[ ] Size','[ ] Size in bytes (insensitive)','[ ] Filetype','[ ] Last Modified','--','[ ] Hidden Files Count']);
	assert.equal(m.statusBarInfoToggleBit(15,m.statusBarInfo.size),14);
});

test('uca matching: types, patterns, ranges, multiple selection and submenus',()=>{
	const items=m.parseUcaXml(`<actions><action><name>Text &amp; more</name><name xml:lang="de">Text</name><unique-id>17-1</unique-id><command>cat %F</command><patterns>*.txt;*.md</patterns><range>1-2</range><text-files/><submenu>Tools/Text</submenu></action>
		<action><name>Any</name><unique-id>18-2</unique-id><command>x %f</command><patterns>*</patterns><other-files/><directories/></action></actions>`);
	assert.equal(items[0].name,'Text & more');assert.equal(items[0].multipleSelection,true);
	const txt={name:'a.txt',mimeType:'text/plain',local:true},md={name:'b.md',mimeType:'text/markdown',local:true},bin={name:'c',mimeType:'application/octet-stream',local:true};
	assert.deepEqual(m.ucaModelMatch(items,[txt,md]),[0]);
	assert.deepEqual(m.ucaModelMatch(items,[txt,md,txt]),[]);
	assert.deepEqual(m.ucaModelMatch(items,[bin]),[1]);
	assert.deepEqual(m.ucaModelMatch(items,[{...txt,local:false}]),[]);
	const menu=m.ucaFileMenuItems(items,[txt]);
	assert.deepEqual(menu.map(i=>i.name),['Tools']);
	assert.deepEqual(menu[0].submenu.map(i=>i.name),['Tools/Text']);
	assert.deepEqual(menu[0].submenu[0].submenu.map(i=>i.name),['uca-action-17-1']);
	assert.ok(m.patternMatchSimple('*.t?t','a.txt'));assert.ok(!m.patternMatchSimple('*.txt','a.txt~'));
});

test('a user context menu order hides and reorders the right click menu',()=>{
	const user=m.contextMenuOrderModelLoad('properties:1,separator:1,copy:1,cut:1,open:0',[]);
	const menu=m.standardViewContextMenu(manager({selectedFiles:[file('a.txt')],applications:[mousepad]}),view,user,window);
	assert.deepEqual(dump(menu),['_Properties...','--','_Copy','Cu_t']);
});
