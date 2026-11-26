const {test}=require('node:test');
const assert=require('node:assert/strict');
const {ThemeEngine,translateSelector}=require('../../../.parity/vgtk-tests/theme/engine.js');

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
 assert.match(result.css,/\.g-iconview[^{}]*:where\(:not\(\.g-iconview,\.g-iconview > \.g-cell\)\)/);
 assert.match(result.css,/\.g-iconview:where\(\.g-iconview\[data-vgtk-icon-keyfocus\]:focus-within:not\(\.backdrop,\.backdrop \*\)\) > :where\(\.g-cell\[data-vgtk-icon-cursor\]\) > :where\(\[data-vgtk-icon-focus\]\)/);
});

test('Cairo high byte alpha for hard black inset shadow, not blurred or colored shadows',async()=>{
 const engine=new ThemeEngine({readText:async()=> 'menubar {box-shadow:inset 0 -1px rgba(0, 0, 0, 0.1);} button {box-shadow:inset 0 -1px 3px rgba(0,0,0,.1), inset 0 -1px rgba(255,0,0,.1);}',resolveUrl:async p=>p});
 const result=await engine.compile('/shadow.css');
 assert.ok(result.css.includes('--vgtk-menubar-shadow-alpha:25;box-shadow:inset 0 -1px var(--vgtk-menubar-shadow-paint, rgba(0, 0, 0, 0.1))'));
 assert.ok(result.css.includes('box-shadow:inset 0 -1px 3px rgba(0,0,0,.1), inset 0 -1px rgba(255,0,0,.1)'));
});
