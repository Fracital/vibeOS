// fastfetch 2.71.0 src/common/impl/font.c. ffFontInitPango and its helpers.
// Qt, XLFD and explicit name/size initialization are not yet translated.
export interface FFfont {name:string;size:string;styles:string[];pretty:string}
export function ffFontInit(): FFfont {
	return {name:'',size:'',styles:[],pretty:''};
}
function fontInitPretty(font: FFfont) {
	font.pretty=font.name;
	if(!font.size&&!font.styles.length)return;
	if(!font.pretty)font.pretty='default';
	const components=[...font.styles];
	if(font.size)components.unshift(font.size+(/(?:pt|px)$/.test(font.size)?'':'pt'));
	font.pretty+=' ('+components.join(', ')+')';
}
function fontPangoParseWord(data:string,index:{i:number},font:FFfont,alternative?:number) {
	while(/[ \t,]/.test(data[index.i]??''))index.i++;
	const start=index.i;
	while(index.i<data.length&&!/[ \t,`\\]/.test(data[index.i]))index.i++;
	const word=data.slice(start,index.i);
	if(!word)return;
	if(index.i===data.length||/[`\\]/.test(data[index.i])) {
		font.size=word.replace(/px$/,'');
		if(!Number.isNaN(parseFloat(font.size)))return;
		font.size='';
	}
	if(/^(Ultra|Extra|Semi|Demi|Normal|Roman|Oblique|Italic|Thin|Light|Bold|Black|Condensed|Expanded)/i.test(word)){
		if(alternative===undefined){alternative=font.styles.length;font.styles.push('');}
		font.styles[alternative]+=word.replace(/-/g,'');
		if(/^(Ultra|Extra|Semi|Demi)$/i.test(word)&&data[index.i]===' ')fontPangoParseWord(data,index,font,alternative);
		return;
	}
	if(alternative!==undefined){font.styles[alternative]+=word.replace(/-/g,'');return;}
	if(font.name)font.name+=' ';
	font.name+=word;
}
export function ffFontInitPango(data:string): FFfont {
	const font=ffFontInit();
	const index={i:0};
	while(index.i<data.length&&!/[`\\]/.test(data[index.i]))fontPangoParseWord(data,index,font);
	fontInitPretty(font);
	return font;
}
