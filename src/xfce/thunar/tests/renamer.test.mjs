// The bulk renamer logic: the thunar-sbr renamers (thunar-sbr-*.ts) against
// upstream Thunar 4.21.7 c5787ce8 semantics, the renamerrc settings
// transforms (thunarx-renamer.ts), the model's update and conflict rules
// (thunar-renamer-model.ts) and the rename runs (thunar-renamer-progress.ts).
// Run: node --test src/xfce/thunar/tests/renamer.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import {registerHooks} from 'node:module';
import {readFileSync,existsSync} from 'node:fs';
import ts from 'typescript';

// sources use bundler-style extensionless imports
registerHooks({resolve(specifier,context,next){
	if(/^\.\.?\//.test(specifier)&&!/\.[cm]?[jt]s$/.test(specifier)&&context.parentURL?.endsWith('.ts')){
		const url=new URL(specifier+'.ts',context.parentURL);
		if(existsSync(url))return {url:url.href,shortCircuit:true};
	}
	// TypeScript sources that name a sibling module by its emitted .js name
	if(/^\.\.?\/.*\.js$/.test(specifier)&&context.parentURL?.endsWith('.ts')){
		const url=new URL(specifier.replace(/\.js$/,'.ts'),context.parentURL);
		if(!existsSync(new URL(specifier,context.parentURL))&&existsSync(url))return {url:url.href,shortCircuit:true};
	}
	return next(specifier,context);
},load(url,context,next){
	if(!url.startsWith('file:')||!url.endsWith('.ts'))return next(url,context);
	return {format:'module',shortCircuit:true,source:ts.transpileModule(readFileSync(new URL(url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText};
}});
const {ThunarSbrCaseRenamer,gUtf8Strdown,gUtf8Strup,tscrUtf8Strcase}=await import('../thunar-sbr-case-renamer.ts');
const {ThunarSbrDateRenamer,strftimeL,localtime}=await import('../thunar-sbr-date-renamer.ts');
const {ThunarSbrInsertRenamer}=await import('../thunar-sbr-insert-renamer.ts');
const {ThunarSbrNumberRenamer}=await import('../thunar-sbr-number-renamer.ts');
const {ThunarSbrRemoveRenamer}=await import('../thunar-sbr-remove-renamer.ts');
const {ThunarSbrReplaceRenamer,tsrrReplace}=await import('../thunar-sbr-replace-renamer.ts');
const {ThunarSbrProvider}=await import('../thunar-sbr-provider.ts');
const {paramSpecGetOptionName,strtoul,renamerValueFromString,renamerValueToString}=await import('../thunarx-renamer.ts');
const {ThunarRenamerModel,THUNAR_RENAMER_MODE_NAME,THUNAR_RENAMER_MODE_EXTENSION,THUNAR_RENAMER_MODE_BOTH,GTK_SORT_ASCENDING,GTK_SORT_DESCENDING}=await import('../thunar-renamer-model.ts');
const {ThunarRenamerProgress,GTK_RESPONSE_REJECT,GTK_RESPONSE_ACCEPT,GTK_RESPONSE_CANCEL}=await import('../thunar-renamer-progress.ts');
const {GObject}=await import('../../../vgtk/object.ts');
const {XfceRcSimple}=await import('../../libxfce4ui/xfce-rc.ts');

const file=(info={})=>({uri:'file:///tmp/x',getInfo:()=>info});
const run=(renamer,text,index=0,info)=>renamer.process(file(info),text,index);

test('case renamer: g_utf8_strdown, g_utf8_strup and tscr_utf8_strcase on UTF-8', ()=>{
	const r=new ThunarSbrCaseRenamer();
	assert.equal(r.getName(),'Uppercase / Lowercase');
	assert.equal(run(r,'HeLLo WÖRLD'),'hello wörld');
	r.setMode(1);
	// special casing: sharp s becomes SS, U+0149 becomes "ʼN"
	assert.equal(run(r,'straße ŉ'),'STRASSE ʼN');
	r.setMode(2);
	assert.equal(run(r,'hello  wORLD 2nd-try\tαβγ'),'Hello  World 2Nd-try\tΑβγ');
	r.setMode(3);
	assert.equal(run(r,'hello WORLD'),'Hello world');
	// a digit is lowercased and leaves the next letter to be uppercased
	// the first letter, not the first character, is uppercased
	assert.equal(run(r,'1abc DEF'),'1Abc def');
	// g_unichar_toupper takes the first character of a special casing
	assert.equal(tscrUtf8Strcase('ßa',false),'Sa');
	// a capital sigma is final unless a letter follows (GLib, not ICU rules)
	assert.equal(gUtf8Strdown('ΣΑΣ Σ'),'σας ς');
	assert.equal(gUtf8Strdown('İ'),'i̇');
	// U+0345 moves after the following marks as a capital iota
	assert.equal(gUtf8Strup('áͅ'),'ÁΙ');
	// VT is not a GLib space: no new word starts after it
	assert.equal(tscrUtf8Strcase('ab\vcd ef',true),'Ab\vcd Ef');
});

test('insert renamer: insert and overwrite at left and right offsets', ()=>{
	const r=new ThunarSbrInsertRenamer();
	assert.equal(r.getProperty('offset'),0);
	assert.equal(run(r,'abc'),'abc');
	r.setText('XY');
	assert.equal(run(r,'abcdef'),'XYabcdef');
	r.setOffset(2);
	assert.equal(run(r,'abcdef'),'abXYcdef');
	r.setMode(1);
	assert.equal(run(r,'abcdef'),'abXYef');
	assert.equal(run(r,'abc'),'abXY');
	r.setOffsetMode(1);r.setOffset(1);
	assert.equal(run(r,'abcdef'),'abcdeXY');
	// an offset beyond the text leaves the name alone
	r.setOffset(7);
	assert.equal(run(r,'abcdef'),'abcdef');
	r.setOffsetMode(0);r.setMode(0);r.setOffset(2);r.setText('é');
	assert.equal(run(r,'ñañ'),'ñaéñ');
});

test('remove renamer: guint offsets from both ends', ()=>{
	const r=new ThunarSbrRemoveRenamer();
	assert.deepEqual([r.getProperty('start-offset'),r.getProperty('end-offset')],[0,1]);
	assert.equal(run(r,'abcdef'),'bcdef');
	r.setStartOffset(1);r.setEndOffset(3);
	assert.equal(run(r,'abcdef'),'adef');
	r.setStartOffsetMode(1);r.setStartOffset(2);r.setEndOffsetMode(1);r.setEndOffset(0);
	assert.equal(run(r,'abcdef'),'abcd');
	// start >= end, or an end beyond the text, removes nothing
	r.setStartOffsetMode(0);r.setStartOffset(4);r.setEndOffsetMode(0);r.setEndOffset(4);
	assert.equal(run(r,'abcdef'),'abcdef');
	assert.equal(r.offsetsInvalid(),true);
	r.setEndOffset(9);
	assert.equal(run(r,'abcdef'),'abcdef');
	assert.equal(r.offsetsInvalid(),false);
	// a right offset larger than the text wraps around
	r.setStartOffsetMode(1);r.setStartOffset(10);r.setEndOffset(3);
	assert.equal(run(r,'abcdef'),'abcdef');
});

test('number renamer: number formats, letters, text modes and strtoul starts', ()=>{
	const r=new ThunarSbrNumberRenamer();
	assert.deepEqual([r.getProperty('mode'),r.getProperty('start'),r.getProperty('text'),r.getProperty('text-mode')],[0,'1','. ',1]);
	assert.equal(run(r,'song',0),'1. song');
	assert.equal(run(r,'song',9),'10. song');
	for(const [mode,expected] of [[1,'03'],[2,'003'],[3,'0003'],[4,'00003']]){r.setMode(mode);assert.equal(run(r,'x',2),expected+'. x')}
	r.setMode(0);
	for(const [textMode,expected] of [[0,'x. 3'],[1,'3. x'],[2,'. 3'],[3,'3. ']]){r.setTextMode(textMode);assert.equal(run(r,'x',2),expected)}
	r.setTextMode(1);
	// strtoul accepts leading space and a sign; a minus wraps modulo 2^32
	r.setStart(' 7');assert.equal(run(r,'x',0),'7. x');
	r.setStart('-1');assert.equal(run(r,'x',0),'4294967295. x');assert.equal(run(r,'x',1),'0. x');
	r.setStart('7a');assert.equal(run(r,'x',0),'x');assert.equal(r.startInvalid(),true);
	r.setStart('');assert.equal(run(r,'x',0),'x');
	r.setMode(5);r.setStart('x');
	assert.deepEqual([0,1,2,3].map(i=>run(r,'f',i)),['x. f','y. f','z. f','z. f']);
	r.setStart('Y');
	assert.deepEqual([0,1,2].map(i=>run(r,'f',i)),['Y. f','Z. f','Z. f']);
	r.setStart('ab');assert.equal(run(r,'f',0),'f');
	r.setStart('é');assert.equal(run(r,'f',0),'f');
	r.setStart('1');assert.equal(run(r,'f',0),'f');
});

test('replace renamer: plain search, case folding through g_unichar_toupper, no PCRE2', ()=>{
	const r=new ThunarSbrReplaceRenamer();
	assert.equal(run(r,'abc'),'abc');
	r.setPattern('a');r.setReplacement('X');
	assert.equal(run(r,'Banana'),'BXnXnX');
	r.setCaseSensitive(true);
	assert.equal(run(r,'AaA'),'AXA');
	r.setCaseSensitive(false);r.setPattern('ä');
	assert.equal(run(r,'ÄÖä'),'XÖX');
	// matches do not overlap and the search goes on after the replacement
	r.setPattern('aa');r.setReplacement('a');
	assert.equal(run(r,'aaaa'),'aa');
	assert.equal(tsrrReplace('ab','abc','X',true),'ab');
	// -Dpcre2=disabled: the regexp option normalizes to FALSE and the
	// pattern stays a literal
	let notified=0;r.connect('notify::regexp',()=>notified++);
	r.setRegexp(true);
	assert.equal(r.getProperty('regexp'),false);
	assert.equal(notified,1);
	r.setPattern('a.');r.setReplacement('-');
	assert.equal(run(r,'a.ab'),'-ab');
	r.load(new Map([['Regexp','TRUE']]));
	assert.equal(r.getProperty('regexp'),false);
});

test('date renamer: musl strftime in the C locale and the insert position', ()=>{
	process.env.TZ='UTC';
	const tm=localtime(Date.UTC(2024,1,29,13,5,9)/1000);
	const f=format=>strftimeL(format,tm);
	assert.equal(f('%Y%m%d'),'20240229');
	assert.equal(f('%a %A %b %B %h'),'Thu Thursday Feb February Feb');
	assert.equal(f('%c'),'Thu Feb 29 13:05:09 2024');
	assert.equal(f('%D|%F|%T|%R|%r|%x|%X'),'02/29/24|2024-02-29|13:05:09|13:05|01:05:09 PM|02/29/24|13:05:09');
	assert.equal(f('%e|%-d|%_m|%j|%I%p|%u%w|%U|%W|%V|%G|%g|%C|%y'),'29|29| 2|060|01PM|44|08|09|09|2024|24|20|24');
	assert.equal(f('%s|%z|%Z|%%|%n%t'),'1709211909|+0000|UTC-0000|%|\n\t');
	assert.equal(f('%010Y|%+6Y|%3C|%EY|%Od'),'0000002024|+02024|020|2024|29');
	// emscripten prints a trailing %, musl fails an unknown conversion
	assert.equal(f('100%'),'100%');
	assert.equal(f('%k'),'');
	assert.equal(f('x'.repeat(1023)),'x'.repeat(1023));
	assert.equal(f('x'.repeat(1024)),'');

	const r=new ThunarSbrDateRenamer();
	assert.equal(r.getProperty('format'),'%Y%m%d');
	r.now=()=>Date.UTC(2024,0,2,3,4,5)/1000;
	assert.equal(run(r,'photo'),'20240102photo');
	r.setOffsetMode(1);r.setOffset(0);r.setFormat('-%H%M');
	assert.equal(run(r,'photo'),'photo-0304');
	// a failing format inserts nothing
	r.setFormat('%Q');
	assert.equal(run(r,'photo'),'photo');
	r.setFormat('');
	assert.equal(run(r,'photo'),'photo');
	// modified and accessed times come from the file info (ms), 0 skips
	r.setFormat('%Y');r.setMode(2);
	assert.equal(run(r,'a',0,{mtime:Date.UTC(1999,5,1)}),'a1999');
	assert.equal(run(r,'a',0,{mtime:null}),'a');
	r.setMode(1);
	assert.equal(run(r,'a',0,{atime:Date.UTC(2001,5,1),mtime:0}),'a2001');
});

test('the provider order, option names and renamerrc value transforms', ()=>{
	const renamers=new ThunarSbrProvider().getRenamers();
	assert.deepEqual(renamers.map(r=>r.typeName),['ThunarSbrDateRenamer','ThunarSbrCaseRenamer','ThunarSbrInsertRenamer','ThunarSbrNumberRenamer','ThunarSbrRemoveRenamer','ThunarSbrReplaceRenamer']);
	assert.equal(paramSpecGetOptionName('start-offset-mode'),'StartOffsetMode');
	assert.deepEqual(strtoul('  +12x'),{value:12,end:5});
	assert.deepEqual(strtoul('99999999999'),{value:4294967295,end:11});
	assert.deepEqual(strtoul('x'),{value:0,end:0});
	const insert=renamers[2];
	const saved=new Map();insert.setText('a b');insert.setMode(1);insert.setOffset(3);insert.save(saved);
	assert.deepEqual([...saved],[['Mode','THUNAR_SBR_INSERT_MODE_OVERWRITE'],['Offset','3'],['OffsetMode','THUNAR_SBR_OFFSET_MODE_LEFT'],['Text','a b']]);
	const fresh=new ThunarSbrInsertRenamer();
	fresh.load(saved);
	assert.deepEqual([fresh.getProperty('mode'),fresh.getProperty('offset'),fresh.getProperty('text')],[1,3,'a b']);
	// transform_string_to_enum ends on the last value for an unknown name;
	// transform_string_to_boolean treats anything but FALSE as TRUE
	const spec=fresh.propertySpecs[0];
	assert.equal(renamerValueFromString(spec,'nonsense'),1);
	assert.equal(renamerValueFromString({name:'x',type:'boolean'},'no'),true);
	assert.equal(renamerValueToString({name:'x',type:'boolean'},false),'FALSE');
	assert.equal(renamerValueFromString({name:'x',type:'uint'},'-2'),4294967294);
});

// a ThunarFile stand-in: a GObject with a basename and a parent folder
class FakeFile extends GObject {
	constructor(path,info={ctime:1}){super();this.path=path;this.info=info}
	get uri(){return 'file://'+this.path}
	getBasename(){return this.path.slice(this.path.lastIndexOf('/')+1)}
	getDisplayName(){return this.getBasename()}
	getParentLocation(){const dir=this.path.slice(0,this.path.lastIndexOf('/'))||'/';return {path:dir,uri:'file://'+dir}}
	getInfo(){return this.info}
	isDirectory(){return false}
}
function model(){
	const watched=[];
	const m=new ThunarRenamerModel({watch:f=>watched.push(f.path),unwatch:f=>watched.splice(watched.indexOf(f.path),1),compareByName:(a,b)=>a.getBasename()<b.getBasename()?-1:a.getBasename()>b.getBasename()?1:0,idle:cb=>{const id=setTimeout(cb,0);return ()=>clearTimeout(id)}});
	return {m,watched};
}
const rows=m=>m.rows().map(r=>[r.oldName,r.newName,r.conflict]);

test('model: name, extension and both modes, unchanged names and can-rename', ()=>{
	const {m,watched}=model();
	const replace=new ThunarSbrReplaceRenamer();replace.setPattern('a');replace.setReplacement('b');
	for(const path of ['/d/a.a','/d/x.tar.gz','/d/.hidden','/d/plain','/d/b.txt'])m.append(new FakeFile(path));
	assert.equal(watched.length,5);
	assert.equal(m.getCanRename(),false);
	m.setRenamer(replace);m.flush();
	// Name only: a dotless name is treated as the whole name; the compound
	// extension .tar.gz is kept
	assert.deepEqual(rows(m),[['a.a','b.a',false],['x.tar.gz','',false],['.hidden','',false],['plain','plbin',false],['b.txt','',false]]);
	assert.equal(m.getCanRename(),true);
	m.setMode(THUNAR_RENAMER_MODE_EXTENSION);m.flush();
	assert.deepEqual(rows(m).map(r=>r[1]),['a.b','x.tbr.gz','','','']);
	m.setMode(THUNAR_RENAMER_MODE_BOTH);m.flush();
	assert.deepEqual(rows(m).map(r=>r[1]),['b.b','x.tbr.gz','','plbin','']);
	// inserting the same file again does nothing
	m.append(m.getFiles()[0]);
	assert.equal(m.getItems().length,5);
	m.setFrozen(true);
	assert.equal(m.getCanRename(),false);
	m.setFrozen(false);m.flush();
	assert.equal(m.getCanRename(),true);
	m.clear();
	assert.equal(watched.length,0);
	assert.equal(m.getCanRename(),false);
});

test('model: conflicts with new and unchanged names, only in the same folder', ()=>{
	const {m}=model();
	const replace=new ThunarSbrReplaceRenamer();replace.setPattern('x');replace.setReplacement('');
	// "xa" and "ax" both become "a"; "a" keeps its name and collides with them
	for(const path of ['/d/xa','/d/ax','/d/a','/e/xa'])m.append(new FakeFile(path));
	m.setMode(THUNAR_RENAMER_MODE_BOTH);m.setRenamer(replace);m.flush();
	assert.deepEqual(rows(m),[['xa','a',true],['ax','a',true],['a','a',true],['xa','a',false]]);
	assert.equal(m.getCanRename(),false);
	m.remove(1);m.flush();
	assert.deepEqual(rows(m),[['xa','a',true],['a','a',true],['xa','a',false]]);
	m.remove(1);m.flush();
	assert.deepEqual(rows(m),[['xa','a',false],['xa','a',false]]);
	assert.equal(m.getCanRename(),true);
	// a name the remove renamer empties is a new name, not a conflict
	const remove=new ThunarSbrRemoveRenamer();
	m.append(new FakeFile('/d/b'));m.setRenamer(remove);m.flush();
	assert.deepEqual(rows(m),[['xa','a',false],['xa','a',false],['b','',false]]);
});

test('model: a conflicting unchanged item shows its own name as the new name', ()=>{
	const {m}=model();
	const insert=new ThunarSbrInsertRenamer();insert.setText('b');insert.setOffset(0);
	// "a" becomes "ba", which is the unchanged name of the second file
	const replace=new ThunarSbrReplaceRenamer();replace.setPattern('x');replace.setReplacement('');
	for(const path of ['/d/xba','/d/ba'])m.append(new FakeFile(path));
	m.setMode(THUNAR_RENAMER_MODE_BOTH);m.setRenamer(replace);m.flush();
	// conflict_item flags the other item as well
	assert.deepEqual(rows(m),[['xba','ba',true],['ba','ba',true]]);
	void insert;
});

test('model: sort and reorder keep moved rows together, then renumber', ()=>{
	const {m}=model();
	const number=new ThunarSbrNumberRenamer();
	for(const path of ['/d/c','/d/a','/d/d','/d/b'])m.append(new FakeFile(path));
	m.setRenamer(number);m.flush();
	assert.deepEqual(rows(m).map(r=>r[1]),['1. c','2. a','3. d','4. b']);
	m.sort(GTK_SORT_ASCENDING);m.flush();
	assert.deepEqual(rows(m).map(r=>r[0]+'>'+r[1]),['a>1. a','b>2. b','c>3. c','d>4. d']);
	m.sort(GTK_SORT_DESCENDING);m.flush();
	assert.deepEqual(rows(m).map(r=>r[0]),['d','c','b','a']);
	// drag rows 0 and 2 (d, b) before row 1 (c)
	m.reorder([0,2],1);m.flush();
	assert.deepEqual(rows(m).map(r=>r[0]),['d','b','c','a']);
	// append position
	m.reorder([0],-1);m.flush();
	assert.deepEqual(rows(m).map(r=>r[0]),['b','c','a','d']);
	// an insert invalidates the new item only: the others keep their numbers
	m.insert(new FakeFile('/d/e'),0);m.flush();
	assert.deepEqual(rows(m).map(r=>r[1]),['1. e','1. b','2. c','3. a','4. d']);
});

test('model: file changed and destroyed signals', async()=>{
	const {m}=model();
	const replace=new ThunarSbrReplaceRenamer();replace.setPattern('a');replace.setReplacement('o');
	const f=new FakeFile('/d/a',{ctime:1}),g=new FakeFile('/d/ba',{ctime:1});
	m.append(f);m.append(g);m.setMode(THUNAR_RENAMER_MODE_BOTH);m.setRenamer(replace);
	await new Promise(resolve=>setTimeout(resolve,20));
	assert.deepEqual(rows(m),[['a','o',false],['ba','bo',false]]);
	// an unchanged ctime is ignored; a renamed file is reprocessed
	f.path='/d/xa';f.emit('changed');m.flush();
	assert.equal(rows(m)[0][1],'o');
	f.info={ctime:2};f.emit('changed');m.flush();
	assert.deepEqual(rows(m)[0],['xa','xo',false]);
	g.emit('destroy');m.flush();
	assert.deepEqual(rows(m),[['xa','xo',false]]);
});

// the progress runs over files that rename in a fake folder
function folder(names){
	const set=new Set(names);
	const files=names.map(name=>({name,getBasename(){return this.name},getDisplayName(){return this.name}}));
	const log=[];
	return {set,files,log,hooks:(answers=[])=>({
		idle:()=>Promise.resolve(),
		async rename(file,name){
			log.push(file.name+'>'+name);
			if(set.has(name))throw Object.assign(Error('Error renaming file: File exists'));
			set.delete(file.name);set.add(name);file.name=name;
		},
		compare:(a,b)=>a.name<b.name?-1:a.name>b.name?1:0,
		progress:(text,fraction)=>log.push(text+' '+fraction.toFixed(2)),
		async ask(spec){log.push('ask '+spec.text+' ['+spec.buttons.map(b=>b[0]).join(',')+']');return answers.shift()??GTK_RESPONSE_CANCEL},
	})};
}

test('progress: chained renames succeed in the ascending retry run', async()=>{
	// 1 -> 2 and 2 -> 3: the first run (given order) fails on 1, the
	// ascending retry renames it once 2 has moved
	const f=folder(['1','2']);
	const p=new ThunarRenamerProgress(f.hooks());
	await p.run([{file:f.files[0],name:'2'},{file:f.files[1],name:'3'}]);
	assert.deepEqual(f.log,['1/2 0.50','1>2','2/2 1.00','2>3','1/1 1.00','1>2']);
	assert.deepEqual([...f.set].sort(),['2','3']);
	assert.equal(p.running(),false);
});

test('progress: the last run asks skip, revert or cancel; revert retries the done pairs', async()=>{
	const f=folder(['a','b','taken1','taken2']);
	const p=new ThunarRenamerProgress(f.hooks([GTK_RESPONSE_REJECT]));
	await p.run([{file:f.files[0],name:'A'},{file:f.files[1],name:'taken1'},{file:f.files[2],name:'taken2'}]);
	const asks=f.log.filter(line=>line.startsWith('ask'));
	// upstream stores thunar_file_get_basename after the rename succeeded,
	// which is already the new name: the revert renames "A" to "A", which
	// g_file_set_display_name refuses, and the final dialog only closes
	assert.deepEqual(asks,[
		'ask Failed to rename "taken1" to "taken2". [_Cancel,_Revert Changes,_Skip This File]',
		'ask Failed to rename "A" to "A". [_Close]',
	]);
	assert.deepEqual([...f.set].sort(),['A','b','taken1','taken2']);
	assert.equal(f.log.at(-1).startsWith('ask'),true);
});

test('progress: with nothing done the dialog offers skip, and the final error closes', async()=>{
	const f=folder(['x','y','z']);
	const p=new ThunarRenamerProgress(f.hooks([GTK_RESPONSE_ACCEPT]));
	await p.run([{file:f.files[0],name:'y'},{file:f.files[1],name:'z'}]);
	assert.deepEqual(f.log.filter(line=>line.startsWith('ask')),[
		'ask Failed to rename "y" to "z". [_Cancel,_Skip This File]',
		'ask Failed to rename "x" to "y". [_Close]',
	]);
	// cancel stops every remaining run
	const g=folder(['x','y']);
	const q=new ThunarRenamerProgress({...g.hooks(),async rename(file,name){q.cancel();throw Error('no')}});
	await q.run([{file:g.files[0],name:'y'}]);
	assert.deepEqual(g.log,['1/1 1.00']);
});

test('XfceRc set_group, get_entries and delete_group', ()=>{
	const rc=new XfceRcSimple('/x',false,{});
	rc.parse('[Configuration]\nLastActiveRenamer=ThunarSbrNumberRenamer\n[ThunarSbrNumberRenamer]\nStart=5\nText=\\ x\n[Other]\nAb=1\n');
	assert.deepEqual(rc.getEntries('ThunarSbrNumberRenamer'),['Start','Text']);
	assert.equal(rc.getEntries('Missing'),undefined);
	rc.setGroup('ThunarSbrNumberRenamer');
	assert.equal(rc.readEntry('Text',false),' x');
	rc.setGroup('Configuration');
	rc.deleteGroup('ThunarSbrNumberRenamer');
	rc.setGroup('ThunarSbrNumberRenamer');
	rc.writeEntry('Start','7');
	assert.equal(rc.serialize(),'[Configuration]\nLastActiveRenamer=ThunarSbrNumberRenamer\n\n[Other]\nAb=1\n\n[ThunarSbrNumberRenamer]\nStart=7\n\n');
});

const {ThunarRenamerDialogs,renamerFileRename}=await import('../thunar-renamer-dialog.ts');
const {ThunarFileCache}=await import('../thunar-file.ts');

// a guest file system with exclusive renames and text files (null is a folder)
function guest(entries){
	const paths=new Map(Object.entries(entries));
	const enoent=path=>Object.assign(Error('ENOENT: '+path),{code:'ENOENT'});
	return {
		paths,
		async stat(path){if(!paths.has(path))throw enoent(path);const value=paths.get(path);return {size:0,mtime:1000,ctime:1000,directory:value===null,kind:value===null?'directory':'regular'};},
		async readDir(path){return [...paths.keys()].filter(p=>p.startsWith(path+'/')&&!p.slice(path.length+1).includes('/')).map(p=>p.slice(path.length+1));},
		async renameNoReplace(from,to){if(paths.has(to))throw Object.assign(Error('EEXIST'),{code:'EEXIST'});paths.set(to,paths.get(from));paths.delete(from);},
	};
}
function dialogServices(fs,prefs={}){
	const files=new ThunarFileCache(fs),written=new Map();
	const values={'last-renamer-dialog-width':510,'last-renamer-dialog-height':490,'last-renamer-dialog-maximized':false,'smart-sort':true,'misc-remember-geometry':true,...prefs};
	return {files,written,values,services:{
		files,preferences:{getProperty:name=>values[name],async set(name,value){values[name]=value}},
		icons:{async lookup(){return undefined}},scale:()=>1,env:{HOME:'/home/user'},
		rc:{
			async readFile(path){const value=fs.paths.get(path);return typeof value==='string'?value:undefined},
			async writeFileAtomic(path,text){fs.paths.set(path,text);written.set(path,text)},
			async mkdir(){},
		},
		fileIcon:async()=>undefined,
		rename:(file,name)=>renamerFileRename(files,file,name),
		listFolder:async()=>[],properties(){},activate(){},
		help:{async isExecutable(){return false},async spawn(){},async showUri(){}},
	}};
}
const settle=(ms=30)=>new Promise(resolve=>setTimeout(resolve,ms));

test('dialog: renamerrc settings, sorted renamers, preview, rename and save', async()=>{
	const fs=guest({'/tmp':null,'/tmp/a.txt':0,'/tmp/b.txt':0,'/tmp/sub':null,
		'/home/user/.config/Thunar/renamerrc':'[Configuration]\nLastActiveMode=THUNAR_RENAMER_MODE_BOTH\nLastActiveRenamer=ThunarSbrNumberRenamer\n\n[ThunarSbrNumberRenamer]\nStart=5\nText=_\nTextMode=THUNAR_SBR_TEXT_MODE_OTN\n'});
	const {files,services,written}=dialogServices(fs);
	const sent=[];
	const dialogs=new ThunarRenamerDialogs(services,(type,payload)=>sent.push([type,payload]));
	const directory=await files.getForUri('/tmp');
	const list=[await files.getForUri('/tmp/a.txt'),await files.getForUri('/tmp/b.txt')];
	const id=await dialogs.open(directory,list,false);
	const open=sent.find(([type])=>type==='renamer-open')[1].value;
	assert.equal(open.title,'Rename Multiple Files');
	// sorted by g_utf8_collate (code point order on musl)
	assert.deepEqual(open.renamers.map(r=>r.name),['Insert / Overwrite','Insert Date / Time','Numbering','Remove Characters','Search & Replace','Uppercase / Lowercase']);
	assert.equal(open.active,2);
	assert.equal(open.mode,2);
	assert.deepEqual(open.modes,['Name only','Extension only','Name and Extension']);
	assert.deepEqual(open.renamers[2].props,{mode:0,start:'5',text:'_','text-mode':0});
	assert.equal(open.renamers[4].regexpSupported,false);
	assert.equal(open.currentFolder,'/tmp');
	await settle();
	let state=sent.filter(([type])=>type==='renamer-state').at(-1)[1].value;
	assert.deepEqual(state.rows.map(r=>[r.oldName,r.newName,r.conflict]),[['a.txt','a.txt_5',false],['b.txt','b.txt_6',false]]);
	assert.equal(state.canRename,true);
	// a property from the view, then the mode combo
	const event=payload=>dialogs.receive({type:'renamer-event',payload:{id,...payload}});
	await event({type:'prop',index:2,name:'text-mode',value:3});
	await event({type:'mode',mode:0});
	await settle();
	state=sent.filter(([type])=>type==='renamer-state').at(-1)[1].value;
	assert.deepEqual(state.rows.map(r=>r.newName),['5_.txt','6_.txt']);
	// the regexp toggle is refused and sent back to the view
	await event({type:'prop',index:4,name:'regexp',value:true});
	assert.deepEqual(sent.at(-1),['renamer-props',{id,value:{index:4,name:'regexp',value:false}}]);
	// Rename: the files are renamed, the settings saved
	await event({type:'response',response:-10});
	await settle(80);
	assert.deepEqual([...fs.paths.keys()].filter(p=>p.startsWith('/tmp/')).sort(),['/tmp/5_.txt','/tmp/6_.txt','/tmp/sub']);
	assert.equal(written.get('/home/user/.config/Thunar/renamerrc'),'[Configuration]\nLastActiveMode=THUNAR_RENAMER_MODE_NAME\nLastActiveRenamer=ThunarSbrNumberRenamer\n\n[ThunarSbrNumberRenamer]\nMode=THUNAR_SBR_NUMBER_MODE_123\nStart=5\nText=_\nTextMode=THUNAR_SBR_TEXT_MODE_NT\n\n');
	state=sent.filter(([type])=>type==='renamer-state').at(-1)[1].value;
	assert.equal(state.progress.visible,false);
	assert.equal(state.progress.text,'2/2');
	assert.deepEqual(state.rows.map(r=>r.oldName),['5_.txt','6_.txt']);
	// Close destroys the dialog
	await event({type:'response',response:-4});
	await settle(5);
	assert.deepEqual(sent.at(-1),['renamer-destroy',{id,value:null}]);
	dialogs.dispose();
});

test('dialog: standalone title, folders only switch to name and extension, renaming onto an existing name', async()=>{
	const fs=guest({'/tmp':null,'/tmp/d1':null,'/tmp/d2':null,'/tmp/x':0});
	const {files,services}=dialogServices(fs);
	const sent=[];
	const dialogs=new ThunarRenamerDialogs(services,(type,payload)=>sent.push([type,payload]));
	await dialogs.open(await files.getForUri('/tmp'),[await files.getForUri('/tmp/d1'),await files.getForUri('/tmp/d2')],true);
	const open=sent.find(([type])=>type==='renamer-open')[1].value;
	assert.equal(open.title,'Bulk Rename - Rename Multiple Files');
	assert.equal(open.standalone,true);
	assert.equal(open.mode,2);
	// the first renamer without settings
	assert.equal(open.active,0);
	// thunar_file_rename to an existing name, the file's own name included
	const x=await files.getForUri('/tmp/x');
	await assert.rejects(renamerFileRename(files,x,'d1'),{code:'EXISTS',message:'Can\u2019t rename file, filename already exists'});
	await assert.rejects(renamerFileRename(files,x,'x'),{code:'EXISTS'});
	dialogs.dispose();
});
