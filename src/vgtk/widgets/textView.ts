// GTK gtktextview.c: buffer ownership, selection, editable state and margins.
// DOM is the input surface; this does not yet implement GtkTextLayout,
// GtkTextWindow, Pango cursor clusters, or the exact GTK layout renderer.
import {GtkWidget,type WidgetProperties} from './widget';
import {GtkTextBuffer,GtkTextIter,textParagraphs,type GtkTextTag} from './textBuffer';
import {fontDescriptionStyle} from '../theme/fontDescription';
import type {Allocation} from '../display';
import {TextViewCaret,type TextViewCursorModel} from './textViewCaret';
import {GtkMenu,GtkImageMenuItem,GtkSeparatorMenuItem} from './menu';

function tagStyle(tag:GtkTextTag):Partial<CSSStyleDeclaration>{
	const style:Partial<CSSStyleDeclaration>={};
	for(const [prop,css] of Object.entries({foreground:'color',background:'backgroundColor',family:'fontFamily',weight:'fontWeight',style:'fontStyle',indent:'textIndent','left-margin':'marginLeft','right-margin':'marginRight','pixels-above-lines':'paddingTop','pixels-below-lines':'paddingBottom'})){
		const value=tag.getProperty(prop);
		if(value!==undefined)(style as Record<string,string>)[css]=typeof value==='number'&&/^(?:margin|padding|textIndent)/.test(css)?value+'px':String(value);
	}
	const font=tag.getProperty<string>('font');if(font)Object.assign(style,fontDescriptionStyle(font));
	const size=tag.getProperty<number>('size');if(size!==undefined)style.fontSize=size/1024+'pt';
	const underline=tag.getProperty('underline');if(underline&&underline!=='none')style.textDecoration='underline';
	if(tag.getProperty('strikethrough'))style.textDecoration='line-through';
	if(tag.getProperty('invisible'))style.display='none';
	return style;
}

