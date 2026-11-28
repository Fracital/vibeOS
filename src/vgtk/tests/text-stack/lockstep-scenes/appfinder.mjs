// xfce4-appfinder text surfaces: expanded window (search entry, item list
// with names and comments, category pane, icon view, small and large item
// icon sizes, item context menu), Preferences (General tab with both icon
// size dropdowns, Custom Actions tab with the action editor) and the
// collapsed window with its completion popup.
const root='[data-native-port=appfinder]';
const prefs='[role=dialog][aria-label="Application Finder Preferences"],[role=dialog][aria-label=Preferences]';
const keys=[['/hide-category-pane','bool'],['/icon-view','bool'],['/item-icon-size','uint'],['/category-icon-size','uint'],['/text-beside-icons','bool']];
export default async function(c){
	const {tab,q}=c;
	const isOpen=()=>tab.eval(`!!${c.visible(root)}.length`);
	const menus=()=>tab.eval(`${c.visible('.g-menu')}.length`);
	const waitMenu=async(n=1)=>c.check(async()=>await menus()>=n,'menu '+n,8000);
	const escapeMenus=async()=>{for(let i=0;i<3&&await menus();i++){await tab.key('Escape');await c.settle(300);}};
	const prefsOpen=()=>tab.eval(`!!${c.visible(prefs)}.length`);
	const xfconf=args=>c.session(`return s.xfconfQuery(${q(['-c','xfce4-appfinder',...args])});`);
	const set=async(key,type,value)=>{const r=await xfconf(['-p',key]);const w=await xfconf(['-p',key,...(r.code===0?[]:['-n','-t',type]),'-s',String(value)]);if(w.code!==0)throw Error('xfconf '+key+' '+JSON.stringify(w));};
	const saved={};
	for(const [key] of keys){const r=await xfconf(['-p',key]);saved[key]=r.code===0?r.stdout.trim():null;}
	const restore=async()=>{for(const [key,type] of keys){if(saved[key]===null)await xfconf(['-p',key,'-r']);else await set(key,type,saved[key]);}};
	const close=async()=>{await escapeMenus();if(await prefsOpen())await c.clickText(prefs+' .g-button','Close',true);if(await isOpen())await c.closeWindow('appfinder');await c.check(async()=>!await isOpen(),'appfinder closed',10000);};
	const combo=async(selector,index,label)=>{
		const r=await tab.eval(`(()=>{const b=${c.visible(selector)}[${index}];const r=b?.getBoundingClientRect();return r&&{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
		if(!r)throw Error('combo '+selector+' '+index);
		await tab.click(r.x,r.y);await waitMenu();await c.settle(500);
		await c.shot(label);
		await escapeMenus();
	};
	await c.scene('appfinder-expanded',async step=>{
		await set('/hide-category-pane','bool','false');
		await set('/icon-view','bool','false');
		await c.launch(['xfce4-appfinder'],'appfinder');
		await c.settle(1500);
		await c.shot('list','appfinder');
		step.categories=await tab.eval(`${c.visible(root+' .g-paned .g-treeview')}.length`);
		// Pick two categories from the side pane, then back to All Applications.
		const names=await tab.eval(`${c.visible(root+' .g-paned .g-treeview')}[0]?.innerText.split('\\n').map(s=>s.trim()).filter(Boolean)`);
		step.categoryNames=names;
		for(const name of (names??[]).slice(1,3)){await c.clickText(root+' .g-treeview td span',name,true);await c.settle(900);await c.shot('category-'+name.replace(/\W+/g,'_'),'appfinder');}
		if(names?.[0])await c.clickText(root+' .g-treeview td span',names[0],true);
		await c.clickSelector(root+' .g-entry input');
		await c.type('mouse');
		await c.settle(1000);
		await c.shot('search-mouse','appfinder');
		for(let i=0;i<5;i++)await tab.key('Backspace');
		await c.type('zzqx');
		await c.shot('search-none','appfinder');
		for(let i=0;i<4;i++)await tab.key('Backspace');
		await c.settle(800);
		// Item context menu.
		const r=await tab.eval(`(()=>{const v=${c.visible(root+' .g-treeview')};const row=v.at(-1)?.querySelector('tbody tr.g-row');const b=row?.getBoundingClientRect();return b&&{x:b.x+b.width/2,y:b.y+b.height/2}})()`);
		if(!r)throw Error('no item row');
		await tab.right(r.x,r.y);await waitMenu();await c.settle(500);
		step.menu=await tab.eval(`${c.visible('.g-menu')}.map(e=>e.innerText)`);
		await c.shot('item-menu');
		await escapeMenus();
	});
	await c.scene('appfinder-icon-sizes',async()=>{
		if(!await isOpen())await c.launch(['xfce4-appfinder'],'appfinder');
		await set('/item-icon-size','uint',0);await c.settle(1500);
		await c.shot('list-very-small','appfinder');
		await set('/item-icon-size','uint',4);await c.settle(1500);
		await c.shot('list-large','appfinder');
		await set('/icon-view','bool','true');await c.settle(1500);
		await c.shot('icons-large','appfinder');
		await set('/item-icon-size','uint',1);await c.settle(1500);
		await c.shot('icons-smaller','appfinder');
		await set('/text-beside-icons','bool','true');await c.settle(1500);
		await c.shot('icons-text-beside','appfinder');
		await set('/category-icon-size','uint',3);await c.settle(1500);
		await c.shot('category-normal','appfinder');
		await restore();
		await set('/hide-category-pane','bool','false');
		await c.settle(1500);
	});
	await c.scene('appfinder-preferences',async step=>{
		if(!await isOpen())await c.launch(['xfce4-appfinder'],'appfinder');
		await c.clickText(root+' .g-button .g-label','Preferences');
		await c.check(prefsOpen,'preferences dialog',10000);await c.settle(800);
		step.title=await tab.eval(`${c.visible('[role=dialog]')}.map(e=>e.getAttribute('aria-label'))`);
		await c.shot('general');
		await combo(prefs+' .g-combobox button.combo',0,'item-icon-size-combo');
		await combo(prefs+' .g-combobox button.combo',1,'category-icon-size-combo');
		// Toggling View items as icons from the dialog reaches the main window.
		await c.clickText(prefs+' .g-label span','View items as icons');await c.settle(1200);
		await c.shot('icon-view-from-prefs');
		await c.clickText(prefs+' .g-label span','View items as icons');await c.settle(800);
		await c.clickText(prefs+' [role=tab] span','Custom Actions');await c.settle(800);
		await c.shot('custom-actions');
		// Select the first action to fill the editor fields, then the type combo.
		await c.clickSelector(prefs+' .g-treeview tbody tr.g-row',true);await c.settle(700);
		await c.shot('custom-action-selected');
		const n=await tab.eval(`${c.visible(prefs+' .g-combobox button.combo')}.length`);
		if(n)await combo(prefs+' .g-combobox button.combo',0,'action-type-combo');
		await c.hoverSelector(prefs+' [title="Add a new custom action."]',undefined,true);
		await c.clickText(prefs+' [role=tab] span','General');await c.settle(500);
		await c.clickText(prefs+' .g-button','Close');
		await c.check(async()=>!await prefsOpen(),'preferences closed',8000);
		await close();
	});
	await c.scene('appfinder-collapsed',async step=>{
		await restore();
		await c.launch(['xfce4-appfinder','--collapsed'],'appfinder');
		await c.settle(1200);
		await c.shot('collapsed','appfinder');
		await c.clickSelector(root+' .g-entry input');
		await c.type('mou');
		await c.settle(1200);
		step.popups=await tab.eval(`[...document.querySelectorAll('.g-menu,.g-popover,.g-window.popup,[role=listbox]')].filter(e=>e.getClientRects().length).map(e=>e.className+':'+e.innerText.slice(0,200))`);
		await c.shot('completion');
		await c.type('sepad');
		await c.shot('completed','appfinder');
		await tab.key('Escape');await c.settle(400);
		if(!await isOpen())await c.launch(['xfce4-appfinder','--collapsed'],'appfinder');
		// The expander icon switches to the expanded window.
		await c.clickSelector(root+' [title="Toggle view mode"]');await c.settle(1500);
		await c.shot('toggled-expanded','appfinder');
		await c.clickSelector(root+' [title="Toggle view mode"]');await c.settle(1200);
		await c.clickText(root+' .g-button .g-label','Preferences');
		await c.check(prefsOpen,'preferences dialog',10000);await c.settle(600);
		await c.clickText(prefs+' [role=tab] span','Custom Actions');await c.settle(600);
		await c.shot('collapsed-custom-actions');
		await c.clickText(prefs+' .g-button','Close');
		await close();
		await restore();
	});
}
