// Route UI launchers through the selected native implementation before
// falling back to the original guest program. A CLI is still a kernel
// process, never a singleton GUI controller.
type SessionActionRoute='cli'|'gui'|'wasm';
export async function dispatchSessionAction(
	argv:readonly string[],
	route:(argv:readonly string[])=>SessionActionRoute,
	spawn:(argv:string[])=>unknown,
	launch:(argv:string[])=>Promise<boolean>,
):Promise<void>{
	if(route(argv)==='cli'){spawn([...argv]);return;}
	if(!await launch([...argv]))throw Error('Native session action dispatch failed');
}
type PreferredLauncher={
	replacesNative?(argv0:string):boolean;
	launchNative?(argv:string[],env:Record<string,string>):Promise<boolean>;
	spawn(argv:string[],options:{cwd:string;nativeOnly:true}):unknown;
};
export async function launchPreferredApplication(session:PreferredLauncher,argv:string[],dir:string):Promise<void>{
	if(session.replacesNative?.(argv[0])&&await session.launchNative?.(argv,{PWD:dir}))return;
	session.spawn(argv,{cwd:dir,nativeOnly:true});
}
