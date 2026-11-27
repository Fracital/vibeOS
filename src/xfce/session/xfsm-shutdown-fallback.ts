// xfce4-session f6e8535b, xfsm-shutdown-fallback.c.
// The frozen Broadway target has neither HAVE_POLKIT nor BACKEND_TYPE_*.
// The compiled fallback selects error text, never executes a host command.
export type FallbackAction = 'shutdown'|'restart'|'suspend'|'hibernate'|'hybrid-sleep';
const commands:Record<FallbackAction,string> = {
	shutdown:'/sbin/shutdown -h now',
	restart:'/sbin/shutdown -r now',
	suspend:'/usr/bin/false',
	hibernate:'/usr/bin/false',
	'hybrid-sleep':'/usr/bin/false',
};
export function checkAuthPolkit(_actionId:string):boolean { return false; }
export function fallbackAuth(_action:FallbackAction):boolean {
	return checkAuthPolkit('org.xfce.session.xfsm-shutdown-helper');
}
export function fallbackCanSleep(_action:'suspend'|'hibernate'|'hybrid-sleep'):boolean { return false; }
export function fallbackTryAction(action:FallbackAction):never {
	throw Error('Failed to '+action+' ('+commands[action]+')');
}
