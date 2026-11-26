/* wasm32 Broadway selection transport. Owner tracking and conversion/notify
 * follow gdk/x11/gdkselection-x11.c; atom names cross the process boundary.
 * Inserted into upstream gdkselection-broadway.c (LGPL-2.0-or-later). */
#include "gdkinternals.h"

gboolean broadway_wasm_selection_available (void);
void broadway_wasm_selection_send (const char *kind, const char *selection,
                                  guint32 owner, guint32 request,
                                  const char *target, guint32 timestamp,
                                  const char *type, int format,
                                  const void *bytes, int length, gboolean atoms);

typedef struct {
  GdkAtom selection;
  GdkWindow *owner;
  guint32 token;
} OwnerInfo;

typedef struct {
  GdkAtom type;
  gint format;
  gint length;
  guchar *data;
} SelectionProperty;

typedef struct {
  GdkWindow *window;
  GdkAtom selection;
  GdkAtom target;
  guint32 time;
} Retrieval;

typedef struct {
  GdkWindow *window;
  guint32 request;
  guint timeout;
} Incoming;

static GSList *owner_list;
static GHashTable *retrievals;
static GHashTable *incoming;
static guint32 next_token;
static guint32 next_request;

static GdkAtom
selection_property_atom (void)
{
  return gdk_atom_intern_static_string ("GDK_SELECTION");
}

static gboolean
shared_atom (GdkAtom selection)
{
  return selection == GDK_SELECTION_PRIMARY ||
    selection == gdk_atom_intern_static_string ("CLIPBOARD");
}

gboolean
vibeos_broadway_selection_is_shared (GdkDisplay *display, GdkAtom selection)
{
  return GDK_IS_BROADWAY_DISPLAY (display) && shared_atom (selection) &&
    broadway_wasm_selection_available ();
}

static OwnerInfo *
find_owner (GdkAtom selection)
{
  GSList *l;
  for (l = owner_list; l; l = l->next)
    if (((OwnerInfo *) l->data)->selection == selection)
      return l->data;
  return NULL;
}

static void
remove_owner (OwnerInfo *info)
{
  owner_list = g_slist_remove (owner_list, info);
  g_free (info);
}

static void
send_owner (const char *kind, GdkAtom selection, guint32 token, guint32 time)
{
  gchar *name = gdk_atom_name (selection);
  broadway_wasm_selection_send (kind, name, token, 0, NULL, time, NULL, 0, NULL, 0, FALSE);
  g_free (name);
}

void
_gdk_broadway_selection_window_destroyed (GdkWindow *window)
{
  GSList *l = owner_list;
  while (l)
    {
      OwnerInfo *info = l->data;
      l = l->next;
      if (info->owner == window)
        {
          if (shared_atom (info->selection))
            send_owner ("selection-release", info->selection, info->token, 0);
          remove_owner (info);
        }
    }
}

gboolean
_gdk_broadway_display_set_selection_owner (GdkDisplay *display,
                                          GdkWindow *owner,
                                          GdkAtom selection,
                                          guint32 time,
                                          gboolean send_event)
{
  OwnerInfo *info;
  if (gdk_display_is_closed (display) || (owner && gdk_window_is_destroyed (owner)))
    return FALSE;

  info = find_owner (selection);
  if (info)
    {
      if (!owner && shared_atom (selection))
        send_owner ("selection-release", selection, info->token, time);
      remove_owner (info);
    }
  if (owner)
    {
      info = g_new0 (OwnerInfo, 1);
      info->selection = selection;
      info->owner = owner;
      info->token = ++next_token;
      if (!info->token)
        info->token = ++next_token;
      owner_list = g_slist_prepend (owner_list, info);
      if (shared_atom (selection))
        send_owner ("selection-claim", selection, info->token, time);
    }
  return TRUE;
}

GdkWindow *
_gdk_broadway_display_get_selection_owner (GdkDisplay *display, GdkAtom selection)
{
  OwnerInfo *info;
  if (gdk_display_is_closed (display))
    return NULL;
  info = find_owner (selection);
  return info ? info->owner : NULL;
}

static void
property_free (gpointer value)
{
  SelectionProperty *property = value;
  g_free (property->data);
  g_free (property);
}

static SelectionProperty *
selection_property (GdkWindow *window)
{
  return g_object_get_data (G_OBJECT (window), "vibeos-selection-property");
}

static void
set_property (GdkWindow *window, GdkAtom type, gint format,
              const guchar *data, gint length)
{
  SelectionProperty *property = g_new0 (SelectionProperty, 1);
  property->type = type;
  property->format = format;
  property->length = length;
  property->data = g_malloc ((gsize) length + 1);
  if (length)
    memcpy (property->data, data, length);
  property->data[length] = 0;
  g_object_set_data_full (G_OBJECT (window), "vibeos-selection-property",
                          property, property_free);
}

