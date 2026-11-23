/*
 * vibeOS: Node smoke for XfceSMClient, libxfce4ui 4.21.9 built for the GTK
 * Broadway backend with the wasm32 libSM and libICE (build-xfce-deps.sh,
 * stage 4). There is no display and no session manager here, so the real
 * XSMP client must refuse to connect with libSM's and libICE's own error
 * texts, delivered through XfceSMClient's GError, and stay disconnected.
 * The live registration with xfce4-session is smoke-smclient-browser.mjs.
 */
#include <stdio.h>
#include <string.h>

#include <libxfce4ui/libxfce4ui.h>

int
main (void)
{
  XfceSMClient *sm_client;
  GError *no_manager = NULL;
  GError *no_listener = NULL;
  GOptionGroup *group;
  gboolean refused_1, refused_2;

  g_unsetenv ("SESSION_MANAGER");
  g_unsetenv ("DESKTOP_AUTOSTART_ID");

  sm_client = xfce_sm_client_get ();
  group = xfce_sm_client_get_option_group (0, NULL);
  xfce_sm_client_set_restart_style (sm_client, XFCE_SM_CLIENT_RESTART_IMMEDIATELY);
  xfce_sm_client_set_priority (sm_client, XFCE_SM_CLIENT_PRIORITY_CORE);

  /* libSM: SmcOpenConnection () without a session manager address */
  refused_1 = !xfce_sm_client_connect (sm_client, &no_manager);

  /* libICE through the wasm Xtrans transport: an address nobody listens on */
  g_setenv ("SESSION_MANAGER", "wasm/emscripten:/tmp/.ICE-wasm/nobody", TRUE);
  refused_2 = !xfce_sm_client_connect (sm_client, &no_listener);

  if (refused_1 && refused_2
      && no_manager != NULL && strstr (no_manager->message, "SESSION_MANAGER environment variable not defined") != NULL
      && g_error_matches (no_manager, XFCE_SM_CLIENT_ERROR, XFCE_SM_CLIENT_ERROR_FAILED)
      && no_listener != NULL && strstr (no_listener->message, "Could not open network socket") != NULL
      && !xfce_sm_client_is_connected (sm_client)
      && xfce_sm_client_get_client_id (sm_client) == NULL
      && xfce_sm_client_get_restart_style (sm_client) == XFCE_SM_CLIENT_RESTART_IMMEDIATELY
      && xfce_sm_client_get_priority (sm_client) == XFCE_SM_CLIENT_PRIORITY_CORE
      && group != NULL
      && g_type_is_a (XFCE_TYPE_SM_CLIENT, G_TYPE_OBJECT))
    {
      printf ("PASS XfceSMClient type=%s connected=0 no-manager=\"%s\" no-listener=\"%s\"\n",
              G_OBJECT_TYPE_NAME (sm_client), no_manager->message, no_listener->message);
    }
  else
    {
      printf ("FAIL XfceSMClient refused=%d,%d no-manager=\"%s\" no-listener=\"%s\" connected=%d\n",
              refused_1, refused_2,
              no_manager ? no_manager->message : "(none)",
              no_listener ? no_listener->message : "(none)",
              xfce_sm_client_is_connected (sm_client));
    }

  g_clear_error (&no_manager);
  g_clear_error (&no_listener);
  g_option_group_unref (group);
  g_object_unref (sm_client);
  return 0;
}
