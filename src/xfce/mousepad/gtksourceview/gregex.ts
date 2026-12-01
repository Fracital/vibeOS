// GLib 2.86.0 glib/gregex.c (g_regex_new, g_regex_escape_string,
// g_regex_check_replacement, expand_escape, split_replacement,
// interpolate_replacement) over PCRE2 10.44, for GtkSourceSearchContext.
// Copyright (C) 1999, 2000 Scott Wimer, (C) 2004, 2005 Matthias Clasen,
// (C) 2005 - 2007 Marco Barisione, Dodji Seketeli
// SPDX-License-Identifier: LGPL-2.1-or-later
//
// GRegex compiles with PCRE2_UTF | PCRE2_UCP and PCRE2_NEWLINE_ANY. There is
// no PCRE2 here: the pattern is translated to an ECMAScript RegExp with the
// v flag, keeping PCRE2's meaning for the constructs listed below.
// - \w \d \s \h \v \b \B and POSIX classes use the UCP definitions of
//   pcre2_match.c and pcre2_xclass.c (\w is L, N, Mn, Pc).
// - . ^ $ \Z \R treat every NEWLINE_ANY character as a line end.
// - capture groups are renumbered, so named groups, (?P<name>), \k, \g{n},
//   relative references and atomic groups (?>...) and possessive
//   quantifiers (emulated with a capturing lookahead) keep PCRE numbering.
// - (?i) (?m) (?s) (?x) (?n) (?U) option settings and \Q...\E quoting.
// Not translated, compiled as an error instead (see FEATURES.md):
// recursion and subroutine calls, conditionals, branch reset (?|,
// backtracking verbs, callouts, \G, \K, Bidi_Class properties.
// Approximated: \X (a base character and its marks).
// A backreference to an unset group matches the empty string in ECMAScript
// but fails in PCRE2 (PCRE2_MATCH_UNSET_BACKREF is not set).
import {gUnicharTolower,gUnicharToupper} from './gunicode';

// GRegexError codes used here
export const G_REGEX_ERROR_COMPILE=0;
export const G_REGEX_ERROR_REPLACE=2;
export class GRegexError extends Error{
	constructor(message:string,readonly code:number){super(message);}
}
export interface GRegexOptions {caseless?:boolean;multiline?:boolean;dotall?:boolean;extended?:boolean}

// a translated pattern before group renumbering
type Piece=string|{open:number}|{aux:number}|{ref:number}|{refAux:number}|{refName:string;at:number};
interface Opts {i:boolean;m:boolean;s:boolean;x:boolean;n:boolean;U:boolean}
interface Frame {opts:Opts;modifiers:string[];close:Piece[];start:number;kind:'group'|'assert'|'atomic'}

const NL='\\u{a}\\u{b}\\u{c}\\u{d}\\u{85}\\u{2028}\\u{2029}';
const H='\\u{9}\\u{20}\\u{a0}\\u{1680}\\u{180e}\\u{2000}-\\u{200a}\\u{202f}\\u{205f}\\u{3000}';
const WORD='\\p{L}\\p{N}\\p{Mn}\\p{Pc}';
// PT_SPACE and PT_PXSPACE: HSPACE_CASES, VSPACE_CASES or general category Z
const SPACE='\\p{Z}'+H+NL;
const SETS:Record<string,string>={
	d:'\\p{Nd}',D:'\\P{Nd}',
	w:'['+WORD+']',W:'[^'+WORD+']',
	s:'['+SPACE+']',S:'[^'+SPACE+']',
	h:'['+H+']',H:'[^'+H+']',
	v:'['+NL+']',V:'[^'+NL+']',
};
// posix_substitutes of pcre2_compile.c in UCP mode
const POSIX:Record<string,string>={
	alpha:'\\p{L}',lower:'\\p{Ll}',upper:'\\p{Lu}',alnum:'[\\p{L}\\p{N}]',
	ascii:'[\\u{0}-\\u{7f}]',blank:SETS.h,cntrl:'\\p{Cc}',digit:'\\p{Nd}',
	graph:'[[^\\p{Z}\\p{C}][\\p{Cf}--[\\u{61c}\\u{180e}\\u{2066}-\\u{2069}]]]',
	print:'[[^\\p{Zl}\\p{Zp}\\p{C}][\\p{Cf}--[\\u{61c}\\u{2066}-\\u{2069}]]]',
	punct:'[\\p{P}[\\p{S}&&[\\u{0}-\\u{7f}]]]',
	space:SETS.s,word:SETS.w,
	xdigit:'[0-9A-Fa-f\\u{ff10}-\\u{ff19}\\u{ff21}-\\u{ff26}\\u{ff41}-\\u{ff46}]',
};
const GENERAL=new Set(['C','Cc','Cf','Cn','Co','Cs','L','Ll','Lm','Lo','Lt','Lu','M','Mc','Me','Mn','N','Nd','Nl','No','P','Pc','Pd','Pe','Pf','Pi','Po','Ps','S','Sc','Sk','Sm','So','Z','Zl','Zp','Zs']);
const GENERAL_LOOSE=new Map([...GENERAL].map(name=>[name.toLowerCase(),name]));
const validProperty=(body:string):boolean=>{try{new RegExp('\\p{'+body+'}','v');return true;}catch{return false;}};
const escapeChar=(c:number):string=>/[A-Za-z0-9_]/.test(String.fromCodePoint(c))?String.fromCodePoint(c):'\\u{'+c.toString(16)+'}';
const notEmptyNeeded=/\||[*+?}]\?/;

