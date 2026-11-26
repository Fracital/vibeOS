import type {RegisterCommand} from '../../registry';
import source from './top.guest.js?raw';
export function registerCommands(register:RegisterCommand):void {
	register('top',{guestSource:source},{upstream:'procps-ng 4.0.4',description:'Display Linux processes'});
}
