#include "RpgImageProject.h"
#include <fstream>
#include <iostream>

namespace fs = std::filesystem;
using Json = nlohmann::json;

static void checkReleased(const fs::path& database) {
    const auto file = CreateFileW(database.c_str(), GENERIC_READ, 0, nullptr, OPEN_EXISTING, 0, nullptr);
    if (file == INVALID_HANDLE_VALUE) throw std::runtime_error("Previous image database still in use");
    CloseHandle(file);
}

int main(int argc, char** argv) {
    try {
        if (argc != 2 || fs::exists(argv[1])) throw std::runtime_error("Provide a new fixture directory");
        const auto root = fs::absolute(argv[1]);
        RpgImageProject project;
        fs::path previous;
        for (int i = 0; i < 24; ++i) {
            const auto game = root / std::to_string(i);
            const auto dir = game / "LLMChat-JSON/images";
            fs::create_directories(game / "data");
            fs::create_directories(dir);
            std::ofstream(game / "data/System.json") << "{}";
            Json image = {{"id","aa"},{"sourceHash",std::to_string(i)},{"regions",Json::array()}};
            std::ofstream(dir / "project.json") << Json{{"images",Json::array({image})}};
            project.load(game);
            project.saveImage(game, {{"id","aa"},{"selected",true},{"error",std::to_string(i)}});
            if (!previous.empty()) checkReleased(previous);
            previous = dir / "state.sqlite3";
        }
        const auto first = root / "0";
        const auto restored = project.load(first).at("images").at(0);
        checkReleased(previous);
        if (restored.at("error") != "0" || restored.at("selected") != true)
            throw std::runtime_error("Lost saved image state on project switch");
        project.stopReading(first);
        checkReleased(first / "LLMChat-JSON/images/state.sqlite3");
        std::cout << "PASS 24 project switches, database release, saved state and explicit cleanup\n";
    } catch (const std::exception& e) {
        std::cerr << e.what() << '\n';
        return 1;
    }
}
