import { installDom } from './vgtk.test-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

installDom();

const { GtkFileChooserDialog, GtkFileChooserButton } = await import('../widgets/chooser.ts');

function sidebarPlaces(dialog) {
	const sidebar = dialog.element.children.length
		? findByClass(dialog.element, 'g-filechooser-sidebar')
		: null;
	assert.ok(sidebar, 'sidebar element exists');
	return sidebar.children;
}

function findByClass(root, className) {
	if (root.classList?.contains(className)) return root;
	for (const child of root.children ?? []) {
		const hit = findByClass(child, className);
		if (hit) return hit;
	}
	return null;
}

test('addShortcutFolder validates paths, avoids duplicates, and renders shortcuts in the sidebar', () => {
	const dialog = new GtkFileChooserDialog({ title: 'Open', action: 'open', visible: true });
	try {
		const baselineChildren = sidebarPlaces(dialog).length;
		assert.deepEqual(dialog.listShortcutFolders(), []);

		// Reject empty, whitespace, and relative paths.
		assert.equal(dialog.addShortcutFolder(''), false);
		assert.equal(dialog.addShortcutFolder('   '), false);
		assert.equal(dialog.addShortcutFolder('relative/path'), false);
		assert.deepEqual(dialog.listShortcutFolders(), []);
		assert.equal(sidebarPlaces(dialog).length, baselineChildren);

		// Add valid paths (normalizing trailing slashes and dot segments).
		assert.equal(dialog.addShortcutFolder('/usr/share/applications/'), true);
		assert.equal(dialog.addShortcutFolder('/home/user/.local/share/../share/applications'), true);
		assert.deepEqual(dialog.listShortcutFolders(), [
			'/usr/share/applications',
			'/home/user/.local/share/applications',
		]);

		// Duplicates (including unnormalized equivalents) are rejected.
		assert.equal(dialog.addShortcutFolder('/usr/share/applications'), false);
		assert.equal(dialog.addShortcutFolder('/usr/share/applications/'), false);
		assert.equal(dialog.listShortcutFolders().length, 2);

		// Sidebar now includes 1 extra separator + 2 shortcut rows.
		const children = sidebarPlaces(dialog);
		assert.equal(children.length, baselineChildren + 1 + 2);
		const shortcutRows = children.filter(el => el.classList.contains('g-filechooser-shortcut'));
		assert.equal(shortcutRows.length, 2);
		assert.equal(shortcutRows[0].getAttribute('data-shortcut-folder'), '/usr/share/applications');
		assert.equal(shortcutRows[0].textContent, 'applications');
		assert.equal(shortcutRows[1].getAttribute('data-shortcut-folder'), '/home/user/.local/share/applications');

		// Clicking a shortcut row navigates to that folder.
		const requested = [];
		dialog.connect('folder-requested', (_d, path) => requested.push(path));
		shortcutRows[0].dispatchEvent({ type: 'click', defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } });
		assert.deepEqual(requested, ['/usr/share/applications']);
		assert.equal(dialog.getCurrentFolder(), '/usr/share/applications');

		// listShortcutFolders returns a defensive copy.
		const copy = dialog.listShortcutFolders();
		copy.push('/tmp');
		assert.equal(dialog.listShortcutFolders().length, 2);
	} finally {
		dialog.destroy();
	}
});

test('removeShortcutFolder removes matching shortcuts and re-renders sidebar cleanly', () => {
	const dialog = new GtkFileChooserDialog({ title: 'Open', action: 'open', visible: true });
	try {
		const baselineChildren = sidebarPlaces(dialog).length;
		dialog.addShortcutFolder('/usr/share/applications');
		dialog.addShortcutFolder('/opt/apps');

		assert.equal(dialog.removeShortcutFolder(''), false);
		assert.equal(dialog.removeShortcutFolder('relative'), false);
		assert.equal(dialog.removeShortcutFolder('/does/not/exist'), false);

		assert.equal(dialog.removeShortcutFolder('/usr/share/applications/'), true);
		assert.deepEqual(dialog.listShortcutFolders(), ['/opt/apps']);
		assert.equal(sidebarPlaces(dialog).length, baselineChildren + 1 + 1);

		assert.equal(dialog.removeShortcutFolder('/opt/apps'), true);
		assert.deepEqual(dialog.listShortcutFolders(), []);
		// Separator disappears again once no custom shortcuts remain.
		assert.equal(sidebarPlaces(dialog).length, baselineChildren);
	} finally {
		dialog.destroy();
	}
});

test('GtkFileChooserButton forwards shortcut folders to attached dialog', () => {
	const button = new GtkFileChooserButton({ title: 'Select', action: 'open', visible: true });
	const dialog = new GtkFileChooserDialog({ title: 'Select', action: 'open', visible: true });
	try {
		assert.equal(button.addShortcutFolder('/usr/share/applications'), true);
		assert.equal(button.addShortcutFolder('/usr/share/applications/'), false);
		assert.equal(button.addShortcutFolder('/var/data'), true);
		assert.equal(button.removeShortcutFolder('/var/data'), true);
		assert.deepEqual(button.listShortcutFolders(), ['/usr/share/applications']);

		button.attachDialog(dialog);
		assert.deepEqual(dialog.listShortcutFolders(), ['/usr/share/applications']);
	} finally {
		dialog.destroy();
		button.destroy();
	}
});
