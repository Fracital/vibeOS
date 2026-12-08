// GtkFileChooserDialog save mode and GtkFileFilter, from GTK 3.24
// gtkfilechooserwidget.c (save_widgets_create, check_save_entry,
// gtk_file_chooser_widget_should_respond, should_respond_after_confirm_overwrite,
// confirm_dialog_should_accept_filename, new_folder_*), gtkfilechooserdialog.c
// (response_cb) and gtkfilefilter.c. terminal-window.c
// terminal_window_action_save_contents is the caller being matched.
const {test}=require('node:test');
const assert=require('node:assert/strict');
require('./dialogsDom.cjs');
const vgtk='../../../.parity/vgtk-tests/';
const C=require(vgtk+'widgets/chooser.js');
const {GtkFileChooserDialog,GtkFileChooserButton,GtkFileFilter,gtkFnmatch,contentTypeIsA,fileFilterAccepts}=C;

const LQ=String.fromCharCode(0x201c),RQ=String.fromCharCode(0x201d);
const flush=async()=>{for(let i=0;i<10;i++)await new Promise(r=>setImmediate(r));};
const file=(dir,name,extra={})=>({name,path:(dir==='/'?'':dir)+'/'+name,directory:false,size:1,mtime:0,...extra});
const folder=(dir,name)=>({...file(dir,name),directory:true});
const tree={
	'/':[folder('/','home')],
	'/home':[folder('/home','u')],
	'/home/u':[file('/home/u','notes.txt'),folder('/home/u','sub'),file('/home/u','pic.png',{mimeType:'image/png'}),file('/home/u','anim.gif',{mimeType:'image/gif'})],
	'/home/u/sub':[file('/home/u/sub','inner.log')],
};
// the worker side of terminal's list-directory request
function saveDialog(properties={},host={}){
	const mounted=[];
	const dialog=new GtkFileChooserDialog({title:'Save contents...',action:'save',modal:true,'destroy-with-parent':true,'do-overwrite-confirmation':true,...properties},
		{mount:d=>{mounted.push(d);document.body.append(d.element);return ()=>d.element.remove();},...host});
	const requests=[];
	dialog.connect('folder-requested',(_d,path,generation)=>{
		requests.push([path,generation]);
		if(tree[path])dialog.setDirectory(path,tree[path],generation);
		else dialog.setDirectoryError(path,'Error opening directory '+LQ+path+RQ+': No such file or directory',generation);
	});
	const responses=[];
	dialog.connect('response',(_d,id)=>responses.push(id));
	document.body.append(dialog.element);
	return {dialog,mounted,requests,responses};
}
const rows=dialog=>dialog.element.querySelectorAll('button').filter(b=>!b.closest('.dialog-action-area')&&!b.classList.contains('combo')&&b.textContent&&b.textContent!=='Up').map(b=>b.textContent);
const messageText=d=>d.element.querySelectorAll('span.g-label').map(s=>s.textContent).filter(Boolean);

test('save_widgets_create: a Name entry with a _Name: mnemonic above the listing, Save follows the name',()=>{
	const {dialog}=saveDialog();
	const entry=dialog.getLocationEntry();
	assert.ok(entry,'GTK_FILE_CHOOSER_ACTION_SAVE has the location entry');
	const grid=entry.parent;
	assert.equal(dialog.getContentArea().getChildren()[0],grid,'save widgets are packed first');
	const label=grid.getChildren()[0];
	assert.equal(label.getText(),'Name:');
	assert.equal(label.getMnemonicWidget(),entry);
	assert.equal(label.getMnemonicKeyval(),0x6e);
	const accept=dialog.getActionArea().getChildren().map(b=>[b.element.textContent,b.getProperty('sensitive')]);
	// the wasm GTK 3.24 save dialog maps with Save insensitive while Name
	// is empty (gtk_file_chooser_get_uris has nothing) and sensitive once
	// it has text
	assert.deepEqual(accept,[['Cancel',true],['Save',false]]);
	dialog.requestFolder('/home/u');
	assert.equal(dialog.getActionArea().getChildren()[1].getProperty('sensitive'),false);
	entry.setText('x.txt');
	assert.equal(dialog.getActionArea().getChildren()[1].getProperty('sensitive'),true);
	entry.setText('');
	assert.equal(dialog.getActionArea().getChildren()[1].getProperty('sensitive'),false);
	assert.deepEqual(rows(dialog),['notes.txt','sub','pic.png','anim.gif']);
	dialog.destroy();
});

