import {canvasPaintEnabled,createFrameDomCache,type FrameDomCache,identityClientFilter,multiplyByte,painterEventRelevant,painterMutationRelevant} from './pixbufPaint';
const installed=new WeakSet<Document>();
function backdrop(node:HTMLElement,frame:FrameDomCache):number[]|undefined{
	for(let e:HTMLElement|null=node;e;e=e.parentElement){
		const css=frame.style(e);
		if(css.backgroundImage!=='none'||css.opacity!=='1'||!identityClientFilter(e,css)||css.mixBlendMode!=='normal')return;
		const m=/^rgba?\((.*)\)$/.exec(css.backgroundColor);
		if(!m)return;
		const values=m[1].split(/[,\s/]+/).filter(Boolean).map(Number);
		if(values.length===3||values.length===4&&values[3]===1)return values.slice(0,3);
		if(values.length!==4||values[3]!==0)return;
	}
}
export function installMenubarPaint(doc:Document):void{
	if(!canvasPaintEnabled(doc))return;
	if(installed.has(doc))return;installed.add(doc);
	let pending=false,hasMenubars=false;
	let observer:MutationObserver|undefined;
	const paint=()=>{
		pending=false;
		const bars=[...doc.querySelectorAll<HTMLElement>('.g-menubar,.menubar')];
		hasMenubars=bars.length>0;
		if(!hasMenubars){observer?.takeRecords();return;}
		const frame=createFrameDomCache(doc.defaultView!);
		const updates:[HTMLElement,string][]=[];
		for(const node of bars){
			const css=frame.style(node);
			const source=css.getPropertyValue('--vgtk-menubar-shadow-alpha').trim();
			const alpha=Number(source),bg=source&&Number.isInteger(alpha)&&alpha>=0&&alpha<=255?backdrop(node,frame):undefined;
			const value=bg?'rgb('+bg.map(c=>multiplyByte(c,255-alpha)).join(',')+')':'';
			if(node.style.getPropertyValue('--vgtk-menubar-shadow-paint')!==value)updates.push([node,value]);
		}
		for(const [node,value] of updates){
			if(value)node.style.setProperty('--vgtk-menubar-shadow-paint',value);
			else node.style.removeProperty('--vgtk-menubar-shadow-paint');
		}
		observer?.takeRecords();
	};
	const schedule=()=>{if(!pending){pending=true;doc.defaultView?.requestAnimationFrame(paint);}};
	const targets=()=>hasMenubars||doc.querySelector('.g-menubar,.menubar')!==null;
	observer=new MutationObserver(records=>{if(painterMutationRelevant(records,doc,targets))schedule();});
	observer.observe(doc.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:['class','style','hidden']});
	const onEvent=(event:Event)=>{if(painterEventRelevant(event,targets,'.g-menubar,.menubar'))schedule();};
	for(const event of ['focusin','focusout','pointerover','pointerout'])doc.defaultView?.addEventListener(event,onEvent,true);
	doc.defaultView?.addEventListener('resize',schedule,true);
	doc.addEventListener('vgtk:theme-changed',schedule);schedule();
}
