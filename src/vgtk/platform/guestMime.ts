// shared-mime-info globs2, from the guest data directory, not the host.
// Implements weighted filename matching; ambiguous names and magic
// matching remain explicit gaps against xdgmime/g_content_type_guess.
interface Glob {weight:number;type:string;pattern:string;matcher:RegExp}
function compile(pattern:string,cs:boolean):RegExp {
	let out='^';
	for(let i=0;i<pattern.length;i++){
		const c=pattern[i];
		if(c==='*')out+='.*';
		else if(c==='?')out+='.';
		else if(c==='['){
			const end=pattern.indexOf(']',i+1);
			if(end>i+1){
				const body=pattern.slice(i+1,end);
				out+='['+(body.startsWith('!')?'^'+body.slice(1):body).replace(/\\/g,'\\\\')+']';i=end;
			}else out+='\\[';
		}else out+=c.replace(/[\\^$+.(){}|\[\]]/g,'\\$&');
	}
	return new RegExp(out+'$',cs?'u':'iu');
}
export class GuestMimeGlobs {
	private readonly globs:Glob[]=[];
	private readonly aliases:ReadonlyMap<string,string>;
	constructor(text:string,aliases:ReadonlyMap<string,string>=new Map()){
		this.aliases=aliases;
		for(const line of text.split(/\r?\n/)){
			if(!line||line.startsWith('#'))continue;
			const [weight,type,pattern,flags]=line.split(':');
			if(!pattern||!type?.includes('/')||!/^\d+$/.test(weight))continue;
			try{this.globs.push({weight:Number(weight),type,pattern,matcher:compile(pattern,flags?.split(',').includes('cs')??false)});}catch{}
		}
	}
	match(name:string):string|undefined{
		const matches=this.globs.filter(glob=>glob.matcher.test(name));
		if(!matches.length)return undefined;
		const literal=(g:Glob)=>!/[?*\[]/.test(g.pattern);
		matches.sort((a,b)=>Number(literal(b))-Number(literal(a))||b.weight-a.weight||b.pattern.length-a.pattern.length);
		const first=matches[0],types=new Set<string>();
		for(const glob of matches){
			if(literal(glob)!==literal(first)||glob.weight!==first.weight||glob.pattern.length!==first.pattern.length)break;
			types.add(this.aliases.get(glob.type)??glob.type);
		}
		return types.size===1?[...types][0]:undefined;
	}
}
export function parseMimeAliases(text:string):Map<string,string>{
	const result=new Map<string,string>();
	for(const line of text.split(/\r?\n/)){
		const [from,to]=line.trim().split(/\s+/);
		if(from?.includes('/')&&to?.includes('/'))result.set(from,to);
	}
	return result;
}