// \p{name}: PCRE2 10.44 matches names loosely (case, spaces, hyphens and
// underscores ignored); a bare script name means Script_Extensions
function property(name:string,negated:boolean):string{
	let body=name.trim();
	if(body.startsWith('^')){negated=!negated;body=body.slice(1);}
	const loose=body.toLowerCase().replace(/[\s_-]/g,'');
	const wrap=(set:string)=>negated?'[^'+set+']':'['+set+']';
	if(loose==='any')return negated?'[^\\s\\S]':'[\\s\\S]';
	if(loose==='l&'||loose==='lc')return wrap('\\p{Lu}\\p{Ll}\\p{Lt}');
	if(loose==='xan')return wrap('\\p{L}\\p{N}');
	if(loose==='xps'||loose==='xsp')return wrap(SPACE);
	if(loose==='xwd')return wrap(WORD);
	if(loose==='xuc')return wrap('\\u{24}\\u{40}\\u{60}\\u{a0}-\\u{d7ff}\\u{e000}-\\u{10ffff}');
	const general=GENERAL_LOOSE.get(loose);
	const p=negated?'\\P':'\\p';
	if(general)return p+'{'+general+'}';
	const [key,value]=body.includes('=')?body.split('=',2):body.includes(':')?body.split(':',2):[undefined,body];
	const words=value.trim().split(/[\s_-]+/).filter(Boolean);
	const candidates=[value.trim(),words.map(w=>w[0].toUpperCase()+w.slice(1).toLowerCase()).join('_'),words.join('_')];
	const looseKey=key?.toLowerCase().replace(/[\s_-]/g,'');
	const prefixes=looseKey===undefined?['Script_Extensions=','']:looseKey==='sc'||looseKey==='script'?['Script=']:looseKey==='scx'||looseKey==='scriptextensions'?['Script_Extensions=']:looseKey==='gc'||looseKey==='generalcategory'?['General_Category=']:[];
	for(const prefix of prefixes)for(const candidate of candidates)if(candidate&&validProperty(prefix+candidate))return p+'{'+prefix+candidate+'}';
	throw new GRegexError('unknown property name after \\P or \\p',G_REGEX_ERROR_COMPILE);
}

