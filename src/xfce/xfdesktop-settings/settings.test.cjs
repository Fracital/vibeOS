const assert = require('node:assert/strict');
const {test} = require('node:test');
const path = require('node:path');
const built = path.resolve(__dirname, '../../../.parity/xfdesktop-settings-tests');
const {XfconfClient, variantFor} = require(built + '/vgtk/platform/xfconfChannel.js');
const base = built + '/xfce/xfdesktop-settings/';
const {SettingsBindings} = require(base + 'bindings.js');
const menu = require(base + 'xfdesktop-menu-settings.js');
const icon = require(base + 'xfdesktop-icon-settings.js');
const file = require(base + 'xfdesktop-file-icon-settings.js');
const bg = require(base + 'xfdesktop-background-settings.js');
const main = require(base + 'main.js');

function fixture(initial = {}) {
	const data = new Map(Object.entries(initial).map(([p,v]) => [p,variantFor(v)]));
	const writes = [];
	let callback;
	const transport = {
		async get(channel,p){assert.equal(channel,'xfce4-desktop');return structuredClone(data.get(p));},
		async getAll(channel,p){return Object.fromEntries(data);},
		async set(channel,p,v){writes.push([p,v]);data.set(p,v);callback(channel,p,v);},
		async reset(channel,p){data.delete(p);callback(channel,p,undefined);},
		subscribe(fn){callback=fn;return ()=>{};},
	};
	const channel = new XfconfClient(transport).channel('xfce4-desktop');
	const view = new Map();
	const bindings = new SettingsBindings(channel,(widget,property,value) => view.set(widget+':'+property,value));
	const emit = (p,value)=>{const v=value===undefined?undefined:variantFor(value);if(v)data.set(p,v);else data.delete(p);callback('xfce4-desktop',p,v);};
	return {channel,bindings,view,writes,emit,data};
}
const pathFor = (workspace,property) => '/backdrop/screen0/monitorBroadway-0/workspace'+workspace+'/'+property;
const target = {screen:0,monitor:0,monitor_name:'Broadway-0',workspace:0};
const background = (settings, fields={}) => ({...target,settings,image_list_loaded:false,selected_items:[],...fields});

test('menu bindings preserve defaults, sensitivity, external changes, and exact property names',async()=>{
	const {bindings,view,writes,emit} = fixture({'/desktop-menu/show':false});
	await menu.xfdesktop_menu_settings_init(bindings);
	assert.equal(view.get('box_menu_subopts:sensitive'),false);
	assert.equal(view.get('chk_show_all_workspaces:active'),true);
	assert.equal(view.get('chk_show_winlist_ws_submenus:active'),false);
	assert.deepEqual(writes,[]);
	await bindings.change('chk_show_desktop_menu','active',true);
	assert.deepEqual(writes,[['/desktop-menu/show',{signature:'b',value:true}]]);
	assert.equal(view.get('box_menu_subopts:sensitive'),true);
	emit('/windowlist-menu/show-workspace-names',false);
	assert.equal(view.get('box_winlist_names_subopts:sensitive'),false);
	assert.equal(await bindings.change('chk_show_winlist_menu','active','not bool'),false);
	bindings.dispose();
	emit('/desktop-menu/show',false);
	assert.equal(view.get('box_menu_subopts:sensitive'),true);
});

test('desktop icon settings and delayed unsigned icon size write',async()=>{
	const {bindings,view,writes,emit} = fixture({'/desktop-icons/style':0,'/desktop-icons/icon-size':64});
	await icon.xfdesktop_icon_settings_init(bindings);
	assert.equal(view.get('spin_icon_size:value'),64);
	assert.equal(view.get('box_icons_behavior_settings:sensitive'),false);
	assert.equal(view.get('infobar_file_launcher_icons_disabled:visible'),true);
	emit('/desktop-icons/style',2);
	assert.equal(view.get('tab_file_launcher_icons_content:sensitive'),true);
	assert.equal(view.get('infobar_file_launcher_icons_disabled:visible'),false);
	await bindings.change('chk_custom_font_size','active',true);
	await bindings.change('spin_font_size','value',13);
	assert.equal(view.get('spin_font_size:sensitive'),true);
	assert.deepEqual(writes.at(-1),['/desktop-icons/font-size',{signature:'d',value:13}]);
	const state={value:64};
	icon.cb_xfdesktop_spin_icon_size_changed(bindings,state,70,assert.fail);
	icon.cb_xfdesktop_spin_icon_size_changed(bindings,state,80,assert.fail);
	await new Promise(resolve=>setTimeout(resolve,600));
	assert.deepEqual(writes.filter(([p])=>p==='/desktop-icons/icon-size'),[['/desktop-icons/icon-size',{signature:'u',value:80}]]);
	bindings.dispose();
});

