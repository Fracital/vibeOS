// terminal-preferences-dialog.c behavior of preferences-dialog.view.ts:
// every g_object_bind_property against upstream, widget <-> property
// transfer both ways, the hand-written handlers (geometry, palette,
// background file, encoding, resets, presets) and the colorscheme files.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {installDom} from './dialogs.test-env.mjs';
installDom();
const m=await import('./preferences-dialog.view.ts');
const {GObject}=await import('../../vgtk/object.ts');
const {GtkCheckButton}=await import('../../vgtk/widgets/checkButton.ts');
const {GtkComboBoxText}=await import('../../vgtk/widgets/misc.ts');
const {GtkComboBox}=await import('../../vgtk/widgets/comboBox.ts');
const {GtkSpinButton}=await import('../../vgtk/widgets/spinButton.ts');
const {GtkScale}=await import('../../vgtk/widgets/scale.ts');
const {GtkEntry}=await import('../../vgtk/widgets/entry.ts');
const {GtkColorButton}=await import('../../vgtk/widgets/colorButton.ts');
const {GtkFontButton}=await import('../../vgtk/widgets/fontButton.ts');
const {XfceShortcutsEditor}=await import('../../vgtk/widgets/xfceShortcutsEditor.ts');
const {gtkAcceleratorParse}=await import('../../vgtk/widgets/gtkAccelerator.ts');
const w=await import('./window.ts');

const UPSTREAM='/home/dev/src/vibeos/.claude/upstream-src/xfce4-terminal-bcc92696';
const COLORSCHEMES=UPSTREAM+'/colorschemes';
const tick=()=>new Promise(r=>setTimeout(r,0));

// a guest tree: path -> bytes, directories implied
function guestFs(files){
	const enc=new TextEncoder();
	const map=new Map(Object.entries(files).map(([p,t])=>[p,typeof t==='string'?enc.encode(t):t]));
	return {
		readFile:async p=>{if(!map.has(p))throw Error('ENOENT '+p);return map.get(p);},
		listDirectory:async dir=>{
			const names=new Map();
			for(const p of map.keys())if(p.startsWith(dir+'/')){const rest=p.slice(dir.length+1),name=rest.split('/')[0];names.set(name,rest.includes('/'));}
			if(!names.size)throw Error('ENOENT '+dir);
			return [...names].map(([name,directory])=>({name,path:dir+'/'+name,directory,size:0,mtime:0}));
		},
	};
}
const schemeFiles=()=>Object.fromEntries(readdirSync(COLORSCHEMES).filter(f=>f.endsWith('.desktop.in'))
	.map(f=>['/usr/share/xfce4/terminal/colorschemes/'+f.replace('.desktop.in','.theme'),readFileSync(COLORSCHEMES+'/'+f,'utf8')]));

function makeShortcuts(accelChanges){
	const map=new w.AccelMap();
	w.accelMapAddEntries(map);
	const paths=w.actionEntries.filter(e=>e.accelPath).map(e=>e.accelPath);
	return {map,paths,data:{
		sections:[{name:'Window',entries:w.actionEntries.filter(e=>e.accelPath).map(e=>({path:e.accelPath,label:e.label,defaultAccel:e.defaultAccelerator,hasCallback:!!e.callback}))}],
		accelMap:m.terminalShortcutsAccelMap(map,paths,(path,accel)=>accelChanges.push([path,accel])),
	}};
}
function makeDialog({files={},env={HOME:'/home/user'},show=false,mode=false}={}){
	const sent=[];
	const accelChanges=[];
	const prefs=new m.TerminalPreferencesView((name,value)=>sent.push([name,value]));
	const fs=guestFs(files);
	const mounts=[];
	const shortcuts=makeShortcuts(accelChanges);
	const host={preferences:prefs,env,defaultCharset:'UTF-8',...fs,openUri:async()=>{},send(){},
		mountTransient:dialog=>{mounts.push(dialog);return ()=>{};},shortcuts:shortcuts.data};
	const dialog=m.terminalPreferencesDialogNew(host,show,mode);
	return {dialog,prefs,sent,host,mounts,accelMap:shortcuts.map,accelChanges};
}

