/*
 * vibeOS session: directory monitors for GIO programs (docs/VIBEOS_SESSION.md).
 *
 * The wasm GLib has no file monitor backend: no inotify, kqueue or FAM, so
 * g_local_file_monitor_new_for_path () fails with "Unable to find default
 * local file monitor type". For a single file GIO falls back to its poll
 * monitor (gfile.c, g_file_monitor_file ()), but g_file_monitor_directory ()
 * has no fallback and returns NULL. xfdesktop then never learns that a file
 * was added to ~/Desktop: Create Document wrote the file, and its icon only
 * showed after a reload. Thunar's folder views had the same gap (View >
 * Reload).
 *
 * Linked with -Wl,--wrap=g_local_file_monitor_new_for_path: a directory gets
 * a monitor that rescans the folder in a GLib worker thread (readdir and
 * lstat through the kernel) and emits CREATED, DELETED, CHANGED,
 * CHANGES_DONE_HINT, ATTRIBUTE_CHANGED and, with G_FILE_MONITOR_WATCH_MOVES,
 * RENAMED for an inode that changed its name, from the context the monitor
 * was created in, like GLib's own backends. The rescan runs every second;
 * a folder whose scan takes longer than 20 ms is rescanned less often (50
 * times the scan time, at most every 10 s). Single files keep GLib's path.
 *
 * Copyright (c) 2026 vibeOS contributors. LGPL-2.1-or-later, like GLib.
 */
#include <dirent.h>
#include <string.h>
#include <sys/stat.h>

#include <gio/gio.h>

GFileMonitor *__real_g_local_file_monitor_new_for_path (const gchar *pathname,
                                                        gboolean is_directory,
                                                        GFileMonitorFlags flags,
                                                        GError **error);

typedef struct {
	guint64 ino;
	gint64 mtime_ns;
	gint64 ctime_ns;
	gint64 size;
	guint32 mode;
} Entry;

#define VIBEOS_TYPE_DIR_MONITOR (vibeos_dir_monitor_get_type ())
G_DECLARE_FINAL_TYPE (VibeosDirMonitor, vibeos_dir_monitor, VIBEOS, DIR_MONITOR, GFileMonitor)

struct _VibeosDirMonitor {
	GFileMonitor parent_instance;
	gchar *path;
	GFile *dir;
	GFileMonitorFlags flags;
	GMainContext *context;
	GSource *timer;
	GHashTable *entries; /* name -> Entry, NULL while the folder is missing */
	gboolean scanning;
};

G_DEFINE_TYPE (VibeosDirMonitor, vibeos_dir_monitor, G_TYPE_FILE_MONITOR)

/* NULL when the folder cannot be opened */
static GHashTable *
scan_folder (const gchar *path)
{
	DIR *dir = opendir (path);
	if (dir == NULL)
		return NULL;
	GHashTable *entries = g_hash_table_new_full (g_str_hash, g_str_equal, g_free, g_free);
	struct dirent *d;
	while ((d = readdir (dir)) != NULL) {
		if (strcmp (d->d_name, ".") == 0 || strcmp (d->d_name, "..") == 0)
			continue;
		gchar *full = g_build_filename (path, d->d_name, NULL);
		struct stat st;
		/* a name that vanished between readdir and lstat counts as gone */
		if (lstat (full, &st) == 0) {
			Entry *e = g_new0 (Entry, 1);
			e->ino = st.st_ino;
			e->mtime_ns = (gint64) st.st_mtim.tv_sec * G_GINT64_CONSTANT (1000000000) + st.st_mtim.tv_nsec;
			e->ctime_ns = (gint64) st.st_ctim.tv_sec * G_GINT64_CONSTANT (1000000000) + st.st_ctim.tv_nsec;
			e->size = st.st_size;
			e->mode = st.st_mode;
			g_hash_table_insert (entries, g_strdup (d->d_name), e);
		}
		g_free (full);
	}
	closedir (dir);
	return entries;
}

