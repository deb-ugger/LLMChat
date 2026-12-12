#pragma once
#include <nlohmann/json_fwd.hpp>
#include <string_view>
#include <vector>

namespace dashboard {
nlohmann::json outputRecords(std::string_view text);
std::vector<nlohmann::json> hourlyChart(const std::vector<nlohmann::json>& priced);
}
