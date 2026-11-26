// Test-only VTE 0.76.6 row and writable ring oracle.
#include "config.h"
#include <cstdio>
#include <string>
#include <cstring>
#include <vector>
#include "ring.hh"
#include "vterowdata.hh"

static void dump_row(VteRowData const* r) {
    printf("%u:%u:%u:%u", r->len, r->attr.soft_wrapped, r->attr.bidi_flags, _vte_row_data_nonempty_length(r));
    for (unsigned i=0; i<r->len; ++i) {
        auto const& c = r->cells[i];
        printf(";%u,%u,%llu,%u", c.c, c.attr.attr, (unsigned long long)c.attr.colors(), c.attr.hyperlink_idx);
    }
}
int main(int argc, char** argv) {
    FILE* input = argc > 1 ? fopen(argv[1], "r") : nullptr;
    if (!input) return 2;
    bool streams = argc > 2 && strcmp(argv[2],"streams")==0;
    vte::base::Ring ring(streams ? 300 : 40, streams);
    ring.set_visible_rows(streams ? 4 : 40);
    VteRowData scratch;
    _vte_row_data_init(&scratch);
    char op;
    unsigned pos, col, cp, bits, fg, bg, dc, link;
    while (fscanf(input, " %c", &op) == 1) {
        VteRowData* r;
        switch (op) {
            case 'a': fscanf(input,"%u",&bits); ring.append(bits); break;
            case 'i': fscanf(input,"%u%u",&pos,&bits); ring.insert(pos,bits); break;
            case 'r': fscanf(input,"%u",&pos); ring.remove(pos); break;
            case 's': fscanf(input,"%u",&pos); ring.shrink(pos); break;
            case 'z': fscanf(input,"%u",&pos); ring.resize(pos); break;
            case 'd': fscanf(input,"%u",&pos); ring.drop_scrollback(pos); break;
            case 'x': ring.reset(); break;
            case 'w':
                fscanf(input,"%u%u%u",&pos,&bits,&col);
                r=ring.index_writable(pos); r->attr.soft_wrapped=bits; r->attr.bidi_flags=col; break;
            case 'h': {
                char buf[256];
                fscanf(input,"%255s",buf);
                printf("link=%u ",ring.get_hyperlink_idx(strcmp(buf,"-")==0 ? nullptr : buf));
                break;
            }
            case 'g': {
                fscanf(input,"%u%u%u",&pos,&col,&bits);
                char const* href=nullptr;
                auto idx=ring.get_hyperlink_at_position(pos,col,bits!=0,&href);
                printf("hover=%u,%s ",idx,href?href:"-");
                break;
            }
            case 'u': {
                fscanf(input,"%u%u%u",&pos,&col,&cp);
                r=ring.index_writable(pos);
                auto c=_vte_unistr_append_unichar(r->cells[col].c,cp);
                auto width=r->cells[col].attr.columns();
                for(unsigned i=0;i<width;i++)r->cells[col+i].c=c;
                break;
            }
            case 'y': {
                unsigned cols,n;
                fscanf(input,"%u%u",&cols,&n);
                std::vector<VteVisualPosition> markers(n);
                std::vector<VteVisualPosition*> refs(n+1,nullptr);
                for (unsigned i=0;i<n;i++) {
                    fscanf(input,"%ld%ld",&markers[i].row,&markers[i].col);
                    refs[i]=&markers[i];
                }
                ring.rewrap(cols,refs.data());
                printf("markers=");
                for(auto& m:markers)printf("%ld,%ld;",m.row,m.col);
                printf(" ");
                break;
            }
            case 'b': {
                auto stream=g_memory_output_stream_new_resizable();
                if(!ring.write_contents(stream,VTE_WRITE_DEFAULT,nullptr,nullptr))return 4;
                printf("bytes=");
                auto data=(const unsigned char*)g_memory_output_stream_get_data(G_MEMORY_OUTPUT_STREAM(stream));
                auto size=g_memory_output_stream_get_data_size(G_MEMORY_OUTPUT_STREAM(stream));
                for(unsigned i=0;i<size;i++)printf("%02x",data[i]);
                printf(" ");
                g_object_unref(stream);
                break;
            }
            case 'c':
                fscanf(input,"%u",&pos); _vte_row_data_clear(ring.index_writable(pos)); break;
            case 'k':
                fscanf(input,"%u%u",&pos,&col);
                _vte_row_data_copy(ring.index(pos),&scratch);
                _vte_row_data_copy(&scratch,ring.index_writable(col)); break;
            case 'm':
                fscanf(input,"%u%u",&pos,&col);
                _vte_row_data_remove(ring.index_writable(pos),col); break;
            case 't':
                fscanf(input,"%u%u",&pos,&col);
                _vte_row_data_shrink(ring.index_writable(pos),col); break;
            case 'f': case 'p': case 'n': {
                fscanf(input,"%u%u%u%u%u%u%u%u",&pos,&col,&cp,&bits,&fg,&bg,&dc,&link);
                VteCell c=basic_cell;
                c.c=cp; c.attr.attr=bits; c.attr.set_fore(fg); c.attr.set_back(bg); c.attr.set_deco(dc); c.attr.hyperlink_idx=link;
                r=ring.index_writable(pos);
                if (op=='f') _vte_row_data_fill(r,&c,col);
                if (op=='p') _vte_row_data_append(r,&c);
                if (op=='n') _vte_row_data_insert(r,col,&c);
                break;
            }
            default: return 3;
        }
        printf("%lu,%lu,%lu",ring.delta(),ring.length(),ring.next());
        for (auto i=ring.delta(); i<ring.next(); ++i) {
            printf("|"); dump_row(ring.index(i));
        }
        puts("");
    }
    _vte_row_data_fini(&scratch);
    fclose(input);
}