test('every upstream g_object_bind_property on the preferences is bound with the same target and flags',()=>{
	const c=readFileSync(UPSTREAM+'/terminal/terminal-preferences-dialog.c','utf8');
	const flag={G_BINDING_DEFAULT:0,G_BINDING_BIDIRECTIONAL:1,G_BINDING_SYNC_CREATE:2,G_BINDING_INVERT_BOOLEAN:4};
	const upstream=[...c.matchAll(/g_object_bind_property\s*\(\s*G_OBJECT \(dialog->preferences\),\s*"([^"]+)",\s*[\s\S]*?,\s*"([^"]+)",\s*([A-Z_|\s]+)\)/g)]
		.map(([,property,target,flags])=>({property,target,flags:flags.split('|').reduce((a,f)=>a|flag[f.trim()],0)}))
		// not built in the wasm terminal: WINDOWING_IS_X11 () and VTE_FEATURE_FLAG_SIXEL are false
		.filter(b=>b.property!=='dropdown-status-icon'&&b.property!=='enable-sixel');
	const {dialog}=makeDialog();
	assert.equal(upstream.length,92);
	assert.deepEqual(dialog.bindings.map(({property,target,flags})=>({property,target,flags})),upstream);
	dialog.destroy();
});

test('GBinding: SYNC_CREATE, BIDIRECTIONAL, INVERT_BOOLEAN and the is_frozen guard',()=>{
	const a=new GObject({x:1}),b=new GObject({y:0});
	let writes=0;b.connect('notify::y',()=>writes++);
	const binding=m.bindProperty(a,'x',b,'y',m.G_BINDING_SYNC_CREATE|m.G_BINDING_BIDIRECTIONAL,v=>({value:v*10}),v=>({value:v/10}));
	assert.equal(b.getProperty('y'),10);
	b.setProperty('y',50);assert.equal(a.getProperty('x'),5);
	a.setProperty('x',7);assert.equal(b.getProperty('y'),70);
	assert.equal(writes,3);
	binding.unbind();a.setProperty('x',1);assert.equal(b.getProperty('y'),70);
	const c=new GObject({on:true}),d=new GObject({sensitive:true});
	m.bindProperty(c,'on',d,'sensitive',m.G_BINDING_INVERT_BOOLEAN|m.G_BINDING_SYNC_CREATE);
	assert.equal(d.getProperty('sensitive'),false);
	d.setProperty('sensitive',true);assert.equal(c.getProperty('on'),true,'not bidirectional');
	// a FALSE transform leaves the target alone
	const e=new GObject({v:'x'}),f=new GObject({w:1});
	m.bindProperty(e,'v',f,'w',m.G_BINDING_SYNC_CREATE,()=>undefined);
	assert.equal(f.getProperty('w'),1);
});