test('set_current_name, set_current_folder and a new file name respond with the joined path',async()=>{
	const {dialog,responses,mounted}=saveDialog();
	dialog.setCurrentFolder('/home/u');
	dialog.setCurrentName('session.log');
	assert.equal(dialog.getCurrentName(),'session.log');
	assert.equal(dialog.getCurrentFolder(),'/home/u');
	dialog.response(-3);
	assert.deepEqual(responses,[],'response_cb stops the emission until the file check finishes');
	await flush();
	assert.deepEqual(responses,[-3]);
	assert.equal(mounted.length,0,'no confirmation for a file that does not exist');
	assert.equal(dialog.getFilename(),'/home/u/session.log');
	assert.equal(dialog.getUri(),'file:///home/u/session.log');
	dialog.response(-6);
	assert.deepEqual(responses,[-3,-6],'Cancel is not checked');
	dialog.destroy();
});

test('an existing file asks "A file named ... already exists" and only Replace responds',async()=>{
	const {dialog,responses,mounted}=saveDialog();
	dialog.requestFolder('/home/u');
	dialog.setCurrentName('notes.txt');
	dialog.response(-3);
	await flush();
	assert.equal(mounted.length,1);
	const question=mounted[0];
	assert.equal(question.getProperty('message-type'),'question');
	assert.equal(question.getProperty('text'),'A file named '+LQ+'notes.txt'+RQ+' already exists.  Do you want to replace it?');
	assert.equal(question.getProperty('secondary-text'),'The file already exists in '+LQ+'u'+RQ+'.  Replacing it will overwrite its contents.');
	assert.deepEqual(question.getActionArea().getChildren().map(b=>b.element.textContent),['Cancel','Replace']);
	assert.equal(question.getProperty('default-response'),-3);
	assert.deepEqual(responses,[]);
	question.response(-6);
	await flush();
	assert.deepEqual(responses,[],'Cancel in the question keeps the chooser open');
	assert.equal(question.element.isConnected,false,'the question dialog is unmapped and destroyed');
	dialog.response(-3);
	await flush();
	mounted[1].response(-3);
	await flush();
	assert.deepEqual(responses,[-3]);
	assert.equal(dialog.getFilename(),'/home/u/notes.txt');
	dialog.destroy();
});

test('confirm-overwrite can accept the filename or select again; no confirmation without do-overwrite-confirmation',async()=>{
	for(const [conf,expected] of [[C.GTK_FILE_CHOOSER_CONFIRMATION_ACCEPT_FILENAME,[-3]],[C.GTK_FILE_CHOOSER_CONFIRMATION_SELECT_AGAIN,[]]]){
		const {dialog,responses,mounted}=saveDialog();
		dialog.connect('confirm-overwrite',()=>conf);
		dialog.requestFolder('/home/u');dialog.setCurrentName('notes.txt');
		dialog.response(-3);await flush();
		assert.deepEqual(responses,expected);
		assert.equal(mounted.length,0);
		dialog.destroy();
	}
	const {dialog,responses,mounted}=saveDialog({'do-overwrite-confirmation':false});
	dialog.requestFolder('/home/u');dialog.setCurrentName('notes.txt');
	dialog.response(-3);await flush();
	assert.deepEqual(responses,[-3]);
	assert.equal(mounted.length,0);
	dialog.destroy();
});

