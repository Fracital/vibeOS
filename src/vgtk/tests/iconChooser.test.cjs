// XfceIconChooserDialog and XfceIconChooserModel (libxfce4ui 4.21
// xfce-icon-chooser-dialog.c, xfce-icon-chooser-model.c) with the GTK 3.24
// gtk_icon_theme_list_icons and lookup they use, over a fake guest theme.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {installChoosersDom}=require('./choosersDom.cjs');
installChoosersDom();
const model=require('../../../.parity/vgtk-tests/widgets/xfce/iconChooserModel.js');
const {XfceIconChooserDialog,xfceIconChooserDialogNew,pixbufFormatMatches}=require('../../../.parity/vgtk-tests/widgets/xfce/iconChooserDialog.js');
const {XFCE_ICON_CHOOSER_CONTEXT_ALL:ALL,XFCE_ICON_CHOOSER_CONTEXT_FILE:FILE,XFCE_ICON_CHOOSER_CONTEXT_NO_ICON:NO_ICON,
	XFCE_ICON_CHOOSER_CONTEXT_APPLICATIONS:APPS,XFCE_ICON_CHOOSER_CONTEXT_ACTIONS:ACTIONS,XFCE_ICON_CHOOSER_CONTEXT_OTHER:OTHER}=model;

// files: path -> contents, or {link:target}; directories are implied
function fakeFs(files){
	const dirs=new Set();
	for(const path of Object.keys(files))for(let p=path;p.lastIndexOf('/')>0;){p=p.slice(0,p.lastIndexOf('/'));dirs.add(p);}
	const enoent=path=>Object.assign(Error('ENOENT '+path),{code:'ENOENT'});
	return {
		async readFile(path){const f=files[path];if(typeof f!=='string')throw enoent(path);return new TextEncoder().encode(f);},
		async readDir(path){if(!dirs.has(path))throw enoent(path);const out=new Set();for(const p of [...Object.keys(files),...dirs])if(p.startsWith(path+'/')&&!p.slice(path.length+1).includes('/'))out.add(p.slice(path.length+1));return [...out];},
		async stat(path){if(dirs.has(path))return {size:0,mtime:0,directory:true};if(path in files)return {size:1,mtime:0,directory:false};throw enoent(path);},
		async lstat(path){const f=files[path];if(f===undefined)return this.stat(path);return {size:1,mtime:0,directory:false,symlink:typeof f==='object'};},
		async readlink(path){const f=files[path];if(typeof f!=='object')throw enoent(path);return f.link;},
	};
}
const index=(dirs,inherits)=>'[Icon Theme]\nName=T\n'+(inherits?'Inherits='+inherits+'\n':'')+'Directories='+dirs.map(d=>d[0]).join(',')+'\n'+dirs.map(([d,ctx,size,type])=>'\n['+d+']\nSize='+size+'\n'+(ctx?'Context='+ctx+'\n':'')+(type?'Type='+type+'\n':'')).join('');
const roots=['/home/u/.icons','/usr/share/icons','/usr/share/pixmaps'];
const theme=fakeFs({
	'/usr/share/icons/Test/index.theme':index([['48x48/apps','Applications',48],['48x48/actions','Actions',48],['scalable/apps','Applications',48,'Scalable']],'hicolor'),
	'/usr/share/icons/Test/48x48/apps/terminal.png':'',
	'/usr/share/icons/Test/48x48/apps/utilities-terminal.png':{link:'terminal.png'},
	'/usr/share/icons/Test/scalable/apps/terminal.svg':'',
	'/usr/share/icons/Test/48x48/actions/edit-copy.png':'',
	'/usr/share/icons/Test/48x48/actions/edit-copy-symbolic.symbolic.png':'',
	'/usr/share/icons/Test/48x48/actions/README':'',
	'/usr/share/icons/hicolor/index.theme':index([['48x48/apps','Applications',48],['48x48/status','Status',48]]),
	'/usr/share/icons/hicolor/48x48/apps/firefox.png':'',
	'/usr/share/icons/hicolor/48x48/status/dialog-warning.png':'',
	'/usr/share/pixmaps/xfce4-logo.png':'',
	'/usr/share/pixmaps/notes.txt':'',
});

