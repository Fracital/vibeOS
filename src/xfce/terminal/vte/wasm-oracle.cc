// Test-only trace driver for the original VTE 0.76.6 wasm parser and UTF8Decoder.
// Input file: little-endian u32 codepoints in raw mode, bytes in bytes mode.
// Each output line represents one input unit, including non-dispatches.
#include <algorithm>
#include <cstdio>
#include <cstring>
#include <string>
#include "parser.hh"
#include "utf8.hh"

class TraceParser : public vte::parser::Parser {
public:
    void dump(int result) {
        printf("%d,%u,%u,%u,%u,%u,%u,%u,%u,%u,%u", result,
               m_state, m_seq.type, m_seq.command, m_seq.terminator,
               m_seq.intermediates, m_seq.n_intermediates, m_seq.charset,
               m_seq.n_args, m_seq.n_final_args, m_seq.introducer);
        printf(",%u", m_seq.st);
        for (auto arg : m_seq.args) printf(",%d", arg);
        printf(",%u", m_seq.arg_str.len);
        for (unsigned int i=0; i<m_seq.arg_str.len; ++i)
            printf(",%u", m_seq.arg_str.buf[i]);
    }
};

int main(int argc, char** argv) {
    TraceParser parser;
    vte::base::UTF8Decoder decoder;
    bool raw = argc > 1 && strcmp(argv[1], "raw") == 0;
    if (argc > 3) parser.set_dispatch_unripe(true);
    FILE* input = argc > 2 ? fopen(argv[2], "rb") : nullptr;
    if (!input) return 2;
    if (raw) {
        uint32_t cp;
        while (fread(&cp, sizeof cp, 1, input) == 1) {
            parser.dump(parser.feed(cp));
            puts("");
        }
    } else {
        int byte;
        while ((byte = fgetc(input)) != EOF) {
            auto state = decoder.decode(byte);
            printf("%u,%u:", state, decoder.codepoint());
            if (state == vte::base::UTF8Decoder::ACCEPT) {
                parser.dump(parser.feed(decoder.codepoint()));
            } else if (state == vte::base::UTF8Decoder::REJECT ||
                       state == vte::base::UTF8Decoder::REJECT_REWIND) {
                decoder.reset();
                parser.dump(parser.feed(decoder.codepoint()));
                if (state == vte::base::UTF8Decoder::REJECT_REWIND) {
                    auto rewound = decoder.decode(byte);
                    printf(":%u,%u:", rewound, decoder.codepoint());
                    if (rewound == vte::base::UTF8Decoder::ACCEPT)
                        parser.dump(parser.feed(decoder.codepoint()));
                    else if (rewound == vte::base::UTF8Decoder::REJECT) {
                        decoder.reset();
                        parser.dump(parser.feed(decoder.codepoint()));
                    }
                }
            }
            puts("");
        }
    }
}
