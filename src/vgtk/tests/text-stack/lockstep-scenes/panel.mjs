// xfce4-panel port (claude/port-panel overlay): labels, clock, menus,
// tooltips and the preferences dialog through the TS text stack.
export default async function(c){
	await c.scene('panel-labels',async()=>{
		await c.check(()=>c.tab.eval('!![...document.querySelectorAll(".xfce4-panel[data-vgtk-shell-painted]")].find(e=>e.getBoundingClientRect().width>10)'),'panel mount',30000);
		await c.shot('panels',null);
	});
	await c.scene('panel-menu',async()=>{
		await c.tab.click(45,13);await c.settle(1000);
		await c.shot('applications-menu',null);
		for(const name of ['Settings','Accessories','System']){await c.hoverSelector('[role=menuitem][aria-haspopup=menu]',name,true);await c.shot('submenu-'+name,null);}
		await c.tab.key('Escape');await c.tab.key('Escape');await c.settle();
	});
}
