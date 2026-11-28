import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ApplicationsPageView,FavoritesPage,RecentPage,SearchPageView,Column,defaultButtonOrder} from './plugins/whiskermenu/page.ts';
import {StringList} from './plugins/whiskermenu/settings-values.ts';
import {centerWindow,moveWindow,setSize,updateLayout,buttonLayout,resizerDeltas,Edge,remoteEventIgnored,clampPosition} from './plugins/whiskermenu/window-model.ts';
import {popupWhiskermenuMain,listInstances} from './plugins/whiskermenu/popup-whiskermenu.ts';
import {WhiskerMenuPlugin} from './plugins/whiskermenu/whiskermenu.ts';

function memoryFs(files={},executables=[]){
	const data=new Map(Object.entries(files).map(([k,v])=>[k,typeof v==='string'?new TextEncoder().encode(v):v]));
	const dirs=()=>{const set=new Set(['/']);for(const path of [...data.keys(),...executables]){const parts=path.split('/');for(let i=2;i<parts.length;i++)set.add(parts.slice(0,i).join('/'));}return set;};
	return {data,
		async readFile(path){if(!data.has(path))throw Error('ENOENT '+path);return data.get(path);},
		async readDir(path){if(!dirs().has(path))throw Error('ENOENT');const out=new Set();for(const key of [...data.keys(),...executables])if(key.startsWith(path+'/'))out.add(key.slice(path.length+1).split('/')[0]);return [...out];},
		async stat(path){if(data.has(path)||executables.includes(path))return {size:0,mtime:0,directory:false,executable:executables.includes(path)};if(dirs().has(path))return {size:0,mtime:0,directory:true};throw Error('ENOENT '+path);},
		async writeFile(path,bytes){data.set(path,bytes);},async writeFileAtomic(path,bytes){data.set(path,bytes);},
		async mkdir(){},async unlink(path){if(!data.delete(path))throw Error('ENOENT');},
		async copy(from,to,options){if(!data.has(from))throw Error('ENOENT');if(options?.overwrite===false&&data.has(to))throw Error('EEXIST');data.set(to,data.get(from));},
		async openUrl(path){return {url:'url:'+path,releaseId:path};},releaseUrl(){},watch(){return ()=>{};},
		text(path){return new TextDecoder().decode(data.get(path));},
	};
}