test('the page preferences validate like g_object_set and write preference-set',()=>{
	const sent=[];const p=new m.TerminalPreferencesView((n,v)=>sent.push([n,v]));
	assert.equal(p.get('scrolling-lines'),1000);
	assert.equal(p.set('scrolling-lines',2000),true);
	assert.equal(p.set('scrolling-lines',2e6),false,'uint above the 1048576 maximum');
	assert.equal(p.set('dropdown-width',5),false,'below the minimum of 10');
	assert.equal(p.set('misc-cursor-shape',3),false,'enum has 3 values');
	assert.equal(p.set('misc-bell','yes'),false);
	assert.equal(p.set('scrolling-lines',2000),true);
	assert.deepEqual(sent,[['scrolling-lines',2000]],'same value is not rewritten');
	p.changed('misc-bell',true);assert.equal(p.get('misc-bell'),true);
	assert.equal(sent.length,1,'worker changes are not echoed back');
	// the window store backend
	const values=new Map([['misc-bell',true]]),handlers=new Set(),writes=[];
	const store={get:n=>values.get(n),set:(n,v)=>{values.set(n,v);writes.push([n,v]);for(const h of handlers)h(n);},connect:h=>{handlers.add(h);return ()=>handlers.delete(h);}};
	const view=m.terminalPreferencesViewFor(store);
	assert.equal(m.terminalPreferencesViewFor(store),view);
	assert.equal(view.get('misc-bell'),true);
	assert.equal(view.get('scrolling-lines'),1000,'undefined in the store is the default');
	values.set('misc-bell',false);for(const h of handlers)h('misc-bell');
	assert.equal(view.get('misc-bell'),false);
	view.set('title-initial','T');assert.deepEqual(writes,[['title-initial','T']]);
});

test('check buttons, entries, combos, spins, scales, colors and the font button transfer both ways',()=>{
	const {dialog,prefs,sent}=makeDialog();
	const by=(property,target)=>dialog.bindings.find(b=>b.property===property&&b.target===target).widget;
	const check=by('command-login-shell','active');assert.ok(check instanceof GtkCheckButton);
	check.setActive(true);assert.deepEqual(sent.at(-1),['command-login-shell',true]);
	prefs.changed('command-login-shell',false);assert.equal(check.getActive(),false);
	// INVERT_BOOLEAN | BIDIRECTIONAL: the check shows !use-default
	const cursor=by('color-cursor-use-default','active');
	assert.equal(cursor.getActive(),false);cursor.setActive(true);
	assert.deepEqual(sent.at(-1),['color-cursor-use-default',false]);
	const entry=by('title-initial','text');assert.ok(entry instanceof GtkEntry);
	assert.equal(entry.getText(),'Terminal');entry.setText('Shell');assert.deepEqual(sent.at(-1),['title-initial','Shell']);
	const combo=by('scrolling-bar','active');assert.ok(combo instanceof GtkComboBoxText);
	assert.equal(combo.getProperty('active'),2);combo.setProperty('active',1);assert.deepEqual(sent.at(-1),['scrolling-bar',1]);
	prefs.changed('misc-cursor-shape',2);assert.equal(by('misc-cursor-shape','active').getActiveText(),'Underline');
	const spin=by('scrolling-lines','value');assert.ok(spin instanceof GtkSpinButton);
	assert.equal(spin.getValue(),1000);spin.setValue(250);assert.deepEqual(sent.at(-1),['scrolling-lines',250]);
	// uint through the double scale adjustment, truncated
	const width=by('dropdown-width','value');assert.ok(width instanceof GtkScale);
	assert.equal(width.getValue(),80);width.setValue(55);assert.deepEqual(sent.at(-1),['dropdown-width',55]);
	const darkness=by('background-darkness','value');darkness.setValue(0.25);assert.deepEqual(sent.at(-1),['background-darkness',0.25]);
	const cell=by('cell-width-scale','value');cell.setValue(1.5);assert.deepEqual(sent.at(-1),['cell-width-scale',1.5]);
	const fg=by('color-foreground','rgba');assert.ok(fg instanceof GtkColorButton);
	assert.deepEqual(fg.getRgba(),{red:1,green:1,blue:1,alpha:1});
	fg.chooseRgba({red:1,green:0.5,blue:0,alpha:1});assert.deepEqual(sent.at(-1),['color-foreground','#ffff7fff0000']);
	// an empty color string parses to transparent black (transform_string_to_color)
	assert.deepEqual(by('color-cursor','rgba').getRgba(),{red:0,green:0,blue:0,alpha:0});
	const font=by('font-name','font-name');assert.ok(font instanceof GtkFontButton);
	assert.equal(font.getFontName(),'Monospace 12');font.chooseFont('DejaVu Sans Mono 10');assert.deepEqual(sent.at(-1),['font-name','DejaVu Sans Mono 10']);
	// one-way sensitivity and visibility bindings
	assert.equal(by('font-use-system','sensitive').getProperty('sensitive'),true);
	prefs.changed('font-use-system',true);assert.equal(font.getProperty('sensitive'),false);
	const scrollback=by('scrolling-unlimited','sensitive');prefs.changed('scrolling-unlimited',true);assert.equal(scrollback.getProperty('sensitive'),false);
	const toggle=by('dropdown-toggle-focus','active');assert.equal(toggle.getProperty('visible'),false);
	prefs.changed('dropdown-keep-open-default',true);assert.equal(toggle.getProperty('visible'),true);
	dialog.destroy();
});

