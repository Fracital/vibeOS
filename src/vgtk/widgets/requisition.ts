// Measure a realized GTK content root at a requested width (height-for-width).
// The browser measures actual styled content; no WM fallback size is used.
// This is not yet a complete port of GtkWidget's size request cache.
export function measureNaturalClient(element:HTMLElement,width=-1,height=-1):{width:number;height:number}{
	const clone=element.cloneNode(true) as HTMLElement;
	const host=element.parentElement;
	if(!host)throw Error('Natural client measurement requires a themed host');
	for(const node of [clone,...clone.querySelectorAll<HTMLElement>('[id]')])node.removeAttribute('id');
	clone.hidden=false;clone.removeAttribute('data-vgtk-inactive');
	Object.assign(clone.style,{position:'absolute',visibility:'hidden',left:'-100000px',top:'0',pointerEvents:'none',flex:'none',maxWidth:'none',maxHeight:'none',width:'max-content',height:'max-content'});
	host.append(clone);
	try{
		const naturalWidth=Math.ceil(clone.getBoundingClientRect().width);
		clone.style.width='min-content';
		const minimumWidth=Math.ceil(clone.getBoundingClientRect().width);
		const clientWidth=width>0?Math.max(width,minimumWidth):Math.max(1,naturalWidth);
		clone.style.boxSizing='border-box';clone.style.width=clientWidth+'px';
		const naturalHeight=Math.ceil(clone.getBoundingClientRect().height);
		return {width:clientWidth,height:height>0?Math.max(height,naturalHeight):Math.max(1,naturalHeight)};
	}finally{clone.remove();}
}
