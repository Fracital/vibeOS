// Test-only environment for the vgtk node tests written as .mjs: loads the
// .ts sources with their extensionless imports through Node type stripping
// and gives the widgets a minimal structural DOM (properties, signals and
// tree structure; layout, paint and measurement are inert). A copy of the
// terminal dialogs.test-env.mjs shim, kept separate so the vgtk tests do not
// depend on a terminal file. Never imported by the build.
import {registerHooks} from 'node:module';
import ts from 'typescript';
import {existsSync,readFileSync} from 'node:fs';
import {fileURLToPath,pathToFileURL} from 'node:url';
import path from 'node:path';

registerHooks({
	resolve(spec,ctx,next){
		if((spec.startsWith('.')||spec.startsWith('/'))&&ctx.parentURL?.startsWith('file:')&&!/\.[cm]?[jt]s$/.test(spec)){
			const base=path.resolve(path.dirname(fileURLToPath(ctx.parentURL)),spec);
			for(const c of [base+'.ts',base+'/index.ts'])if(existsSync(c))return next(pathToFileURL(c).href,ctx);
		}
		return next(spec,ctx);
	},
	load(url,ctx,next){
		if(url.startsWith('file:')&&url.endsWith('.ts'))
			return {format:'module',source:ts.transpileModule(readFileSync(fileURLToPath(url),'utf8'),{
				fileName:fileURLToPath(url),
				compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext},
			}).outputText,shortCircuit:true};
		return next(url,ctx);
	},
});

