// Differential oracle for the original terminal-options.c object.
#include <stdio.h>
#include <stdlib.h>
#include "terminal-options.h"
static void str(const char *s) {
  if (!s) { printf("-"); return; }
  printf("+");
  for (const unsigned char *p=(const unsigned char*)s; *p; p++) printf("%02x",*p);
}
#define S(x) do {printf(" "); str(x);} while(0)
#define I(x) printf(" %d",(int)(x))
int main(int argc,char **argv) {
  if(argc<2)return 1;
  gboolean reuse=atoi(argv[1]); argv++; argc--;
  TerminalOptions o={0}; terminal_options_parse(argc,argv,&o);
  printf("O"); I(o.show_help); I(o.show_version); I(o.show_colors); I(o.show_preferences); I(o.disable_server); puts("");
  GError *err=NULL; GSList *ws=terminal_window_attr_parse(argc,argv,reuse,&err);
  if(err){printf("E");S(err->message);puts("");g_error_free(err);return 0;}
  for(GSList *w=ws;w;w=w->next){
    TerminalWindowAttr *a=w->data;
    printf("W"); S(a->display);S(a->geometry);S(a->role);I(a->workspace);S(a->startup_id);S(a->sm_client_id);S(a->icon);S(a->font);
    I(a->drop_down);I(a->fullscreen);I(a->maximize);I(a->minimize);I(a->reuse_last_window);I(a->menubar);I(a->borders);I(a->toolbar);I(a->scrollbar);I(a->zoom);puts("");
    for(GSList *t=a->tabs;t;t=t->next){
      TerminalTabAttr *b=t->data;
      printf("T");S(b->directory);S(b->title);S(b->initial_title);S(b->color_text);S(b->color_bg);S(b->color_title);I(b->dynamic_title_mode);I(b->position);I(b->hold);I(b->active);
      I(b->command?g_strv_length(b->command):-1);
      if(b->command)for(char **p=b->command;*p;p++)S(*p);
      puts("");
    }
  }
  /* Process exits after one case; no destructor callback cast in the oracle. */
  return 0;
}