void
vibeos_broadway_selection_change_property (GdkWindow *window, GdkAtom property,
                                          GdkAtom type, gint format,
                                          GdkPropMode mode, const guchar *data,
                                          gint nelements)
{
  gint item_size;
  if (property != selection_property_atom () || mode != GDK_PROP_MODE_REPLACE ||
      (format != 8 && format != 16 && format != 32) || nelements < 0)
    return;
  item_size = format / 8;
  if (nelements > G_MAXINT / item_size)
    return;
  set_property (window, type, format, data, nelements * item_size);
}

void
vibeos_broadway_selection_delete_property (GdkWindow *window, GdkAtom property)
{
  if (property == selection_property_atom ())
    g_object_set_data (G_OBJECT (window), "vibeos-selection-property", NULL);
}

static void
put_event (GdkEventType type, GdkWindow *window, GdkWindow *requestor,
           GdkAtom selection, GdkAtom target, GdkAtom property, guint32 time)
{
  GdkEvent *event;
  if (gdk_window_is_destroyed (window))
    return;
  event = gdk_event_new (type);
  event->selection.window = g_object_ref (window);
  event->selection.requestor = requestor ? g_object_ref (requestor) : NULL;
  event->selection.selection = selection;
  event->selection.target = target;
  event->selection.property = property;
  event->selection.time = time;
  gdk_event_set_screen (event, gdk_window_get_screen (window));
  gdk_event_put (event);
  gdk_event_free (event);
}

static void
retrieval_free (gpointer value)
{
  Retrieval *retrieval = value;
  g_object_unref (retrieval->window);
  g_free (retrieval);
}

void
_gdk_broadway_display_convert_selection (GdkDisplay *display,
                                        GdkWindow *requestor,
                                        GdkAtom selection,
                                        GdkAtom target,
                                        guint32 time)
{
  Retrieval *retrieval;
  guint32 request;
  gchar *selection_name, *target_name;

  if (!vibeos_broadway_selection_is_shared (display, selection))
    {
      put_event (GDK_SELECTION_NOTIFY, requestor, NULL, selection, target, GDK_NONE, time);
      return;
    }
  if (!retrievals)
    retrievals = g_hash_table_new_full (g_direct_hash, g_direct_equal, NULL, retrieval_free);
  request = ++next_request;
  if (!request)
    request = ++next_request;
  retrieval = g_new0 (Retrieval, 1);
  retrieval->window = g_object_ref (requestor);
  retrieval->selection = selection;
  retrieval->target = target;
  retrieval->time = time;
  g_hash_table_insert (retrievals, GUINT_TO_POINTER (request), retrieval);
  vibeos_broadway_selection_delete_property (requestor, selection_property_atom ());
  selection_name = gdk_atom_name (selection);
  target_name = gdk_atom_name (target);
  broadway_wasm_selection_send ("selection-convert", selection_name, 0, request,
                                target_name, time, NULL, 0, NULL, 0, FALSE);
  g_free (selection_name);
  g_free (target_name);
}

gint
_gdk_broadway_display_get_selection_property (GdkDisplay *display,
                                             GdkWindow *requestor,
                                             guchar **data,
                                             GdkAtom *ret_type,
                                             gint *ret_format)
{
  SelectionProperty *property = selection_property (requestor);
  if (ret_type)
    *ret_type = property ? property->type : GDK_NONE;
  if (ret_format)
    *ret_format = property ? property->format : 0;
  if (data)
    *data = property ? g_memdup (property->data, (gsize) property->length + 1) : NULL;
  return property ? property->length : 0;
}

static void
reply (guint32 request, SelectionProperty *property)
{
  gchar *type;
  GByteArray *names;
  if (!property)
    {
      broadway_wasm_selection_send ("selection-reply", NULL, 0, request,
                                    NULL, 0, NULL, 0, NULL, 0, FALSE);
      return;
    }
  type = gdk_atom_name (property->type);
  if (property->format == 32 &&
      (property->type == GDK_SELECTION_TYPE_ATOM || g_str_equal (type, "ATOM_PAIR")))
    {
      gint i;
      GdkAtom *atoms = (GdkAtom *) property->data;
      names = g_byte_array_new ();
      for (i = 0; i < property->length / sizeof (GdkAtom); i++)
        {
          gchar *name = gdk_atom_name (atoms[i]);
          if (!name)
            name = g_strdup ("NONE");
          g_byte_array_append (names, (guint8 *) name, strlen (name) + 1);
          g_free (name);
        }
      broadway_wasm_selection_send ("selection-reply", NULL, 0, request,
                                    NULL, 0, type, 32, names->data, names->len, TRUE);
      g_byte_array_unref (names);
    }
  else
    broadway_wasm_selection_send ("selection-reply", NULL, 0, request,
                                  NULL, 0, type, property->format,
                                  property->data, property->length, FALSE);
  g_free (type);
}