test('gtk_icon_theme_list_icons: all directories and unthemed icons, or one context',async()=>{
	const idx=await model.loadIconThemeIndex(theme,roots,'Test');
	assert.deepEqual(idx.themes.map(t=>t.name),['Test','hicolor']);
	assert.deepEqual(model.listIcons(idx).sort(),['dialog-warning','edit-copy','edit-copy-symbolic','firefox','terminal','utilities-terminal','xfce4-logo']);
	assert.deepEqual(model.listIcons(idx,'Applications').sort(),['firefox','terminal','utilities-terminal']);
	assert.deepEqual(model.listIcons(idx,'Emotes'),[]);
	// 48 px prefers the fixed 48 directory over the scalable one
	assert.equal(model.lookupIconFilename(idx,'terminal',48),'/usr/share/icons/Test/48x48/apps/terminal.png');
	assert.equal(model.lookupIconFilename(idx,'xfce4-logo',48),'/usr/share/pixmaps/xfce4-logo.png');
	assert.equal(model.lookupIconFilename(idx,'missing',48),undefined);
});

test('xfce_icon_chooser_model: sorted items, contexts, symlinks merged, symbolic names skipped',async()=>{
	const items=await model.xfceIconChooserModelLoad(theme,roots,'Test');
	assert.deepEqual(items,[
		{iconName:'dialog-warning',context:model.XFCE_ICON_CHOOSER_CONTEXT_STATUS},
		{iconName:'edit-copy',context:ACTIONS},
		{iconName:'firefox',context:APPS},
		{iconName:'terminal',context:APPS,otherNames:['utilities-terminal']},
		{iconName:'xfce4-logo',context:OTHER},
	]);
	const cached=model.xfceIconChooserModelGetForIconTheme(theme,roots,'Test');
	assert.equal(model.xfceIconChooserModelGetForIconTheme(theme,roots,'Test'),cached);
	model.xfceIconChooserModelThemeChanged();
	assert.notEqual(model.xfceIconChooserModelGetForIconTheme(theme,roots,'Test'),cached);
});

async function dialog(){
	const d=xfceIconChooserDialogNew('Select An Icon',true,[['Cancel',-6],['OK',-5]]);
	d.setDefaultResponse(-5);
	const requests=[];
	d.connect('icons-requested',(_s,names)=>requests.push(names));
	d.setModel(await model.xfceIconChooserModelLoad(theme,roots,'Test'));
	return {d,requests};
}
const names=d=>d.iconChooser.getProperty('model').getRows().map(iter=>d.iconChooser.getProperty('model').get(iter,0));
const okButton=d=>d.getActionArea().getChildren().find(b=>b.getProperty('label')==='OK');

test('the context combo: 18 rows, separators at the "#" titles, All Icons by default',async()=>{
	const {d}=await dialog();
	assert.equal(d.getProperty('modal'),true);
	assert.equal(d.getProperty('default-width'),780);
	assert.equal(d.combo.select.options.length,18);
	assert.deepEqual([...d.combo.select.options].filter(o=>o.disabled).map(o=>o.index),[12,14,16]);
	assert.equal(d.combo.getProperty('active'),ALL);
	assert.equal(d.filterEntry.getProperty('visible'),true);
	assert.deepEqual(names(d),['dialog-warning','edit-copy','firefox','terminal','xfce4-logo']);
	d.combo.setProperty('active',APPS);
	assert.deepEqual(names(d),['firefox','terminal']);
	d.combo.setProperty('active',NO_ICON);
	assert.equal(d.iconChooser.getProperty('visible'),false);
	assert.equal(d.filterEntry.getProperty('visible'),false);
	assert.equal(d.getIcon(),'');
	assert.equal(okButton(d).getProperty('sensitive'),true);
});

test('the search entry filters case-folded names and enables its clear icon',async()=>{
	const {d}=await dialog();
	d.filterEntry.setText('TERM');
	d.entryChanged();
	assert.deepEqual(names(d),['terminal']);
	assert.equal(d.filterEntry.getIconSensitive('secondary'),true);
	d.filterEntry.setText('');
	d.entryChanged();
	assert.equal(names(d).length,5);
	assert.equal(d.filterEntry.getIconSensitive('secondary'),false);
});