// PCRE2 pattern to ECMAScript, with PCRE group numbers kept in the pieces
class Translator{
	private readonly p:number[];
	private i=0;
	private pieces:Piece[]=[];
	private frames:Frame[]=[];
	private opts:Opts;
	private groups=0;
	private auxCount=0;
	readonly names=new Map<string,number>();
	// pieces index of the last quantifiable item, and whether a quantifier
	// on it needs a non-capturing group (assertions, atomic emulation)
	private atom:{start:number;wrap:boolean}|null=null;
	constructor(pattern:string,options:GRegexOptions){
		this.p=Array.from(pattern,ch=>ch.codePointAt(0)!);
		this.opts={i:!!options.caseless,m:!!options.multiline,s:!!options.dotall,x:!!options.extended,n:false,U:false};
	}
	private fail(message:string):never{throw new GRegexError('Error while compiling regular expression \u201c'+String.fromCodePoint(...this.p)+'\u201d at char '+this.i+': '+message,G_REGEX_ERROR_COMPILE);}
	private peek(offset=0):number|undefined{return this.p[this.i+offset];}
	private ch(offset=0):string{const c=this.p[this.i+offset];return c===undefined?'':String.fromCodePoint(c);}
	private emitAtom(text:Piece|Piece[],wrap=false):void{
		const start=this.pieces.length;
		if(Array.isArray(text))this.pieces.push(...text);else this.pieces.push(text);
		this.atom={start,wrap};
	}
	private emitAssertion(text:string):void{this.pieces.push(text);this.atom=null;}
	translate():{pieces:Piece[];groups:number;aux:number;names:Map<string,number>}{
		this.frames.push({opts:{...this.opts},modifiers:[],close:[],start:0,kind:'group'});
		while(this.i<this.p.length)this.step();
		if(this.frames.length>1)this.fail('missing terminating ) for subpattern');
		this.closeModifiers(this.frames[0]);
		this.pieces=this.pieces.map(piece=>{
			if(typeof piece!=='object'||!('refName' in piece))return piece;
			const n=this.names.get(piece.refName);
			if(n===undefined){this.i=piece.at;this.fail('reference to non-existent subpattern');}
			return {ref:n};
		});
		for(const piece of this.pieces)if(typeof piece==='object'&&'ref' in piece&&piece.ref>this.groups)this.fail('reference to non-existent subpattern');
		return {pieces:this.pieces,groups:this.groups,aux:this.auxCount,names:this.names};
	}
	private skipExtended():boolean{
		if(!this.opts.x)return false;
		const c=this.ch();
		if(/[\t\n\v\f\r \u0085\u200e\u200f\u2028\u2029]/.test(c)){this.i++;return true;}
		if(c==='#'){while(this.i<this.p.length&&!/[\n\v\f\r\u0085\u2028\u2029]/.test(this.ch()))this.i++;return true;}
		return false;
	}
	private step():void{
		if(this.skipExtended())return;
		const c=this.ch();
		switch(c){
			case '\\':this.escape();return;
			case '[':this.emitAtom(this.charClass());return;
			case '(':this.group();return;
			case ')':this.closeGroup();return;
			case '|':this.alternation();return;
			case '.':this.i++;this.emitAtom(this.opts.s?'[\\s\\S]':'[^'+NL+']');return;
			case '^':this.i++;this.emitAssertion(this.opts.m?'(?:(?<![\\s\\S])|(?<=['+NL+'])(?=[\\s\\S]))':'(?<![\\s\\S])');return;
			case '$':this.i++;this.emitAssertion(this.opts.m?'(?=['+NL+']|(?![\\s\\S]))':'(?=(?:\\r\\n|['+NL+'])?(?![\\s\\S]))');return;
			case '*':case '+':case '?':this.i++;this.quantifier(c);return;
			case '{':{
				const q=/^\{[ \t]*(\d*)[ \t]*(?:(,)[ \t]*(\d*)[ \t]*)?\}/.exec(String.fromCodePoint(...this.p.slice(this.i,this.i+40)));
				if(q&&(q[1]!==''||(q[2]&&q[3]!==''))){
					this.i+=Array.from(q[0]).length;
					const min=q[1]===''?'0':q[1];
					if(q[3]!==undefined&&q[3]!==''&&Number(q[3])<Number(min))this.fail('numbers out of order in {} quantifier');
					this.quantifier('{'+min+(q[2]?','+(q[3]??''):'')+'}');return;
				}
				this.i++;this.emitAtom(escapeChar(0x7b));return;
			}
			default:this.i++;this.emitAtom(escapeChar(c.codePointAt(0)!));
		}
	}
	private quantifier(q:string):void{
		if(!this.atom)this.fail('quantifier does not follow a repeatable item');
		let lazy=false,possessive=false;
		while(this.skipExtended());
		if(this.ch()==='+'){possessive=true;this.i++;}
		else if(this.ch()==='?'){lazy=true;this.i++;}
		if(this.opts.U&&!possessive)lazy=!lazy;
		const {start,wrap}=this.atom;
		let item=this.pieces.splice(start);
		if(wrap)item=['(?:',...item,')'];
		item.push(q+(lazy?'?':''));
		if(possessive){
			const id=++this.auxCount;
			item=['(?=',{aux:id},...item,')',')',{refAux:id}];
			this.pieces.push('(?:',...item,')');this.atom=null;return;
		}
		this.pieces.push(...item);
		// a quantifier cannot follow a quantifier (only ? and +, consumed above)
		this.atom=null;
	}
	private alternation():void{
		this.i++;
		const frame=this.frames.at(-1)!;
		const modifiers=frame.modifiers;
		this.pieces.push(')'.repeat(modifiers.length)+'|'+modifiers.join(''));
		this.atom=null;
	}
	private closeModifiers(frame:Frame):void{this.pieces.push(')'.repeat(frame.modifiers.length));}
	private openFrame(kind:Frame['kind'],open:Piece[],close:Piece[]):void{
		const start=this.pieces.length;
		this.frames.push({opts:{...this.opts},modifiers:[],close,start,kind});
		this.pieces.push(...open);this.atom=null;
	}
	private closeGroup():void{
		this.i++;
		if(this.frames.length<2)this.fail('unmatched closing parenthesis');
		const frame=this.frames.pop()!;
		this.closeModifiers(frame);
		this.pieces.push(...frame.close);
		this.opts=frame.opts;
		this.atom={start:frame.start,wrap:frame.kind!=='group'};
	}
	private readName(terminator:string):string{
		const start=this.i;
		while(this.i<this.p.length&&this.ch()!==terminator)this.i++;
		const name=String.fromCodePoint(...this.p.slice(start,this.i));
		if(this.ch()!==terminator)this.fail('syntax error in subpattern name (missing terminator?)');
		this.i++;
		if(!/^[\p{L}\p{Nl}_][\p{L}\p{N}_]*$/u.test(name))this.fail('subpattern name expected');
		return name;
	}
	private capture(name?:string):void{
		const n=++this.groups;
		if(name!==undefined){
			if(this.names.has(name))this.fail('two named subpatterns have the same name (PCRE2_DUPNAMES not set)');
			this.names.set(name,n);
		}
		this.openFrame('group',[{open:n}],[')']);
	}
	// (?imnsxU-imnsxU) and (?^...): letters PCRE2 accepts in option settings
	private options(text:string):Opts{
		const next={...this.opts};
		let on=true;
		if(text.startsWith('^')){Object.assign(next,{i:false,m:false,s:false,x:false,n:false,U:false});text=text.slice(1);}
		for(const letter of text){
			if(letter==='-'){on=false;continue;}
			if(letter==='i'||letter==='m'||letter==='s'||letter==='x'||letter==='n'||letter==='U')next[letter]=on;
			else if(letter!=='J')this.fail('unrecognized character after (? or (?-');
		}
		return next;
	}
	private group():void{
		this.i++;
		if(this.ch()==='*'){
			const verb=/^\*([A-Za-z_]*)(?::[^)]*)?\)/.exec(String.fromCodePoint(...this.p.slice(this.i,this.i+60)));
			// start-of-pattern settings that GRegex already implies
			if(verb&&(verb[1]==='UTF'||verb[1]==='UCP'||verb[1]==='ANY')&&this.pieces.length===0){this.i+=verb[0].length;return;}
			this.fail('(*VERB) not recognized or malformed');
		}
		if(this.ch()!=='?'){
			if(this.opts.n)this.openFrame('group',['(?:'],[')']);else this.capture();
			return;
		}
		this.i++;
		const c=this.ch();
		const two=c+this.ch(1);
		if(c===':'){this.i++;this.openFrame('group',['(?:'],[')']);return;}
		if(c==='='||c==='!'){this.i++;this.openFrame('assert',['(?'+c],[')']);return;}
		if(two==='<='||two==='<!'){this.i+=2;this.openFrame('assert',['(?'+two],[')']);return;}
		if(c==='>'){
			this.i++;
			const id=++this.auxCount;
			this.openFrame('atomic',['(?=',{aux:id}],[')',')',{refAux:id}]);return;
		}
		if(c==='#'){while(this.i<this.p.length&&this.ch()!==')')this.i++;if(this.ch()!==')')this.fail('missing ) at end of (?# comment');this.i++;return;}
		if(c==='<'){this.i++;this.capture(this.readName('>'));return;}
		if(c==='\''){this.i++;this.capture(this.readName('\''));return;}
		if(two==='P<'){this.i+=2;this.capture(this.readName('>'));return;}
		if(two==='P='){
			this.i+=2;const at=this.i;const name=this.readName(')');
			this.emitAtom({refName:name,at});return;
		}
		const flags=/^\^?[imnsxUJ]*(?:-[imnsxUJ]*)?(?=[:)])/.exec(String.fromCodePoint(...this.p.slice(this.i,this.i+20)));
		if(flags){
			const next=this.options(flags[0]);
			this.i+=flags[0].length;
			const modifier=next.i===this.opts.i?'':next.i?'(?i:':'(?-i:';
			if(this.ch()===':'){
				this.i++;
				const saved=this.opts;
				this.openFrame('group',[modifier||'(?:'],[modifier?')':')']);
				this.frames.at(-1)!.opts=saved;this.opts=next;
				return;
			}
			this.i++;
			// an option setting lasts to the end of the group, through its alternatives
			if(modifier){this.pieces.push(modifier);this.frames.at(-1)!.modifiers.push(modifier);}
			this.opts=next;
			return;
		}
		this.fail(c==='|'?'branch reset groups (?| are not supported':c==='('?'conditional groups are not supported':'recursion, subroutine calls and callouts are not supported');
	}
	// a single character escape value, or undefined for anything else
	private charEscape(inClass:boolean):number|undefined{
		const c=this.ch();
		const simple:Record<string,number>={a:7,e:0x1b,f:0xc,n:0xa,r:0xd,t:9};
		if(c in simple){this.i++;return simple[c];}
		if(inClass&&c==='b'){this.i++;return 8;}
		if(c==='x'){
			this.i++;
			if(this.ch()==='{'){
				const m=/^\{([0-9A-Fa-f]+)\}/.exec(String.fromCodePoint(...this.p.slice(this.i,this.i+12)));
				if(!m)this.fail('\\x{ or \\o{ is missing }');
				this.i+=m[0].length;const v=parseInt(m[1],16);
				if(v>0x10ffff||(v>=0xd800&&v<=0xdfff))this.fail('character code point value in \\x{} or \\o{} is too large');
				return v;
			}
			let v=0,n=0;
			while(n<2&&/[0-9A-Fa-f]/.test(this.ch())){v=v*16+parseInt(this.ch(),16);this.i++;n++;}
			return v;
		}
		if(c==='o'&&this.ch(1)==='{'){
			const m=/^o\{([0-7]+)\}/.exec(String.fromCodePoint(...this.p.slice(this.i,this.i+16)));
			if(!m)this.fail('\\x{ or \\o{ is missing }');
			this.i+=m[0].length;return parseInt(m[1],8);
		}
		if(c==='c'){
			this.i++;const x=this.peek();
			if(x===undefined)this.fail('\\c at end of pattern');
			if(x<0x20||x>0x7e)this.fail('\\c must be followed by a printable ASCII character');
			this.i++;return (x>=0x61&&x<=0x7a?x-0x20:x)^0x40;
		}
		if(c==='0'||(inClass&&/[1-7]/.test(c))){
			let v=0,n=0;
			while(n<3&&/[0-7]/.test(this.ch())){v=v*8+Number(this.ch());this.i++;n++;}
			return v;
		}
		if(c==='N'&&this.ch(1)==='{'){
			const m=/^N\{U\+([0-9A-Fa-f]+)\}/.exec(String.fromCodePoint(...this.p.slice(this.i,this.i+16)));
			if(!m)this.fail('\\N{U+dddd} is supported only in Unicode (UTF) mode');
			this.i+=m[0].length;return parseInt(m[1],16);
		}
		if(c!==''&&!/[A-Za-z0-9]/.test(c)){this.i++;return c.codePointAt(0)!;}
		return undefined;
	}
	private quoted(inClass:boolean):number[]|undefined{
		if(this.ch()!=='Q')return undefined;
		this.i++;
		const out:number[]=[];
		while(this.i<this.p.length&&!(this.ch()==='\\'&&this.ch(1)==='E')){out.push(this.p[this.i]);this.i++;}
		if(this.i<this.p.length)this.i+=2;
		void inClass;
		return out;
	}
	private reference(n:number):void{this.emitAtom({ref:n});}
	private escape():void{
		this.i++;
		const c=this.ch();
		if(c===''){this.fail('\\ at end of pattern');}
		const quoted=this.quoted(false);
		if(quoted){for(const q of quoted)this.emitAtom(escapeChar(q));return;}
		if(c==='E'){this.i++;return;}
		if(/[1-9]/.test(c)){
			const m=/^\d+/.exec(String.fromCodePoint(...this.p.slice(this.i,this.i+10)))![0];
			const n=Number(m);
			if(n<10||c==='8'||c==='9'||n<=this.groups){this.i+=m.length;this.reference(n);return;}
			let v=0,k=0;
			while(k<3&&/[0-7]/.test(this.ch())){v=v*8+Number(this.ch());this.i++;k++;}
			this.emitAtom(escapeChar(v));return;
		}
		if(c in SETS){this.i++;this.emitAtom(SETS[c]);return;}
		switch(c){
			case 'b':this.i++;this.emitAtom('(?:(?<=['+WORD+'])(?!['+WORD+'])|(?<!['+WORD+'])(?=['+WORD+']))');return;
			case 'B':this.i++;this.emitAtom('(?:(?<=['+WORD+'])(?=['+WORD+'])|(?<!['+WORD+'])(?!['+WORD+']))');return;
			case 'A':this.i++;this.emitAssertion('(?<![\\s\\S])');return;
			case 'z':this.i++;this.emitAssertion('(?![\\s\\S])');return;
			case 'Z':this.i++;this.emitAssertion('(?=(?:\\r\\n|['+NL+'])?(?![\\s\\S]))');return;
			case 'R':this.i++;this.emitAtom('(?:\\r\\n|(?!\\r\\n)['+NL+'])');return;
			case 'X':this.i++;this.emitAtom('(?:\\r\\n|\\P{M}\\p{M}*|\\p{M}+)');return;
			case 'C':this.i++;this.emitAtom('[\\s\\S]');return;
			case 'N':if(this.ch(1)!=='{'){this.i++;this.emitAtom('[^'+NL+']');return;}break;
			case 'p':case 'P':{
				this.i++;
				let name:string;
				if(this.ch()==='{'){
					const end=this.p.indexOf(0x7d,this.i);
					if(end<0)this.fail('malformed \\P or \\p sequence');
					name=String.fromCodePoint(...this.p.slice(this.i+1,end));this.i=end+1;
				}else{name=this.ch();this.i++;}
				this.emitAtom(property(name,c==='P'));return;
			}
			case 'g':{
				this.i++;
				const s=String.fromCodePoint(...this.p.slice(this.i,this.i+40));
				let m=/^\{(-?\d+)\}|^(-?\d+)/.exec(s);
				if(m){
					this.i+=m[0].length;let n=Number(m[1]??m[2]);
					if(n<0)n=this.groups+1+n;
					if(n<=0)this.fail('a numbered reference must not be zero');
					this.reference(n);return;
				}
				m=/^\{([^}]+)\}/.exec(s);
				if(m){const at=this.i;this.i+=m[0].length;this.emitAtom({refName:m[1],at});return;}
				this.fail('subroutine calls \\g<...> and \\g\'...\' are not supported');
			}
			// fallthrough not reachable: fail throws
			case 'k':{
				this.i++;
				const open=this.ch(),close=open==='<'?'>':open==='\''?'\'':open==='{'?'}':'';
				if(!close)this.fail('\\k is not followed by a braced, angle-bracketed, or quoted name');
				this.i++;const at=this.i;const name=this.readName(close);
				this.emitAtom({refName:name,at});return;
			}
			case 'G':this.fail('\\G is not supported');
			// eslint-disable-next-line no-fallthrough
			case 'K':this.fail('\\K is not supported');
			// eslint-disable-next-line no-fallthrough
			case 'L':case 'l':case 'U':case 'u':this.fail('PCRE2 does not support \\F, \\L, \\l, \\N{name}, \\U, or \\u');
		}
		const value=this.charEscape(false);
		if(value===undefined)this.fail('unrecognized character follows \\');
		this.emitAtom(escapeChar(value));
	}
	// a [...] class, as a v-flag ECMAScript class
	private charClass():string{
		this.i++;
		let negated=false;
		if(this.ch()==='^'){negated=true;this.i++;}
		const items:string[]=[];
		let first=true;
		// the previous item, when it is a single character a range can start from
		let last:number|undefined;
		const pushChar=(v:number)=>{
			if(pendingRange!==undefined){
				if(v<pendingRange)this.fail('range out of order in character class');
				items[items.length-1]=escapeChar(pendingRange)+'-'+escapeChar(v);pendingRange=undefined;last=undefined;return;
			}
			items.push(escapeChar(v));last=v;
		};
		let pendingRange:number|undefined;
		const pushSet=(set:string)=>{
			if(pendingRange!==undefined)this.fail('invalid range in character class');
			items.push(set);last=undefined;
		};
		for(;;){
			if(this.i>=this.p.length)this.fail('missing terminating ] for character class');
			const c=this.ch();
			if(c===']'&&!first)break;
			first=false;
			if(c==='['&&(this.ch(1)===':'||this.ch(1)==='.'||this.ch(1)==='=')){
				const m=/^\[([:.=])(\^?)([a-z]+)\1\]/.exec(String.fromCodePoint(...this.p.slice(this.i,this.i+20)));
				if(m){
					if(m[1]!==':')this.fail('POSIX collating elements are not supported');
					const set=POSIX[m[3]];
					if(!set)this.fail('unknown POSIX class name');
					this.i+=m[0].length;pushSet(m[2]?'[^'+set+']':set);continue;
				}
			}
			if(c==='-'&&last!==undefined&&pendingRange===undefined&&this.ch(1)!==']'&&this.ch(1)!==''){
				pendingRange=last;this.i++;continue;
			}
			if(c==='\\'){
				this.i++;
				const e=this.ch();
				const quoted=this.quoted(true);
				if(quoted){for(const q of quoted)pushChar(q);continue;}
				if(e==='E'){this.i++;continue;}
				if(e in SETS){this.i++;pushSet(SETS[e]);continue;}
				if(e==='p'||e==='P'){
					this.i++;let name:string;
					if(this.ch()==='{'){const end=this.p.indexOf(0x7d,this.i);if(end<0)this.fail('malformed \\P or \\p sequence');name=String.fromCodePoint(...this.p.slice(this.i+1,end));this.i=end+1;}
					else{name=this.ch();this.i++;}
					pushSet(property(name,e==='P'));continue;
				}
				if(e==='8'||e==='9'){this.i++;pushChar(e.codePointAt(0)!);continue;}
				const v=this.charEscape(true);
				if(v===undefined)this.fail('escape sequence is invalid in character class');
				pushChar(v);continue;
			}
			this.i++;pushChar(c.codePointAt(0)!);
		}
		this.i++;
		if(pendingRange!==undefined)items.push(escapeChar(0x2d));
		return '['+(negated?'^':'')+items.join('')+']';
	}
}