test('orientation arrangement confirms before spawning the real guest executable',async()=>{
	const calls=[];
	const launcher={async spawn(argv){calls.push(argv);return 1;}};
	const dialog={async xfce_dialog_confirm(stock,label,secondary,question){
		assert.deepEqual([stock,label,secondary],['view-sort-ascending','Arrange icons',null]);
		assert.equal(question,'Would you like to arrange all existing\nicons according to the selected orientation?');return false;},xfce_message_dialog:assert.fail};
	await icon.cb_xfdesktop_icon_orientation_changed(launcher,dialog);
	assert.deepEqual(calls,[]);
	dialog.xfce_dialog_confirm=async()=>true;
	await icon.cb_xfdesktop_icon_orientation_changed(launcher,dialog);
	assert.deepEqual(calls,[['xfdesktop','--arrange']]);
	// xfdesktop-icon-settings.c 93-101: the Launch Error dialog.
	const shown=[];
	dialog.xfce_message_dialog=async(...args)=>{shown.push(args);return -3;};
	await icon.cb_xfdesktop_icon_orientation_changed({async spawn(){throw Error('Failed to execute child process');}},dialog);
	assert.deepEqual(shown,[['Launch Error','dialog-error','Unable to launch "xfdesktop --arrange":','Failed to execute child process',[{stock_id:'window-close',label:'_Close',response:-3}]]]);
});

test('a stored icon size other than 48 is clamped and written back 500 ms after start',async()=>{
	for(const [stored,written] of [[64,64],[48,undefined],[500,192]]){
		const {bindings,writes,view}=fixture({'/desktop-icons/icon-size':stored});
		const timer={value:48};
		await icon.xfdesktop_icon_settings_init(bindings,timer,assert.fail);
		assert.equal(view.get('spin_icon_size:value'),written??48);
		await new Promise(resolve=>setTimeout(resolve,600));
		assert.deepEqual(writes.filter(([p])=>p==='/desktop-icons/icon-size'),written===undefined?[]:[['/desktop-icons/icon-size',{signature:'u',value:written}]]);
		bindings.dispose();
	}
});

test('file icon tree matches upstream ordering, sensitivity, and fallback icon names',async()=>{
	const {bindings,channel,view,writes}=fixture({'/desktop-icons/file-icons/show-removable':false});
	const lookups=[];
	const icons={async lookup(name,size){lookups.push([name,size]);return name==='gnome-fs-desktop'?{url:'blob:home'}:undefined;}};
	const rows=await file.xfdesktop_file_icon_settings_init(bindings,icons);
	assert.deepEqual(rows.map(r=>r.name),['Home','File System','Trash','Devices']);
	assert.equal(rows[0].iconUrl,'blob:home');
	assert.equal(rows[3].children.length,4);
	assert.equal(rows[3].children.every(r=>!r.sensitive),true);
	assert.equal(await file.cb_special_icon_toggled(channel,rows,[3,0]),false);
	assert.equal(await file.cb_special_icon_toggled(channel,rows,[3]),true);
	assert.equal(rows[3].children.every(r=>r.sensitive),true);
	assert.equal(await file.cb_special_icon_toggled(channel,rows,[3,0]),true);
	assert.deepEqual(writes.slice(-2),[['/desktop-icons/file-icons/show-removable',{signature:'b',value:true}],['/desktop-icons/file-icons/show-network-removable',{signature:'b',value:false}]]);
	await bindings.change('chk_show_emblems','active',false);
	assert.equal(view.get('chk_show_symlink_emblem:sensitive'),false);
	assert.deepEqual(lookups.slice(0,2),[['user-home',16],['gnome-fs-desktop',16]]);
});

test('workspace monitor property and legacy image migration match upstream',async()=>{
	const {channel,bindings,writes,view}=fixture({'/backdrop/screen0/monitor0/image-path':'/old.png'});
	assert.equal(bg.get_monitor_name_from_gtk_widget({id:'viewport'}),'Broadway-0');
	assert.equal(bg.xfdesktop_settings_generate_per_workspace_binding_string({...target,monitor_name:'Broadway -\t0'},'last-image'),pathFor(0,'last-image'));
	assert.equal(bg.xfdesktop_settings_generate_per_workspace_binding_string({...target,monitor_name:null,monitor:1},'last-image'),'/backdrop/screen0/monitor1/workspace0/last-image');
	assert.equal(await bg.xfdesktop_settings_get_backdrop_image(target,channel),'/old.png');
	const state=background(bindings,{selected_items:['/new.png']});
	await bg.cb_image_selection_changed(state);
	assert.deepEqual(writes,[[pathFor(0,'last-image'),{signature:'s',value:'/new.png'}]]);
	assert.equal(view.get('btn_folder_apply:visible'),false);
	await bg.cb_image_selection_changed(state);
	assert.equal(writes.length,1);
	state.image_list_loaded=true;
	state.selected_items=['/another.png'];
	await bg.cb_image_selection_changed(state);
	assert.equal(writes.length,1);
});

