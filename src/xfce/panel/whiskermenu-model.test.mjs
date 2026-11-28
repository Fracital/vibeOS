import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Query,NO_MATCH,launcherScore} from './plugins/whiskermenu/query.ts';
import {SearchAction,expandReferences} from './plugins/whiskermenu/search-action.ts';
import {RunAction} from './plugins/whiskermenu/run-action.ts';
import {Launcher} from './plugins/whiskermenu/launcher.ts';
import {Category} from './plugins/whiskermenu/category.ts';
import {Settings,ViewMode} from './plugins/whiskermenu/settings.ts';
import {SearchModel} from './plugins/whiskermenu/search-page.ts';
import {ApplicationsModel,LoadStatus} from './plugins/whiskermenu/applications-page.ts';
import {Command,CommandStatus} from './plugins/whiskermenu/command.ts';
import {XfceRc,uriEscapeString,findProgramInPath} from './plugins/whiskermenu/whisker-util.ts';
import {elementIcon} from './plugins/whiskermenu/element.ts';

const entry=(id,name,extra={})=>({id,path:'/usr/share/applications/'+id,name,categories:[],keywords:[],exec:id.replace('.desktop',''),...extra});
const display={launcherShowName:true,launcherShowDescription:true,viewMode:ViewMode.ViewAsList};
const plugin=()=>{const calls=[];return {calls,reloadMenu:()=>calls.push('menu'),reloadButton:()=>calls.push('button')};};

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

test('query scores follow Query::match and match_as_characters',()=>{
	const q=new Query('fire');
	assert.equal(q.match('fire'),0x4);
	assert.equal(q.match('firefox'),0x8);
	assert.equal(q.match('web firefox'),0x10);
	assert.equal(q.match('campfire'),0x80);
	assert.equal(q.match('fi'),NO_MATCH);
	const words=new Query('web browser');
	assert.equal(words.match('the web and browser'),0x20);
	assert.equal(words.match('browser for the web'),0x40);
	assert.equal(new Query('gt').matchAsCharacters('gnome terminal'),0x100);
	assert.equal(new Query('gml').matchAsCharacters('gnome terminal'),0x200);
	assert.equal(new Query('').match('x'),NO_MATCH);
	const set=new Query();set.set('Ab');assert.equal(set.raw,'Ab');assert.equal(set.normalized,'ab');set.clear();assert.ok(set.empty());
});

test('launcher text, tooltip and search order of fields',()=>{
	const firefox=new Launcher(entry('firefox.desktop','Firefox',{genericName:'Web Browser',comment:'Browse <the> web',keywords:['internet'],icon:'firefox'}),display);
	assert.equal(firefox.getText(),'\u200e<b>Firefox</b>\n\u200eBrowse &lt;the&gt; web');
	assert.equal(firefox.getTooltip(),'Browse &lt;the&gt; web');
	assert.equal(firefox.search(new Query('fire')),0x8|0x400);
	assert.equal(firefox.search(new Query('web b')),0x8|0x800);
	assert.equal(firefox.search(new Query('internet')),0x4|0x2000);
	assert.equal(firefox.search(new Query('nothing')),NO_MATCH);
	assert.equal(launcherScore(firefox.getEntry(),new Query('fire')),0x8|0x400);
	const generic=new Launcher(entry('f.desktop','Firefox',{genericName:'Web Browser'}),{...display,launcherShowName:false,viewMode:ViewMode.ViewAsIcons});
	assert.equal(generic.getDisplayName(),'Web Browser');
	assert.equal(generic.getText(),'\u200eWeb Browser');
	assert.deepEqual(elementIcon('foo.PNG'),{kind:'themed',name:'foo'});
	assert.deepEqual(elementIcon('/x/y.png'),{kind:'file',path:'/x/y.png'});
	assert.deepEqual(new Launcher(entry('a.desktop','A'),display).getIcon(),{kind:'themed',name:'application-x-executable'});
});