// GtkListStore semantics: row signals after the change, paths as index arrays
class FakeStore {
	constructor(){this.rows=[];this.handlers={};this.next=1;}
	connect(name,callback){(this.handlers[name]??=[]).push(callback);}
	emit(name,...args){for(const callback of this.handlers[name]??[])callback(this,...args);}
	getRows(){return this.rows.map(row=>row.iter);}
	getIter(path){return this.rows[path[0]]?.iter;}
	getPath(iter){return [this.rows.findIndex(row=>row.iter===iter)];}
	get(iter,column){return this.rows.find(row=>row.iter===iter).values[column];}
	set(iter,column,value){this.rows.find(row=>row.iter===iter).values[column]=value;this.emit('row-changed',this.getPath(iter),iter);}
	append(values){return this.insert(-1,values);}
	insert(position,values){const iter={id:this.next++};this.rows.splice(position<0?this.rows.length:position,0,{iter,values:[...values]});this.emit('row-inserted',this.getPath(iter),iter);return iter;}
	remove(iter){const path=this.getPath(iter);this.rows.splice(path[0],1);this.emit('row-deleted',path);}
	moveAfter(iter){const path=this.getPath(iter);const [row]=this.rows.splice(path[0],1);this.rows.unshift(row);}
	clear(){while(this.rows.length)this.remove(this.rows.at(-1).iter);}
}
class FakeView {
	constructor(iconView){this.iconView=iconView;this.handlers=null;this.model=null;this.selected=null;this.drag=null;this.dest=false;this.size=0;this.tooltips=true;}
	getModel(){return this.model;}setModel(m){this.model=m;}unsetModel(){this.model=null;}
	getCursor(){return this.selected;}getPathAtPos(x,y){return this.model&&y<this.model.getRows().length?[y]:null;}
	getSelectedPath(){return this.selected;}isPathSelected(p){return this.selected?.[0]===p[0];}
	activatePath(p){this.handlers.activated(p);}scrollToPath(){}selectPath(p){this.selected=p;}setCursor(p){this.selected=p;}
	setFixedHeightMode(){}setSelectionMode(mode){this.mode=mode;}hideTooltips(){this.tooltips=false;}showTooltips(){this.tooltips=true;}
	clearSelection(){this.selected=null;}collapseAll(){}
	setDragSource(r){this.drag=r;}setDragDest(){this.dest=true;}unsetDragSource(){this.drag=null;}unsetDragDest(){this.dest=false;}
	reloadIconSize(size){this.size=size;}scrollToTop(){}destroy(){}
}
class FakeButton {
	constructor(icon,text){this.icon=icon;this.text=text;this.active=false;this.group=new Set([this]);this.callbacks=[];this.visible=true;}
	getActive(){return this.active;}
	setActive(active){if(!active||this.active)return;for(const b of this.group)if(b!==this&&b.active){b.active=false;b.callbacks.forEach(c=>c());}this.active=true;this.callbacks.forEach(c=>c());}
	joinGroup(other){this.group=other.group;this.group.add(this);}
	reloadIconSize(size,showName){this.size=size;this.showName=showName;}
	onToggled(c){this.callbacks.push(c);}setVisible(v){this.visible=v;}destroy(){}
}
const launcher=(id,name)=>({id,icon:'icon:'+id,text:'<b>'+name+'</b>',tooltip:name,displayName:name,uri:'file:///usr/share/applications/'+id,actions:[{name:'New Window',icon:''}],autostart:false});
function fakeWindow(settings={}){
	const sent=[],menus=[];
	const window={
		factory:{createButton:(i,t)=>new FakeButton(i,t),createView:icon=>new FakeView(icon),createScroller:()=>({setView(){},destroy(){}}),newStore:()=>new FakeStore(),popupMenu:(items,event,done)=>menus.push({items,done})},
		settings:()=>({viewMode:1,recentItemsMax:10,favoritesInRecent:false,...settings}),
		send:(event,value)=>sent.push([event,value]),hidden:0,hide(){this.hidden++;},setChildHasFocus(){},
		favorites:new StringList(null,'/favorites',[]),recent:new StringList(null,'/recent',[]),
		getActivePage:()=>window.search,getFavorites:()=>window.favoritesPage,getRecent:()=>window.recentPage,getApplications:()=>window.applications,
		getSearchText:()=>window.text??'',setCategories(buttons){this.buttons=buttons;},setItems(){window.favoritesPage.setMenuItems();window.recentPage.setMenuItems();window.search.setMenuItems();},
		setLoaded(){this.loaded=true;},unsetItems(){},showFavorites(){this.shownFavorites=(this.shownFavorites??0)+1;},
		sent,menus,
	};
	window.favoritesPage=new FavoritesPage(window);
	window.recentPage=new RecentPage(window);
	window.applications=new ApplicationsPageView(window);
	window.search=new SearchPageView(window,visible=>{window.message=visible;});
	return window;
}
const menu=(favorites,recent)=>({valid:true,launchers:[launcher('a.desktop','Alpha'),launcher('b.desktop','Beta'),launcher('c.desktop','Gamma')],
	categories:[{icon:'all',text:'All Applications',tooltip:null,hasSeparators:false,tree:false,rows:[{kind:'launcher',id:'a.desktop'},{kind:'launcher',id:'b.desktop'},{kind:'launcher',id:'c.desktop'}]},
		{icon:'office',text:'Office',tooltip:null,hasSeparators:true,tree:false,rows:[{kind:'launcher',id:'b.desktop'},{kind:'separator'}]}],favorites,recent});
const ids=model=>model.getRows().map(iter=>model.get(iter,Column.COLUMN_LAUNCHER));

