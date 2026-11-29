// GtkColorChooserDialog from GTK 3.24 gtkcolorchooserdialog.c and .ui,
// gtkcolorchooserwidget.c, gtkcolorswatch.c, gtkcoloreditor.c,
// gtkcolorutils.c and gdk/gdkrgba.c. terminal-window.c
// terminal_window_action_set_title_color is the caller being matched.
const {test,beforeEach}=require('node:test');
const assert=require('node:assert/strict');
require('./dialogsDom.cjs');
const vgtk='../../../.parity/vgtk-tests/';
const CC=require(vgtk+'widgets/colorChooser.js');
const {GtkColorChooserDialog,gtkColorChooserDialogNew,gdkRgbaParse,gdkRgbaToString,gtkRgbToHsv,gtkHsvToRgb,colorChooserSettings,setColorChooserSettingsStore}=CC;
const {GtkWindow}=require(vgtk+'widgets/window.js');

const rgba=spec=>gdkRgbaParse(spec);
const near=(a,b)=>['red','green','blue','alpha'].every(k=>Math.abs(a[k]-b[k])<1e-9);
const click=(swatch,detail=1)=>swatch.element.dispatchEvent(new MouseEvent('click',{bubbles:true,detail}));

beforeEach(()=>setColorChooserSettingsStore({customColors:[],selectedColor:{selected:false,color:{red:1,green:1,blue:1,alpha:1}}}));

test('gdk_rgba_parse and gdk_rgba_to_string',()=>{
	assert.deepEqual(rgba('#fff'),{red:1,green:1,blue:1,alpha:1});
	assert.deepEqual(rgba('#3584e4'),{red:0x3535/65535,green:0x8484/65535,blue:0xe4e4/65535,alpha:1},'pango_color_parse widens by bit replication');
	assert.deepEqual(rgba('#123456789abc'),{red:0x1234/65535,green:0x5678/65535,blue:0x9abc/65535,alpha:1});
	assert.equal(rgba('#12345'),undefined);
	assert.deepEqual(rgba('rgb(255, 0, 51)'),{red:1,green:0,blue:51/255,alpha:1});
	assert.deepEqual(rgba('rgba(100%,50%,0%,0.25)'),{red:1,green:0.5,blue:0,alpha:0.25});
	assert.equal(rgba('rgb(1,2)'),undefined);
	assert.equal(gdkRgbaToString({red:0.8,green:0,blue:0.2,alpha:1}),'rgb(204,0,51)');
	assert.equal(gdkRgbaToString({red:1,green:1,blue:1,alpha:0.5}),'rgba(255,255,255,0.5)');
	const [h,s,v]=gtkRgbToHsv(0.2,0.4,0.8);
	assert.ok(near(Object.fromEntries(['red','green','blue'].map((k,i)=>[k,gtkHsvToRgb(h,s,v)[i]]).concat([['alpha',1]])),{red:0.2,green:0.4,blue:0.8,alpha:1}));
});

test('gtk_color_chooser_dialog_new: Select a Color template, Cancel and Select, white selected',()=>{
	const parent=new GtkWindow({title:'Terminal'});
	const dialog=gtkColorChooserDialogNew('Choose title color',parent);
	assert.equal(dialog.getProperty('title'),'Choose title color');
	assert.equal(dialog.getProperty('transient-for'),parent);
	assert.equal(dialog.getProperty('resizable'),false);
	assert.equal(new GtkColorChooserDialog().getProperty('title'),'Select a Color');
	assert.deepEqual(dialog.getActionArea().getChildren().map(b=>b.element.textContent),['Cancel','Select']);
	assert.equal(dialog.getProperty('default-response'),CC.GTK_RESPONSE_OK);
	// the .ui sets rgba rgb(255,255,255), selecting the White swatch
	assert.deepEqual(dialog.getRgba(),{red:1,green:1,blue:1,alpha:1});
	const chooser=dialog.getChooser();
	assert.equal(chooser.getSelectedSwatch().getProperty('tooltip-text'),'White');
	assert.equal(dialog.getUseAlpha(),true,'GtkColorChooserWidget starts with use_alpha TRUE');
	assert.equal(dialog.getShowEditor(),false);
});