test('transform_color_to_string and gdk_rgba_to_string',()=>{
	assert.equal(m.transformColorToString({red:1,green:0.5,blue:0,alpha:1}),'#ffff7fff0000');
	assert.equal(m.transformColorToString({red:0.2,green:0.4,blue:0.6,alpha:1}),'#333366669999');
	assert.equal(m.gdkRgbaToString({red:0.2,green:0.4,blue:0.6,alpha:1}),'rgb(51,102,153)');
	assert.equal(m.gdkRgbaToString({red:1,green:0,blue:0,alpha:0.5}),'rgba(255,0,0,0.5)');
	assert.deepEqual(m.transformStringToColor('#ff0000'),{red:1,green:0,blue:0,alpha:1});
	assert.deepEqual(m.transformStringToColor('nonsense'),{red:0,green:0,blue:0,alpha:0});
	assert.equal(m.rangeDigits(1),0);assert.equal(m.rangeDigits(0.1),1);assert.equal(m.rangeDigits(0.01),2);
	assert.equal(m.mnemonic('_Run a custom command'),'Run a custom command');assert.equal(m.mnemonic('C_ase a__b'),'Case a_b');
});

test('default geometry: misc-default-geometry splits into the spin buttons and back',()=>{
	const {dialog,prefs,sent}=makeDialog();
	const [cols,rows]=dialog.geometryButton;
	assert.equal(cols.getValue(),80);assert.equal(rows.getValue(),24);
	prefs.changed('misc-default-geometry','132x43+10+10');
	assert.equal(cols.getValue(),132);assert.equal(rows.getValue(),43);
	assert.equal(sent.length,0,'notify does not write back');
	rows.setValue(50);assert.deepEqual(sent.at(-1),['misc-default-geometry','132x50']);
	assert.deepEqual(m.geometrySplit('100'),[100,undefined]);
	prefs.changed('misc-maximize-default',true);assert.equal(cols.getProperty('sensitive'),false);
	dialog.destroy();
});

test('palette: 16 buttons from color-palette, a color-set writes gdk_rgba_to_string values',()=>{
	const {dialog,prefs,sent}=makeDialog();
	const b=dialog.paletteButton;
	assert.equal(b.length,16);
	assert.deepEqual(b[1].getRgba(),{red:0xaa/255,green:0,blue:0,alpha:1});
	prefs.changed('color-palette','#010203;rgb(4,5,6)');
	assert.deepEqual(b[0].getRgba(),{red:1/255,green:2/255,blue:3/255,alpha:1});
	assert.deepEqual(b[1].getRgba(),{red:4/255,green:5/255,blue:6/255,alpha:1});
	assert.deepEqual(b[2].getRgba(),{red:0,green:0xaa/255,blue:0,alpha:1},'missing entries keep the old color');
	assert.equal(sent.length,0);
	b[15].chooseRgba({red:0,green:0,blue:1,alpha:1});
	const [name,value]=sent.at(-1);assert.equal(name,'color-palette');
	const parts=value.split(';');assert.equal(parts.length,16);
	assert.equal(parts[0],'rgb(1,2,3)');assert.equal(parts[15],'rgb(0,0,255)');
	dialog.destroy();
});

