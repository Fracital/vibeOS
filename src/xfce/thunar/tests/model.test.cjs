const { registerHooks }=require('node:module');
const {test}=require('node:test');
const assert=require('node:assert/strict');
registerHooks({resolve(s,c,n){try{return n(s,c)}catch(e){if(s.startsWith('.')&&!s.endsWith('.ts'))return n(s+'.ts',c);throw e}}});
const {ThunarFile,ThunarFileCache,localLocation,collateKeyForFilename}=require('../thunar-file.ts');
const {ThunarFolder}=require('../thunar-folder.ts');
const {ThunarPreferences}=require('../thunar-preferences.ts');
const {ThunarColumnModel}=require('../thunar-column-model.ts');
const {ThunarTreeViewModel}=require('../thunar-tree-view-model.ts');
const {columns,zoomLevelToIconSize}=require('../thunar-enum-types.ts');
const {humanizeFileTime}=require('../thunar-util.ts');
const defaults=()=>new ThunarPreferences(null,{trash:false,metadata:false});
test('GLib C.UTF-8 filename keys preserve numeric length, dots, zero suffix and normalization',()=>{
	for(const [name,key] of [['file1','file\x01\x01\x01\x021'],['file01','file\x01\x01\x01\x021\x01'],['file10','file\x01\x01\x01\x02:10'],['a.b','a\x01\x01\x01\x01b'],['a0b','a\x01\x01\x01\x020b'],['0','\x01\x01\x01\x02\x01'],['Ａ','A']])assert.equal(collateKeyForFilename(name,true),key);
});
test('upstream file mode, sizes and simple date formatting',()=>{
	const file=new ThunarFile(localLocation('/a'),{directory:false,size:1536,mtime:1,mode:0o100754});
	assert.equal(file.getModeString(),'-rwxr-xr--');assert.equal(file.getSizeStringFormatted(true),'1.5 KiB');
	assert.equal(file.getSizeInBytesString(),'1536');assert.equal(file.getSizeStringFormatted(false),'1.5 kB');
	const now=new Date(2026,10,25,12), yesterday=new Date(2026,10,24,15,2);
	assert.equal(humanizeFileTime(yesterday.getTime(),'THUNAR_DATE_STYLE_SIMPLE',null,now),'Yesterday');
	assert.equal(humanizeFileTime(yesterday.getTime(),'THUNAR_DATE_STYLE_SHORT',null,now),'Yesterday at 15:02:00');
	assert.equal(humanizeFileTime(0,'THUNAR_DATE_STYLE_SIMPLE',null,now),'Unknown');
});
test('column model loads upstream order and default visible columns',()=>{
	const p=defaults(),m=new ThunarColumnModel(p);
	assert.deepEqual(m.getColumnOrder().filter(c=>m.getColumnVisible(c)),['THUNAR_COLUMN_NAME','THUNAR_COLUMN_SIZE','THUNAR_COLUMN_TYPE','THUNAR_COLUMN_DATE_MODIFIED']);
	assert.equal(m.getColumnWidth('THUNAR_COLUMN_NAME'),200);
	assert.equal(zoomLevelToIconSize('THUNAR_ZOOM_LEVEL_38_PERCENT'),24);
	m.dispose();p.dispose();
});
test('model filters hidden and sorts directory first with numeric name ordering; snapshots preserve real identity',async()=>{
	const entries=['file10','file2','.hidden','Folder'];
	const fs={async readDir(){return entries},async stat(path){return {directory:path==='/home'||path.endsWith('/Folder'),size:1536,mtime:1}}};
	const cache=new ThunarFileCache(fs),dir=await cache.getForUri('/home'),folder=new ThunarFolder(dir,fs,cache),prefs=defaults(),model=new ThunarTreeViewModel(prefs);
	model.setFolder(folder);await folder.reload(false);
	assert.deepEqual(model.getFiles().map(f=>f.displayName),['Folder','file2','file10']);
	const rows=model.snapshot();
	assert.equal(rows[0].values[columns.indexOf('THUNAR_COLUMN_SIZE')],'');
	assert.equal(rows[1].values[columns.indexOf('THUNAR_COLUMN_SIZE')],'1.5 KiB');
	assert.equal(rows[1].uri,'file:///home/file2');
	model.dispose();folder.dispose();cache.dispose();prefs.dispose();
});
test('pattern selection uses visible names and returns reverse tree traversal order',async()=>{
	const entries=['Résumé.txt','resume.txt','Straße.txt','.hidden','😀.txt','[x].txt'];
	const fs={async readDir(){return entries},async stat(path){return {directory:path==='/home',size:1,mtime:1}}};
	const cache=new ThunarFileCache(fs),dir=await cache.getForUri('/home'),folder=new ThunarFolder(dir,fs,cache),prefs=defaults(),model=new ThunarTreeViewModel(prefs);
	model.setFolder(folder);await folder.reload(false);
	const matching=model.getFiles().filter(f=>['Résumé.txt','resume.txt'].includes(f.displayName)).map(f=>f.uri).reverse();
	assert.deepEqual(model.getPathsForPattern('resume*',false,false),matching);
	assert.deepEqual(model.getPathsForPattern('Résumé*',true,true),[localLocation('/home/Résumé.txt').uri]);
	assert.deepEqual(model.getPathsForPattern('STRASSE*',false,true),[localLocation('/home/Straße.txt').uri]);
	assert.deepEqual(model.getPathsForPattern('?.txt',true,true),[localLocation('/home/😀.txt').uri]);
	assert.deepEqual(model.getPathsForPattern('[x].txt',false,false),[localLocation('/home/[x].txt').uri]);
	assert.deepEqual(model.getPathsForPattern('.hidden',true,true),[]);
	assert.deepEqual(model.getPathsForPattern('\ud800',true,true),[]);
	model.dispose();folder.dispose();cache.dispose();prefs.dispose();
});
test('filename collation appends raw leading-zero count bytes and uses pinned full casefold',()=>{
	const {collateKeyBytes,compareByName}=require('../thunar-file.ts');
	assert.deepEqual([...collateKeyBytes('x'+'0'.repeat(150)+'1',true)],[120,1,1,1,2,49,150]);
	assert.deepEqual([...collateKeyBytes('x'+'0'.repeat(256)+'1',true)],[120,1,1,1,2,49]);
	const make=name=>new ThunarFile(localLocation('/'+name),{directory:false,size:1,mtime:1});
	// Cherokee full casefold maps lowercase to uppercase, not the reverse.
	const a=make('ꭰa'),b=make('Ꭰb');
	assert.equal(compareByName(a,b,false,true),-1);
	a.dispose();b.dispose();
});