static void
emit (VibeosDirMonitor *self, const gchar *name, const gchar *other, GFileMonitorEvent event)
{
	GFile *child = name != NULL ? g_file_get_child (self->dir, name) : g_object_ref (self->dir);
	GFile *other_file = other != NULL ? g_file_get_child (self->dir, other) : NULL;
	g_file_monitor_emit_event (G_FILE_MONITOR (self), child, other_file, event);
	g_clear_object (&other_file);
	g_object_unref (child);
}

/* takes now */
static void
apply_scan (VibeosDirMonitor *self, GHashTable *now)
{
	if (now == NULL) {
		if (self->entries != NULL)
			emit (self, NULL, NULL, G_FILE_MONITOR_EVENT_DELETED);
		g_clear_pointer (&self->entries, g_hash_table_unref);
		return;
	}
	GHashTable *before = self->entries != NULL ? self->entries : g_hash_table_new (g_str_hash, g_str_equal);
	self->entries = NULL;

	GPtrArray *gone = g_ptr_array_new ();
	GPtrArray *added = g_ptr_array_new ();
	GHashTableIter it;
	gpointer key, value;
	g_hash_table_iter_init (&it, before);
	while (g_hash_table_iter_next (&it, &key, &value))
		if (!g_hash_table_contains (now, key))
			g_ptr_array_add (gone, key);
	g_hash_table_iter_init (&it, now);
	while (g_hash_table_iter_next (&it, &key, &value))
		if (!g_hash_table_contains (before, key))
			g_ptr_array_add (added, key);

	if (self->flags & G_FILE_MONITOR_WATCH_MOVES) {
		for (guint i = 0; i < gone->len; i++) {
			const Entry *old = g_hash_table_lookup (before, gone->pdata[i]);
			if (old->ino == 0)
				continue;
			for (guint j = 0; j < added->len; j++) {
				const Entry *new = g_hash_table_lookup (now, added->pdata[j]);
				if (new->ino == old->ino && (new->mode & S_IFMT) == (old->mode & S_IFMT)) {
					emit (self, gone->pdata[i], added->pdata[j], G_FILE_MONITOR_EVENT_RENAMED);
					g_ptr_array_remove_index_fast (gone, i--);
					g_ptr_array_remove_index_fast (added, j);
					break;
				}
			}
		}
	}
	for (guint i = 0; i < gone->len; i++)
		emit (self, gone->pdata[i], NULL, G_FILE_MONITOR_EVENT_DELETED);
	for (guint i = 0; i < added->len; i++) {
		emit (self, added->pdata[i], NULL, G_FILE_MONITOR_EVENT_CREATED);
		const Entry *new = g_hash_table_lookup (now, added->pdata[i]);
		if (S_ISREG (new->mode))
			emit (self, added->pdata[i], NULL, G_FILE_MONITOR_EVENT_CHANGES_DONE_HINT);
	}
	g_hash_table_iter_init (&it, now);
	while (g_hash_table_iter_next (&it, &key, &value)) {
		const Entry *old = g_hash_table_lookup (before, key), *new = value;
		if (old == NULL)
			continue;
		if (old->mtime_ns != new->mtime_ns || old->size != new->size || old->ino != new->ino) {
			emit (self, key, NULL, G_FILE_MONITOR_EVENT_CHANGED);
			emit (self, key, NULL, G_FILE_MONITOR_EVENT_CHANGES_DONE_HINT);
		} else if (old->mode != new->mode || old->ctime_ns != new->ctime_ns) {
			emit (self, key, NULL, G_FILE_MONITOR_EVENT_ATTRIBUTE_CHANGED);
		}
	}
	g_ptr_array_unref (gone);
	g_ptr_array_unref (added);
	g_hash_table_unref (before);
	self->entries = now;
}

static gboolean tick (gpointer data);

static void
arm (VibeosDirMonitor *self, guint ms)
{
	if (self->timer != NULL) {
		g_source_destroy (self->timer);
		g_source_unref (self->timer);
	}
	self->timer = g_timeout_source_new (ms);
	g_source_set_callback (self->timer, tick, self, NULL);
	g_source_set_static_name (self->timer, "[vibeos] directory monitor");
	g_source_attach (self->timer, self->context);
}

typedef struct {
	GHashTable *entries;
	gint64 took_us;
} ScanResult;

static void
scan_result_free (gpointer data)
{
	ScanResult *r = data;
	g_clear_pointer (&r->entries, g_hash_table_unref);
	g_free (r);
}