test('background image file: notify sets the chooser, file-set writes the preference',()=>{
	const {dialog,prefs,sent}=makeDialog();
	prefs.changed('background-image-file','/home/user/wall.png');
	assert.equal(dialog.fileChooser.getFilename(),'/home/user/wall.png');
	dialog.fileChooser.chooseFile('/usr/share/backgrounds/a.png');
	assert.deepEqual(sent.at(-1),['background-image-file','/usr/share/backgrounds/a.png']);
	dialog.destroy();
});

test('reset buttons restore the GParamSpec defaults',()=>{
	const {dialog,prefs,sent}=makeDialog();
	prefs.changed('binding-backspace',3);prefs.changed('binding-delete',2);prefs.changed('binding-ambiguous-width',1);
	prefs.changed('cell-width-scale',1.7);prefs.changed('word-chars','abc');
	dialog.resetCompatibilityOptions();dialog.resetCellScale();dialog.resetDoubleClickSelect();
	assert.deepEqual(sent,[['binding-backspace',0],['binding-delete',0],['binding-ambiguous-width',0],['cell-width-scale',1],['word-chars','-A-Za-z0-9,./?%&#:_=+@~']]);
	dialog.destroy();
});

test('encoding combo: a group header selects its first charset, a charset saves the default',()=>{
	const {dialog,sent}=makeDialog();
	const combo=dialog.encodingCombo;
	assert.ok(combo instanceof GtkComboBox);
	const store=combo.getModel();
	// starts on the default row (Default (UTF-8))
	assert.equal(store.get(combo.getActiveIter(),0),'Default (UTF-8)');
	// the Cyrillic group header is a non-leaf row with no value
	const header=store.getRows().find(it=>store.get(it,0)==='Cyrillic');
	assert.ok(header&&store.getRows(header).length>0,'Cyrillic group has children');
	combo.setActiveIter(header);
	// selecting a header jumps to its first charset (CP866), which saves
	assert.equal(store.get(combo.getActiveIter(),0),'CP866');
	assert.deepEqual(sent.at(-1),['encoding','CP866']);
	dialog.destroy();
});
function* findAll(widget,type){
	if(widget instanceof type)yield widget;
	for(const child of widget.getChildren?.()??[])yield* findAll(child,type);
	if(widget.getLabelWidget?.())yield* findAll(widget.getLabelWidget(),type);
}

test('drop-down page is hidden unless terminal_preferences_dialog_new shows it, and drop-down mode selects it',()=>{
	let {dialog}=makeDialog();
	assert.equal(dialog.dropdownVbox.getProperty('visible'),false);
	dialog.destroy();
	({dialog}=makeDialog({show:true,mode:true}));
	assert.equal(dialog.dropdownVbox.getProperty('visible'),true);
	assert.equal(dialog.dropdownNotebook.getCurrentPage(),1);
	// one dialog per application
	assert.equal(m.terminalPreferencesDialogNew({...dialog,preferences:dialog.preferences},false,false),dialog);
	dialog.destroy();
});

test('colorschemes: xfce_resource_match over DATA then CONFIG dirs, sorted by Name, real upstream schemes',async()=>{
	const files={...schemeFiles(),'/home/user/.config/xfce4/terminal/colorschemes/mine.theme':'[Scheme]\nName=Aardvark\nColorForeground=#123456\n',
		'/usr/share/xfce4/terminal/colorschemes/README':'no scheme group\n'};
	const fs=guestFs(files);
	const presets=await m.terminalPresetsLoad({HOME:'/home/user'},fs.listDirectory,fs.readFile);
	assert.deepEqual(presets.map(p=>p.title),['Aardvark','Black on White','Dark Pastels','Green on Black','Solarized (dark)','Solarized (light)','Tango','White on Black','XTerm']);
	assert.equal(presets[0].path,'/home/user/.config/xfce4/terminal/colorschemes/mine.theme');
	assert.deepEqual(m.xfceResourceDirs(m.XFCE_RESOURCE_DATA,{HOME:'/h'}),['/h/.local/share','/usr/local/share','/usr/share']);
	assert.deepEqual(m.xfceResourceDirs(m.XFCE_RESOURCE_CONFIG,{HOME:'/h',XDG_CONFIG_DIRS:'/etc/xdg/:/opt/xdg'}),['/h/.config','/etc/xdg','/opt/xdg']);
});

