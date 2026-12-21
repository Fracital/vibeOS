import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const wasmPath = path.resolve(__dirname, '../../../public/vibedos-wasm/vibe-explorer.wasm');
const hostPath = path.resolve(__dirname, '../../dom/vibebox/explorerWasmHost.ts');

const VIEW_DETAILS = 0;
const VIEW_ICONS = 1;
const VIEW_LIST = 2;

const VK_LEFT = 0x25;
const VK_UP = 0x26;
const VK_RIGHT = 0x27;
const VK_DOWN = 0x28;
const VK_HOME = 0x24;
const VK_END = 0x23;

const ACTION_NONE = 0;
const ACTION_ACTIVATED = 2;
const ACTION_SELECTION = 3;
const ACTION_SCROLL = 5;

async function createCtx(width = 640, height = 300, era = 0) {
	const bytes = fs.readFileSync(wasmPath);
	const mod = await WebAssembly.compile(bytes);
	const inst = await WebAssembly.instantiate(mod, {});
	const ex = inst.exports;
	const enc = new TextEncoder();
	const dec = new TextDecoder();
	const h = ex.explorer_create(width, height, era);
	assert.ok(h > 0);
	const write = (s) => {
		const buf = enc.encode(s);
		const ptr = ex.explorer_scratch_ptr() >>> 0;
		new Uint8Array(ex.memory.buffer, ptr, buf.byteLength).set(buf);
		return { ptr, len: buf.byteLength };
	};
	const addItems = (count, kind = 0) => {
		for (let i = 0; i < count; i++) {
			const s = write(`item_${i}.txt`);
			ex.explorer_add_item(h, s.ptr, s.len, kind, (i + 1) * 512);
		}
	};
	const readName = (idx) => {
		const ptr = ex.explorer_get_item_name_ptr(h, idx) >>> 0;
		const len = ex.explorer_get_item_name_len(h, idx) >>> 0;
		return dec.decode(new Uint8Array(ex.memory.buffer, ptr, len));
	};
	const fbCopy = () => {
		const ptr = ex.explorer_fb_ptr(h) >>> 0;
		const len = ex.explorer_fb_len(h) >>> 0;
		return new Uint8Array(ex.memory.buffer, ptr, len).slice();
	};
	const dispose = () => ex.explorer_destroy(h);
	return { ex, h, write, addItems, readName, fbCopy, dispose, mod };
}

function regionHash(fb, width, x0, y0, x1, y1) {
	let hash = 2166136261 >>> 0;
	for (let y = y0; y < y1; y++) {
		for (let x = x0; x < x1; x++) {
			const i = (y * width + x) * 4;
			hash = Math.imul(hash ^ fb[i], 16777619) >>> 0;
			hash = Math.imul(hash ^ fb[i + 1], 16777619) >>> 0;
			hash = Math.imul(hash ^ fb[i + 2], 16777619) >>> 0;
		}
	}
	return hash;
}

test('view modes: explorer_get_view_mode stores active mode and clamps invalid values', async () => {
	const ctx = await createCtx();
	try {
		assert.equal(ctx.ex.explorer_get_view_mode(ctx.h), VIEW_DETAILS);
		ctx.ex.explorer_set_view_mode(ctx.h, VIEW_ICONS);
		assert.equal(ctx.ex.explorer_get_view_mode(ctx.h), VIEW_ICONS);
		ctx.ex.explorer_set_view_mode(ctx.h, VIEW_LIST);
		assert.equal(ctx.ex.explorer_get_view_mode(ctx.h), VIEW_LIST);
		ctx.ex.explorer_set_view_mode(ctx.h, 99);
		assert.equal(ctx.ex.explorer_get_view_mode(ctx.h), VIEW_DETAILS);
	} finally {
		ctx.dispose();
	}
});

test('view modes: Details, Icons, and List render distinct framebuffers', async () => {
	const ctx = await createCtx(640, 320, 0);
	try {
		ctx.addItems(8, 1);
		ctx.ex.explorer_set_view_mode(ctx.h, VIEW_DETAILS);
		ctx.ex.explorer_render(ctx.h);
		const hDetails = regionHash(ctx.fbCopy(), 640, 180, 56, 640, 290);

		ctx.ex.explorer_set_view_mode(ctx.h, VIEW_ICONS);
		ctx.ex.explorer_render(ctx.h);
		const hIcons = regionHash(ctx.fbCopy(), 640, 180, 56, 640, 290);

		ctx.ex.explorer_set_view_mode(ctx.h, VIEW_LIST);
		ctx.ex.explorer_render(ctx.h);
		const hList = regionHash(ctx.fbCopy(), 640, 180, 56, 640, 290);

		assert.notEqual(hDetails, hIcons, 'Details and Icons must render differently');
		assert.notEqual(hDetails, hList, 'Details and List must render differently');
		assert.notEqual(hIcons, hList, 'Icons and List must render differently');
	} finally {
		ctx.dispose();
	}
});

