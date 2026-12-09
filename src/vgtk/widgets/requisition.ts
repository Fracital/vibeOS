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
		for(const attr of [['data-vgtk-tree-width-request','vgtkTreeWidthRequest'],['data-vgtk-iconview-width-request','vgtkIconviewWidthRequest']] as const){
			const selector='['+attr[0]+']';
			for(const node of [...(clone.matches(selector)?[clone]:[]),...clone.querySelectorAll<HTMLElement>(selector)]){
				const width=Number(node.dataset[attr[1]]);
				node.style.contain='inline-size';
				node.style.containIntrinsicWidth=width+'px';
				node.style.width='auto';
				node.style.minWidth=node.style.minWidth||'0px';
			}
		}
	}
	// GtkViewport uses min-width/min-height: 100% at runtime to stretch its child across
	// empty scroll area; on measurement clones that percentage latches the live container size.
	for(const vp of [...(clone.matches('.g-viewport[data-vgtk]')?[clone]:[]),...clone.querySelectorAll<HTMLElement>('.g-viewport[data-vgtk]')]){
		if(axis==='width'&&vp.style.minWidth==='100%')vp.style.minWidth='0px';
		if(axis==='height'&&vp.style.minHeight==='100%')vp.style.minHeight='0px';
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
	// An allocated GtkButton hands its child the content allocation
	// (button.ts setChildAllocated); its requisition is the child's.
	for(const button of [clone,...clone.querySelectorAll<HTMLElement>('[data-vgtk-button-allocated]')]){
		if(!button.hasAttribute('data-vgtk-button-allocated'))continue;
		button.style.gridTemplateColumns='';button.style.gridTemplateRows='';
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
	// CSS Grid treats an explicit min-width/height (such as a theme's 16px button minimum)
	// as overriding automatic min-content contribution; keep whichever is larger per child.
	const gridSelector='.g-grid[data-vgtk]';
	const grids=[...(clone.matches(gridSelector)?[clone]:[]),...clone.querySelectorAll<HTMLElement>(gridSelector)].reverse();
	const minProp=axis==='width'?'minWidth':'minHeight';
	for(const grid of grids){
		if(!grid.getClientRects().length)continue;
		const items=[...grid.children].filter((c):c is HTMLElement=>c instanceof HTMLElement&&!c.hidden);
		if(!items.length)continue;
		const savedAuto=grid.style[auto];
		grid.style[auto]='min-content';
		const cssRects=items.map(item=>item.getBoundingClientRect()[axis]);
		const cssTracks=getComputedStyle(grid)[template].split(/\s+/).filter(v=>/^[-.0-9]+px$/.test(v)).map(parseFloat);
		const cleared:number[]=[];
		items.forEach((item,i)=>{if(!item.style[minProp]){item.style[minProp]='auto';cleared.push(i);}});
		const autoRects=items.map(item=>item.getBoundingClientRect()[axis]);
		for(const i of cleared){if(autoRects[i]<cssRects[i])items[i].style[minProp]='';}
		const autoTracks=getComputedStyle(grid)[template].split(/\s+/).filter(v=>/^[-.0-9]+px$/.test(v)).map(parseFloat);
		if(savedAuto==='1fr'){
			const maxTrack=Math.ceil(Math.max(0,...cssTracks,...autoTracks));
			grid.style[auto]='minmax('+maxTrack+'px,1fr)';
		}else{
			grid.style[auto]=savedAuto;
		}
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
	clone.dataset.vgtkMeasureClone='1';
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
		clone.style.height='max-content';
		const naturalHeight=Math.ceil(clone.getBoundingClientRect().height);
		let minimumHeight=naturalHeight;
		if(height>0){
			// Scrollable containers (GtkScrolledWindow, dialog content areas with
			// overflow:auto, or scrollable tab pages) can scroll inside an explicit
			// default-height instead of inflating minimumHeight to the full content height.
			const scrollable=[clone,...clone.querySelectorAll<HTMLElement>('.g-scrolledwindow, .dialog-content-area, [style*="overflow"]')];
			for(const node of scrollable){
				const cs=getComputedStyle(node);
				if(cs.overflowY==='auto'||cs.overflowY==='scroll'||node.classList.contains('g-scrolledwindow')){
					node.style.height='0px';
					node.style.flexBasis='0px';
				}
			}
			clone.style.height='min-content';
			minimumHeight=Math.ceil(clone.getBoundingClientRect().height);
		}
		return {width:clientWidth,height:height>0?Math.max(height,minimumHeight):Math.max(1,naturalHeight)};
	}finally{clone.remove();}
}
