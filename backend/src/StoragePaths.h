#pragma once

#include "Utf8Path.h"
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <map>
#include <nlohmann/json.hpp>
#include <string>
#include <vector>

// The locator stays beside the executable. All moves and removals happen before
// SQLite, the WebView and background downloads open their files.
namespace storage {
namespace fs = std::filesystem;
using json = nlohmann::json;
using DirectorySizes = std::map<fs::path, std::uintmax_t>;

extern fs::path base;
extern json active;
extern std::string startupError;
extern const std::vector<std::string> keys;

fs::path normalized(const fs::path& path);
std::string pathKey(const fs::path& path);
bool linked(const fs::path& path);
bool isVolumeRoot(const fs::path& path);
void rejectLinks(const fs::path& path);
fs::path locator();
json readManifest();
fs::path get(const std::string& key);
std::uintmax_t bytes(const fs::path& path, DirectorySizes* sizes = nullptr);
fs::path taskTempRoot();
std::vector<fs::path> cleanTargets(const std::string& id);

struct TemporaryDirectory {
    fs::path path;
    explicit TemporaryDirectory(const std::string& purpose);
    TemporaryDirectory(const TemporaryDirectory&) = delete;
    TemporaryDirectory& operator=(const TemporaryDirectory&) = delete;
    ~TemporaryDirectory();
};

void initialize(const fs::path& programBase, const fs::path& profile = {}, bool applyChanges = true);
json status(bool includeSizes = true);
void schedulePaths(json paths);
void scheduleCleanup(const json& ids);
} // namespace storage
