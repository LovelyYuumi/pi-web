import json
import os
from pathlib import Path
import sys

import gi
gi.require_version("Gtk", "3.0")
gi.require_version("GdkX11", "3.0")
from gi.repository import GdkX11, GLib, Gtk

directory = Path(sys.argv[1])
window = Gtk.Window(title="Pi Studio native control test")
window.set_default_size(420, 220)
entry = Gtk.Entry()
entry.connect("changed", lambda widget: (directory / "text").write_text(widget.get_text()))
window.add(entry)
window.connect("destroy", Gtk.main_quit)
window.show_all()
entry.grab_focus()


def ready():
    xid = GdkX11.X11Window.get_xid(window.get_window())
    (directory / "window.json").write_text(json.dumps({"pid": os.getpid(), "window_id": xid}))
    return False


GLib.idle_add(ready)
Gtk.main()
