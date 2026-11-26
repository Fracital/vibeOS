// gtkcellrenderertoggle.c: activation emits the model path, never writes it.
import { GObject } from '../object';
export class GtkCellRendererToggle extends GObject {
	constructor(properties:Record<string,unknown>={}) {
		super({active:false,activatable:true,radio:false,inconsistent:false,sensitive:true,...properties});
	}
	activate(path:string,activatable=this.getProperty<boolean>('activatable')):boolean {
		if(!activatable||!this.getProperty('sensitive')) return false;
		this.emit('toggled',path);
		return true;
	}
}
