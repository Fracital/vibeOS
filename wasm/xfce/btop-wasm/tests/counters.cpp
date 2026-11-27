#include "../vibeos-btop-counters.hpp"
#include <cassert>
#include <set>
#include <utility>
#include <iostream>
int main() {
    std::set<std::pair<std::string,std::string>> fields;
    auto a = [&](const char* p,const char* f){return fields.contains({p,f?f:""});};
    fields.insert({"/proc/21/stat","wasm_heap_pages"});
    fields.insert({"/proc/21/stat","rss"});
    assert(!VibeosCounters::guest_scope(a));
    assert(!VibeosCounters::cpu(a));
    assert(!VibeosCounters::process_memory(a,"/proc/21/stat"));
    fields.insert({"/proc/loadavg",""});
    assert(!VibeosCounters::guest_scope(a));
    fields.insert({"/proc/stat","kernel_counters"});
    for(auto f:{"user","system","idle"})fields.insert({"/proc/stat",f});
    assert(VibeosCounters::guest_scope(a));
    assert(VibeosCounters::cpu(a));
    assert(VibeosCounters::process_memory(a,"/proc/21/stat"));
    assert(!VibeosCounters::process_memory(a,"/proc/22/stat"));
    fields.erase({"/proc/stat","idle"});
    assert(!VibeosCounters::cpu(a));
    fields.erase({"/proc/stat","kernel_counters"});
    fields.insert({"/sys/class/net/wisp0",""});
    assert(VibeosCounters::guest_scope(a));
    assert(VibeosCounters::heap_bytes(1024)==67108864);
    assert(VibeosCounters::heap_bytes(256)==16777216);
    assert(VibeosCounters::heap_bytes(0)==0);
    assert(VibeosCounters::heap_bytes(UINT64_MAX)==0);
    assert(VibeosCounters::user_hz==100);
    std::cout<<"PASS guest scope, aggregate three fields, legacy hidden heap, absent PID heap, 64KiB pages and overflow\n";
}