test('background bindings use legacy values, explicit defaults, exact signatures and remove old signals',async()=>{
	const {bindings,view,writes,emit}=fixture({'/backdrop/screen0/monitor0/image-style':99,[pathFor(0,'color-style')]:3});
	const state=background(bindings);
	let changed=0;
	await bg.xfdesktop_settings_background_tab_change_bindings(state,false,()=>changed++);
	assert.equal(view.get('combo_style:active'),bg.ImageStyle.Stretched);
	assert.equal(view.get('color1_btn:sensitive'),false);
	assert.equal(view.get('spin_backdrop_time:value'),10);
	assert.equal(view.get('spin_backdrop_time:sensitive'),false);
	await bindings.change('chk_cycle_backdrop','active',true);
	bg.cb_xfdesktop_chk_cycle_backdrop_toggled(state);
	assert.equal(view.get('spin_backdrop_time:sensitive'),true);
	await bindings.change('combo_cycle_backdrop_period','active',bg.Period.Chronological);
	bg.cb_combo_backdrop_cycle_period_change(state);
	assert.equal(view.get('chk_random_backdrop_order:sensitive'),false);
	assert.equal(view.get('spin_backdrop_time:sensitive'),false);
	await bindings.change('spin_backdrop_time','value',45);
	assert.deepEqual(writes.at(-1),[pathFor(0,'backdrop-cycle-timer'),{signature:'u',value:45}]);
	emit(pathFor(0,'last-image'),'/new.png');
	assert.equal(changed,1);
	await bg.xfdesktop_settings_background_tab_change_bindings(state,true);
	state.workspace=1;
	await bg.xfdesktop_settings_background_tab_change_bindings(state,false,()=>changed++);
	emit(pathFor(0,'last-image'),'/old.png');
	assert.equal(changed,1);
	await bindings.change('combo_style','active',bg.ImageStyle.Zoomed);
	assert.deepEqual(writes.at(-1),[pathFor(1,'image-style'),{signature:'i',value:5}]);
});

test('single workspace mode, labels, and style restrictions',async()=>{
	const {channel,bindings,writes}=fixture({'/backdrop/single-workspace-number':3});
	let disabled=false;
	assert.equal(await bg.xfdesktop_settings_get_active_workspace(channel,null,1,2,()=>{disabled=true;}),1);
	assert.equal(disabled,true);
	assert.equal(await bg.xfdesktop_settings_get_active_workspace(channel,null,1,5,assert.fail),3);
	const state=background(bindings,{workspace:2});
	let updated=false, renamed=false;
	await bg.cb_xfdesktop_chk_apply_to_all(state,true,async()=>0,()=>{updated=true;},()=>{renamed=true;});
	assert.deepEqual(writes,[['/backdrop/single-workspace-mode',{signature:'b',value:true}],['/backdrop/single-workspace-number',{signature:'i',value:2}]]);
	assert.equal(updated,false);assert.equal(renamed,true);
	assert.equal(bg.xfdesktop_settings_update_iconview_frame_name(target,{id:0,name:'Workspace 1'},1,4,true).label,'Wallpaper for my desktop');
	assert.equal(bg.xfdesktop_settings_update_iconview_frame_name(target,{id:0,name:'Workspace 1'},2,4,false).label,'Wallpaper for Workspace 1 on Monitor 0 (Broadway-0)');
	assert.deepEqual(bg.combobox_allow_only_supported_image_styles(target,1),[true,true,true,true,true,true,false]);
	assert.deepEqual(bg.combobox_allow_only_supported_image_styles(target,2),[true,true,true,true,true,true,true]);
});

test('folder shortcuts use guest XDG paths and MIME metadata, not host FS',async()=>{
	const fs={async readDir(dir){if(dir==='/usr/share/backgrounds/xfce')return ['a.png'];if(dir==='/home/user/.local/share/backgrounds')return ['x.txt'];throw Error('missing');},async stat(path){return {mimeType:path.endsWith('.png')?'image/png':'text/plain'};}};
	assert.deepEqual(await bg.find_background_directories(fs,{HOME:'/home/user'}),['/usr/share/backgrounds/xfce/darcy','/usr/share/backgrounds/xfce']);
});

