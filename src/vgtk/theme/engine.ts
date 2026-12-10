// GTK CSS provider subset. Read actual guest theme sources and resources.
// Unsupported GTK-only declarations are reported, never counted as parity.
export interface ThemeSource {
	readText(path: string): Promise<string>;
	resolveUrl(path: string): Promise<string | undefined>;
	exists?(path:string):Promise<boolean>;
	forEntry?(path:string):Promise<ThemeSource>;
}
export interface ThemeResult { css: string; unsupported: string[]; sources: string[]; namedColors:Record<string,string> }
interface Rule { selector: string; body?: string }

function splitTop(text: string, delimiter: string): string[] {
	const parts: string[] = [];
	let start = 0, quote = '', depth = 0;
	for (let i = 0; i < text.length; i++) {
		const char = text[i];
		if (quote) { if (char === '\\') i++; else if (char === quote) quote = ''; continue; }
		if (char === '"' || char === "'") { quote = char; continue; }
		if ('([{'.includes(char)) depth++;
		else if (')]}'.includes(char)) depth--;
		else if (char === delimiter && depth === 0) { parts.push(text.slice(start,i)); start=i+1; }
	}
	parts.push(text.slice(start));
	return parts;
}

// GtkToolItem allocates its child using both GtkWidget margins and the
// child's CSS gadget margins. Mirror the physical GTK CSS margin cascade
// for marked tool-item children; the other widgets keep their existing
// allocation semantics.
function toolItemMargins(declarations:readonly string[]):string[]{
	const result:string[]=[];
	const sides=['top','right','bottom','left'];
	const emit=(side:string,value:string,important:string)=>{
		// CSS calc requires a length for a unitless zero.
		const length=/^[+-]?0(?:\.0+)?$/.test(value)?'0px':value;
		result.push('--vgtk-css-margin-'+side+':'+length+important);
	};
	for(const declaration of declarations){
		const match=/^margin(?:-(top|right|bottom|left))?:(.*)$/.exec(declaration);
		if(!match)continue;
		const important=/\s*!important\s*$/.test(match[2])?'!important':'';
		const value=match[2].replace(/\s*!important\s*$/,'').trim();
		if(match[1]){emit(match[1],value,important);continue;}
		const parts=splitTop(value.replace(/[\t\n\r]/g,' '),' ').filter(Boolean);
		if(parts.length<1||parts.length>4)continue;
		const [top,right=top,bottom=top,left=right]=parts;
		for(const [i,part] of [top,right,bottom,left].entries())emit(sides[i],part,important);
	}
	return result;
}
function parseRules(text: string): Rule[] {
	const rules: Rule[] = [];
	let start=0, quote='', depth=0, block=-1, parens=0;
	for(let i=0;i<text.length;i++) {
		const c=text[i];
		if (quote) { if(c==='\\') i++; else if(c===quote) quote=''; continue; }
		if(c==='"'||c==="'"){quote=c;continue;}
		if(c==='('||c==='[')parens++;
		else if(c===')'||c===']')parens--;
		if(parens)continue;
		if(c==='{'){if(depth++===0)block=i;}
		else if(c==='}'){
			if(--depth<0)throw Error('Unbalanced theme braces');
			if(depth===0){rules.push({selector:text.slice(start,block).trim(),body:text.slice(block+1,i)});start=i+1;block=-1;}
		} else if(c===';'&&depth===0){const selector=text.slice(start,i).trim();if(selector)rules.push({selector});start=i+1;}
	}
	if(depth||quote||text.slice(start).trim())throw Error('Incomplete GTK CSS rule');
	return rules;
}
function stripComments(text:string):string {
	return text.replace(/\/\*[\s\S]*?\*\//g,'');
}
function resolvePath(base:string,path:string):string {
	if(path.startsWith('resource:///')||path.startsWith('/'))return path;
	if(/^[a-z][a-z0-9+.-]*:/i.test(path))throw Error('Unsupported theme URI: '+path);
	const prefix=base.startsWith('resource:///')?'resource://':'';
	const parts=(base.replace(/^resource:\/\//,'').slice(0,base.replace(/^resource:\/\//,'').lastIndexOf('/')+1)+path).split('/');
	const result:string[]=[];
	for(const part of parts){if(!part||part==='.')continue;if(part==='..')result.pop();else result.push(part);}
	return prefix+'/'+result.join('/');
}
const selectorTokens = /(^|[\s>+~,(])([a-zA-Z][\w-]*)(?=[.#:\s>+~,)\[]|$)/g;
const logicalFocus=':is(:focus,:has(> :where(input.g-entry-text):focus))';
const logicalFocusVisible=':is(:focus-visible,:has(> :where(input.g-entry-text):focus-visible))';
export function translateSelector(selector:string):string {
	// GTK node names are CSS classes in vgtk. Keep class/id and attribute selectors.
	return selector.replace(selectorTokens,(_m,lead,name)=>lead+'.g-'+name)
		// GtkMenuShell selection sets GTK_STATE_FLAG_PRELIGHT. For menu
		// items owned by a popup, derive it from the shell's selected item.
		.replace(/\.g-menuitem:hover\b/g,'.g-menuitem:is(:hover:not(:where(.g-menu > .g-menuitem)),[data-vgtk-menu-selected])')
		.replace(/:selected\b/g,'.selected')
		.replace(/:checked\b/g,'.checked')
		.replace(/:indeterminate\b/g,'.inconsistent')
		// GtkEntry's CSS node is the wrapper; its actual keyboard owner
		// is the nested native input. Match only that direct child, not
		// arbitrary focus-within ancestors or an entry's icon buttons.
		.replace(/:focus-visible\b/g,logicalFocusVisible)
		.replace(/:focus(?![-\w])/g,logicalFocus)
		// GTK propagates GTK_STATE_FLAG_INSENSITIVE to descendant CSS nodes.
		// Browser :disabled only matches form controls, not their CSS nodes.
		.replace(/:(?:insensitive|disabled)\b/g,':is(:disabled,[aria-disabled="true"],[aria-disabled="true"] *)')
		// GTK_STATE_FLAG_BACKDROP propagates throughout an inactive toplevel.
		.replace(/:backdrop\b/g,':is(.backdrop,.backdrop *)')
		// Direction arguments are state keywords, not GTK CSS node names.
		.replace(/:dir\(\.g-(ltr|rtl)\)/g,':dir($1)')
		.replace(/:drop\(active\)/g,'.drop-active');
}

type Color = [number,number,number,number];
const clamp=(v:number,min=0,max=1)=>Math.max(min,Math.min(max,v));
function parseColor(text:string):Color|undefined {
	text=text.trim();
	const hex=/^#([0-9a-f]{3,8})$/i.exec(text)?.[1];
	if(hex && [3,4,6,8].includes(hex.length)){
		const values=hex.length<=4?[...hex].map(c=>parseInt(c+c,16)):(hex.match(/../g)??[]).map(c=>parseInt(c,16));
		return [values[0]/255,values[1]/255,values[2]/255,(values[3]??255)/255];
	}
	const rgba=/^rgba?\(([^)]+)\)$/.exec(text);
	if(rgba){
		const parts=rgba[1].split(',').map(v=>v.trim());
		if(parts.length===3||parts.length===4){
			const color=parts.slice(0,3).map(v=>v.endsWith('%')?parseFloat(v)/100:Number(v)/255);
			const alpha=parts[3]===undefined?1:parts[3].endsWith('%')?parseFloat(parts[3])/100:Number(parts[3]);
			if([...color,alpha].every(Number.isFinite))return [clamp(color[0]),clamp(color[1]),clamp(color[2]),clamp(alpha)];
		}
	}
	if(text==='transparent')return [0,0,0,0];
	if(text==='white')return [1,1,1,1];
	if(text==='black')return [0,0,0,1];
}
function cssColor(color:Color):string {return 'rgba('+color.slice(0,3).map(v=>Math.round(clamp(v)*255)).join(',')+','+clamp(color[3])+')';}
// Single, unblurred black inset line. Keep its actual theme alpha in
// the CSS cascade, for opaque composition by the menubar painter.
function menubarShadow(value:string):{alpha:number;shadow:string}|undefined{
	const m=/^(inset\s+0(?:px)?\s+-1px(?:\s+0(?:px)?){0,2}\s+)(rgba?\([^)]*\)|#[0-9a-f]{3,8}|black)$/i.exec(value.trim());
	if(!m)return;
	const color=parseColor(m[2]);if(!color||color.slice(0,3).some(channel=>channel!==0))return;
	// cairo-color.c:_cairo_color_double_to_short, then Pixman ARGB32.
	return {alpha:Math.round(color[3]*65535)>>>8,shadow:m[1]+'var(--vgtk-menubar-shadow-paint, '+m[2]+')'};
}
function shade(color:Color,factor:number):Color {
	const [r,g,b,a]=color, max=Math.max(r,g,b),min=Math.min(r,g,b);
	let h=0,s=0,l=(max+min)/2;
	if(max!==min){
		const d=max-min;s=l>0.5?d/(2-max-min):d/(max+min);
		h=(max===r?(g-b)/d+(g<b?6:0):max===g?(b-r)/d+2:(r-g)/d+4)/6;
	}
	l=clamp(l*factor);s=clamp(s*factor);
	if(!s)return [l,l,l,a];
	const q=l<0.5?l*(1+s):l+s-l*s,p=2*l-q;
	const channel=(t:number)=>{if(t<0)t++;if(t>1)t--;return t<1/6?p+(q-p)*6*t:t<1/2?q:t<2/3?p+(q-p)*(2/3-t)*6:p;};
	return [channel(h+1/3),channel(h),channel(h-1/3),a];
}
function expressions(text:string, unsupported:Set<string>):string {
	// Process innermost GTK functions first; CSS functions remain unchanged.
	const re=/(?<![\w-])(alpha|shade|mix|lighter|darker)\(/g;
	let match:RegExpExecArray|null;
	while((match=re.exec(text))){
		const start=match.index, open=re.lastIndex-1;
		let end=open+1, depth=1;
		for(;end<text.length&&depth;end++){if(text[end]==='(')depth++;else if(text[end]===')')depth--;}
		if(depth){unsupported.add('unbalanced color expression');break;}
		const args=splitTop(expressions(text.slice(open+1,end-1),unsupported),',').map(s=>s.trim());
		const c=parseColor(args[0]??''), factor=Number(args[1]);
		let value:string|undefined;
		if(match[1]==='alpha'&&Number.isFinite(factor)){
			if(c)value=cssColor([c[0],c[1],c[2],c[3]*factor]);
			else if(factor>=0&&factor<=1)value='color-mix(in srgb, '+args[0]+' '+factor*100+'%, transparent)';
		}else if((match[1]==='shade'||match[1]==='lighter'||match[1]==='darker')&&c){
			value=cssColor(shade(c,match[1]==='lighter'?1.3:match[1]==='darker'?0.7:factor));
		}else if(match[1]==='mix'){
			const b=parseColor(args[1]??''), f=Number(args[2]);
			if(c&&b&&Number.isFinite(f))value=cssColor(c.map((v,i)=>v+(b[i]-v)*f) as Color);
			else if(Number.isFinite(f))value='color-mix(in srgb, '+args[0]+' '+(1-f)*100+'%, '+args[1]+' '+f*100+'%)';
		}
		if(value){text=text.slice(0,start)+value+text.slice(end);re.lastIndex=start+value.length;}
		else{unsupported.add(text.slice(start,end));re.lastIndex=end;}
	}
	return text;
}
function parseGradientStop(raw:string):{pos:number;color:string}|undefined {
	const trimmed=raw.trim();
	if(trimmed.startsWith('from(')&&trimmed.endsWith(')'))return {pos:0,color:trimmed.slice(5,-1).trim()};
	if(trimmed.startsWith('to(')&&trimmed.endsWith(')'))return {pos:1,color:trimmed.slice(3,-1).trim()};
	if(trimmed.startsWith('color-stop(')&&trimmed.endsWith(')')){
		const parts=splitTop(trimmed.slice(11,-1),',');
		const pos=Number(parts[0]?.trim());
		const color=parts.slice(1).join(',').trim();
		if(Number.isFinite(pos)&&color)return {pos,color};
	}
}
function parseGradientPoint(raw:string):[number,number]|undefined {
	const parts=raw.trim().toLowerCase().split(/\s+/);
	if(parts.length!==2)return;
	const axis=(token:string,low:string,high:string):number|undefined=>{
		if(token===low)return 0;
		if(token==='center')return 0.5;
		if(token===high)return 1;
		const n=Number(token);
		return Number.isFinite(n)?n:undefined;
	};
	const x=axis(parts[0],'left','right');
	const y=axis(parts[1],'top','bottom');
	if(x===undefined||y===undefined)return;
	return [x,y];
}
function translateGtkGradients(text:string):string {
	const re=/-gtk-gradient\(/g;
	let match:RegExpExecArray|null;
	while((match=re.exec(text))){
		const start=match.index, open=re.lastIndex-1;
		let end=open+1, depth=1;
		for(;end<text.length&&depth;end++){if(text[end]==='(')depth++;else if(text[end]===')')depth--;}
		if(depth)break;
		const args=splitTop(text.slice(open+1,end-1),',').map(s=>s.trim());
		const kind=args[0]?.toLowerCase();
		let replacement:string|undefined;
		if(kind==='radial'&&args.length>=6){
			const r0=Number(args[2]), pos1=args[3], r1=Number(args[4]);
			const stops=args.slice(5).map(parseGradientStop);
			if(Number.isFinite(r0)&&Number.isFinite(r1)&&stops.length&&stops.every(Boolean)){
				const cssStops=stops.map(stop=>{
					const pct=Math.round((r0+(r1-r0)*stop!.pos)*10000)/100;
					return stop!.color+' '+pct+'%';
				});
				const shape=pos1.toLowerCase()==='center center'?'circle at '+pos1:'ellipse at '+pos1;
				replacement='radial-gradient('+shape+', '+cssStops.join(', ')+')';
			}
		}else if(kind==='linear'&&args.length>=4){
			const p0=parseGradientPoint(args[1]), p1=parseGradientPoint(args[2]);
			const stops=args.slice(3).map(parseGradientStop);
			if(p0&&p1&&stops.length&&stops.every(Boolean)){
				const dx=p1[0]-p0[0], dy=p1[1]-p0[1];
				const dir=dx===0&&dy>=0?'to bottom':dx===0&&dy<0?'to top':dy===0&&dx>0?'to right':dy===0&&dx<0?'to left':Math.round((Math.atan2(dx,-dy)*180/Math.PI+360)%360)+'deg';
				const cssStops=stops.map(stop=>stop!.color+' '+Math.round(stop!.pos*10000)/100+'%');
				replacement='linear-gradient('+dir+', '+cssStops.join(', ')+')';
			}
		}
		if(replacement){text=text.slice(0,start)+replacement+text.slice(end);re.lastIndex=start+replacement.length;}
		else re.lastIndex=end;
	}
	return text;
}
function themeName(name:string):boolean { return !!name && name!=='.' && name!=='..' && !/[\\/\0]/.test(name); }
const compiledThemeCache=new WeakMap<ThemeSource,Map<string,Promise<ThemeResult>>>();
export class ThemeEngine {
	constructor(private readonly source:ThemeSource,private readonly themesRoot:string|string[]='/usr/share/themes') {}
	private async find(theme:string,relativePath:string,optional=false):Promise<string|undefined>{
		const roots=typeof this.themesRoot==='string'?[this.themesRoot]:this.themesRoot;
		if(!this.source.exists)return optional?undefined:roots[0]+'/'+theme+'/'+relativePath;
		const versioned=/^gtk-3\.0\/(gtk(?:-dark)?\.css)$/.exec(relativePath);
		const paths=versioned?[24,22,20,18,16,14,0].map(minor=>'gtk-3.'+minor+'/'+versioned[1]):[relativePath];
		for(const root of roots)for(const path of paths){
			const entry=root+'/'+theme+'/'+path;
			if(await this.source.exists(entry))return entry;
		}
		if(!optional)throw Error('GTK theme file not found: '+theme+'/'+relativePath);
	}
	async load(theme:string,scope='vgtk-theme',preferDark=false):Promise<ThemeResult>{
		if(!themeName(theme))throw Error('Invalid theme name');
		// gtk_css_provider_load_named first tries the requested variant in
		// built-in resources and then all theme directories, then the
		// same theme without the variant. Do not globally rename the theme.
		if(preferDark&&theme!=='Adwaita-dark'){
			const dark='resource:///org/gtk/libgtk/theme/'+theme+'/gtk-dark.css';
			if(await this.source.exists?.(dark))return this.compile(dark,scope);
			const file=await this.find(theme,'gtk-3.0/gtk-dark.css',true);
			if(file)return this.compile(file,scope);
		}
		const builtin=theme==='Adwaita-dark'?'Adwaita/gtk-dark.css':theme+'/gtk.css';
		const entry='resource:///org/gtk/libgtk/theme/'+builtin;
		if(await this.source.exists?.(entry))return this.compile(entry,scope);
		return this.compile((await this.find(theme,'gtk-3.0/gtk.css'))!,scope);
	}
	async loadComponent(theme:string,relativePath:string,scope:string):Promise<string>{
		if(!themeName(theme)||relativePath.split('/').includes('..')||relativePath.startsWith('/')||/[\\\0]/.test(relativePath))throw Error('Invalid component theme path');
		return (await this.compile((await this.find(theme,relativePath))!,scope)).css;
	}
	async compile(entry:string,scope='vgtk-theme'):Promise<ThemeResult>{
		if(!/^[\w-]+$/.test(scope))throw Error('Invalid theme scope');
		let cache=compiledThemeCache.get(this.source);
		if(!cache){cache=new Map();compiledThemeCache.set(this.source,cache);}
		let basePromise=cache.get(entry);
		if(!basePromise){
			basePromise=this.compileUncached(entry,'vgtk-theme').catch(error=>{cache!.delete(entry);throw error;});
			cache.set(entry,basePromise);
		}
		const base=await basePromise;
		if(scope==='vgtk-theme')return base;
		return {...base,css:base.css.replaceAll('.vgtk-theme','.'+scope)};
	}
	private async compileUncached(entry:string,scope='vgtk-theme'):Promise<ThemeResult>{
		const source=await this.source.forEntry?.(entry)??this.source;
		const unsupported=new Set<string>(),sources:string[]=[],colors=new Map<string,string>();
		const collect=async(path:string,stack:string[]):Promise<{rule:Rule;path:string}[]>=>{
			if(stack.includes(path))throw Error('GTK CSS import cycle: '+path);
			sources.push(path);
			const result:{rule:Rule;path:string}[]=[];
			for(const rule of parseRules(stripComments(await source.readText(path)))){
				const imported=/^@import\s+(?:url\(\s*)?["']?([^"'\s)]+)["']?\s*\)?$/i.exec(rule.selector);
				const color=/^@define-color\s+([\w-]+)\s+([\s\S]+)$/.exec(rule.selector);
				if(imported)result.push(...await collect(resolvePath(path,imported[1]),[...stack,path]));
				else if(color){const name=color[1],val=color[2].trim();if(val!=='@'+name||!colors.has(name))colors.set(name,val);}
				else result.push({rule,path});
			}
			return result;
		};
		const rules=await collect(entry,[]);
		// Keyframes are document-global even when their selectors are scoped.
		const animations=new Map<string,string>();
		for(const {rule} of rules){
			const name=/^@keyframes\s+([\w-]+)$/.exec(rule.selector)?.[1];
			if(name)animations.set(name,'vgtk-'+scope+'-'+name);
		}
		const substitute=(value:string,seen:string[]=[]):string=>value.replace(/url\([^)]*\)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|@([a-zA-Z_][\w-]*)/g,(token,name)=>{
			if(!name)return token;
			if(seen.includes(name))throw Error('GTK color cycle: '+name);
			const color=colors.get(name);
			if(color===undefined){unsupported.add(token);return token;}
			return substitute(color,[...seen,name]);
		});
		const resolvedUrls=new Map<string,Promise<string|undefined>>();
		const resolveUrlCached=(resource:string):Promise<string|undefined>=>{
			let p=resolvedUrls.get(resource);
			if(!p){p=source.resolveUrl(resource);resolvedUrls.set(resource,p);}
			return p;
		};
		const declarations=async(body:string,path:string,selector=''):Promise<string[]>=>{
			const result:string[]=[];
			for(const declaration of splitTop(body,';')){
				const i=declaration.indexOf(':');if(i<0)continue;
				let key=declaration.slice(0,i).trim(),value=declaration.slice(i+1).trim();
				if(!key||!value)continue;
				if(key.startsWith('-Gtk')||key.startsWith('-gtk-')){
					// gtk_css_icon_effect_apply: DIM paints transparent SOURCE
					// at alpha 0.5. The property is inherited, but applies to
					// the icon surface only, not the widget background or text.
					if((key==='-gtk-icon-effect'||key==='-gtk-image-effect')&&['none','dim','inherit','initial','unset'].includes(value)){
						key='--vgtk-icon-opacity';
						value=value==='dim'?'0.5':value==='none'||value==='initial'?'1':value;
					}
					else if(key==='-gtk-icon-source'&&/(?:^|[ >])(?:check|radio)(?=[:.,\s]|$)/.test(selector)&&value==='none'){key='--vgtk-indicator-mask';value='none';}
					else if(key==='-gtk-icon-source'&&/(?:^|[ >])(?:check|radio)(?=[:.,\s]|$)/.test(selector)&&/^(?:image\(\s*)?-gtk-recolor\((url\([^)]*\))\)/.test(value)){key='--vgtk-indicator-mask';value=/^(?:image\(\s*)?-gtk-recolor\((url\([^)]*\))\)/.exec(value)![1];}
					else if(key==='-gtk-icon-source'&&/(?:^|[ >])(?:check|radio)(?=[:.,\s]|$)/.test(selector)&&/^-gtk-icontheme\(["']?([^"')]+)["']?\)$/.test(value)){
						const iconName=/^-gtk-icontheme\(["']?([^"')]+)["']?\)$/.exec(value)?.[1]??'';
						if(/check/i.test(iconName)){
							key='--vgtk-indicator-mask';
							value='url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 14 14\'%3E%3Cpath fill=\'none\' stroke=\'%23000\' stroke-width=\'2.1\' stroke-linecap=\'round\' stroke-linejoin=\'round\' d=\'M2.8 7.3L5.7 10.2L11.2 3.8\'/%3E%3C/svg%3E")';
						}else if(/dash|mixed/i.test(iconName)){
							key='--vgtk-indicator-mask';
							value='url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 14 14\'%3E%3Cpath fill=\'none\' stroke=\'%23000\' stroke-width=\'2.2\' stroke-linecap=\'round\' d=\'M3 7H11\'/%3E%3C/svg%3E")';
						}else if(/bullet|radio/i.test(iconName)){
							key='--vgtk-indicator-mask';
							value='url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 14 14\'%3E%3Ccircle cx=\'7\' cy=\'7\' r=\'3\' fill=\'%23000\'/%3E%3C/svg%3E")';
						}
					}
					else if(key==='-gtk-icon-source'&&/^(?:url\(|-gtk-scaled\()/.test(value))key='background-image';
					else if(/^-GtkButtonBox-child-(?:min-(?:width|height)|internal-pad-[xy])$/.test(key))key='--vgtk-buttonbox-'+key.slice(14);
					else if(/^-GtkDialog-(?:content-area-border|button-spacing|action-area-border)$/.test(key)&&/^\d+$/.test(value)){
						key='--vgtk-dialog-'+key.slice(11);value+='px';
					}
					else if(/^-GtkTreeView-(?:(?:horizontal|vertical)-separator|expander-size)$/i.test(key)&&/^\d+$/.test(value)){
						key='--vgtk-treeview-'+key.slice(13).toLowerCase();value+='px';
					}
					else if(/^-GtkMenuItem-toggle-spacing$/i.test(key)&&/^\d+$/.test(value)){key='--vgtk-menuitem-toggle-spacing';value+='px';}
					else if(/^-GtkScrolledWindow-scrollbar-spacing$/i.test(key)&&/^\d+$/.test(value)){key='--vgtk-scrolledwindow-scrollbar-spacing';value+='px';}
					else if(/^-GtkButton-image-spacing$/i.test(key)&&/^\d+$/.test(value)){key='--vgtk-button-image-spacing';value+='px';}
					else if(/^-GtkToolButton-icon-spacing$/i.test(key)&&/^\d+$/.test(value)){key='--vgtk-toolbutton-icon-spacing';value+='px';}
					else if(key==='-GtkToolbar-button-relief'&&['none','normal','half'].includes(value)){key='--vgtk-toolbar-button-relief';}
					else if(key==='-GtkWidget-cursor-aspect-ratio')key='--vgtk-cursor-aspect-ratio';
					// the xfce4-panel window menu's style properties, read back by
					// window_menu_plugin_style_updated (gtk_widget_style_get)
					else if(/^-WindowMenuPlugin-(?:minimized-icon-lucency|max-width-chars)$/.test(key)&&/^-?\d+$/.test(value))key='--vgtk-windowmenu-'+key.slice(18);
					else if(key==='-WindowMenuPlugin-ellipsize-mode'&&/^(?:PANGO_ELLIPSIZE_)?(?:none|start|middle|end|NONE|START|MIDDLE|END)$/.test(value)){key='--vgtk-windowmenu-ellipsize-mode';value=value.replace(/^PANGO_ELLIPSIZE_/,'').toLowerCase();}
					else if(key==='-gtk-outline-radius')key='outline-radius';
					else{unsupported.add(key);continue;}
				}
				value=expressions(substitute(value),unsupported);
				if(key==='background-image'&&/^image\([\s\S]+\)$/.test(value)){const color=value.slice(6,-1);if(parseColor(color))value='linear-gradient('+color+','+color+')';}
				value=value.replace(/-gtk-scaled\(\s*(url\([^)]*\))\s*,\s*(url\([^)]*\))\s*\)/g,'image-set($1 1x, $2 2x)');
				value=value.replace(/-gtk-scaled\(\s*(url\([^)]*\))\s*\)/g,'$1');
				if(value.includes('-gtk-gradient('))value=translateGtkGradients(value);
				if(value.includes('url(')){
					const urls=[...value.matchAll(/url\(\s*(?:"([^"]+)"|'([^']+)'|([^\s)]+))\s*\)/g)];
					for(const match of urls){
						const url=match[1]??match[2]??match[3];
						if(url.startsWith('data:'))continue;
						const resource=resolvePath(path,url);
						const target=await resolveUrlCached(resource);
						if(target===undefined){unsupported.add('missing resource: '+resource);value='';break;}
						value=value.replace(match[0],'url('+JSON.stringify(target)+')');
					}
				}
				if(!value)continue;
				if(/-gtk-|(?<![\w-])(?:alpha|shade|mix|lighter|darker)\(/.test(value)){unsupported.add(key+': '+value);continue;}
				if(key==='animation'||key==='animation-name')value=value.replace(/(^|[\s,])([a-zA-Z_][\w-]*)(?=$|[\s,])/g,(_token,sep,name)=>sep+(animations.get(name)??name));
				// HTML table cells ignore min-height. Preserve the CSS-node
				// minimum for a tree header's in-flow content allocation.
				if(key==='min-height')result.push('--vgtk-css-min-height:'+value);
				if(key==='caret-color')result.push('--vgtk-caret-color:'+value);
				result.push(key+':'+value);
			}
			return result;
		};
		const output:string[]=[];
		for(const {rule,path} of rules){
			if(rule.body===undefined){unsupported.add(rule.selector);continue;}
			if(rule.selector.startsWith('@keyframes')){
				const name=/^@keyframes\s+([\w-]+)$/.exec(rule.selector)?.[1];
				if(!name){unsupported.add(rule.selector);continue;}
				const frames=[];
				for(const frame of parseRules(rule.body))if(frame.body!==undefined)frames.push(frame.selector+'{'+(await declarations(frame.body,path)).join(';')+'}');
				output.push('@keyframes '+animations.get(name)+'{'+frames.join('')+'}');continue;
			}
			if(rule.selector.startsWith('@')){unsupported.add(rule.selector);continue;}
			const selectors=splitTop(rule.selector,',').map(s=>s.trim()).filter(Boolean).flatMap(s=>{
				const translated=translateSelector(s);
				// A leading universal is redundant on the scoped root. Putting
				// it after :where() is invalid CSS and drops the entire rule.
				return [':where(.'+scope+') '+translated,':where(.'+scope+')'+translated.replace(/^\*/, '')];
			});
			const compiled=await declarations(rule.body,path,rule.selector);
			// GTK CSS outlines are parameters to gtk_render_focus, not an
			// unconditional border paint. Keep their cascade and metrics
			// intact, but paint only the keyboard-visible focus owner.
			const focus=compiled.filter(d=>/^outline(?:[-:]|$)/.test(d));
			const normal=compiled.filter(d=>!/^outline(?:[-:]|$)/.test(d));
			if(normal.length)output.push(selectors.join(',')+'{'+normal.join(';')+'}');
			const shadow=normal.find(d=>d.startsWith('box-shadow:'));
			if(shadow){
				const menuSelectors=selectors.filter(selector=>/(?:^|[\s>])(?:\.g-menubar|\.menubar)(?::[^ >]+)?$/.test(selector));
				const line=menubarShadow(shadow.slice('box-shadow:'.length));
				if(menuSelectors.length&&line)output.push(menuSelectors.join(',')+'{--vgtk-menubar-shadow-alpha:'+line.alpha+';box-shadow:'+line.shadow+'}');
			}

			const margins=toolItemMargins(normal);
			if(margins.length){
				for(const attribute of ['data-vgtk-toolitem-child','data-vgtk-gadget-child']){
					const marginSelectors=selectors.filter(selector=>!selector.includes('::')).map(selector=>selector+':where(['+attribute+'])');
					if(marginSelectors.length)output.push(marginSelectors.join(',')+'{'+margins.join(';')+'}');
				}
			}
			if(focus.length){
				const gate=':where('+logicalFocusVisible+':not(.backdrop,.backdrop *))';
				// An icon view has a CSS context for gtk_render_focus,
				// but the renderer paints only the cursor text aligned area.
				// Never attach these outline parameters to its entire viewport
				// or the DOM item tab stop. Keep rule specificity and cascade.
					const isUniversal=rule.selector.trim()==='*';
					const ordinary=selectors.map(selector=>selector+gate+(isUniversal?':where(:not(.g-treeview,.g-iconview,.g-iconview > .g-cell,.g-entry,input.g-entry-text,.g-calendar))':':where(:not(.g-treeview,.g-iconview,.g-iconview > .g-cell))'));
				output.push(ordinary.join(',')+'{'+focus.join(';')+'}');
				const cellGate=':where(.g-iconview[data-vgtk-icon-keyfocus]:focus-within:not(.backdrop,.backdrop *)) > :where(.g-cell[data-vgtk-icon-cursor]) > :where([data-vgtk-icon-focus])';
				const cellSelectors=selectors.filter(selector=>!selector.includes('::')).map(selector=>selector+cellGate);
				if(cellSelectors.length)output.push(cellSelectors.join(',')+'{'+focus.join(';')+'}');
					// Tree focus is painted in the bin window: only an empty
					// model gets the bin outline; otherwise the key cursor row.
					const treeGate=':where(.g-treeview:focus-visible:not(.backdrop,.backdrop *))';
					const treeSelectors=selectors.filter(selector=>!selector.includes('::')).flatMap(selector=>[
						selector+treeGate+' > :where([data-vgtk-tree-empty-focus]:not([hidden]))',
						selector+treeGate+':where([data-vgtk-tree-keyfocus]) > :where(table) > :where(tbody) > :where(tr[data-vgtk-tree-cursor])']);
					if(treeSelectors.length)output.push(treeSelectors.join(',')+'{'+focus.join(';')+'}');
			}
		}
		const namedColors:Record<string,string>=Object.create(null);
		for(const name of colors.keys()){
			const value=expressions(substitute('@'+name),unsupported);
			if(parseColor(value))namedColors[name]=value;
		}
		const cssVariables=Object.entries(namedColors).map(([name,value])=>'--vgtk-color-'+name+':'+value).join(';');
		return {css:':where(.'+scope+'){'+cssVariables+'}\n'+output.join('\n'),unsupported:[...unsupported].sort(),sources,namedColors};
	}
}