static void
incoming_free (gpointer value)
{
  Incoming *entry = value;
  if (entry->timeout)
    g_source_remove (entry->timeout);
  gdk_window_destroy (entry->window);
  g_free (entry);
}

static gboolean
incoming_timeout (gpointer value)
{
  Incoming *entry = value;
  entry->timeout = 0;
  reply (entry->request, NULL);
  g_hash_table_remove (incoming, entry->window);
  return G_SOURCE_REMOVE;
}

void
_gdk_broadway_display_send_selection_notify (GdkDisplay *display,
                                             GdkWindow *requestor,
                                             GdkAtom selection,
                                             GdkAtom target,
                                             GdkAtom property,
                                             guint32 time)
{
  Incoming *entry = incoming ? g_hash_table_lookup (incoming, requestor) : NULL;
  if (entry)
    {
      reply (entry->request, property == GDK_NONE ? NULL : selection_property (requestor));
      g_hash_table_remove (incoming, requestor);
    }
  else
    put_event (GDK_SELECTION_NOTIFY, requestor, NULL, selection, target, property, time);
}

/* The runtime worker queues this callback on GTK's default main context.
 * No GdkWindow or atom operations run on the runtime worker's thread. */
void
vibeos_broadway_selection_receive (const char *kind, const char *selection_name,
                                   guint32 token, guint32 request,
                                   const char *target_name, const char *type_name,
                                   gint format, const guchar *data, gint length,
                                   gboolean atom_names)
{
  if (g_str_equal (kind, "selection-result"))
    {
      Retrieval *retrieval = retrievals ?
        g_hash_table_lookup (retrievals, GUINT_TO_POINTER (request)) : NULL;
      GdkAtom property = GDK_NONE;
      if (!retrieval)
        return;
      if (format && type_name && !gdk_window_is_destroyed (retrieval->window))
        {
          GdkAtom type = gdk_atom_intern (type_name, FALSE);
          if (atom_names)
            {
              GArray *atoms = g_array_new (FALSE, FALSE, sizeof (GdkAtom));
              gint offset = 0;
              while (offset < length)
                {
                  const guchar *end = memchr (data + offset, 0, length - offset);
                  GdkAtom atom;
                  if (!end)
                    break;
                  atom = gdk_atom_intern ((const gchar *) data + offset, FALSE);
                  g_array_append_val (atoms, atom);
                  offset = end - data + 1;
                }
              if (offset == length)
                {
                  set_property (retrieval->window, type, 32, (guchar *) atoms->data,
                                atoms->len * sizeof (GdkAtom));
                  property = selection_property_atom ();
                }
              g_array_unref (atoms);
            }
          else if (format == 8 || format == 16 || format == 32)
            {
              set_property (retrieval->window, type, format, data, length);
              property = selection_property_atom ();
            }
        }
      put_event (GDK_SELECTION_NOTIFY, retrieval->window, NULL, retrieval->selection,
                 retrieval->target, property, retrieval->time);
      g_hash_table_remove (retrievals, GUINT_TO_POINTER (request));
    }
  else if (selection_name)
    {
      GdkAtom selection = gdk_atom_intern (selection_name, FALSE);
      OwnerInfo *info = find_owner (selection);
      if (g_str_equal (kind, "selection-clear"))
        {
          if (info && info->token == token)
            {
              put_event (GDK_SELECTION_CLEAR, info->owner, NULL, selection,
                         GDK_NONE, GDK_NONE, GDK_CURRENT_TIME);
              remove_owner (info);
            }
        }
      else if (g_str_equal (kind, "selection-request"))
        {
          GdkWindowAttr attr = { 0 };
          Incoming *entry;
          if (!info || info->token != token || gdk_window_is_destroyed (info->owner) || !target_name)
            {
              reply (request, NULL);
              return;
            }
          /* A local, unmapped input-only child stands for the foreign X
           * requestor, so gtkselection.c can write its property normally. */
          attr.window_type = GDK_WINDOW_CHILD;
          attr.wclass = GDK_INPUT_ONLY;
          attr.width = attr.height = 1;
          entry = g_new0 (Incoming, 1);
          entry->window = gdk_window_new (info->owner, &attr, 0);
          if (!entry->window)
            {
              g_free (entry);
              reply (request, NULL);
              return;
            }
          entry->request = request;
          if (!incoming)
            incoming = g_hash_table_new_full (g_direct_hash, g_direct_equal, NULL, incoming_free);
          g_hash_table_insert (incoming, entry->window, entry);
          entry->timeout = g_timeout_add_seconds (10, incoming_timeout, entry);
          put_event (GDK_SELECTION_REQUEST, info->owner, entry->window, selection,
                     gdk_atom_intern (target_name, FALSE), selection_property_atom (), GDK_CURRENT_TIME);
        }
    }
}
