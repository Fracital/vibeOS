const {test}=require('node:test');
const assert=require('node:assert/strict');
const {ThemeEngine,translateSelector}=require('../../../.parity/vgtk-tests/theme/engine.js');
const {readDefaultGtkSettings,LiveTheme}=require('../../../.parity/vgtk-tests/theme/liveTheme.js');

test('GTK defaults use installed settings.ini and process configuration in GTK order',async()=>{
	const files={'/etc/gtk-3.0/settings.ini':'[Settings]\ngtk-icon-theme-name=Tango\ngtk-font-name=DejaVu Sans 9',
		'/custom/gtk-3.0/settings.ini':'[Settings]\ngtk-font-name=Sans 11\ngtk-xft-dpi=122880',
		'/home/test/.config/gtk-3.0/settings.ini':'[Settings]\ngtk-font-name=Sans 12\ngtk-xft-hinting=0\ngtk-long-press-time=350\ngtk-dnd-drag-threshold=12'};
	const reads=[];
	const fs={readFile:async path=>{reads.push(path);if(!(path in files))throw Error('missing');return new TextEncoder().encode(files[path]);}};
	const env={HOME:'/home/test',XDG_CONFIG_DIRS:'/custom',GTK_THEME:'Adwaita:dark'};
	assert.deepEqual(await readDefaultGtkSettings(fs,env),{theme:'Adwaita',font:'Sans 12',icon:'Tango',dpi:120,antialias:-1,hinting:0,hintStyle:'',rgba:'',preferDark:true,themeOverride:true,cursorBlink:true,cursorBlinkTime:1200,cursorBlinkTimeout:10,keynavUseCaret:false,buttonImages:false,primaryButtonWarpsSlider:true,longPressTime:350,dragThreshold:12});
	assert.deepEqual(reads,['/usr/share/gtk-3.0/settings.ini','/etc/gtk-3.0/settings.ini','/custom/gtk-3.0/settings.ini','/home/test/.config/gtk-3.0/settings.ini']);
	const channel={connect(){throw Error('unexpected xsettings subscription');},getProperty(){throw Error('unexpected xsettings read');}};
	const theme=new LiveTheme(channel,fs,{list:async()=>[]},{},()=>{},()=>{},undefined,'',{scope:'isolated',ignoreXsettings:true,environment:env});
	await assert.rejects(theme.ensure(),/No guest font matching Sans 12/);
	theme.dispose();
});

