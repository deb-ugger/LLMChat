#include "OcrRoutes.h"
#include "HttpRouter.h"
#include "Config.h"
#include "OcrModelStore.h"
#include "RuntimeAssets.h"
#include "StoragePaths.h"

#include <exception>
#include <string>

namespace http_router
{
void registerOcrModelRoutes(httplib::Server& svr, OcrModelStore& ocrModels_, const ConfigStore& config_)
{
    svr.Get("/api/ocr/models", withCors([&ocrModels_](const httplib::Request&, httplib::Response& res) {
        res.set_content(ocrModels_.status().dump(), "application/json");
    }));

    svr.Post(R"(/api/ocr/models/(fast|precise|english|manga))", withCors([&ocrModels_, &config_](const httplib::Request& req, httplib::Response& res) {
        try
        {
            const std::string mode = req.matches[1].str();
            res.set_content(ocrModels_.ensureMode(mode, config_.snapshot()).dump(), "application/json");
        }
        catch (const std::exception& ex)
        {
            res.status = 502;
            res.set_content(errorJson(ex.what()).dump(), "application/json");
        }
    }));

    svr.Delete(R"(/api/ocr/models/(precise|english|manga))", withCors([&ocrModels_](const httplib::Request& req, httplib::Response& res) {
        try
        {
            res.set_content(ocrModels_.removeMode(req.matches[1].str()).dump(), "application/json");
        }
        catch (const std::exception& ex)
        {
            res.status = 409;
            res.set_content(errorJson(ex.what()).dump(), "application/json");
        }
    }));
}

void registerOcrModelFileRoute(httplib::Server& svr, OcrModelStore& ocrModels_)
{
    // Browser-only clients consume model data as a subresource. Keep archive
    // filenames and download media types out of the browser request/response.
    svr.Get(R"(/api/ocr/model-data/(PP-OCRv6_(?:small|medium)_(?:det|rec)|en_PP-OCRv5_mobile_rec))",
        withCors([&ocrModels_](const httplib::Request& req, httplib::Response& res) {
            const std::string model = req.matches[1].str();
            const std::string name = model + "_onnx_infer.tar";
            std::filesystem::path path;
            if (model.starts_with("PP-OCRv6_small_"))
                path = runtime_assets::resolve(storage::base / "resources" / "web-assets", "ocr/" + name);
            else if (ocrModels_.isAllowedModelFile(name))
                path = ocrModels_.modelFile(name);
            if (path.empty())
            {
                res.status = 404;
                res.set_content(errorJson("找不到所需的 OCR 模型：" + model).dump(), "application/json");
                return;
            }
            res.set_header("Cache-Control", "no-store");
            res.set_file_content(utf8path::pathUtf8(path), "application/octet-stream");
        }));

    svr.Get(R"(/api/ocr/model-files/(.+))", withCors([&ocrModels_](const httplib::Request& req, httplib::Response& res) {
        const std::string fileName = req.matches[1].str();
        if (!ocrModels_.isAllowedModelFile(fileName))
        {
            res.status = 404;
            res.set_content(errorJson("OCR 模型文件尚未下载").dump(), "application/json");
            return;
        }
        res.set_header("Cache-Control", "private, max-age=31536000, immutable");
        const std::string contentType = fileName.ends_with(".onnx")
            ? "application/octet-stream"
            : fileName.ends_with(".json")
                ? "application/json; charset=utf-8"
                : fileName.ends_with(".txt")
                    ? "text/plain; charset=utf-8"
                    : "application/x-tar";
        res.set_file_content(ocrModels_.modelFile(fileName).string(), contentType);
    }));
}
}