test('favorites: missing ids leave the list, rows track the list, sort and context menu',()=>{
	const window=fakeWindow();
	window.applications.loadContents(menu(['c.desktop','gone.desktop','a.desktop'],[]));
	assert.ok(window.loaded);
	assert.equal(window.buttons.length,1);
	const favorites=window.favoritesPage;
	assert.deepEqual([...window.favorites.values()],['c.desktop','a.desktop']);
	assert.ok(window.favorites.isModified());
	assert.deepEqual(ids(favorites.getView().getModel()),['launcher:c.desktop','launcher:a.desktop']);
	favorites.add(window.applications.find('b.desktop'));
	assert.deepEqual([...window.favorites.values()],['c.desktop','a.desktop','b.desktop']);
	favorites.remove(window.applications.find('c.desktop'));
	assert.deepEqual([...window.favorites.values()],['a.desktop','b.desktop']);
	// a drag reorder inserts at the drop position, then deletes the source
	favorites.getView().handlers.rowMoved([1],0);
	assert.deepEqual([...window.favorites.values()],['b.desktop','a.desktop']);
	// the context menu of a favorite, from the secondary button
	assert.equal(favorites.getView().handlers.buttonPress({button:2,x:0,y:0}),true);
	const labels=window.menus.at(-1).items.map(item=>item.separator?'-':item.label);
	assert.deepEqual(labels,['Beta','-','New Window','-','Remove from Favorites','Add to Desktop','Add to Panel','Add to Autostart','-','Edit Application...','Hide Application','-','Sort Alphabetically A-Z','Sort Alphabetically Z-A']);
	window.menus.at(-1).items.find(item=>item.label==='Sort Alphabetically A-Z').activate();
	assert.deepEqual([...window.favorites.values()],['a.desktop','b.desktop']);
	window.menus.at(-1).items.find(item=>item.label==='Sort Alphabetically Z-A').activate();
	assert.deepEqual([...window.favorites.values()],['b.desktop','a.desktop']);
	window.menus.at(-1).items.find(item=>item.label==='Add to Panel').activate();
	assert.deepEqual(window.sent.at(-1),['add-panel','b.desktop']);
	// activating a favorite runs it and keeps it out of recent
	favorites.getView().activatePath([0]);
	assert.deepEqual(window.sent.at(-1),['run',{key:'launcher:b.desktop'}]);
	assert.equal(window.recent.size(),0);
	assert.equal(window.hidden,1);
	assert.equal(favorites.getView().drag,true);
});

test('recent: prepend, move to front, max and clear',()=>{
	const window=fakeWindow({recentItemsMax:2});
	window.applications.loadContents(menu([],['a.desktop']));
	const recent=window.recentPage;
	recent.add(window.applications.find('b.desktop'));
	assert.deepEqual([...window.recent.values()],['b.desktop','a.desktop']);
	recent.add(window.applications.find('a.desktop'));
	assert.deepEqual([...window.recent.values()],['a.desktop','b.desktop']);
	assert.deepEqual(ids(recent.getView().getModel()),['launcher:a.desktop','launcher:b.desktop']);
	recent.add(window.applications.find('c.desktop'));
	assert.deepEqual([...window.recent.values()],['c.desktop','a.desktop']);
	assert.equal(recent.getView().getModel().getRows().length,2);
	recent.getView().handlers.buttonPress({button:2,x:0,y:0});
	window.menus.at(-1).items.find(item=>item.label==='Clear Recently Used').activate();
	assert.equal(window.recent.size(),0);
	assert.equal(recent.getView().getModel().getRows().length,0);
	// an action of the context menu runs the launcher's desktop action
	window.applications.getView().handlers.buttonPress({button:2,x:0,y:1});
	window.menus.at(-1).items.find(item=>item.label==='New Window').activate();
	assert.deepEqual(window.sent.at(-1),['run',{key:'launcher:b.desktop',action:0}]);
	assert.deepEqual([...window.recent.values()],['b.desktop']);
});

