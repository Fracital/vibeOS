import {syncDialogInsets} from './dialogInset';
import {refreshPangoNaturalSize} from '../theme/paintText';
// Measure a realized GTK content root at a requested width (height-for-width).
// The browser measures actual styled content; no WM fallback size is used.
// This is not yet a complete port of GtkWidget's size request cache.
// gtk_stack_measure includes visible pages even when they are not mapped.
// Unmap them only on the live tree, not in the offscreen requisition clone.
export function prepareRequisitionClone(clone:HTMLElement,axis:'width'|'height'):void{
	// Allocation-only GtkBox fill=false margins must not inflate intrinsic
	// requisitions on a live child's or ancestor's measurement clone.
	for(const node of [clone,...clone.querySelectorAll<HTMLElement>('[data-vgtk-nonfill-expansion]')]){
		const value=node.dataset.vgtkNonfillExpansion;if(!value)continue;
		const old=JSON.parse(value) as {before:string;after:string;grow:string;shrink:string;axis:'horizontal'|'vertical'};
		node.style.flexGrow=old.grow;node.style.flexShrink=old.shrink;
		if(old.axis==='horizontal'){node.style.marginInlineStart=old.before;node.style.marginInlineEnd=old.after;}
		else{node.style.marginTop=old.before;node.style.marginBottom=old.after;}
		delete node.dataset.vgtkNonfillExpansion;
	}
	if(axis==='width'){
		// A tree's bin window and allocated cells may be wider than its
		// requisition. Substitute the published GTK column sum only in the
		// offscreen measurement tree, including ancestor measurements.
		const selector='[data-vgtk-tree-width-request]';
		for(const tree of [...(clone.matches(selector)?[clone]:[]),...clone.querySelectorAll<HTMLElement>(selector)]){
			const width=Number(tree.dataset.vgtkTreeWidthRequest);
			tree.style.contain='inline-size';
			tree.style.containIntrinsicWidth=width+'px';
			tree.style.width='auto';
			tree.style.minWidth=tree.style.minWidth||'0px';
		}
	}
	for(const stack of [clone,...clone.querySelectorAll<HTMLElement>('.g-stack[data-vgtk]')]){
		if(!stack.matches('.g-stack[data-vgtk]'))continue;
		const homogeneous=stack.getAttribute(axis==='width'?'data-vgtk-hhomogeneous':'data-vgtk-vhomogeneous')!=='false';
		for(const page of stack.children){
			if(page.hasAttribute('data-vgtk-inactive'))page.setAttribute('data-vgtk-requisition-inactive','');
			if(page.hasAttribute('data-vgtk-requisition-inactive'))page.toggleAttribute('data-vgtk-inactive',!homogeneous);
		}
		// Unlike a constrained allocation, intrinsic track sizing must honor
		// the largest child's minimum rather than minmax(0,1fr).
		stack.style.gridTemplateColumns='1fr';stack.style.gridTemplateRows='1fr';
	}
}
// CSS fr tracks have equal natural sizes, but their min-content size is
// normally the sum of distinct track minima. GtkBox instead multiplies
// the largest child minimum by the number of visible children.
export function measureHomogeneousBoxes(clone:HTMLElement,axis:'width'|'height'):void{
	const direction=axis==='width'?'horizontal':'vertical';
	const selector='.g-box.g-homogeneous.'+direction+':not(.g-buttonbox)';
	const boxes=[...(clone.matches(selector)?[clone]:[]),...clone.querySelectorAll<HTMLElement>(selector)].reverse();
	const auto=axis==='width'?'gridAutoColumns':'gridAutoRows';
	const template=axis==='width'?'gridTemplateColumns':'gridTemplateRows';
	for(const box of boxes){
		if(!box.getClientRects().length)continue;
		box.style[auto]='min-content';
		const tracks=getComputedStyle(box)[template].split(/\s+/).filter(v=>/^[-.0-9]+px$/.test(v)).map(parseFloat);
		box.style[auto]='minmax('+Math.ceil(Math.max(0,...tracks))+'px,1fr)';
	}
}
// gtk_window_compute_configure_request_size: explicit default/resize
// size overrides the guessed size on each axis, then minimum constraints
// are enforced. The descriptor is only a fallback when unspecified.
export function measureInitialClient(element:HTMLElement,width=-1,height=-1):{width:number;height:number}{
	const requested=(value:string|undefined,fallback:number)=>{
		const n=Number(value);
		return Number.isFinite(n)&&n>0?n:fallback;
	};
	return measureNaturalClient(element,requested(element.dataset.vgtkDefaultWidth,width),requested(element.dataset.vgtkDefaultHeight,height));
}
export function measureNaturalClient(element:HTMLElement,width=-1,height=-1):{width:number;height:number}{
	syncDialogInsets(element);refreshPangoNaturalSize(element);
	const clone=element.cloneNode(true) as HTMLElement;
	const host=element.parentElement;
	if(!host)throw Error('Natural client measurement requires a themed host');
	for(const node of [clone,...clone.querySelectorAll<HTMLElement>('[id]')])node.removeAttribute('id');
	clone.hidden=false;clone.removeAttribute('data-vgtk-inactive');
	prepareRequisitionClone(clone,'width');
	Object.assign(clone.style,{position:'absolute',visibility:'hidden',left:'-100000px',top:'0',pointerEvents:'none',flex:'none',maxWidth:'none',maxHeight:'none',width:'max-content',height:'max-content'});
	host.append(clone);
	try{
		measureHomogeneousBoxes(clone,'width');
		const naturalWidth=Math.ceil(clone.getBoundingClientRect().width);
		clone.style.width='min-content';
		const minimumWidth=Math.ceil(clone.getBoundingClientRect().width);
		const clientWidth=width>0?Math.max(width,minimumWidth):Math.max(1,naturalWidth);
		clone.style.boxSizing='border-box';clone.style.width=clientWidth+'px';
		prepareRequisitionClone(clone,'height');
		measureHomogeneousBoxes(clone,'height');
		clone.style.height='min-content';
		const minimumHeight=Math.ceil(clone.getBoundingClientRect().height);
		clone.style.height='max-content';
		const naturalHeight=Math.ceil(clone.getBoundingClientRect().height);
		return {width:clientWidth,height:height>0?Math.max(height,minimumHeight):Math.max(1,naturalHeight)};
	}finally{clone.remove();}
}
