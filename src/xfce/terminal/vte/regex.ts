// VTE 0.76.6 src/regex.cc, vteregex.cc and the PCRE2 10.44 matching they
// rely on (pcre2_compile, pcre2_match as linked into the wasm build).
// SPDX-License-Identifier: LGPL-3.0-or-later (VTE parts); PCRE2 is BSD-3-Clause.
//
// JS RegExp cannot run the patterns VTE and xfce4-terminal use: it has no
// (?(DEFINE)...), no subroutine calls or recursion ((?&NAME), (?1), (?R)),
// no conditional groups, no POSIX classes, no \Q...\E, no (?x) extended
// mode and no possessive quantifiers, and its \s, \b and case folding are
// Unicode-wide where PCRE2 without PCRE2_UCP is ASCII-only. So this module
// is a backtracking matcher for the PCRE2 syntax, written from the PCRE2
// 10.44 pcre2pattern and pcre2api documentation and its pcre2_match.c
// frame model. It is not a translation of PCRE2's compiler: patterns are
// interpreted from a parse tree.
//
// Semantics kept from the wasm build: PCRE2_UTF without PCRE2_UCP (\d \w \s
// \b and [:class:] are ASCII, caseless matching folds Unicode simple case),
// newline is LF, subroutine calls backtrack and restore captures on return
// (PCRE2 10.30+), variable-length lookbehind up to 255 code points (10.43+),
// {,n} quantifiers (10.43+), PCRE2_ALT_BSUX (\u, \x and \U as JavaScript
// does; xfce4-terminal passes G_REGEX_MULTILINE == PCRE2_ALT_BSUX in regex
// search mode). VTE's match context sets match_limit 65536 and depth_limit
// 64; without JIT (no JIT on wasm) those limits stop long matches. The
// limits are modelled by counting backtracking frames where pcre2_match.c
// pushes them (RMATCH): one per branch of capturing, atomic, assertion and
// possibly-empty groups, per non-final branch of other groups, per repeat
// of a group, per optional group, per backtracking step of a repeated
// single character, per called subroutine branch. Auto-possessification is
// modelled for a repeated single character followed by a disjoint single
// character or by the end of the pattern; PCRE2's other start-of-match
// optimizations change no results. Offsets are code point indices, not
// UTF-8 byte offsets; VTE's callers map them through per-character
// attributes, so the mapping is the same.
//
// Not supported (a compile error, as an unknown construct would be): callouts,
// backtracking control verbs other than (*FAIL)/(*F)/(*ACCEPT), \C, \X as a
// full grapheme cluster (approximated as a base plus marks), script runs,
// (?|...) duplicate group numbers across more than one level, \N{U+...}.

export const PCRE2_ALLOW_EMPTY_CLASS=0x1,PCRE2_ALT_BSUX=0x2,PCRE2_CASELESS=0x8,PCRE2_DOLLAR_ENDONLY=0x10,PCRE2_DOTALL=0x20,
	PCRE2_DUPNAMES=0x40,PCRE2_EXTENDED=0x80,PCRE2_FIRSTLINE=0x100,PCRE2_MATCH_UNSET_BACKREF=0x200,PCRE2_MULTILINE=0x400,
	PCRE2_NO_AUTO_CAPTURE=0x2000,PCRE2_NO_AUTO_POSSESS=0x4000,PCRE2_UCP=0x20000,PCRE2_UNGREEDY=0x40000,PCRE2_UTF=0x80000,
	PCRE2_NEVER_BACKSLASH_C=0x100000,PCRE2_USE_OFFSET_LIMIT=0x800000,PCRE2_EXTENDED_MORE=0x1000000,PCRE2_LITERAL=0x2000000,
	PCRE2_NO_UTF_CHECK=0x40000000,PCRE2_ANCHORED=0x80000000;
export const PCRE2_NOTBOL=0x1,PCRE2_NOTEOL=0x2,PCRE2_NOTEMPTY=0x4,PCRE2_NOTEMPTY_ATSTART=0x8,PCRE2_PARTIAL_SOFT=0x10,PCRE2_PARTIAL_HARD=0x20;
export const PCRE2_ERROR_NOMATCH=-1,PCRE2_ERROR_PARTIAL=-2,PCRE2_ERROR_MATCHLIMIT=-47,PCRE2_ERROR_DEPTHLIMIT=-53;
export const PCRE2_JIT_COMPLETE=0x1,PCRE2_JIT_PARTIAL_SOFT=0x2,PCRE2_JIT_PARTIAL_HARD=0x4;

export class Pcre2Error extends Error {
	constructor(message: string,readonly offset: number){super(message);}
}

type Pred=(c: number)=>boolean;
// asciiOnly: the set has no member above U+007F (for auto-possessification)
type CharSet={test:Pred;asciiOnly:boolean};
type Node=
	|{t:'char';c:number;ci:boolean}
	|{t:'set';set:CharSet}
	|{t:'seq';items:Node[]}
	|{t:'group';kind:'cap'|'non'|'atomic'|'la'|'nla'|'lb'|'nlb';index:number;alts:Node[];minLen?:number;maxLen?:number}
	|{t:'rep';body:Node;min:number;max:number;mode:'greedy'|'lazy'|'poss'}
	|{t:'assert';k:'bol'|'eol'|'A'|'z'|'Z'|'b'|'B'|'G';ml:boolean;endonly:boolean}
	|{t:'backref';index:number;name?:string;ci:boolean}
	|{t:'call';index:number;name?:string}
	|{t:'cond';cond:{k:'group';index:number;name?:string}|{k:'define'}|{k:'assert';node:Node}|{k:'recursion';index:number};yes:Node;no:Node}
	|{t:'keep'}|{t:'fail'}|{t:'accept'};

