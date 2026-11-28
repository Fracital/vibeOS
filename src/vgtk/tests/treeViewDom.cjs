// Minimal DOM for constructing vgtk widgets under node:test. It models the
// tree, attributes, events (capture, target, bubble up to window), focus and
// table sections; layout is explicit: getBoundingClientRect returns the rect a
// test assigned with setRect, and getClientRects is empty, so vgtk's layout
// measurement passes return early as they do for an unmapped widget.
'use strict';
const kebab=name=>name.replace(/[A-Z]/g,c=>'-'+c.toLowerCase());
const camel=name=>name.replace(/-([a-z])/g,(_,c)=>c.toUpperCase());
class Rect{constructor(x=0,y=0,width=0,height=0){Object.assign(this,{x,y,width,height,left:x,top:y,right:x+width,bottom:y+height});}}
class FakeEvent{
	constructor(type,init={}){
		Object.assign(this,{bubbles:false,cancelable:true,composed:false},init);
		this.type=type;this.defaultPrevented=false;this.target=null;this.currentTarget=null;
		this.propagationStopped=false;this.immediateStopped=false;this.isComposing=Boolean(init.isComposing);
	}
	preventDefault(){if(this.cancelable)this.defaultPrevented=true;}
	stopPropagation(){this.propagationStopped=true;}
	stopImmediatePropagation(){this.propagationStopped=true;this.immediateStopped=true;}
}
class Target{
	constructor(){this.listeners=[];}
	addEventListener(type,callback,options={}){
		if(!callback)return;
		const capture=typeof options==='boolean'?options:Boolean(options.capture);
		const signal=typeof options==='object'?options.signal:undefined;
		if(signal?.aborted)return;
		const entry={type,callback,capture};
		this.listeners.push(entry);
		signal?.addEventListener('abort',()=>this.removeEventListener(type,callback,{capture}));
	}
	removeEventListener(type,callback,options={}){
		const capture=typeof options==='boolean'?options:Boolean(options.capture);
		this.listeners=this.listeners.filter(e=>!(e.type===type&&e.callback===callback&&e.capture===capture));
	}
	invoke(event,phase){
		for(const entry of [...this.listeners]){
			if(entry.type!==event.type||!this.listeners.includes(entry))continue;
			if(phase==='capture'&&!entry.capture||phase==='bubble'&&entry.capture)continue;
			event.currentTarget=this;
			if(typeof entry.callback==='function')entry.callback.call(this,event);else entry.callback.handleEvent(event);
			if(event.immediateStopped)return;
		}
		const handler=this['on'+event.type];
		if(phase!=='capture'&&typeof handler==='function'){event.currentTarget=this;handler.call(this,event);}
	}
	dispatchEvent(event){
		event.target=this;
		const path=[];
		for(let node=this.parentNode;node;node=node.parentNode)path.push(node);
		if(path.at(-1)?.nodeType===9&&path.at(-1).defaultView)path.push(path.at(-1).defaultView);
		for(const node of [...path].reverse()){node.invoke(event,'capture');if(event.propagationStopped)return !event.defaultPrevented;}
		this.invoke(event,'target');
		if(event.bubbles&&!event.propagationStopped)for(const node of path){node.invoke(event,'bubble');if(event.propagationStopped)break;}
		return !event.defaultPrevented;
	}
}
class Node extends Target{
	constructor(document){super();this.ownerDocument=document;this.parentNode=null;this.childNodes=[];}
	get parentElement(){return this.parentNode instanceof Element?this.parentNode:null;}
	get children(){return this.childNodes.filter(n=>n instanceof Element);}
	get firstChild(){return this.childNodes[0]??null;}
	get isConnected(){let n=this;while(n.parentNode)n=n.parentNode;return n.nodeType===9;}
	get textContent(){return this.childNodes.map(n=>n.textContent).join('');}
	set textContent(value){this.replaceChildren();if(value!=null&&value!=='')this.append(String(value));}
	adopt(child){
		if(typeof child==='string')child=new Text(this.ownerDocument,child);
		if(child.nodeType===11){const nodes=[...child.childNodes];child.childNodes=[];for(const n of nodes)n.parentNode=null;return nodes;}
		child.remove();return [child];
	}
	append(...nodes){for(const node of nodes)for(const child of this.adopt(node)){child.parentNode=this;this.childNodes.push(child);}}
	appendChild(node){this.append(node);return node;}
	prepend(...nodes){const added=nodes.flatMap(node=>this.adopt(node));for(const child of added)child.parentNode=this;this.childNodes.unshift(...added);}
	insertBefore(node,reference){
		if(!reference)return this.appendChild(node);
		const added=this.adopt(node);for(const child of added)child.parentNode=this;
		this.childNodes.splice(this.childNodes.indexOf(reference),0,...added);return node;
	}
	removeChild(node){node.remove();return node;}
	replaceChildren(...nodes){for(const child of [...this.childNodes])child.remove();this.append(...nodes);}
	remove(){
		const parent=this.parentNode;if(!parent)return;
		parent.childNodes.splice(parent.childNodes.indexOf(this),1);this.parentNode=null;
		const doc=this.ownerDocument;
		if(doc&&doc.activeElement&&(doc.activeElement===this||this.contains(doc.activeElement)))doc.activeElement=doc.body;
	}
	contains(node){for(let n=node;n;n=n.parentNode)if(n===this)return true;return false;}
	getRootNode(){let n=this;while(n.parentNode)n=n.parentNode;return n;}
}
class Text extends Node{
	constructor(document,data){super(document);this.nodeType=3;this.data=String(data);}
	get textContent(){return this.data;}
	set textContent(value){this.data=String(value);}
	cloneNode(){return new Text(this.ownerDocument,this.data);}
}
class Fragment extends Node{constructor(document){super(document);this.nodeType=11;}}
function parseSelector(selector){
	return selector.split(',').map(part=>{
		const text=part.trim();const compound={tag:undefined,classes:[],attrs:[],not:[]};
		const re=/([a-zA-Z][\w-]*)|\.([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]|:not\(([^)]*)\)|:scope/g;let m;
		while((m=re.exec(text))){
			if(m[1])compound.tag=m[1].toUpperCase();else if(m[2])compound.classes.push(m[2]);
			else if(m[3])compound.attrs.push([m[3],m[4]]);else if(m[5])compound.not.push(parseSelector(m[5]));
		}
		return compound;
	});
}
function matchCompound(element,c){
	if(c.tag&&element.tagName!==c.tag)return false;
	if(c.classes.some(name=>!element.classList.contains(name)))return false;
	if(c.attrs.some(([name,value])=>!element.hasAttribute(name)||value!==undefined&&element.getAttribute(name)!==value))return false;
	return !c.not.some(list=>list.some(inner=>matchCompound(element,inner)));
}
class ClassList{
	constructor(element){this.element=element;}
	get set(){return new Set((this.element.getAttribute('class')??'').split(/\s+/).filter(Boolean));}
	write(set){this.element.setAttribute('class',[...set].join(' '));}
	add(...names){const s=this.set;names.forEach(n=>s.add(n));this.write(s);}
	remove(...names){const s=this.set;names.forEach(n=>s.delete(n));this.write(s);}
	toggle(name,force){const s=this.set,on=force===undefined?!s.has(name):Boolean(force);if(on)s.add(name);else s.delete(name);this.write(s);return on;}
	contains(name){return this.set.has(name);}
}
function styleObject(){
	const style={};
	Object.defineProperties(style,{
		setProperty:{value(name,value){this[name]=String(value);}},
		removeProperty:{value(name){const v=this[name];delete this[name];return v??'';}},
		getPropertyValue:{value(name){return this[name]??'';}},
	});
	return style;
}
class Element extends Node{
	constructor(document,tag){
		super(document);this.nodeType=1;this.tagName=tag.toUpperCase();this.nodeName=this.tagName;
		this.attributes=new Map();this.style=styleObject();this.classList=new ClassList(this);this.tabIndex=-1;this.rect=new Rect();
		this.dataset=new Proxy({},{
			get:(_,name)=>typeof name==='string'?this.getAttribute('data-'+kebab(name))??undefined:undefined,
			set:(_,name,value)=>{this.setAttribute('data-'+kebab(String(name)),String(value));return true;},
			deleteProperty:(_,name)=>{this.removeAttribute('data-'+kebab(String(name)));return true;},
			has:(_,name)=>this.hasAttribute('data-'+kebab(String(name))),
			ownKeys:()=>[...this.attributes.keys()].filter(k=>k.startsWith('data-')).map(k=>camel(k.slice(5))),
			getOwnPropertyDescriptor:(_,name)=>this.hasAttribute('data-'+kebab(String(name)))?{enumerable:true,configurable:true,value:this.getAttribute('data-'+kebab(String(name)))}:undefined,
		});
	}
	get className(){return this.getAttribute('class')??'';}
	set className(value){this.setAttribute('class',value);}
	get id(){return this.getAttribute('id')??'';}
	set id(value){this.setAttribute('id',value);}
	get hidden(){return this.hasAttribute('hidden');}
	set hidden(value){this.toggleAttribute('hidden',Boolean(value));}
	get title(){return this.getAttribute('title')??'';}
	set title(value){this.setAttribute('title',value);}
	get draggable(){return this.hasAttribute('draggable');}
	set draggable(value){this.toggleAttribute('draggable',Boolean(value));}
	setAttribute(name,value){this.attributes.set(name,String(value));}
	getAttribute(name){return this.attributes.has(name)?this.attributes.get(name):null;}
	hasAttribute(name){return this.attributes.has(name);}
	removeAttribute(name){this.attributes.delete(name);}
	toggleAttribute(name,force){const on=force===undefined?!this.hasAttribute(name):Boolean(force);if(on){if(!this.hasAttribute(name))this.setAttribute(name,'');}else this.removeAttribute(name);return on;}
	matches(selector){return parseSelector(selector).some(c=>matchCompound(this,c));}
	closest(selector){for(let n=this;n instanceof Element;n=n.parentNode)if(n.matches(selector))return n;return null;}
	querySelectorAll(selector){
		const list=parseSelector(selector),out=[];
		const visit=node=>{for(const child of node.children){if(list.some(c=>matchCompound(child,c)))out.push(child);visit(child);}};
		visit(this);return out;
	}
	querySelector(selector){return this.querySelectorAll(selector)[0]??null;}
	// A test may install layout(element) returning a Rect (or undefined)
	// to lay out nodes it did not create, such as a measurement probe.
	getBoundingClientRect(){return this.ownerDocument.layout?.(this)??this.rect;}
	getClientRects(){return this.ownerDocument.layout?.(this)?[this.getBoundingClientRect()]:[];}
	setRect(x,y,width,height){this.rect=new Rect(x,y,width,height);}
	get clientWidth(){return this.rect.width;}
	get clientHeight(){return this.rect.height;}
	get clientLeft(){return 0;}
	get clientTop(){return 0;}
	get offsetHeight(){return this.rect.height;}
	get offsetWidth(){return this.rect.width;}
	scrollTop=0;scrollLeft=0;
	focus(){this.ownerDocument.setFocus(this);}
	blur(){if(this.ownerDocument.activeElement===this)this.ownerDocument.setFocus(this.ownerDocument.body);}
	cloneNode(deep){
		const copy=this.ownerDocument.createElement(this.tagName.toLowerCase());
		for(const [k,v] of this.attributes)copy.attributes.set(k,v);
		Object.assign(copy.style,this.style);
		if(deep)for(const child of this.childNodes)copy.append(child.cloneNode(true));
		return copy;
	}
}
class HTMLElement extends Element{}
class HTMLInputElement extends HTMLElement{
	value='';selectionStart=0;selectionEnd=0;placeholder='';readOnly=false;type='text';disabled=false;
	setSelectionRange(start,end){this.selectionStart=start;this.selectionEnd=end;}
	select(){this.selectionStart=0;this.selectionEnd=this.value.length;}
}
class HTMLImageElement extends HTMLElement{src='';alt='';get currentSrc(){return this.src;}}
class HTMLButtonElement extends HTMLElement{type='button';disabled=false;}
class HTMLTableCellElement extends HTMLElement{
	colSpan=1;
	get cellIndex(){return this.parentNode?this.parentNode.children.indexOf(this):-1;}
}
class HTMLTableRowElement extends HTMLElement{
	get cells(){return this.children.filter(c=>c instanceof HTMLTableCellElement);}
	insertCell(){const cell=this.ownerDocument.createElement('td');this.append(cell);return cell;}
}
class HTMLTableSectionElement extends HTMLElement{
	get rows(){return this.children.filter(c=>c instanceof HTMLTableRowElement);}
	insertRow(){const row=this.ownerDocument.createElement('tr');this.append(row);return row;}
}
class HTMLTableElement extends HTMLElement{
	get tHead(){return this.children.find(c=>c.tagName==='THEAD')??null;}
	get tBodies(){return this.children.filter(c=>c.tagName==='TBODY');}
	createTHead(){let head=this.tHead;if(!head){head=this.ownerDocument.createElement('thead');this.append(head);}return head;}
	createTBody(){const body=this.ownerDocument.createElement('tbody');this.append(body);return body;}
}
class HTMLTableColElement extends HTMLElement{}
const tags={input:HTMLInputElement,img:HTMLImageElement,button:HTMLButtonElement,td:HTMLTableCellElement,th:HTMLTableCellElement,tr:HTMLTableRowElement,
	thead:HTMLTableSectionElement,tbody:HTMLTableSectionElement,tfoot:HTMLTableSectionElement,table:HTMLTableElement,col:HTMLTableColElement,colgroup:HTMLTableColElement};
