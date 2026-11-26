import gi, sys, signal
gi.require_version('Gtk','3.0')
from gi.repository import Gtk,Gdk,GLib
kind=sys.argv[1]
w=Gtk.Window(type=Gtk.WindowType.POPUP if kind=='popup' else Gtk.WindowType.TOPLEVEL)
w.set_title('vibeOS compositor backdrop' if kind=='desktop' else 'vibeOS compositor oracle')
w.set_decorated(False)
w.set_visual(w.get_screen().get_system_visual())
if kind=='desktop':
    w.set_type_hint(Gdk.WindowTypeHint.DESKTOP)
elif kind=='dock':
    w.set_type_hint(Gdk.WindowTypeHint.DOCK)
elif kind=='popup':
    w.set_type_hint(Gdk.WindowTypeHint.POPUP_MENU)
else:
    w.set_type_hint(Gdk.WindowTypeHint.NORMAL)
w.set_default_size(1600 if kind=='desktop' else 400,1000 if kind=='desktop' else 240)
w.move(0 if kind=='desktop' else 200,0 if kind=='desktop' else 180)
provider=Gtk.CssProvider()
provider.load_from_data(b'window { background-color: #fff; }' if kind=='desktop' else b'window { background-color: #808080; }')
w.get_style_context().add_provider(provider,Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
w.show_all()
GLib.unix_signal_add(GLib.PRIORITY_DEFAULT,signal.SIGTERM,Gtk.main_quit)
Gtk.main()