// simple case partners of a code point under Unicode case mapping
const otherCasesCache=new Map<number,number[]>();
function otherCases(c: number): number[] {
	let r=otherCasesCache.get(c);
	if(!r){r=computeOtherCases(c);otherCasesCache.set(c,r);}
	return r;
}
function computeOtherCases(c: number): number[] {
	const s=String.fromCodePoint(c),out=new Set<number>();
	for(const v of [s.toLowerCase(),s.toUpperCase(),s.toUpperCase().toLowerCase(),s.toLowerCase().toUpperCase()]){
		const cp=[...v];
		if(cp.length===1){const x=cp[0].codePointAt(0)!;if(x!==c)out.add(x);}
	}
	// the PCRE2 caseless sets that JS case mapping does not reach in one step
	const sets=[[0x4b,0x6b,0x212a],[0x53,0x73,0x17f],[0xc5,0xe5,0x212b],[0xb5,0x39c,0x3bc],[0x3a3,0x3c2,0x3c3],[0x398,0x3b8,0x3d1,0x3f4],
		[0x392,0x3b2,0x3d0],[0x395,0x3b5,0x3f5],[0x399,0x3b9,0x345,0x1fbe],[0x39a,0x3ba,0x3f0],[0x3a0,0x3c0,0x3d6],[0x3a1,0x3c1,0x3f1],[0x3a6,0x3c6,0x3d5],[0x3a9,0x3c9,0x2126],[0x1e60,0x1e61,0x1e9b]];
	for(const set of sets)if(set.includes(c))for(const x of set)if(x!==c)out.add(x);
	return [...out];
}
const isAsciiWord=(c: number)=>(c>=48&&c<=57)||(c>=65&&c<=90)||(c>=97&&c<=122)||c===95;
const isAsciiSpace=(c: number)=>c===32||(c>=9&&c<=13);
const isHSpace=(c: number)=>c===9||c===32||c===0xa0||c===0x1680||c===0x180e||(c>=0x2000&&c<=0x200a)||c===0x202f||c===0x205f||c===0x3000;
const isVSpace=(c: number)=>(c>=10&&c<=13)||c===0x85||c===0x2028||c===0x2029;
// pcre2_chartables.c default (C locale) classes: ASCII only
const posix: Record<string,Pred>={
	alnum:c=>c<128&&/[A-Za-z0-9]/.test(String.fromCharCode(c)),alpha:c=>c<128&&/[A-Za-z]/.test(String.fromCharCode(c)),
	ascii:c=>c<128,blank:c=>c===32||c===9,cntrl:c=>c<32||c===127,digit:c=>c>=48&&c<=57,
	graph:c=>c>32&&c<127,lower:c=>c>=97&&c<=122,print:c=>c>=32&&c<127,
	punct:c=>c>32&&c<127&&!/[A-Za-z0-9]/.test(String.fromCharCode(c)),space:isAsciiSpace,upper:c=>c>=65&&c<=90,
	word:isAsciiWord,xdigit:c=>c<128&&/[0-9A-Fa-f]/.test(String.fromCharCode(c)),
};
function unicodeProperty(name: string,offset: number): Pred {
	const n=name.replace(/[ _-]/g,'');
	if(/^any$/i.test(n))return ()=>true;
	if(n==='L&'||/^lc$/i.test(n))return c=>/\p{Lu}|\p{Ll}|\p{Lt}/u.test(String.fromCodePoint(c));
	if(/^xan$/i.test(n))return c=>/\p{L}|\p{N}/u.test(String.fromCodePoint(c));
	if(/^x(sp|ps)$/i.test(n))return c=>/\p{Z}|[\t\n\v\f\r]/u.test(String.fromCodePoint(c));
	if(/^xwd$/i.test(n))return c=>/\p{L}|\p{N}|_/u.test(String.fromCodePoint(c));
	if(/^xuc$/i.test(n))return c=>c===0x24||c===0x40||c===0x60||(c>=0xa0&&c<=0xd7ff)||(c>=0xe000);
	for(const form of [n,'Script='+n,'Script_Extensions='+n]){
		try{const re=new RegExp('^\\p{'+form+'}$','u');return c=>re.test(String.fromCodePoint(c));}catch{}
	}
	throw new Pcre2Error('unknown property name after \\P or \\p',offset);
}

