// GtkAboutDialog under a minimal DOM: node has no DOM and the repository has
// no DOM dependency, so this shim implements only what the widgets touch.
const {test}=require('node:test');
const assert=require('node:assert/strict');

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
			const m=/^([a-z0-9-]*)((?:\.[\w-]+)*)((?:\[[\w-]+\])*)$/i.exec(part.trim());
			if(!m)return false;
			if(m[1]&&m[1].toLowerCase()!==this.localName)return false;
			if(m[2]&&!m[2].slice(1).split('.').every(c=>this.classList.contains(c)))return false;
			return !m[3]||[...m[3].matchAll(/\[([\w-]+)\]/g)].every(a=>this.hasAttribute(a[1]));
		});
	}
	closest(selector){for(let n=this;n&&n.nodeType===1;n=n.parentNode)if(n.matches(selector))return n;return null;}
	getBoundingClientRect(){return {x:0,y:0,left:0,top:0,right:0,bottom:0,width:0,height:0};}
	getClientRects(){return [];}
	get clientWidth(){return 0;}
	get clientHeight(){return 0;}
	get offsetWidth(){return 0;}
	get offsetHeight(){return 0;}
	get scrollWidth(){return 0;}
	get scrollHeight(){return 0;}
	focus(){this.ownerDocument.activeElement=this;}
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
	createElement(tag){
		tag=String(tag).toLowerCase();
		const types={button:HTMLButtonElement,img:HTMLImageElement,canvas:HTMLCanvasElement};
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
class Observer{observe(){}unobserve(){}disconnect(){}takeRecords(){return [];}}
Object.assign(globalThis,{
	document,window,Event,CustomEvent,DOMParser,HTMLElement,HTMLButtonElement,HTMLTextAreaElement,HTMLInputElement,HTMLImageElement,HTMLCanvasElement,
	Node:{ELEMENT_NODE:1,TEXT_NODE:3,DOCUMENT_FRAGMENT_NODE:11},Element:HTMLElement,
	ResizeObserver:Observer,MutationObserver:Observer,IntersectionObserver:Observer,
	getComputedStyle:window.getComputedStyle,matchMedia:window.matchMedia,devicePixelRatio:1,
	requestAnimationFrame:window.requestAnimationFrame,cancelAnimationFrame:window.cancelAnimationFrame,
	KeyboardEvent:Event,FocusEvent:Event,PointerEvent:Event,MouseEvent:Event,InputEvent:Event,
});

const vgtk='../../../.parity/vgtk-tests/';
const {GtkAboutDialog,showAboutDialog,aboutCreditMarkup,aboutLicenseSegments,translatorCreditsShown,gtkResponseDeleteEvent,aboutLogoPixelSize}=require(vgtk+'widgets/aboutDialog.js');
const {GtkSettings}=require(vgtk+'widgets/misc.js');
const {GtkWindow}=require(vgtk+'widgets/window.js');

// xfce4-taskmanager 1.6.0 settings-dialog.c show_about_dialog.
const license='This program is free software; you can redistribute it and/or modify\nit under the terms of the GNU General Public License as published by\nthe Free Software Foundation; either version 2 of the License, or\n(at your option) any later version.\n';
const taskmanager=()=>({
	'program-name':'Task Manager',version:'1.6.0',copyright:'Copyright \u00a9 2005-2025 The Xfce development team',
	'logo-icon-name':'org.xfce.taskmanager',comments:'Easy to use task manager',license,
	authors:['(c) 2014-2021 Simon Steinbeiss','','FreeBSD','  \u2022 Rozhuk Ivan'],
	'translator-credits':'translator-credits',website:'https://docs.xfce.org/apps/xfce4-taskmanager/start',
});
const root=()=>{const el=document.createElement('div');document.body.append(el);return el;};
const labels=widget=>widget.element.querySelectorAll('span.g-label').filter(e=>!e.closest('[hidden]'));
const shownText=dialog=>labels(dialog).map(e=>e.textContent);
// The pangoMarkup span inside GtkLabel's content span.
const markupSpan=label=>label.querySelectorAll('span').at(-1);
const visible=widget=>Boolean(widget?.getProperty('visible'));

test('properties round trip with GTK copies and nulls',()=>{
	const props=taskmanager();
	const dialog=new GtkAboutDialog({...props,'wrap-license':1,documenters:['Doc'],artists:['Art'],'website-label':'Docs'});
	for(const name of ['program-name','version','copyright','comments','license','website','website-label','translator-credits','logo-icon-name'])
		assert.equal(dialog.getProperty(name),props[name]??(name==='website-label'?'Docs':undefined),name);
	assert.deepEqual([...dialog.getProperty('authors')],props.authors);
	props.authors.push('Mutated');
	assert.equal(dialog.getProperty('authors').length,4,'authors is a copy (g_strdupv)');
	assert.ok(Object.isFrozen(dialog.getProperty('authors')));
	assert.deepEqual([...dialog.getProperty('documenters')],['Doc']);
	assert.deepEqual([...dialog.getProperty('artists')],['Art']);
	assert.equal(dialog.getProperty('wrap-license'),true);
	const notified=[];
	dialog.connect('notify::version',()=>notified.push(dialog.getProperty('version')));
	dialog.setProperty('version','2.0');
	dialog.setProperty('version',undefined);
	assert.deepEqual(notified,['2.0',null]);
	dialog.setProperty('authors',new Set(['A','B']));
	assert.deepEqual([...dialog.getProperty('authors')],['A','B']);
	const empty=new GtkAboutDialog();
	for(const name of ['version','copyright','comments','license','website','website-label','authors','documenters','artists','translator-credits','logo-icon-name','logo-icon-url'])
		assert.equal(empty.getProperty(name),null,name);
	assert.equal(empty.getProperty('program-name'),'');
	assert.equal(empty.getProperty('wrap-license'),false);
	assert.equal(empty.getProperty('resizable'),false);
	assert.equal(empty.getBorderWidth(),5);
	dialog.destroy();empty.destroy();
});

test('title is "About <program-name>" and header labels follow update_name_version',()=>{
	const dialog=new GtkAboutDialog(taskmanager());
	assert.equal(dialog.getProperty('title'),'About Task Manager');
	assert.equal(dialog.element.getAttribute('aria-label'),'About Task Manager');
	dialog.showAll();
	const text=shownText(dialog);
	assert.ok(text.includes('Task Manager'));
	assert.ok(text.includes('1.6.0'));
	assert.ok(text.includes('Easy to use task manager'));
	assert.ok(text.includes('Copyright \u00a9 2005-2025 The Xfce development team'));
	assert.ok(text.includes('Website'));
	const name=labels(dialog).find(e=>e.textContent==='Task Manager');
	assert.equal(markupSpan(name).style.fontWeight,'bold','name is <span weight="bold">');
	const copyright=labels(dialog).find(e=>e.textContent.startsWith('Copyright'));
	assert.equal(markupSpan(copyright).style.fontSize,'small','copyright is <span size="small">');
	dialog.setProperty('program-name','Renamed');
	assert.equal(dialog.getProperty('title'),'About Renamed');
	dialog.setProperty('version',null);dialog.setProperty('comments',null);dialog.setProperty('copyright',null);
	assert.deepEqual(shownText(dialog).filter(t=>/1\.6|Easy|Copyright/.test(t)),[]);
	const explicit=new GtkAboutDialog({'program-name':'A',title:'Custom'});
	assert.equal(explicit.getProperty('title'),'Custom','a title after program-name wins');
	const derived=new GtkAboutDialog({title:'Custom','program-name':'A'});
	assert.equal(derived.getProperty('title'),'About A');
	const img=dialog.element.querySelector('img');
	assert.equal(img.dataset.iconName,'org.xfce.taskmanager');
	assert.equal(img.style.width,aboutLogoPixelSize+'px');
	assert.ok(img.classList.contains('icon-dropshadow'));
	dialog.setProperty('logo-icon-url','blob:about-logo');
	assert.equal(img.getAttribute('src'),'blob:about-logo');
	dialog.setProperty('logo-icon-name',null);
	assert.equal(img.dataset.iconName,'');
	for(const d of [dialog,explicit,derived])d.destroy();
});

test('website label text, website-label and hiding',()=>{
	const dialog=new GtkAboutDialog({website:'https://example.org/?a=1&b=2'});
	dialog.showAll();
	let link=dialog.element.querySelector('a');
	assert.equal(link.getAttribute('href'),'https://example.org/?a=1&b=2');
	assert.equal(link.textContent,'Website');
	dialog.setProperty('website-label','Home page');
	link=dialog.element.querySelector('a');
	assert.equal(link.textContent,'Home page');
	dialog.setProperty('website',null);
	assert.equal(dialog.element.querySelector('a'),null,'website-label alone is plain text');
	assert.ok(shownText(dialog).includes('Home page'));
	dialog.setProperty('website-label',null);
	assert.ok(!shownText(dialog).includes('Home page'));
	dialog.destroy();
});

test('page visibility follows update_credits/license_button_visibility',()=>{
	const dialog=new GtkAboutDialog({'program-name':'X'});
	const buttons=dialog.getPageButtons();
	const pages=()=>Object.fromEntries(dialog.getStack().getPages().map(p=>[p.name,visible(p.child)]));
	dialog.showAll();
	assert.deepEqual(pages(),{main:true,credits:false,license:false});
	assert.equal(visible(buttons.credits),false);assert.equal(visible(buttons.license),false);
	for(const literal of ['translator-credits','translator_credits']){
		dialog.setProperty('translator-credits',literal);
		assert.equal(pages().credits,false,literal+' is the untranslated msgid');
	}
	assert.equal(translatorCreditsShown('translator-credits'),false);
	assert.equal(translatorCreditsShown('Jane <jane@example.org>'),true);
	dialog.setProperty('translator-credits','Jane');
	assert.equal(pages().credits,true);
	dialog.setProperty('translator-credits',null);
	for(const name of ['authors','documenters','artists']){
		dialog.setProperty(name,['Someone']);
		assert.equal(pages().credits,true,name);
		assert.equal(visible(buttons.credits),true,name);
		dialog.setProperty(name,null);
		assert.equal(pages().credits,false,name);
	}
	dialog.setProperty('license','');
	assert.equal(pages().license,false,'an empty license has no page');
	dialog.setProperty('license','GPL');
	assert.equal(pages().license,true);
	assert.equal(visible(buttons.license),true);
	dialog.showAll();
	assert.equal(pages().credits,false,'showAll does not reveal an empty page');
	assert.equal(visible(buttons.credits),false);
	dialog.destroy();
});

test('credits page lists Created by and hides literal translator-credits',()=>{
	const dialog=new GtkAboutDialog({...taskmanager(),documenters:['Doc <doc@example.org>'],artists:['Artist https://art.example']});
	dialog.showAll();
	assert.equal(dialog.getCreditsGrid().getChildren().length,0,'populated lazily on first view');
	const {credits}=dialog.getPageButtons();
	credits.element.click();
	assert.equal(dialog.getVisiblePage(),'credits');
	const text=labels(dialog.getCreditsGrid()).map(e=>e.textContent);
	assert.deepEqual(text,['Created by','(c) 2014-2021 Simon Steinbeiss','','FreeBSD','  \u2022 Rozhuk Ivan','Documented by','Doc','Artwork by','Artist']);
	assert.ok(!text.includes('Translated by'));
	const mail=dialog.getCreditsGrid().element.querySelectorAll('a').map(a=>a.getAttribute('href'));
	assert.deepEqual(mail,['mailto:doc%40example.org','https://art.example']);
	const translated=new GtkAboutDialog({'translator-credits':'Ana\nBo'});
	translated.showAll();translated.switchPage('credits');
	assert.deepEqual(labels(translated.getCreditsGrid()).map(e=>e.textContent),['Translated by','Ana','Bo']);
	assert.equal(aboutCreditMarkup('Jane Doe <jane@example.org>'),'<span size="small"><a href="mailto:jane%40example.org">Jane Doe</a></span>');
	assert.equal(aboutCreditMarkup('<jane@example.org>'),'<span size="small"><a href="mailto:jane%40example.org">jane@example.org</a></span>');
	assert.equal(aboutCreditMarkup('Site http://a.example/x and more'),'<span size="small"><a href="http://a.example/x">Site</a> and more</span>');
	assert.equal(aboutCreditMarkup('<a href="https://x.example">X</a>'),'<span size="small"><a href="https://x.example">X</a></span>');
	dialog.destroy();translated.destroy();
});

test('credits and license toggles switch pages like switch_page',()=>{
	const dialog=new GtkAboutDialog(taskmanager());
	const {credits,license:licenseButton,switcher}=dialog.getPageButtons();
	assert.equal(switcher,undefined,'gtk-dialogs-use-header is false by default');
	const area=dialog.getActionArea();
	assert.equal(area.getChildSecondary(credits),true);
	assert.equal(area.getChildSecondary(licenseButton),true);
	credits.element.click();
	assert.equal(dialog.getVisiblePage(),'credits');
	licenseButton.element.click();
	assert.equal(dialog.getVisiblePage(),'license');
	assert.equal(credits.getActive(),false);
	assert.equal(licenseButton.getActive(),true);
	licenseButton.element.click();
	assert.equal(dialog.getVisiblePage(),'main');
	dialog.destroy();
});

test('license view is read-only, wraps with wrap-license and tags links',()=>{
	for(const wrap of [false,true]){
		const dialog=new GtkAboutDialog({license:license+'See https://www.gnu.org/licenses/ or <gnu@gnu.org>.','wrap-license':wrap});
		dialog.switchPage('license');
		const view=dialog.getLicenseView();
		assert.equal(view.getProperty('wrap-mode'),wrap?'word':'none');
		assert.equal(view.getProperty('editable'),false);
		assert.equal(view.getProperty('cursor-visible'),false);
		assert.equal(view.getProperty('left-margin'),8);
		const buffer=view.getBuffer();
		assert.equal(buffer.getText(),license+'See https://www.gnu.org/licenses/ or <gnu@gnu.org>.');
		const at=text=>buffer.getIterAtOffset(Array.from(buffer.getText()).join('').indexOf(text));
		assert.ok(at('https://www.gnu.org').getTags().some(t=>t.getProperty('underline')==='single'));
		assert.ok(!at('This program').getTags().some(t=>t.getProperty('underline')));
		const linkSpan=view.textElement.querySelectorAll('span').find(s=>s.textContent==='https://www.gnu.org/licenses/');
		assert.equal(dialog.licenseLinkAt(linkSpan),'https://www.gnu.org/licenses/');
		assert.equal(dialog.licenseLinkAt(view.textElement.querySelectorAll('span').find(s=>s.textContent==='gnu@gnu.org')),'mailto:gnu%40gnu.org');
		const opened=[];
		dialog.connect('activate-link',(_d,uri)=>{opened.push(uri);return true;});
		linkSpan.dispatchEvent(new Event('click',{bubbles:true}));
		assert.deepEqual(opened,['https://www.gnu.org/licenses/']);
		dialog.destroy();
	}
	assert.deepEqual(aboutLicenseSegments('a http://x.example/b>c <m@n.o> d'),[
		{text:'a '},{text:'http://x.example/b',uri:'http://x.example/b'},{text:'>c <'},{text:'m@n.o',uri:'mailto:m%40n.o'},{text:'> d'},
	]);
	assert.deepEqual(aboutLicenseSegments('plain'),[{text:'plain'}]);
});

test('website activation goes through activate-link, then the host showUri',async()=>{
	const opened=[];
	const dialog=new GtkAboutDialog(taskmanager(),{showUri:uri=>{opened.push(uri);}});
	dialog.showAll();
	const signals=[];
	let handled=false;
	dialog.connect('activate-link',(_d,uri)=>{signals.push(uri);return handled;});
	const click=()=>{const a=dialog.element.querySelector('a');const event=new Event('click',{bubbles:true});a.dispatchEvent(event);return event;};
	assert.equal(click().defaultPrevented,true,'the browser never follows the link itself');
	await new Promise(r=>setTimeout(r,0));
	assert.deepEqual(signals,['https://docs.xfce.org/apps/xfce4-taskmanager/start']);
	assert.deepEqual(opened,['https://docs.xfce.org/apps/xfce4-taskmanager/start']);
	handled=true;click();
	await new Promise(r=>setTimeout(r,0));
	assert.equal(opened.length,1,'a handler returning true stops the default');
	assert.equal(new GtkAboutDialog().emitActivateLink('https://x.example'),true,'no host default is a no-op');
	const mounted=[];
	const failing=new GtkAboutDialog({website:'https://x.example'},{showUri:()=>Promise.reject(new Error('xfce-open failed')),mount:d=>{mounted.push(d);root().append(d.element);}});
	failing.emitActivateLink('https://x.example');
	await new Promise(r=>setTimeout(r,0));
	assert.equal(mounted.length,1);
	assert.equal(mounted[0].getProperty('text'),'Could not show link');
	assert.equal(mounted[0].getProperty('secondary-text'),'xfce-open failed');
	mounted[0].response(-7);
	dialog.destroy();failing.destroy();
});

test('Close responds GTK_RESPONSE_DELETE_EVENT and gtk_show_about_dialog reuses the dialog',()=>{
	assert.equal(gtkResponseDeleteEvent,-4);
	const plain=new GtkAboutDialog(taskmanager());
	const responses=[];
	plain.connect('response',(_d,id)=>responses.push(id));
	const close=plain.getActionArea().getChildren().find(b=>b.getProperty('label')==='Close');
	close.element.click();
	plain.close();
	assert.deepEqual(responses,[-4,-4]);
	plain.destroy();

	const parent=new GtkWindow({title:'Task Manager Settings'});
	const host=root();
	const events=[];
	const mount=dialog=>{events.push('mount');host.append(dialog.element);return ()=>{events.push('unmount');dialog.element.remove();};};
	const first=showAboutDialog(parent,taskmanager(),{mount});
	assert.equal(first.getProperty('modal'),true);
	assert.equal(first.getProperty('transient-for'),parent);
	assert.equal(visible(first),true);
	first.switchPage('license');
	first.getActionArea().getChildren().find(b=>b.getProperty('label')==='Close').element.click();
	assert.equal(visible(first),false);
	assert.equal(first.getVisiblePage(),'main','close_cb returns to the About page');
	assert.deepEqual(events,['mount','unmount']);
	const again=showAboutDialog(parent,{'program-name':'Ignored'},{mount});
	assert.equal(again,first,'one dialog per parent');
	assert.equal(again.getProperty('program-name'),'Task Manager','properties apply only on creation');
	assert.deepEqual(events,['mount','unmount','mount']);
	again.close();
	assert.equal(visible(again),false);
	assert.deepEqual(events,['mount','unmount','mount','unmount']);
	let destroyed=false;
	again.connect('destroy',()=>{destroyed=true;});
	parent.destroy();
	assert.equal(destroyed,true,'destroy-with-parent');
	const global=showAboutDialog(undefined,{'program-name':'G'});
	assert.equal(global.getProperty('modal'),false);
	assert.equal(showAboutDialog(undefined,{}),global);
	global.destroy();
	assert.notEqual(showAboutDialog(undefined,{}),global);
});

test('gtk-dialogs-use-header uses a stack switcher with only visible pages',()=>{
	const settings=GtkSettings.getDefault();
	settings.setProperty('gtk-dialogs-use-header',true);
	try{
		const dialog=new GtkAboutDialog({'program-name':'X',license:'GPL'});
		const {switcher,credits}=dialog.getPageButtons();
		assert.equal(credits,undefined);
		assert.equal(dialog.getActionArea().getChildren().length,0,'no Close button in header bar mode');
		assert.equal(visible(switcher),true);
		assert.deepEqual(switcher.getChildren().map(b=>[b.getProperty('label'),visible(b)]),[['About',true],['Credits',false],['License',true]]);
		switcher.getChildren()[2].element.click();
		assert.equal(dialog.getVisiblePage(),'license');
		dialog.setProperty('license',null);
		assert.equal(visible(switcher),false);
		dialog.destroy();
	}finally{settings.setProperty('gtk-dialogs-use-header',undefined);}
});