test('icon URLs are requested for the rows and set into the pixbuf column',async()=>{
	const {d,requests}=await dialog();
	assert.deepEqual(requests,[['dialog-warning','edit-copy','firefox','terminal','xfce4-logo']]);
	d.setIconUrls({terminal:'blob:terminal'});
	const store=d.iconChooser.getProperty('model');
	assert.equal(store.get(store.getRows()[3],1),'blob:terminal');
	// a refilter asks only for names not requested before
	d.combo.setProperty('active',APPS);
	assert.equal(requests.length,1);
	assert.equal(store.get(store.getRows()[1],1),'blob:terminal');
});

test('get_icon and set_icon: names, other names, context switch, OK sensitivity',async()=>{
	const {d}=await dialog();
	assert.equal(d.getIcon(),undefined);
	assert.equal(okButton(d).getProperty('sensitive'),false);
	d.combo.setProperty('active',ACTIONS);
	// utilities-terminal is a symlink name of terminal (Applications)
	assert.equal(d.setIcon('utilities-terminal'),true);
	assert.equal(d.combo.getProperty('active'),APPS);
	assert.equal(d.getIcon(),'terminal');
	assert.equal(okButton(d).getProperty('sensitive'),true);
	assert.equal(d.setIcon('no-such-icon'),false);
	const responses=[];d.connect('response',(_s,r)=>responses.push(r));
	d.iconChooser.emit('item-activated',[1]);
	assert.deepEqual(responses,[-5]);
});

test('a named icon set before the model arrives is selected once it does',async()=>{
	const d=xfceIconChooserDialogNew('Select An Icon',undefined,[['OK',-5]]);
	assert.equal(d.setIcon('firefox'),false);
	d.setModel(await model.xfceIconChooserModelLoad(theme,roots,'Test'));
	assert.equal(d.getIcon(),'firefox');
});

test('Image Files: set_icon with a path, the guest listing and the pixbuf filter',()=>{
	const d=new XfceIconChooserDialog({title:'Icon',visible:true});
	d.addButton('OK',-5);
	const folders=[];
	d.fileChooser.connect('folder-requested',(_s,path,generation)=>folders.push([path,generation]));
	assert.equal(d.setIcon('/usr/share/pixmaps/xfce4-logo.png'),true);
	assert.equal(d.combo.getProperty('active'),FILE);
	assert.equal(d.fileChooser.getProperty('visible'),true);
	assert.equal(d.iconChooser.getProperty('visible'),false);
	assert.equal(d.filterEntry.getProperty('visible'),false);
	assert.deepEqual(folders.map(f=>f[0]),['/usr/share/pixmaps']);
	const entry=(name,directory=false)=>({name,path:'/usr/share/pixmaps/'+name,size:1,mtime:0,directory});
	d.fileChooser.setDirectory('/usr/share/pixmaps',[entry('sub',true),entry('notes.txt'),entry('xfce4-logo.png')],folders[0][1]);
	assert.deepEqual(d.fileChooser.element.querySelectorAll('button').map(b=>b.textContent).filter(t=>t!=='Up'&&t!=='Image Files'),['sub','xfce4-logo.png']);
	assert.equal(d.getIcon(),'/usr/share/pixmaps/xfce4-logo.png');
	assert.equal(d.getActionArea().getChildren()[0].getProperty('sensitive'),true);
	assert.equal(pixbufFormatMatches({name:'a.SVG'}),true);
	assert.equal(pixbufFormatMatches({name:'a.txt'}),false);
	assert.equal(pixbufFormatMatches({name:'a.txt',mimeType:'image/png'}),true);
});

test('the first present asks for the model and opens DATADIR/pixmaps',()=>{
	const d=new XfceIconChooserDialog({title:'Icon',visible:true});
	const events=[];
	d.connect('model-requested',()=>events.push('model'));
	d.fileChooser.connect('folder-requested',(_s,path)=>events.push(path));
	d.present();d.present();
	assert.deepEqual(events,['model','/usr/share/pixmaps']);
});
