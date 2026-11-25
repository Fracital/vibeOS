const assert=require('node:assert/strict');
const {test}=require('node:test');
const {parseHelper,helperCommands,HelperDatabase}=require('../../../../.parity/settings-tests/xfce/settings/mime/xfce-mime-helper.js');
const {mimeUser,mimeModel,filterMime}=require('../../../../.parity/settings-tests/xfce/settings/mime/xfce-mime-window.js');
const descriptor='[Desktop Entry]\nType=X-XFCE-Helper\nX-XFCE-Category=FileManager\nName=Thunar\nName[de]=Dateien\nX-XFCE-Binaries=missing;thunar;\nX-XFCE-Commands=%B;\nX-XFCE-CommandsWithParameter=%B "%s";\n';
test('helper parses category, locale, first executable and three upstream command sets',async()=>{
 const h=await parseHelper('thunar',descriptor,'de_DE.UTF-8',async name=>name==='thunar'?'/usr/bin/thunar':undefined);
 assert.equal(h.name,'Dateien');
 assert.deepEqual(helperCommands(h),['/usr/bin/thunar']);
 assert.deepEqual(helperCommands(h,'--help'),['/usr/bin/thunar --help']);
 assert.deepEqual(helperCommands(h,'mailto:a@example.org'),['/usr/bin/thunar "a@example.org"']);
 assert.equal(await parseHelper('thunar',descriptor,'C',async()=>undefined),undefined);
});
test('helper database uses guest XDG dirs, category checks, old Thunar migration',async()=>{
 const files=new Map([['/usr/share/xfce4/helpers/thunar.desktop',descriptor],['/etc/xdg/xfce4/helpers.rc','FileManager=Thunar\n']]);
 const fs={async readFile(p){if(!files.has(p))throw Error('missing');return new TextEncoder().encode(files.get(p));},async readDir(p){if(p==='/usr/share/xfce4/helpers')return ['thunar.desktop'];throw Error('missing');},async stat(p){if(p==='/usr/bin/thunar')return {executable:true,directory:false};throw Error('missing');}};
 const db=new HelperDatabase(fs,{HOME:'/home/test',PATH:'/usr/bin'});
 assert.equal((await db.getDefault('FileManager')).id,'thunar');
 assert.equal(await db.lookup('MailReader','thunar'),undefined);
 assert.equal((await db.getAll('FileManager')).length,1);
 assert.equal(await db.lookup('FileManager','../escape'),undefined);
});
test('mime rows are sorted, mark both user association groups and ignore removed group',async()=>{
 const user=mimeUser('[Added Associations]\ntext/plain=a.desktop;\n[Default Applications]\nimage/png=b.desktop;\n[Removed Associations]\ntext/html=c.desktop;');
 const rows=await mimeModel(['text/plain','image/png','text/html'],user,async t=>t==='text/plain'?'Mousepad':undefined);
 assert.deepEqual(rows.map(r=>[r.type,r.userSet]),[['image/png',true],['text/html',false],['text/plain',true]]);
 assert.equal(filterMime(rows,'TEXT').length,2);
});
test('helper preference writes clear dismissed flags and match upstream MIME groups',()=>{
 const {updateHelperPreference,updateHelperAssociations}=require('../../../../.parity/settings-tests/xfce/settings/mime/xfce-mime-helper.js');
 assert.equal(updateHelperPreference('FileManager=old\nFileManagerDismissed=true\nMailReader=mail\n','FileManager','thunar'),'MailReader=mail\nFileManager=thunar\n');
 const desktop='[Desktop Entry]\nX-XFCE-MimeType=inode/directory;x-scheme-handler/file;\n';
 const changed=updateHelperAssociations('[Added Associations]\ntext/plain=foo.desktop;\nx-scheme-handler/file=old.desktop;\n','FileManager',desktop,false);
 assert.ok(changed.includes('inode/directory=xfce4-file-manager.desktop;'));
 assert.ok(changed.includes('text/plain=foo.desktop;'));
 assert.ok(!changed.includes('x-scheme-handler/file=xfce4-file-manager.desktop;'));
 const reset=updateHelperAssociations(changed,'FileManager',desktop,true);
 assert.ok(!reset.includes('inode/directory='));assert.ok(reset.includes('text/plain=foo.desktop;'));
 assert.equal(updateHelperAssociations(changed,'TerminalEmulator',desktop,false),changed);
});
