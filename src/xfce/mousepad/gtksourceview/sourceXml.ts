// Worker-side XML input for the libxml2 calls in GtkSourceView 4.8.4.
// No DOM or external entity resolution. Only the shipped language.dtd
// declaration is accepted; it is not fetched. Not a general libxml2 port.
export interface XmlElement {
	name:string;
	attrs:Record<string,string>;
	children:(XmlElement|string)[];
}
export function elements(node:XmlElement,name?:string):XmlElement[] {
	return node.children.filter((child):child is XmlElement=>typeof child!=='string'&&(!name||child.name===name));
}
export function content(node:XmlElement):string {
	return node.children.map(child=>typeof child==='string'?child:content(child)).join('');
}
function decode(value:string):string {
	if (/&(?!#(?:x[0-9a-fA-F]+|[0-9]+);|(?:amp|lt|gt|quot|apos);)/.test(value)) throw Error('Invalid or unsupported XML entity');
	return value.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g,(_whole:string,key:string)=>{
		switch(key) {
			case 'amp':return '&';case 'lt':return '<';case 'gt':return '>';case 'quot':return '"';case 'apos':return "'";
		}
		const cp=key.startsWith('#x')?parseInt(key.slice(2),16):parseInt(key.slice(1),10);
		if (!(cp===9||cp===10||cp===13||cp>=32&&cp<=0xd7ff||cp>=0xe000&&cp<=0xfffd||cp>=0x10000&&cp<=0x10ffff)) throw Error('Invalid XML character');
		return String.fromCodePoint(cp);
	});
}
export function parseSourceXml(input:string):XmlElement {
	const xml=input.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n');
	let pos=0,root:XmlElement|undefined;
	const stack:XmlElement[]=[];
	const name=/[A-Za-z_:][A-Za-z0-9_.:-]*/y;
	function readName():string {
		name.lastIndex=pos;const match=name.exec(xml);
		if(!match)throw Error('Expected XML name at '+pos);
		pos=name.lastIndex;return match[0];
	}
	function skipSpace():void { while (pos<xml.length&&/[\t\n ]/.test(xml[pos]))pos++; }
	function until(end:string):string {
		const at=xml.indexOf(end,pos);
		if(at<0)throw Error('Unterminated XML '+end);
		const text=xml.slice(pos,at);pos=at+end.length;return text;
	}
	function addText(value:string):void {
		const parent=stack.at(-1);
		if(parent)parent.children.push(value);
		else if(value.trim())throw Error('Text outside XML root');
	}
	while(pos<xml.length) {
		if(xml[pos]!=='<') {
			const end=xml.indexOf('<',pos),stop=end<0?xml.length:end;
			addText(decode(xml.slice(pos,stop)));pos=stop;continue;
		}
		if(xml.startsWith('<!--',pos)){pos+=4;until('-->');continue;}
		if(xml.startsWith('<?',pos)){pos+=2;until('?>');continue;}
		if(xml.startsWith('<![CDATA[',pos)){pos+=9;addText(until(']]>'));continue;}
		if(xml.startsWith('<!DOCTYPE',pos)) {
			if(root||stack.length)throw Error('Misplaced XML DOCTYPE');
			pos+=9;
			if(!/^\s+language\s+SYSTEM\s+["']language\.dtd["']\s*$/.test(until('>')))throw Error('Unsupported XML DOCTYPE');
			continue;
		}
		if(xml.startsWith('</',pos)){
			pos+=2;const close=readName();skipSpace();
			if(xml[pos++]!=='>'||stack.pop()?.name!==close)throw Error('Mismatched XML close '+close);
			continue;
		}
		pos++;const node:XmlElement={name:readName(),attrs:Object.create(null),children:[]};
		let selfClose=false;
		while(true){
			const before=pos;skipSpace();
			if(xml.startsWith('/>',pos)){pos+=2;selfClose=true;break;}
			if(xml[pos]==='>'){pos++;break;}
			if(before===pos)throw Error('Missing XML attribute whitespace');
			const key=readName();skipSpace();
			if(xml[pos++]!=='=')throw Error('Expected XML attribute equals');
			skipSpace();const quote=xml[pos++];
			if(quote!=='"'&&quote!=="'")throw Error('Expected XML attribute quote');
			const value=until(quote);
			if(value.includes('<')||Object.hasOwn(node.attrs,key))throw Error('Invalid XML attribute '+key);
			node.attrs[key]=decode(value.replace(/[\t\n]/g,' '));
		}
		const parent=stack.at(-1);
		if(parent)parent.children.push(node);
		else {if(root)throw Error('Multiple XML roots');root=node;}
		if(!selfClose)stack.push(node);
	}
	if(stack.length||!root)throw Error('Incomplete XML document');
	return root;
}