function render(pieces:readonly Piece[],groups:number,aux:number,leading:number):{source:string;map:number[]}{
	const map:number[]=[0],auxMap:number[]=[0];
	let n=leading;
	for(const piece of pieces){
		if(typeof piece!=='object')continue;
		if('open' in piece)map[piece.open]=++n;
		else if('aux' in piece)auxMap[piece.aux]=++n;
	}
	void groups;void aux;
	return {source:pieces.map(piece=>{
		if(typeof piece==='string')return piece;
		if('open' in piece||'aux' in piece)return '(';
		if('ref' in piece)return '(?:\\'+map[piece.ref]+')';
		if('refAux' in piece)return '(?:\\'+auxMap[piece.refAux]+')';
		return '';
	}).join(''),map};
}

export interface GMatchInfo {
	// UTF-16 indexes into the subject
	start:number;end:number;
	// PCRE group number to captured text (undefined when unset)
	groups:(string|undefined)[];
	names:ReadonlyMap<string,number>;
}

// GRegex with G_REGEX_MATCH_NOTEMPTY as its default match option, the only
// way GtkSourceSearchContext creates one
export class GRegex{
	readonly names:ReadonlyMap<string,number>;
	readonly captureCount:number;
	private readonly regex:RegExp;
	private readonly sticky:RegExp;
	private readonly notEmpty:RegExp|null;
	private readonly map:number[];
	private readonly notEmptyMap:number[];
	constructor(readonly pattern:string,options:GRegexOptions={}){
		const t=new Translator(pattern,options);
		const {pieces,groups,aux,names}=t.translate();
		const flags='gv'+(options.caseless?'i':'');
		const main=render(pieces,groups,aux,0);
		try{
			this.regex=new RegExp(main.source,flags);
			this.sticky=new RegExp(main.source,flags+'y');
		}catch(error){
			throw new GRegexError('Error while compiling regular expression \u201c'+pattern+'\u201d: '+String((error as Error).message),G_REGEX_ERROR_COMPILE);
		}
		this.map=main.map;this.names=names;this.captureCount=groups;
		// PCRE2_NOTEMPTY rejects an empty match and backtracks into the other
		// paths at the same start. ECMAScript returns the empty match, so a
		// pattern with alternatives or lazy quantifiers retries at that start
		// with a capture of the rest of the subject that the end must differ from.
		if(notEmptyNeeded.test(pattern)){
			const alt=render(pieces,groups,aux,1);
			this.notEmpty=new RegExp('(?=([\\s\\S]*))(?:'+alt.source+')(?!\\1(?![\\s\\S]))',flags+'y');
			this.notEmptyMap=alt.map;
		}else{this.notEmpty=null;this.notEmptyMap=[];}
	}
	private info(m:RegExpExecArray,map:readonly number[]):GMatchInfo{
		const groups:(string|undefined)[]=[m[0]];
		for(let n=1;n<=this.captureCount;n++)groups.push(m[map[n]]);
		return {start:m.index,end:m.index+m[0].length,groups,names:this.names};
	}
	// the first non-empty match starting at or after `from`
	match(subject:string,from:number):GMatchInfo|null{
		this.regex.lastIndex=from;
		for(;;){
			const m=this.regex.exec(subject);
			if(!m)return null;
			if(m[0]!=='')return this.info(m,this.map);
			const at=m.index;
			if(this.notEmpty){
				this.notEmpty.lastIndex=at;
				const n=this.notEmpty.exec(subject);
				if(n&&n[0]!=='')return this.info(n,this.notEmptyMap);
			}
			if(at>=subject.length)return null;
			const cp=subject.codePointAt(at)!;
			this.regex.lastIndex=at+(cp>0xffff?2:1);
		}
	}
	// G_REGEX_MATCH_ANCHORED at `at`
	matchAt(subject:string,at:number):GMatchInfo|null{
		this.sticky.lastIndex=at;
		const m=this.sticky.exec(subject);
		if(m&&m[0]!=='')return this.info(m,this.map);
		if(!this.notEmpty)return null;
		this.notEmpty.lastIndex=at;
		const n=this.notEmpty.exec(subject);
		return n&&n[0]!==''?this.info(n,this.notEmptyMap):null;
	}
}