test('applications categories, search page results and activation',()=>{
	const window=fakeWindow();
	window.applications.loadContents(menu([],[]));
	const applications=window.applications;
	applications.getButton().setActive(true);
	assert.equal(applications.getView().getModel().getRows().length,3);
	window.buttons[0].setActive(true);
	assert.deepEqual(ids(applications.getView().getModel()),['launcher:b.desktop',null]);
	const search=window.search;
	search.setFilter('be');
	assert.equal(window.sent.at(-1)[0],'search');
	assert.equal(window.sent.at(-1)[1].text,'be');
	window.text='be';
	search.activateSelected();
	search.results('be',[{key:'run',icon:'',text:'Run be',tooltip:null,launcher:null},{key:'launcher:b.desktop',icon:'',text:'Beta',tooltip:'Beta',launcher:'b.desktop'}],false,true,true);
	assert.deepEqual(window.sent.at(-1),['run',{key:'run'}]);
	assert.equal(search.getView().mode,'browse');
	search.results('stale',[],true,true,true);
	assert.equal(window.message,false);
	assert.deepEqual(defaultButtonOrder(2),['applications','favorites','recent']);
	// an invalid menu loads again on the next show
	applications.invalidate();
	assert.equal(applications.load(),false);
	assert.deepEqual(window.sent.at(-1),['load',undefined]);
});

test('window geometry, layout plan, button layout and resizers',()=>{
	const monitor={x:0,y:0,width:800,height:600};
	const geometry={x:700,y:550,width:1,height:1};
	assert.equal(setSize(geometry,monitor,450,500),true);
	assert.equal(setSize(geometry,monitor,450,500),false);
	moveWindow(geometry,monitor);
	assert.deepEqual(geometry,{x:350,y:100,width:450,height:500});
	centerWindow(geometry,monitor);
	assert.deepEqual([geometry.x,geometry.y],[175,50]);
	assert.equal(setSize(geometry,monitor,5000,2),true);
	assert.deepEqual([geometry.width,geometry.height],[800,10]);
	const flags={ltr:true,categoriesHorizontal:false,categoriesAlternate:false,searchAlternate:false,commandsAlternate:false,profileAlternate:false,profileShape:0,categoryShowName:true};
	const plain=updateLayout(flags);
	assert.deepEqual(plain.vboxOrder,['title','search','contents']);
	assert.equal(plain.categoriesClass,'right');
	assert.equal(plain.panelsFirst,true);
	assert.deepEqual(plain.titleOrder,{picture:0,username:1,commands:2});
	const alt=updateLayout({...flags,categoriesAlternate:true,commandsAlternate:true,searchAlternate:true,profileAlternate:true,profileShape:2});
	assert.deepEqual(alt.vboxOrder,['contents','search','title']);
	assert.equal(alt.categoriesClass,'left');
	assert.equal(alt.commandsFirst,true);
	assert.equal(alt.titleVisible,false);
	assert.equal(alt.sizeGroup,true);
	assert.equal(updateLayout({...flags,categoriesHorizontal:true}).categoriesClass,'top');
	assert.equal(updateLayout({...flags,ltr:false}).commandsReversed,true);
	const icon=buttonLayout({titleVisible:false,iconVisible:true,singleRow:false},48,1,32,0,0);
	assert.deepEqual([icon.square,icon.pixelSize,icon.small,icon.iconExpand],[48,32,false,true]);
	const single=buttonLayout({titleVisible:false,iconVisible:true,singleRow:true},48,2,16,0,0);
	assert.deepEqual([single.square,single.pixelSize,single.small],[24,16,true]);
	const deskbar=buttonLayout({titleVisible:true,iconVisible:true,singleRow:false},200,1,24,2,60);
	assert.deepEqual([deskbar.orientation,deskbar.labelExpand,deskbar.square],['horizontal',false,-1]);
	assert.deepEqual(resizerDeltas(Edge.TopLeft),{x:1,y:1,width:-1,height:-1,cursor:'nwse-resize'});
	assert.deepEqual(resizerDeltas(Edge.Right),{x:0,y:0,width:1,height:0,cursor:'ew-resize'});
	assert.equal(remoteEventIgnored(1000,1100),true);
	assert.equal(remoteEventIgnored(1000,1300),false);
	assert.equal(clampPosition(7),2);
});

