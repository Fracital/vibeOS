#!/usr/bin/env python3
"""Pin and patch GLib 2.86.0's system-bus FD-capable stream path."""
import hashlib
import pathlib
import sys

source = pathlib.Path(sys.argv[1]) / 'gio'
out = pathlib.Path(sys.argv[2])

def replace(text, old, new):
    if text.count(old) != 1:
        raise SystemExit('unexpected anchor: ' + old[:80])
    return text.replace(old, new)

def connection(text):
    return replace(text,
        'if (G_IS_UNIX_CONNECTION (connection->stream))\n        ret |= G_DBUS_CAPABILITY_FLAGS_UNIX_FD_PASSING;',
        '''if (G_IS_UNIX_CONNECTION (connection->stream)
#ifdef __EMSCRIPTEN__
          || g_object_get_data (G_OBJECT (connection->stream), "vibeos-system-fd") != NULL
#endif
         )
        ret |= G_DBUS_CAPABILITY_FLAGS_UNIX_FD_PASSING;''')

def private(text):
    return replace(text,
        '  else if (G_IS_SOCKET_OUTPUT_STREAM (ostream) && data->total_written == 0)',
        '''#ifdef __EMSCRIPTEN__
  else if (data->total_written == 0 && fd_list != NULL &&
           g_unix_fd_list_get_length (fd_list) > 0 &&
           g_object_get_data (G_OBJECT (data->worker->stream), "vibeos-system-fd") != NULL)
    {
      extern gboolean _g_dbus_wasm_send_fds (GIOStream *, const guchar *, gsize,
                                             const gint *, gint, GError **);
      GError *error = NULL;
      gint count = 0;
      const gint *fds = g_unix_fd_list_peek_fds (fd_list, &count);
      GTask *task = g_steal_pointer (&data->task);
      if (!(data->worker->capabilities & G_DBUS_CAPABILITY_FLAGS_UNIX_FD_PASSING))
        g_task_return_new_error_literal (task, G_IO_ERROR, G_IO_ERROR_FAILED,
                                         "System bus FD passing not negotiated");
      else if (!_g_dbus_wasm_send_fds (data->worker->stream, data->blob,
                                       data->blob_size, fds, count, &error))
        g_task_return_error (task, error);
      else
        {
          data->total_written = data->blob_size;
          g_task_return_boolean (task, TRUE);
        }
      g_clear_object (&task);
      goto out;
    }
#endif
  else if (G_IS_SOCKET_OUTPUT_STREAM (ostream) && data->total_written == 0)''')

PINS = {
    'gdbusconnection.c': ('c567c99ccba25f150bfde55d5bedb056f201f0b37393135d34f29cafc38320d9', '3cd3ed382fc719e754809eec1578c323099254a5861874cf30f65021bcdac28e', connection),
    'gdbusprivate.c': ('2635fe56279abc3c3b823204e9883d4625b4a5eb3d571bc6131b0b48ebd93c34', '1ccb9264432b1eb59145e105f21d3e3747b73f27be23735693bc448443913a01', private),
}
for name, (before, after, patch) in PINS.items():
    data = (source / name).read_bytes()
    if hashlib.sha256(data).hexdigest() != before:
        raise SystemExit(name + ': input pin mismatch')
    result = patch(data.decode()).encode()
    if hashlib.sha256(result).hexdigest() != after:
        raise SystemExit(name + ': output pin mismatch')
    out.mkdir(parents=True, exist_ok=True)
    (out / name).write_bytes(result)
    print(name, before, '->', after)