test('search actions expand prefix codes and regex references',()=>{
	const modified=[];
	const web=new SearchAction(display,()=>modified.push(1),'Search the Web','?','xfce-open --launch WebBrowser https://duckduckgo.com/?q=%u',false);
	assert.equal(web.search(new Query('?  a b&c ')),1);
	assert.equal(web.getExpandedCommand(),'xfce-open --launch WebBrowser https://duckduckgo.com/?q=a%20b%26c');
	const man=new SearchAction(display,()=>{},'Man','#','man %s %S %% %x',false);
	man.search(new Query('#ls'));
	assert.equal(man.getExpandedCommand(),'man ls #ls % ');
	const uri=new SearchAction(display,()=>{},'Open URI','^(file|http|https):\\/\\/(.*)$','xfce-open \\0',true);
	assert.equal(uri.search(new Query('https://xfce.org')),utf8('^(file|http|https):\\/\\/(.*)$'));
	assert.equal(uri.getExpandedCommand(),'xfce-open https://xfce.org');
	assert.equal(uri.search(new Query('not a uri')),NO_MATCH);
	// an incomplete action matches with relevancy 0, as upstream returns false
	assert.equal(new SearchAction(display,()=>{},'Empty','','',false).search(new Query('x')),0);
	assert.equal(expandReferences('\\1-\\g<2>\\n\\U\\1',/(a)(b)/.exec('ab')),'a-b\nA');
	assert.equal(expandReferences('\\q',/a/.exec('a')),null);
	web.setName('Web');assert.equal(modified.length,1);
	assert.ok(web.equals(new SearchAction(display,()=>{},'Other','?','xfce-open --launch WebBrowser https://duckduckgo.com/?q=%u',false)));
	assert.equal(uriEscapeString('é ~'),'é%20~');
});
const utf8=text=>new TextEncoder().encode(text).length;

test('run action needs the program in PATH',async()=>{
	const fs=memoryFs({},['/usr/bin/xterm']);
	const run=new RunAction(display);
	const query=new Query('xterm -e top');
	await run.prepare(fs,{PATH:'/usr/bin'},query);
	assert.equal(run.search(query),0xfff);
	assert.equal(run.getText(),'\u200e<b>Run xterm -e top</b>\n');
	const missing=new Query('nope');
	await run.prepare(fs,{PATH:'/usr/bin'},missing);
	assert.equal(run.search(missing),NO_MATCH);
	assert.equal(await findProgramInPath(fs,{PATH:':/usr/bin'},'xterm'),'/usr/bin/xterm');
});

test('categories build tree and list rows, dropping a trailing separator',()=>{
	const a=new Launcher(entry('a.desktop','Alpha'),display),b=new Launcher(entry('b.desktop','Beta'),display);
	const list=new Category({name:'Office',icon:'office'});
	list.appendItem(b);list.appendSeparator();list.appendItem(a);list.appendSeparator();
	assert.ok(list.hasSeparators());
	assert.deepEqual(list.getModel(),{tree:false,rows:[{kind:'launcher',id:'b.desktop'},{kind:'separator'},{kind:'launcher',id:'a.desktop'}]});
	const tree=new Category({name:'All'});
	const sub=new Category({name:'Sub & More'});sub.appendItem(a);
	tree.appendCategory(sub);tree.appendItem(b);
	const model=tree.getModel();
	assert.equal(model.tree,true);
	assert.equal(model.rows[0].kind,'category');
	assert.equal(model.rows[0].text,'Sub &amp; More');
	assert.deepEqual(model.rows[0].children,[{kind:'launcher',id:'a.desktop'}]);
	const sorted=new Category(null);sorted.appendItems([b,a]);sorted.sort();
	assert.deepEqual(sorted.getModel().rows.map(r=>r.id),['a.desktop','b.desktop']);
	assert.equal(new Category(null).getText(),'All Applications');
});

const garcon=(menus)=>({async load(path){const menu=menus[path??'default'];if(!menu)throw Error('no menu');return menu;},async listApplications(){return [];},subscribe(){return ()=>{};}});
const item=e=>({kind:'item',entry:e});

