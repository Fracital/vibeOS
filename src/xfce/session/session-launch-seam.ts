// Agreed host contract: .handoff/session-launch-seam.md. Implemented by
// port-vgtk's real NativePortRuntime. Worker-owned ports have no fake PID.
import type { ProgramMessage } from '../../vgtk/shell';
export interface SessionClientLifecycle {
	onExit(callback: () => void): () => void;
	stop(): Promise<void>;
}
export type SessionClientLaunch =
	| { kind: 'native'; ready: Promise<void>; lifecycle: SessionClientLifecycle }
	| { kind: 'guest'; pid: number };
export type SessionClientLauncher = (argv: string[], options?: {
	cwd?: string; env?: Record<string,string>;
}) => Promise<SessionClientLaunch>;
export interface SessionBootModal { close(): Promise<void> }
export interface SessionHostExtension {
	launchSessionClient: SessionClientLauncher;
	openBootModal(options: {title:string;modal:true;kind:'popup';resizable:false}, receiver: {
		receive(message: ProgramMessage): void | Promise<void>;
		cancel(): void;
	}): Promise<SessionBootModal>;
}