test('add_default_palette: 45 swatches, 9 hue columns of 5, top and bottom classes',()=>{
	const chooser=new GtkColorChooserDialog().getChooser();
	const swatches=chooser.getPaletteSwatches();
	assert.equal(swatches.length,45);
	assert.deepEqual(swatches.slice(0,5).map(s=>gdkRgbaToString(s.getRgba())),['rgb(153,193,241)','rgb(98,160,234)','rgb(53,132,228)','rgb(28,113,216)','rgb(26,95,180)']);
	assert.equal(swatches[44].getProperty('tooltip-text'),'Black');
	const grid=swatches[0].parent;
	assert.deepEqual([0,4,5].map(i=>grid.getAttachment(swatches[i])),[{left:0,top:0,width:1,height:1},{left:0,top:4,width:1,height:1},{left:1,top:0,width:1,height:1}],'GTK_ORIENTATION_VERTICAL: one hue per column');
	assert.ok(swatches[0].element.classList.contains('top'));
	assert.ok(swatches[4].element.classList.contains('bottom'));
	assert.ok(swatches[0].element.classList.contains('light'));
	assert.ok(swatches[44].element.classList.contains('dark'));
	assert.deepEqual(CC.GTK_COLOR_CHOOSER_DEFAULT_PALETTE.slice(-1),['#000000']);
});

test('one click selects a swatch, Select responds OK with that rgba and stores selected-color',()=>{
	const dialog=new GtkColorChooserDialog();
	const responses=[];
	dialog.connect('response',(_d,id)=>responses.push(id));
	const blue=dialog.getChooser().getPaletteSwatches()[2];
	const notes=[];
	dialog.connect('notify::rgba',()=>notes.push('rgba'));
	click(blue);
	assert.ok(blue.isSelected());
	assert.equal(blue.element.getAttribute('aria-checked'),'true');
	assert.equal(notes.length,1,'select_swatch notifies rgba');
	assert.equal(gdkRgbaToString(dialog.getRgba()),'rgb(53,132,228)');
	const white=dialog.getChooser().getPaletteSwatches()[35];
	assert.equal(white.isSelected(),false,'the previous swatch is unselected');
	dialog.getActionArea().getChildren()[1].element.click();
	assert.deepEqual(responses,[CC.GTK_RESPONSE_OK]);
	assert.deepEqual(colorChooserSettings.getSelectedColor(),{selected:true,color:rgba('#3584e4')});
	assert.deepEqual(colorChooserSettings.getCustomColors(),[],'a palette color is not added to the custom row');
	assert.equal(gdkRgbaToString(new GtkColorChooserDialog().getRgba()),'rgb(255,255,255)','the template rgba wins over selected-color');
});

test('a second press activates: color-activated responds OK',()=>{
	const dialog=new GtkColorChooserDialog();
	const responses=[];
	dialog.connect('response',(_d,id)=>responses.push(id));
	const red=dialog.getChooser().getPaletteSwatches()[22];
	click(red,1);click(red,2);
	assert.deepEqual(responses,[CC.GTK_RESPONSE_OK]);
	assert.equal(gdkRgbaToString(dialog.getRgba()),'rgb(224,27,36)');
	// swatch_key_press: Enter selects an unselected swatch, then activates
	const green=dialog.getChooser().getPaletteSwatches()[7];
	green.element.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
	assert.ok(green.isSelected());
	assert.deepEqual(responses,[CC.GTK_RESPONSE_OK]);
	green.element.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
	assert.deepEqual(responses,[CC.GTK_RESPONSE_OK,CC.GTK_RESPONSE_OK]);
});

test('the + button opens the editor at (0.75, 0.25, 0.25); the hex entry sets a custom color',()=>{
	const dialog=new GtkColorChooserDialog();
	const chooser=dialog.getChooser(),editor=chooser.getEditor();
	click(chooser.getAddButton());
	assert.equal(dialog.getShowEditor(),true);
	assert.equal(chooser.getAddButton().isSelected(),false,'the + swatch is not selectable');
	assert.equal(editor.getEntry().getText(),'#BF4040','entry_set_rgba scale_round');
	assert.ok(near(dialog.getRgba(),{red:0.75,green:0.25,blue:0.25,alpha:1}));
	editor.getEntry().setText('#00ff80');
	editor.getEntry().emit('activate');
	assert.equal(gdkRgbaToString(dialog.getRgba()),'rgb(0,255,128)');
	assert.equal(editor.getEntry().getText(),'#00FF80');
	editor.getEntry().setText('not a color');
	editor.getEntry().emit('focus-out-event');
	assert.equal(gdkRgbaToString(dialog.getRgba()),'rgb(0,255,128)','an unparsable entry keeps the color');
	const responses=[];
	dialog.connect('response',(_d,id)=>responses.push(id));
	dialog.response(CC.GTK_RESPONSE_OK);
	assert.deepEqual(responses,[CC.GTK_RESPONSE_OK]);
	// save_color: set_rgba (get_rgba) adds the edited color to the custom row
	assert.deepEqual(chooser.getCustomSwatches().map(s=>gdkRgbaToString(s.getRgba())),['rgb(0,255,128)']);
	assert.deepEqual(colorChooserSettings.getCustomColors().map(gdkRgbaToString),['rgb(0,255,128)']);
	dialog.hide();
	assert.equal(dialog.getShowEditor(),false,'unmap never reopens on the editor');
	const next=new GtkColorChooserDialog();
	assert.deepEqual(next.getChooser().getCustomSwatches().map(s=>gdkRgbaToString(s.getRgba())),['rgb(0,255,128)'],'custom-colors is read back');
});

