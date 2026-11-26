// Test against the keymap object from the original VTE WASM build.
#include <cstdio>
#include <cstdlib>
#include <glib.h>
#include <gtk/gtk.h>
#include "keymap.h"
int main(int argc,char** argv){
    if(argc!=2)return 1;
    FILE* input=fopen(argv[1],"r");if(!input)return 2;
    unsigned key,mods,appCursor,appKeypad;
    while(fscanf(input,"%u %u %u %u",&key,&mods,&appCursor,&appKeypad)==4){
        unsigned actual=(mods&1?GDK_SHIFT_MASK:0)|(mods&2?VTE_ALT_MASK:0)|(mods&4?GDK_CONTROL_MASK:0)|(mods&8?VTE_NUMLOCK_MASK:0);
        char* normal=nullptr;gsize length=0;
        _vte_keymap_map(key,actual,appCursor,appKeypad,&normal,&length);
        if(!normal)puts("-");
        else {for(gsize i=0;i<length;i++)printf("%02x",(unsigned char)normal[i]);puts("");g_free(normal);}
    }
    fclose(input);
}
