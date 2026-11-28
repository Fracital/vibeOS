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
