const {test}=require('node:test');
const assert=require('node:assert/strict');
const {parseFontDescription}=require('../../../.parity/vgtk-tests/theme/fontDescription.js');
const {fontAliases}=require('../../../.parity/vgtk-tests/theme/liveTheme.js');
test('Pango description trailing style fields and absolute size',()=>{
	assert.deepEqual(parseFontDescription('DejaVu Sans, Serif Semi-Bold Italic 12.5px'),{families:['DejaVu Sans','Serif'],size:12.5,absolute:true,weight:600,style:'italic',stretch:'normal',unsupported:[]});
	assert.equal(parseFontDescription('Sans 9').size,9);
	assert.equal(parseFontDescription('Sans 9 @wght=500').unsupported[0],'@wght=500');
});
test('font aliases are extracted from guest ordered prefer list',()=>{
	assert.deepEqual(fontAliases('<fontconfig><alias><family>sans-serif</family><prefer><family>Foo</family><family>Bar</family></prefer></alias></fontconfig>').get('sans-serif'),['Foo','Bar']);
});
