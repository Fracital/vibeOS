// xfce4-taskmanager 1.6.0, src/process-tree-model.c.
// Release SHA-256: 29bdc7840ab8b9025f6c0e456a83a31090d1c9fd9e26b359baa4a4010cfb0b90.
// GPL-2.0-or-later; see COPYING.
// Worker projection of the sorted filtered shadow list/GNode tree.
// GtkTreeModel iterator and signal glue is replaced by structured snapshots.
// The incremental GNode notifications are not yet ported.

import type { TaskRow } from './task-manager.ts';

export interface ProcessNode {
	row: TaskRow;
	children: ProcessNode[];
}

export function createProcessTree(rows: readonly TaskRow[]): ProcessNode[] {
	const root: ProcessNode[] = [];
	const nodes = new Map<number, ProcessNode>();
	const waiting = new Map<number, ProcessNode[]>();
	for (const row of rows) {
		const node: ProcessNode = { row, children: [] };
		const parent = nodes.get(row.ppid);
		if (parent && row.ppid !== row.pid) parent.children.push(node);
		else {
			root.push(node);
			if (row.ppid !== row.pid) {
				const orphans = waiting.get(row.ppid) ?? [];
				orphans.push(node);
				waiting.set(row.ppid, orphans);
			}
		}
		if (!nodes.has(row.pid)) nodes.set(row.pid, node);
		for (const child of waiting.get(row.pid) ?? []) {
			if (child === node) continue;
			const index = root.indexOf(child);
			if (index < 0) continue;
			// Avoid cycles even when the process data is inconsistent.
			if (contains(child, node)) continue;
			root.splice(index, 1);
			node.children.push(child);
		}
		waiting.delete(row.pid);
	}
	return root;
}

function contains(parent: ProcessNode, child: ProcessNode): boolean {
	return parent === child || parent.children.some(node => contains(node, child));
}
