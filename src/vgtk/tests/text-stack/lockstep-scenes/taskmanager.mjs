// xfce4-taskmanager text surfaces: process table and column headers, Cairo
// graphs and statusbar, toolbar and filter entry, process context menu with
// the Priority submenu, settings dialog (both tabs, refresh combo, toggles
// that change header and statusbar text) and the About dialog.
const root='[data-native-port=taskmanager]';
const settingsDialog='[role=dialog][aria-label="Task Manager Settings"]';
export default async function(c){
	const {tab}=c;
	const isOpen=()=>tab.eval(`!!${c.visible(root)}.length`);
	const ensure=async()=>{if(!await isOpen())await c.launch(['xfce4-taskmanager'],'taskmanager');};
	const menus=()=>tab.eval(`${c.visible('.g-menu')}.length`);
	const waitMenu=async(n=1)=>c.check(async()=>await menus()>=n,'menu '+n,8000);
	const escapeMenus=async()=>{for(let i=0;i<3&&await menus();i++){await tab.key('Escape');await c.settle(300);}};
	const settingsOpen=()=>tab.eval(`!!${c.visible(settingsDialog)}.length`);
	const openSettings=async()=>{
		if(!await settingsOpen())await c.clickSelector(root+' .g-toolbutton[title=Settings] button');
		await c.check(settingsOpen,'settings dialog',10000);
		await c.settle(600);
	};
	const closeSettings=async()=>{if(await settingsOpen())await c.clickText(settingsDialog+' .g-button','Close');};
	// Toggle a settings check button by its label, then let the change land.
	const toggle=async label=>{await c.clickText(settingsDialog+' .g-label span',label);await c.settle(900);};
	const columns=['PPID','State','Virtual Bytes','UID','Priority'];
	const general=['Show values with more precision','Show legend','Show full command lines'];
	await c.scene('taskmanager-main',async step=>{
		await ensure();
		await c.settle(2500);
		await c.shot('main','taskmanager');
		step.headers=await tab.eval(`${c.visible(root+' thead th')}.map(e=>e.textContent.trim())`);
		for(const name of ['PID','PID','RSS','Task']){await c.clickText(root+' thead th span.g-label',name);await c.settle(800);}
		await c.shot('sorted','taskmanager');
		await c.hoverSelector(root+' canvas.g-drawingarea',undefined,true);
	});
	await c.scene('taskmanager-filter',async()=>{
		await ensure();
		await c.clickSelector(root+' .g-entry.search input');
		await c.type('xfce');
		await c.settle(1200);
		await c.shot('filtered','taskmanager');
		await c.type('4-pan');
		await c.shot('filtered-narrow','taskmanager');
		for(let i=0;i<9;i++)await tab.key('Backspace');
		await c.type('zzzz');
		await c.shot('filtered-empty','taskmanager');
		for(let i=0;i<4;i++)await tab.key('Backspace');
		await c.settle(1000);
	});
	await c.scene('taskmanager-menu',async step=>{
		await ensure();
		const r=await tab.eval(`(()=>{const rows=${c.visible(root+' tbody tr.g-row')};const row=rows.find(r=>r.textContent.includes('xfce4-panel'))??rows[1];const b=row?.querySelector('td')?.getBoundingClientRect();return b&&{x:b.x+b.width/2,y:b.y+b.height/2}})()`);
		if(!r)throw Error('no process row');
		await tab.right(r.x,r.y);
		await waitMenu();await c.settle(500);
		step.menu=await tab.eval(`${c.visible('.g-menu')}.map(e=>e.innerText)`);
		await c.shot('context-menu');
		const p=await c.center('.g-menu [role=menuitem],.g-menu .g-menuitem','Priority');
		if(!p)throw Error('Priority item missing');
		await tab.move(p.x,p.y);await c.settle(900);await waitMenu(2);
		await c.shot('priority-submenu');
		await escapeMenus();
	});
	await c.scene('taskmanager-settings',async step=>{
		await ensure();
		await openSettings();
		await c.shot('settings-general','taskmanager');
		await c.clickSelector(settingsDialog+' .g-combobox button.combo');
		await waitMenu();await c.settle(500);
		step.combo=await tab.eval(`${c.visible('.g-menu')}.map(e=>e.innerText)`);
		await c.shot('refresh-combo');
		await escapeMenus();
		for(const name of general)await toggle(name);
		await c.clickText(settingsDialog+' [role=tab] span','Columns');
		await c.settle(600);
		await c.shot('settings-columns','taskmanager');
		for(const name of columns)await toggle(name);
		await closeSettings();
		await c.settle(2000);
		await c.shot('wide-columns','taskmanager');
		step.headers=await tab.eval(`${c.visible(root+' thead th')}.map(e=>e.textContent.trim())`);
		await openSettings();
		await c.clickText(settingsDialog+' [role=tab] span','Columns');
		for(const name of columns)await toggle(name);
		await c.clickText(settingsDialog+' [role=tab] span','General');
		for(const name of general)await toggle(name);
		await toggle('Show processes as tree');
		await closeSettings();
		await c.settle(1500);
		await c.shot('tree','taskmanager');
		await openSettings();
		await toggle('Show processes as tree');
		await closeSettings();
	});
	await c.scene('taskmanager-about',async step=>{
		await ensure();
		await openSettings();
		await c.clickText(settingsDialog+' .g-button','About');
		await c.settle(1500);
		step.dialogs=await tab.eval(`[...document.querySelectorAll('[role=dialog]')].filter(e=>e.getClientRects().length).map(e=>e.getAttribute('aria-label'))`);
		await c.shot('about');
		await c.clickText('[role=dialog] .g-button','Close',true);
		await c.settle(600);
		await closeSettings();
	});
	await c.scene('taskmanager-close',async()=>{
		await escapeMenus();
		await closeSettings();
		if(await isOpen())await c.closeWindow('taskmanager');
		await c.check(async()=>!await isOpen(),'taskmanager closed',10000);
	});
}