test('view modes: Details draws column header bar while Icons and List omit it', async () => {
	const ctx = await createCtx(640, 320, 0);
	try {
		// No items so y=56..78 is pure header in Details vs white background in Icons/List.
		ctx.ex.explorer_set_view_mode(ctx.h, VIEW_DETAILS);
		ctx.ex.explorer_render(ctx.h);
		const hDetails = regionHash(ctx.fbCopy(), 640, 190, 58, 300, 74);

		ctx.ex.explorer_set_view_mode(ctx.h, VIEW_ICONS);
		ctx.ex.explorer_render(ctx.h);
		const hIcons = regionHash(ctx.fbCopy(), 640, 190, 58, 300, 74);

		ctx.ex.explorer_set_view_mode(ctx.h, VIEW_LIST);
		ctx.ex.explorer_render(ctx.h);
		const hList = regionHash(ctx.fbCopy(), 640, 190, 58, 300, 74);

		assert.notEqual(hDetails, hIcons);
		assert.equal(hIcons, hList);
	} finally {
		ctx.dispose();
	}
});

test('view modes: Icons grid click, double-click, and 2D keyboard navigation', async () => {
	// width 640, XP pane 180 -> avail 460 -> cols = floor(460 / 96) = 4
	const ctx = await createCtx(640, 320, 0);
	try {
		ctx.addItems(10, 1);
		ctx.ex.explorer_set_view_mode(ctx.h, VIEW_ICONS);
		// Row 0, col 2 -> x = 180 + 2*96 + 20 = 392, y = 56 + 20 = 76
		assert.equal(ctx.ex.explorer_handle_click(ctx.h, 392, 76), ACTION_SELECTION);
		assert.equal(ctx.ex.explorer_get_selected_index(ctx.h), 2);
		// VK_DOWN moves by cols (4) -> index 6
		assert.equal(ctx.ex.explorer_handle_key(ctx.h, VK_DOWN), ACTION_SELECTION);
		assert.equal(ctx.ex.explorer_get_selected_index(ctx.h), 6);
		// VK_RIGHT moves by 1 -> index 7
		assert.equal(ctx.ex.explorer_handle_key(ctx.h, VK_RIGHT), ACTION_SELECTION);
		assert.equal(ctx.ex.explorer_get_selected_index(ctx.h), 7);
		// VK_UP moves by cols (4) -> index 3
		assert.equal(ctx.ex.explorer_handle_key(ctx.h, VK_UP), ACTION_SELECTION);
		assert.equal(ctx.ex.explorer_get_selected_index(ctx.h), 3);
		// VK_LEFT moves by 1 -> index 2
		assert.equal(ctx.ex.explorer_handle_key(ctx.h, VK_LEFT), ACTION_SELECTION);
		assert.equal(ctx.ex.explorer_get_selected_index(ctx.h), 2);
		// Double-click row 1, col 1 (index 5): x = 180 + 96 + 20 = 296, y = 56 + 76 + 20 = 152
		assert.equal(ctx.ex.explorer_handle_dblclick(ctx.h, 296, 152), ACTION_ACTIVATED);
		assert.equal(ctx.ex.explorer_get_last_activated_index(ctx.h), 5);
	} finally {
		ctx.dispose();
	}
});

test('view modes: List compact multi-column hit testing and arrow navigation', async () => {
	// width 640, XP pane 180 -> avail 460 -> cols = floor(460 / 180) = 2
	const ctx = await createCtx(640, 320, 0);
	try {
		ctx.addItems(8, 0);
		ctx.ex.explorer_set_view_mode(ctx.h, VIEW_LIST);
		// Row 1, col 1 (index 3): x = 180 + 180 + 20 = 380, y = 56 + 20 + 8 = 84
		assert.equal(ctx.ex.explorer_handle_click(ctx.h, 380, 84), ACTION_SELECTION);
		assert.equal(ctx.ex.explorer_get_selected_index(ctx.h), 3);
		// VK_DOWN steps by cols (2) -> index 5
		assert.equal(ctx.ex.explorer_handle_key(ctx.h, VK_DOWN), ACTION_SELECTION);
		assert.equal(ctx.ex.explorer_get_selected_index(ctx.h), 5);
		// VK_UP steps by cols (2) -> index 3
		assert.equal(ctx.ex.explorer_handle_key(ctx.h, VK_UP), ACTION_SELECTION);
		assert.equal(ctx.ex.explorer_get_selected_index(ctx.h), 3);
	} finally {
		ctx.dispose();
	}
});

