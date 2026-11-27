import {identityClientFilter} from './pixbufPaint';
// Cairo solid ARGB32 OVER for an unblurred inset line on a uniform
// opaque menubar. The theme supplies the source alpha and CSS geometry.
// Other shadows and nonuniform backdrops keep the original CSS path.
import {multiplyByte} from './pixbufPaint';
const installed=new WeakSet<Document>();
function backdrop(node:HTMLElement):number[]|undefined{
	for(let e:HTMLElement|null=node;e;e=e.parentElement){
		const css=getComputedStyle(e);
		if(css.backgroundImage!=='none'||css.opacity!=='1'||!identityClientFilter(e,css)||css.mixBlendMode!=='normal')return;
		const m=/^rgba?\((.*)\)$/.exec(css.backgroundColor);
		if(!m)return;
		const values=m[1].split(/[,\s/]+/).filter(Boolean).map(Number);
		if(values.length===3||values.length===4&&values[3]===1)return values.slice(0,3);
		if(values.length!==4||values[3]!==0)return;
	}
}
export function installMenubarPaint(doc:Document):void{
	if(installed.has(doc))return;installed.add(doc);
	let pending=false;
	const paint=()=>{
		pending=false;
		for(const node of doc.querySelectorAll<HTMLElement>('.g-menubar,.menubar')){
			const css=getComputedStyle(node);
			const source=css.getPropertyValue('--vgtk-menubar-shadow-alpha').trim();
			const alpha=Number(source),bg=source&&Number.isInteger(alpha)&&alpha>=0&&alpha<=255?backdrop(node):undefined;
			const value=bg?'rgb('+bg.map(c=>multiplyByte(c,255-alpha)).join(',')+')':'';
			if(node.style.getPropertyValue('--vgtk-menubar-shadow-paint')!==value){
				if(value)node.style.setProperty('--vgtk-menubar-shadow-paint',value);
				else node.style.removeProperty('--vgtk-menubar-shadow-paint');
			}
		}
	};
	const schedule=()=>{if(!pending){pending=true;doc.defaultView?.requestAnimationFrame(paint);}};
	new MutationObserver(schedule).observe(doc.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:['class','style','hidden']});
	for(const event of ['resize','focusin','focusout','pointerover','pointerout'])doc.defaultView?.addEventListener(event,schedule,true);
	doc.addEventListener('vgtk:theme-changed',schedule);schedule();
}