test('an empty name, a folder name and a trailing slash change folders instead of responding',async()=>{
	const {dialog,responses}=saveDialog();
	dialog.requestFolder('/home/u');
	dialog.response(-3);await flush();
	assert.deepEqual(responses,[],'is_empty: ERROR_NO_FILENAME');
	assert.equal(document.activeElement,dialog.getLocationEntry().input,'the entry gets the focus');
	dialog.setCurrentName('sub');
	dialog.response(-3);await flush();
	assert.equal(dialog.getCurrentFolder(),'/home/u/sub','an existing folder is entered');
	assert.equal(dialog.getCurrentName(),'','change_folder_and_display_error clears the entry');
	dialog.setCurrentName('../');
	dialog.response(-3);await flush();
	assert.equal(dialog.getCurrentFolder(),'/home/u');
	dialog.setCurrentName('  /home/u/sub/new.txt  '.trim());
	dialog.response(-3);await flush();
	assert.deepEqual(responses,[-3],'an absolute path in the entry names its own folder');
	assert.equal(dialog.getFilename(),'/home/u/sub/new.txt');
	dialog.destroy();
});

test('a file under a non-folder and a missing parent show the GTK error messages',async()=>{
	const {dialog,responses,mounted}=saveDialog();
	dialog.requestFolder('/home/u');
	dialog.setCurrentName('notes.txt/x');
	dialog.response(-3);await flush();
	assert.equal(mounted.length,1);
	assert.equal(mounted[0].getProperty('message-type'),'error');
	assert.equal(mounted[0].getProperty('text'),'Cannot create a file under file:///home/u/notes.txt as it is not a folder');
	assert.equal(mounted[0].getProperty('secondary-text'),'You need to choose a valid filename.');
	mounted[0].response(-5);
	dialog.setCurrentName('missing/x');
	dialog.response(-3);await flush();
	assert.equal(mounted[1].getProperty('text'),'The folder contents could not be displayed');
	assert.deepEqual(responses,[]);
	dialog.destroy();
});

test('selecting a file row puts its name in the entry; double click confirms and a folder row is entered',async()=>{
	const {dialog,responses,mounted}=saveDialog();
	dialog.requestFolder('/home/u');
	const button=name=>dialog.element.querySelectorAll('button').find(b=>b.textContent===name);
	button('notes.txt').click();
	assert.equal(dialog.getCurrentName(),'notes.txt','update_chooser_entry');
	button('sub').click();
	assert.equal(dialog.getCurrentName(),'notes.txt','a folder does not change the name');
	dialog.response(-3);await flush();
	assert.equal(dialog.getCurrentFolder(),'/home/u/sub','RESPOND_OR_SWITCH enters the selected folder');
	button('inner.log').dispatchEvent(new Event('dblclick',{bubbles:true}));
	await flush();
	assert.equal(mounted.length,1,'the activated file exists, so it is confirmed');
	assert.equal(mounted[0].getProperty('secondary-text'),'The file already exists in '+LQ+'sub'+RQ+'.  Replacing it will overwrite its contents.');
	mounted[0].response(-3);await flush();
	assert.deepEqual(responses,[-3]);
	assert.equal(dialog.getFilename(),'/home/u/sub/inner.log');
	dialog.destroy();
});

test('queryInfo answers file existence when the host has it (hidden files included)',async()=>{
	const asked=[];
	const {dialog,mounted}=saveDialog({},{queryInfo:async path=>{asked.push(path);return path==='/home/u/.hidden'?file('/home/u','.hidden'):path==='/home/u'?folder('/home','u'):null;}});
	dialog.requestFolder('/home/u');
	dialog.setCurrentName('.hidden');
	dialog.response(-3);await flush();
	assert.deepEqual(asked,['/home/u/.hidden','/home/u']);
	assert.equal(mounted.length,1);
	dialog.destroy();
});

