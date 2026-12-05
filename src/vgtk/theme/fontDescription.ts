// Pango fonts.c: parse trailing size and style fields before the family list.
// Variation axes, features and gravity are not applied by the DOM renderer.
export interface PangoFontDescription {
	families:string[];
	size:number;
	absolute:boolean;
	weight:number;
	style:'normal'|'italic'|'oblique';
	stretch:string;
	unsupported:string[];
}
const weights:Record<string,number>={thin:100,ultralight:200,extralight:200,light:300,semilight:350,demilight:350,book:380,regular:400,medium:500,semibold:600,demibold:600,bold:700,ultrabold:800,extrabold:800,heavy:900,black:900,ultraheavy:1000,extraheavy:1000,ultrablack:1000,extrablack:1000};
const widths=['ultra-condensed','extra-condensed','condensed','semi-condensed','semi-expanded','expanded','extra-expanded','ultra-expanded'];
export function parseFontDescription(value:string):PangoFontDescription{
	const result:PangoFontDescription={families:[],size:10,absolute:false,weight:400,style:'normal',stretch:'normal',unsupported:[]};
	let rest=value.trim();
	const pop=()=>{const m=/([^\s,]+)\s*$/.exec(rest);return m?{word:m[1],start:m.index}:undefined;};
	for(let i=0;i<2;i++){const p=pop();if(!p||!/^[@#]/.test(p.word))break;result.unsupported.push(p.word);rest=rest.slice(0,p.start).trimEnd();}
	const size=pop();
	if(size&&/^(?:\d+(?:\.\d*)?|\.\d+)(?:px)?$/.test(size.word)){
		result.absolute=size.word.endsWith('px');result.size=Math.round(parseFloat(size.word)*1024)/1024;rest=rest.slice(0,size.start).trimEnd();
	}
	for(let p=pop();p;p=pop()){
		const word=p.word.toLowerCase(),normalized=word.replace(/-/g,'');
		if(normalized==='normal'){}
		else if(normalized in weights)result.weight=weights[normalized];
		else if(word==='italic'||word==='oblique')result.style=word;
		else if(word==='roman')result.style='normal';
		else if(widths.some(w=>w.replace(/-/g,'')===normalized))result.stretch=widths.find(w=>w.replace(/-/g,'')===normalized)!;
		else if(/^(?:weight|style|width|variant|gravity|color)=/.test(word)||/^(?:smallcaps|allsmallcaps|petitecaps|allpetitecaps|unicase|titlecaps|notrotated|south|upsidedown|north|rotatedleft|east|rotatedright|west|withcolor|withoutcolor)$/.test(normalized))result.unsupported.push(p.word);
		else break;
		rest=rest.slice(0,p.start).trimEnd();
	}
	result.families=rest.replace(/,$/,'').split(',').map(s=>s.trim()).filter(Boolean);
	return result;
}
function cssFontFamilyToken(family:string):string{
	const lower=family.trim().toLowerCase();
	if(lower==='sans'||lower==='sans-serif')return 'var(--vgtk-font-family, "Open Sans", sans-serif)';
	if(lower==='monospace'||lower==='mono')return 'var(--vgtk-monospace, "Inconsolata", monospace)';
	if(lower==='serif')return 'serif';
	return JSON.stringify(family);
}
export function fontDescriptionStyle(value:string):Partial<CSSStyleDeclaration>{
	const d=parseFontDescription(value);
	const mapped=d.families.map(cssFontFamilyToken);
	const fontFamily=mapped.length>0
		?(mapped.some(f=>f.includes('sans-serif')||f.includes('monospace')||f==='serif')?mapped.join(','):mapped.join(',')+', var(--vgtk-font-family, "Open Sans", sans-serif)')
		:'var(--vgtk-font-family, "Open Sans", sans-serif)';
	return {fontFamily,fontSize:d.absolute?d.size+'px':'calc('+d.size+' * var(--vgtk-point-size, 1.3333333333333333px))',fontWeight:String(d.weight),fontStyle:d.style,fontStretch:d.stretch,lineHeight:'normal'};
}
