// Thunar text surfaces for the lockstep differential, on /home/user. The
// native port (src/xfce/thunar/thunar-window.view.ts) has the menubar,
// toolbar with tooltips, path bar and location entry, side pane, tabs,
// details/icon/compact views, statusbar, history menus on Back/Forward and
// the Create, Rename and Select by Pattern dialogs. Properties and
// Preferences are insensitive menu items and there is no file or folder
// context menu yet, so this file does not open them.
const P='[data-native-port=thunar]';
const CTRL=2,SHIFT=8,ALT=1;
export default async function(c){
	const {tab,q,settle}=c;
	const rectOf=(sel,i=0)=>tab.eval(`(()=>{const e=${c.visible(sel)}.at(${i});const r=e?.getBoundingClientRect();return r&&{x:r.x,y:r.y,w:r.width,h:r.height}})()`);
	const textRect=(sel,text)=>tab.eval(`(()=>{const e=${c.visible(sel)}.filter(e=>e.textContent.trim()===${q(text)}).at(-1);const r=e?.getBoundingClientRect();return r&&{x:r.x,y:r.y,w:r.width,h:r.height}})()`);
	const menuItem=async(text,optional=true)=>{
		const r=await tab.eval(`(()=>{const e=${c.visible('.g-menu [role^=menuitem]')}.filter(e=>e.textContent.trim().startsWith(${q(text)})).at(-1);const r=e?.getBoundingClientRect();return r&&{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
		if(!r){if(optional)return false;throw Error('missing menu item '+text);}
		await tab.click(r.x,r.y);await settle();return true;
	};
	const menubar=name=>c.clickText(P+' .g-menubar *',name);
	const pick=async(menu,item)=>{await menubar(menu);await menuItem(item,false);await settle(800);};
	const escape=async(n=1)=>{for(let i=0;i<n;i++){await tab.key('Escape');await settle(300);}};
	const view=()=>rectOf(P+' .standard-view',-1);
	// A row of the active view by its label, falling back to text anywhere in the view.
	const row=async name=>{const r=await textRect(P+' .standard-view *',name);if(!r)throw Error('no row '+name);return {x:r.x+Math.min(r.w/2,40),y:r.y+r.h/2};};
	const dialogButton=async(label)=>{if(!await c.clickText('.g-dialog button,.g-dialog .g-button,button,.g-button',label,true))await escape();await settle();};
	// Dialog titles are drawn by the WM title bar, so match a label inside the dialog.
	const dialogOpen=label=>c.check(()=>tab.eval(`${c.visible('.g-label')}.some(e=>e.textContent.trim()===${q(label)})`),'dialog label '+label,10000);

	await c.scene('thunar-window',async()=>{
		await c.launch(['thunar','/home/user'],'thunar');
		await c.check(()=>textRect(P+' .standard-view *','Documents'),'home listing',20000);
		await c.shot('details','thunar');
		// Toolbar tooltips, side pane rows, path bar buttons.
		const tools=await tab.eval(`${c.visible(P+' .g-toolbutton')}.length`);
		for(let i=0;i<Math.min(tools,4);i++){const r=await rectOf(P+' .g-toolbutton',i);await tab.move(r.x+r.w/2,r.y+r.h/2);await settle(1300);await c.shot('tooltip-'+i);}
		await tab.move(5,840);await settle();
	});
	await c.scene('thunar-menus',async()=>{
		for(const name of ['File','Edit','View','Go','Bookmarks','Help']){
			await menubar(name);await c.shot('menu-'+name.toLowerCase());await escape(2);
		}
	});
	await c.scene('thunar-views',async()=>{
		await pick('View','Icon View');await c.shot('icons','thunar');
		await pick('View','Compact List');await c.shot('compact','thunar');
		await pick('View','Detailed List');await c.shot('details-again','thunar');
		await tab.key('=',CTRL);await settle(800);await c.shot('zoom-in','thunar');
		await tab.key('0',CTRL);await settle(800);
		await tab.key('h',CTRL);await settle(1000);await c.shot('hidden','thunar');
		await tab.key('h',CTRL);await settle(1000);
	});
	await c.scene('thunar-select',async()=>{
		const r=await row('Documents');await tab.click(r.x,r.y);await settle();
		await c.shot('selected-documents','thunar');
		const s=await row('Pictures');await tab.click(s.x,s.y);await settle();
		// Extend the selection with Shift+Down, for the multi-selection statusbar text.
		await tab.key('ArrowDown',SHIFT);await settle();await c.shot('multi-select','thunar');
		await tab.move(s.x,s.y);await settle(1300);await c.shot('row-hover');
		// Column header sort, then back.
		for(const h of ['Size','Name']){const r=await textRect(P+' *',h);if(r){await tab.click(r.x+r.w/2,r.y+r.h/2);await settle(800);await c.shot('sort-'+h.toLowerCase(),'thunar');}}
		// Empty space: no context menu in the port, the click only clears the selection.
		const v=await view();await tab.right(v.x+v.w-40,v.y+v.h-30);await settle();await c.shot('right-empty');await escape();
	});
	await c.scene('thunar-rename',async()=>{
		const r=await row('Templates');await tab.click(r.x,r.y);await settle();
		await tab.key('F2');await dialogOpen('Enter the new name:');
		await c.shot('rename-dialog');
		await tab.key('End');await c.type(' café שלום');await c.shot('rename-typed');
		await tab.key('Home');await tab.key('End',SHIFT);await settle();await c.shot('rename-selected');
		await dialogButton('Cancel');
		await c.check(()=>textRect(P+' .standard-view *','Templates'),'Templates kept',10000);
	});
	await c.scene('thunar-create-folder',async()=>{
		await pick('File','Create Folder...');await dialogOpen('Enter the name:');
		await c.shot('create-folder');
		await c.type('new été مجلد');await c.shot('create-folder-typed');
		await dialogButton('Cancel');
		await pick('File','Create Document');await dialogOpen('Enter the name:');
		await c.shot('create-file');await dialogButton('Cancel');
	});
	await c.scene('thunar-select-pattern',async()=>{
		await pick('Edit','Select by Pattern...');await dialogOpen('Pattern:');
		await c.shot('pattern-dialog');
		// Info icon and the two check buttons carry tooltips.
		const info=await textRect('.g-dialog *','Case sensitive');if(info){await tab.move(info.x+info.w/2,info.y+info.h/2);await settle(1300);await c.shot('pattern-tooltip');}
		await c.type('*o*');await c.shot('pattern-typed');
		await dialogButton('Cancel');
	});
	await c.scene('thunar-location',async()=>{
		await tab.key('l',CTRL);await settle();
		await c.shot('location-entry','thunar');
		await c.type('/usr/sh');await settle(1200);await c.shot('location-completion');
		await escape(2);
		// Path bar buttons stay on for the navigate scene, which switches back.
		await pick('View','Pathbar Style');await c.shot('pathbar-style','thunar');
	});
	await c.scene('thunar-navigate',async()=>{
		const r=await row('Documents');await tab.dbl(r.x,r.y);await settle(1500);
		await c.check(()=>textRect(P+' .standard-view *','hello.c'),'Documents listing',15000);
		await c.shot('documents','thunar');
		// Path bar buttons now show home and Documents.
		const crumb=await textRect(P+' .path-bar *','user');if(crumb){await tab.move(crumb.x+crumb.w/2,crumb.y+crumb.h/2);await settle(1300);await c.shot('pathbar-tooltip');}
		// Back history menu on right-click.
		const back=await rectOf(P+' .g-toolbutton',0);await tab.right(back.x+back.w/2,back.y+back.h/2);await settle(1000);
		await c.shot('back-history');await escape();
		await tab.key('ArrowUp',ALT);await settle(1500);
		await c.check(()=>textRect(P+' .standard-view *','Documents'),'back home',15000);
		// Side pane: File System, then Home again.
		if(await c.clickText(P+' .sidebar *','File System',true)){await settle(1500);await c.shot('filesystem','thunar');}
		await tab.key('Home',ALT);await settle(1500);
		await pick('View','Toolbar Style');await c.shot('entry-style','thunar');
	});
	await c.scene('thunar-tabs',async()=>{
		await tab.key('t',CTRL);await settle(1500);
		await c.check(()=>tab.eval(`${c.visible(P+' [role=tab]')}.length>=2`),'second tab',15000);
		await c.shot('two-tabs','thunar');
		const t=await rectOf(P+' [role=tab]',0);await tab.move(t.x+t.w/3,t.y+t.h/2);await settle(1300);await c.shot('tab-tooltip');
		await tab.key('w',CTRL);await settle(1000);
		await c.shot('one-tab','thunar');
	});
	await c.scene('thunar-close',async()=>{
		await c.closeWindow('thunar');
		await c.check(()=>tab.eval(`!${c.visible(P)}.length`),'thunar closed',15000);
	});
}