test('applying a preset sets every Color property, missing ones back to their default',async()=>{
	const files=schemeFiles();
	const {dialog,prefs,sent}=makeDialog({files});
	await tick();await tick();
	const combo=dialog.presetsCombo;
	assert.ok(combo instanceof GtkComboBox);
	const store=combo.getModel();
	assert.equal(store.get(combo.getActiveIter(),0),'Select Preset');
	assert.equal(dialog.nPresets,8);
	const target=store.getRows().find(it=>store.get(it,0)==='Solarized (dark)');
	assert.ok(target);
	combo.setActiveIter(target);
	await tick();await tick();
	const got=Object.fromEntries(sent);
	assert.equal(got['color-foreground'],'#839496');
	assert.equal(got['color-background'],'#002b36');
	assert.equal(got['tab-activity-color'],'#dc322f');
	assert.equal(got['color-bold-use-default'],false);
	assert.equal(prefs.get('color-bold'),'#93a1a1');
	assert.equal(prefs.get('color-palette').split(';')[0],'#073642');
	assert.equal(prefs.get('color-cursor-use-default'),true,'missing ColorCursorUseDefault resets to TRUE');
	assert.equal(prefs.get('color-selection'),'');
	assert.ok(!('misc-bell' in got),'only blurbs containing Color');
	dialog.destroy();
});

test('drop-down Left/Right scale carries the 0/25/50/75/100 marks, Up/Down has none',()=>{
	const {dialog}=makeDialog();
	const position=dialog.bindings.find(b=>b.property==='dropdown-position'&&b.target==='value').widget;
	const vertical=dialog.bindings.find(b=>b.property==='dropdown-position-vertical'&&b.target==='value').widget;
	assert.deepEqual(position.getMarks().map(mk=>mk.value),[0,25,50,75,100]);
	assert.ok(position.getMarks().every(mk=>mk.position==='bottom'));
	assert.equal(vertical.getMarks().length,0);
	dialog.destroy();
});

test('terminalShortcutsAccelMap mirrors the terminal GtkAccelMap: unchanged is false, a change writes and reports, replace steals',()=>{
	const map=new w.AccelMap();
	w.accelMapAddEntries(map);
	const paths=w.actionEntries.filter(e=>e.accelPath).map(e=>e.accelPath);
	const changes=[];
	const am=m.terminalShortcutsAccelMap(map,paths,(p,a)=>changes.push([p,a]));
	const copy='<Actions>/terminal-window/copy',paste='<Actions>/terminal-window/paste';
	// lookup returns the numeric keyval of the registered default accelerator
	assert.deepEqual(am.lookupEntry(copy),gtkAcceleratorParse('<Primary><Shift>c'));
	// re-applying the same accelerator is not a change (gtk returns FALSE)
	const c=gtkAcceleratorParse('<Primary><Shift>c');
	assert.equal(am.changeEntry(copy,c.key,c.mods,true),false);
	assert.equal(changes.length,0);
	// a real change writes the terminal map and reports gtk_accelerator_name
	const j=gtkAcceleratorParse('<Primary>j');
	assert.equal(am.changeEntry(copy,j.key,j.mods,true),true);
	assert.deepEqual(map.lookupEntry(copy),w.parseAccelerator('<Primary>j'));
	assert.deepEqual(changes.at(-1),[copy,'<Primary>j']);
	// replace steals the accelerator from the action that holds it (paste)
	const v=gtkAcceleratorParse('<Primary><Shift>v');
	assert.deepEqual(am.lookupEntry(paste),v);
	changes.length=0;
	assert.equal(am.changeEntry(copy,v.key,v.mods,true),true);
	assert.deepEqual(map.lookupEntry(paste),w.parseAccelerator(''),'paste was cleared');
	// gtk_accelerator_name order of the terminal map is Shift before Primary
	assert.deepEqual(changes,[[paste,''],[copy,'<Shift><Primary>v']]);
	// without replace, an in-use accelerator is refused
	const found=w.parseAccelerator(w.acceleratorName(map.lookupEntry('<Actions>/terminal-window/new-tab')));
	const t=gtkAcceleratorParse(w.acceleratorName(found));
	assert.equal(am.changeEntry('<Actions>/terminal-window/select-all',t.key,t.mods,false),false);
});

