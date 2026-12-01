// Mousepad 0.7.0 e9b6bebf, mousepad-util.c:
// mousepad_util_place_cursor and the real line offset helpers.
// SPDX-License-Identifier: GPL-2.0-or-later
import {textParagraphs} from '../../vgtk/widgets/textBuffer';

function advanceColumn(offset:number,char:string,tabWidth:number):number{
	const width=Math.max(1,tabWidth);
	return offset+(char==='\t'?width-offset%width:1);
}

export function mousepadLineColumns(text:string,line:number,tabWidth:number):number{
	const chars=Array.from(text),paragraphs=textParagraphs(chars);
	if(line<0)line=Math.max(paragraphs.length+line,0);
	const paragraph=paragraphs[Math.min(line,paragraphs.length-1)];
	let column=0;
	for(let i=paragraph.start;i<paragraph.end;i++)column=advanceColumn(column,chars[i],tabWidth);
	return column;
}

export function mousepadCursorPosition(text:string,offset:number,tabWidth:number):{line:number;column:number;lines:number}{
	const chars=Array.from(text),paragraphs=textParagraphs(chars);
	let line=0;
	while(line+1<paragraphs.length&&paragraphs[line+1].start<=offset)line++;
	let column=0;
	for(let i=paragraphs[line].start;i<Math.min(offset,paragraphs[line].end);i++)column=advanceColumn(column,chars[i],tabWidth);
	return {line:line+1,column,lines:paragraphs.length};
}

export function mousepadCursorOffset(text:string,line:number,column:number,tabWidth:number):number{
	const chars=Array.from(text),paragraphs=textParagraphs(chars);
	if(line<0)line=Math.max(paragraphs.length+line,0);
	const paragraph=paragraphs[Math.min(line,paragraphs.length-1)];
	const advance=(offset:number,char:string)=>advanceColumn(offset,char,tabWidth);
	const fromEnd=column<0;
	if(fromEnd){
		let end=0;
		for(let i=paragraph.start;i<paragraph.end;i++)end=advance(end,chars[i]);
		column=Math.max(end+column+1,0);
	}
	let real=0,offset=paragraph.start;
	while(offset<paragraph.end&&real<column){
		real=advance(real,chars[offset]);
		if(real>column){
			if(fromEnd)offset++;
			break;
		}
		offset++;
	}
	return offset;
}