test('theme source imports, symbolic colors and state selectors stay scoped',async()=>{
	const files={
		'/themes/Arc/gtk-3.0/gtk.css':'@import url("resource:///arc/main.css"); @define-color selected #ff0000;',
		'resource:///arc/main.css':'@define-color base #112233; button:hover, treeview row:selected {color:@base; background:alpha(@selected,0.5); -gtk-icon-source:url("assets/icon.png"); -GtkWidget-focus-line-width:1;}',
	};
	const engine=new ThemeEngine({readText:async path=>{assert.ok(path in files,path);return files[path];},resolveUrl:async path=>{assert.equal(path,'resource:///arc/assets/icon.png');return '/guest/icon.png';}},'/themes');
	const result=await engine.load('Arc');
	assert.match(result.css,/\.g-button:hover/);
	assert.match(result.css,/\.g-treeview \.g-row.selected/);
	assert.match(result.css,/color:#112233/);
	assert.match(result.css,/rgba\(255,0,0,0.5\)/);
	assert.match(result.css,/background-image:url\("\/guest\/icon.png"\)/);
	assert.deepEqual(result.unsupported,['-GtkWidget-focus-line-width']);
	assert.equal(result.sources.length,2);
});
test('cycle is explicit and unsupported GTK functions are recorded',async()=>{
	const engine=new ThemeEngine({readText:async()=> '@import "gtk.css";',resolveUrl:async p=>p},'/themes');
	await assert.rejects(engine.load('Arc'),/cycle/);
	assert.equal(translateSelector('button:not(.flat):checked > label'),'.g-button:not(.flat).checked > .g-label');
	assert.equal(translateSelector('paned.horizontal > separator:dir(ltr)'),'.g-paned.horizontal > .g-separator:dir(ltr)');
});

test('missing theme resource is reported and omitted rather than faked',async()=>{
	const engine=new ThemeEngine({readText:async()=> 'button { background-image: url("missing.png"); color: #123456; }',resolveUrl:async()=>undefined},'/themes');
	const result=await engine.load('Arc');
	assert.deepEqual(result.unsupported,['missing resource: /themes/Arc/gtk-3.0/missing.png']);
	assert.doesNotMatch(result.css,/background-image/);
	assert.match(result.css,/color:#123456/);
});

test('named selected colors and symbolic indicator mask are translated from theme source',async()=>{
	const engine=new ThemeEngine({readText:async()=> '@define-color theme_selected_bg_color #3584e4; @define-color theme_selected_fg_color #fff; check { -gtk-icon-source:none; } check:checked { background-image: image(@theme_selected_bg_color); -gtk-icon-source: -gtk-recolor(url("check.png")); }',resolveUrl:async p=>'/guest/check.png'},'/themes');
	const result=await engine.load('Arc');
	assert.equal(result.namedColors.theme_selected_bg_color,'#3584e4');
	assert.equal(result.namedColors.theme_selected_fg_color,'#fff');
	assert.match(result.css,/--vgtk-color-theme_selected_bg_color:#3584e4/);
	assert.match(result.css,/--vgtk-indicator-mask:none/);
	assert.match(result.css,/--vgtk-indicator-mask:url\("\/guest\/check.png"\)/);
	assert.match(result.css,/background-image:linear-gradient\(#3584e4,#3584e4\)/);
	assert.deepEqual(result.unsupported,[]);
});

test('logical entry focus matches only a direct text input and outline retains backdrop gate',async()=>{
 const engine=new ThemeEngine({readText:async()=> 'entry:focus { border-color:blue; } entry:focus-visible { outline:2px solid blue; }',resolveUrl:async p=>p});
 const result=await engine.compile('/focus.css');
 assert.equal(translateSelector('entry:focus'),'.g-entry:is(:focus,:has(> :where(input.g-entry-text):focus))');
 assert.equal(translateSelector('entry:focus-visible'),'.g-entry:is(:focus-visible,:has(> :where(input.g-entry-text):focus-visible))');
 assert.match(result.css,/:where\(:is\(:focus-visible,:has\(> :where\(input\.g-entry-text\):focus-visible\)\):not\(\.backdrop,\.backdrop \*\)\)/);
});

test('tool-item CSS margins preserve cascade, shorthand and physical directions',async()=>{
 const engine=new ThemeEngine({readText:async()=> 'toolbar > * > * {margin:0 1px 2px 3px;} toolbar > * > button {margin-bottom:4px; margin-left:0;}',resolveUrl:async p=>p});
 const result=await engine.compile('/toolbar.css');
 assert.match(result.css,/\.g-toolbar > \* > \*:where\(\[data-vgtk-toolitem-child\]\)\{--vgtk-css-margin-top:0px;--vgtk-css-margin-right:1px;--vgtk-css-margin-bottom:2px;--vgtk-css-margin-left:3px\}/);
 assert.match(result.css,/\.g-toolbar > \* > \.g-button:where\(\[data-vgtk-toolitem-child\]\)\{--vgtk-css-margin-bottom:4px;--vgtk-css-margin-left:0px\}/);
});

test('icon view focus declarations target cursor text rather than viewport',async()=>{
 const engine=new ThemeEngine({readText:async()=> 'iconview {outline:1px dashed red;} button {outline:2px solid blue;}',resolveUrl:async p=>p});
 const result=await engine.compile('/focus.css');
 assert.match(result.css,/\.g-iconview[^{}]*:where\(:not\(\.g-treeview,\.g-iconview,\.g-iconview > \.g-cell\)\)/);
 assert.match(result.css,/\.g-iconview:where\(\.g-iconview\[data-vgtk-icon-keyfocus\]:focus-within:not\(\.backdrop,\.backdrop \*\)\) > :where\(\.g-cell\[data-vgtk-icon-cursor\]\) > :where\(\[data-vgtk-icon-focus\]\)/);
});

test('tree view focus declarations target only empty bin or keyboard cursor row',async()=>{
 const engine=new ThemeEngine({readText:async()=> 'treeview {outline:1px dashed red;outline-offset:-2px;}',resolveUrl:async p=>p});
 const result=await engine.compile('/focus.css');
 assert.match(result.css,/\.g-treeview[^{}]*:where\(:not\(\.g-treeview,\.g-iconview,\.g-iconview > \.g-cell\)\)/);
 assert.ok(result.css.includes('.g-treeview:where(.g-treeview:focus-visible:not(.backdrop,.backdrop *)) > :where([data-vgtk-tree-empty-focus]:not([hidden]))'));
 assert.ok(result.css.includes(':where([data-vgtk-tree-keyfocus]) > :where(table) > :where(tbody) > :where(tr[data-vgtk-tree-cursor])'));
});

test('Cairo high byte alpha for hard black inset shadow, not blurred or colored shadows',async()=>{
 const engine=new ThemeEngine({readText:async()=> 'menubar {box-shadow:inset 0 -1px rgba(0, 0, 0, 0.1);} button {box-shadow:inset 0 -1px 3px rgba(0,0,0,.1), inset 0 -1px rgba(255,0,0,.1);}',resolveUrl:async p=>p});
 const result=await engine.compile('/shadow.css');
 assert.ok(result.css.includes('--vgtk-menubar-shadow-alpha:25;box-shadow:inset 0 -1px var(--vgtk-menubar-shadow-paint, rgba(0, 0, 0, 0.1))'));
 assert.ok(result.css.includes('box-shadow:inset 0 -1px 3px rgba(0,0,0,.1), inset 0 -1px rgba(255,0,0,.1)'));
});

test('GTK wildcard scrollbar spacing survives compilation into a process scope',async()=>{
 const engine=new ThemeEngine({readText:async()=>'* {-GtkScrolledWindow-scrollbar-spacing:0;} scrolledwindow.special {-GtkScrolledWindow-scrollbar-spacing:7;}',resolveUrl:async p=>p});
 const result=await engine.compile('/gtk-contained.css','vgtk-process-1');
 assert.match(result.css,/:where\(\.vgtk-process-1\) \*[^{}]*\{--vgtk-scrolledwindow-scrollbar-spacing:0px/);
 assert.match(result.css,/\.g-scrolledwindow\.special[^{}]*\{--vgtk-scrolledwindow-scrollbar-spacing:7px/);
 assert.ok(!result.unsupported.includes('-GtkScrolledWindow-scrollbar-spacing'));
});


test('menu item prelight follows menu shell selection',()=>{
 assert.equal(translateSelector('menu menuitem:hover > label'),'.g-menu .g-menuitem:is(:hover:not(:where(.g-menu > .g-menuitem)),[data-vgtk-menu-selected]) > .g-label');
});
