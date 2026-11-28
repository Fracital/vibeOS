// Lockstep scenes for the native xfce4-terminal port (port id terminal).
// The port has a single-tab VTE grid and a six-menu menubar; Preferences,
// Find, About, Set Title, tabs and the context menu are not implemented
// (insensitive items or contextMenu returning false in terminal.view.ts).
// Every scene opens its own window and closes it, so one failure stays local.
const port='terminal',root='[data-native-port=terminal]',canvas=root+' canvas[aria-label=Terminal]';
const bar=root+' .g-menubar [role=menuitem]';
const openMenus='[...document.querySelectorAll(".g-menu")].filter(e=>e.getClientRects().length).map(e=>e.innerText)';
export default async function(c){
	const {tab}=c;
	const rect=()=>tab.eval(`(()=>{const e=${c.visible(canvas)}.at(-1);const r=e?.getBoundingClientRect();return r&&{x:r.x,y:r.y,width:r.width,height:r.height}})()`);
	const geometry=()=>tab.eval(`(()=>{const w=${c.visible('[data-terminal-geometry]')}.at(-1);return w?JSON.parse(w.dataset.terminalGeometry):null})()`);
	const open=async()=>{
		await c.launch(['xfce4-terminal'],port);
		await c.check(()=>rect(),'terminal canvas',20000);
		const r=await rect();await tab.click(r.x+r.width/2,r.y+r.height/2);
		// The guest shell prompt arrives after the PTY is up; there is no DOM
		// text for the grid, so wait a fixed time instead of polling.
		await c.settle(2500);
	};
	const run=async cmd=>{await c.type(cmd);await tab.key('Enter');await c.settle(1200);};
	const gone=()=>tab.eval(`!${c.visible(root)}.length`);
	const close=async()=>{
		await tab.key('Escape');await c.settle(200);
		await c.closeWindow(port);
		await c.check(gone,'terminal closed',10000).catch(async()=>{
			// Fall back to the shell exiting, which closes the window via child-exit.
			const r=await rect();if(r){await tab.click(r.x+r.width/2,r.y+r.height/2);await run('exit');}
			await c.check(gone,'terminal closed after exit',10000);
		});
	};
	const scene=(name,fn)=>c.scene(name,async step=>{await open();try{await fn(step);}finally{await close();}});

	// dsh printf turns each octal escape into a Latin-1 codepoint, not a
	// byte, so UTF-8 and escape sequences go through fixture files that the
	// session writes as UTF-8 and the shell only cats.
	const fixture=async(name,text)=>{
		const path='/home/user/lockstep-'+name+'.txt';
		const n=await c.session(`return s.fs('write',${c.q(path)},${c.q(text)});`);
		if(!(n>0))throw Error('fixture write '+path+' '+n);
		return '~/lockstep-'+name+'.txt';
	};
	const E='\x1b[';
	await scene('terminal-prompt-ls',async step=>{
		await c.shot('prompt',port);
		await run('echo hello world');
		await run('ls -la /');
		await c.shot('ls-la',port);
		step.geometry=await geometry();
	});
	await scene('terminal-wrap-scroll',async()=>{
		await run('echo '+'The quick brown fox jumps over the lazy dog 0123456789 '.repeat(4));
		await c.shot('wrapped',port);
		const f=await fixture('lines',Array.from({length:60},(_,i)=>'line '+String(i+1).padStart(2,'0')+' '+'abcdefghij'.repeat(i%8)).join('\n')+'\n');
		await run('cat '+f);
		await c.shot('scrolled',port);
	});
	await scene('terminal-ansi',async()=>{
		const f=await fixture('ansi',[
			E+'1mBold'+E+'0m '+E+'3mItalic'+E+'0m '+E+'1;3mBoldItalic'+E+'0m '+E+'2mDim'+E+'0m '+E+'4mUnder'+E+'0m '+E+'4:3mCurly'+E+'0m '+E+'21mDouble'+E+'0m '+E+'9mStrike'+E+'0m '+E+'53mOver'+E+'0m '+E+'7mReverse'+E+'0m',
			E+'31mred '+E+'32mgreen '+E+'33myellow '+E+'34mblue '+E+'35mmagenta '+E+'36mcyan '+E+'37mwhite '+E+'90mgray'+E+'0m',
			E+'1;31mbold-red '+E+'1;32mbold-green'+E+'0m '+E+'42;30m bg-green '+E+'0m '+E+'44;97m bg-blue '+E+'0m '+E+'38;5;208mcolor208 '+E+'48;5;22mbg22'+E+'0m '+E+'38;2;10;200;120mtruecolor'+E+'0m',
			E+'1;4;3;38;5;201mall at once'+E+'0m plain',
		].join('\n')+'\n');
		await run('cat '+f);
		await c.shot('ansi',port);
	});
	await scene('terminal-utf8',async()=>{
		// Precomposed and combining accents, stacked marks, CJK and Hangul
		// (wide cells), box drawing, Greek, Cyrillic, Arabic and Hebrew (RTL
		// in a cell grid), an emoji and a private use codepoint (missing
		// glyph in the guest fonts), a zero width joiner sequence.
		const f=await fixture('utf8',[
			'café é ạ̈ ñ Ångström',
			'日本語 한글 中文|end',
			'┌─┬─┐ │x│y│ └─┴─┘ █▓▒░',
			'αβγδ ЖжЯ ªº ½ →⇒ ✓✗',
			'مرحبا שלום',
			'emoji 😀 pua  zwj 👩‍💻 end',
			'a\tb\tc\td',
			'1\t22\t333\t4444',
		].join('\n')+'\n');
		await run('cat '+f);
		await c.shot('utf8-tabs',port);
	});
	await scene('terminal-osc-title',async()=>{
		// Set Title... is insensitive in the port; OSC 0 drives the same title path.
		const f=await fixture('title','\x1b]0;Lockstep title café 日本\x07');
		await run('cat '+f);
		await c.shot('titled',port);
	});
	await scene('terminal-selection',async step=>{
		await run('clear');
		await run('echo alpha beta gamma delta');
		const g=await geometry(),r=await rect();
		// The geometry hints carry the live cell size; the provisional grid
		// is the pre-map minimum, not the mapped one.
		const cw=g?.hints?.widthInc??10,ch=g?.hints?.heightInc??19;
		step.cell={cw,ch};
		// After clear, row 0 holds the echo command and row 1 its output.
		const y=r.y+1+ch*1.5;
		await tab.drag(r.x+1+cw*0.5,y,r.x+1+cw*16.5,y);await c.settle();
		await c.shot('drag-select',port);
		await tab.dbl(r.x+1+cw*7.5,y);await c.settle();
		await c.shot('double-click-word',port);
		await c.clickText(bar,'Edit');await c.shot('edit-menu-with-selection');
		await c.clickText('.g-menu [role=menuitem]','Copy',true);await c.settle();
		await tab.click(r.x+r.width/2,r.y+r.height/2);
		await c.clickText(bar,'Edit');
		await c.clickText('.g-menu [role=menuitem]','Paste',true);await c.settle(800);
		await c.shot('pasted',port);
	});
	await scene('terminal-menus',async step=>{
		step.menus={};
		for(const name of ['File','Edit','View','Terminal','Tabs','Help']){
			await c.clickText(bar,name);
			const m=await tab.eval(openMenus);
			if(!m.length)throw Error('menu did not open: '+name);
			step.menus[name]=m;
			await c.shot('menu-'+name.toLowerCase());
			await tab.key('Escape');await c.settle(300);
			if((await tab.eval(openMenus)).length){await c.clickText(bar,name,true);await c.settle(300);}
		}
		// Hover an item to catch any tooltip or prelight text redraw.
		await c.clickText(bar,'Edit');
		await c.hoverSelector('.g-menu [role=menuitem]','Copy',true);
		await c.shot('edit-hover');
		await tab.key('Escape');await c.settle(300);
	});
	await scene('terminal-hide-menubar',async()=>{
		await c.clickText(bar,'View');
		await c.clickText('.g-menu [role=menuitem]','Show Menubar');
		await c.shot('no-menubar',port);
	});
	await scene('terminal-context-menu',async step=>{
		const r=await rect();await tab.right(r.x+r.width/2,r.y+r.height/2);await c.settle();
		step.menus=await tab.eval(openMenus);
		await c.shot('right-click');
	});
}