type Options={ci:boolean;ml:boolean;dotall:boolean;ext:boolean;extMore:boolean;ungreedy:boolean;noAutoCapture:boolean;endonly:boolean};
class Parser {
	i=0;
	groupCount=0;
	readonly names=new Map<string,number[]>();
	readonly calls: {t:'call'|'backref'|'cond';node:{index:number;name?:string};offset?:number}[]=[];
	constructor(readonly p: number[],readonly flags: number){}
	err(msg: string): never {throw new Pcre2Error(msg,this.i);}
	peek(o=0){return this.p[this.i+o];}
	eat(c: string): boolean {if(this.p[this.i]===c.codePointAt(0)){this.i++;return true;}return false;}
	at(s: string): boolean {for(let k=0;k<s.length;k++)if(this.p[this.i+k]!==s.charCodeAt(k))return false;return true;}
	skipExtended(o: Options): void {
		if(!o.ext)return;
		for(;;){
			const c=this.peek();
			if(c===undefined)return;
			if(c===32||(c>=9&&c<=13)||c===0x85||c===0x200e||c===0x200f||c===0x2028||c===0x2029){this.i++;continue;}
			if(c===35){while(this.i<this.p.length&&this.p[this.i]!==10)this.i++;continue;}
			return;
		}
	}
	parseAlternation(o: Options): Node[] {
		const alts: Node[]=[];
		for(;;){
			alts.push(this.parseSequence(o));
			if(this.eat('|'))continue;
			return alts;
		}
	}
	// o is mutable within a sequence: (?i) applies to the rest of the group
	parseSequence(o: Options): Node {
		const items: Node[]=[];
		for(;;){
			this.skipExtended(o);
			const c=this.peek();
			if(c===undefined||c===0x7c||c===0x29)break;
			let atom=this.parseAtom(o,items);
			if(atom===null)continue;
			if(atom.t==='seq'&&this.quoted.has(atom)){
				if(atom.items.length===0)continue;
				items.push(...atom.items.slice(0,-1));
				atom=atom.items[atom.items.length-1];
			}
			this.skipExtended(o);
			atom=this.parseQuantifier(atom,o);
			items.push(atom);
		}
		return {t:'seq',items};
	}
	parseQuantifier(atom: Node,o: Options): Node {
		for(;;){
			const c=this.peek();
			let min: number,max: number;
			if(c===0x2a){min=0;max=Infinity;this.i++;}
			else if(c===0x2b){min=1;max=Infinity;this.i++;}
			else if(c===0x3f){min=0;max=1;this.i++;}
			else if(c===0x7b){
				const m=/^\{(\d*)(,(\d*))?\}/.exec(String.fromCodePoint(...this.p.slice(this.i,this.i+20)));
				if(!m||(m[1]===''&&(m[2]===undefined||m[3]==='')))return atom;
				min=m[1]===''?0:Number(m[1]);max=m[2]===undefined?min:m[3]===''?Infinity:Number(m[3]);
				if(min>65535||max!==Infinity&&max>65535)this.err('number too big in {} quantifier');
				if(max<min){this.i+=m[0].length-1;this.err('numbers out of order in {} quantifier');}
				this.i+=m[0].length;
			}else return atom;
			if(atom.t==='assert'||atom.t==='keep')this.err('quantifier does not follow a repeatable item');
			let mode: 'greedy'|'lazy'|'poss'=o.ungreedy?'lazy':'greedy';
			if(this.eat('+'))mode='poss';else if(this.eat('?'))mode=o.ungreedy?'greedy':'lazy';
			atom={t:'rep',body:atom,min,max,mode};
			this.skipExtended(o);
		}
	}
	parseAtom(o: Options,items: Node[]): Node|null {
		const c=this.p[this.i++];
		switch(c){
			case 0x5e:return {t:'assert',k:'bol',ml:o.ml,endonly:o.endonly};
			case 0x24:return {t:'assert',k:'eol',ml:o.ml,endonly:o.endonly};
			case 0x2e:{const dotall=o.dotall;return {t:'set',set:{test:dotall?()=>true:x=>x!==10,asciiOnly:false}};}
			case 0x5b:return {t:'set',set:this.parseClass(o)};
			case 0x28:return this.parseGroup(o,items);
			case 0x5c:return this.parseEscape(o,false) as Node;
			case 0x2a:case 0x2b:case 0x3f:this.i--;this.err('quantifier does not follow a repeatable item');
			default:return this.literal(c,o);
		}
	}
	literal(c: number,o: Options): Node {return {t:'char',c,ci:o.ci&&otherCases(c).length>0};}
	parseGroupName(close: number): string {
		const start=this.i;
		let s='';
		while(this.i<this.p.length&&this.p[this.i]!==close){s+=String.fromCodePoint(this.p[this.i++]);}
		if(!this.eat(String.fromCodePoint(close)))this.err('syntax error in subpattern name (missing terminator?)');
		if(!/^[A-Za-z_]\w*$/.test(s)){this.i=start;this.err('subpattern name expected');}
		return s;
	}
	parseOptions(o: Options): Options|undefined {
		// (?imsx-imsx) or (?^...)
		const n={...o};
		let on=true;
		if(this.eat('^')){n.ci=n.ml=n.dotall=n.ext=n.extMore=n.ungreedy=n.noAutoCapture=false;}
		for(;;){
			const c=String.fromCodePoint(this.peek()??0);
			if(c==='-'){on=false;this.i++;continue;}
			if('imnsxUJ'.includes(c)){
				this.i++;
				if(c==='i')n.ci=on;else if(c==='m')n.ml=on;else if(c==='s')n.dotall=on;else if(c==='n')n.noAutoCapture=on;else if(c==='U')n.ungreedy=on;
				else if(c==='x'){if(this.eat('x')){n.extMore=on;}n.ext=on;}
				continue;
			}
			return n;
		}
	}
	parseGroup(o: Options,items: Node[]): Node|null {
		const start=this.i-1;
		if(this.eat('*')){
			let verb='';
			while(this.i<this.p.length&&this.p[this.i]!==0x29)verb+=String.fromCodePoint(this.p[this.i++]);
			this.eat(')');
			if(verb==='F'||verb==='FAIL')return {t:'fail'};
			if(verb==='ACCEPT')return {t:'accept'};
			this.i=start;this.err('(*VERB) not recognized or malformed');
		}
		let kind: 'cap'|'non'|'atomic'|'la'|'nla'|'lb'|'nlb'='cap',name: string|undefined,inner={...o};
		if(this.eat('?')){
			if(this.eat('#')){while(this.i<this.p.length&&this.p[this.i]!==0x29)this.i++;this.eat(')');return null;}
			if(this.eat(':'))kind='non';
			else if(this.eat('>'))kind='atomic';
			else if(this.eat('='))kind='la';
			else if(this.eat('!'))kind='nla';
			else if(this.at('<=')){this.i+=2;kind='lb';}
			else if(this.at('<!')){this.i+=2;kind='nlb';}
			else if(this.eat('|'))kind='non';
			else if(this.at('P<')){this.i+=2;name=this.parseGroupName(0x3e);}
			else if(this.eat('<'))name=this.parseGroupName(0x3e);
			else if(this.eat('\''))name=this.parseGroupName(0x27);
			else if(this.at('P=')){this.i+=2;const nm=this.parseGroupName(0x29);const node={t:'backref' as const,index:-1,name:nm,ci:o.ci};this.calls.push({t:'backref',node});return node;}
			else if(this.at('P>')){this.i+=2;const nm=this.parseGroupName(0x29);const node={t:'call' as const,index:-1,name:nm};this.calls.push({t:'call',node});return node;}
			else if(this.eat('&')){const nm=this.parseGroupName(0x29);const node={t:'call' as const,index:-1,name:nm};this.calls.push({t:'call',node});return node;}
			else if(this.eat('R')){if(!this.eat(')'))this.err('(?R (recursive pattern call) must be followed by )');return {t:'call',index:0};}
			else if(/[-+0-9]/.test(String.fromCodePoint(this.peek()??0))&&/^[-+]?\d+\)/.test(String.fromCodePoint(...this.p.slice(this.i,this.i+8)))){
				const m=/^([-+]?)(\d+)\)/.exec(String.fromCodePoint(...this.p.slice(this.i,this.i+8)))!;
				this.i+=m[0].length;
				let n=Number(m[2]);
				if(m[1]==='+')n=this.groupCount+n;else if(m[1]==='-')n=this.groupCount-n+1;
				const node={t:'call' as const,index:n};this.calls.push({t:'call',node});return node;
			}
			else if(this.eat('(')){return this.parseConditional(o);}
			else{
				const n=this.parseOptions(o);
				if(this.eat(')')){Object.assign(o,n);return null;}
				if(this.eat(':')){kind='non';inner=n!;}
				else this.err('unrecognized character after (? or (?-');
			}
		}else if(o.noAutoCapture)kind='non';
		let index=0;
		if(kind==='cap'){
			index=++this.groupCount;
			if(name!==undefined){
				const list=this.names.get(name)??[];
				if(list.length&&!(this.flags&PCRE2_DUPNAMES))this.err('two named subpatterns have the same name (PCRE2_DUPNAMES not set)');
				list.push(index);this.names.set(name,list);
			}
		}
		const alts=this.parseAlternation({...inner});
		if(!this.eat(')'))this.err('missing closing parenthesis');
		const g: Node={t:'group',kind,index,alts};
		if(kind==='cap')this.groups[index]=g;
		return g;
	}
	readonly groups: Node[]=[];
	parseConditional(o: Options): Node {
		const condOffset=this.i-1;
		let cond: {k:'group';index:number;name?:string}|{k:'define'}|{k:'assert';node:Node}|{k:'recursion';index:number};
		const rest=String.fromCodePoint(...this.p.slice(this.i,this.i+40));
		let m: RegExpExecArray|null;
		if((m=/^([-+]?)(\d+)\)/.exec(rest))){
			this.i+=m[0].length;let n=Number(m[2]);
			if(m[1]==='+')n=this.groupCount+n;else if(m[1]==='-')n=this.groupCount-n+1;
			cond={k:'group',index:n};this.calls.push({t:'cond',node:cond,offset:condOffset});
		}else if((m=/^<([A-Za-z_]\w*)>\)/.exec(rest))||(m=/^'([A-Za-z_]\w*)'\)/.exec(rest))){
			this.i+=m[0].length;cond={k:'group',index:-1,name:m[1]};this.calls.push({t:'cond',node:cond,offset:condOffset});
		}else if((m=/^DEFINE\)/.exec(rest))){this.i+=m[0].length;cond={k:'define'};}
		else if((m=/^R(\d*)\)/.exec(rest))){this.i+=m[0].length;cond={k:'recursion',index:m[1]===''?-1:Number(m[1])};}
		else if((m=/^([A-Za-z_]\w*)\)/.exec(rest))){this.i+=m[0].length;cond={k:'group',index:-1,name:m[1]};this.calls.push({t:'cond',node:cond,offset:condOffset});}
		else if(this.at('?=')||this.at('?!')||this.at('?<=')||this.at('?<!')){
			this.i--;
			const node=this.parseAtom(o,[])!;
			cond={k:'assert',node};
		}else this.err('malformed number or name after (?(');
		const alts=this.parseAlternation({...o});
		if(!this.eat(')'))this.err('missing closing parenthesis');
		if(cond.k==='define'){if(alts.length>1)this.err('DEFINE subpattern contains more than one branch');}
		else if(alts.length>2)this.err('conditional subpattern contains more than two branches');
		return {t:'cond',cond,yes:alts[0],no:alts[1]??{t:'seq',items:[]}};
	}
	hexEscape(): number {
		const rest=String.fromCodePoint(...this.p.slice(this.i,this.i+12));
		let m: RegExpExecArray|null;
		if(this.flags&PCRE2_ALT_BSUX){
			if((m=/^[0-9A-Fa-f]{2}/.exec(rest))){this.i+=2;return parseInt(m[0],16);}
			return 0x78;
		}
		if((m=/^\{\s*([0-9A-Fa-f]+)\s*\}/.exec(rest))){this.i+=m[0].length;return parseInt(m[1],16);}
		if((m=/^[0-9A-Fa-f]{1,2}/.exec(rest))){this.i+=m[0].length;return parseInt(m[0],16);}
		return 0;
	}
	// returns a Node outside classes; inside classes a code point or a CharSet
	parseEscape(o: Options,inClass: boolean): Node|number|CharSet {
		const c=this.p[this.i++];
		if(c===undefined)this.err('\\ at end of pattern');
		const ch=String.fromCodePoint(c);
		const set=(test: Pred,asciiOnly: boolean): CharSet=>({test,asciiOnly});
		const wrap=(s: CharSet): Node|CharSet=>inClass?s:{t:'set',set:s};
		const lit=(x: number): Node|number=>inClass?x:this.literal(x,o);
		switch(ch){
			case 'd':return wrap(set(x=>x>=48&&x<=57,true));
			case 'D':return wrap(set(x=>!(x>=48&&x<=57),false));
			case 'w':return wrap(set(isAsciiWord,true));
			case 'W':return wrap(set(x=>!isAsciiWord(x),false));
			case 's':return wrap(set(isAsciiSpace,true));
			case 'S':return wrap(set(x=>!isAsciiSpace(x),false));
			case 'h':return wrap(set(isHSpace,false));
			case 'H':return wrap(set(x=>!isHSpace(x),false));
			case 'v':return wrap(set(isVSpace,false));
			case 'V':return wrap(set(x=>!isVSpace(x),false));
			case 'N':if(inClass)this.err('escape sequence is invalid in character class');return {t:'set',set:set(x=>x!==10,false)};
			case 'p':case 'P':{
				let name: string;
				if(this.eat('{')){name='';while(this.i<this.p.length&&this.p[this.i]!==0x7d)name+=String.fromCodePoint(this.p[this.i++]);if(!this.eat('}'))this.err('malformed \\P or \\p sequence');}
				else name=String.fromCodePoint(this.p[this.i++]??0);
				let neg=ch==='P';
				if(name.startsWith('^')){neg=!neg;name=name.slice(1);}
				const pr=unicodeProperty(name,this.i);
				return wrap(set(neg?x=>!pr(x):pr,false));
			}
			case 'a':return lit(7);case 'e':return lit(27);case 'f':return lit(12);case 'n':return lit(10);case 'r':return lit(13);case 't':return lit(9);
			case 'x':return lit(this.hexEscape());
			case 'u':{
				if(this.flags&PCRE2_ALT_BSUX){
					const m=/^[0-9A-Fa-f]{4}/.exec(String.fromCodePoint(...this.p.slice(this.i,this.i+4)));
					if(m){this.i+=4;return lit(parseInt(m[0],16));}
					return lit(0x75);
				}
				this.err('PCRE2 does not support \\F, \\L, \\l, \\N{name}, \\U, or \\u');
			}
			case 'U':if(this.flags&PCRE2_ALT_BSUX)return lit(0x55);this.err('PCRE2 does not support \\F, \\L, \\l, \\N{name}, \\U, or \\u');
			case 'o':{
				if(!this.eat('{'))this.err('missing opening brace after \\o');
				let s='';while(this.i<this.p.length&&this.p[this.i]!==0x7d)s+=String.fromCodePoint(this.p[this.i++]);
				if(!this.eat('}')||!/^[0-7]+$/.test(s))this.err('non-octal character in \\o{} (closing brace missing?)');
				return lit(parseInt(s,8));
			}
			case 'c':{
				const x=this.p[this.i++];
				if(x===undefined||x>127)this.err('\\c must be followed by a printable ASCII character');
				return lit((String.fromCodePoint(x).toUpperCase().codePointAt(0)!)^0x40);
			}
			case 'Q':{
				const out: number[]=[];
				while(this.i<this.p.length&&!(this.p[this.i]===0x5c&&this.p[this.i+1]===0x45))out.push(this.p[this.i++]);
				if(this.i<this.p.length)this.i+=2;
				if(inClass){this.pendingLiterals=out;return -1;}
				// a quantifier after \E applies to the last quoted character only
				const seq={t:'seq' as const,items:out.map(x=>this.literal(x,o))};
				this.quoted.add(seq);
				return seq;
			}
			case 'E':return inClass?-1:{t:'seq',items:[]};
		}
		if(inClass){
			if(ch==='b')return 8;
			if(/[0-7]/.test(ch)){let s=ch;while(s.length<3&&/[0-7]/.test(String.fromCodePoint(this.peek()??0)))s+=String.fromCodePoint(this.p[this.i++]);return parseInt(s,8);}
			if(/[A-Za-z0-9]/.test(ch))this.err('escape sequence is invalid in character class');
			return c;
		}
		switch(ch){
			case 'b':return {t:'assert',k:'b',ml:o.ml,endonly:o.endonly};
			case 'B':return {t:'assert',k:'B',ml:o.ml,endonly:o.endonly};
			case 'A':return {t:'assert',k:'A',ml:o.ml,endonly:o.endonly};
			case 'z':return {t:'assert',k:'z',ml:o.ml,endonly:o.endonly};
			case 'Z':return {t:'assert',k:'Z',ml:o.ml,endonly:o.endonly};
			case 'G':return {t:'assert',k:'G',ml:o.ml,endonly:o.endonly};
			case 'K':return {t:'keep'};
			case 'R':return {t:'group',kind:'atomic',index:0,alts:[{t:'seq',items:[{t:'char',c:13,ci:false},{t:'char',c:10,ci:false}]},{t:'set',set:set(isVSpace,false)}]};
			case 'X':return {t:'seq',items:[{t:'set',set:set(()=>true,false)},{t:'rep',body:{t:'set',set:set(x=>/\p{M}/u.test(String.fromCodePoint(x)),false)},min:0,max:Infinity,mode:'poss'}]};
			// parse_regex ERR83 comes first: Regex::compile always sets
			// PCRE2_NEVER_BACKSLASH_C, so ERR36 only fires without it
			case 'C':
				if(this.flags&PCRE2_NEVER_BACKSLASH_C)this.err('using \\C is disabled by the application');
				this.err('\\C is not allowed in a lookbehind assertion in UTF-8 mode');
			case 'g':case 'k':{
				const rest=String.fromCodePoint(...this.p.slice(this.i,this.i+40));
				let m: RegExpExecArray|null;
				if(ch==='g'&&(m=/^(\{(-?\d+)\}|(-?\d+))/.exec(rest))){
					this.i+=m[0].length;let n=Number(m[2]??m[3]);if(n<0)n=this.groupCount+n+1;
					if(n<=0)this.err('a relative value of zero is not allowed');
					const node={t:'backref' as const,index:n,ci:o.ci};this.calls.push({t:'backref',node});return node;
				}
				if(ch==='g'&&(m=/^(<(-?\d+|[+]\d+)>|'(-?\d+|[+]\d+)')/.exec(rest))){
					this.i+=m[0].length;const v=m[2]??m[3];let n=Number(v);
					if(v.startsWith('+'))n=this.groupCount+n;else if(n<0)n=this.groupCount+n+1;
					const node={t:'call' as const,index:n};this.calls.push({t:'call',node});return node;
				}
				if((m=/^(\{([A-Za-z_]\w*)\}|<([A-Za-z_]\w*)>|'([A-Za-z_]\w*)')/.exec(rest))){
					const nameOffset=this.i+1;
					this.i+=m[0].length;const name=m[2]??m[3]??m[4];
					if(ch==='g'&&m[0][0]!=='{'){const node={t:'call' as const,index:-1,name};this.calls.push({t:'call',node});return node;}
					const node={t:'backref' as const,index:-1,name,ci:o.ci};this.calls.push({t:'backref',node,offset:nameOffset});return node;
				}
				this.err(ch==='g'?'\\g is not followed by a braced, angle-bracketed, or quoted name/number or by a plain number':'\\k is not followed by a braced, angle-bracketed, or quoted name');
			}
		}
		if(/[1-9]/.test(ch)){
			let s=ch;while(/\d/.test(String.fromCodePoint(this.peek()??0)))s+=String.fromCodePoint(this.p[this.i++]);
			const n=Number(s);
			if(n<10||n<=this.groupCount){const node={t:'backref' as const,index:n,ci:o.ci};this.calls.push({t:'backref',node});return node;}
			this.i-=s.length-1;
			if(/^[0-7]/.test(s)){let oct=ch;while(oct.length<3&&/[0-7]/.test(String.fromCodePoint(this.peek()??0)))oct+=String.fromCodePoint(this.p[this.i++]);return lit(parseInt(oct,8));}
			const node={t:'backref' as const,index:n,ci:o.ci};this.calls.push({t:'backref',node});return node;
		}
		if(ch==='0'){let s='';while(s.length<2&&/[0-7]/.test(String.fromCodePoint(this.peek()??0)))s+=String.fromCodePoint(this.p[this.i++]);return lit(parseInt(s||'0',8));}
		if(/[A-Za-z]/.test(ch)){this.i--;this.err('unrecognized character follows \\');}
		return lit(c);
	}
	pendingLiterals: number[]=[];
	readonly quoted=new Set<Node>();
	parseClass(o: Options): CharSet {
		let neg=false;
		if(this.eat('^'))neg=true;
		const items: CharSet[]=[];
		const singles: number[]=[];
		let first=true;
		const addRange=(a: number,b: number)=>items.push({test:x=>x>=a&&x<=b,asciiOnly:b<128});
		for(;;){
			const c=this.peek();
			if(c===undefined)this.err('missing terminating ] for character class');
			if(c===0x5d&&(!first||(this.flags&PCRE2_ALLOW_EMPTY_CLASS))){this.i++;break;}
			first=false;
			if(o.extMore&&(c===32||c===9)){this.i++;continue;}
			if(c===0x5b&&this.peek(1)===0x3a){
				const m=/^\[:(\^?)([a-z]+):\]/.exec(String.fromCodePoint(...this.p.slice(this.i,this.i+12)));
				if(m){
					const pr=posix[m[2]];
					if(!pr)this.err('unknown POSIX class name');
					this.i+=m[0].length;
					items.push(m[1]?{test:x=>!pr(x),asciiOnly:false}:{test:pr,asciiOnly:true});
					continue;
				}
			}
			let lo: number;
			this.i++;
			if(c===0x5c){
				const e=this.parseEscape(o,true);
				if(typeof e!=='number'){items.push(e as CharSet);continue;}
				if(e===-1){singles.push(...this.pendingLiterals);this.pendingLiterals=[];continue;}
				lo=e;
			}else lo=c;
			if(this.peek()===0x2d&&this.peek(1)!==0x5d&&this.peek(1)!==undefined){
				const save=this.i;this.i++;
				let hi: number;
				const d=this.p[this.i++];
				if(d===0x5c){
					const e=this.parseEscape(o,true);
					if(typeof e!=='number'||e<0){this.i=save;singles.push(lo);continue;}
					hi=e;
				}else if(d===0x5b&&this.peek()===0x3a){this.i=save;singles.push(lo);continue;}
				else hi=d;
				if(hi<lo){this.i--;this.err('range out of order in character class');}
				addRange(lo,hi);continue;
			}
			singles.push(lo);
		}
		if(singles.length){const s=new Set(singles);items.push({test:x=>s.has(x),asciiOnly:singles.every(x=>x<128)});}
		const ci=o.ci;
		const base=(x: number)=>items.some(it=>it.test(x));
		const inSet=ci?(x: number)=>base(x)||otherCases(x).some(base):base;
		return {test:neg?x=>!inSet(x):inSet,asciiOnly:!neg&&items.every(it=>it.asciiOnly)&&!ci};
	}
}