test('xfce4-popup-whiskermenu lists instances and sends PluginEvent',async()=>{
	const props={'/panels':[1,2],'/panels/panel-1/plugin-ids':[4,5],'/panels/panel-2/plugin-ids':[9],'/plugins/plugin-4':'whiskermenu','/plugins/plugin-5':'clock','/plugins/plugin-9':'whiskermenu'};
	const channel={getProperty:async path=>props[path]};
	let out='',err='';
	const output={out:t=>{out+=t;},err:t=>{err+=t;}};
	assert.equal(await listInstances(channel,output),0);
	assert.equal(out,'4\n9\n');
	const calls=[];
	const bus={call:async(...args)=>{calls.push(args);return [true];}};
	assert.equal(await popupWhiskermenuMain(['xfce4-popup-whiskermenu','-p'],channel,bus,output),0);
	assert.deepEqual(calls[0],['org.xfce.Panel','/org/xfce/Panel','org.xfce.Panel','PluginEvent','ssv',['whiskermenu','popup',{signature:'i',value:1}]]);
	await popupWhiskermenuMain(['xfce4-popup-whiskermenu','--center','--instance=9'],channel,bus,output);
	assert.deepEqual(calls[1][5],['whiskermenu-9','popup',{signature:'i',value:2}]);
	assert.equal(await popupWhiskermenuMain(['x','--bogus'],channel,bus,output),1);
	assert.match(err,/Unknown option/);
	out='';await popupWhiskermenuMain(['x','-V'],channel,bus,output);
	assert.match(out,/^xfce4-whiskermenu-plugin 2\.10\.1/);
});

function services(fs,menuTree){
	const spawned=[],bus=[];
	return {spawned,bus,services:{fs,env:{HOME:'/home/user',USER:'user',PATH:'/usr/bin'},
		garcon:{async load(path){if(path)throw Error('no settings menu');return menuTree;},async listApplications(){return [];},subscribe(){return ()=>{};}},
		icons:{async lookup(name,size){return name==='xfce4-whiskermenu'?undefined:{url:name+'@'+size};},subscribe(){return ()=>{};},setTheme(){}},
		launcher:{async spawn(argv){spawned.push(argv);return 1;},async launch(){},async openUri(){}},
		bus:{async call(...args){bus.push(args);return [];}}}};
}

