import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const loadShims = () => {
	const src = fs.readFileSync(new URL('./pythonGuiShims.ts', import.meta.url), 'utf8');
	const shims = new Map();
	const re = /'([^']+\.py)':\s*`([\s\S]*?)`,/g;
	for (const match of src.matchAll(re)) shims.set(match[1], match[2]);
	return shims;
};

const withShimDir = (fn) => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibeos-pygui-'));
	try {
		for (const [rel, code] of loadShims()) {
			const full = path.join(dir, rel);
			fs.mkdirSync(path.dirname(full), { recursive: true });
			fs.writeFileSync(full, code);
		}
		return fn(dir);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
};

test('PyQt6 and PySide6 shims create widgets, dispatch button clicks, and quit cleanly', () => {
	withShimDir((dir) => {
		const script = `
import json, sys, types
log = []
events = []
js_mod = types.ModuleType('js')
def _call(raw):
    req = json.loads(raw)
    log.append(req)
    if req['op'] == 'pollEvent':
        if events:
            return json.dumps([events.pop(0)])
        return json.dumps([{'target': 0, 'signal': 'lastWindowClosed', 'args': []}])
    return 'null'
js_mod._vibeGuiCall = _call
sys.modules['js'] = js_mod
sys.path.insert(0, ${JSON.stringify(dir)})

from PyQt6.QtWidgets import QApplication, QWidget, QVBoxLayout, QLabel, QPushButton
from PySide6.QtCore import Signal, QTimer

app = QApplication(sys.argv)
win = QWidget()
win.setWindowTitle('Qt Test')
layout = QVBoxLayout(win)
label = QLabel('Initial')
btn = QPushButton('Click Me')
clicked = []
def on_click():
    clicked.append(True)
    label.setText('Clicked!')
    app.quit()
btn.clicked.connect(on_click)
layout.addWidget(label)
layout.addWidget(btn)
win.show()
events.append({'target': btn._vid, 'signal': 'clicked', 'args': [False]})
rc = app.exec()
assert rc == 0
assert clicked == [True]
assert any(r['op'] == 'qt.call' and r['method'] == 'setText' and r['args'] == ['Clicked!'] for r in log)
print('PYQT_OK')
`;
		const out = execFileSync('python3', ['-c', script], { encoding: 'utf8' });
		assert.match(out, /PYQT_OK/);
	});
});

test('gi.repository.Gtk shim creates GTK3 window, handles clicked signal, and quits cleanly', () => {
	withShimDir((dir) => {
		const script = `
import json, sys, types
log = []
events = []
js_mod = types.ModuleType('js')
def _call(raw):
    req = json.loads(raw)
    log.append(req)
    if req['op'] == 'pollEvent':
        if events:
            return json.dumps([events.pop(0)])
        return json.dumps([{'target': 0, 'signal': '__exit__', 'args': []}])
    return 'null'
js_mod._vibeGuiCall = _call
sys.modules['js'] = js_mod
sys.path.insert(0, ${JSON.stringify(dir)})

import gi
gi.require_version('Gtk', '3.0')
from gi.repository import Gtk

win = Gtk.Window(title='GTK Test')
box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6)
lbl = Gtk.Label(label='Hello')
btn = Gtk.Button(label='Press')
pressed = []
def on_press(widget):
    pressed.append(widget is btn)
    lbl.set_text('Pressed!')
    Gtk.main_quit()
btn.connect('clicked', on_press)
box.pack_start(lbl, False, False, 0)
box.pack_start(btn, False, False, 0)
win.add(box)
win.show_all()
events.append({'target': btn._vid, 'signal': 'clicked', 'args': []})
Gtk.main()
assert pressed == [True]
assert any(r['op'] == 'gtk.call' and r['method'] == 'set_text' and r['args'] == ['Pressed!'] for r in log)
print('GTK_OK')
`;
		const out = execFileSync('python3', ['-c', script], { encoding: 'utf8' });
		assert.match(out, /GTK_OK/);
	});
});
