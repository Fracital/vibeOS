// Pure-Python site-packages shims installed into Pyodide's worker filesystem
// on boot so `import PyQt6`, `import PySide6`, and `from gi.repository import Gtk`
// open native vQt and vGTK windows on the vibeOS desktop.

export const PYTHON_GUI_SITE_DIR = '/usr/lib/vibeos-python';

export const PYTHON_GUI_SHIMS: Record<string, string> = {
	'_vibe_gui.py': `
import json, time
from js import _vibeGuiCall

_next_id = 1
_handlers = {}
_timers = {}
_next_timer_id = 1
_running = False
_exit_code = 0

def alloc_id():
    global _next_id
    i = _next_id
    _next_id += 1
    return i

def call(op, **kwargs):
    payload = {'op': op}
    payload.update(kwargs)
    raw = _vibeGuiCall(json.dumps(payload))
    if not raw:
        return None
    return json.loads(raw)

def connect(target_id, signal_name, callback):
    key = (int(target_id), str(signal_name))
    lst = _handlers.setdefault(key, [])
    lst.append(callback)
    return len(lst)

def disconnect(target_id, signal_name, callback=None):
    key = (int(target_id), str(signal_name))
    if callback is None:
        _handlers.pop(key, None)
    else:
        lst = _handlers.get(key)
        if lst and callback in lst:
            lst.remove(callback)

def emit_local(target_id, signal_name, args=()):
    key = (int(target_id), str(signal_name))
    for fn in list(_handlers.get(key, ())):
        try:
            fn(*args)
        except TypeError:
            fn()

def add_timer(interval_ms, callback, single_shot=False):
    global _next_timer_id
    tid = _next_timer_id
    _next_timer_id += 1
    ms = max(1, int(interval_ms))
    _timers[tid] = {
        'interval': ms / 1000.0,
        'next': time.monotonic() + (ms / 1000.0),
        'cb': callback,
        'single': bool(single_shot),
    }
    return tid

def remove_timer(tid):
    _timers.pop(tid, None)

def quit_loop(code=0):
    global _running, _exit_code
    _exit_code = int(code)
    _running = False
    try:
        call('quit')
    except Exception:
        pass

def run_loop(quit_on_last_window=True):
    global _running, _exit_code
    _running = True
    _exit_code = 0
    while _running:
        now = time.monotonic()
        wait_ms = 50
        due = []
        for tid, t in list(_timers.items()):
            rem = (t['next'] - now) * 1000.0
            if rem <= 0:
                due.append(tid)
            elif rem < wait_ms:
                wait_ms = max(10, int(rem))
        for tid in due:
            t = _timers.get(tid)
            if not t:
                continue
            if t['single']:
                _timers.pop(tid, None)
            else:
                t['next'] = time.monotonic() + t['interval']
            res = t['cb']()
            if res is False:
                _timers.pop(tid, None)
        if not _running:
            break
        events = call('pollEvent', timeoutMs=wait_ms)
        if not isinstance(events, list):
            continue
        for ev in events:
            sig = ev.get('signal', '')
            tgt = int(ev.get('target', 0))
            args = ev.get('args', [])
            if sig == '__exit__':
                _running = False
                break
            if sig == 'lastWindowClosed' and quit_on_last_window:
                emit_local(0, 'lastWindowClosed', ())
                _running = False
                break
            emit_local(tgt, sig, args)
    return _exit_code
`,

	'PyQt6/__init__.py': `
from . import QtCore, QtGui, QtWidgets
__all__ = ['QtCore', 'QtGui', 'QtWidgets']
`,

	'PyQt6/QtCore.py': `
import _vibe_gui

class Qt:
    Horizontal = 1
    Vertical = 2
    class Orientation:
        Horizontal = 1
        Vertical = 2
    class AlignmentFlag:
        AlignLeft = 1
        AlignRight = 2
        AlignHCenter = 4
        AlignTop = 32
        AlignBottom = 64
        AlignVCenter = 128
        AlignCenter = 132
    AlignLeft = 1
    AlignRight = 2
    AlignHCenter = 4
    AlignTop = 32
    AlignBottom = 64
    AlignVCenter = 128
    AlignCenter = 132
    class CheckState:
        Unchecked = 0
        PartiallyChecked = 1
        Checked = 2

class _BoundSignal:
    def __init__(self, target_id, name):
        self._target = target_id
        self._name = name
    def connect(self, fn):
        _vibe_gui.connect(self._target, self._name, fn)
    def disconnect(self, fn=None):
        _vibe_gui.disconnect(self._target, self._name, fn)
    def emit(self, *args):
        _vibe_gui.emit_local(self._target, self._name, args)

class pyqtSignal:
    def __init__(self, *types):
        self._types = types
        self._name = None
    def __set_name__(self, owner, name):
        self._name = name
    def __get__(self, obj, objtype=None):
        if obj is None:
            return self
        return _BoundSignal(getattr(obj, '_vid', id(obj)), self._name or 'signal')

def pyqtSlot(*args, **kwargs):
    def _dec(fn):
        return fn
    if len(args) == 1 and callable(args[0]) and not kwargs:
        return args[0]
    return _dec

Signal = pyqtSignal
Slot = pyqtSlot

class QSize:
    def __init__(self, w=0, h=0):
        self._w = int(w)
        self._h = int(h)
    def width(self): return self._w
    def height(self): return self._h

class QPoint:
    def __init__(self, x=0, y=0):
        self._x = int(x)
        self._y = int(y)
    def x(self): return self._x
    def y(self): return self._y

class QObject:
    def __init__(self, parent=None):
        self._parent = parent
        if not hasattr(self, '_vid'):
            self._vid = _vibe_gui.alloc_id()
    def parent(self):
        return self._parent

class QTimer(QObject):
    def __init__(self, parent=None):
        super().__init__(parent)
        self._tid = None
        self._interval = 1000
        self._single = False
        self.timeout = _BoundSignal(self._vid, 'timeout')
    def setInterval(self, ms):
        self._interval = int(ms)
    def setSingleShot(self, single):
        self._single = bool(single)
    def start(self, ms=None):
        self.stop()
        if ms is not None:
            self._interval = int(ms)
        self._tid = _vibe_gui.add_timer(self._interval, lambda: self.timeout.emit(), self._single)
    def stop(self):
        if self._tid is not None:
            _vibe_gui.remove_timer(self._tid)
            self._tid = None
    @staticmethod
    def singleShot(ms, fn):
        _vibe_gui.add_timer(int(ms), fn, True)

class QCoreApplication(QObject):
    _instance = None
    def __init__(self, argv=None):
        super().__init__()
        QCoreApplication._instance = self
        self._argv = list(argv or [])
    @classmethod
    def instance(cls):
        return cls._instance
    @staticmethod
    def quit():
        _vibe_gui.quit_loop(0)
    @staticmethod
    def exit(code=0):
        _vibe_gui.quit_loop(code)
    def exec(self):
        return _vibe_gui.run_loop(True)
    exec_ = exec
`,

	'PyQt6/QtGui.py': `
import _vibe_gui
from .QtCore import QObject, _BoundSignal, QCoreApplication

class QAction(QObject):
    def __init__(self, text='', parent=None):
        if not isinstance(text, str):
            parent = text
            text = ''
        super().__init__(parent)
        _vibe_gui.call('qt.create', id=self._vid, kind='QAction', props={'text': text})
        self.triggered = _BoundSignal(self._vid, 'triggered')
    def setText(self, text):
        _vibe_gui.call('qt.call', id=self._vid, method='setText', args=[str(text)])
    def setEnabled(self, enabled):
        _vibe_gui.call('qt.call', id=self._vid, method='setEnabled', args=[bool(enabled)])

class QFont:
    def __init__(self, family='sans-serif', pointSize=10, weight=400, italic=False):
        self._family = family
        self._size = pointSize
        self._weight = weight
        self._italic = italic
    def family(self): return self._family
    def pointSize(self): return self._size
    def setPointSize(self, sz): self._size = sz
    def setBold(self, bold): self._weight = 700 if bold else 400

class QColor:
    def __init__(self, r=0, g=0, b=0, a=255):
        if isinstance(r, str):
            self._hex = r
        else:
            self._hex = '#%02x%02x%02x' % (int(r), int(g), int(b))
    def name(self): return self._hex

class QIcon:
    def __init__(self, name=''):
        self._name = str(name)

class QPixmap:
    def __init__(self, *args):
        self._args = args

class QGuiApplication(QCoreApplication):
    pass
`,

	'PyQt6/QtWidgets.py': `
import _vibe_gui
from .QtCore import Qt, QObject, _BoundSignal, QCoreApplication
from .QtGui import QGuiApplication

class QApplication(QGuiApplication):
    def __init__(self, argv=None):
        super().__init__(argv)
        self.lastWindowClosed = _BoundSignal(0, 'lastWindowClosed')
    def setApplicationName(self, name):
        self._name = str(name)
    def setStyle(self, style):
        self._style = str(style)

class QLayout(QObject):
    def __init__(self, kind, parent=None):
        super().__init__(parent)
        _vibe_gui.call('qt.create', id=self._vid, kind=kind, props={})
        if isinstance(parent, QWidget):
            parent.setLayout(self)
    def setSpacing(self, px):
        _vibe_gui.call('qt.call', id=self._vid, method='setSpacing', args=[int(px)])
    def setContentsMargins(self, l, t, r, b):
        _vibe_gui.call('qt.call', id=self._vid, method='setContentsMargins', args=[int(l), int(t), int(r), int(b)])

class QBoxLayout(QLayout):
    def addWidget(self, widget, stretch=0, alignment=0):
        _vibe_gui.call('qt.call', id=self._vid, method='addWidget', args=[widget._vid, int(stretch)])
    def addLayout(self, layout, stretch=0):
        _vibe_gui.call('qt.call', id=self._vid, method='addLayout', args=[layout._vid, int(stretch)])
    def addStretch(self, stretch=1):
        _vibe_gui.call('qt.call', id=self._vid, method='addStretch', args=[int(stretch)])

class QVBoxLayout(QBoxLayout):
    def __init__(self, parent=None):
        super().__init__('QVBoxLayout', parent)

class QHBoxLayout(QBoxLayout):
    def __init__(self, parent=None):
        super().__init__('QHBoxLayout', parent)

class QGridLayout(QLayout):
    def __init__(self, parent=None):
        super().__init__('QGridLayout', parent)
    def addWidget(self, widget, row, col, rowSpan=1, colSpan=1, alignment=0):
        _vibe_gui.call('qt.call', id=self._vid, method='addWidget', args=[widget._vid, int(row), int(col), int(rowSpan), int(colSpan)])
    def addLayout(self, layout, row, col, rowSpan=1, colSpan=1):
        _vibe_gui.call('qt.call', id=self._vid, method='addLayout', args=[layout._vid, int(row), int(col), int(rowSpan), int(colSpan)])

class QFormLayout(QLayout):
    def __init__(self, parent=None):
        super().__init__('QFormLayout', parent)
    def addRow(self, label, field):
        lbl = label if isinstance(label, str) else (label.text() if hasattr(label, 'text') else str(label))
        _vibe_gui.call('qt.call', id=self._vid, method='addRow', args=[lbl, field._vid])

class QWidget(QObject):
    def __init__(self, parent=None, _kind='QWidget', _props=None):
        super().__init__(parent)
        _vibe_gui.call('qt.create', id=self._vid, kind=_kind, props=_props or {})
        self._layout = None
    def show(self):
        _vibe_gui.call('qt.call', id=self._vid, method='show', args=[])
    def hide(self):
        _vibe_gui.call('qt.call', id=self._vid, method='hide', args=[])
    def close(self):
        return _vibe_gui.call('qt.call', id=self._vid, method='close', args=[])
    def setWindowTitle(self, title):
        _vibe_gui.call('qt.call', id=self._vid, method='setWindowTitle', args=[str(title)])
    def resize(self, w, h):
        _vibe_gui.call('qt.call', id=self._vid, method='resize', args=[int(w), int(h)])
    def setFixedSize(self, w, h):
        _vibe_gui.call('qt.call', id=self._vid, method='setFixedSize', args=[int(w), int(h)])
    def setMinimumSize(self, w, h):
        _vibe_gui.call('qt.call', id=self._vid, method='setMinimumSize', args=[int(w), int(h)])
    def setEnabled(self, enabled):
        _vibe_gui.call('qt.call', id=self._vid, method='setEnabled', args=[bool(enabled)])
    def setVisible(self, visible):
        _vibe_gui.call('qt.call', id=self._vid, method='setVisible', args=[bool(visible)])
    def setToolTip(self, tip):
        _vibe_gui.call('qt.call', id=self._vid, method='setToolTip', args=[str(tip)])
    def setStyleSheet(self, css):
        _vibe_gui.call('qt.call', id=self._vid, method='setStyleSheet', args=[str(css)])
    def setFont(self, font):
        if hasattr(font, 'pointSize'):
            self.setStyleSheet('font-size: %dpt;' % int(font.pointSize()))
    def setLayout(self, layout):
        self._layout = layout
        _vibe_gui.call('qt.call', id=self._vid, method='setLayout', args=[layout._vid])
    def layout(self):
        return self._layout

class QMainWindow(QWidget):
    def __init__(self, parent=None):
        super().__init__(parent, _kind='QMainWindow')
        self._status = None
    def setCentralWidget(self, widget):
        self._central = widget
        _vibe_gui.call('qt.call', id=self._vid, method='setCentralWidget', args=[widget._vid])
    def addToolBar(self, toolbar):
        if isinstance(toolbar, str):
            tb = QToolBar(toolbar, self)
            _vibe_gui.call('qt.call', id=self._vid, method='addToolBar', args=[tb._vid])
            return tb
        _vibe_gui.call('qt.call', id=self._vid, method='addToolBar', args=[toolbar._vid])
        return toolbar
    def statusBar(self):
        if self._status is None:
            self._status = QStatusBar(self)
            _vibe_gui.call('qt.call', id=self._vid, method='setStatusBar', args=[self._status._vid])
        return self._status
    def setStatusBar(self, sb):
        self._status = sb
        _vibe_gui.call('qt.call', id=self._vid, method='setStatusBar', args=[sb._vid])

class QDialog(QWidget):
    Accepted = 1
    Rejected = 0
    def __init__(self, parent=None):
        super().__init__(parent, _kind='QDialog')
    def exec(self):
        self.show()
        return _vibe_gui.run_loop(False)
    exec_ = exec

class QLabel(QWidget):
    def __init__(self, text='', parent=None):
        if not isinstance(text, str):
            parent = text
            text = ''
        super().__init__(parent, _kind='QLabel', _props={'text': text})
    def setText(self, text):
        _vibe_gui.call('qt.call', id=self._vid, method='setText', args=[str(text)])
    def text(self):
        return _vibe_gui.call('qt.call', id=self._vid, method='text', args=[]) or ''
    def setWordWrap(self, wrap):
        _vibe_gui.call('qt.call', id=self._vid, method='setWordWrap', args=[bool(wrap)])
    def setAlignment(self, align):
        pass

class QPushButton(QWidget):
    def __init__(self, text='', parent=None):
        if not isinstance(text, str):
            parent = text
            text = ''
        super().__init__(parent, _kind='QPushButton', _props={'text': text})
        self.clicked = _BoundSignal(self._vid, 'clicked')
    def setText(self, text):
        _vibe_gui.call('qt.call', id=self._vid, method='setText', args=[str(text)])
    def text(self):
        return _vibe_gui.call('qt.call', id=self._vid, method='text', args=[]) or ''
    def setDefault(self, val):
        _vibe_gui.call('qt.call', id=self._vid, method='setDefault', args=[bool(val)])

class QToolButton(QWidget):
    def __init__(self, text='', parent=None):
        if not isinstance(text, str):
            parent = text
            text = ''
        super().__init__(parent, _kind='QToolButton', _props={'text': text})
        self.clicked = _BoundSignal(self._vid, 'clicked')
    def setText(self, text):
        _vibe_gui.call('qt.call', id=self._vid, method='setText', args=[str(text)])

class QCheckBox(QWidget):
    def __init__(self, text='', parent=None):
        if not isinstance(text, str):
            parent = text
            text = ''
        super().__init__(parent, _kind='QCheckBox', _props={'text': text})
        self.toggled = _BoundSignal(self._vid, 'toggled')
        self.stateChanged = _BoundSignal(self._vid, 'stateChanged')
    def setText(self, text):
        _vibe_gui.call('qt.call', id=self._vid, method='setText', args=[str(text)])
    def setChecked(self, checked):
        _vibe_gui.call('qt.call', id=self._vid, method='setChecked', args=[bool(checked)])
    def isChecked(self):
        return bool(_vibe_gui.call('qt.call', id=self._vid, method='isChecked', args=[]))

class QRadioButton(QWidget):
    def __init__(self, text='', parent=None):
        if not isinstance(text, str):
            parent = text
            text = ''
        group = 'vqt-radio-%d' % (parent._vid if isinstance(parent, QObject) else 0)
        super().__init__(parent, _kind='QRadioButton', _props={'text': text, 'group': group})
        self.toggled = _BoundSignal(self._vid, 'toggled')
        self.clicked = _BoundSignal(self._vid, 'clicked')
    def setText(self, text):
        _vibe_gui.call('qt.call', id=self._vid, method='setText', args=[str(text)])
    def setChecked(self, checked):
        _vibe_gui.call('qt.call', id=self._vid, method='setChecked', args=[bool(checked)])
    def isChecked(self):
        return bool(_vibe_gui.call('qt.call', id=self._vid, method='isChecked', args=[]))

class QLineEdit(QWidget):
    class EchoMode:
        Normal = 0
        NoEcho = 1
        Password = 2
    def __init__(self, text='', parent=None):
        if not isinstance(text, str):
            parent = text
            text = ''
        super().__init__(parent, _kind='QLineEdit', _props={'text': text})
        self.textChanged = _BoundSignal(self._vid, 'textChanged')
        self.returnPressed = _BoundSignal(self._vid, 'returnPressed')
    def setText(self, text):
        _vibe_gui.call('qt.call', id=self._vid, method='setText', args=[str(text)])
    def text(self):
        return _vibe_gui.call('qt.call', id=self._vid, method='text', args=[]) or ''
    def setPlaceholderText(self, text):
        _vibe_gui.call('qt.call', id=self._vid, method='setPlaceholderText', args=[str(text)])
    def setReadOnly(self, ro):
        _vibe_gui.call('qt.call', id=self._vid, method='setReadOnly', args=[bool(ro)])
    def setEchoMode(self, mode):
        _vibe_gui.call('qt.call', id=self._vid, method='setEchoMode', args=[int(mode)])
    def clear(self):
        _vibe_gui.call('qt.call', id=self._vid, method='clear', args=[])

class QTextEdit(QWidget):
    def __init__(self, text='', parent=None):
        if not isinstance(text, str):
            parent = text
            text = ''
        super().__init__(parent, _kind='QTextEdit', _props={'text': text})
        self.textChanged = _BoundSignal(self._vid, 'textChanged')
    def setPlainText(self, text):
        _vibe_gui.call('qt.call', id=self._vid, method='setPlainText', args=[str(text)])
    def setText(self, text):
        self.setPlainText(text)
    def toPlainText(self):
        return _vibe_gui.call('qt.call', id=self._vid, method='toPlainText', args=[]) or ''
    def setReadOnly(self, ro):
        _vibe_gui.call('qt.call', id=self._vid, method='setReadOnly', args=[bool(ro)])
    def clear(self):
        _vibe_gui.call('qt.call', id=self._vid, method='clear', args=[])

class QSpinBox(QWidget):
    def __init__(self, parent=None):
        super().__init__(parent, _kind='QSpinBox')
        self.valueChanged = _BoundSignal(self._vid, 'valueChanged')
    def value(self):
        return int(_vibe_gui.call('qt.call', id=self._vid, method='value', args=[]) or 0)
    def setValue(self, v):
        _vibe_gui.call('qt.call', id=self._vid, method='setValue', args=[int(v)])
    def setRange(self, lo, hi):
        _vibe_gui.call('qt.call', id=self._vid, method='setRange', args=[int(lo), int(hi)])

class QComboBox(QWidget):
    def __init__(self, parent=None):
        super().__init__(parent, _kind='QComboBox')
        self.currentIndexChanged = _BoundSignal(self._vid, 'currentIndexChanged')
        self.currentTextChanged = _BoundSignal(self._vid, 'currentTextChanged')
    def addItem(self, text, data=None):
        _vibe_gui.call('qt.call', id=self._vid, method='addItem', args=[str(text), data])
    def addItems(self, items):
        _vibe_gui.call('qt.call', id=self._vid, method='addItems', args=[list(items)])
    def clear(self):
        _vibe_gui.call('qt.call', id=self._vid, method='clear', args=[])
    def currentIndex(self):
        return int(_vibe_gui.call('qt.call', id=self._vid, method='currentIndex', args=[]) or 0)
    def setCurrentIndex(self, idx):
        _vibe_gui.call('qt.call', id=self._vid, method='setCurrentIndex', args=[int(idx)])
    def currentText(self):
        return _vibe_gui.call('qt.call', id=self._vid, method='currentText', args=[]) or ''

class QSlider(QWidget):
    def __init__(self, orientation=Qt.Horizontal, parent=None):
        if isinstance(orientation, QObject):
            parent = orientation
            orientation = Qt.Horizontal
        super().__init__(parent, _kind='QSlider', _props={'orientation': int(orientation)})
        self.valueChanged = _BoundSignal(self._vid, 'valueChanged')
    def value(self):
        return int(_vibe_gui.call('qt.call', id=self._vid, method='value', args=[]) or 0)
    def setValue(self, v):
        _vibe_gui.call('qt.call', id=self._vid, method='setValue', args=[int(v)])
    def setMinimum(self, v):
        _vibe_gui.call('qt.call', id=self._vid, method='setMinimum', args=[int(v)])
    def setMaximum(self, v):
        _vibe_gui.call('qt.call', id=self._vid, method='setMaximum', args=[int(v)])
    def setRange(self, lo, hi):
        _vibe_gui.call('qt.call', id=self._vid, method='setRange', args=[int(lo), int(hi)])
    def setSingleStep(self, step):
        _vibe_gui.call('qt.call', id=self._vid, method='setSingleStep', args=[int(step)])

class QProgressBar(QWidget):
    def __init__(self, parent=None):
        super().__init__(parent, _kind='QProgressBar')
    def setRange(self, lo, hi):
        _vibe_gui.call('qt.call', id=self._vid, method='setRange', args=[int(lo), int(hi)])
    def setValue(self, v):
        _vibe_gui.call('qt.call', id=self._vid, method='setValue', args=[int(v)])

class QListWidgetItem:
    def __init__(self, text=''):
        self._text = str(text)
    def text(self):
        return self._text

class QListWidget(QWidget):
    def __init__(self, parent=None):
        super().__init__(parent, _kind='QListWidget')
        self.currentRowChanged = _BoundSignal(self._vid, 'currentRowChanged')
        self.itemClicked = _BoundSignal(self._vid, 'itemClicked')
    def addItem(self, item):
        txt = item.text() if isinstance(item, QListWidgetItem) else str(item)
        _vibe_gui.call('qt.call', id=self._vid, method='addItem', args=[txt])
    def addItems(self, items):
        _vibe_gui.call('qt.call', id=self._vid, method='addItems', args=[list(items)])
    def clear(self):
        _vibe_gui.call('qt.call', id=self._vid, method='clear', args=[])
    def count(self):
        return int(_vibe_gui.call('qt.call', id=self._vid, method='count', args=[]) or 0)
    def currentRow(self):
        return int(_vibe_gui.call('qt.call', id=self._vid, method='currentRow', args=[]) or -1)
    def setCurrentRow(self, row):
        _vibe_gui.call('qt.call', id=self._vid, method='setCurrentRow', args=[int(row)])
    def currentItem(self):
        txt = _vibe_gui.call('qt.call', id=self._vid, method='currentText', args=[])
        return QListWidgetItem(txt) if txt else None

class QTabWidget(QWidget):
    def __init__(self, parent=None):
        super().__init__(parent, _kind='QTabWidget')
        self.currentChanged = _BoundSignal(self._vid, 'currentChanged')
    def addTab(self, widget, label):
        return _vibe_gui.call('qt.call', id=self._vid, method='addTab', args=[widget._vid, str(label)])
    def currentIndex(self):
        return int(_vibe_gui.call('qt.call', id=self._vid, method='currentIndex', args=[]) or 0)
    def setCurrentIndex(self, idx):
        _vibe_gui.call('qt.call', id=self._vid, method='setCurrentIndex', args=[int(idx)])

class QStackedWidget(QWidget):
    def __init__(self, parent=None):
        super().__init__(parent, _kind='QStackedWidget')
    def addWidget(self, widget):
        return _vibe_gui.call('qt.call', id=self._vid, method='addWidget', args=[widget._vid])
    def setCurrentIndex(self, idx):
        _vibe_gui.call('qt.call', id=self._vid, method='setCurrentIndex', args=[int(idx)])

class QGroupBox(QWidget):
    def __init__(self, title='', parent=None):
        if not isinstance(title, str):
            parent = title
            title = ''
        super().__init__(parent, _kind='QGroupBox', _props={'text': title})

class QSplitter(QWidget):
    def __init__(self, orientation=Qt.Horizontal, parent=None):
        if isinstance(orientation, QObject):
            parent = orientation
            orientation = Qt.Horizontal
        super().__init__(parent, _kind='QSplitter', _props={'orientation': int(orientation)})
    def addWidget(self, widget):
        _vibe_gui.call('qt.call', id=self._vid, method='addWidget', args=[widget._vid])

class QToolBar(QWidget):
    def __init__(self, title='', parent=None):
        if not isinstance(title, str):
            parent = title
            title = ''
        super().__init__(parent, _kind='QToolBar', _props={'text': title})
    def addAction(self, action):
        if isinstance(action, str):
            from .QtGui import QAction
            a = QAction(action, self)
            _vibe_gui.call('qt.call', id=self._vid, method='addAction', args=[a._vid])
            return a
        _vibe_gui.call('qt.call', id=self._vid, method='addAction', args=[action._vid])
        return action
    def addWidget(self, widget):
        _vibe_gui.call('qt.call', id=self._vid, method='addWidget', args=[widget._vid])
    def addSeparator(self):
        _vibe_gui.call('qt.call', id=self._vid, method='addSeparator', args=[])

class QStatusBar(QWidget):
    def __init__(self, parent=None):
        super().__init__(parent, _kind='QStatusBar')
    def showMessage(self, msg, timeout=0):
        _vibe_gui.call('qt.call', id=self._vid, method='showMessage', args=[str(msg)])

class QFrame(QWidget):
    class Shape:
        NoFrame = 0
        Box = 1
        Panel = 2
        StyledPanel = 6
        HLine = 4
        VLine = 5
    NoFrame = 0
    Box = 1
    HLine = 4
    VLine = 5
    def __init__(self, parent=None):
        super().__init__(parent, _kind='QFrame')
    def setFrameShape(self, shape):
        _vibe_gui.call('qt.call', id=self._vid, method='setFrameShape', args=[int(shape)])

class QMessageBox:
    class StandardButton:
        Ok = 0x00000400
        Cancel = 0x00400000
        Yes = 0x00004000
        No = 0x00010000
    Ok = 0x00000400
    Cancel = 0x00400000
    Yes = 0x00004000
    No = 0x00010000
    @staticmethod
    def information(parent, title, text, *args):
        return _vibe_gui.call('qt.messageBox', props={'kind': 'information', 'title': str(title), 'text': str(text)})
    @staticmethod
    def warning(parent, title, text, *args):
        return _vibe_gui.call('qt.messageBox', props={'kind': 'warning', 'title': str(title), 'text': str(text)})
    @staticmethod
    def critical(parent, title, text, *args):
        return _vibe_gui.call('qt.messageBox', props={'kind': 'critical', 'title': str(title), 'text': str(text)})
    @staticmethod
    def question(parent, title, text, *args):
        return _vibe_gui.call('qt.messageBox', props={'kind': 'question', 'title': str(title), 'text': str(text)})
`,

	'PySide6/__init__.py': `
from . import QtCore, QtGui, QtWidgets
__all__ = ['QtCore', 'QtGui', 'QtWidgets']
`,

	'PySide6/QtCore.py': `
from PyQt6.QtCore import *
`,

	'PySide6/QtGui.py': `
from PyQt6.QtGui import *
`,

	'PySide6/QtWidgets.py': `
from PyQt6.QtWidgets import *
`,

	'gi/__init__.py': `
_versions = {}
def require_version(namespace, version):
    _versions[str(namespace)] = str(version)
def require_versions(versions):
    for k, v in dict(versions).items():
        _versions[str(k)] = str(v)
def get_required_version(namespace):
    return _versions.get(str(namespace))
`,

	'gi/repository/__init__.py': `
from . import Gtk, Gdk, GLib, GObject, Pango
__all__ = ['Gtk', 'Gdk', 'GLib', 'GObject', 'Pango']
`,

	'gi/repository/GLib.py': `
import _vibe_gui

def timeout_add(interval, callback, *args):
    def _run():
        return callback(*args)
    return _vibe_gui.add_timer(int(interval), _run, False)

def timeout_add_seconds(interval, callback, *args):
    return timeout_add(int(interval) * 1000, callback, *args)

def idle_add(callback, *args):
    def _run():
        return callback(*args)
    return _vibe_gui.add_timer(1, _run, True)

def source_remove(source_id):
    _vibe_gui.remove_timer(source_id)
    return True
`,

	'gi/repository/GObject.py': `
class Object:
    pass
class SignalFlags:
    RUN_FIRST = 1
    RUN_LAST = 2
`,

	'gi/repository/Gdk.py': `
class RGBA:
    def __init__(self, red=0.0, green=0.0, blue=0.0, alpha=1.0):
        self.red = float(red)
        self.green = float(green)
        self.blue = float(blue)
        self.alpha = float(alpha)
    def to_string(self):
        return 'rgba(%d,%d,%d,%.3f)' % (int(self.red * 255), int(self.green * 255), int(self.blue * 255), self.alpha)
`,

	'gi/repository/Pango.py': `
class WrapMode:
    WORD = 0
    CHAR = 1
    WORD_CHAR = 2
class EllipsizeMode:
    NONE = 0
    START = 1
    MIDDLE = 2
    END = 3
class FontDescription:
    def __init__(self, desc='Sans 10'):
        self._desc = str(desc)
    def to_string(self):
        return self._desc
`,

	'gi/repository/Gtk.py': `
import _vibe_gui

class Orientation:
    HORIZONTAL = 0
    VERTICAL = 1

class ResponseType:
    NONE = -1
    REJECT = -2
    ACCEPT = -3
    DELETE_EVENT = -4
    OK = -5
    CANCEL = -6
    CLOSE = -7
    YES = -8
    NO = -9
    APPLY = -10

class MessageType:
    INFO = 0
    WARNING = 1
    QUESTION = 2
    ERROR = 3

class ButtonsType:
    NONE = 0
    OK = 1
    CLOSE = 2
    CANCEL = 3
    YES_NO = 4
    OK_CANCEL = 5

def main():
    return _vibe_gui.run_loop(False)

def main_quit(*args):
    _vibe_gui.quit_loop(0)

class Widget:
    def __init__(self, _kind='Box', _props=None):
        self._vid = _vibe_gui.alloc_id()
        _vibe_gui.call('gtk.create', id=self._vid, kind=_kind, props=_props or {})
    def connect(self, signal_name, callback, *user_data):
        def _wrapped(*args):
            try:
                return callback(self, *args, *user_data)
            except TypeError:
                try:
                    return callback(self, *user_data)
                except TypeError:
                    return callback()
        return _vibe_gui.connect(self._vid, str(signal_name), _wrapped)
    def show(self):
        _vibe_gui.call('gtk.call', id=self._vid, method='show', args=[])
    def show_all(self):
        _vibe_gui.call('gtk.call', id=self._vid, method='show_all', args=[])
    def hide(self):
        _vibe_gui.call('gtk.call', id=self._vid, method='hide', args=[])
    def destroy(self):
        _vibe_gui.call('gtk.call', id=self._vid, method='destroy', args=[])
    def set_sensitive(self, val):
        _vibe_gui.call('gtk.call', id=self._vid, method='set_sensitive', args=[bool(val)])
    def set_visible(self, val):
        _vibe_gui.call('gtk.call', id=self._vid, method='set_visible', args=[bool(val)])
    def set_hexpand(self, val):
        _vibe_gui.call('gtk.call', id=self._vid, method='set_hexpand', args=[bool(val)])
    def set_vexpand(self, val):
        _vibe_gui.call('gtk.call', id=self._vid, method='set_vexpand', args=[bool(val)])
    def set_margin_top(self, px):
        _vibe_gui.call('gtk.call', id=self._vid, method='set_margin_top', args=[int(px)])
    def set_margin_bottom(self, px):
        _vibe_gui.call('gtk.call', id=self._vid, method='set_margin_bottom', args=[int(px)])
    def set_margin_start(self, px):
        _vibe_gui.call('gtk.call', id=self._vid, method='set_margin_start', args=[int(px)])
    def set_margin_end(self, px):
        _vibe_gui.call('gtk.call', id=self._vid, method='set_margin_end', args=[int(px)])
    def set_tooltip_text(self, text):
        _vibe_gui.call('gtk.call', id=self._vid, method='set_tooltip_text', args=[str(text)])

class Container(Widget):
    def add(self, child):
        _vibe_gui.call('gtk.call', id=self._vid, method='add', args=[child._vid])
    def set_border_width(self, px):
        _vibe_gui.call('gtk.call', id=self._vid, method='set_border_width', args=[int(px)])

class Window(Container):
    def __init__(self, title='Python GTK App', **kwargs):
        super().__init__('Window', {'title': str(title)})
    def set_title(self, title):
        _vibe_gui.call('gtk.call', id=self._vid, method='set_title', args=[str(title)])
    def set_default_size(self, w, h):
        _vibe_gui.call('gtk.call', id=self._vid, method='set_default_size', args=[int(w), int(h)])
    def close(self):
        _vibe_gui.call('gtk.call', id=self._vid, method='close', args=[])

class ApplicationWindow(Window):
    def __init__(self, application=None, title='Python GTK App', **kwargs):
        super().__init__(title=title)
        self._app = application

class Application:
    def __init__(self, application_id='org.vibeos.python', flags=0):
        self._id = application_id
        self._activate = []
    def connect(self, signal_name, callback, *user_data):
        if signal_name == 'activate':
            self._activate.append((callback, user_data))
    def run(self, argv=None):
        for fn, ud in self._activate:
            fn(self, *ud)
        return _vibe_gui.run_loop(True)
    def quit(self):
        _vibe_gui.quit_loop(0)

class Dialog(Window):
    def __init__(self, title='Dialog', **kwargs):
        Container.__init__(self, 'Dialog', {'title': str(title)})

class MessageDialog(Dialog):
    def __init__(self, transient_for=None, flags=0, message_type=0, buttons=1, text='', **kwargs):
        Container.__init__(self, 'MessageDialog', {'title': 'Message', 'text': str(text)})

class Box(Container):
    def __init__(self, orientation=Orientation.HORIZONTAL, spacing=0, **kwargs):
        orient = 'vertical' if orientation in (Orientation.VERTICAL, 'vertical', 1) else 'horizontal'
        super().__init__('Box', {'orientation': orient, 'spacing': int(spacing)})
    def pack_start(self, child, expand=True, fill=True, padding=0):
        _vibe_gui.call('gtk.call', id=self._vid, method='pack_start', args=[child._vid, bool(expand), bool(fill), int(padding)])
    def pack_end(self, child, expand=True, fill=True, padding=0):
        _vibe_gui.call('gtk.call', id=self._vid, method='pack_end', args=[child._vid, bool(expand), bool(fill), int(padding)])
    def set_spacing(self, px):
        _vibe_gui.call('gtk.call', id=self._vid, method='set_spacing', args=[int(px)])

class VBox(Box):
    def __init__(self, homogeneous=False, spacing=0):
        super().__init__(Orientation.VERTICAL, spacing)

class HBox(Box):
    def __init__(self, homogeneous=False, spacing=0):
        super().__init__(Orientation.HORIZONTAL, spacing)

class Grid(Container):
    def __init__(self, **kwargs):
        super().__init__('Grid')
    def attach(self, child, left, top, width=1, height=1):
        _vibe_gui.call('gtk.call', id=self._vid, method='attach', args=[child._vid, int(left), int(top), int(width), int(height)])
    def set_row_spacing(self, px):
        _vibe_gui.call('gtk.call', id=self._vid, method='set_row_spacing', args=[int(px)])
    def set_column_spacing(self, px):
        _vibe_gui.call('gtk.call', id=self._vid, method='set_column_spacing', args=[int(px)])

class Paned(Container):
    def __init__(self, orientation=Orientation.HORIZONTAL):
        orient = 'vertical' if orientation in (Orientation.VERTICAL, 'vertical', 1) else 'horizontal'
        super().__init__('Paned', {'orientation': orient})

class ScrolledWindow(Container):
    def __init__(self):
        super().__init__('ScrolledWindow')

class Notebook(Container):
    def __init__(self):
        super().__init__('Notebook')
    def append_page(self, child, tab_label):
        lbl = tab_label._vid if isinstance(tab_label, Widget) else str(tab_label)
        _vibe_gui.call('gtk.call', id=self._vid, method='append_page', args=[child._vid, lbl])

class Frame(Container):
    def __init__(self, label=None):
        super().__init__('Frame', {'label': label} if label is not None else {})
    def set_label(self, label):
        _vibe_gui.call('gtk.call', id=self._vid, method='set_label', args=[str(label)])

class Stack(Container):
    def __init__(self):
        super().__init__('Stack')

class HeaderBar(Container):
    def __init__(self, title=''):
        super().__init__('HeaderBar', {'title': str(title)})
    def set_title(self, title):
        _vibe_gui.call('gtk.call', id=self._vid, method='set_title', args=[str(title)])

class Label(Widget):
    def __init__(self, label=''):
        super().__init__('Label', {'label': str(label)})
    def set_text(self, text):
        _vibe_gui.call('gtk.call', id=self._vid, method='set_text', args=[str(text)])
    def get_text(self):
        return _vibe_gui.call('gtk.call', id=self._vid, method='get_text', args=[]) or ''
    def set_label(self, text):
        self.set_text(text)
    def set_markup(self, markup):
        _vibe_gui.call('gtk.call', id=self._vid, method='set_markup', args=[str(markup)])

class Button(Widget):
    def __init__(self, label=''):
        super().__init__('Button', {'label': str(label)})
    @classmethod
    def new_with_label(cls, label):
        return cls(label=label)
    def set_label(self, label):
        _vibe_gui.call('gtk.call', id=self._vid, method='set_label', args=[str(label)])
    def get_label(self):
        return _vibe_gui.call('gtk.call', id=self._vid, method='get_label', args=[]) or ''

class ToggleButton(Button):
    def __init__(self, label=''):
        Widget.__init__(self, 'ToggleButton', {'label': str(label)})
    def set_active(self, val):
        _vibe_gui.call('gtk.call', id=self._vid, method='set_active', args=[bool(val)])
    def get_active(self):
        return bool(_vibe_gui.call('gtk.call', id=self._vid, method='get_active', args=[]))

class CheckButton(ToggleButton):
    def __init__(self, label=''):
        Widget.__init__(self, 'CheckButton', {'label': str(label)})

class RadioButton(ToggleButton):
    def __init__(self, label=''):
        Widget.__init__(self, 'RadioButton', {'label': str(label)})

class Switch(Widget):
    def __init__(self):
        super().__init__('Switch')
    def set_active(self, val):
        _vibe_gui.call('gtk.call', id=self._vid, method='set_active', args=[bool(val)])
    def get_active(self):
        return bool(_vibe_gui.call('gtk.call', id=self._vid, method='get_active', args=[]))

class Entry(Widget):
    def __init__(self, text=''):
        super().__init__('Entry', {'text': str(text)})
    def set_text(self, text):
        _vibe_gui.call('gtk.call', id=self._vid, method='set_text', args=[str(text)])
    def get_text(self):
        return _vibe_gui.call('gtk.call', id=self._vid, method='get_text', args=[]) or ''
    def set_placeholder_text(self, text):
        _vibe_gui.call('gtk.call', id=self._vid, method='set_placeholder_text', args=[str(text)])

class SearchEntry(Entry):
    def __init__(self, text=''):
        Widget.__init__(self, 'SearchEntry', {'text': str(text)})

class TextBuffer:
    def __init__(self, owner_vid):
        self._owner = owner_vid
    def set_text(self, text):
        _vibe_gui.call('gtk.call', id=self._owner, method='set_buffer_text', args=[str(text)])
    def get_text(self, *args):
        return _vibe_gui.call('gtk.call', id=self._owner, method='get_buffer_text', args=[]) or ''

class TextView(Widget):
    def __init__(self):
        super().__init__('TextView')
        self._buf = TextBuffer(self._vid)
    def get_buffer(self):
        return self._buf

class SpinButton(Widget):
    def __init__(self, adjustment=None, climb_rate=0.0, digits=0):
        props = {}
        if adjustment is not None:
            props = {'value': adjustment._value, 'lower': adjustment._lower, 'upper': adjustment._upper, 'step': adjustment._step}
        super().__init__('SpinButton', props)
    @classmethod
    def new_with_range(cls, lo, hi, step=1):
        return cls(Adjustment(lo, lo, hi, step))
    def set_value(self, v):
        _vibe_gui.call('gtk.call', id=self._vid, method='set_value', args=[float(v)])
    def get_value(self):
        return float(_vibe_gui.call('gtk.call', id=self._vid, method='get_value', args=[]) or 0)
    def get_value_as_int(self):
        return int(self.get_value())

class ComboBoxText(Widget):
    def __init__(self):
        super().__init__('ComboBoxText')
    def append_text(self, text):
        _vibe_gui.call('gtk.call', id=self._vid, method='append_text', args=[str(text)])
    def set_active(self, idx):
        _vibe_gui.call('gtk.call', id=self._vid, method='set_active', args=[int(idx)])
    def get_active(self):
        return int(_vibe_gui.call('gtk.call', id=self._vid, method='get_active', args=[]) or -1)
    def get_active_text(self):
        return _vibe_gui.call('gtk.call', id=self._vid, method='get_active_text', args=[])

class Scale(Widget):
    def __init__(self, orientation=Orientation.HORIZONTAL, adjustment=None):
        orient = 'vertical' if orientation in (Orientation.VERTICAL, 'vertical', 1) else 'horizontal'
        props = {'orientation': orient}
        if adjustment is not None:
            props.update({'value': adjustment._value, 'lower': adjustment._lower, 'upper': adjustment._upper, 'step': adjustment._step})
        super().__init__('Scale', props)
    @classmethod
    def new_with_range(cls, orientation, lo, hi, step=1):
        return cls(orientation, Adjustment(lo, lo, hi, step))
    def set_value(self, v):
        _vibe_gui.call('gtk.call', id=self._vid, method='set_value', args=[float(v)])
    def get_value(self):
        return float(_vibe_gui.call('gtk.call', id=self._vid, method='get_value', args=[]) or 0)

class ProgressBar(Widget):
    def __init__(self):
        super().__init__('ProgressBar')
    def set_fraction(self, frac):
        _vibe_gui.call('gtk.call', id=self._vid, method='set_fraction', args=[float(frac)])
    def pulse(self):
        _vibe_gui.call('gtk.call', id=self._vid, method='pulse', args=[])
    def set_text(self, text):
        _vibe_gui.call('gtk.call', id=self._vid, method='set_text', args=[str(text)])

class Separator(Widget):
    def __init__(self, orientation=Orientation.HORIZONTAL):
        orient = 'vertical' if orientation in (Orientation.VERTICAL, 'vertical', 1) else 'horizontal'
        super().__init__('Separator', {'orientation': orient})

class ColorButton(Widget):
    def __init__(self):
        super().__init__('ColorButton')

class Calendar(Widget):
    def __init__(self):
        super().__init__('Calendar')

class ListBox(Container):
    def __init__(self):
        super().__init__('ListBox')

class ListBoxRow(Container):
    def __init__(self):
        super().__init__('ListBoxRow')

class Expander(Container):
    def __init__(self, label=''):
        super().__init__('Expander', {'label': str(label)})

class InfoBar(Container):
    def __init__(self):
        super().__init__('InfoBar')

class Revealer(Container):
    def __init__(self):
        super().__init__('Revealer')

class Statusbar(Widget):
    def __init__(self):
        super().__init__('Statusbar')

class Adjustment:
    def __init__(self, value=0, lower=0, upper=100, step_increment=1, page_increment=10, page_size=0):
        self._value = float(value)
        self._lower = float(lower)
        self._upper = float(upper)
        self._step = float(step_increment)
`,
};
