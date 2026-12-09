// The counter provider is a virtual guest, not a physical Linux host.
// Explicit provider marker (or its opt-in relay interface). Do not expose
// legacy compatibility heap or CPU slots on the default-off path.
#pragma once
#include <cstdint>
#include <initializer_list>
#include <limits>
#include <string>
#include <cmath>
#ifdef __EMSCRIPTEN__
#include <mutex>
#include <unordered_map>
extern "C" int vibeos_proc_available(const char*, const char*);
#endif

namespace VibeosCounters {
constexpr uint64_t wasm_page_bytes = 65536;
constexpr long user_hz = 100;

#ifdef __EMSCRIPTEN__
inline std::mutex& available_cache_mutex() {
    static std::mutex m;
    return m;
}
inline std::unordered_map<std::string, bool>& available_cache() {
    static std::unordered_map<std::string, bool> cache;
    return cache;
}
inline void reset_available_cache() {
    std::lock_guard<std::mutex> lock(available_cache_mutex());
    available_cache().clear();
}
inline bool cached_available(const char* path, const char* field = nullptr) {
    if (!path) return false;
    std::string key(path);
    key.push_back('\0');
    if (field) key.append(field);
    {
        std::lock_guard<std::mutex> lock(available_cache_mutex());
        auto& cache = available_cache();
        auto it = cache.find(key);
        if (it != cache.end()) return it->second;
    }
    const bool result = vibeos_proc_available(path, field) == 1;
    std::lock_guard<std::mutex> lock(available_cache_mutex());
    available_cache()[std::move(key)] = result;
    return result;
}
#endif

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