test('scrollbar: hidden when items fit, visible with valid thumb when items overflow', async () => {
	const ctx = await createCtx(640, 260, 0);
	try {
		ctx.addItems(3, 0);
		assert.equal(ctx.ex.explorer_get_scrollbar_visible(ctx.h), 0);
		assert.equal(ctx.ex.explorer_get_max_scroll_y(ctx.h), 0);

		ctx.addItems(25, 0);
		assert.equal(ctx.ex.explorer_get_scrollbar_visible(ctx.h), 1);
		assert.ok(ctx.ex.explorer_get_max_scroll_y(ctx.h) > 0);
		const thumbH = ctx.ex.explorer_get_scrollbar_thumb_h(ctx.h);
		const thumbY0 = ctx.ex.explorer_get_scrollbar_thumb_y(ctx.h);
		assert.ok(thumbH >= 20, `expected thumb height >= 20, got ${thumbH}`);

		// Advance scroll_y to max and confirm thumb moves downward.
		const maxScroll = ctx.ex.explorer_get_max_scroll_y(ctx.h);
		ctx.ex.explorer_set_scroll_y(ctx.h, maxScroll);
		const thumbY1 = ctx.ex.explorer_get_scrollbar_thumb_y(ctx.h);
		assert.ok(thumbY1 > thumbY0, `expected thumb to move down (${thumbY0} -> ${thumbY1})`);

		// Confirm scrollbar renders non-white pixels on the right edge.
		ctx.ex.explorer_render(ctx.h);
		const fb = ctx.fbCopy();
		const hScroll = regionHash(fb, 640, 624, 78, 640, 240);
		assert.notEqual(hScroll, 0);
	} finally {
		ctx.dispose();
	}
});

test('scrollbar: mouse wheel scrolls up/down and clamps bounds', async () => {
	const ctx = await createCtx(640, 260, 0);
	try {
		ctx.addItems(30, 0);
		const maxScroll = ctx.ex.explorer_get_max_scroll_y(ctx.h);
		assert.ok(maxScroll > 0);

		// Scrolling up at 0 is a no-op.
		assert.equal(ctx.ex.explorer_handle_wheel(ctx.h, -40), ACTION_NONE);
		assert.equal(ctx.ex.explorer_get_scroll_y(ctx.h), 0);

		// Scrolling down advances scroll_y.
		assert.equal(ctx.ex.explorer_handle_wheel(ctx.h, 60), ACTION_SCROLL);
		assert.equal(ctx.ex.explorer_get_scroll_y(ctx.h), 60);

		// Huge positive wheel delta clamps to maxScroll.
		assert.equal(ctx.ex.explorer_handle_wheel(ctx.h, 99999), ACTION_SCROLL);
		assert.equal(ctx.ex.explorer_get_scroll_y(ctx.h), maxScroll);

		// Further positive delta is a no-op.
		assert.equal(ctx.ex.explorer_handle_wheel(ctx.h, 20), ACTION_NONE);

		// Scrolling back up clamps at 0.
		assert.equal(ctx.ex.explorer_handle_wheel(ctx.h, -99999), ACTION_SCROLL);
		assert.equal(ctx.ex.explorer_get_scroll_y(ctx.h), 0);
	} finally {
		ctx.dispose();
	}
});