class Document extends Node{
	constructor(){
		super(null);this.nodeType=9;this.ownerDocument=null;
		this.documentElement=this.createElement('html');this.head=this.createElement('head');this.body=this.createElement('body');
		this.documentElement.append(this.head,this.body);this.append(this.documentElement);
		this.activeElement=this.body;this.fonts={ready:Promise.resolve(),addEventListener(){},removeEventListener(){}};
	}
	createElement(tag){const Type=tags[String(tag).toLowerCase()]??HTMLElement;const element=new Type(this,String(tag));return element;}
	createElementNS(_ns,tag){return this.createElement(tag);}
	createTextNode(data){return new Text(this,data);}
	createDocumentFragment(){return new Fragment(this);}
	querySelectorAll(selector){return this.documentElement.querySelectorAll(selector);}
	querySelector(selector){return this.documentElement.querySelector(selector);}
	getElementById(id){return this.querySelector('[id="'+id+'"]');}
	elementFromPoint(){return null;}
	hasFocus(){return true;}
	setFocus(next){
		const prior=this.activeElement;
		if(prior===next)return;
		this.activeElement=next;
		const Focus=this.defaultView.FocusEvent;
		if(prior&&prior!==this.body){prior.dispatchEvent(new Focus('blur',{relatedTarget:next}));prior.dispatchEvent(new Focus('focusout',{bubbles:true,relatedTarget:next}));}
		if(next&&next!==this.body){next.dispatchEvent(new Focus('focus',{relatedTarget:prior}));next.dispatchEvent(new Focus('focusin',{bubbles:true,relatedTarget:prior}));}
	}
}
class Window extends Target{
	constructor(){super();this.innerWidth=1024;this.innerHeight=768;this.devicePixelRatio=1;}
	// Painters schedule frames; there is no compositor, so frames never run.
	requestAnimationFrame(){return 0;}
	cancelAnimationFrame(){}
	setTimeout(...args){return setTimeout(...args);}
	clearTimeout(id){clearTimeout(id);}
	getComputedStyle(element){
		return new Proxy({},{get:(_,name)=>name==='getPropertyValue'?prop=>element.style?.[prop]??'':typeof name==='string'?element.style?.[name]??'':undefined});
	}
	matchMedia(){return {matches:false,addEventListener(){},removeEventListener(){}};}
}
// Installs the shim on globalThis and returns the document.
function installDom(){
	const document=new Document(),window=new Window();
	document.defaultView=window;window.document=document;
	class KeyboardEvent extends FakeEvent{constructor(type,init={}){super(type,{key:'',ctrlKey:false,shiftKey:false,altKey:false,metaKey:false,...init});}}
	class FocusEvent extends FakeEvent{constructor(type,init={}){super(type,{relatedTarget:null,...init});}}
	class MouseEvent extends FakeEvent{constructor(type,init={}){super(type,{clientX:0,clientY:0,detail:1,button:0,...init});}}
	class PointerEvent extends MouseEvent{}
	class WheelEvent extends MouseEvent{constructor(type,init={}){super(type,{deltaX:0,deltaY:0,...init});}}
	Object.assign(window,{KeyboardEvent,FocusEvent,MouseEvent,PointerEvent,WheelEvent,Event:FakeEvent});
	const observer=class{observe(){}unobserve(){}disconnect(){}takeRecords(){return [];}};
	Object.assign(globalThis,{
		document,window,Node,Element,HTMLElement,HTMLInputElement,HTMLImageElement,HTMLButtonElement,HTMLTableCellElement,HTMLTableRowElement,
		HTMLTableSectionElement,HTMLTableElement,HTMLTableColElement,HTMLCanvasElement:class extends HTMLElement{},DocumentFragment:Fragment,Text,
		ResizeObserver:observer,MutationObserver:observer,IntersectionObserver:observer,
		getComputedStyle:element=>window.getComputedStyle(element),
		requestAnimationFrame:()=>0,cancelAnimationFrame:()=>{},DOMRect:Rect,
		KeyboardEvent,FocusEvent,MouseEvent,PointerEvent,WheelEvent,Event:FakeEvent,
	});
	return document;
}
module.exports={installDom,Rect};
