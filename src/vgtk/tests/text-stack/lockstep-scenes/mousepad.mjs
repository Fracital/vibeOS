// Mousepad text surfaces for the lockstep differential. The native port
// (src/xfce/mousepad/mousepad.view.ts) has the menubar with six flat menus,
// notebook tabs, the GtkSourceView text view, the Open chooser and the
// save-changes dialog. Toolbar, statusbar, Find bar, Find and Replace,
// Go to line, Preferences, font chooser and submenus are not ported yet, so
// their menu items are insensitive and this file does not open them.
const P='[data-native-port=mousepad]';
const CTRL=2,SHIFT=8;
export default async function(c){
	const {tab,q,settle}=c;
	const rectOf=(sel,i=0)=>tab.eval(`(()=>{const e=${c.visible(sel)}.at(${i});const r=e?.getBoundingClientRect();return r&&{x:r.x,y:r.y,w:r.width,h:r.height}})()`);
	const menuItem=async(text,optional=true)=>{
		const r=await tab.eval(`(()=>{const e=${c.visible('.g-menu [role^=menuitem]')}.filter(e=>e.textContent.trim().startsWith(${q(text)})).at(-1);const r=e?.getBoundingClientRect();return r&&{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
		if(!r){if(optional)return false;throw Error('missing menu item '+text);}
		await tab.click(r.x,r.y);await settle();return true;
	};
	const menubar=name=>c.clickText(P+' .g-menubar *',name);
	const escape=async(n=1)=>{for(let i=0;i<n;i++){await tab.key('Escape');await settle(300);}};
	const keys=async(key,n,mods=0)=>{for(let i=0;i<n;i++)await tab.key(key,mods);await settle();};
	const focusText=async()=>{const r=await rectOf(P+' .g-text',-1);if(!r)throw Error('no text view');await tab.click(r.x+r.w-20,r.y+r.h-20);await settle();};
	// The text view inserts on beforeinput. CDP keyDown for Enter without
	// text fires no insertParagraph, so Chromium gets an explicit '\r'.
	const enter=async()=>{
		if(c.engine!=='chromium')return tab.key('Enter');
		const k={key:'Enter',code:'Enter',windowsVirtualKeyCode:13,nativeVirtualKeyCode:13};
		await tab.send('Input.dispatchKeyEvent',{type:'keyDown',...k,text:'\r'});await tab.send('Input.dispatchKeyEvent',{type:'keyUp',...k});
	};
	// No '.', '-' or quotes: the Chromium tab.key maps them to virtual key codes
	// 46, 45, 34 and 39 (Delete, Insert, PageDown, ArrowRight).
	const lines=async text=>{const parts=text.split('\n');for(let i=0;i<parts.length;i++){if(i)await enter();if(parts[i])await c.type(parts[i]);}};
	// Discards every modified document so the next scene starts clean.
	const close=async()=>{
		await c.closeWindow('mousepad');await settle(800);
		await c.clickText('button,.g-button','Discard',true);
		await c.check(()=>tab.eval(`!${c.visible(P)}.length`),'mousepad closed',15000).catch(()=>{});
	};

	await c.scene('mousepad-text',async()=>{
		await c.launch(['mousepad'],'mousepad');
		await c.shot('empty','mousepad');
		await focusText();
		await lines('Hello world\nsecond line,   three  spaces   end\n');
		// Combining marks: e + U+0301, a + U+0308, n + U+0303, stacked U+0323 U+0302.
		await lines('café näive mañana ệ\n');
		// Hebrew with niqqud, Arabic, and mixed-direction runs.
		await lines('שָׁלוֹם עולם\nمرحبا بالعالم\nabc שלום 123 سلام def\n');
		await c.shot('typed','mousepad');
		const text=await tab.eval(`${c.visible(P+' .g-text')}.at(-1)?.textContent`);
		if(!text?.includes('\u0645\u0631\u062d\u0628\u0627'))throw Error('typed text missing: '+q(text));
		await lines('Long line: '+'The quick brown fox jumps over the lazy dog, '.repeat(4));
		await c.shot('long-nowrap','mousepad');
	});
	await c.scene('mousepad-caret',async()=>{
		// Caret walks over the bidi and combining lines query cursor positions.
		await keys('Home',1);await c.shot('home','mousepad');
		await keys('End',1);
		await keys('ArrowUp',1);await keys('Home',1);await keys('ArrowRight',6);await c.shot('in-mixed','mousepad');
		await keys('ArrowUp',1);await keys('End',1);await keys('ArrowLeft',4);await c.shot('in-arabic','mousepad');
		await keys('ArrowUp',1);await keys('ArrowRight',3);
		await keys('ArrowUp',1);await keys('Home',1);await keys('ArrowRight',5);await c.shot('in-combining','mousepad');
		// Shift selections across a combining sequence and an RTL run.
		await keys('ArrowRight',6,SHIFT);await c.shot('shift-select','mousepad');
		await keys('ArrowDown',2,SHIFT);await keys('End',1,SHIFT);await c.shot('shift-select-rtl','mousepad');
		await keys('ArrowLeft',1);
		// Drag selection from the first line into the third.
		const r=await rectOf(P+' .g-text',-1);
		await tab.drag(r.x+12,r.y+8,r.x+180,r.y+44);await settle();
		await c.shot('drag-select','mousepad');
		await tab.dbl(r.x+30,r.y+8);await settle();
		await c.shot('dbl-word','mousepad');
	});
	await c.scene('mousepad-menus',async()=>{
		for(const name of ['File','Edit','Search','View','Document','Help']){
			await menubar(name);await c.shot('menu-'+name.toLowerCase());await escape(2);
		}
	});
	await c.scene('mousepad-wrap',async()=>{
		await menubar('Document');await menuItem('Word Wrap',false);
		await c.shot('wrapped','mousepad');
		const r=await rectOf(P+' .g-text',-1);
		await tab.click(r.x+r.w-30,r.y+r.h-12);await settle();
		await keys('ArrowUp',1);await keys('End',1);await keys('Home',1);await c.shot('wrapped-caret','mousepad');
		await menubar('Edit');await menuItem('Select All',false);await c.shot('select-all','mousepad');
		await menubar('Edit');await menuItem('Undo',false);await c.shot('undo','mousepad');
		await menubar('Edit');await menuItem('Redo',false);
		await menubar('Document');await menuItem('Word Wrap',false);
	});
	await c.scene('mousepad-tabs',async()=>{
		await tab.key('n',CTRL);await settle(1500);
		await c.check(()=>tab.eval(`${c.visible(P+' [role=tab]')}.length>=2`),'second tab',15000);
		await c.shot('two-tabs','mousepad');
		await focusText();await lines('tab two אבג');
		await c.shot('tab-two-typed','mousepad');
		const t=await rectOf(P+' [role=tab]',0);await tab.click(t.x+t.w/2,t.y+t.h/2);await settle();
		await c.shot('first-tab','mousepad');
	});
	await c.scene('mousepad-open-dialog',async()=>{
		await menubar('File');await menuItem('Open...',false);await settle(1500);
		await c.shot('open-dialog');
		if(!await c.clickText('button,.g-button','Cancel',true))await escape();
		await settle();
	});
	await c.scene('mousepad-save-changes',async()=>{
		await c.closeWindow('mousepad');await settle(1000);
		await c.shot('save-changes');
		await c.clickText('button,.g-button','Discard',false);
		await c.check(()=>tab.eval(`!${c.visible(P)}.length`),'mousepad closed',15000);
	});
	// Safety net: a failed scene above must not leave Mousepad for the next app.
	if(await tab.eval(`${c.visible(P)}.length>0`))await close();
}
