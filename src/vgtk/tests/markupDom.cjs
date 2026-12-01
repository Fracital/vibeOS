// treeViewDom.cjs plus what Pango markup rendering needs under node:test:
// Node.TEXT_NODE and ELEMENT_NODE, element localName, and a DOMParser for
// the small XML subset vgtk's pangoMarkup parses (tags, attributes, the
// five XML entities and numeric references).
'use strict';
const {installDom,Rect}=require('./treeViewDom.cjs');

function decode(text){
	return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi,(_m,name)=>{
		if(name[0]==='#')return String.fromCodePoint(name[1].toLowerCase()==='x'?parseInt(name.slice(2),16):Number(name.slice(1)));
		return {amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"}[name.toLowerCase()];
	});
}
function installMarkupDom(){
	const document=installDom();
	Object.assign(globalThis.Node,{ELEMENT_NODE:1,TEXT_NODE:3,DOCUMENT_FRAGMENT_NODE:11});
	const create=document.createElement.bind(document);
	document.createElement=tag=>{const element=create(tag);element.localName=String(tag).toLowerCase();return element;};
	class DOMParser{
		parseFromString(source){
			const root=document.createElement('parsed');
			const stack=[root];let error=false;
			const re=/<\/([\w:-]+)\s*>|<([\w:-]+)((?:\s+[\w:-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)|(<)/g;let m;
			while((m=re.exec(source))){
				if(m[1]){
					const open=stack.pop();
					if(!open||open.localName!==m[1]){error=true;break;}
				}else if(m[2]){
					const element=document.createElement(m[2]);
					for(const a of m[3].matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g))element.setAttribute(a[1],decode(a[2]??a[3]));
					stack.at(-1).append(element);
					if(!m[4])stack.push(element);
				}else if(m[5])stack.at(-1).append(document.createTextNode(decode(m[5])));
				else{error=true;break;}
			}
			if(stack.length!==1)error=true;
			if(error){const failed=document.createElement('parsererror');return {documentElement:failed,querySelector:()=>failed};}
			const documentElement=root.children[0];
			return {documentElement,querySelector:selector=>selector==='parsererror'?null:documentElement.querySelector(selector)};
		}
	}
	globalThis.DOMParser=DOMParser;
	document.defaultView.DOMParser=DOMParser;
	return document;
}
module.exports={installMarkupDom,Rect};