export type Pcre2Code={pattern:string;options:number;root:Node;groupCount:number;names:Map<string,number[]>;groups:Node[]};

function lengthRange(n: Node,groups: Node[],seen=new Set<Node>()): [number,number] {
	switch(n.t){
		case 'char':case 'set':return [1,1];
		case 'seq':{let a=0,b=0;for(const i of n.items){const [x,y]=lengthRange(i,groups,seen);a+=x;b+=y;}return [a,b];}
		case 'group':{
			if(n.kind==='la'||n.kind==='nla'||n.kind==='lb'||n.kind==='nlb')return [0,0];
			let a=Infinity,b=0;for(const alt of n.alts){const [x,y]=lengthRange(alt,groups,seen);a=Math.min(a,x);b=Math.max(b,y);}return [a===Infinity?0:a,b];
		}
		case 'rep':{const [x,y]=lengthRange(n.body,groups,seen);return [x*n.min,n.max===Infinity?(y===0?0:Infinity):y*n.max];}
		case 'cond':{const [a,b]=lengthRange(n.yes,groups,seen),[c,d]=lengthRange(n.no,groups,seen);return [Math.min(a,c),Math.max(b,d)];}
		case 'call':{const g=groups[n.index];if(!g||seen.has(g))return [0,Infinity];seen.add(g);const r=lengthRange(g,groups,seen);seen.delete(g);return r;}
		case 'backref':return [0,Infinity];
		default:return [0,0];
	}
}
// pcre2_compile_8
export function pcre2Compile(pattern: string,options: number): Pcre2Code {
	const p=Array.from(pattern,c=>c.codePointAt(0)!);
	const parser=new Parser(p,options);
	const o: Options={ci:Boolean(options&PCRE2_CASELESS),ml:Boolean(options&PCRE2_MULTILINE),dotall:Boolean(options&PCRE2_DOTALL),
		ext:Boolean(options&(PCRE2_EXTENDED|PCRE2_EXTENDED_MORE)),extMore:Boolean(options&PCRE2_EXTENDED_MORE),
		ungreedy:Boolean(options&PCRE2_UNGREEDY),noAutoCapture:Boolean(options&PCRE2_NO_AUTO_CAPTURE),endonly:Boolean(options&PCRE2_DOLLAR_ENDONLY)};
	let root: Node;
	if(options&PCRE2_LITERAL)root={t:'seq',items:p.map(c=>parser.literal(c,o))};
	else{
		const alts=parser.parseAlternation(o);
		if(parser.i<p.length)parser.err('unmatched closing parenthesis');
		root={t:'group',kind:'non',index:0,alts};
	}
	for(const {node,offset} of parser.calls){
		if(node.name!==undefined){
			const list=parser.names.get(node.name);
			if(!list)throw new Pcre2Error('reference to non-existent subpattern',offset??0);
			node.index=list[0];
		}else if(node.index>parser.groupCount)throw new Pcre2Error('reference to non-existent subpattern',offset??0);
	}
	parser.groups[0]=root;
	const visit=(n: Node)=>{
		switch(n.t){
			case 'seq':n.items.forEach(visit);break;
			case 'group':
				if(n.kind==='lb'||n.kind==='nlb'){
					let a=Infinity,b=0;
					for(const alt of n.alts){const [x,y]=lengthRange(alt,parser.groups);a=Math.min(a,x);b=Math.max(b,y);}
					if(b===Infinity||b>255)throw new Pcre2Error('length of lookbehind assertion is not limited',0);
					n.minLen=a;n.maxLen=b;
				}
				n.alts.forEach(visit);break;
			case 'rep':visit(n.body);break;
			case 'cond':if(n.cond.k==='assert')visit(n.cond.node);visit(n.yes);visit(n.no);break;
		}
	};
	visit(root);
	return {pattern,options,root,groupCount:parser.groupCount,names:parser.names,groups:parser.groups};
}