test('scrollbar: arrow buttons and track clicks page and step scroll_y', async () => {
	const ctx = await createCtx(640, 260, 0);
	try {
		ctx.addItems(30, 0);
		// list_top = 78, view_h = 260 - 20 - 78 = 162, sb_x = 624, sb_bot = 240
		// Down arrow button click at (630, 234)
		assert.equal(ctx.ex.explorer_handle_click(ctx.h, 630, 234), ACTION_SCROLL);
		const afterDown = ctx.ex.explorer_get_scroll_y(ctx.h);
		assert.equal(afterDown, 20);

		// Up arrow button click at (630, 84)
		assert.equal(ctx.ex.explorer_handle_click(ctx.h, 630, 84), ACTION_SCROLL);
		assert.equal(ctx.ex.explorer_get_scroll_y(ctx.h), 0);

		// Click track below thumb to page down
		const thumbY = ctx.ex.explorer_get_scrollbar_thumb_y(ctx.h);
		const thumbH = ctx.ex.explorer_get_scrollbar_thumb_h(ctx.h);
		assert.equal(ctx.ex.explorer_handle_click(ctx.h, 630, thumbY + thumbH + 10), ACTION_SCROLL);
		assert.ok(ctx.ex.explorer_get_scroll_y(ctx.h) > 20, 'page down must advance scroll_y');

		// Click track above thumb to page up
		const newThumbY = ctx.ex.explorer_get_scrollbar_thumb_y(ctx.h);
		assert.ok(newThumbY > 94);
		assert.equal(ctx.ex.explorer_handle_click(ctx.h, 630, 96), ACTION_SCROLL);
		assert.equal(ctx.ex.explorer_get_scroll_y(ctx.h), 0);
	} finally {
		ctx.dispose();
	}
});

test('scrollbar: thumb drag moves scroll_y from top to max_scroll_y', async () => {
	const ctx = await createCtx(640, 260, 0);
	try {
		ctx.addItems(30, 0);
		const maxScroll = ctx.ex.explorer_get_max_scroll_y(ctx.h);
		assert.equal(ctx.ex.explorer_handle_scroll_drag(ctx.h, 224), ACTION_SCROLL);
		assert.equal(ctx.ex.explorer_get_scroll_y(ctx.h), maxScroll);

		assert.equal(ctx.ex.explorer_handle_scroll_drag(ctx.h, 94), ACTION_SCROLL);
		assert.equal(ctx.ex.explorer_get_scroll_y(ctx.h), 0);
	} finally {
		ctx.dispose();
	}
});

test('scroll-to-selection: VK_END and VK_HOME scroll in Icons and List views', async () => {
	const ctx = await createCtx(640, 260, 0);
	try {
		ctx.addItems(30, 1);

		for (const mode of [VIEW_ICONS, VIEW_LIST]) {
			ctx.ex.explorer_set_view_mode(ctx.h, mode);
			ctx.ex.explorer_handle_key(ctx.h, VK_HOME);
			assert.equal(ctx.ex.explorer_get_scroll_y(ctx.h), 0);
			assert.equal(ctx.ex.explorer_handle_key(ctx.h, VK_END), ACTION_SELECTION);
			assert.ok(
				ctx.ex.explorer_get_scroll_y(ctx.h) > 0,
				`expected scroll_y > 0 on VK_END for mode ${mode}`,
			);
			ctx.ex.explorer_handle_key(ctx.h, VK_HOME);
			assert.equal(ctx.ex.explorer_get_scroll_y(ctx.h), 0);
		}
	} finally {
		ctx.dispose();
	}
});

test('hit testing: explorer_hit_test_item ignores tasks pane, toolbar, scrollbar, and empty space', async () => {
	const ctx = await createCtx(640, 260, 0);
	try {
		ctx.addItems(25, 0);
		assert.equal(ctx.ex.explorer_hit_test_item(ctx.h, 10, 10), -1); // toolbar
		assert.equal(ctx.ex.explorer_hit_test_item(ctx.h, 40, 120), -1); // tasks pane
		assert.equal(ctx.ex.explorer_hit_test_item(ctx.h, 630, 120), -1); // scrollbar
		assert.equal(ctx.ex.explorer_hit_test_item(ctx.h, 220, 82), 0); // row 0
		assert.equal(ctx.ex.explorer_hit_test_item(ctx.h, 220, 102), 1); // row 1
		ctx.ex.explorer_handle_wheel(ctx.h, 40);
		assert.equal(ctx.ex.explorer_hit_test_item(ctx.h, 220, 82), 2); // scrolled row 2
	} finally {
		ctx.dispose();
	}
});

