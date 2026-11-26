// GTK/Broadway popup placement uses integer logical coordinates. CSS flex
// centering instead produces half pixels for an odd-sized popup; that
// also changes its screenshot bounds at 1x. Preserve flex constraints
// and apply the GTK integer offset via layout (not a transformed layer).
export function floorCenteredPopup(shield:HTMLElement,root:HTMLElement):()=>void{
	const original={position:root.style.position,left:root.style.left,top:root.style.top};
	let dx=0,dy=0;
	root.style.position='relative';
	const update=()=>{
		if(!root.isConnected||!root.getClientRects().length)return;
		const p=shield.getBoundingClientRect(),r=root.getBoundingClientRect();
		const x=r.left-p.left-dx,y=r.top-p.top-dy;
		const nx=Math.floor(x+1e-6)-x,ny=Math.floor(y+1e-6)-y;
		if(Math.abs(nx-dx)>1e-6){dx=nx;root.style.left=dx+'px';}
		if(Math.abs(ny-dy)>1e-6){dy=ny;root.style.top=dy+'px';}
	};
	const observer=new ResizeObserver(update);
	observer.observe(shield);observer.observe(root);update();
	return ()=>{observer.disconnect();Object.assign(root.style,original);};
}