test('Create Folder: shown in save mode with makeDirectory, name checks, then the new folder opens',async()=>{
	const made=[];
	const {dialog}=saveDialog({},{makeDirectory:async path=>{made.push(path);tree[path]=[];}});
	assert.equal(dialog.getNewFolderButton().getProperty('visible'),true);
	assert.equal(dialog.getNewFolderButton().getProperty('tooltip-text'),'Create Folder');
	dialog.requestFolder('/home/u');
	dialog.getNewFolderButton().element.click();
	const {entry,create,error}=dialog.getNewFolderWidgets();
	const check=async(name,message,sensitive)=>{entry.setText(name);await flush();assert.equal(error.getText(),message,name);assert.equal(create.getProperty('sensitive'),sensitive,name);};
	await check('.','A folder cannot be called '+LQ+'.'+RQ,false);
	await check('..','A folder cannot be called '+LQ+'..'+RQ,false);
	await check('a/b','Folder names cannot contain '+LQ+'/'+RQ,false);
	await check('sub','A folder with that name already exists',false);
	await check('notes.txt','A file with that name already exists',false);
	await check(' lead','Folder names should not begin with a space',true);
	await check('.cache','Folder names starting with a '+LQ+'.'+RQ+' are hidden',true);
	await check('logs','',true);
	create.element.click();await flush();
	assert.deepEqual(made,['/home/u/logs']);
	assert.equal(dialog.getCurrentFolder(),'/home/u/logs');
	dialog.destroy();
	const open=new GtkFileChooserDialog({action:'open'},{makeDirectory:async()=>{}});
	assert.equal(open.getNewFolderButton().getProperty('visible'),false,'never in open mode');
	const noHost=new GtkFileChooserDialog({action:'save'});
	assert.equal(noHost.getNewFolderButton(),undefined,'absent without g_file_make_directory');
	open.destroy();noHost.destroy();
});

test('open mode keeps its existing widgets and response semantics',()=>{
	const dialog=new GtkFileChooserDialog({action:'open'});
	const responses=[];
	dialog.connect('response',(_d,id)=>responses.push(id));
	assert.equal(dialog.getLocationEntry(),undefined);
	assert.deepEqual(dialog.getActionArea().getChildren().map(b=>[b.element.textContent,b.getProperty('sensitive')]),[['Cancel',true],['Open',false]]);
	dialog.connect('folder-requested',(_d,path,generation)=>dialog.setDirectory(path,tree[path]??[],generation));
	dialog.requestFolder('/home/u');
	dialog.element.querySelectorAll('button').find(b=>b.textContent==='notes.txt').click();
	assert.equal(dialog.getFilename(),'/home/u/notes.txt');
	dialog.response(-3);
	assert.deepEqual(responses,[-3]);
	dialog.destroy();
});

test('_gtk_fnmatch and g_content_type_is_a as GtkFileFilter rules use them',()=>{
	assert.equal(gtkFnmatch('*','.bashrc'),true,'no_leading_period is FALSE');
	assert.equal(gtkFnmatch('*.png','a.png'),true);
	assert.equal(gtkFnmatch('*.png','a.PNG'),false,'case sensitive');
	assert.equal(gtkFnmatch('?.[ch]','x.c'),true);
	assert.equal(gtkFnmatch('[!a]*','abc'),false);
	assert.equal(gtkFnmatch('\\*','*'),true);
	assert.equal(contentTypeIsA('image/png','image/*'),true);
	assert.equal(contentTypeIsA('text/x-csrc','text/plain'),true);
	assert.equal(contentTypeIsA('image/png','text/plain'),false);
	const images=new GtkFileFilter();
	images.addPixbufFormats();
	assert.equal(images.getNeeded(),C.GTK_FILE_FILTER_MIME_TYPE);
	assert.equal(fileFilterAccepts(images,file('/','a.png',{mimeType:'image/png'})),true);
	assert.equal(fileFilterAccepts(images,file('/','a.jpg',{mimeType:'image/jpeg'})),false,'the wasm gdk-pixbuf has no JPEG loader');
	assert.equal(fileFilterAccepts(images,file('/','a.png')),false,'without a content type a MIME rule cannot match');
	assert.equal(fileFilterAccepts(images,folder('/','dir')),true,'folders are never filtered');
	assert.deepEqual(C.GDK_PIXBUF_FORMATS.flatMap(f=>f.mimeTypes),['image/png','image/gif']);
});