test('applications load the garcon menu, settings menu and the all category',async()=>{
	const tree={id:'root',name:'Applications',children:[
		{kind:'menu',id:'net',name:'Internet',icon:'net',children:[item(entry('web.desktop','Web')),{kind:'separator'},item(entry('mail.desktop','Mail'))]},
		{kind:'menu',id:'empty',name:'Empty',children:[]},
		{kind:'menu',id:'acc',name:'Accessories',children:[item(entry('calc.desktop','Calculator')),item(entry('hidden.desktop','Hidden',{tryExec:'missing-program'}))]},
	]};
	const settingsMenu={id:'s',name:'Settings',children:[item(entry('display.desktop','Display'))]};
	const contents=[];
	let settings={...display,customMenuFile:'',sortCategories:true};
	const model=new ApplicationsModel({services:{garcon:garcon({default:tree,'/etc/xdg/menus/xfce-settings-manager.menu':settingsMenu}),fs:memoryFs(),env:{PATH:'/usr/bin'}},rtl:false,settings:()=>settings,contents:loaded=>contents.push(loaded)});
	assert.equal(model.load(),false);
	assert.equal(model.getStatus(),LoadStatus.Loading);
	await model.whenLoaded();
	assert.deepEqual(contents,[true]);
	assert.equal(model.getStatus(),LoadStatus.Done);
	assert.deepEqual(model.getCategories().map(c=>c.getText()),['All Applications','Accessories','Internet']);
	assert.deepEqual(model.findAll().map(l=>l.getDesktopId()),['calc.desktop','display.desktop','mail.desktop','web.desktop']);
	assert.deepEqual(model.getCategories()[2].getModel().rows.map(r=>r.id),['mail.desktop','web.desktop']);
	assert.equal(model.find('hidden.desktop'),undefined);
	model.invalidate();
	assert.equal(model.getStatus(),LoadStatus.Invalid);
	// the tree view keeps the menu order and its separators
	settings={...settings,viewMode:ViewMode.ViewAsTree,sortCategories:false};
	model.load();model.invalidate();
	assert.equal(model.getStatus(),LoadStatus.ReloadRequired);
	await model.whenLoaded();
	assert.equal(model.getStatus(),LoadStatus.Invalid);
	const internet=model.getCategories()[1];
	assert.equal(internet.getText(),'Internet');
	assert.deepEqual(internet.getModel().rows,[{kind:'launcher',id:'web.desktop'},{kind:'separator'},{kind:'launcher',id:'mail.desktop'}]);
});

test('search results: actions by relevancy, recent and favorites first, fallback actions',async()=>{
	const settings=new Settings(plugin());
	const launchers=['firefox','files','fish'].map(id=>new Launcher(entry(id+'.desktop',id[0].toUpperCase()+id.slice(1)),settings));
	const run=new RunAction(settings);
	const search=new SearchModel(settings,run);
	search.setMenuItems(launchers);
	settings.recent.replace(['fish.desktop'],true);
	const names=result=>result.elements.map(e=>e.getText().replace(/<[^>]+>|\u200e/g,'').split('\n')[0]);
	const first=search.setFilter('f');
	assert.deepEqual(names(first),['Fish','Files','Firefox']);
	assert.equal(first.message,false);
	assert.equal(search.setFilter('f'),null);
	assert.deepEqual(names(search.setFilter('fi')),['Fish','Files','Firefox']);
	const none=search.setFilter('zzz');
	assert.equal(none.message,true);
	assert.deepEqual(names(none),['Man Pages','Search the Web','Search for Files','Wikipedia','Run in Terminal']);
	const web=search.setFilter('?cats');
	assert.equal(names(web)[0],'Search the Web');
	assert.equal(search.setFilter(null),null);
});

