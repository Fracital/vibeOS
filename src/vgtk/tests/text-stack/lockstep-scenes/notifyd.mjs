// xfce4-notifyd text surfaces: popups (plain body, markup body with b, i, u
// and a href, long wrapped and ellipsized body, summary only, action
// buttons, Unicode in several scripts, two stacked popups) and the
// xfce4-notifyd-config dialog (every tab, every dropdown, Preview, the log
// with the entries the popups created).
const bubble='.xfce-notifyd-bubble';
const config='[data-native-port=notifyd-config]';
const longBody='This body is long enough to wrap over several lines inside the notification bubble and then reach the line limit, so the popup has to ellipsize the rest of the text: '+'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua '.repeat(4);
export default async function(c){
	const {tab,q}=c;
	const notifyd=args=>c.session(`return s.xfconfQuery(${q(['-c','xfce4-notifyd',...args])});`);
	const set=async(key,type,value)=>{const r=await notifyd(['-p',key]);const w=await notifyd(['-p',key,...(r.code===0?[]:['-n','-t',type]),'-s',String(value)]);if(w.code!==0)throw Error('xfconf '+key+' '+JSON.stringify(w));return r.code===0?r.stdout.trim():null;};
	const bubbles=()=>tab.eval(`${c.visible(bubble)}.map(e=>e.innerText)`);
	const menus=()=>tab.eval(`${c.visible('.g-menu')}.length`);
	const escapeMenus=async()=>{for(let i=0;i<3&&await menus();i++){await tab.key('Escape');await c.settle(300);}};
	// notify-send with -A blocks until an action or close, so spawn every
	// sender and wait for its bubble instead of the exit status.
	const send=async(args,match)=>{
		const pid=await c.session(`return s.spawn(${q(['notify-send',...args])}).pid;`);
		if(!pid)throw Error('notify-send spawn '+JSON.stringify(args));
		await c.check(async()=>(await bubbles()).some(t=>t.includes(match)),'bubble '+match,15000);
		await c.settle(1200);
		return pid;
	};
	const dismissAll=async()=>{
		for(let i=0;i<10;i++){
			const r=await tab.eval(`(()=>{const e=${c.visible(bubble)}.at(-1);const b=e?.querySelector('#summary,#body')??e;const r=b?.getBoundingClientRect();return r&&{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
			if(!r)return;
			await tab.click(r.x,r.y);await c.settle(900);
		}
		if((await bubbles()).length)throw Error('bubbles left '+JSON.stringify(await bubbles()));
	};
	const popup=async(name,args,match,step)=>{
		await send(args,match);
		(step.bubbles??=[]).push(...await bubbles());
		await c.shot(name);
		await dismissAll();
	};
	const saved={log:null,level:null};
	await c.scene('notifyd-popups',async step=>{
		await dismissAll();
		saved.log=await set('/notification-log','bool','true');
		saved.level=await set('/log-level','string','always');
		await c.settle(800);
		await popup('plain',['-t','0','Plain summary','A plain body without markup.'],'Plain summary',step);
		await popup('markup',['-t','0','Markup summary','Bold <b>strong text</b>, italic <i>slanted</i>, underline <u>marked</u> and <a href="https://example.org/">a link</a> end.'],'Markup summary',step);
		await popup('long',['-t','0','Long body summary that is also long enough to need ellipsizing in the bubble',longBody],'Long body',step);
		await popup('summary-only',['-t','0','Summary only'],'Summary only',step);
		await popup('icon',['-t','0','-i','dialog-information','With icon','Body next to a themed icon.'],'With icon',step);
		await popup('unicode',['-t','0','Unicode: Ünïcödé 日本語','Greek αβγ, Cyrillic Жж, Arabic العربية, Hebrew עברית, arrows → ✓, CJK 中文'],'Unicode',step);
		await popup('urgency-critical',['-t','0','-u','critical','Critical urgency','The critical style.'],'Critical urgency',step);
	});
	await c.scene('notifyd-actions',async step=>{
		await dismissAll();
		await send(['-t','0','-A','ok=OK','-A','later=Remind me later','Actions summary','Choose one of the buttons.'],'Actions summary');
		step.buttons=await tab.eval(`${c.visible(bubble+' .g-button')}.map(e=>e.innerText.trim())`);
		await c.shot('actions');
		await c.clickText(bubble+' .g-button .g-label,'+bubble+' .g-button','OK',true);
		await c.settle(1000);
		await dismissAll();
	});
	await c.scene('notifyd-stacked',async step=>{
		await dismissAll();
		await send(['-t','0','First stacked','The first of two popups.'],'First stacked');
		await send(['-t','0','Second stacked','The second popup sits below the first.'],'Second stacked');
		step.bubbles=await bubbles();
		await c.shot('two');
		await dismissAll();
	});
	const tabs=['General','Appearance','Applications','Log'];
	const combos=async(name,step)=>{
		const n=await tab.eval(`${c.visible(config+' .g-combobox button.combo')}.filter(e=>!e.disabled).length`);
		for(let i=0;i<n;i++){
			const r=await tab.eval(`(()=>{const b=${c.visible(config+' .g-combobox button.combo')}.filter(e=>!e.disabled)[${i}];const r=b?.getBoundingClientRect();return r&&{x:r.x+r.width/2,y:r.y+r.height/2,label:b.getAttribute('aria-label')}})()`);
			if(!r)continue;
			await tab.click(r.x,r.y);
			await c.check(async()=>await menus()>0,'dropdown '+r.label,8000);await c.settle(500);
			(step.dropdowns??=[]).push({tab:name,label:r.label,menu:await tab.eval(`${c.visible('.g-menu')}.map(e=>e.innerText)`)});
			await c.shot(name.toLowerCase()+'-combo-'+i);
			await escapeMenus();
		}
	};
	await c.scene('notifyd-config',async step=>{
		await c.launch(['xfce4-notifyd-config'],'notifyd-config');
		await c.settle(1200);
		for(const name of tabs){
			await c.clickText(config+' #stack_switcher button span',name);
			await c.check(()=>tab.eval(`(()=>{const e=document.querySelector(${q(config+' #'+name.toLowerCase())});return !!e&&!e.hasAttribute('data-vgtk-inactive')&&e.getClientRects().length>0})()`),'tab '+name,8000);
			await c.settle(800);
			if(name==='Log'&&await tab.eval(`document.querySelector(${q(config+' #log_switch')})?.getAttribute('aria-checked')==='false'`)){await c.clickSelector(config+' #log_switch');await c.settle(800);}
			await c.shot(name.toLowerCase(),'notifyd-config');
			await combos(name,step);
			if(name==='Appearance'){
				// Preview shows a popup in the selected theme.
				if(await c.clickText(config+' .g-button span','Preview',true)){await c.check(async()=>(await bubbles()).length>0,'preview bubble',10000);await c.settle(1000);await c.shot('preview');await dismissAll();}
				else step.preview='missing';
			}
			if(name==='Applications'){
				const rows=await tab.eval(`${c.visible(config+' #applications .g-row,'+config+' #applications [role=row]')}.length`);
				step.applications=rows;
				if(rows){await c.clickSelector(config+' #applications .g-row,'+config+' #applications [role=row]',true);await c.settle(800);await c.shot('application-selected','notifyd-config');}
			}
			if(name==='Log'){
				step.log=await tab.eval(`[...document.querySelectorAll(${q(config+' [data-entry-id]')})].map(e=>e.textContent.slice(0,120))`);
				await c.hoverSelector(config+' [data-entry-id]',undefined,true);
			}
		}
		await c.clickText(config+' .g-button span','Close');
		await c.check(async()=>!await tab.eval(`!!${c.visible(config)}.length`),'config closed',10000);
	});
	await c.scene('notifyd-restore',async()=>{
		await escapeMenus();
		await dismissAll();
		if(await tab.eval(`!!${c.visible(config)}.length`))await c.closeWindow('notifyd-config');
		if(saved.log===null)await notifyd(['-p','/notification-log','-r']);else await set('/notification-log','bool',saved.log);
		if(saved.level===null)await notifyd(['-p','/log-level','-r']);else await set('/log-level','string',saved.level);
	});
}
