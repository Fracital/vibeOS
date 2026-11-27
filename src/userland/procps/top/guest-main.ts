// Dusk's node script runner waits for active handles, not an exported promise.
import {run_guest,type GuestRuntime} from './guest.ts';
const runtime=globalThis as unknown as GuestRuntime;
// Register a live handle synchronously, before the first proc/tty await.
// Remove it on both exit paths so the interpreter never exits between frames.
const active=setInterval(()=>{},1000);
void run_guest(runtime).then(code=>{clearInterval(active);runtime.process.exit(code);},error=>{
	clearInterval(active);
	runtime.process.stderr.write('top: '+String(error?.message??error)+'\n');
	runtime.process.exit(1);
});
