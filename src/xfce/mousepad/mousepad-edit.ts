// Mousepad 0.7.0 e9b6bebf, mousepad-window.c edit actions and
// mousepad-view.c duplicate, GtkSourceView 4.8.4 change_case, GTK 3
// gtk_text_view_delete_from_cursor.
// SPDX-License-Identifier: GPL-2.0-or-later
import type {ViewClipboard} from '../../vgtk/platform/textClipboard';
import {textParagraphs} from '../../vgtk/widgets/textBuffer';
import {GtkSourceBuffer,type ChangeCaseType} from './gtksourceview/gtksourcebuffer';

function userAction(buffer:GtkSourceBuffer,action:()=>void):void{
	buffer.beginUserAction();
	try{action();}finally{buffer.endUserAction();}
}
export function changeCase(buffer:GtkSourceBuffer,type:ChangeCaseType):void{
	const cursor=buffer.getIterAtMark(buffer.getInsert());
	const bounds=buffer.getSelectionBounds()??[cursor,cursor.copy()];
	if(bounds[0].equal(bounds[1]))bounds[1].forwardChar();
	if(!bounds[0].equal(bounds[1]))buffer.changeCase(type,...bounds);
}
export function duplicate(buffer:GtkSourceBuffer):void{
	const bounds=buffer.getSelectionBounds();
	let start:number,end:number,insertEol=false;
	if(bounds){start=bounds[0].getOffset();end=bounds[1].getOffset();}
	else{
		const paragraphs=textParagraphs(Array.from(buffer.getText())),line=buffer.getIterAtMark(buffer.getInsert()).getLine();
		const para=paragraphs[line];start=para.start;end=para.next;insertEol=line+1===paragraphs.length||end===buffer.getCharCount();
	}
	const at=buffer.getIterAtOffset(start),text=buffer.getText(at,buffer.getIterAtOffset(end));
	userAction(buffer,()=>{
		buffer.insert(at,text);
		if(insertEol)buffer.insert(at,'\n');
	});
}
export function deleteLine(buffer:GtkSourceBuffer):void{
	const paragraphs=textParagraphs(Array.from(buffer.getText())),cursor=buffer.getIterAtMark(buffer.getInsert()),line=cursor.getLine();
	const paragraph=paragraphs[line],end=cursor.getOffset()>=paragraph.end?(paragraphs[line+1]?.end??paragraph.end):paragraph.end;
	if(paragraph.start===end)return;
	userAction(buffer,()=>buffer.delete(buffer.getIterAtOffset(paragraph.start),buffer.getIterAtOffset(end)));
}
export function moveLines(buffer:GtkSourceBuffer,delta:-1|1):void{
	const lines=buffer.getText().split('\n');
	const bounds=buffer.getSelectionBounds();
	const startLine=bounds?bounds[0].getLine():buffer.getIterAtMark(buffer.getInsert()).getLine();
	const endLine=bounds?bounds[1].getLine():startLine;
	if(delta===-1&&startLine<=0)return;
	if(delta===1&&endLine>=lines.length-1)return;
	if(delta===-1){
		const moved=lines.splice(startLine-1,1)[0];
		lines.splice(endLine,0,moved);
	}else{
		const moved=lines.splice(endLine+1,1)[0];
		lines.splice(startLine,0,moved);
	}
	userAction(buffer,()=>{
		buffer.delete(buffer.getStartIter(),buffer.getEndIter());
		buffer.insert(buffer.getStartIter(),lines.join('\n'));
		const targetLine=Math.max(0,Math.min(lines.length-1,startLine+delta));
		let offset=0;
		for(let i=0;i<targetLine;i++)offset+=Array.from(lines[i]).length+1;
		buffer.placeCursor(buffer.getIterAtOffset(offset));
	});
}
export function indentLines(buffer:GtkSourceBuffer,delta:1|-1,tabWidth=4):void{
	const lines=buffer.getText().split('\n');
	const bounds=buffer.getSelectionBounds();
	const startLine=bounds?bounds[0].getLine():buffer.getIterAtMark(buffer.getInsert()).getLine();
	const endLine=bounds?bounds[1].getLine():startLine;
	const indent='\t';
	let changed=false;
	for(let i=startLine;i<=endLine;i++){
		if(delta===1){
			lines[i]=indent+lines[i];
			changed=true;
		}else if(lines[i].startsWith('\t')){
			lines[i]=lines[i].slice(1);
			changed=true;
		}else if(lines[i].startsWith(' ')){
			let n=0;while(n<tabWidth&&lines[i][n]===' ')n++;
			lines[i]=lines[i].slice(n);
			changed=true;
		}
	}
	if(!changed)return;
	userAction(buffer,()=>{
		const cursor=buffer.getIterAtMark(buffer.getInsert()).getOffset();
		buffer.delete(buffer.getStartIter(),buffer.getEndIter());
		buffer.insert(buffer.getStartIter(),lines.join('\n'));
		buffer.placeCursor(buffer.getIterAtOffset(Math.min(buffer.getCharCount(),Math.max(0,cursor+delta))));
	});
}
export async function clipboardEdit(buffer:GtkSourceBuffer,clipboard:ViewClipboard,operation:'cut'|'copy'|'paste',live:()=>boolean):Promise<void>{
	const revision=buffer.revision,insert=buffer.getInsert().offset,bound=buffer.getSelectionBound().offset;
	// A delayed clipboard reply must not edit another tab, a closed page or
	// a changed selection. The selection broker is shared with WASM clients.
	const current=()=>live()&&buffer.revision===revision&&buffer.getInsert().offset===insert&&buffer.getSelectionBound().offset===bound;
	if(operation==='paste'){
		const text=await clipboard.readText('clipboard');
		if(!text||!current())return;
		userAction(buffer,()=>{buffer.deleteSelection();const at=buffer.getIterAtMark(buffer.getInsert());buffer.insert(at,text);buffer.placeCursor(at);});
	}else{
		const selection=buffer.getSelectionBounds();if(!selection)return;
		await clipboard.writeText('clipboard',buffer.getText(...selection));
		if(operation==='cut'&&current())buffer.deleteSelection(true,true);
	}
}
