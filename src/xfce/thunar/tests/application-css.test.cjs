const assert=require('node:assert/strict');
const {test}=require('node:test');
const {thunarApplicationCss,installThunarApplicationCss}=require('../thunar-application-css.ts');
test('application provider preserves upstream frame and drop rules, scoped to Thunar',()=>{
	assert.match(thunarApplicationCss,/\.thunar \.sidebar \{ border-top-style: solid !important; \}/);
	assert.match(thunarApplicationCss,/\.thunar \.standard-view \{ border-left-width: 0px !important; border-right-width: 0px !important; \}/);
	assert.match(thunarApplicationCss,/\.thunar \.standard-view\.drop-active \{ border-width: 2px !important; \}/);
	assert.ok(thunarApplicationCss.indexOf('.standard-view.drop-active')>thunarApplicationCss.indexOf('.standard-view {'));
	assert.ok(thunarApplicationCss.trim().split('\n').every(rule=>rule.startsWith('.thunar ')));
});
test('application CSS provider lifetime belongs to its window',()=>{
	const styles=new Set();
	const document={head:{append:style=>styles.add(style)},createElement:()=>({dataset:{},remove(){styles.delete(this)}})};
	const dispose=installThunarApplicationCss(document);
	const [style]=styles;assert.equal(style.textContent,thunarApplicationCss);
	dispose();assert.equal(styles.size,0);
});