class ClassList {
	constructor(el){this.el=el;this.set=new Set();}
	add(...c){for(const x of c)this.set.add(x);}
	remove(...c){for(const x of c)this.set.delete(x);}
	toggle(c,force){const on=force??!this.set.has(c);if(on)this.set.add(c);else this.set.delete(c);return on;}
	contains(c){return this.set.has(c);}
	get value(){return [...this.set].join(' ');}
	[Symbol.iterator](){return this.set[Symbol.iterator]();}
}
const styleProxy=()=>{
	const s={};
	return new Proxy(s,{get(t,k){
		if(k==='setProperty')return (n,v)=>{t[n]=v;};
		if(k==='getPropertyValue')return n=>t[n]??'';
		if(k==='removeProperty')return n=>{delete t[n];};
		return t[k]??'';
	},set(t,k,v){t[k]=v;return true;}});
};
const rect=()=>({x:0,y:0,left:0,top:0,right:0,bottom:0,width:0,height:0});
class Node {
	constructor(doc){this.ownerDocument=doc;this.childNodes=[];this.parentNode=null;}
	get children(){return this.childNodes.filter(n=>n instanceof Element);}
	get parentElement(){return this.parentNode instanceof Element?this.parentNode:null;}
	get firstChild(){return this.childNodes[0]??null;}
	get childElementCount(){return this.children.length;}
	get isConnected(){let n=this;while(n.parentNode)n=n.parentNode;return n===this.ownerDocument;}
	append(...nodes){for(const n of nodes)this.insertBefore(typeof n==='string'?this.ownerDocument.createTextNode(n):n,null);}
	prepend(...nodes){for(const n of nodes.reverse())this.insertBefore(typeof n==='string'?this.ownerDocument.createTextNode(n):n,this.childNodes[0]??null);}
	appendChild(n){this.insertBefore(n,null);return n;}
	insertBefore(n,ref){
		n.remove?.();
		const i=ref?this.childNodes.indexOf(ref):-1;
		if(i<0)this.childNodes.push(n);else this.childNodes.splice(i,0,n);
		n.parentNode=this;return n;
	}
	get nextSibling(){const p=this.parentNode;return p?p.childNodes[p.childNodes.indexOf(this)+1]??null:null;}
	get previousSibling(){const p=this.parentNode;return p?p.childNodes[p.childNodes.indexOf(this)-1]??null:null;}
	get lastChild(){return this.childNodes.at(-1)??null;}
	before(...nodes){const p=this.parentNode;for(const n of nodes)p.insertBefore(n,this);}
	after(...nodes){const p=this.parentNode,next=this.nextSibling;for(const n of nodes)p.insertBefore(n,next);}
	removeChild(n){const i=this.childNodes.indexOf(n);if(i>=0)this.childNodes.splice(i,1);n.parentNode=null;return n;}
	remove(){this.parentNode?.removeChild(this);}
	replaceChildren(...nodes){for(const n of [...this.childNodes])this.removeChild(n);this.append(...nodes);}
	contains(n){for(;n;n=n.parentNode)if(n===this)return true;return false;}
	get textContent(){return this.childNodes.map(n=>n.textContent).join('');}
	set textContent(v){this.replaceChildren();if(v!=='')this.append(String(v));}
	cloneNode(){return this.ownerDocument.createElement(this.tagName??'div');}
	addEventListener(type,fn){(this.listeners??=new Map()).set(fn,type);}
	removeEventListener(type,fn){this.listeners?.delete(fn);}
	dispatchEvent(e){
		e.target??=this;
		for(let n=this;n&&!e.propagationStopped;n=n.parentNode)for(const [fn,type] of [...(n.listeners??[])])if(type===e.type){e.currentTarget=n;fn.call(n,e);}
		return !e.defaultPrevented;
	}
}
class Text extends Node {constructor(doc,t){super(doc);this.data=t;this.nodeType=3;}get textContent(){return this.data;}set textContent(v){this.data=v;}}
class Element extends Node {
	constructor(doc,tag){
		super(doc);this.nodeType=1;this.localName=tag.toLowerCase();this.tagName=tag.toUpperCase();this.attributes=new Map();this.classList=new ClassList(this);this.style=styleProxy();this.dataset={};
		this.hidden=false;this.tabIndex=-1;this.id='';this.title='';this.value='';this.disabled=false;this.type='';
		if(this.tagName==='SELECT'){this.options=[];this.selectedIndex=-1;}
	}
	get className(){return this.classList.value;}
	set className(v){this.classList=new ClassList(this);for(const c of String(v).split(/\s+/).filter(Boolean))this.classList.add(c);}
	setAttribute(k,v){this.attributes.set(k,String(v));if(k==='id')this.id=String(v);}
	getAttribute(k){return this.attributes.get(k)??null;}
	removeAttribute(k){this.attributes.delete(k);}
	hasAttribute(k){return this.attributes.has(k);}
	toggleAttribute(k,f){const on=f??!this.attributes.has(k);if(on)this.attributes.set(k,'');else this.attributes.delete(k);return on;}
	getBoundingClientRect(){return rect();}
	getClientRects(){return [];}
	get clientWidth(){return 0;}
	get clientHeight(){return 0;}
	get offsetLeft(){return 0;}
	get offsetTop(){return 0;}
	querySelector(sel){return this.querySelectorAll(sel)[0]??null;}
	querySelectorAll(sel){
		const tag=/^[a-z]+$/i.test(sel)?sel.toUpperCase():null,out=[];
		const walk=n=>{for(const c of n.children){if(tag&&c.tagName===tag)out.push(c);walk(c);}};
		walk(this);return out;
	}
	matches(){return false;}
	closest(){return null;}
	focus(){this.ownerDocument.activeElement=this;}
	blur(){}
	click(){this.dispatchEvent(new Event('click'));}
	setPointerCapture(){}
	releasePointerCapture(){}
	setSelectionRange(){}
	getContext(){return null;}
	animate(){return {cancel(){},finished:Promise.resolve()};}
	get selectedOptions(){return this.options?this.options.filter((_o,i)=>i===this.selectedIndex):[];}
}
class SelectElement extends Element {
	constructor(doc){super(doc,'select');}
	append(...nodes){super.append(...nodes);this.syncOptions();}
	replaceChildren(...nodes){super.replaceChildren(...nodes);this.syncOptions();this.selectedIndex=-1;}
	syncOptions(){this.options=this.children.filter(c=>c.tagName==='OPTION');this.options.forEach((o,i)=>{o.index=i;o.selected=i===this.selectedIndex;});}
	get selectedIndex(){return this._selected??-1;}
	set selectedIndex(v){this._selected=v<0||v>=(this.options?.length??0)?-1:v;this.options?.forEach((o,i)=>{o.selected=i===this._selected;});}
}
class OptionElement extends Element {
	constructor(doc){super(doc,'option');}
	get text(){return this.textContent;}
}
class Document extends Node {
	constructor(){
		super(null);this.ownerDocument=this;
		this.documentElement=new Element(this,'html');this.head=new Element(this,'head');this.body=new Element(this,'body');
		this.documentElement.ownerDocument=this.head.ownerDocument=this.body.ownerDocument=this;
		this.append(this.documentElement);this.documentElement.append(this.head,this.body);this.activeElement=this.body;
		this.defaultView=globalThis;
	}
	createElement(tag){
		const t=tag.toLowerCase();
		return t==='select'?new SelectElement(this):t==='option'?new OptionElement(this):new Element(this,t);
	}
	createElementNS(_ns,tag){return this.createElement(tag);}
	createTextNode(t){return new Text(this,t);}
	createDocumentFragment(){return new Element(this,'fragment');}
	elementFromPoint(){return null;}
	hasFocus(){return false;}
	querySelectorAll(sel){return this.documentElement.querySelectorAll(sel);}
	querySelector(sel){return this.documentElement.querySelector(sel);}
	getSelection(){return null;}
	get fonts(){return {ready:Promise.resolve(),addEventListener(){},check:()=>true};}
}

