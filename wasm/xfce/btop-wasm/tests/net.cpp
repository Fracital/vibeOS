#include "../vibeos-btop-net.hpp"
#include <cassert>
#include <cstdlib>
#include <iostream>
#include <limits>
#include <set>

namespace fs = std::filesystem;
struct Temp {
    fs::path root;
    Temp() {
        char pattern[] = "/tmp/btop-net-test-XXXXXX";
        auto name = mkdtemp(pattern);
        assert(name);
        root = name;
    }
    ~Temp() { fs::remove_all(root); }
};
static void put(const fs::path& path, const std::string& value) {
    fs::create_directories(path.parent_path());
    std::ofstream out(path);
    assert(out);
    out << value;
}
static void iface(const fs::path& root, const std::string& name,
                  const std::string& rx, const std::string& tx) {
    put(root / name / "statistics/rx_bytes", rx);
    put(root / name / "statistics/tx_bytes", tx);
}
int main() {
    Temp tmp;
    auto root = tmp.root / "net";
    fs::create_directory(root);
    std::set<fs::path> denied;
    auto available = [&](const fs::path& p) {
        return fs::exists(p) && !denied.contains(p);
    };
    assert(VibeosNet::collect(root, available).empty());
    iface(root, "z-wisp", "0\n", "18446744073709551615\n");
    iface(root, "a-wisp", "12\n", "34\n");
    put(root / "a-wisp/operstate", "up\n");
    put(root / "a-wisp/address", "00:11:22:33:44:55\n");
    auto interfaces = VibeosNet::collect(root, available);
    assert(interfaces.size() == 2);
    assert(interfaces[0].name == "a-wisp" && interfaces[0].rx == 12 &&
           interfaces[0].tx == 34 && interfaces[0].connected &&
           interfaces[0].address == "00:11:22:33:44:55");
    assert(interfaces[1].name == "z-wisp" && interfaces[1].rx == 0 &&
           interfaces[1].tx == std::numeric_limits<uint64_t>::max() &&
           !interfaces[1].connected && interfaces[1].address.empty());
    denied.insert(root / "a-wisp/statistics/tx_bytes");
    assert(VibeosNet::collect(root, available).size() == 1);
    denied.clear();
    denied.insert(root / "a-wisp/address");
    denied.insert(root / "a-wisp/operstate");
    interfaces = VibeosNet::collect(root, available);
    assert(interfaces.size() == 2 && !interfaces[0].connected && interfaces[0].address.empty());
    denied.clear();
    for (const auto& bad : {"", "-1\n", "+1\n", "1.5\n", "1x\n",
                            "1 2\n", "18446744073709551616\n"}) {
        iface(root, "broken", bad, "0\n");
        assert(VibeosNet::collect(root, available).size() == 2);
    }
    fs::remove(root / "broken/statistics/tx_bytes");
    put(root / "broken/statistics/rx_bytes", "1\n");
    assert(VibeosNet::collect(root, available).size() == 2);
    denied.insert(root);
    assert(VibeosNet::collect(root, available).empty());
    std::cout << "PASS measured sysfs: empty/root denied, real zero/max, sorted two interfaces, optional state/address, denied path, seven malformed values, missing tx\n";
}