test('context actions: rename_item and remove_item mutate state and clamp selection/scroll', async () => {
	const ctx = await createCtx(640, 260, 0);
	try {
		ctx.addItems(4, 0);
		const newName = ctx.write('renamed.doc');
		assert.equal(ctx.ex.explorer_rename_item(ctx.h, 1, newName.ptr, newName.len), 1);
		assert.equal(ctx.readName(1), 'renamed.doc');
		assert.equal(ctx.ex.explorer_get_dirty(ctx.h), 1);

		// Select last item (3) then remove it -> selection clamps to 2
		ctx.ex.explorer_handle_key(ctx.h, VK_END);
		assert.equal(ctx.ex.explorer_get_selected_index(ctx.h), 3);
		assert.equal(ctx.ex.explorer_remove_item(ctx.h, 3), 1);
		assert.equal(ctx.ex.explorer_get_item_count(ctx.h), 3);
		assert.equal(ctx.ex.explorer_get_selected_index(ctx.h), 2);

		// Invalid indices fail cleanly
		assert.equal(ctx.ex.explorer_remove_item(ctx.h, 99), 0);
		assert.equal(ctx.ex.explorer_rename_item(ctx.h, 99, newName.ptr, newName.len), 0);
	} finally {
		ctx.dispose();
	}
});

test('scroll clamping: switching from Details to List clamps scroll_y', async () => {
	const ctx = await createCtx(640, 280, 0);
	try {
		ctx.addItems(18, 0);
		ctx.ex.explorer_set_view_mode(ctx.h, VIEW_DETAILS);
		ctx.ex.explorer_set_scroll_y(ctx.h, ctx.ex.explorer_get_max_scroll_y(ctx.h));
		assert.ok(ctx.ex.explorer_get_scroll_y(ctx.h) > 0);
		// In List view, 18 items fit in 9 rows * 20 = 180px <= view_h (204px) -> max scroll = 0
		ctx.ex.explorer_set_view_mode(ctx.h, VIEW_LIST);
		assert.equal(ctx.ex.explorer_get_max_scroll_y(ctx.h), 0);
		assert.equal(ctx.ex.explorer_get_scroll_y(ctx.h), 0);
	} finally {
		ctx.dispose();
	}
});

test('scroll clamping: explorer_resize growing viewport clamps scroll_y', async () => {
	const ctx = await createCtx(640, 220, 0);
	try {
		ctx.addItems(20, 0);
		ctx.ex.explorer_set_scroll_y(ctx.h, ctx.ex.explorer_get_max_scroll_y(ctx.h));
		assert.ok(ctx.ex.explorer_get_scroll_y(ctx.h) > 0);
		ctx.ex.explorer_resize(ctx.h, 640, 768);
		assert.equal(ctx.ex.explorer_get_max_scroll_y(ctx.h), 0);
		assert.equal(ctx.ex.explorer_get_scroll_y(ctx.h), 0);
	} finally {
		ctx.dispose();
	}
});

test('DOM host contract: editable address bar, view buttons, wheel, and context menu', () => {
	const src = fs.readFileSync(hostPath, 'utf8');
	assert.match(src, /data-explorer-address/);
	assert.match(src, /navigateTo\(addressInput\.value\)/);
	assert.match(src, /addEventListener\('wheel'/);
	assert.match(src, /handleScrollDrag/);
	assert.match(src, /data-explorer-context-menu/);
	assert.match(src, /label: 'Open'/);
	assert.match(src, /label: 'Rename'/);
	assert.match(src, /label: 'Delete'/);
	assert.match(src, /label: 'Properties'/);
	assert.match(src, /setViewMode/);
	assert.match(src, /EXPLORER_VIEW_MODE\.Icons/);
	assert.match(src, /EXPLORER_VIEW_MODE\.List/);
});

test('DOM host vibeOS rules: preventDefault on contextmenu, no stopPropagation on key/pointer/mouse', () => {
	const src = fs.readFileSync(hostPath, 'utf8');
	assert.match(src, /onRootContextMenu[\s\S]*?ev\.preventDefault\(\)/);
	assert.match(src, /onCanvasContextMenu[\s\S]*?ev\.preventDefault\(\)/);
	assert.doesNotMatch(src, /stopPropagation\s*\(/, 'host must never call stopPropagation()');
	assert.match(src, /getBoundingClientRect\(\)/);
	assert.doesNotMatch(src, /1280\s*[,x*]\s*720/, 'must never hardcode 1280x720');
	assert.match(src, /data-era/);
});

test('DOM host era theming: XP Luna Blue and Classic palettes are distinct', () => {
	const src = fs.readFileSync(hostPath, 'utf8');
	assert.match(src, /#316ac5/); // XP Luna selection highlight
	assert.match(src, /#0a246a/); // Classic navy selection highlight
	assert.match(src, /#ece9d8/); // XP toolbar face
	assert.match(src, /#d4d0c8/); // Classic 3D face
});
