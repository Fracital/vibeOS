// GTK 3.24 gtk/gtksizerequest.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// Copyright (C) 2007-2010 Openismus GmbH, LGPL-2.0-or-later.
// gtk_distribute_natural_allocation, without GtkRequestedSize.data.
export interface RequestedSize { minimum: number; natural: number }

export function distributeNaturalAllocation(extra: number, requests: RequestedSize[]): number {
	// distribute equally among the children until each reaches its natural size.
	if (extra < 0) return 0;
	const sorted = requests.map((request, index) => ({ index, gap: Math.max(0, request.natural - request.minimum) }))
		.sort((a, b) => a.gap - b.gap || a.index - b.index);
	for (let i = 0; i < sorted.length && extra > 0; i++) {
		const request = requests[sorted[i].index];
		const glue = Math.ceil(extra / (sorted.length - i));
		const add = Math.min(glue, Math.max(0, request.natural - request.minimum));
		request.minimum += add;
		extra -= add;
	}
	return extra;
}