// Pango markup subset for GtkLabel.setMarkup: elements, attributes, entities
class DOMParser {
	parseFromString(text){
		const doc=globalThis.document,root=doc.createElement('markup'),stack=[root];
		const decode=t=>t.replace(/&(lt|gt|amp|quot|apos|#39);/g,(_m,e)=>({lt:'<',gt:'>',amp:'&',quot:'"',apos:"'",'#39':"'"})[e]);
		let error=false;
		for(const m of text.replace(/^<markup>|<\/markup>$/g,'').matchAll(/<(\/?)([a-z]+)([^>]*)>|([^<]+)/g)){
			if(m[4]!==undefined){stack.at(-1).append(doc.createTextNode(decode(m[4])));continue;}
			if(m[1]){if(stack.at(-1).localName!==m[2])error=true;else stack.pop();continue;}
			const el=doc.createElement(m[2]);
			for(const a of m[3].matchAll(/([a-z_]+)="([^"]*)"/g))el.setAttribute(a[1],decode(a[2]));
			stack.at(-1).append(el);
			if(!m[3].trim().endsWith('/'))stack.push(el);
		}
		if(stack.length!==1)error=true;
		return {documentElement:root,querySelector:sel=>sel==='parsererror'&&error?{}:null};
	}
}

export function installDom(){
	if(globalThis.document)return;
	const doc=new Document();
	Object.assign(globalThis,{
		document:doc,
		HTMLElement:Element,Element,Node,Text,HTMLButtonElement:class extends Element{},HTMLTextAreaElement:class extends Element{},
		HTMLImageElement:class extends Element{},HTMLInputElement:class extends Element{},HTMLCanvasElement:class extends Element{},HTMLSelectElement:SelectElement,
		DOMParser,
		ResizeObserver:class{observe(){}unobserve(){}disconnect(){}},
		MutationObserver:class{observe(){}disconnect(){}takeRecords(){return [];}},
		getComputedStyle:()=>styleProxy(),
		requestAnimationFrame:fn=>setTimeout(()=>fn(0),0),cancelAnimationFrame:id=>clearTimeout(id),
		devicePixelRatio:1,innerWidth:1024,innerHeight:768,
		matchMedia:()=>({matches:false,addEventListener(){},removeEventListener(){}}),
		ImageData:class{constructor(data,width,height){this.data=data;this.width=width;this.height=height;}},
	});
	Node.TEXT_NODE=3;Node.ELEMENT_NODE=1;
	globalThis.window=globalThis;
	globalThis.addEventListener??=()=>{};globalThis.removeEventListener??=()=>{};
}