test('normal close saves exact int geometry, maximized/fullscreen does not overwrite',async()=>{
	const {channel,writes}=fixture();
	assert.deepEqual(await main.xfdesktop_settings_default_size(channel),{width:-1,height:-1});
	await main.xfdesktop_settings_response(channel,{width:648,height:563,maximized:false,fullscreen:false});
	await main.xfdesktop_settings_response(channel,{width:1280,height:800,maximized:true,fullscreen:false});
	await main.xfdesktop_settings_response(channel,{width:1280,height:800,maximized:false,fullscreen:true});
	assert.deepEqual(writes,[['/last/window-width',{signature:'i',value:648}],['/last/window-height',{signature:'i',value:563}]]);
	assert.deepEqual(await main.xfdesktop_settings_default_size(channel),{width:648,height:563});
});

test('RGBA uses four typed double variants including integral endpoints',async()=>{
	const {bindings,writes}=fixture();
	await bindings.bind({widget:'color',property:'rgba',path:'/test/rgba',signature:'av',fallback:[0,0,0,1]});
	await bindings.change('color','rgba',[0,0.25,0.5,1]);
	assert.deepEqual(writes.at(-1),['/test/rgba',{signature:'av',value:[0,0.25,0.5,1].map(value=>({signature:'d',value}))}]);
});

test('real folder enumeration filters by bytes and changes the actual workspace property',async()=>{
	const {bindings,channel,writes}=fixture({[pathFor(0,'last-image')]:'/walls/b.png'});
	const snapshots=[], errors=[];
	const fs={
		async readDir(p){if(p==='/walls')return ['b.png','a.png','fake.png','folder'];throw Error('not found');},
		async stat(p){return {directory:p.endsWith('/folder'),size:100};},
		async readFile(p){return p.endsWith('fake.png')?new TextEncoder().encode('not an image'):Uint8Array.of(137,80,78,71,13,10,26,10);},
		async openUrl(){throw Error('no browser decoder in Node');},
	};
	let windows=[];let notify=()=>{};
	const services={fs,env:{HOME:'/home/user'},thumbnails:{async lookup(){return undefined;}},
		display:{monitors:()=>[{id:'viewport',x:0,y:0,width:1280,height:800,scale:1,primary:true}],activeMonitor:()=>'viewport',subscribe:()=>()=>{}},
		windows:{getWorkspace:()=>0,list:()=>windows,listWorkspaces:()=>[{id:0,name:'Workspace 1'}],subscribe:fn=>{notify=fn;return ()=>{};}}
	};
	const state=new bg.BackgroundSettings(bindings,services,{pid:42,title:'Desktop'},s=>snapshots.push(structuredClone(s)),e=>errors.push(e));
	await state.xfdesktop_background_settings_init();
	await new Promise(resolve=>setTimeout(resolve,10));
	// The Broadway patch: nothing is bound and the header is empty until the
	// window of this pid with the dialog's title is listed.
	assert.equal(snapshots.at(-1).label,'');
	assert.deepEqual(snapshots.at(-1).rows,[]);
	windows=[{id:'w9',pid:41,title:'Desktop',x:0,y:0,width:600,height:500,workspace:0,sticky:false,maximized:false}];
	notify({type:'added',window:windows[0]});
	await new Promise(resolve=>setTimeout(resolve,10));
	assert.deepEqual(snapshots.at(-1).rows,[]);
	windows=[...windows,{id:'w1',pid:42,title:'Desktop',x:0,y:0,width:600,height:500,workspace:0,sticky:false,maximized:false}];
	notify({type:'added',window:windows[1]});
	await new Promise(resolve=>setTimeout(resolve,20));
	assert.equal(snapshots.at(-1).label,'Wallpaper for my desktop');
	assert.deepEqual(snapshots.at(-1).rows.map(r=>r.filename),['/walls/a.png','/walls/b.png']);
	assert.equal(snapshots.at(-1).selected,'/walls/b.png');
	await state.select('/walls/a.png');
	assert.deepEqual(writes.at(-1),[pathFor(0,'last-image'),{signature:'s',value:'/walls/a.png'}]);
	assert.equal(await channel.getProperty(pathFor(0,'last-image')),'/walls/a.png');
	await state.xfdesktop_background_settings_destroy();
	assert.deepEqual(errors,[]);
});
