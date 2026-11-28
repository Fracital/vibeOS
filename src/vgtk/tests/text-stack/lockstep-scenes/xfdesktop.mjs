// xfdesktop text surfaces: desktop icon labels (including a long label and a
// selected label), the desktop root menu and its submenus (Create Document,
// Applications and one level below it), the icon context menu, rename from
// the icon (Thunar's rename dialog through D-Bus), icon tooltips and the
// Desktop Settings entry when it opens a window.
const root='[data-native-port=xfdesktop]';
const cell=root+' .xfdesktop-cell';
const desk='/home/user/Desktop';
const longName='A rather long desktop file name that wraps over lines.txt';
export default async function(c){
	const {tab,q}=c;
	const menus=()=>tab.eval(`${c.visible('.g-menu')}.length`);
	const waitMenu=async(n=1)=>c.check(async()=>await menus()>=n,'menu '+n,8000);
	const escapeMenus=async()=>{for(let i=0;i<4&&await menus();i++){await tab.key('Escape');await c.settle(300);}};
	const run=argv=>c.session(`return s.run(${q(argv)});`);
	const labels=()=>tab.eval(`${c.visible(cell)}.map(e=>e.getAttribute('aria-label'))`);
	const cellCenter=label=>tab.eval(`(()=>{const e=${c.visible(cell)}.find(e=>e.getAttribute('aria-label')===${q(label)});const r=e?.getBoundingClientRect();return r&&{x:r.x+r.width/2,y:r.y+Math.min(24,r.height/3)}})()`);
	// An empty desktop point: right of the icon grid, above the dock.
	const empty={x:900,y:500};
	const hoverItem=async name=>{const p=await c.center('.g-menu [role=menuitem],.g-menu .g-menuitem',name);if(!p)throw Error('menu item '+name);await tab.move(p.x,p.y);await c.settle(900);};
	await c.scene('xfdesktop-icons',async step=>{
		await c.check(()=>tab.eval(`!!${c.visible(cell)}.length`),'desktop icons',20000);
		await run(['mkdir','-p',desk]);
		await run(['sh','-c',`printf 'note' > ${q(desk+'/lockstep note.txt')}; printf 'x' > ${q(desk+'/'+longName)}`]);
		await c.check(async()=>(await labels()).includes(longName),'new desktop files',15000);
		await c.settle(1200);
		step.labels=await labels();
		await c.shot('icons');
		const p=await cellCenter(longName);
		await tab.click(p.x,p.y);await c.settle(800);
		await c.shot('long-selected');
		await c.hoverSelector(cell+'[aria-label="lockstep note.txt"]',undefined,true);
		step.tooltip=await tab.eval(`${c.visible(cell)}.find(e=>e.getAttribute('aria-label')==='lockstep note.txt')?.title`);
		await tab.click(empty.x,empty.y);await c.settle(600);
	});
	await c.scene('xfdesktop-root-menu',async step=>{
		await tab.right(empty.x,empty.y);
		await waitMenu();await c.settle(600);
		step.menu=await tab.eval(`${c.visible('.g-menu')}.map(e=>e.innerText)`);
		await c.shot('root');
		await hoverItem('Create Document');await waitMenu(2);
		await c.shot('create-document');
		await hoverItem('Applications');await waitMenu(2);
		step.applications=await tab.eval(`${c.visible('.g-menu')}.map(e=>e.innerText)`);
		await c.shot('applications');
		// One category below Applications.
		const sub=await tab.eval(`(()=>{const m=${c.visible('.g-menu')}.at(-1);const e=[...m.querySelectorAll('[aria-haspopup=menu]')].filter(e=>e.getClientRects().length)[0];return e?.innerText.trim()})()`);
		if(sub){await hoverItem(sub);await waitMenu(3);await c.shot('applications-'+sub.replace(/\W+/g,'_'));}
		step.category=sub??null;
		await escapeMenus();
	});
	await c.scene('xfdesktop-icon-menu',async step=>{
		for(const name of ['lockstep note.txt','Home']){
			const p=await cellCenter(name);
			if(!p)throw Error('icon '+name);
			await tab.right(p.x,p.y);
			await waitMenu();await c.settle(600);
			(step.menus??=[]).push(await tab.eval(`${c.visible('.g-menu')}.map(e=>e.innerText)`));
			await c.shot('icon-'+name.replace(/\W+/g,'_'));
			const open=await c.center('.g-menu [role=menuitem],.g-menu .g-menuitem','Open With');
			if(open){await tab.move(open.x,open.y);await c.settle(900);await c.shot('open-with');}
			await escapeMenus();
		}
	});
	await c.scene('xfdesktop-rename',async step=>{
		const p=await cellCenter('lockstep note.txt');
		await tab.click(p.x,p.y);await c.settle(500);
		await tab.key('F2');
		await c.check(()=>tab.eval(`${c.visible('[role=dialog]')}.some(e=>/Rename/.test(e.getAttribute('aria-label')??e.innerText))`),'rename dialog',20000);
		await c.settle(1000);
		step.dialog=await tab.eval(`${c.visible('[role=dialog]')}.map(e=>e.getAttribute('aria-label'))`);
		await c.shot('rename-dialog');
		await c.type('renamed été');
		await c.shot('rename-typed');
		await tab.key('Escape');await c.settle(800);
		await c.clickText('[role=dialog] .g-button','Cancel',true);
		await c.settle(600);
		step.labels=await labels();
	});
	await c.scene('xfdesktop-settings',async step=>{
		await tab.right(empty.x,empty.y);
		await waitMenu();await c.settle(500);
		await c.clickText('.g-menu [role=menuitem],.g-menu .g-menuitem','Desktop Settings...');
		await c.settle(4000);
		step.windows=await tab.eval(`${c.visible('.vo-window .vo-window-title')}.map(e=>e.textContent)`);
		await c.shot('desktop-settings');
		const r=await tab.eval(`(()=>{const w=${c.visible('.vo-window')}.find(w=>/Desktop/.test(w.querySelector('.vo-window-title')?.textContent??''));const b=w?.querySelector('.vo-window-close')?.getBoundingClientRect();return b&&{x:b.x+b.width/2,y:b.y+b.height/2}})()`);
		if(r){await tab.click(r.x,r.y);await c.settle(800);}
	});
	await c.scene('xfdesktop-cleanup',async()=>{
		await escapeMenus();
		await run(['rm','-f',desk+'/lockstep note.txt',desk+'/'+longName]);
		await c.check(async()=>!(await labels()).includes(longName),'files removed',15000);
	});
}