test('terminal background image filters: All Files, Image Files as the current filter, the combo switches',()=>{
	// terminal-preferences-dialog.c: add_filter (All Files), add_filter and
	// set_filter (Image Files)
	const button=new GtkFileChooserButton({title:'Select a Background Image',action:'open'});
	const all=new GtkFileFilter();all.setName('All Files');all.addPattern('*');
	const images=new GtkFileFilter();images.setName('Image Files');images.addPixbufFormats();
	button.addFilter(all);
	assert.equal(button.getFilter(),all,'the first filter becomes current');
	button.addFilter(images);button.setFilter(images);
	assert.deepEqual(button.listFilters(),[all,images]);
	const dialog=new GtkFileChooserDialog({action:'open',title:'Select a Background Image'});
	button.attachDialog(dialog);
	assert.equal(dialog.getFilter(),images);
	const combo=dialog.getFilterCombo();
	assert.equal(combo.getActiveText(),'Image Files');
	assert.equal(combo.parent.getProperty('visible'),true,'show_filters');
	dialog.connect('folder-requested',(_d,path,generation)=>dialog.setDirectory(path,tree[path]??[],generation));
	dialog.requestFolder('/home/u');
	assert.deepEqual(rows(dialog),['sub','pic.png','anim.gif']);
	combo.setProperty('active',0);
	assert.equal(dialog.getFilter(),all);
	assert.equal(button.getFilter(),all,'the dialog filter is the button filter');
	assert.deepEqual(rows(dialog),['notes.txt','sub','pic.png','anim.gif']);
	dialog.removeFilter(all);
	assert.equal(dialog.getFilter(),images);
	dialog.removeFilter(images);
	assert.equal(dialog.getFilter(),null);
	assert.equal(combo.parent.getProperty('visible'),false);
	const plain=new GtkFileChooserDialog({action:'open'});
	assert.equal(plain.getFilterCombo(),undefined,'no filters, no combo in the DOM');
	dialog.destroy();plain.destroy();
});

test('GtkFileFilter.toAcceptAttribute translates globs, MIME types, pixbuf formats and wildcards',()=>{
	const disk=new GtkFileFilter();
	disk.addPattern('*.iso');disk.addPattern('*.ISO');disk.addPattern('*.img');disk.addPattern('*.vdi');
	assert.equal(disk.toAcceptAttribute(),'.iso,.img,.vdi');
	const images=new GtkFileFilter();
	images.addMimeType('image/*');
	assert.equal(images.toAcceptAttribute(),'image/*');
	const pixbuf=new GtkFileFilter();
	pixbuf.addPixbufFormats();
	assert.equal(pixbuf.toAcceptAttribute(),'image/png,.png,image/gif,.gif');
	const all=new GtkFileFilter();
	all.addPattern('*.txt');all.addPattern('*');
	assert.equal(all.toAcceptAttribute(),'');
});

