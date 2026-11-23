// SPDX-License-Identifier: GPL-2.0-or-later
// JS host demonstration for the native WebAssembly algorithm adaptation in
// wasm/xfce/xfce-proof.c. This is not the GTK/X11 xfce4-panel or session daemon.
export async function mount(api) {
	const root = api.root;
	const exports = api.exports;
	if(exports?.xfce_proof_api_version?.() !== 1)
		throw Error('Unrecognized Xfce WebAssembly module API');
	const create = (tag, text = '') => {
		const item = document.createElement(tag);
		if(text)item.textContent = text;
		return item;
	};
	const wrapper = create('div');
	wrapper.style.cssText = 'display:flex;flex-direction:column;gap:15px;padding:16px 22px 25px;';
	const title = create('h2', 'Xfce panel and session C algorithm proof');
	title.style.margin = '0';
	const note = create('p', 'Upstream-derived native C routines are compiled to WebAssembly. Layout, items, session controls and previews are JavaScript. Full GTK, Xfconf, X11 and process supervision are not included.');
	note.style.cssText = 'margin:0;color:#555;line-height:1.5;';
	wrapper.append(title, note);
	const controls = create('div');
	controls.style.cssText = 'display:flex;align-items:center;gap:10px;flex-wrap:wrap;';
	const orientation = create('select');
	for(const [id, label] of [['1', 'Horizontal panel'], ['0', 'Vertical panel']]){
		const option = create('option', label);
		option.value = id;
		orientation.append(option);
	}
	const rows = create('select');
	for(const count of [1, 2, 3, 4]){
		const option = create('option', count + (count === 1 ? ' row' : ' rows'));
		option.value = String(count);
		rows.append(option);
	}
	rows.value = '2';
	const rerender = create('button', 'Recalculate in WASM');
	controls.append(orientation, rows, rerender);
	const scene = create('div');
	scene.style.cssText = 'position:relative;min-height:128px;background:#181818;border:1px solid #333;padding:3px;overflow:auto;';
	const result = create('pre');
	result.style.cssText = 'max-height:140px;overflow:auto;padding:12px;background:#fff;white-space:pre-wrap;';
	const items = [
		{name: 'Applications', length: 100, small: false},
		{name: 'Terminal', length: 48, small: true},
		{name: 'Browser', length: 48, small: true},
		{name: 'Editor', length: 48, small: true},
		{name: 'Taskbar', length: 148, small: false},
		{name: 'Clock', length: 78, small: true},
	];
	const stride = 6;
	const ptr = exports.malloc(items.length * stride * 4);
	if(!ptr)throw Error('WASM allocation failed');
	const runLayout = () => {
		const horizontal = Number(orientation.value);
		const rowCount = Number(rows.value);
		const view = new Int32Array(exports.memory.buffer, ptr, items.length * stride);
		items.forEach((item, i) => view.set([item.length, item.small ? 1 : 0, 0, 0, 0, 0], i * stride));
		const size = exports.xfce_panel_pack(ptr, items.length, 28, rowCount, horizontal);
		if(size < 0)throw Error('C panel packing rejected the input');
		scene.replaceChildren();
		scene.style.minHeight = horizontal ? '128px' : '320px';
		const dimensions = horizontal ? {width: Math.max(1, size), height: 28 * rowCount} :
			{width: 28 * rowCount, height: Math.max(1, size)};
		const panel = create('div');
		panel.style.cssText = 'position:relative;background:#232323;border:1px solid #555;';
		panel.style.width = dimensions.width + 'px';
		panel.style.height = dimensions.height + 'px';
		const output = [];
		items.forEach((item, i) => {
			const [requested, small, x, y, width, height] = Array.from(view.slice(i * stride, i * stride + stride));
			const tile = create('div', item.name);
			tile.style.cssText = 'box-sizing:border-box;position:absolute;display:flex;align-items:center;justify-content:center;border:1px solid #598ac4;background:#3a5a7f;color:#fff;font-size:10px;overflow:hidden;white-space:nowrap;';
			tile.style.left = x + 'px';
			tile.style.top = y + 'px';
			tile.style.width = width + 'px';
			tile.style.height = height + 'px';
			panel.append(tile);
			output.push(item.name.padEnd(13) + ' x=' + String(x).padStart(3) +
				' y=' + String(y).padStart(3) + ' w=' + String(width).padStart(3) +
				' h=' + String(height).padStart(3) + ' small=' + small + ' req=' + requested);
		});
		scene.append(panel);
		result.textContent = 'C exported xfce_panel_pack returned ' + size + 'px\n' + output.join('\n');
		api.sendMessage('status', 'Native Xfce panel packing: ' + items.length + ' items, ' + size + 'px');
	};
	orientation.addEventListener('change', runLayout);
	rows.addEventListener('change', runLayout);
	rerender.addEventListener('click', runLayout);
	const session = create('section');
	session.style.cssText = 'display:flex;flex-direction:column;gap:9px;border:1px solid #aaa;background:#f7f7f7;padding:12px;';
	const sessionTitle = create('h3', 'Session state machine');
	sessionTitle.style.margin = '0';
	const stateName = ['STARTUP', 'IDLE', 'CHECKPOINT', 'SHUTDOWN', 'SHUTDOWN_PHASE2'];
	let state = 0;
	const stateLabel = create('output', 'Native state: STARTUP');
	const sessionButtons = create('div');
	sessionButtons.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;';
	for(const [index, name] of stateName.entries()){
		const control = create('button', name);
		control.addEventListener('click', () => {
			const next = exports.xfce_session_transition(state, index);
			if(next < 0){
				stateLabel.textContent = 'Rejected transition: ' + stateName[state] + ' to ' + name;
				return;
			}
			state = next;
			stateLabel.textContent = 'Native state: ' + stateName[state];
			api.sendMessage('status', 'Xfce session state ' + stateName[state]);
		});
		sessionButtons.append(control);
	}
	session.append(sessionTitle, stateLabel, sessionButtons);
	wrapper.append(controls, scene, result, session);
	root.replaceChildren(wrapper);
	runLayout();
	api.log('Xfce C panel/session WASM ABI v' + exports.xfce_proof_api_version());
	return () => {
		exports.free(ptr);
		wrapper.remove();
	};
}
