const {test}=require('node:test');
const assert=require('node:assert/strict');
const {GuestGarcon}=require('../../../.parity/vgtk-tests/platform/guestDesktop.js');
const root='/usr/share/applications/';
const entry=(name,category='')=>`[Desktop Entry]\nType=Application\nName=${name}\nExec=/usr/bin/true\nCategories=${category};\n`;
function menuFixture(layout){
 const files=new Map([
  [root+'about.desktop',entry('About')],[root+'logout.desktop',entry('Log Out')],[root+'run.desktop',entry('Run')],[root+'browser.desktop',entry('Browser')],[root+'tools.desktop',entry('Editor','Tools')],[root+'misc.desktop',entry('Math')],
  ['/menu.xml',`<Menu><Name>Root</Name><Include><All/></Include><Exclude><Category>Tools</Category></Exclude><Menu><Name>Tools</Name><Directory>tools.directory</Directory><Include><Category>Tools</Category></Include></Menu>${layout}</Menu>`],
  ['/usr/share/desktop-directories/tools.directory','[Desktop Entry]\nName=Code tools\n'],
 ]);
 const fs={readDir:async path=>{const prefix=path+'/';const names=[...files.keys()].filter(p=>p.startsWith(prefix)).map(p=>p.slice(prefix.length).split('/')[0]);if(!names.length)throw Error('ENOENT');return [...new Set(names)];},stat:async path=>{if(!files.has(path))throw Error('ENOENT');return {directory:false};},readFile:async path=>{if(!files.has(path))throw Error('ENOENT');return new TextEncoder().encode(files.get(path));}};
 return new GuestGarcon(fs,{HOME:'/home/user',XDG_DATA_DIRS:'/usr/share',LANG:'C'});
}
const names=tree=>tree.children.map(n=>n.kind==='item'?n.entry.id:n.kind==='menu'?n.name:'|');
test('Merge all reserves explicitly named files and menus before and after the merge',async()=>{
 const g=menuFixture('<Layout><Filename>run.desktop</Filename><Separator/><Merge type="all"/><Separator/><Filename>about.desktop</Filename><Menuname>Tools</Menuname><Filename>logout.desktop</Filename></Layout>');
 assert.deepEqual(names(await g.load('/menu.xml')),['run.desktop','|','browser.desktop','misc.desktop','|','about.desktop','Code tools','logout.desktop']);g.dispose();
});
test('Merge all sorts remaining menus and files together, typed merges reserve later names',async()=>{
 const all=menuFixture('<Layout><Merge type="all"/><Filename>logout.desktop</Filename><Filename>about.desktop</Filename></Layout>');
 assert.deepEqual(names(await all.load('/menu.xml')),['browser.desktop','Code tools','misc.desktop','run.desktop','logout.desktop','about.desktop']);all.dispose();
 const typed=menuFixture('<Layout><Merge type="files"/><Separator/><Merge type="menus"/><Separator/><Filename>about.desktop</Filename><Menuname>Tools</Menuname></Layout>');
 assert.deepEqual(names(await typed.load('/menu.xml')),['browser.desktop','logout.desktop','misc.desktop','run.desktop','|','about.desktop','Code tools']);typed.dispose();
});
test('pool loads keep NoDisplay, Hidden and ShowIn entries for the caller to filter',async()=>{
 const g=menuFixture('');
 const fs=g['fs'];const read=fs.readFile,dir=fs.readDir,stat=fs.stat;
 const extra=new Map([[root+'demo.desktop',entry('Demo')+'NoDisplay=true\n'],[root+'gone.desktop',entry('Gone')+'Hidden=true\n'],[root+'kde.desktop',entry('Kde')+'OnlyShowIn=KDE;\n']]);
 fs.readFile=async path=>extra.has(path)?new TextEncoder().encode(extra.get(path)):read(path);
 fs.stat=async path=>extra.has(path)?{directory:false}:stat(path);
 fs.readDir=async path=>path==='/usr/share/applications'?[...await dir(path),...[...extra.keys()].map(p=>p.slice(root.length))]:dir(path);
 const shown=names(await g.load('/menu.xml'));
 assert.ok(!shown.includes('demo.desktop')&&!shown.includes('gone.desktop')&&!shown.includes('kde.desktop'));
 const pool=names(await g.load('/menu.xml',{pool:true}));
 for(const id of ['demo.desktop','gone.desktop','kde.desktop'])assert.ok(pool.includes(id),id);
 g.dispose();
});
test('pool includes directory metadata, directory-less menus and items omitted from the layout',async()=>{
 const g=menuFixture('<Layout><Filename>about.desktop</Filename></Layout>');
 const fs=g['fs'],read=fs.readFile;
 fs.readFile=async path=>{
  if(path==='/usr/share/desktop-directories/tools.directory')return new TextEncoder().encode('[Desktop Entry]\nName=Code tools\nNoDisplay=true\nOnlyShowIn=XFCE;KDE;\nNotShowIn=GNOME;\n');
  return read(path);
 };
 assert.deepEqual(names(await g.load('/menu.xml')),['about.desktop']);
 const pool=await g.load('/menu.xml',{pool:true});
 assert.equal(pool.directory,null);
 assert.ok(names(pool).includes('run.desktop'));
 const tools=pool.children.find(n=>n.kind==='menu');
 assert.equal(tools.name,'Code tools');
 assert.equal(tools.directory.noDisplay,true);
 assert.deepEqual(tools.directory.onlyShowIn,['XFCE','KDE']);
 assert.deepEqual(tools.directory.notShowIn,['GNOME']);
 assert.deepEqual(names(tools),['tools.desktop']);
 g.dispose();
});
test('Garcon subscribes to .directory edits and releases the watch with the last listener',()=>{
 const g=menuFixture(''),watches=new Map();
 g['fs'].watch=(path,callback)=>{watches.set(path,callback);return()=>watches.delete(path);};
 let calls=0;const stop=g.subscribe(()=>calls++);
 assert.ok(watches.has('/home/user/.local/share/desktop-directories'));
 watches.get('/usr/share/desktop-directories')();
 assert.equal(calls,1);
 stop();
 assert.equal(watches.size,0);
 g.dispose();
});
test('menu loads report the resolved .directory, and null when garcon_menu_get_directory is NULL',async()=>{
 const g=menuFixture('');
 const tree=await g.load('/menu.xml');
 assert.equal(tree.directory,null);
 assert.equal(tree.children.find(n=>n.kind==='menu').directory.hidden,false);
 const fs=g['fs'];const read=fs.readFile;
 // garcon_menu_directory_new: a .directory without Name is not found
 fs.readFile=async path=>path.endsWith('/tools.directory')?new TextEncoder().encode('[Desktop Entry]\nIcon=x\n'):read(path);
 const unnamed=await g.load('/menu.xml');
 assert.equal(unnamed.children.find(n=>n.kind==='menu').directory,null);
 g.dispose();
});