class LimitError extends Error {constructor(readonly rc: number){super('limit');}}
type K=(i: number)=>boolean;
export type MatchLimits={offsetLimit?:number;matchLimit?:number;depthLimit?:number};
export type MatchResult={rc:number;ovector:number[]};

const single=(n: Node): Pred|undefined=>{
	if(n.t==='char'){
		if(!n.ci)return x=>x===n.c;
		const cs=new Set([n.c,...otherCases(n.c)]);return x=>cs.has(x);
	}
	if(n.t==='set')return n.set.test;
};
const asciiOnlyOf=(n: Node): boolean=>n.t==='char'?n.c<128&&!(n.ci&&otherCases(n.c).some(x=>x>=128)):n.t==='set'?n.set.asciiOnly:false;
// pcre2_auto_possess.c compare_opcodes, for the cases modelled here: the
// item after a single-character repeat is a single character, or a group
// whose every branch starts with a single character
type First={pr:Pred;ascii:boolean};
function firstItems(n: Node): First[]|undefined {
	const pr=single(n);
	if(pr)return [{pr,ascii:asciiOnlyOf(n)}];
	if(n.t==='seq')return n.items.length?firstItems(n.items[0]):undefined;
	if(n.t==='group'&&(n.kind==='non'||n.kind==='cap'||n.kind==='atomic')){
		const out: First[]=[];
		for(const alt of n.alts){const f=firstItems(alt);if(!f)return;out.push(...f);}
		return out;
	}
	if(n.t==='rep'&&n.min>0)return firstItems(n.body);
}
function disjoint(a: Node,b: Node): boolean {
	const pa=single(a),fb=firstItems(b);
	if(!pa||!fb)return false;
	const aAscii=asciiOnlyOf(a);
	for(const f of fb){
		if(!aAscii&&!f.ascii)return false;
		for(let c=0;c<128;c++)if(pa(c)&&f.pr(c))return false;
	}
	return true;
}