test('settings: defaults, xfconf delivery, reloads and prevent_invalid',async()=>{
	const p=plugin(),writes=[];
	const settings=new Settings(p);
	const channel={set:async(property,value,signature)=>{writes.push([property,value,signature]);},reset:async(property,recursive)=>{writes.push(['reset',property,recursive]);}};
	settings.loadBase(channel,{'show-button-icon':false,'show-button-title':false,favorites:['exo-web-browser.desktop','a.desktop','a.desktop'],'menu-width':5,'search-actions':1,'search-actions/action-0/name':'Only','search-actions/action-0/pattern':'=','search-actions/action-0/command':'calc %s','search-actions/action-0/regex':false});
	assert.deepEqual([...settings.favorites.values()],['xfce4-web-browser.desktop','a.desktop']);
	assert.equal(settings.menuWidth.value,10);
	assert.equal(settings.buttonIconVisible.value,true);
	assert.deepEqual(writes.at(-1),['/show-button-icon',true,'b']);
	assert.deepEqual(settings.searchActions.values().map(a=>a.getName()),['Only']);
	assert.equal(settings.command[3].get(),'xfce4-session-logout --logout --fast');
	p.calls.length=0;
	settings.update({'show-button-icon':true,'show-button-title':false,favorites:['b.desktop'],'menu-width':5,'view-mode':2,'command-lockscreen':'light-locker-command -l','search-actions':1,'search-actions/action-0/name':'Renamed','search-actions/action-0/pattern':'=','search-actions/action-0/command':'calc %s','search-actions/action-0/regex':false});
	assert.deepEqual([...settings.favorites.values()],['b.desktop']);
	assert.equal(settings.viewMode,ViewMode.ViewAsTree);
	assert.equal(settings.command[1].get(),'light-locker-command -l');
	assert.equal(settings.searchActions.at(0).getName(),'Renamed');
	assert.deepEqual(p.calls,['menu','menu']);
	// a save is echoed back once and ignored (StringList m_saved)
	settings.favorites.pushBack('c.desktop');settings.favorites.save();
	assert.deepEqual(writes.at(-1),['/favorites',['b.desktop','c.desktop'],'as']);
	p.calls.length=0;
	settings.update({'show-button-icon':true,'show-button-title':false,favorites:['b.desktop','c.desktop'],'menu-width':5,'view-mode':2,'command-lockscreen':'light-locker-command -l'});
	assert.deepEqual(p.calls,[]);
	// a removed property is reset to its default, once the own writes landed
	await settings.flush();
	settings.update({'show-button-icon':true});
	assert.deepEqual([...settings.favorites.values()],['xfce4-web-browser.desktop','xfce4-mail-reader.desktop','xfce4-file-manager.desktop','xfce4-terminal-emulator.desktop']);
	assert.equal(settings.searchActions.size(),6);
	settings.recentItemsMax.assign(0);settings.defaultCategory.assign(1);settings.preventInvalid();
	assert.equal(settings.defaultCategory.value,0);
	settings.categoryIconSize.assign(-1);settings.categoryShowName.assign(false);settings.preventInvalid();
	assert.equal(settings.categoryShowName.value,true);
});

test('settings migrate an old rc file and save the lists',()=>{
	const writes=[];
	const settings=new Settings(plugin());
	settings.loadBase({set:async(...args)=>{writes.push(args);},reset:async()=>{}},{});
	settings.loadRc(new XfceRc('favorites=a.desktop,b.desktop\nrecent=c.desktop\nload-hierarchy=true\nitem-icon-size=4\ndisplay-recent-default=true\nsearch-actions=1\n\n[action0]\nname=Calc\npattern==\ncommand=calc %s\nregex=false\n'),false);
	assert.deepEqual([...settings.favorites.values()],['a.desktop','b.desktop']);
	assert.equal(settings.viewMode,ViewMode.ViewAsTree);
	assert.equal(settings.sortCategories.value,false);
	assert.equal(settings.launcherIconSize.value,4);
	assert.equal(settings.defaultCategory.value,1);
	assert.equal(settings.searchActions.size(),7);
	const saved=Object.fromEntries(writes.map(([k,v])=>[k,v]));
	assert.deepEqual(saved['/favorites'],['a.desktop','b.desktop']);
	assert.deepEqual(saved['/recent'],['c.desktop']);
	assert.equal(saved['/search-actions'],7);
	assert.equal(saved['/search-actions/action-6/name'],'Calc');
	const defaults=new Settings(plugin());
	defaults.loadRc(new XfceRc('button-title=Menu\n'),true);
	assert.equal(defaults.buttonTitleDefault,'Menu');
});

test('commands check PATH and keep their status until set',async()=>{
	const settings=new Settings(plugin());
	const command=settings.command[0];
	const fs=memoryFs({},['/usr/bin/xfce4-settings-manager']);
	await command.check({services:{fs,env:{PATH:'/usr/bin'}}});
	assert.equal(command.getStatus(),CommandStatus.Valid);
	assert.equal(command.getTooltip(),'Settings Manager');
	command.set('missing --flag');
	assert.equal(command.getStatus(),CommandStatus.Unchecked);
	await command.check({services:{fs,env:{PATH:'/usr/bin'}}});
	assert.equal(command.getStatus(),CommandStatus.Invalid);
	assert.equal(settings.command[3].needsConfirm(true),true);
	assert.equal(settings.command[0].needsConfirm(true),false);
	const spawned=[];
	const ok=new Command(settings,'/c','/s','i','f','_X','run "a b"',true,'Failed.');
	await ok.spawn({services:{launcher:{spawn:async argv=>spawned.push(argv)}},error:()=>assert.fail()});
	assert.deepEqual(spawned,[['run','a b']]);
});
