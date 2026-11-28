// xfce4-session-logout dialog for the lockstep differential: open, hover
// the first action button, cancel.
const P='[data-native-port=session]';
export default async function(c){
	await c.scene('session-logout',async()=>{
		await c.launch(['xfce4-session-logout'],'session');
		await c.shot('dialog','session');
		await c.shot('dialog-full');
		const r=await c.tab.eval(`(()=>{const e=${c.visible(P+' button')}[0];const r=e?.getBoundingClientRect();return r&&{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
		if(!r)throw Error('no logout buttons');
		await c.tab.move(r.x,r.y);await c.settle(1200);await c.shot('hover-first','session');
		await c.clickText(P+' button,'+P+' .g-label','Cancel');
		await c.check(()=>c.tab.eval(`!${c.visible(P)}.length`),'logout dialog closed',15000);
	});
}