// pcre2_compile's required code unit: a literal every match contains, so a
// subject without it fails before any matching (and before any limit)
function reqChar(n: Node): {c:number;ci:boolean}|undefined {
	switch(n.t){
		case 'char':return {c:n.c,ci:n.ci};
		case 'seq':for(let i=n.items.length-1;i>=0;i--){const r=reqChar(n.items[i]);if(r)return r;}return;
		case 'rep':return n.min>=1?reqChar(n.body):undefined;
		case 'group':{
			if(n.kind!=='cap'&&n.kind!=='non'&&n.kind!=='atomic')return;
			let r: {c:number;ci:boolean}|undefined;
			for(const alt of n.alts){const x=reqChar(alt);if(!x||(r&&(r.c!==x.c||r.ci!==x.ci)))return;r=x;}
			return r;
		}
	}
}
const REQ_CU_MAX=5000;

// pcre2_match_8 over code points
type Matcher=(subject: readonly number[],length: number,startOffset: number,options: number,limits: MatchLimits)=>MatchResult;
const matchers=new WeakMap<Pcre2Code,Matcher>();
export function pcre2Match(regex: VteRegex|Pcre2Code,subject: readonly number[],length: number,startOffset: number,options: number,limits: MatchLimits={}): MatchResult {
	const code='code' in regex?regex.code:regex;
	let f=matchers.get(code);
	if(!f){f=makeMatcher(code);matchers.set(code,f);}
	return f(subject,length,startOffset,options,limits);
}
// the matching closures are built once per compiled pattern; the per-call
// state lives in these variables, which each call resets
function makeMatcher(code: Pcre2Code): Matcher {
	let s: readonly number[]=[],end=0;
	const ncap=code.groupCount+1;
	const caps=new Array<number>(ncap*2).fill(-1);
	let matchLimit=0,depthLimit=0;
	let calls=0,depth=0,matchStart=0,keepStart=-1,startOff=0;
	const recursionStack: number[]=[];
	const frame=(f: ()=>boolean): boolean=>{
		if(calls++>=matchLimit)throw new LimitError(PCRE2_ERROR_MATCHLIMIT);
		if(depth>=depthLimit)throw new LimitError(PCRE2_ERROR_DEPTHLIMIT);
		depth++;
		try{return f();}finally{depth--;}
	};
	// after an atomic group or assertion completes, pcre2_match continues in
	// the frame after the group's own (Fback_frame), one level deeper
	const deep=(f: ()=>boolean): boolean=>{
		if(depth>=depthLimit)throw new LimitError(PCRE2_ERROR_DEPTHLIMIT);
		depth++;
		try{return f();}finally{depth--;}
	};
	// PCRE2_PARTIAL_SOFT: the first start position whose match ran into the
	// end of the subject after inspecting at least one character
	let partialWanted=false;
	let partialStart=-1;
	const hitEnd=(i: number)=>{if(partialWanted&&partialStart<0&&i>matchStart)partialStart=matchStart;};
	let notbol=false,noteol=false;
	const wordAt=(i: number)=>i>=0&&i<end&&isAsciiWord(s[i]);
	const compiled=new Map<Node,(i: number,k: K)=>boolean>();
	const canMatchEmpty=(n: Node)=>lengthRange(n,code.groups)[0]===0;
	const m=(n: Node,next?: Node): (i: number,k: K)=>boolean=>{
		const key=n;
		const cached=compiled.get(key);
		if(cached&&next===undefined)return cached;
		const f=build(n,next);
		if(next===undefined)compiled.set(key,f);
		return f;
	};
	const seqOf=(items: Node[],tail?: Node): (i: number,k: K)=>boolean=>{
		if(items.length===0)return (i,k)=>k(i);
		const fs=items.map((it,idx)=>m(it,idx+1<items.length?items[idx+1]:tail));
		const run=(idx: number,i: number,k: K): boolean=>idx===fs.length?k(i):fs[idx](i,j=>run(idx+1,j,k));
		return (i,k)=>run(0,i,k);
	};
	const groupBody=(g: Extract<Node,{t:'group'}>,frameAll: boolean): (i: number,k: K)=>boolean=>{
		const alts=g.alts.map(a=>m(a));
		return (i,k)=>{
			for(let a=0;a<alts.length;a++){
				const last=a===alts.length-1;
				if(frameAll||!last){if(frame(()=>alts[a](i,k)))return true;}
				else if(alts[a](i,k))return true;
			}
			return false;
		};
	};
	const build=(n: Node,next?: Node): (i: number,k: K)=>boolean=>{
		switch(n.t){
			case 'char':case 'set':{
				const pr=single(n)!;
				return (i,k)=>{
					if(i>=end){hitEnd(i);return false;}
					return pr(s[i])&&k(i+1);
				};
			}
			case 'seq':return seqOf(n.items,next);
			case 'keep':return (i,k)=>{const old=keepStart;keepStart=i;if(k(i))return true;keepStart=old;return false;};
			case 'fail':return ()=>false;
			case 'accept':return (i)=>acceptK(i);
			case 'assert':{
				switch(n.k){
					case 'bol':return n.ml?(i,k)=>((i===0&&!notbol)||(i>0&&s[i-1]===10&&i<end))&&k(i):(i,k)=>i===0&&!notbol&&k(i);
					case 'eol':return n.ml?(i,k)=>((i===end&&!noteol)||(i<end&&s[i]===10))&&k(i):
						(i,k)=>!noteol&&(i===end||(!n.endonly&&i===end-1&&s[i]===10))&&k(i);
					case 'A':return (i,k)=>i===0&&k(i);
					case 'z':return (i,k)=>i===end&&k(i);
					case 'Z':return (i,k)=>(i===end||(i===end-1&&s[i]===10))&&k(i);
					case 'G':return (i,k)=>i===startOff&&k(i);
					case 'b':return (i,k)=>wordAt(i-1)!==wordAt(i)&&k(i);
					case 'B':return (i,k)=>wordAt(i-1)===wordAt(i)&&k(i);
				}
				break;
			}
			case 'backref':return (i,k)=>{
				const so=caps[n.index*2],eo=caps[n.index*2+1];
				if(so<0||eo<0)return Boolean(code.options&PCRE2_MATCH_UNSET_BACKREF)&&k(i);
				const len=eo-so;
				if(i+len>end){hitEnd(end);return false;}
				for(let x=0;x<len;x++){
					const a=s[so+x],b=s[i+x];
					if(a!==b&&!(n.ci&&otherCases(a).includes(b)))return false;
				}
				return k(i+len);
			};
			case 'group':{
				const g=n;
				switch(g.kind){
					case 'cap':{
						const body=groupBody(g,true),idx=g.index;
						return (i,k)=>body(i,j=>{
							const os=caps[idx*2],oe=caps[idx*2+1];
							caps[idx*2]=i;caps[idx*2+1]=j;
							if(k(j))return true;
							caps[idx*2]=os;caps[idx*2+1]=oe;return false;
						});
					}
					case 'non':{
						// OP_SBRA when the group can match empty, else OP_BRA (the
						// top level always records a frame per branch)
						const body=groupBody(g,g===code.root||canMatchEmpty(g));
						return body;
					}
					case 'atomic':{
						const body=groupBody(g,true);
						return (i,k)=>{
							const saved=caps.slice();let endPos=-1;
							if(!body(i,j=>{endPos=j;return true;}))return false;
							if(deep(()=>k(endPos)))return true;
							for(let x=0;x<saved.length;x++)caps[x]=saved[x];
							return false;
						};
					}
					case 'la':case 'nla':{
						const body=groupBody(g,true),neg=g.kind==='nla';
						return (i,k)=>{
							const saved=caps.slice();
							const r=body(i,()=>true);
							if(neg){for(let x=0;x<saved.length;x++)caps[x]=saved[x];return !r&&k(i);}
							if(!r)return false;
							if(deep(()=>k(i)))return true;
							for(let x=0;x<saved.length;x++)caps[x]=saved[x];
							return false;
						};
					}
					case 'lb':case 'nlb':{
						const body=groupBody(g,true),neg=g.kind==='nlb',minLen=g.minLen!,maxLen=g.maxLen!;
						return (i,k)=>{
							const saved=caps.slice();
							let r=false;
							for(let len=maxLen;len>=minLen&&!r;len--){
								if(i-len<0)continue;
								r=body(i-len,j=>j===i);
							}
							if(neg){for(let x=0;x<saved.length;x++)caps[x]=saved[x];return !r&&k(i);}
							if(!r)return false;
							if(deep(()=>k(i)))return true;
							for(let x=0;x<saved.length;x++)caps[x]=saved[x];
							return false;
						};
					}
				}
				break;
			}
			case 'rep':{
				const {min,max,mode}=n,pr=single(n.body);
				if(pr){
					// auto-possessification: the following item cannot match what
					// the repeat matches, or nothing follows in the pattern
					const poss=mode==='poss'||(!(code.options&PCRE2_NO_AUTO_POSSESS)&&mode==='greedy'&&next!==undefined&&disjoint(n.body,next));
					if(poss||min===max)return (i,k)=>{
						let c=0;while(c<max&&i+c<end&&pr(s[i+c]))c++;
						if(c<max&&i+c>=end)hitEnd(i+c);
						if(c<min)return false;
						return k(i+c);
					};
					if(mode==='greedy')return (i,k)=>{
						let c=0;while(c<max&&i+c<end&&pr(s[i+c]))c++;
						if(c<max&&i+c>=end)hitEnd(i+c);
						if(c<min)return false;
						for(;c>min;c--)if(frame(()=>k(i+c)))return true;
						return k(i+min);
					};
					return (i,k)=>{
						let c=0;
						for(;c<min;c++)if(!(i+c<end&&pr(s[i+c])))return false;
						for(;;){
							if(frame(()=>k(i+c)))return true;
							if(c>=max||!(i+c<end&&pr(s[i+c])))return false;
							c++;
						}
					};
				}
				const body=m(n.body);
				if(mode==='poss'){
					return (i,k)=>{
						const saved=caps.slice();
						let pos=i,count=0;
						for(;count<max;count++){
							let e=-1;
							if(!frame(()=>body(pos,j=>{e=j;return true;})))break;
							if(e===pos){count=max;break;}
							pos=e;
						}
						if(count<min){for(let x=0;x<saved.length;x++)caps[x]=saved[x];return false;}
						if(k(pos))return true;
						for(let x=0;x<saved.length;x++)caps[x]=saved[x];
						return false;
					};
				}
				// BRAZERO/BRAMINZERO for optional copies, KETRMAX/KETRMIN for
				// unlimited repeats: each attempt of another iteration is a frame
				const iter=(count: number,i: number,k: K,lastStart: number): boolean=>{
					// an iteration that matched the empty string ends the repeat and
					// is kept, captures included (KETRMAX does not loop on empty)
					const more=(j: number)=>j===i?k(j):iter(count+1,j,k,i);
					if(count<min)return body(i,more);
					if(mode==='greedy'){
						if(count<max&&frame(()=>body(i,more)))return true;
						return k(i);
					}
					if(frame(()=>k(i)))return true;
					return count<max&&body(i,more);
				};
				return (i,k)=>iter(0,i,k,-1);
			}
			case 'call':{
				return (i,k)=>{
					const g=code.groups[n.index] as Extract<Node,{t:'group'}>;
					const body=compiledCall(n.index,g);
					const saved=caps.slice();
					recursionStack.push(n.index);
					const r=body(i,j=>{
						const inner=caps.slice();
						for(let x=0;x<saved.length;x++)caps[x]=saved[x];
						const top=recursionStack.pop()!;
						if(k(j))return true;
						recursionStack.push(top);
						for(let x=0;x<inner.length;x++)caps[x]=inner[x];
						return false;
					});
					if(!r){recursionStack.pop();for(let x=0;x<saved.length;x++)caps[x]=saved[x];}
					return r;
				};
			}
			case 'cond':{
				const yes=m(n.yes),no=m(n.no),c=n.cond;
				if(c.k==='define')return (i,k)=>no(i,k);
				if(c.k==='group'){
					const idxs=c.name!==undefined?code.names.get(c.name)??[]:[c.index];
					return (i,k)=>idxs.some(x=>caps[x*2+1]>=0)?yes(i,k):no(i,k);
				}
				if(c.k==='recursion')return (i,k)=>{
					const top=recursionStack[recursionStack.length-1];
					const inRec=c.index<0?recursionStack.length>0:top===c.index;
					return inRec?yes(i,k):no(i,k);
				};
				const as=m(c.node);
				return (i,k)=>{
					let t=false;
					as(i,()=>{t=true;return true;});
					return t?yes(i,k):no(i,k);
				};
			}
		}
		throw new Error('unreachable');
	};
	const callCache=new Map<number,(i: number,k: K)=>boolean>();
	const compiledCall=(index: number,g: Extract<Node,{t:'group'}>)=>{
		let f=callCache.get(index);
		if(!f){f=groupBody(g,true);callCache.set(index,f);}
		return f;
	};
	let acceptK: K=()=>false;
	const root=m(code.root);
	const minLength=lengthRange(code.root,code.groups)[0];
	const req=reqChar(code.root);
	const reqSet=req?new Set([req.c,...(req.ci?otherCases(req.c):[])]):undefined;
	return (subject,length,startOffset,options,limits)=>{
	s=subject;end=Math.min(length,subject.length);
	matchLimit=limits.matchLimit??10000000;depthLimit=limits.depthLimit??10000000;
	const offsetLimit=limits.offsetLimit??Infinity;
	startOff=startOffset;recursionStack.length=0;
	partialWanted=Boolean(options&(PCRE2_PARTIAL_SOFT|PCRE2_PARTIAL_HARD));partialStart=-1;
	notbol=Boolean(options&PCRE2_NOTBOL);noteol=Boolean(options&PCRE2_NOTEOL);
	const notempty=Boolean(options&PCRE2_NOTEMPTY),notemptyAtStart=Boolean(options&PCRE2_NOTEMPTY_ATSTART);
	const anchored=Boolean((options|code.options)&PCRE2_ANCHORED);
	let reqChecked=false;
	for(let start=startOffset;start<=end;start++){
		if(start>offsetLimit)break;
		if(end-start<minLength)break;
		if(req&&!reqChecked&&(end-start<REQ_CU_MAX||(!anchored&&end-start<REQ_CU_MAX*1000))){
			reqChecked=true;
			let found=false;
			for(let x=start;x<end;x++)if(reqSet!.has(s[x])){found=true;break;}
			if(!found)break;
		}
		caps.fill(-1);calls=0;depth=0;keepStart=-1;matchStart=start;
		let matchEnd=-1;
		const finalK: K=(j)=>{
			const so=keepStart>=0?keepStart:matchStart;
			if(j===so&&(notempty||(notemptyAtStart&&so===startOffset)))return false;
			matchEnd=j;return true;
		};
		acceptK=finalK;
		try{
			if(root(start,finalK)){
				const so=keepStart>=0?keepStart:matchStart;
				caps[0]=so;caps[1]=matchEnd;
				return {rc:ncap,ovector:caps.slice()};
			}
		}catch(e){
			if(e instanceof LimitError)return {rc:e.rc,ovector:[-1,-1]};
			if(e instanceof RangeError)return {rc:PCRE2_ERROR_DEPTHLIMIT,ovector:[-1,-1]};
			throw e;
		}
		if(anchored)break;
	}
	if(partialStart>=0)return {rc:PCRE2_ERROR_PARTIAL,ovector:[partialStart,end]};
	return {rc:PCRE2_ERROR_NOMATCH,ovector:[-1,-1]};
	};
}

