// Minimal DOM for the menubar and notebook tests under node, which has no
// DOM, and the repository has no DOM dependency. Derived from the shim in
// aboutDialog.test.cjs, with a capture phase, settable layout rectangles
// (el.rect = {left, top, width, height}), elementFromPoint over those
// rectangles, pointer capture and event timestamps.
const camel=name=>name.replace(/-([a-z])/g,(_m,c)=>c.toUpperCase());
class FakeStyle{
	constructor(){Object.defineProperty(this,'custom',{value:new Map()});}
	setProperty(name,value){if(name.startsWith('--'))this.custom.set(name,String(value));else this[camel(name)]=String(value);}
	getPropertyValue(name){return name.startsWith('--')?this.custom.get(name)??'':this[camel(name)]??'';}
	removeProperty(name){if(name.startsWith('--'))this.custom.delete(name);else delete this[camel(name)];}
}
class FakeNode{
	constructor(doc,type){this.ownerDocument=doc;this.nodeType=type;this.childNodes=[];this.parentNode=null;}
	get parentElement(){return this.parentNode&&this.parentNode.nodeType===1?this.parentNode:null;}
	get firstChild(){return this.childNodes[0]??null;}
	get lastChild(){return this.childNodes.at(-1)??null;}
	get firstElementChild(){return this.children[0]??null;}
	get nextSibling(){const p=this.parentNode;return p?p.childNodes[p.childNodes.indexOf(this)+1]??null:null;}
	get previousSibling(){const p=this.parentNode;return p?p.childNodes[p.childNodes.indexOf(this)-1]??null:null;}
	get isConnected(){let n=this;while(n.parentNode)n=n.parentNode;return n===this.ownerDocument;}
	get textContent(){return this.childNodes.map(c=>c.textContent).join('');}
	set textContent(value){for(const c of this.childNodes)c.parentNode=null;this.childNodes=[];if(value!=null&&value!=='')this.appendChild(this.ownerDocument.createTextNode(String(value)));}
	insertBefore(node,ref){
		if(node.nodeType===11){for(const c of [...node.childNodes])this.insertBefore(c,ref);return node;}
		if(node===ref)return node;
		node.parentNode?.removeChild(node);
		const i=ref?this.childNodes.indexOf(ref):-1;
		if(i<0)this.childNodes.push(node);else this.childNodes.splice(i,0,node);
		node.parentNode=this;return node;
	}
	appendChild(node){return this.insertBefore(node,null);}
	removeChild(node){const i=this.childNodes.indexOf(node);if(i>=0)this.childNodes.splice(i,1);node.parentNode=null;return node;}
	remove(){this.parentNode?.removeChild(this);}
	wrap(items){return items.map(n=>typeof n==='string'?this.ownerDocument.createTextNode(n):n);}
	append(...items){for(const n of this.wrap(items))this.appendChild(n);}
	prepend(...items){const first=this.firstChild;for(const n of this.wrap(items))this.insertBefore(n,first);}
	before(...items){for(const n of this.wrap(items))this.parentNode?.insertBefore(n,this);}
	after(...items){const next=this.nextSibling;for(const n of this.wrap(items))this.parentNode?.insertBefore(n,next);}
	replaceChildren(...items){this.textContent='';this.append(...items);}
	replaceWith(...items){this.before(...items);this.remove();}
	contains(node){for(let n=node;n;n=n.parentNode)if(n===this)return true;return false;}
	hasChildNodes(){return this.childNodes.length>0;}
	get childElementCount(){return this.children.length;}
	get children(){return this.childNodes.filter(c=>c.nodeType===1);}
	*descendants(){for(const c of this.childNodes){if(c.nodeType===1){yield c;yield* c.descendants();}}}
	querySelectorAll(selector){return [...this.descendants()].filter(e=>e.matches(selector));}
	querySelector(selector){return this.querySelectorAll(selector)[0]??null;}
	addEventListener(type,fn,options){
		const capture=options===true||options?.capture===true;
		(this.listeners??=[]).push({type,fn,capture});
		options?.signal?.addEventListener('abort',()=>this.removeEventListener(type,fn,options));
	}
	removeEventListener(type,fn,options){const capture=options===true||options?.capture===true;this.listeners=(this.listeners??[]).filter(l=>l.type!==type||l.fn!==fn||l.capture!==capture);}
	dispatchEvent(event){
		if(!event.target)Object.defineProperty(event,'target',{value:this,configurable:true});
		const path=[];for(let n=this;n;n=n.parentNode)path.push(n);
		const run=(n,capture)=>{
			Object.defineProperty(event,'currentTarget',{value:n,configurable:true});
			for(const l of [...(n.listeners??[])])if(l.type===event.type&&(n===this||l.capture===capture)&&(n.listeners??[]).includes(l))l.fn.call(n,event);
		};
		for(let i=path.length-1;i>0&&!event.cancelBubble;i--)run(path[i],true);
		if(!event.cancelBubble)run(this,false);
		for(let i=1;i<path.length&&event.bubbles&&!event.cancelBubble;i++)run(path[i],false);
		return !event.defaultPrevented;
	}
}
class FakeText extends FakeNode{
	constructor(doc,data){super(doc,3);this.data=data;}
	get textContent(){return this.data;}
	set textContent(value){this.data=String(value);}
	get nodeValue(){return this.data;}
	cloneNode(){return new FakeText(this.ownerDocument,this.data);}
}
class FakeFragment extends FakeNode{constructor(doc){super(doc,11);}}
class FakeClassList{
	constructor(el){this.el=el;}
	get names(){return (this.el.getAttribute('class')??'').split(/\s+/).filter(Boolean);}
	set names(list){this.el.setAttribute('class',[...new Set(list)].join(' '));}
	add(...n){this.names=[...this.names,...n];}
	remove(...n){this.names=this.names.filter(x=>!n.includes(x));}
	contains(n){return this.names.includes(n);}
	toggle(n,force){const on=force??!this.contains(n);if(on)this.add(n);else this.remove(n);return on;}
	[Symbol.iterator](){return this.names[Symbol.iterator]();}
	get length(){return this.names.length;}
}
const zero={x:0,y:0,left:0,top:0,right:0,bottom:0,width:0,height:0};
class HTMLElement extends FakeNode{
	constructor(doc,tag){
		super(doc,1);this.localName=tag;this.tagName=tag.toUpperCase();this.attributes=new Map();
		this.style=new FakeStyle();this.classList=new FakeClassList(this);this.tabIndex=-1;this.rect=undefined;this.captured=new Set();
		this.dataset=new Proxy({},{
			get:(_t,k)=>typeof k==='string'?this.getAttribute('data-'+k.replace(/[A-Z]/g,c=>'-'+c.toLowerCase()))??undefined:undefined,
			set:(_t,k,v)=>{this.setAttribute('data-'+String(k).replace(/[A-Z]/g,c=>'-'+c.toLowerCase()),v);return true;},
			deleteProperty:(_t,k)=>{this.removeAttribute('data-'+String(k).replace(/[A-Z]/g,c=>'-'+c.toLowerCase()));return true;},
		});
	}
	get className(){return this.getAttribute('class')??'';}
	set className(v){this.setAttribute('class',v);}
	get id(){return this.getAttribute('id')??'';}
	set id(v){this.setAttribute('id',v);}
	get hidden(){return this.hasAttribute('hidden');}
	set hidden(v){this.toggleAttribute('hidden',Boolean(v));}
	get title(){return this.getAttribute('title')??'';}
	set title(v){this.setAttribute('title',v);}
	get draggable(){return this.getAttribute('draggable')==='true';}
	set draggable(v){this.setAttribute('draggable',String(Boolean(v)));}
	getAttribute(n){return this.attributes.has(n)?this.attributes.get(n):null;}
	setAttribute(n,v){this.attributes.set(n,String(v));}
	removeAttribute(n){this.attributes.delete(n);}
	hasAttribute(n){return this.attributes.has(n);}
	toggleAttribute(n,force){const on=force??!this.hasAttribute(n);if(on)this.setAttribute(n,'');else this.removeAttribute(n);return on;}
	matches(selector){
		return selector.split(',').some(part=>{
			const m=/^([a-z0-9-]*)((?:\.[\w-]+)*)((?:\[[\w-]+\])*)$/i.exec(part.trim());
			if(!m)return false;
			if(m[1]&&m[1].toLowerCase()!==this.localName)return false;
			if(m[2]&&!m[2].slice(1).split('.').every(c=>this.classList.contains(c)))return false;
			return !m[3]||[...m[3].matchAll(/\[([\w-]+)\]/g)].every(a=>this.hasAttribute(a[1]));
		});
	}
	closest(selector){for(let n=this;n&&n.nodeType===1;n=n.parentNode)if(n.matches(selector))return n;return null;}
	getBoundingClientRect(){
		if(!this.rect||!this.isConnected||this.closest('[hidden]')||this.style.display==='none')return {...zero};
		const {left,top,width,height}=this.rect;return {x:left,y:top,left,top,width,height,right:left+width,bottom:top+height};
	}
	getClientRects(){return this.rect?[this.getBoundingClientRect()]:[];}
	get clientWidth(){return this.rect?.width??0;}
	get clientHeight(){return this.rect?.height??0;}
	get offsetWidth(){return this.rect?.width??0;}
	get offsetHeight(){return this.rect?.height??0;}
	get scrollWidth(){return 0;}
	get scrollHeight(){return 0;}
	setPointerCapture(id){this.captured.add(id);}
	releasePointerCapture(id){this.captured.delete(id);}
	hasPointerCapture(id){return this.captured.has(id);}
	focus(){this.ownerDocument.activeElement=this;}
	blur(){}
	click(){this.dispatchEvent(new Event('click',{bubbles:true}));}
	scrollIntoView(){}
	attachShadow(){return new FakeFragment(this.ownerDocument);}
	cloneNode(deep){
		const copy=this.ownerDocument.createElement(this.localName);
		for(const [n,v] of this.attributes)copy.setAttribute(n,v);
		Object.assign(copy.style,this.style);
		if(deep)for(const c of this.childNodes)copy.appendChild(c.cloneNode(true));
		return copy;
	}
}
class HTMLButtonElement extends HTMLElement{constructor(doc){super(doc,'button');this.type='submit';this.disabled=false;}}
class HTMLImageElement extends HTMLElement{
	constructor(doc){super(doc,'img');this.alt='';this.complete=false;this.naturalWidth=0;this.naturalHeight=0;}
	get src(){return this.getAttribute('src')??'';}
	set src(v){this.setAttribute('src',v);}
	decode(){return Promise.resolve();}
}
class HTMLCanvasElement extends HTMLElement{constructor(doc){super(doc,'canvas');this.width=0;this.height=0;}getContext(){return null;}}
let clock=0;
class Event{
	constructor(type,init={}){this.type=type;this.bubbles=Boolean(init.bubbles);this.cancelable=Boolean(init.cancelable);this.defaultPrevented=false;this.cancelBubble=false;this.timeStamp=clock;Object.assign(this,init);}
	preventDefault(){this.defaultPrevented=true;}
	stopPropagation(){this.cancelBubble=true;}
	stopImmediatePropagation(){this.cancelBubble=true;}
}
class CustomEvent extends Event{constructor(type,init={}){super(type,init);this.detail=init.detail;}}
class DOMRect{constructor(x=0,y=0,width=0,height=0){Object.assign(this,{x,y,width,height,left:x,top:y,right:x+width,bottom:y+height});}}
class FakeDocument extends FakeNode{
	constructor(){
		super(null,9);this.ownerDocument=this;this.activeElement=null;
		this.location={origin:'http://localhost',href:'http://localhost/'};this.baseURI='http://localhost/';
		this.documentElement=this.createElement('html');this.appendChild(this.documentElement);
		this.head=this.createElement('head');this.body=this.createElement('body');this.documentElement.append(this.head,this.body);
		this.activeElement=this.body;
	}
	createElement(tag){
		tag=String(tag).toLowerCase();
		const types={button:HTMLButtonElement,img:HTMLImageElement,canvas:HTMLCanvasElement};
		return types[tag]?new types[tag](this):new HTMLElement(this,tag);
	}
	createElementNS(_ns,tag){return this.createElement(tag);}
	createTextNode(data){return new FakeText(this,String(data));}
	createDocumentFragment(){return new FakeFragment(this);}
	createRange(){return {setStart(){},setEnd(){},selectNodeContents(){},collapse(){},getBoundingClientRect(){return {...zero};},getClientRects(){return [];}};}
	getSelection(){return {isCollapsed:true,rangeCount:0,removeAllRanges(){},addRange(){},collapse(){}};}
	hasFocus(){return true;}
	get fonts(){return {ready:Promise.resolve(),addEventListener(){},removeEventListener(){},check(){return true;}};}
	// the deepest laid out element whose rectangle holds the point
	elementFromPoint(x,y){
		let best=null,depth=-1;
		const walk=(el,d)=>{
			for(const c of el.children){
				if(c.hidden||c.style.display==='none'||c.style.pointerEvents==='none')continue;
				const r=c.getBoundingClientRect();
				if(c.rect&&x>=r.left&&x<r.right&&y>=r.top&&y<r.bottom&&d>=depth){best=c;depth=d;}
				walk(c,d+1);
			}
		};
		walk(this.body,0);
		return best;
	}
}
// application/xml parsing for pangoMarkup: elements, attributes, text and
// the five XML entities plus numeric references.
const entity=text=>text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi,(_m,e)=>e[0]==='#'?String.fromCodePoint(e[1]==='x'||e[1]==='X'?parseInt(e.slice(2),16):Number(e.slice(1))):{amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"}[e.toLowerCase()]);
class DOMParser{
	parseFromString(source){
		const doc=new FakeDocument();doc.textContent='';
		const stack=[doc];
		const error=()=>{const d=new FakeDocument();d.textContent='';d.appendChild(d.createElement('parsererror'));d.documentElement=d.firstChild;return d;};
		const re=/<\/([\w:-]+)\s*>|<([\w:-]+)((?:\s+[\w:-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)|(<)/g;
		for(const m of source.matchAll(re)){
			const top=stack.at(-1);
			if(m[6])return error();
			if(m[5]!==undefined){if(/&(?!#x[0-9a-f]+;|#\d+;|amp;|lt;|gt;|quot;|apos;)/i.test(m[5]))return error();top.appendChild(doc.createTextNode(entity(m[5])));continue;}
			if(m[1]){if(top.localName!==m[1])return error();stack.pop();continue;}
			const el=doc.createElement(m[2]);
			for(const a of m[3].matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g))el.setAttribute(a[1],entity(a[2]??a[3]));
			top.appendChild(el);if(!m[4])stack.push(el);
		}
		if(stack.length!==1)return error();
		doc.documentElement=doc.firstChild;
		return doc;
	}
}

function install(){
	const computed=new Proxy({},{get:(_t,k)=>k==='getPropertyValue'?()=>'':''});
	const document=new FakeDocument();
	const window={
		document,devicePixelRatio:1,innerWidth:1024,innerHeight:768,
		matchMedia:()=>({matches:false,addEventListener(){},removeEventListener(){},addListener(){},removeListener(){}}),
		getComputedStyle:()=>computed,
		requestAnimationFrame:cb=>setTimeout(()=>cb(0),0),cancelAnimationFrame:id=>clearTimeout(id),
		addEventListener(){},removeEventListener(){},
	};
	document.defaultView=window;
	class Observer{observe(){}unobserve(){}disconnect(){}takeRecords(){return [];}}
	Object.assign(globalThis,{
		document,window,Event,CustomEvent,DOMRect,DOMParser,HTMLElement,HTMLButtonElement,HTMLImageElement,HTMLCanvasElement,
		Node:{ELEMENT_NODE:1,TEXT_NODE:3,DOCUMENT_FRAGMENT_NODE:11},Element:HTMLElement,
		ResizeObserver:Observer,MutationObserver:Observer,IntersectionObserver:Observer,
		getComputedStyle:window.getComputedStyle,matchMedia:window.matchMedia,devicePixelRatio:1,
		requestAnimationFrame:window.requestAnimationFrame,cancelAnimationFrame:window.cancelAnimationFrame,
		KeyboardEvent:Event,FocusEvent:Event,PointerEvent:Event,MouseEvent:Event,InputEvent:Event,
	});
	return document;
}
// event helpers; time sets the timeStamp of later events
const setTime=ms=>{clock=ms;};
const key=(target,k,extra={})=>{const e=new Event('keydown',{bubbles:true,cancelable:true,key:k,ctrlKey:false,altKey:false,shiftKey:false,metaKey:false,...extra});target.dispatchEvent(e);return e;};
const pointer=(target,type,x=0,y=0,extra={})=>{const e=new Event(type,{bubbles:true,cancelable:true,button:0,buttons:type==='pointerup'?0:1,pointerId:1,clientX:x,clientY:y,...extra});target.dispatchEvent(e);return e;};
module.exports={install,setTime,key,pointer,Event};
