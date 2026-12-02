// Client-side decorations of a Thunar window: misc-use-csd read once by
// thunar_window_init (thunar-window.c:1010, 1218-1232) and
// thunar_window_csd_update (thunar-window.c:2080), which the menubar
// toggle calls again (thunar-window.c:4521).
// Run: node --test src/xfce/thunar/tests/window-csd.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
// registers the .ts loader for the vgtk and Thunar sources
import '../../../vgtk/tests/vgtk.test-env.mjs';

// the table, selector and event model of the tree view tests: the view
// builds GtkTreeViews and the header bar classifies presses by selector
const {installDom}=createRequire(import.meta.url)('../../../vgtk/tests/treeViewDom.cjs');
const document=installDom();
globalThis.CustomEvent=class extends globalThis.Event{constructor(type,init={}){super(type,init);this.detail=init.detail;}};
Object.assign(document,{location:{origin:'http://localhost'},baseURI:'http://localhost/'});
const click=element=>element.dispatchEvent(new globalThis.MouseEvent('click',{bubbles:true}));

const {thunarWindowCsdPlacement,DEFAULT_LOCATION_BAR_MARGIN,CSD_LOCATION_BAR_MARGIN}=await import('../thunar-window-csd.ts');

test('csd_update: the visible menubar goes into the header bar, else the location toolbar',()=>{
	assert.equal(DEFAULT_LOCATION_BAR_MARGIN,5);
	assert.equal(CSD_LOCATION_BAR_MARGIN,15);
	assert.deepEqual(thunarWindowCsdPlacement(true),{inHeaderBar:'menubar',belowHeaderBar:'location-toolbar',locationBarMargin:5});
	assert.deepEqual(thunarWindowCsdPlacement(false),{inHeaderBar:'location-toolbar',belowHeaderBar:'menubar',locationBarMargin:15});
});

const tick=()=>new Promise(r=>setImmediate(r));
async function worker(useCsd){
	const {createThunarWindowWorker}=await import('../thunar-window.ts');
	const children={'/home/xfce':[]};
	const values=new Map([['/misc-use-csd',useCsd]]);
	const channel={
		async hasProperty(key){return values.has(key)},getCached(key){return values.get(key)},
		async getProperty(key){return values.get(key)},async prefetch(){},
		async setProperty(key,value){values.set(key,value)},connect(){return 1},disconnect(){},
	};
	const lookups=[];
	const messages=[];
	const services={
		env:{HOME:'/home/xfce'},
		fs:{async stat(path){if(!children[path])throw Object.assign(Error('missing'),{code:'ENOENT'});return {directory:true,size:0,mtime:1}},async readDir(path){return children[path]??[]},async readFile(){throw Error('missing')},watch(){return()=>{}}},
		xfconf:{channel:()=>channel},
		display:{monitors:()=>[{id:'m',scale:1}],activeMonitor:()=>'m',subscribe:()=>()=>{}},
		icons:{lookup:async(name,size,_scale,options)=>{lookups.push([name,size,options?.symbolic===true]);return {url:'icon:'+name,symbolic:false}},subscribe:()=>()=>{}},
		launcher:{openUri:async()=>{}},
	};
	const program=await createThunarWindowWorker({id:'csd-window',services,send:(type,payload)=>messages.push({type,payload})});
	await program.receive({type:'window-init',payload:'/home/xfce'});await tick();await tick();
	values.set('/misc-use-csd',!useCsd);
	return {program,messages,lookups};
}

test('the worker reads misc-use-csd at window creation and resolves the window button icons',async()=>{
	const on=await worker(true);
	try{
		assert.equal(on.program.clientDecorated,true);
		const icons=on.messages.filter(m=>m.type==='window-settings').at(-1).payload.icons;
		assert.equal(icons['window-minimize'],'icon:window-minimize-symbolic');
		assert.equal(icons['window-maximize'],'icon:window-maximize-symbolic');
		assert.equal(icons['window-restore'],'icon:window-restore-symbolic');
		assert.equal(icons['window-close'],'icon:window-close-symbolic');
		// GTK_ICON_SIZE_MENU, symbolic
		assert.deepEqual(on.lookups.find(l=>l[0]==='window-close-symbolic'),['window-close-symbolic',16,true]);
		// a later change of the preference does not touch this window
		assert.equal(on.program.clientDecorated,true);
	}finally{await on.program.dispose()}
	const off=await worker(false);
	try{
		assert.equal(off.program.clientDecorated,false);
		const icons=off.messages.filter(m=>m.type==='window-settings').at(-1).payload.icons;
		assert.equal('window-close' in icons,false);
	}finally{await off.program.dispose()}
});