test('add_custom_color: newest first after the + button, at most 8 custom swatches',()=>{
	const dialog=new GtkColorChooserDialog();
	const chooser=dialog.getChooser();
	for(let i=1;i<=10;i++)dialog.setRgba({red:i/100,green:0,blue:0,alpha:1});
	const custom=chooser.getCustomSwatches().map(s=>Math.round(s.getRgba().red*100));
	assert.deepEqual(custom,[10,9,8,7,6,5,4,3]);
	assert.equal(chooser.getSelectedSwatch(),chooser.getCustomSwatches()[0]);
	dialog.setRgba({red:9/100,green:0,blue:0,alpha:1});
	assert.equal(chooser.getSelectedSwatch(),chooser.getCustomSwatches()[1],'an existing custom color is selected, not added');
	assert.equal(chooser.getCustomSwatches().length,8);
});

test('use-alpha FALSE reports opaque colors and matches swatches regardless of alpha',()=>{
	const dialog=new GtkColorChooserDialog({'use-alpha':false});
	assert.equal(dialog.getUseAlpha(),false);
	dialog.setRgba({...rgba('#3584e4'),alpha:0.5});
	assert.equal(dialog.getChooser().getSelectedSwatch(),dialog.getChooser().getPaletteSwatches()[2]);
	assert.equal(dialog.getRgba().alpha,1);
	const alpha=new GtkColorChooserDialog({'use-alpha':true,rgba:{red:0,green:0,blue:0,alpha:0.5}});
	assert.equal(alpha.getRgba().alpha,0.5);
	assert.equal(gdkRgbaToString(alpha.getRgba()),'rgba(0,0,0,0.5)');
});

test('terminal Set Title Color: an added Reset button answers GTK_RESPONSE_NO',()=>{
	const dialog=gtkColorChooserDialogNew('Choose title color',null);
	dialog.addButton('Reset',-9);
	const responses=[];
	dialog.connect('response',(_d,id)=>responses.push(id));
	dialog.getActionArea().getChildren().find(b=>b.element.textContent==='Reset').element.click();
	assert.deepEqual(responses,[-9]);
	dialog.response(-6);
	assert.deepEqual(responses,[-9,-6]);
});

test('customize from a swatch opens the editor on its color; arrow keys move the SV plane',()=>{
	const dialog=new GtkColorChooserDialog();
	const chooser=dialog.getChooser(),editor=chooser.getEditor();
	const orange=chooser.getPaletteSwatches()[17];
	orange.emit('customize');
	assert.equal(dialog.getShowEditor(),true);
	assert.equal(gdkRgbaToString(dialog.getRgba()),'rgb(255,120,0)');
	const before=gtkRgbToHsv(dialog.getRgba().red,dialog.getRgba().green,dialog.getRgba().blue);
	editor.getPlane().element.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));
	const after=gtkRgbToHsv(dialog.getRgba().red,dialog.getRgba().green,dialog.getRgba().blue);
	assert.ok(Math.abs(after[1]-(before[1]-0.01))<1e-9,'Down lowers saturation by 0.01 (sv_move ds)');
	assert.equal(editor.getPlane().svMove(0,1),false,'value is already 1: error_bell');
	assert.equal(editor.getPlane().svMove(0,-2),true,'value clamps to 0 once');
	assert.equal(editor.getPlane().svMove(0,-2),false,'then error_bell');
	assert.equal(gdkRgbaToString(dialog.getRgba()),'rgb(0,0,0)');
});