// regex.cc Regex: a compiled pattern and its purpose
export type VteRegexPurpose='match'|'search';
export class VteRegex {
	readonly code: Pcre2Code;
	constructor(readonly purpose: VteRegexPurpose,readonly pattern: string,readonly flags: number){
		// Regex::compile adds PCRE2_UTF, NO_UTF_CHECK when UTF was asked for,
		// NEVER_BACKSLASH_C and USE_OFFSET_LIMIT
		try{
			this.code=pcre2Compile(pattern,flags|PCRE2_UTF|(flags&PCRE2_UTF?PCRE2_NO_UTF_CHECK:0)|PCRE2_NEVER_BACKSLASH_C|PCRE2_USE_OFFSET_LIMIT);
		}catch(e){
			if(!(e instanceof Pcre2Error))throw e;
			// g_prefix_error in Regex::compile, with PCRE2's byte offset
			const offset=new TextEncoder().encode(String.fromCodePoint(...Array.from(pattern,c=>c.codePointAt(0)!).slice(0,e.offset))).length;
			throw new Pcre2Error('Failed to compile pattern to regex at offset '+offset+':'+e.message,offset);
		}
	}
	// regex.cc has_compile_flags
	hasCompileFlags(flags: number): boolean {return (this.code.options&flags)===flags;}
	// Regex::jit: the wasm PCRE2 has no JIT, and check_pcre_config_jit()
	// false makes Regex::jit report success without compiling
	jit(_flags: number): {ok:boolean;error?:string} {return {ok:true};}
	jited(): boolean {return false;}
}
// vte_regex_new_for_match, vte_regex_new_for_search; a compile error throws
export function vteRegexNewForMatch(pattern: string,flags: number): VteRegex {return new VteRegex('match',pattern,flags);}
export function vteRegexNewForSearch(pattern: string,flags: number): VteRegex {return new VteRegex('search',pattern,flags);}