// g_regex_escape_string
export function gRegexEscapeString(text:string):string{
	return text.replace(/[\0\\|()[\]{}^$*+?.]/g,c=>c==='\0'?'\\0':'\\'+c);
}

const REPL_STRING=0,REPL_CHARACTER=1,REPL_SYMBOLIC_REFERENCE=2,REPL_NUMERIC_REFERENCE=3,REPL_CHANGE_CASE=4;
const CHANGE_CASE_NONE=1,CHANGE_CASE_UPPER=2,CHANGE_CASE_LOWER=4,CHANGE_CASE_UPPER_SINGLE=8,CHANGE_CASE_LOWER_SINGLE=16;
const CHANGE_CASE_SINGLE_MASK=CHANGE_CASE_UPPER_SINGLE|CHANGE_CASE_LOWER_SINGLE;
const CHANGE_CASE_LOWER_MASK=CHANGE_CASE_LOWER|CHANGE_CASE_LOWER_SINGLE;
interface InterpolationData {type:number;text?:string;num?:number;c?:string;changeCase?:number}

// expand_escape. Positions in error messages are byte offsets, as GLib's.
function expandEscape(replacement:string,chars:string[],start:number,data:InterpolationData):number{
	let p=start+1;
	const at=(i:number)=>chars[i]??'';
	const error=(detail:string,pos:number):never=>{
		const bytes=new TextEncoder().encode(chars.slice(0,pos).join('')).length;
		throw new GRegexError('Error while parsing replacement text \u201c'+replacement+'\u201d at char '+bytes+': '+detail,G_REGEX_ERROR_REPLACE);
	};
	const character=(c:string)=>{p++;data.c=c;data.type=REPL_CHARACTER;};
	const ascii=(c:string)=>c.length===1&&c<'\u0080';
	switch(at(p)){
		case 't':character('\t');break;
		case 'n':character('\n');break;
		case 'v':character('\v');break;
		case 'r':character('\r');break;
		case 'f':character('\f');break;
		case 'a':character('\x07');break;
		case 'b':character('\b');break;
		case '\\':character('\\');break;
		case 'x':{
			p++;let x=0;
			if(at(p)==='{'){
				p++;
				do{
					const h=ascii(at(p))&&/[0-9A-Fa-f]/.test(at(p))?parseInt(at(p),16):-1;
					if(h<0)error('hexadecimal digit or \u201c}\u201d expected',p);
					x=x*16+h;p++;
				}while(at(p)!=='}');
				p++;
			}else{
				for(let i=0;i<2;i++){
					const h=ascii(at(p))&&/[0-9A-Fa-f]/.test(at(p))?parseInt(at(p),16):-1;
					if(h<0)error('hexadecimal digit expected',p);
					x=x*16+h;p++;
				}
			}
			data.type=REPL_STRING;data.text=x<=0x10ffff?String.fromCodePoint(x):'';
			break;
		}
		case 'l':p++;data.type=REPL_CHANGE_CASE;data.changeCase=CHANGE_CASE_LOWER_SINGLE;break;
		case 'u':p++;data.type=REPL_CHANGE_CASE;data.changeCase=CHANGE_CASE_UPPER_SINGLE;break;
		case 'L':p++;data.type=REPL_CHANGE_CASE;data.changeCase=CHANGE_CASE_LOWER;break;
		case 'U':p++;data.type=REPL_CHANGE_CASE;data.changeCase=CHANGE_CASE_UPPER;break;
		case 'E':p++;data.type=REPL_CHANGE_CASE;data.changeCase=CHANGE_CASE_NONE;break;
		case 'g':{
			p++;
			if(at(p)!=='<')error('missing \u201c<\u201d in symbolic reference',p);
			let q=p+1;
			do{p++;if(at(p)==='')error('unfinished symbolic reference',p);}while(at(p)!=='>');
			if(p-q===0)error('zero-length symbolic reference',p);
			if(/^[0-9]$/.test(at(q))){
				let x=0;
				do{
					if(!/^[0-9]$/.test(at(q))){p=q;error('digit expected',p);}
					x=x*10+Number(at(q));q++;
				}while(q!==p);
				data.num=x;data.type=REPL_NUMERIC_REFERENCE;
			}else{
				let r=q;
				do{if(!/^[A-Za-z0-9]$/.test(at(r))){p=r;error('illegal symbolic reference',p);}r++;}while(r!==p);
				data.text=chars.slice(q,p).join('');data.type=REPL_SYMBOLIC_REFERENCE;
			}
			p++;
			break;
		}
		case '0':case '1':case '2':case '3':case '4':case '5':case '6':case '7':case '8':case '9':{
			let base=0;
			// \0 followed by a digit is an octal character, else a reference
			if(at(p)==='0'&&/^[0-9]$/.test(at(p+1))){base=8;p++;}
			let x=0,d=0,i:number;
			for(i=0;i<3;i++){
				if(!/^[0-9]$/.test(at(p)))break;
				const h=Number(at(p));
				if(h>7){if(base===8)break;base=10;}
				if(i===2&&base===10)break;
				x=x*8+h;d=d*10+h;p++;
			}
			if(base===8||i===3){data.type=REPL_STRING;data.text=String.fromCodePoint(x);}
			else{data.type=REPL_NUMERIC_REFERENCE;data.num=d;}
			break;
		}
		case '':error('stray final \u201c\\\u201d',p);break;
		default:error('unknown escape sequence',p);
	}
	return p;
}
// split_replacement
function splitReplacement(replacement:string):InterpolationData[]{
	const chars=Array.from(replacement);
	const list:InterpolationData[]=[];
	let start=0,p=0;
	while(p<chars.length){
		if(chars[p]==='\\'){
			const data:InterpolationData={type:REPL_STRING};
			start=p=expandEscape(replacement,chars,p,data);
			list.push(data);
		}else{
			p++;
			if((chars[p]??'\\')==='\\'&&p-start>0)list.push({type:REPL_STRING,text:chars.slice(start,p).join('')});
		}
	}
	return list;
}
const changeCase=(c:number,mode:number)=>mode&CHANGE_CASE_LOWER_MASK?gUnicharTolower(c):gUnicharToupper(c);
// string_append
function stringAppend(out:string[],text:string,state:{changeCase:number}):void{
	if(text==='')return;
	if(state.changeCase===CHANGE_CASE_NONE)out.push(text);
	else if(state.changeCase&CHANGE_CASE_SINGLE_MASK){
		const first=text.codePointAt(0)!;
		out.push(String.fromCodePoint(changeCase(first,state.changeCase))+text.slice(first>0xffff?2:1));
		state.changeCase=CHANGE_CASE_NONE;
	}else for(const ch of text)out.push(String.fromCodePoint(changeCase(ch.codePointAt(0)!,state.changeCase)));
}
// g_regex_check_replacement: throws GRegexError on a malformed replacement
export function gRegexCheckReplacement(replacement:string):{hasReferences:boolean}{
	const list=splitReplacement(replacement);
	return {hasReferences:list.some(d=>d.type===REPL_SYMBOLIC_REFERENCE||d.type===REPL_NUMERIC_REFERENCE)};
}
// interpolate_replacement for one match
export function gRegexExpandReplacement(replacement:string,match:GMatchInfo):string{
	const out:string[]=[];
	const state={changeCase:CHANGE_CASE_NONE};
	for(const data of splitReplacement(replacement)){
		switch(data.type){
			case REPL_STRING:stringAppend(out,data.text!,state);break;
			case REPL_CHARACTER:
				out.push(String.fromCodePoint(changeCase(data.c!.codePointAt(0)!,state.changeCase)));
				if(state.changeCase&CHANGE_CASE_SINGLE_MASK)state.changeCase=CHANGE_CASE_NONE;
				break;
			case REPL_NUMERIC_REFERENCE:{const text=match.groups[data.num!];if(text!==undefined)stringAppend(out,text,state);break;}
			case REPL_SYMBOLIC_REFERENCE:{
				const n=match.names.get(data.text!);
				const text=n===undefined?undefined:match.groups[n];
				if(text!==undefined)stringAppend(out,text,state);
				break;
			}
			case REPL_CHANGE_CASE:state.changeCase=data.changeCase!;break;
		}
	}
	return out.join('');
}
