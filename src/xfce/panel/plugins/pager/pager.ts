// xfce4-panel e801d6e2, plugins/pager/pager.c.
// GPL-2.0-or-later. Broadway uses the non-X11 pager-buttons path.
import type { WindowList, WorkspaceInfo } from '../../../../vgtk/platform/index.ts';
import type { PanelProperties } from '../../panel-application.ts';

export interface PagerState {
	workspaces: WorkspaceInfo[];
	active: number;
	rows: number;
	numbering: boolean;
}
export class PagerPlugin {
	constructor(private readonly windows: WindowList, private readonly properties: PanelProperties) {}
	snapshot(): PagerState {
		return { workspaces: this.windows.listWorkspaces(), active: this.windows.getWorkspace(),
			rows: Math.max(1, Math.min(50, Number(this.properties.rows ?? 1))),
			numbering: this.properties.numbering === true };
	}
	async scrollEvent(dx: number, dy: number): Promise<void> {
		if (this.properties['workspace-scrolling'] === false) return;
		const direction = Math.sign(dy || dx);
		if (!direction) return;
		const {workspaces, active} = this.snapshot();
		if (workspaces.length <= 1) return;
		const index = workspaces.findIndex(w => w.id === active);
		if (index < 0) return;
		let next = index + direction;
		if (this.properties['wrap-workspaces'] === true)
			next = (next + workspaces.length) % workspaces.length;
		if (next >= 0 && next < workspaces.length && next !== index)
			await this.windows.activateWorkspace(workspaces[next].id);
	}
	async workspaceButtonToggled(id: number): Promise<void> {
		if (id !== this.windows.getWorkspace() && this.windows.listWorkspaces().some(w => w.id === id))
			await this.windows.activateWorkspace(id);
	}
}