test('Upload button: shown next to Open/Select with writeFile, hidden in save mode, writes/selects and falls back on read-only',async()=>{
	const files=new Map();
	const dirs=new Set(['/','/home','/home/user','/home/user/Downloads','/readonly','/tmp']);
	const listDir=dir=>{
		const prefix=dir==='/'?'/':dir+'/';
		const out=[];
		for(const d of dirs){
			if(d===dir||!d.startsWith(prefix))continue;
			const rest=d.slice(prefix.length);
			if(!rest.includes('/'))out.push(folder(dir,rest));
		}
		for(const [p,bytes] of files.entries()){
			if(!p.startsWith(prefix))continue;
			const rest=p.slice(prefix.length);
			if(!rest.includes('/'))out.push(file(dir,rest,{size:bytes.byteLength}));
		}
		return out;
	};
	const host={
		makeDirectory:async p=>{dirs.add(p);},
		writeFile:async(p,data)=>{
			if(p.startsWith('/readonly/'))throw new Error('EROFS: read-only file system');
			files.set(p,new Uint8Array(data));
		},
	};
	const save=new GtkFileChooserDialog({action:'save'},host);
	assert.equal(save.getUploadButton().getProperty('visible'),false,'Upload hidden in save mode');
	save.destroy();

	const dialog=new GtkFileChooserDialog({action:'open','select-multiple':true},host);
	assert.equal(dialog.getUploadButton().getProperty('visible'),true,'Upload visible in open mode');
	assert.deepEqual(
		dialog.getActionArea().getChildren().map(b=>b.element.textContent),
		['Cancel','Upload...','Open']
	);
	dialog.connect('folder-requested',(_d,path,generation)=>dialog.setDirectory(path,listDir(path),generation));
	dialog.requestFolder('/home/user');

	const mockFile=(name,text,relPath='')=>({
		name,
		webkitRelativePath:relPath,
		arrayBuffer:async()=>new TextEncoder().encode(text).buffer,
	});
	await dialog.uploadFiles([mockFile('hello.txt','hi'),mockFile('data.iso','iso-bytes')]);
	await flush();
	assert.equal(files.has('/home/user/hello.txt'),true);
	assert.equal(files.has('/home/user/data.iso'),true);
	assert.deepEqual(dialog.getFilenames().sort(),['/home/user/data.iso','/home/user/hello.txt']);
	assert.equal(dialog.getActionArea().getChildren()[2].getProperty('sensitive'),true);

	// Read-only current directory falls back to /home/user/Downloads
	dialog.requestFolder('/readonly');
	await dialog.uploadFiles([mockFile('fallback.txt','ok')]);
	await flush();
	assert.equal(files.has('/home/user/Downloads/fallback.txt'),true);
	assert.equal(dialog.getCurrentFolder(),'/home/user/Downloads');
	assert.deepEqual(dialog.getFilenames(),['/home/user/Downloads/fallback.txt']);
	dialog.destroy();

	// Folder mode uploads nested directory structure and selects the uploaded folder
	const folderDialog=new GtkFileChooserDialog({action:'select-folder'},host);
	folderDialog.connect('folder-requested',(_d,path,generation)=>folderDialog.setDirectory(path,listDir(path),generation));
	folderDialog.requestFolder('/home/user');
	await folderDialog.uploadFiles([mockFile('a.txt','1','myproj/sub/a.txt')]);
	await flush();
	assert.equal(dirs.has('/home/user/myproj/sub'),true);
	assert.equal(files.has('/home/user/myproj/sub/a.txt'),true);
	folderDialog.destroy();

	// Failing write surfaces inline error status instead of swallowing
	const failDialog=new GtkFileChooserDialog({action:'open'},{
		writeFile:async()=>{throw new Error('ENOSPC: no space left');},
	});
	failDialog.connect('folder-requested',(_d,path,generation)=>failDialog.setDirectory(path,[],generation));
	failDialog.requestFolder('/home/user');
	await failDialog.uploadFiles([mockFile('big.bin','x')]);
	await flush();
	const status=failDialog.element.querySelector('.g-filechooser-status');
	assert.ok(status&&status.classList.contains('error'),'error class set on status bar');
	assert.match(status.textContent,/ENOSPC/);
	failDialog.destroy();
});

test('fileChooserCss inherits theme font without hardcoded px font-size rules',()=>{
	const style=document.head.querySelector('style[data-vgtk-file-chooser]');
	assert.ok(style,'chooser style injected');
	assert.equal(/font-size\s*:\s*\d/.test(style.textContent),false,'no hardcoded px font-size rules');
});
