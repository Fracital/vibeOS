// The counter provider is a virtual guest, not a physical Linux host.
// Explicit provider marker (or its opt-in relay interface). Do not expose
// legacy compatibility heap or CPU slots on the default-off path.
#pragma once
#include <cstdint>
#include <initializer_list>
#include <limits>
#include <string>
#include <cmath>

namespace VibeosCounters {
constexpr uint64_t wasm_page_bytes = 65536;
constexpr long user_hz = 100;

template<class Available>
bool guest_scope(Available available) {
    return available("/proc/stat", "kernel_counters") || available("/sys/class/net/wisp0", nullptr);
}
template<class Available>
bool cpu(Available available) {
    for (auto field : {"user", "system", "idle"})
        if (!available("/proc/stat", field)) return false;
    return true;
}
template<class Available>
bool process_memory(Available available, const std::string& stat) {
    if (guest_scope(available)) return available(stat.c_str(), "wasm_heap_pages");
    return available(stat.c_str(), "rss") && available(stat.c_str(), "physical_rss");
}
inline uint64_t heap_bytes(uint64_t pages) {
    if (pages > std::numeric_limits<uint64_t>::max() / wasm_page_bytes)
        return 0;
    return pages * wasm_page_bytes;
}
}
