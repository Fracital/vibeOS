// The WM close button runs the native frame's beforeClose. Load that exact
// source block from sessionPage.ts and check GTK delete-event semantics.
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {readFileSync}=require('node:fs');
const ts=require('typescript');
const source=readFileSync(require.resolve('../platform/sessionPage.ts'),'utf8');
const start=source.indexOf('beforeClose(){\n\t\t\t\t\t\tif(view.approved)return true;');
assert.ok(start>=0,'beforeClose block moved');
const end=source.indexOf('\t\t\t\t\t},',start);
const body=source.slice(start+'beforeClose()'.length,end+'\t\t\t\t\t}'.length);
const make=new Function('view','requestClose','id',ts.transpile('return function()'+body,{target:ts.ScriptTarget.ES2022}));
test('delete-event true keeps the window; false, absent or a throw closes it; approved closes at once',()=>{
	for(const [program,expected,closes] of [[{deleteEvent:()=>true},false,0],[{deleteEvent:()=>false},false,1],[{},false,1],[undefined,false,1],[{deleteEvent(){throw Error('x');}},false,1]]){
		const view={approved:false,program};let requested=0;
		const error=console.error;console.error=()=>{};
		try{assert.equal(make(view,()=>requested++,'terminal#1')(),expected);}finally{console.error=error;}
		assert.equal(requested,closes);
	}
	let asked=0;const view={approved:true,program:{deleteEvent:()=>{asked++;return true;}}};
	assert.equal(make(view,()=>assert.fail('no request when approved'),'t')(),true);assert.equal(asked,0);
});
