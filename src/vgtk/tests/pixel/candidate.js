import {GtkBox,GtkButton,GtkEntry,GtkSpinButton,GtkCheckButton,GtkLabel,ThemeEngine,readSfntVerticalMetrics,pangoPixelMetrics} from '/vgtk-fixture/compiled/index.js';

export async function renderCandidate(x,y) {
	const style = document.createElement('style');
	const theme = new ThemeEngine({
		async readText(path) {
			const url=path.startsWith('resource:///') ? '/vgtk-fixture/resources/'+path.slice(12) : '/vgtk-fixture/theme/gtk.css';
			const response=await fetch(url);
			if(!response.ok)throw Error('Missing GTK theme source '+url);
			return response.text();
		},
		async resolveUrl(path) {
			if(!path.startsWith('resource:///'))throw Error('Unexpected GTK fixture theme URI '+path);
			const url='/vgtk-fixture/resources/'+path.slice(12);
			return (await fetch(url,{method:'HEAD'})).ok?url:undefined;
		},
	});
	const result=await theme.load('Arc');
	const font=readSfntVerticalMetrics(new Uint8Array(await (await fetch('/vgtk-fixture/fonts/DejaVuSans.ttf')).arrayBuffer()));
	const metrics=pangoPixelMetrics(font,10);
	// Base GTK widget nodes do not inherit browser button/input defaults.
	// This is a structural reset, not a per-fixture palette.
	const iconSize=devicePixelRatio>=2?32:16;
	style.textContent=`
	.vgtk-theme .g-spinbutton .down .vgtk-spin-symbol {font-size:0;background-color:currentColor;mask:url('/vgtk-fixture/icons/${iconSize}/value-decrease-symbolic.symbolic.png') center / 16px 16px no-repeat;}
	.vgtk-theme .g-spinbutton .up .vgtk-spin-symbol {font-size:0;background-color:currentColor;mask:url('/vgtk-fixture/icons/${iconSize}/value-increase-symbolic.symbolic.png') center / 16px 16px no-repeat;}

	@font-face {font-family:"VgtkGuestDejaVu";src:url("/vgtk-fixture/fonts/DejaVuSans.ttf")}
	@font-face {font-family:"VgtkGuestDejaVu";src:url("/vgtk-fixture/fonts/DejaVuSans-Bold.ttf");font-weight:bold}
	.vgtk-theme {font-family:"VgtkGuestDejaVu";font-size:10pt;line-height:${metrics.height}px}
	.vgtk-theme button,.vgtk-theme input {font:inherit;color:inherit;box-sizing:content-box}
	.vgtk-theme input.g-entry-text {border:0;background:transparent;padding:0;outline:0}
	.vgtk-theme .g-entry input {min-width:0}
	.vgtk-theme .g-button {font:inherit;text-align:center}
	.vgtk-theme .g-checkbutton {border:0;background:none;text-align:left;align-items:center}
	.vgtk-theme .g-check {display:inline-block}
	.vgtk-theme .g-label {justify-content:center}
	`+result.css;
	document.head.append(style);
	const root=document.createElement('div');
	root.id='vgtk-pixel-candidate';root.className='vgtk-theme g-window background';
	Object.assign(root.style,{position:'fixed',left:x+'px',top:y+'px',width:'320px',height:'220px',zIndex:'2147483647',boxSizing:'border-box',padding:'12px',pointerEvents:'none'});
	const box=new GtkBox({orientation:'vertical',spacing:8,visible:true});
	const widgets={
		label:new GtkLabel({label:'Widget parity',visible:true}),
		button:new GtkButton({label:'Apply',visible:true}),
		entry:new GtkEntry({text:'Sample',visible:true}),
		spin:new GtkSpinButton({lower:0,upper:10,step:1,value:4,visible:true}),
		check:new GtkCheckButton({label:'Enabled',active:true,visible:true}),
	};
	for(const [name,widget] of Object.entries(widgets)){
		widget.element.dataset.fixtureWidget=name;
		box.packStart(widget,false,true,0);
	}
	root.append(box.element);document.body.append(root);
	await document.fonts.load('10pt VgtkGuestDejaVu');
	await document.fonts.ready;
	await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
	const bounds=root.getBoundingClientRect();
	const allocations=Object.fromEntries(Object.entries(widgets).map(([name,w])=>{
		const rect=w.element.getBoundingClientRect();
		return [name,[rect.x-bounds.x,rect.y-bounds.y,rect.width,rect.height]];
	}));
	return {bounds:{x:bounds.x,y:bounds.y,width:bounds.width,height:bounds.height},
		allocations,theme:'Arc',font:'DejaVu Sans 10',scale:devicePixelRatio,
		unsupported:result.unsupported,sources:result.sources,fontLoaded:document.fonts.check('10pt VgtkGuestDejaVu')};
}
