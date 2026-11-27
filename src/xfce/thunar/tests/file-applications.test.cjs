const {registerHooks}=require('node:module');
const {test}=require('node:test');
const assert=require('node:assert/strict');
registerHooks({resolve(s,c,n){try{return n(s,c)}catch(e){if(s.startsWith('.')&&!s.endsWith('.ts'))return n(s+'.ts',c);throw e}}});
const {ThunarFile,localLocation,fileLocation}=require('../thunar-file.ts');
const {getDefaultHandler,fileListGetApplications,launchDefaultHandler,associationSource}=require('../thunar-file-applications.ts');
const app=(id,shouldShow=true)=>({id,name:id,displayName:id,description:'',icon:'',executable:id,commandline:id,supportsFiles:true,supportsUris:false,shouldShow,thunarShouldShow:shouldShow});
const local=(mime)=>new ThunarFile(localLocation('/home/file'),{directory:false,size:0,mtime:0,mimeType:mime});
const types={contentType:async f=>f.getContentType(),contentTypeEquals:(a,b)=>a===b||[a,b].every(t=>['text/plain','text/x-alias'].includes(t))};
test('default handler requires URI capability only for non-local files; falls back to URI query',async()=>{
	const calls=[],fallback=app('fallback'),preferred=app('default');
	const source={defaultForType:async(m,u)=>{calls.push([m,u]);return u?null:preferred},queryDefaultHandler:async uri=>{calls.push(uri);return fallback}};
	assert.equal(await getDefaultHandler(local('text/plain'),source,types),preferred);
	const remote=new ThunarFile(fileLocation('sftp://host/file'),{directory:false,size:0,mtime:0,mimeType:'text/plain'});
	assert.equal(await getDefaultHandler(remote,source,types),fallback);
	assert.equal(await getDefaultHandler(local(undefined),source,types),fallback);
	assert.deepEqual(calls,[['text/plain',false],['text/plain',true],remote.uri,'file:///home/file']);
});
test('common applications preserve first list order, prepend default, skip equivalent adjacent MIME and filter visibility',async()=>{
	const a=app('a'),b=app('b'),hidden=app('hidden',false),c=app('c'),calls=[];
	const source={
		allForType:async m=>{calls.push(m);return m==='text/plain'?[a,b,hidden,c]:[{...a},{...b},{...hidden}]},
		defaultForType:async m=>m==='text/plain'?{...b}:a,
		appInfoEqual:(a,b)=>a.id===b.id,appInfoShouldShow:a=>a.shouldShow,
	};
	assert.deepEqual((await fileListGetApplications([local('text/plain'),local('text/x-alias'),local('text/other')],source,types)).map(a=>a.id),['b','a']);
	assert.deepEqual(calls,['text/plain','text/other']);
	assert.deepEqual(await fileListGetApplications([],source,types),[]);
	calls.length=0;
	assert.deepEqual(await fileListGetApplications([local(undefined),local('text/plain')],source,types),[]);
	assert.deepEqual(calls,[]);
});
test('default absent from enumerated list is prepended; disjoint selection short circuits',async()=>{
	const a=app('a'),b=app('b'),calls=[];
	const source={allForType:async m=>{calls.push(m);return m==='a'?[a]:[]},defaultForType:async m=>m==='a'?b:null,appInfoEqual:(a,b)=>a.id===b.id,appInfoShouldShow:a=>a.shouldShow};
	assert.deepEqual((await fileListGetApplications([local('a')],source,types)).map(a=>a.id),['b','a']);
	calls.length=0;
	assert.deepEqual(await fileListGetApplications([local('a'),local('b'),local('c')],source,types),[]);
	assert.deepEqual(calls,['a','b']);
});


test('worker association bridge includes NoDisplay helper and launches actual provider default',async()=>{
	const hidden={...app('mime-helper'),shouldShow:false,thunarShouldShow:true},calls=[];
	const service={defaultForType:async()=>hidden,allForType:async()=>[hidden],queryDefaultHandler:async()=>null,launchAppInfo:async(a,uris)=>{calls.push([a.id,uris]);return true}};
	const file=local('text/plain');
	assert.deepEqual(await fileListGetApplications([file],associationSource(service),types),[hidden]);
	await launchDefaultHandler(file,service,types);assert.deepEqual(calls,[['mime-helper',['file:///home/file']]]);
	service.launchAppInfo=async()=>false;await assert.rejects(launchDefaultHandler(file,service,types),{code:'FAILED'});
});
