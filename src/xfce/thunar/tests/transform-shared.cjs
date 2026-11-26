// Node 26's strip-only loader does not support parameter properties used by
// the shared MIME model. Test its exact source via TypeScript transpilation.
const {registerHooks}=require('node:module');
const {readFileSync}=require('node:fs');
const ts=require('typescript');
registerHooks({load(url,context,next){
	if(!url.endsWith('/src/dom/appInfoModel.ts')&&!url.endsWith('/src/vgtk/platform/guestMime.ts'))return next(url,context);
	return {format:'module',shortCircuit:true,source:ts.transpileModule(readFileSync(new URL(url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText};
}});
