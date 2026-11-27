// xfce4-appfinder src/appfinder-category-model.c, 1ce6be94d8bc0abdd8fd565a55133a1be90496b8.
// Copyright (C) 2011 Nick Schermer <nick@xfce.org>, GPL-2.0-or-later.
// GTK tree iterators, refcounts and icon surfaces are replaced by vgtk rows and icon lookup.

import { commandCategory, favoritesCategory, type Category } from './appfinder-model';

export const allApplications: Category = { id: 'all', name: 'All Applications', icon: 'applications-other' };

export class XfceAppfinderCategoryModel {
	categories: (Category | null)[] = [];

	setCategories(categories: Category[]): void {
		this.categories = [];
		for (const category of categories) this.categories.unshift(category);
		this.categories.unshift(null);
		this.categories.unshift(commandCategory);
		this.categories.unshift(favoritesCategory);
		this.categories.unshift(allApplications);
	}

	rowSeparatorFunc(index: number): boolean {
		return this.categories[index] === null;
	}

	findCategory(name: string | undefined): number {
		if (name) {
			const index = this.categories.findIndex(category => category?.name === name);
			if (index !== -1) return index;
		}
		return 0;
	}
}
