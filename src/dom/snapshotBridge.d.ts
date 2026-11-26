interface VibeosSnapshotOptions {
	scale: number;
	pixels(element: Element, tag: string, shown: number): string | null;
	prepareClone(live: Element, copy: Element): void | Promise<void>;
}
interface VibeosSnapshotResult {
	image: HTMLCanvasElement; x:number; y:number; width:number; height:number; taken:number; cost:number;
}
declare var vibeosSnapshot: {
	pageSnapshot(doc:Document,canvas:HTMLCanvasElement,options?:VibeosSnapshotOptions):Promise<VibeosSnapshotResult>;
	snapshotGather(doc:Document):Promise<boolean>;
};

// Vite transpiles the standalone legacy script as an opt-in side-effect module.
declare module '*?capture' {}