static void
scan_thread (GTask *task, gpointer source, gpointer path, GCancellable *cancellable)
{
	ScanResult *r = g_new0 (ScanResult, 1);
	gint64 start = g_get_monotonic_time ();
	r->entries = scan_folder (path);
	r->took_us = g_get_monotonic_time () - start;
	g_task_return_pointer (task, r, scan_result_free);
}

static void
scan_done (GObject *source, GAsyncResult *result, gpointer data)
{
	VibeosDirMonitor *self = VIBEOS_DIR_MONITOR (source);
	ScanResult *r = g_task_propagate_pointer (G_TASK (result), NULL);
	self->scanning = FALSE;
	if (r == NULL)
		return;
	if (g_file_monitor_is_cancelled (G_FILE_MONITOR (self))) {
		scan_result_free (r);
		return;
	}
	apply_scan (self, g_steal_pointer (&r->entries));
	/* a big folder over a busy kernel is not rescanned back to back */
	guint ms = (guint) CLAMP (r->took_us / 20, 1000, 10000);
	scan_result_free (r);
	arm (self, ms);
}

static gboolean
tick (gpointer data)
{
	VibeosDirMonitor *self = data;
	g_clear_pointer (&self->timer, g_source_unref);
	if (self->scanning || g_file_monitor_is_cancelled (G_FILE_MONITOR (self)))
		return G_SOURCE_REMOVE;
	self->scanning = TRUE;
	/* the GTask returns to the context that is thread default when it is
	 * made, here the monitor's own: g_file_monitor_emit_event () must run
	 * there */
	g_main_context_push_thread_default (self->context);
	GTask *task = g_task_new (self, NULL, scan_done, NULL);
	g_main_context_pop_thread_default (self->context);
	g_task_set_source_tag (task, tick);
	g_task_set_task_data (task, g_strdup (self->path), g_free);
	g_task_run_in_thread (task, scan_thread);
	g_object_unref (task);
	return G_SOURCE_REMOVE;
}

static gboolean
vibeos_dir_monitor_cancel (GFileMonitor *monitor)
{
	VibeosDirMonitor *self = VIBEOS_DIR_MONITOR (monitor);
	if (self->timer != NULL) {
		g_source_destroy (self->timer);
		g_clear_pointer (&self->timer, g_source_unref);
	}
	return TRUE;
}

static void
vibeos_dir_monitor_finalize (GObject *object)
{
	VibeosDirMonitor *self = VIBEOS_DIR_MONITOR (object);
	vibeos_dir_monitor_cancel (G_FILE_MONITOR (self));
	g_clear_pointer (&self->entries, g_hash_table_unref);
	g_clear_object (&self->dir);
	g_clear_pointer (&self->context, g_main_context_unref);
	g_free (self->path);
	G_OBJECT_CLASS (vibeos_dir_monitor_parent_class)->finalize (object);
}

static void
vibeos_dir_monitor_class_init (VibeosDirMonitorClass *klass)
{
	G_OBJECT_CLASS (klass)->finalize = vibeos_dir_monitor_finalize;
	G_FILE_MONITOR_CLASS (klass)->cancel = vibeos_dir_monitor_cancel;
}

static void
vibeos_dir_monitor_init (VibeosDirMonitor *self)
{
}

GFileMonitor *
__wrap_g_local_file_monitor_new_for_path (const gchar *pathname,
                                          gboolean is_directory,
                                          GFileMonitorFlags flags,
                                          GError **error)
{
	if (!is_directory)
		return __real_g_local_file_monitor_new_for_path (pathname, is_directory, flags, error);
	VibeosDirMonitor *self = g_object_new (VIBEOS_TYPE_DIR_MONITOR, NULL);
	self->path = g_strdup (pathname);
	self->dir = g_file_new_for_path (pathname);
	self->flags = flags;
	self->context = g_main_context_ref_thread_default ();
	/* the first listing is the baseline: GLib's backends report only
	 * changes after the monitor exists, never the folder's current files */
	self->entries = scan_folder (pathname);
	arm (self, 1000);
	return G_FILE_MONITOR (self);
}