test('the view puts the menubar or the location toolbar in the header bar',async()=>{
	const {createThunarWindowView}=await import('../thunar-window.view.ts');
	const open=clientDecorated=>{
		const root=document.createElement('div');document.body.append(root);
		const sent=[],frame={bound:0,actions:[]};
		root.addEventListener('vgtk:client-titlebar',event=>{frame.bound++;event.detail.state({maximized:false});frame.report=event.detail.state;event.detail.release=()=>{frame.bound--};});
		root.addEventListener('vgtk:window-action',event=>{frame.actions.push(event.detail.action);event.preventDefault();});
		const view=createThunarWindowView({id:'v',root,send:(type,payload)=>sent.push(type),requestClose(){},...(clientDecorated?{clientDecorated:true}:{})});
		return {root,view,sent,frame,window:root.children[0]};
	};
	const settings=menubar=>({type:'window-settings',payload:{menubar,statusbar:true,showHidden:false,separator:170,toolbar:'back:1,forward:1,location-bar:1',smallIcons:false,shortcutIconSize:24,
		icons:{'window-close':'icon:close'},toolbarIconSurfaces:{},toolbarIconSymbolic:{},locationIcon:'',locationStyle:'ThunarLocationEntry',locationButtons:[]}});
	const cls=(element,name)=>element.classList.contains(name);

	const plain=open(false);
	try{
		assert.equal(plain.window.children.some(c=>cls(c,'g-headerbar')),false);
		assert.equal(plain.frame.bound,0);
		assert.deepEqual(plain.window.children.slice(0,2).map(c=>cls(c,'g-menubar')?'menubar':cls(c,'g-toolbar')?'toolbar':'other'),['menubar','toolbar']);
	}finally{plain.view.dispose();plain.root.remove()}

	const csd=open(true);
	try{
		const [bar,below]=csd.window.children;
		assert.equal(cls(csd.window,'csd'),true);
		assert.equal(cls(bar,'g-headerbar'),true);
		assert.equal(csd.frame.bound,1);
		assert.equal(cls(bar,'titlebar'),true);
		assert.equal(bar.dataset.vgtkWindowButtons,':minimize,maximize,close');
		const title=()=>bar.children[1].children[0];
		const location=()=>bar.children[1].children[0];
		// menubar visible: menubar is the custom title, the toolbar below
		assert.equal(cls(title(),'g-menubar'),true);
		assert.equal(cls(below,'g-toolbar'),true);
		csd.view.receive(settings(false));
		assert.equal(cls(title(),'g-toolbar'),true);
		assert.equal(cls(csd.window.children[1],'g-menubar'),true);
		assert.equal(csd.window.children[1].hidden,true);
		// the location bar gets 15px margins in the header bar
		const locationBar=[...location().querySelectorAll('div')].find(d=>d.style.marginInlineStart==='15px');
		assert.ok(locationBar);
		assert.equal(locationBar.style.marginInlineEnd,'15px');
		csd.view.receive(settings(true));
		assert.equal(cls(title(),'g-menubar'),true);
		assert.equal(cls(csd.window.children[1],'g-toolbar'),true);
		assert.equal([...csd.window.children[1].querySelectorAll('div')].some(d=>d.style.marginInlineStart==='15px'),false);
		// the window buttons ask the frame; the maximized state reaches the window
		for(const button of bar.querySelectorAll('button'))click(button);
		assert.deepEqual(csd.frame.actions,['minimize','toggle-maximize','close']);
		csd.frame.report({maximized:true});
		assert.equal(cls(csd.window,'maximized'),true);
	}finally{csd.view.dispose();csd.root.remove()}
	assert.equal(csd.frame.bound,0);
});