export class GtkTextView extends GtkWidget {
	readonly textElement:HTMLDivElement;
	readonly gutter:HTMLDivElement;
	private buffer:GtkTextBuffer;
	private handlers:number[]=[];
	private applying=false;
	private composing=false;
	private renderPending=false;
	private dead=false;
	private plainCursorLayout=true;
	private readonly caret:TextViewCaret;
	private contextMenu?:GtkMenu;
	constructor(properties:WidgetProperties={}){
		super({editable:true,'cursor-visible':true,'wrap-mode':'none','left-margin':0,'right-margin':0,'top-margin':0,'bottom-margin':0,monospace:false,'show-line-numbers':false,'highlight-current-line':false,...properties},'textview');
		this.element.style.display='flex';
		this.element.style.alignItems='stretch';
		this.element.style.overflow='auto';
		this.gutter=document.createElement('div');this.gutter.className='g-text-gutter';
		this.gutter.hidden=!this.getProperty('show-line-numbers');
		this.textElement=document.createElement('div');this.textElement.className='g-text';
		this.textElement.tabIndex=0;this.textElement.setAttribute('role','textbox');this.textElement.setAttribute('aria-multiline','true');
		Object.assign(this.textElement.style,{flex:'1 1 auto',minWidth:'0',outline:'none',userSelect:'text'});
		this.element.append(this.gutter,this.textElement);
		this.buffer=(properties.buffer as GtkTextBuffer|undefined)??new GtkTextBuffer();
		this.connectBuffer();
		this.listen('selectionchange',()=>this.readSelection(),this.element.ownerDocument as unknown as HTMLElement);
		this.listen('beforeinput',event=>this.beforeInput(event as InputEvent),this.textElement);
		this.listen('input',()=>{if(!this.composing)this.readInput();},this.textElement);
		this.listen('compositionstart',()=>{this.composing=true;this.buffer.beginUserAction();},this.textElement);
		this.listen('compositionend',()=>{this.composing=false;try{this.readInput();}finally{this.buffer.endUserAction();}},this.textElement);
		this.listen('paste',event=>{
			if(!this.getProperty('editable'))return;
			const value=(event as ClipboardEvent).clipboardData?.getData('text/plain');
			if(value!==undefined){event.preventDefault();this.replaceSelection(value);}
		},this.textElement);
		this.listen('contextmenu',event=>this.showContextMenu(event as MouseEvent),this.textElement);
		this.caret=new TextViewCaret(this.element,this.textElement,()=>this.cursorModel());
		this.render();
	}
	private showContextMenu(event:MouseEvent):void{
		// Let the browser's native spellcheck/grammar context menu handle right-clicks
		// on editable text so spelling/grammar suggestions work; Shift+Right-Click opens
		// the custom GTK context menu. Stop propagation so the desktop root does not
		// cancel the native menu.
		const editable=Boolean(this.getProperty('editable'));
		if(editable&&!event.shiftKey){
			event.stopPropagation();
			return;
		}
		event.preventDefault();
		event.stopPropagation();
		this.readSelection();
		this.contextMenu?.destroy();
		const menu=new GtkMenu();
		this.contextMenu=menu;
		const hasSelection=this.buffer.getHasSelection();
		const undoable=this.buffer as GtkTextBuffer&{canUndo?:()=>boolean;canRedo?:()=>boolean;undo?:()=>void;redo?:()=>void};
		const addItem=(label:string,icon:string,sensitive:boolean,fn:()=>void)=>{
			const item=new GtkImageMenuItem({label,'icon-name':icon,visible:true,sensitive});
			item.connect('activate',()=>{this.grabFocus();fn();});
			menu.append(item);
		};
		if(typeof undoable.canUndo==='function'&&typeof undoable.undo==='function'){
			addItem('Undo','edit-undo',editable&&undoable.canUndo(),()=>undoable.undo!());
			addItem('Redo','edit-redo',editable&&Boolean(undoable.canRedo?.()),()=>undoable.redo?.());
			menu.append(new GtkSeparatorMenuItem({visible:true}));
		}
		const getSelected=():string=>{
			const b=this.buffer.getSelectionBounds();
			return b?this.buffer.getText(b[0],b[1]):'';
		};
		addItem('Cut','edit-cut',editable&&hasSelection,()=>{
			const text=getSelected();
			if(text)void navigator.clipboard?.writeText(text).catch(()=>{});
			this.replaceSelection('');
		});
		addItem('Copy','edit-copy',hasSelection,()=>{
			const text=getSelected();
			if(text)void navigator.clipboard?.writeText(text).catch(()=>{});
		});
		addItem('Paste','edit-paste',editable,()=>{
			void navigator.clipboard?.readText().then(text=>{if(text)this.replaceSelection(text);}).catch(()=>{});
		});
		addItem('Delete','edit-delete',editable&&hasSelection,()=>this.replaceSelection(''));
		menu.append(new GtkSeparatorMenuItem({visible:true}));
		addItem('Select All','edit-select-all',this.buffer.getCharCount()>0,()=>{
			this.buffer.selectRange(this.buffer.getStartIter(),this.buffer.getEndIter());
			this.restoreSelection();
		});
		this.emit('populate-popup',menu);
		menu.popupAtPointer(event,this);
	}
	private cursorModel():TextViewCursorModel{
		const text=this.buffer.getText(),insert=this.buffer.getInsert().offset,iter=this.buffer.getIterAtOffset(insert);
		const editable=Boolean(this.getProperty('editable'));let insertEditable=editable;
		for(const tag of iter.getTags())if(tag.getProperty('editable')!==undefined&&tag.getProperty('editable-set')!==false)insertEditable=Boolean(tag.getProperty('editable'));
		// Font/paragraph tags require the full GtkTextLayout port. The
		// plain editor path is independent of DOM line-height or Range.
		const plainLayout=this.plainCursorLayout&&!Number(this.getProperty('indent')??0)&&!Number(this.getProperty('pixels-above-lines')??0)&&!Number(this.getProperty('pixels-below-lines')??0);
		return {text,byteIndex:new TextEncoder().encode(Array.from(text).slice(0,insert).join('')).length,cursorVisible:Boolean(this.getProperty('cursor-visible')),editable,insertEditable,selected:insert!==this.buffer.getSelectionBound().offset,composing:this.composing,wrap:this.getProperty<string>('wrap-mode'),readonlyLeftMargin:editable?0:Number(this.getProperty('left-margin')),readonlyRightMargin:editable?0:Number(this.getProperty('right-margin')),plainLayout};
	}
	getBuffer():GtkTextBuffer{return this.buffer;}
	setBuffer(buffer:GtkTextBuffer):void{
		if(buffer===this.buffer)return;
		for(const id of this.handlers)this.buffer.disconnect(id);
		this.buffer=buffer;this.connectBuffer();this.render();this.notify('buffer');
	}
	private connectBuffer():void{
		this.handlers=['changed','tags-changed','mark-set'].map(name=>this.buffer.connect(name,()=>{
			if(this.applying||this.composing)return;
			if(this.renderPending)return;
			this.renderPending=true;queueMicrotask(()=>{this.renderPending=false;if(!this.dead)this.render();});
		}));
	}
	protected override propertyChanged(name:string,value:unknown):void{
		super.propertyChanged(name,value);
		if(name==='buffer'&&value instanceof GtkTextBuffer)this.setBuffer(value);
		else if(name==='show-line-numbers'&&this.gutter)this.updateGutter();
		else if(this.textElement){if(name==='editable'||name==='wrap-mode'||name==='justification'||name==='indent'||name.includes('margin')||name.startsWith('pixels-'))this.render();else {this.updateProperties();this.caret.update();}}
	}
	private updateProperties():void{
		const editable=Boolean(this.getProperty('editable'));
		this.textElement.contentEditable=editable?'plaintext-only':'false';
		this.textElement.setAttribute('aria-readonly',String(!editable));
		const wrap=this.getProperty<string>('wrap-mode');
		this.element.style.overflowX=wrap==='none'?'auto':'hidden';
		Object.assign(this.textElement.style,{whiteSpace:wrap==='none'?'pre':'pre-wrap',overflowWrap:wrap==='char'||wrap==='word-char'?'anywhere':'break-word',maxWidth:wrap==='none'?'':'100%',boxSizing:'border-box',fontFamily:this.getProperty('monospace')?'var(--vgtk-monospace, monospace)':'inherit',paddingLeft:(editable?Number(this.getProperty('left-margin')):0)+'px',paddingRight:(editable?Number(this.getProperty('right-margin')):0)+'px',paddingTop:Number(this.getProperty('top-margin'))+'px',paddingBottom:Number(this.getProperty('bottom-margin'))+'px'});
	}
	private render():void{
		if(this.composing||this.applying)return;
		this.updateProperties();
		const fragment=this.textElement.ownerDocument.createDocumentFragment();
		this.plainCursorLayout=true;
		const chars=Array.from(this.buffer.getText());
		const renderRange=(target:Node,start:number,end:number,paragraph:boolean)=>{
			let group:GtkTextTag[]=[];let content='';
			const flush=()=>{
				if(!content)return;
				const span=document.createElement('span');span.textContent=content;
				for(const tag of group){
					// The hidden paragraph delimiter is not a tag. Only
					// genuine geometry-changing tags make this layout
					// ineligible for the plain guest Pango cursor.
					if(['family','font','size','weight','style','indent','left-margin','right-margin','pixels-above-lines','pixels-below-lines','invisible','wrap-mode','justification'].some(name=>tag.getProperty(name)!==undefined&&tag.getProperty(name+'-set')!==false))this.plainCursorLayout=false;
					const style=tagStyle(tag);
					if(paragraph){delete style.textIndent;delete style.marginLeft;delete style.marginRight;delete style.paddingTop;delete style.paddingBottom;}
					Object.assign(span.style,style);
				}
				target.appendChild(span);content='';
			};
			for(let i=start;i<end;i++){
				const tags=this.buffer.tagsAt(this.buffer.getIterAtOffset(i));
				if(tags.length!==group.length||tags.some((t,n)=>t!==group[n])){flush();group=tags;}
				content+=chars[i];
			}
			flush();
		};
		if(this.getProperty('editable')){
			// Keep the editing/IME DOM shape until GtkTextLayout is ported.
			renderRange(fragment,0,chars.length,false);
		}else{
			// gtktextlayout.c:set_para_values uses the first segment's tags.
			// The delimiter remains in DOM text for scalar-offset selection.
			for(const para of textParagraphs(chars)){
				const block=document.createElement('div');block.className='g-text-paragraph';
				const tags=this.buffer.tagsAt(this.buffer.getIterAtOffset(para.start));
				const value=(name:string,defaultValue:unknown)=>{
					let result=this.getProperty(name)??defaultValue;
					for(const tag of tags){const next=tag.getProperty(name);if(next!==undefined&&tag.getProperty(name+'-set')!==false)result=next;}
					return result;
				};
				const px=(name:string)=>Number(value(name,0))+'px';
				const justify=String(value('justification','left'));
				const wrap=String(value('wrap-mode','none'));
				Object.assign(block.style,{
					marginLeft:px('left-margin'),marginRight:px('right-margin'),
					paddingTop:px('pixels-above-lines'),paddingBottom:px('pixels-below-lines'),
					textIndent:px('indent'),minHeight:'1lh',
					textAlign:justify==='fill'?'justify':justify,
					whiteSpace:wrap==='none'?'pre':'pre-wrap',
					overflowWrap:wrap==='char'||wrap==='word-char'?'anywhere':'normal',
				});
				renderRange(block,para.start,para.end,true);
				if(para.next>para.end){
					const delimiter=document.createElement('span');delimiter.style.display='none';
					delimiter.textContent=chars.slice(para.end,para.next).join('');block.append(delimiter);
				}
				fragment.append(block);
			}
		}
		if(!fragment.childNodes.length)fragment.append(document.createTextNode(''));
		// GtkTextBuffer always has a last line after a final paragraph
		// delimiter: Ctrl+End and a click below the text put the cursor
		// there. A browser lays out no line after a trailing "\n" in
		// pre-formatted text, so the cursor stopped before it and typing
		// went into the previous line. A <br> gives that line a box; it is
		// not a text node, so offsets (point, domOffset) do not count it.
		if(this.getProperty('editable')&&(chars.length===0||chars[chars.length-1]==='\n'||chars[chars.length-1]==='\r')){
			const tail=document.createElement('br');tail.dataset.gtkLastLine='';fragment.append(tail);
		}
		this.textElement.replaceChildren(fragment);
		this.updateGutter(chars);
		this.restoreSelection();
		this.caret.update();
		this.emit('layout-changed');
	}
	private updateGutter(chars?:string[]):void{
		const show=Boolean(this.getProperty('show-line-numbers'));
		this.gutter.hidden=!show;
		if(!show)return;
		const text=chars?chars.join(''):this.buffer.getText();
		let lines=1;
		for(let i=0;i<text.length;i++)if(text.charCodeAt(i)===10)lines++;
		const nums:string[]=[];
		for(let i=1;i<=lines;i++)nums.push(String(i));
		this.gutter.textContent=nums.join('\n');
	}
	private domOffset(node:Node,offset:number):number{
		const range=document.createRange();range.setStart(this.textElement,0);range.setEnd(node,offset);
		return Array.from(range.toString()).length;
	}
	private point(offset:number):[Node,number]{
		const walker=document.createTreeWalker(this.textElement,NodeFilter.SHOW_TEXT);
		let remaining=offset,last:Node=this.textElement;
		for(let node=walker.nextNode();node;node=walker.nextNode()){
			const chars=Array.from(node.textContent??'');last=node;
			if(remaining<=chars.length)return [node,chars.slice(0,remaining).join('').length];
			remaining-=chars.length;
		}
		return [last,last.nodeType===Node.TEXT_NODE?(last.textContent??'').length:0];
	}
	private readSelection():void{
		if(this.applying||this.composing)return;
		const selection=this.textElement.ownerDocument.getSelection();
		if(!selection?.anchorNode||!selection.focusNode||!this.textElement.contains(selection.anchorNode)||!this.textElement.contains(selection.focusNode))return;
		const insert=this.domOffset(selection.focusNode,selection.focusOffset),bound=this.domOffset(selection.anchorNode,selection.anchorOffset);
		if(this.buffer.getInsert().offset===insert&&this.buffer.getSelectionBound().offset===bound)return;
		this.applying=true;
		try{this.buffer.selectRange(this.buffer.getIterAtOffset(insert),this.buffer.getIterAtOffset(bound));}finally{this.applying=false;}
		this.caret.update();
	}
	private restoreSelection():void{
		if(!this.textElement.contains(this.textElement.ownerDocument.activeElement))return;
		const selection=this.textElement.ownerDocument.getSelection();if(!selection)return;
		const [anchor,anchorOffset]=this.point(this.buffer.getSelectionBound().offset),[focus,focusOffset]=this.point(this.buffer.getInsert().offset);
		selection.setBaseAndExtent(anchor,anchorOffset,focus,focusOffset);
	}
	private replaceSelection(value:string,backspace=false,forward=false):void{
		this.readSelection();
		this.applying=true;this.buffer.beginUserAction();
		try{
			let bounds=this.buffer.getSelectionBounds();
			if(!bounds&&(backspace||forward)){
				const at=this.buffer.getInsert().offset;
				bounds=[this.buffer.getIterAtOffset(Math.max(0,at-(backspace?1:0))),this.buffer.getIterAtOffset(at+(forward?1:0))];
			}
			if(bounds)this.buffer.delete(...bounds);
			const iter=this.buffer.getIterAtMark(this.buffer.getInsert());
			this.buffer.insert(iter,value);this.buffer.placeCursor(iter);
		}finally{this.buffer.endUserAction();this.applying=false;this.render();}
	}
	private beforeInput(event:InputEvent):void{
		if(!this.getProperty('editable')){event.preventDefault();return;}
		if(event.isComposing||this.composing||!event.cancelable)return;
		switch(event.inputType){
			case 'insertText':event.preventDefault();this.replaceSelection(event.data??'');break;
			case 'insertLineBreak':case 'insertParagraph':event.preventDefault();this.replaceSelection('\n');break;
			case 'deleteContentBackward':event.preventDefault();this.replaceSelection('',true);break;
			case 'deleteContentForward':event.preventDefault();this.replaceSelection('',false,true);break;
		}
	}
	private readInput():void{
		if(this.applying||!this.getProperty('editable'))return;
		// innerText reads the last-line <br> as one more "\n"
		let rendered=this.textElement.innerText;
		if(this.textElement.lastChild instanceof HTMLBRElement&&'gtkLastLine' in this.textElement.lastChild.dataset&&rendered.endsWith('\n'))rendered=rendered.slice(0,-1);
		const before=Array.from(this.buffer.getText()),after=Array.from(rendered);
		let start=0,end=0;
		while(start<before.length&&start<after.length&&before[start]===after[start])start++;
		while(end<before.length-start&&end<after.length-start&&before[before.length-1-end]===after[after.length-1-end])end++;
		this.applying=true;this.buffer.beginUserAction();
		try{
			this.buffer.delete(this.buffer.getIterAtOffset(start),this.buffer.getIterAtOffset(before.length-end));
			const iter=this.buffer.getIterAtOffset(start);this.buffer.insert(iter,after.slice(start,after.length-end).join(''));this.buffer.placeCursor(iter);
		}finally{this.buffer.endUserAction();this.applying=false;this.render();}
	}
	getIterLocation(iter:GtkTextIter):Allocation{
		if(iter.buffer!==this.buffer)throw Error('GtkTextIter buffer mismatch');
		const range=document.createRange(),offset=iter.getOffset(),[node,at]=this.point(offset);
		range.setStart(node,at);const [end,endAt]=this.point(Math.min(offset+1,this.buffer.getCharCount()));range.setEnd(end,endAt);
		const rect=range.getBoundingClientRect(),base=this.textElement.getBoundingClientRect();
		return {x:rect.left-base.left,y:rect.top-base.top,width:rect.width,height:rect.height};
	}
	scrollToIter(iter:GtkTextIter,withinMargin=0):boolean{
		const loc=this.getIterLocation(iter),margin=this.element.clientHeight*withinMargin,top=this.element.scrollTop;
		if(loc.y<top+margin){this.element.scrollTop=loc.y-margin;return true;}
		if(loc.y+loc.height>top+this.element.clientHeight-margin){this.element.scrollTop=loc.y+loc.height-this.element.clientHeight+margin;return true;}
		return false;
	}
	override grabFocus():void{this.textElement.focus({preventScroll:true});this.restoreSelection();}
	override dispose():void{this.dead=true;this.contextMenu?.destroy();this.caret.dispose();for(const id of this.handlers)this.buffer.disconnect(id);super.dispose();}
}
