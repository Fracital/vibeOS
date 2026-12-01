// terminal-widget.c and terminal-regex.h behavior of widget.view.ts.
// The view modules import vgtk, which uses TypeScript parameter
// properties and extensionless imports: a load hook transforms them.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks,stripTypeScriptTypes} from 'node:module';
import {existsSync,readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import path from 'node:path';
registerHooks({
	resolve(spec,ctx,next){
		// a TypeScript import written with the .js extension the bundler maps
		// (src/vgtk/theme/pango/markup.ts) is the .ts file next to it
		if((spec.startsWith('.')||spec.startsWith('/'))&&ctx.parentURL?.startsWith('file:')&&spec.endsWith('.js')){
			const base=path.resolve(path.dirname(fileURLToPath(ctx.parentURL)),spec);
			if(!existsSync(base)&&existsSync(base.slice(0,-3)+'.ts'))return next(pathToFileURL(base.slice(0,-3)+'.ts').href,ctx);
		}
		if((spec.startsWith('.')||spec.startsWith('/'))&&ctx.parentURL?.startsWith('file:')&&!/\.[cm]?[jt]s$/.test(spec)){
			const base=path.resolve(path.dirname(fileURLToPath(ctx.parentURL)),spec);
			for(const c of [base+'.ts',base+'/index.ts'])if(existsSync(c))return next(pathToFileURL(c).href,ctx);
		}
		return next(spec,ctx);
	},
	load(url,ctx,next){
		if(url.startsWith('file:')&&url.endsWith('.ts'))
			return {format:'module',source:stripTypeScriptTypes(readFileSync(fileURLToPath(url),'utf8'),{mode:'transform'}),shortCircuit:true};
		return next(url,ctx);
	},
});
const w=await import('./widget.view.ts');
const rx=await import('./vte/regex.ts');
const enc=new TextEncoder(),dec=new TextDecoder();
const upstream='/home/dev/src/vibeos/.claude/upstream-src/xfce4-terminal-bcc92696/terminal';

const corpus=[
	'see http://example.com/path?a=1&b=2 now',
	'https://user:pass@host.example.org:8080/x/(y)/z.',
	"'http://quoted.example/it's' trailing",
	'(http://example.com/foo(bar)) and [https://a.b/c[d]e]',
	'www.example.com/index.html, ftp.gnu.org:21/pub',
	'abc.www.foo.bar should not match www here',
	'mail john.smith@example.co.uk or mailto:root@[127.0.0.1]',
	'user@localhost has no two-part host',
	'file:///etc/passwd and file://localhost/tmp/a%20b and FILE:/x',
	'news:comp.lang.c man:ls(1) info:coreutils magnet:?xt=urn:btih:abc',
	'http://[::1]:631/printers http://192.168.1.1234/ http://256.1.1.1/',
	'http://[dead:beef::1.2.3.4]/v6 http://[fe80::1]/',
	'sftp://h/a webcal://cal.example/x.ics telnet://bbs:23',
	'HTTP://UPPER.EXAMPLE/CASE WWW.UPPER.COM',
	'http://host:67890/bad port http://host:65535/ok',
	'nested http://e.com/a(b(c(d)e)f)g end',
	'unicode http://exämple.com/päth and www.bücher.de',
];
test('terminal-regex.h patterns through the VTE PCRE2 port match like libpcre2-8',t=>{
	let compiler;
	try{execFileSync('pkg-config',['--exists','libpcre2-8']);compiler='cc';}catch{t.skip('libpcre2-8 not installed');return;}
	const dir=mkdtempSync(path.join(tmpdir(),'terminal-regex-'));
	try{
		const exe=path.join(dir,'oracle');
		execFileSync(compiler,['-O1','-I'+upstream,'-o',exe,fileURLToPath(new URL('./widget-regex-oracle.c',import.meta.url)),'-lpcre2-8']);
		const lines=execFileSync(exe,{input:corpus.join('\n')+'\n'}).toString().trim().split('\n').map(l=>JSON.parse(l));
		assert.equal(lines.length,corpus.length);
		// the regexes terminal_widget_update_highlight_urls hands to VTE,
		// walked the way match_check_pcre walks a line
		const res=w.regexPatterns.map(p=>rx.vteRegexNewForMatch(p.pattern,w.terminalWidgetMatchFlags));
		corpus.forEach((line,i)=>{
			const subject=Array.from(line,c=>c.codePointAt(0));
			res.forEach((re,j)=>{
				const got=[];let pos=0;
				while(pos<subject.length){
					const r=rx.pcre2Match(re,subject,subject.length,pos,rx.PCRE2_NOTEMPTY);
					if(r.rc<0)break;
					got.push(String.fromCodePoint(...subject.slice(r.ovector[0],r.ovector[1])));pos=r.ovector[1];
				}
				assert.deepEqual(got,lines[i][j],'pattern '+j+' on '+JSON.stringify(line));
			});
		});
	}finally{rmSync(dir,{recursive:true,force:true});}
});
test('regex_patterns table order and pattern types (terminal_widget_get_link)',()=>{
	assert.deepEqual(w.regexPatterns.map(p=>p.type),[w.PATTERN_TYPE_FULL_HTTP,w.PATTERN_TYPE_HTTP,w.PATTERN_TYPE_FILE,w.PATTERN_TYPE_EMAIL,w.PATTERN_TYPE_FULL_HTTP]);
	assert.equal(w.terminalWidgetClassifyHyperlink('https://example.com/'),w.PATTERN_TYPE_FULL_HTTP);
	assert.equal(w.terminalWidgetClassifyHyperlink('file:///home/user'),w.PATTERN_TYPE_FILE);
	assert.equal(w.terminalWidgetClassifyHyperlink('someone@example.com'),w.PATTERN_TYPE_EMAIL);
	assert.equal(w.terminalWidgetClassifyHyperlink('nothing here'),w.PATTERN_TYPE_NONE);
});
test('terminal_widget_open_uri prefixes http:// and mailto: by pattern type',()=>{
	assert.equal(w.terminalWidgetUriForType('www.example.com',w.PATTERN_TYPE_HTTP),'http://www.example.com');
	assert.equal(w.terminalWidgetUriForType('a@b.cd',w.PATTERN_TYPE_EMAIL),'mailto:a@b.cd');
	assert.equal(w.terminalWidgetUriForType('mailto:a@b.cd',w.PATTERN_TYPE_EMAIL),'mailto:a@b.cd');
	assert.equal(w.terminalWidgetUriForType('file:///x',w.PATTERN_TYPE_FILE),'file:///x');
	assert.equal(w.terminalWidgetUriForType('x',w.PATTERN_TYPE_NONE),undefined);
});
test('context menu Copy strips mailto, bug #7909',()=>{
	assert.equal(w.terminalWidgetCopyLinkText('mailto:root@example.com'),'root@example.com');
	assert.equal(w.terminalWidgetCopyLinkText('https://x/'),'https://x/');
});
test('terminal_widget_link_clickable accepts local file hosts only',()=>{
	assert.equal(w.terminalWidgetLinkClickable('file:///etc',w.PATTERN_TYPE_FILE,'vibeos'),true);
	assert.equal(w.terminalWidgetLinkClickable('file://localhost/etc',w.PATTERN_TYPE_FILE,'vibeos'),true);
	assert.equal(w.terminalWidgetLinkClickable('file://VIBEOS/etc',w.PATTERN_TYPE_FILE,'vibeos'),true);
	assert.equal(w.terminalWidgetLinkClickable('file://other/etc',w.PATTERN_TYPE_FILE,'vibeos'),false);
	assert.equal(w.terminalWidgetLinkClickable('http://other/etc',w.PATTERN_TYPE_FULL_HTTP,'vibeos'),true);
});
test('g_filename_from_uri: hostname, escapes and rejected URIs',()=>{
	const f=w.gFilenameFromUri('file:///tmp/a%20b');
	assert.equal(dec.decode(f.filename),'/tmp/a b');assert.equal(f.hostname,null);
	assert.equal(w.gFilenameFromUri('file://host/x').hostname,'host');
	assert.equal(w.gFilenameFromUri('file:///a%2Fb'),undefined);
	assert.equal(w.gFilenameFromUri('file:///a#frag'),undefined);
	assert.equal(w.gFilenameFromUri('file:///a%zz'),undefined);
	assert.equal(w.gFilenameFromUri('http://x/'),undefined);
});
test('dropped file URIs are shell quoted and g_strescape d, non-ASCII kept',()=>{
	const r=w.terminalWidgetDragDataReceived(w.TARGET_URI_LIST,{format:8,data:enc.encode("# comment\r\nfile:///home/u/it's%20here\r\nfile:///tmp/%C3%A4%09tab\r\nhttp://example.com/\r\n")});
	assert.deepEqual(r.feed.map(b=>dec.decode(b)),["'/home/u/it'\\''s here' '/tmp/ä\\ttab' http://example.com/",' ']);
});
test('text targets feed the child; text/plain and moz-url check format and length',()=>{
	assert.deepEqual(w.terminalWidgetDragDataReceived(w.TARGET_UTF8_STRING,{format:8,data:enc.encode('ls')}).feed.map(b=>dec.decode(b)),['ls']);
	assert.deepEqual(w.terminalWidgetDragDataReceived(w.TARGET_UTF8_STRING,{format:8,data:new Uint8Array()}).feed,[]);
	assert.match(w.terminalWidgetDragDataReceived(w.TARGET_TEXT_PLAIN,{format:8,data:new Uint8Array()}).warning,/Wrong format \(8\) or length \(0\)/);
	const moz=s=>Uint8Array.from([...s].flatMap(c=>[c.charCodeAt(0)&255,c.charCodeAt(0)>>8]));
	assert.deepEqual(w.terminalWidgetDragDataReceived(w.TARGET_MOZ_URL,{format:8,data:moz('file:///tmp/x%20y\nTitle')}).feed.map(b=>dec.decode(b)),['/tmp/x y',' ']);
	assert.deepEqual(w.terminalWidgetDragDataReceived(w.TARGET_MOZ_URL,{format:8,data:moz('https://e.com/\nT')}).feed.map(b=>dec.decode(b)),['https://e.com/',' ']);
	assert.ok('notebookTab' in w.terminalWidgetDragDataReceived(w.TARGET_GTK_NOTEBOOK_TAB,{format:8,data:new Uint8Array()}));
});
test('application/x-color reads guchar channels as upstream does',()=>{
	const r=w.terminalWidgetDragDataReceived(w.TARGET_APPLICATION_X_COLOR,{format:16,data:Uint8Array.of(255,0,128,0,0,0,0,0)});
	assert.deepEqual(r.color,{red:255/65535,green:0,blue:128/65535,alpha:1});
	assert.ok('warning' in w.terminalWidgetDragDataReceived(w.TARGET_APPLICATION_X_COLOR,{format:8,data:new Uint8Array(8)}));
});
test('g_shell_quote and g_strescape',()=>{
	assert.equal(w.gShellQuote("a'b"),"'a'\\''b'");
	assert.equal(dec.decode(w.gStrescape(enc.encode('a\nb\x7f"\\'))),'a\\nb\\177\\"\\\\');
	assert.equal(dec.decode(w.gStrescape(enc.encode('"\\'),new Set([0x22,0x5c]))),'"\\');
});
test('widget action entries keep upstream accel paths and defaults',()=>{
	assert.deepEqual(w.terminalWidgetGetActionEntries().map(e=>[e.accelPath,e.defaultAccelerator]),[
		['<Actions>/terminal-widget/shift-up','<Shift>Up'],['<Actions>/terminal-widget/shift-down','<Shift>Down'],
		['<Actions>/terminal-widget/shift-pageup','<Shift>Page_Up'],['<Actions>/terminal-widget/shift-pagedown','<Shift>Page_Down']]);
});
test('drop targets keep gtk_drag_dest_find_target order',()=>{
	assert.deepEqual(w.targets.map(t=>t.target),['text/uri-list','text/x-moz-url','UTF8_STRING','TEXT','COMPOUND_TEXT','STRING','text/plain','application/x-color','GTK_NOTEBOOK_TAB']);
});
test('apply_mouse_cursor: gdk_cursor name mapping ("hand2" link cursor is CSS pointer)',()=>{
	// terminal_widget_update_highlight_urls registers every regex with the
	// hand2 link cursor; applyHoverCursor maps that GdkCursor name to CSS,
	// and OSC 8 hyperlinks use VTE_HYPERLINK_CURSOR ("pointer") directly.
	assert.equal(w.cursorNameToCss('hand2'),'pointer');
	assert.equal(w.cursorNameToCss('hand1'),'pointer');
	assert.equal(w.cursorNameToCss('xterm'),'text');
	assert.equal(w.cursorNameToCss('left_ptr'),'default');
	// an unknown name passes through as the CSS keyword
	assert.equal(w.cursorNameToCss('pointer'),'pointer');
});