test('the worker plugin: init, menu, run, save, popup, autostart, hide and add to desktop',async()=>{
	const desktop='[Desktop Entry]\nType=Application\nName=Alpha\nExec=alpha %U\n';
	const fs=memoryFs({'/usr/share/applications/alpha.desktop':desktop,'/etc/passwd':'user:x:1000:1000:Ada Lovelace,,,:/home/user:/bin/sh\n',
		'/home/user/.config/xfce4/panel/whiskermenu-3.rc':'favorites=alpha.desktop\nbutton-icon=xfce4-whiskermenu\n'},['/usr/bin/alpha','/usr/bin/xfce-open']);
	const tree={id:'root',name:'Applications',children:[{kind:'menu',id:'a',name:'Accessories',children:[{kind:'item',entry:{id:'alpha.desktop',path:'/usr/share/applications/alpha.desktop',name:'Alpha',exec:'alpha %U',categories:[],keywords:[],actions:[{id:'x',name:'Extra',exec:'alpha --extra'}]}}]}]};
	const {services:s,spawned,bus}=services(fs,tree);
	const messages=[],writes=[];
	const whisker=new WhiskerMenuPlugin(s,3,m=>messages.push(m),()=>{},async(property,value,signature)=>{writes.push([property,value,signature]);});
	await whisker.init({},{size:48,nrows:1,iconSize:24,mode:0});
	await whisker.whenMenuBuilt();
	// the rc file migrated into xfconf and was removed; the old icon was replaced
	assert.ok(writes.some(([p,v])=>p==='/favorites'&&v.join()==='alpha.desktop'));
	assert.ok(!fs.data.has('/home/user/.config/xfce4/panel/whiskermenu-3.rc'));
	assert.ok(writes.some(([p,v])=>p==='/button-icon'&&v==='org.xfce.panel.whiskermenu'));
	const state=await whisker.snapshot();
	assert.equal(state.profile.username,'<b><big>Ada Lovelace</big></b>');
	assert.equal(state.buttonIcon,'org.xfce.panel.whiskermenu@24');
	assert.equal(state.commands.length,11);
	const menuMessage=messages.find(m=>m.kind==='menu');
	assert.equal(menuMessage.menu.valid,true);
	assert.deepEqual(menuMessage.menu.launchers.map(l=>l.id),['alpha.desktop']);
	assert.deepEqual(menuMessage.menu.categories.map(c=>c.text),['All Applications','Accessories']);
	assert.deepEqual(menuMessage.menu.favorites,['alpha.desktop']);
	// run a launcher and one of its desktop actions
	await whisker.handle('run',JSON.stringify({key:'launcher:alpha.desktop'}));
	await whisker.handle('run',JSON.stringify({key:'launcher:alpha.desktop',action:0}));
	assert.deepEqual(spawned,[['alpha'],['alpha','--extra']]);
	// search, then run the matched search action
	await whisker.handle('search',JSON.stringify({text:'?kittens',favorites:{data:['alpha.desktop'],orderUnchanged:false},recent:{data:[],orderUnchanged:false}}));
	const result=messages.findLast(m=>m.kind==='search');
	assert.equal(result.rows[0].key,'action:1');
	await whisker.handle('run',JSON.stringify({key:'action:1'}));
	assert.deepEqual(spawned.at(-1),['xfce-open','--launch','WebBrowser','https://duckduckgo.com/?q=kittens']);
	// hide saves the view's lists
	await whisker.handle('save',JSON.stringify({recent:['alpha.desktop']}));
	assert.deepEqual(writes.at(-1),['/recent',['alpha.desktop'],'as']);
	// popup: an int32 position, the int64 of --plugin-event is at the button
	assert.equal(whisker.remoteEvent('popup',1),true);
	assert.deepEqual(messages.at(-1),{kind:'popup',position:1});
	whisker.remoteEvent('popup',2n);
	assert.deepEqual(messages.at(-1),{kind:'popup',position:0});
	assert.equal(whisker.remoteEvent('other',0),false);
	// autostart
	await whisker.handle('autostart',JSON.stringify({id:'alpha.desktop',enabled:true}));
	assert.equal(fs.text('/home/user/.config/autostart/alpha.desktop'),desktop);
	assert.deepEqual(messages.at(-1),{kind:'autostart',id:'alpha.desktop',value:true});
	// hide application asks first, then writes Hidden=true to the user copy
	const hiding=whisker.handle('hide-launcher',JSON.stringify('alpha.desktop'));
	await new Promise(resolve=>setTimeout(resolve,0));
	const confirm=messages.findLast(m=>m.kind==='confirm');
	assert.equal(confirm.primary,'Are you sure you want to hide "Alpha"?');
	await whisker.handle('confirm-response',JSON.stringify({serial:confirm.serial,accept:true}));
	await hiding;
	assert.match(fs.text('/home/user/.local/share/applications/alpha.desktop'),/Hidden=true/);
	assert.deepEqual(messages.at(-1),{kind:'invalidate'});
	// add to desktop, add to panel, edit
	await whisker.handle('add-desktop',JSON.stringify('alpha.desktop'));
	assert.equal(fs.text('/home/user/Desktop/alpha.desktop'),desktop);
	await whisker.handle('add-desktop',JSON.stringify('alpha.desktop'));
	assert.equal(messages.at(-1).primary,'Unable to add launcher to desktop.');
	await whisker.handle('add-panel',JSON.stringify('alpha.desktop'));
	assert.deepEqual(bus[0].slice(3),['AddNewItem','sas',['launcher',['alpha.desktop']]]);
	await whisker.handle('edit',JSON.stringify('alpha.desktop'));
	assert.deepEqual(spawned.at(-1),['xfce-desktop-item-edit','file:///usr/share/applications/alpha.desktop']);
	// a setting from the dialog is stored, and the reload hides the window
	await whisker.handle('setting',JSON.stringify({key:'viewMode',value:0,reload:true}));
	assert.deepEqual(writes.at(-1),['/view-mode',0,'i']);
	assert.equal(messages.at(-2).kind,'reload');
	await whisker.handle('button-style',JSON.stringify(2));
	assert.ok(writes.some(([p,v])=>p==='/show-button-title'&&v===true));
	await whisker.handle('command',JSON.stringify(0));
	assert.deepEqual(spawned.at(-1),['xfce4-settings-manager']);
	whisker.dispose();
});
