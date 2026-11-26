// Shared contract between nativeSession's process-local Broadway GDK
// root backing and the native session controller. Not desktop composition.
export interface RootScreenshot {
	width:number;
	height:number;
	rgba:Uint8Array;
	displayName:string;
}
export interface RootWindowProvider {
	captureRootWindow?():RootScreenshot|undefined|Promise<RootScreenshot|undefined>;
}
