// Test-only reference for VTE's upstream Unicode width, mode and tab helpers.
#include "config.h"
#include <cstdio>
#include <cstring>
#include <initializer_list>
#include "debug.h"
#include "unicode-width.hh"
#include "tabstops.hh"
#include "modes.hh"

int main(int argc,char** argv) {
    FILE* input=argc>1?fopen(argv[1],"r"):nullptr;
    if(!input)return 2;
    vte::terminal::Tabstops tabs;
    vte::terminal::modes::ECMA ecma;
    vte::terminal::modes::Private dec;
    char op;
    unsigned p,a,b,c;
    while(fscanf(input," %c",&op)==1) {
        switch(op) {
            case 'w': {
                // hash every Unicode width for each ambiguous mode.
                unsigned hash=2166136261u;
                fscanf(input,"%u",&p);
                for(unsigned cp=0;cp<=0x10ffff;cp++)
                    hash=(hash^_vte_unichar_width(cp,p))*16777619u;
                printf("%u",hash);break;
            }
            case 'z':fscanf(input,"%u%u%u",&p,&a,&b);tabs.resize(p,a,b);break;
            case 's':fscanf(input,"%u",&p);tabs.set(p);break;
            case 'u':fscanf(input,"%u",&p);tabs.unset(p);break;
            case 'r':fscanf(input,"%u",&p);tabs.reset(p);break;
            case 'c':tabs.clear();break;
            case 'n':fscanf(input,"%u%u%u",&p,&a,&b);printf("%u",tabs.get_next(p,a,b));break;
            case 'p':fscanf(input,"%u%u%u",&p,&a,&b);printf("%u",tabs.get_previous(p,a,b));break;
            case 'm': {
                fscanf(input,"%u%u%u%u",&p,&a,&b,&c);
                auto bit=p?dec.mode_from_param(a):ecma.mode_from_param(a);
                if(bit>=0) {
                    if(b==0) {if(p)dec.set(bit,c);else ecma.set(bit,c);}
                    else if(p&&b==1)dec.push_saved(bit);
                    else if(p&&b==2)dec.set(bit,dec.pop_saved(bit));
                }
                printf("%d,%d",bit,bit>=0?(p?dec.get(bit):ecma.get(bit)):-1);
                break;
            }
            case 'x':ecma.reset();dec.reset();dec.clear_saved();break;
            default:return 3;
        }
        printf("|%u,%u|",ecma.get_modes(),dec.get_modes());
        for(unsigned i=0;i<tabs.size();i++)printf("%u",tabs.get(i));
        puts("");
    }
    fclose(input);
}
