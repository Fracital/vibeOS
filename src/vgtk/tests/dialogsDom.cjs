// Minimal DOM for the vgtk dialogs tests (file chooser, color chooser,
// overlay, label attributes) under node, which has no DOM. Copied from
// the aboutDialog.test.cjs shim, plus stubbed geometry (element.rect),
// attribute-value selectors, focus events and document.hasFocus.
// Requiring this file installs the globals.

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
	get nextSibling(){const p=this.parentNode;return p?p.childNodes[p.childNodes.indexOf(this)+1]??null:null;}
	get previousSibling(){const p=this.parentNode;return p?p.childNodes[p.childNodes.indexOf(this)-1]??null:null;}
	get isConnected(){let n=this;while(n.parentNode)n=n.parentNode;return n===this.ownerDocument;}
	get textContent(){return this.childNodes.map(c=>c.textContent).join('');}
	set textContent(value){for(const c of this.childNodes)c.parentNode=null;this.childNodes=[];if(value!=null&&value!=='')this.appendChild(this.ownerDocument.createTextNode(String(value)));}
	insertBefore(node,ref){
		if(node.nodeType===11){for(const c of [...node.childNodes])this.insertBefore(c,ref);return node;}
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
	get childElementCount(){return this.childNodes.filter(c=>c.nodeType===1).length;}
	get children(){return this.childNodes.filter(c=>c.nodeType===1);}
	*descendants(){for(const c of this.childNodes){if(c.nodeType===1){yield c;yield* c.descendants();}}}
	querySelectorAll(selector){return [...this.descendants()].filter(e=>e.matches(selector));}
	querySelector(selector){return this.querySelectorAll(selector)[0]??null;}
	addEventListener(type,fn,options){
		(this.listeners??=[]).push({type,fn,capture:options===true||options?.capture===true});
		options?.signal?.addEventListener('abort',()=>this.removeEventListener(type,fn));
	}
	removeEventListener(type,fn){this.listeners=(this.listeners??[]).filter(l=>l.type!==type||l.fn!==fn);}
	dispatchEvent(event){
		if(!event.target)Object.defineProperty(event,'target',{value:this,configurable:true});
		for(let n=this;n;n=n.parentNode){
			for(const l of [...(n.listeners??[])])if(l.type===event.type)l.fn.call(n,event);
			if(!event.bubbles||event.cancelBubble)break;
		}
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
class HTMLElement extends FakeNode{
	constructor(doc,tag){
		super(doc,1);this.localName=tag;this.tagName=tag.toUpperCase();this.attributes=new Map();
		this.style=new FakeStyle();this.classList=new FakeClassList(this);this.tabIndex=-1;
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
	get href(){return this.getAttribute('href')??'';}
	set href(v){this.setAttribute('href',v);}
	getAttribute(n){return this.attributes.has(n)?this.attributes.get(n):null;}
	setAttribute(n,v){this.attributes.set(n,String(v));}
	removeAttribute(n){this.attributes.delete(n);}
	hasAttribute(n){return this.attributes.has(n);}
	toggleAttribute(n,force){const on=force??!this.hasAttribute(n);if(on)this.setAttribute(n,'');else this.removeAttribute(n);return on;}
	// Single compound selectors: tag, .class, [attr] and tag.class forms.
	matches(selector){
		return selector.split(',').some(part=>{
			const m=/^([a-z0-9-]*)((?:\.[\w-]+)*)((?:\[[\w-]+(?:="[^"]*")?\])*)$/i.exec(part.trim());
			if(!m)return false;
			if(m[1]&&m[1].toLowerCase()!==this.localName)return false;
			if(m[2]&&!m[2].slice(1).split('.').every(c=>this.classList.contains(c)))return false;
			return !m[3]||[...m[3].matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)].every(a=>a[2]===undefined?this.hasAttribute(a[1]):this.getAttribute(a[1])===a[2]);
		});
	}
	closest(selector){for(let n=this;n&&n.nodeType===1;n=n.parentNode)if(n.matches(selector))return n;return null;}
	// tests set element.rect = {left,top,width,height} to stub layout
	getBoundingClientRect(){const r=this.rect??{left:0,top:0,width:0,height:0};return {x:r.left,y:r.top,left:r.left,top:r.top,right:r.left+r.width,bottom:r.top+r.height,width:r.width,height:r.height};}
	getClientRects(){return [];}
	get clientWidth(){return 0;}
	get clientHeight(){return 0;}
	get offsetWidth(){return 0;}
	get offsetHeight(){return 0;}
	get scrollWidth(){return 0;}
	get scrollHeight(){return 0;}
	focus(){
		const doc=this.ownerDocument,old=doc.activeElement;
		if(old===this)return;
		doc.activeElement=this;
		old?.dispatchEvent?.(new Event('focusout',{bubbles:true,relatedTarget:this}));
		this.dispatchEvent(new Event('focusin',{bubbles:true,relatedTarget:old}));
	}
	blur(){}
	click(){this.dispatchEvent(new Event('click',{bubbles:true}));}
	scrollIntoView(){}
	attachShadow(){return new FakeFragment(this.ownerDocument);}
	cloneNode(deep){
		const copy=this.ownerDocument.createElement(this.localName);
		for(const [n,v] of this.attributes)copy.setAttribute(n,v);
		Object.assign(copy.style,this.style);
		for(const [n,v] of this.style.custom)copy.style.custom.set(n,v);
		if(deep)for(const c of this.childNodes)copy.appendChild(c.cloneNode(true));
		return copy;
	}
}
class HTMLButtonElement extends HTMLElement{constructor(doc){super(doc,'button');this.type='submit';this.disabled=false;}}
class HTMLTextAreaElement extends HTMLElement{}
// <select> and <option> for GtkComboBoxText
class HTMLOptionElement extends HTMLElement{
	constructor(doc){super(doc,'option');this.disabled=false;}
	get text(){return this.textContent;}
	get value(){return this.getAttribute('value')??this.textContent;}
	set value(v){this.setAttribute('value',v);}
	get index(){return this.parentNode?this.parentNode.options.indexOf(this):0;}
	get selected(){return this.parentNode?.selectedIndex===this.index;}
}
class HTMLSelectElement extends HTMLElement{
	constructor(doc){super(doc,'select');this.index=-1;}
	get options(){return this.childNodes.filter(c=>c.localName==='option');}
	get selectedIndex(){return this.index<this.options.length?this.index:-1;}
	set selectedIndex(v){this.index=Number.isInteger(v)&&v>=0&&v<this.options.length?v:-1;}
	get selectedOptions(){const o=this.options[this.selectedIndex];return o?[o]:[];}
}
class HTMLInputElement extends HTMLElement{}
class HTMLImageElement extends HTMLElement{
	constructor(doc){super(doc,'img');this.alt='';this.draggable=true;this.srcset='';this.sizes='';this.complete=false;this.naturalWidth=0;this.naturalHeight=0;}
	get src(){return this.getAttribute('src')??'';}
	set src(v){this.setAttribute('src',v);}
	get currentSrc(){return this.src;}
	decode(){return Promise.resolve();}
}
class HTMLCanvasElement extends HTMLElement{constructor(doc){super(doc,'canvas');this.width=0;this.height=0;}getContext(){return null;}}
class Event{
	constructor(type,init={}){this.type=type;this.bubbles=Boolean(init.bubbles);this.defaultPrevented=false;this.cancelBubble=false;Object.assign(this,init);}
	preventDefault(){this.defaultPrevented=true;}
	stopPropagation(){this.cancelBubble=true;}
	stopImmediatePropagation(){this.cancelBubble=true;}
}
class CustomEvent extends Event{constructor(type,init={}){super(type,init);this.detail=init.detail;}}
class FakeDocument extends FakeNode{
	constructor(){
		super(null,9);this.ownerDocument=this;this.activeElement=null;
		this.location={origin:'http://localhost',href:'http://localhost/'};this.baseURI='http://localhost/';
		this.documentElement=this.createElement('html');this.appendChild(this.documentElement);
		this.head=this.createElement('head');this.body=this.createElement('body');this.documentElement.append(this.head,this.body);
		this.activeElement=this.body;
	}
	get ownerDocumentSelf(){return this;}
	hasFocus(){return true;}
	createElement(tag){
		tag=String(tag).toLowerCase();
		const types={button:HTMLButtonElement,img:HTMLImageElement,canvas:HTMLCanvasElement,select:HTMLSelectElement,option:HTMLOptionElement};
		if(types[tag])return new types[tag](this);
		if(tag==='textarea')return new HTMLTextAreaElement(this,tag);
		if(tag==='input')return new HTMLInputElement(this,tag);
		return new HTMLElement(this,tag);
	}
	createElementNS(_ns,tag){return this.createElement(tag);}
	createTextNode(data){return new FakeText(this,String(data));}
	createDocumentFragment(){return new FakeFragment(this);}
	createRange(){return {setStart(){},setEnd(){},selectNodeContents(){},collapse(){},getBoundingClientRect(){return {x:0,y:0,left:0,top:0,width:0,height:0,right:0,bottom:0};},getClientRects(){return [];}};}
	getSelection(){return {isCollapsed:true,rangeCount:0,anchorNode:null,focusNode:null,removeAllRanges(){},addRange(){},getRangeAt(){return null;},collapse(){},setBaseAndExtent(){}};}
	get fonts(){return {ready:Promise.resolve(),addEventListener(){},removeEventListener(){},check(){return true;}};}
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
const computed=new Proxy({},{get:(_t,k)=>k==='getPropertyValue'?()=>'':k==='color'?'rgb(82, 148, 226)':''});
const document=new FakeDocument();
const window={
	document,devicePixelRatio:1,
	matchMedia:()=>({matches:false,addEventListener(){},removeEventListener(){},addListener(){},removeListener(){}}),
	getComputedStyle:()=>computed,
	requestAnimationFrame:cb=>setTimeout(()=>cb(0),0),cancelAnimationFrame:id=>clearTimeout(id),
	addEventListener(){},removeEventListener(){},
};
document.defaultView=window;
class DOMRect{constructor(x=0,y=0,width=0,height=0){Object.assign(this,{x,y,width,height,left:x,top:y,right:x+width,bottom:y+height});}}
class Observer{observe(){}unobserve(){}disconnect(){}takeRecords(){return [];}}
Object.assign(globalThis,{
	document,window,Event,CustomEvent,DOMParser,HTMLElement,HTMLButtonElement,HTMLTextAreaElement,HTMLInputElement,HTMLImageElement,HTMLCanvasElement,
	Node:{ELEMENT_NODE:1,TEXT_NODE:3,DOCUMENT_FRAGMENT_NODE:11},Element:HTMLElement,
	ResizeObserver:Observer,DOMRect,MutationObserver:Observer,IntersectionObserver:Observer,
	getComputedStyle:window.getComputedStyle,matchMedia:window.matchMedia,devicePixelRatio:1,
	requestAnimationFrame:window.requestAnimationFrame,cancelAnimationFrame:window.cancelAnimationFrame,
	KeyboardEvent:Event,FocusEvent:Event,PointerEvent:Event,MouseEvent:Event,InputEvent:Event,
});
module.exports={document,window,Event,CustomEvent,HTMLElement};