test('Shortcuts tab builds an xfce_shortcuts_editor over the host accel map',()=>{
	const {dialog,accelMap}=makeDialog();
	const editor=[...findAll(dialog,XfceShortcutsEditor)][0];
	assert.ok(editor,'the Shortcuts page holds an XfceShortcutsEditor');
	// its accel map is the one built over the terminal GtkAccelMap
	assert.deepEqual(editor.accelMap.lookupEntry('<Actions>/terminal-window/copy'),gtkAcceleratorParse('<Primary><Shift>c'));
	assert.deepEqual(accelMap.lookupEntry('<Actions>/terminal-window/copy'),w.parseAccelerator('<Primary><Shift>c'));
	dialog.destroy();
});

test('XfceRc: translated Name follows LANGUAGE / LC_MESSAGES like xfce_rc_simple_open',()=>{
	const text='[Scheme]\nName=Tango\nName[de]=Tango DE\nName[pt_BR]=Tango BR\nName[pt]=Tango PT\nColorForeground = #fff \\n\n';
	const read=env=>{const rc=m.xfceRcSimpleOpen(new TextEncoder().encode(text),m.xfceRcLocale(env));rc.setGroup('Scheme');return rc;};
	assert.equal(read({}).readEntry('Name'),'Tango','C.UTF-8 messages locale is "C"');
	assert.equal(read({LANG:'de_DE.UTF-8'}).readEntry('Name'),'Tango DE');
	assert.equal(read({LANG:'pt_BR.UTF-8'}).readEntry('Name'),'Tango BR');
	assert.equal(read({LC_ALL:'pt_PT.UTF-8'}).readEntry('Name'),'Tango PT');
	assert.equal(read({LANG:'de_DE.UTF-8',LANGUAGE:'C'}).readEntry('Name'),'Tango');
	assert.equal(read({LANG:'de_DE.UTF-8'}).readEntryUntranslated('Name'),'Tango');
	assert.equal(read({}).readEntry('ColorForeground'),'#fff \n','escapes and trailing blanks');
	assert.equal(m.xfceLocaleMatch('de_DE.UTF-8','de'),1);
	assert.equal(m.xfceLocaleMatch('de_DE','de_DE'),50);
	assert.equal(m.xfceLocaleMatch('sr@latin','sr'),3);
});

test('preset value transforms: booleans are != "FALSE"',()=>{
	assert.equal(m.transformStringToPreference('color-bold-use-default','FALSE'),false);
	assert.equal(m.transformStringToPreference('color-bold-use-default','false'),true);
	assert.equal(m.transformStringToPreference('color-foreground','#fff'),'#fff');
	assert.equal(m.transformStringToPreference('scrolling-lines','12abc'),12);
	assert.equal(m.transformStringToPreference('misc-cursor-shape','TERMINAL_CURSOR_SHAPE_IBEAM'),1);
});
