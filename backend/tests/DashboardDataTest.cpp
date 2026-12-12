#include "DashboardData.h"
#include <nlohmann/json.hpp>
#include <cmath>
#include <iostream>
#include <stdexcept>
using Json=nlohmann::json;
void check(bool b) { if (!b) throw std::runtime_error("dashboard regression"); }
int main() {
    auto logs = dashboard::outputRecords(" \r\n{\"id\":\"x\",\"text\":\"北の村\"}\r\nbroken\n{}\n{\"id\":\"y\",\"text\":\"a\\nb\"}");
    check(logs["lineCount"]==4 && logs["incomplete"] && logs["records"].size()==2);
    check(logs["records"][1]["text"]=="a\nb");
    check(dashboard::outputRecords("")["lineCount"]==0);
    std::vector<Json> input;
    for (int m=0;m<60;++m)
        input.push_back({{"date","2026-12-12"},{"time","09:"+std::to_string(100+m).substr(1)+":00"},
          {"model","test"},{"pricingBand",m<30?"peak":"idle"},{"cost",m<30?.25:.125},
          {"ok",m%3==0},{"requestType",m%3==1?"supplement":""},{"promptTokens",15},
          {"cacheReadTokens",5},{"completionTokens",4},{"totalTokens",19}});
    auto chart=dashboard::hourlyChart(input);
    check(chart.size()==2 && chart[0]["cost"]==7.5 && chart[1]["cost"]==3.75);
    for(const auto& row:chart) check(row["requests"]==30 && row["okCount"]==10 && row["failCount"]==10 &&
        row["supplementCount"]==10 && row["promptTokens"]==450 && row["totalTokens"]==570 && row["cacheReadTokens"]==150);
    auto extra=input[0];
    extra["promptTokens"]=-1;
    input.push_back(extra);
    extra["promptTokens"]=1;
    input.push_back(extra);
    extra["time"]="10:00:00";
    input.push_back(extra);
    check(dashboard::hourlyChart(input).size()==5);
    std::cout<<"PASS history, malformed lines, 60 minute buckets -> 2 hourly bands, counters, price and unknown tokens\n";
}
