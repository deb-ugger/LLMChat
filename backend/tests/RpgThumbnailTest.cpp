#include "RpgImageComposition.h"
#include <iostream>
#include <random>

using namespace rpgimagecompose;

static void require(bool condition, const char* message) {
    if (!condition) throw std::runtime_error(message);
}

int main() {
    try {
        PngCodec codec;
        Pixels image{1024, 512, std::vector<BYTE>(1024 * 512 * 4)};
        std::mt19937 random(42);
        for (size_t i = 0; i < image.bytes.size(); i += 4) {
            const bool visible = (i / 4) % 2 == 0;
            image.bytes[i] = visible ? 0 : 255;
            image.bytes[i + 1] = static_cast<BYTE>(random());
            image.bytes[i + 2] = visible ? 255 : 0;
            image.bytes[i + 3] = visible ? 255 : 0;
        }
        const auto full = codec.write(image);
        const auto thumbnail = codec.thumbnail(full);
        const auto reduced = codec.read(thumbnail);
        require(reduced.width == 256 && reduced.height == 128, "incorrect thumbnail aspect ratio");
        for (size_t i = 0; i < reduced.bytes.size(); i += 4) {
            require(reduced.bytes[i] < 3 && reduced.bytes[i + 2] > 252, "invisible colour bled into the preview");
            require(reduced.bytes[i + 3] >= 126 && reduced.bytes[i + 3] <= 129, "lost alpha coverage");
        }
        require(codec.read(full).bytes == image.bytes, "original PNG changed");
        require(codec.thumbnail(thumbnail) == thumbnail, "small preview was reencoded");
        Pixels narrow{1, 513, std::vector<BYTE>(513 * 4, 0)};
        const auto portrait = codec.read(codec.thumbnail(codec.write(narrow)));
        require(portrait.width == 1 && portrait.height == 256 && portrait.bytes[3] == 0, "thin or transparent image");
        bool failed = false;
        try { codec.thumbnail("invalid"); } catch (const std::runtime_error&) { failed = true; }
        require(failed, "accepted corrupt input");
        std::cout << "PASS " << full.size() << " bytes -> " << thumbnail.size() << " bytes, transparency and original intact\n";
    } catch (const std::exception& e) {
        std::cerr << e.what() << '\n';
        return 1;
    }
}
