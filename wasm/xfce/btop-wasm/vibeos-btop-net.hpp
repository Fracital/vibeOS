// WASM guest network interfaces come from the kernel's measured sysfs
// registry. Do not infer an IP address, invent an interface, or map a
// failed read to a zero byte count.
#pragma once
#include <algorithm>
#include <charconv>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <optional>
#include <string>
#include <vector>

namespace VibeosNet {
namespace fs = std::filesystem;

struct Interface {
    std::string name;
    uint64_t rx = 0, tx = 0;
    bool connected = false;
    std::string address;
};

inline std::optional<std::string> token(const fs::path& path) {
    std::ifstream file(path);
    std::string value, extra;
    if (!(file >> value) || (file >> extra)) return std::nullopt;
    return value;
}

inline std::optional<uint64_t> counter(const fs::path& path) {
    auto value = token(path);
    if (!value) return std::nullopt;
    uint64_t result;
    const auto end = value->data() + value->size();
    const auto parsed = std::from_chars(value->data(), end, result);
    if (parsed.ec != std::errc{} || parsed.ptr != end) return std::nullopt;
    return result;
}

template <class Available>
std::vector<Interface> collect(const fs::path& root, Available available) {
    std::vector<Interface> result;
    if (!available(root)) return result;
    std::error_code ec;
    for (fs::directory_iterator it(root, ec), end; !ec && it != end; it.increment(ec)) {
        const auto path = it->path();
        const auto rx_path = path / "statistics/rx_bytes";
        const auto tx_path = path / "statistics/tx_bytes";
        if (!available(rx_path) || !available(tx_path)) continue;
        const auto rx = counter(rx_path), tx = counter(tx_path);
        if (!rx || !tx) continue;
        Interface iface;
        iface.name = path.filename().string();
        iface.rx = *rx;
        iface.tx = *tx;
        const auto state_path = path / "operstate";
        if (available(state_path)) iface.connected = token(state_path) == "up";
        const auto address_path = path / "address";
        if (available(address_path)) iface.address = token(address_path).value_or("");
        result.push_back(std::move(iface));
    }
    if (ec) return {};
    std::sort(result.begin(), result.end(), [](const auto& a, const auto& b) { return a.name < b.name; });
    return result;
}
}
