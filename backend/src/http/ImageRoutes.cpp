#include "ImageRoutes.h"
#include "StoragePaths.h"
#include "HttpRouter.h"
#include "ScopedUsageLog.h"
#include "TextRoutes.h"
#include "Config.h"
#include "GameMosaicPatch.h"
#include "GameTextProject.h"
#include "GameLlamaParameters.h"
#include "JsonEmbedding.h"
#include "LlmClient.h"
#include "RequestCancellation.h"
#include "RpgImageProject.h"
#include "UsageStore.h"
#include "Utf8Path.h"

#include <algorithm>
#include <chrono>
#include <cctype>
#include <exception>
#include <filesystem>
#include <iostream>
#include <limits>
#include <stdexcept>
#include <string>
#include <string_view>
#include <syncstream>
#ifdef _WIN32
#include <bcrypt.h>
#pragma comment(lib, "bcrypt.lib")
#endif

namespace http_router
{
using json = nlohmann::json;
namespace fs = std::filesystem;

static bool datasetWorkId(std::string_view value) {
    if (value.size() != 36) return false;
    for (size_t index = 0; index < value.size(); ++index) {
        const bool dash = index == 8 || index == 13 || index == 18 || index == 23;
        if (dash ? value[index] != '-' : !std::isxdigit(static_cast<unsigned char>(value[index]))) return false;
    }
    return true;
}

static fs::path datasetImagesDirectory(const std::string& text) {
    if (text.empty() || text.find("..") != std::string::npos) throw std::runtime_error("数据集目录无效");
    const auto directory = utf8path::pathFromUtf8(text).lexically_normal();
    if (directory.empty() || directory.is_relative()) throw std::runtime_error("数据集目录无效");
    const auto id = utf8path::pathUtf8(directory.filename());
    if (!datasetWorkId(id) || utf8path::pathUtf8(directory.parent_path().filename()) != "training-datasets")
        throw std::runtime_error("数据集目录无效");
    const auto expected = (storage::base / "training-datasets" / id).lexically_normal();
    std::error_code error;
    if (!fs::equivalent(directory.parent_path().parent_path(), storage::base, error) || error)
        throw std::runtime_error("数据集不在软件工作目录内");
    const auto images = expected / "images";
    for (const auto& part : {expected.parent_path(), expected, images}) {
        if (storage::linked(part)) throw std::runtime_error("数据集目录不能是链接");
        fs::create_directory(part);
    }
    return images;
}

static std::string sha256Hex(const std::string& bytes) {
#ifdef _WIN32
    if (bytes.size() > 512ull * 1024 * 1024 || bytes.size() > static_cast<size_t>((std::numeric_limits<ULONG>::max)()))
        throw std::runtime_error("图片过大");
    BCRYPT_HASH_HANDLE hash = nullptr;
    if (BCryptCreateHash(BCRYPT_SHA256_ALG_HANDLE, &hash, nullptr, 0, nullptr, 0, 0) < 0)
        throw std::runtime_error("无法计算图片哈希");
    struct Close { BCRYPT_HASH_HANDLE& handle; ~Close() { if (handle) BCryptDestroyHash(handle); } } close{hash};
    if (BCryptHashData(hash, reinterpret_cast<PUCHAR>(const_cast<char*>(bytes.data())), static_cast<ULONG>(bytes.size()), 0) < 0)
        throw std::runtime_error("无法计算图片哈希");
    unsigned char digest[32];
    if (BCryptFinishHash(hash, digest, sizeof digest, 0) < 0) throw std::runtime_error("无法计算图片哈希");
    std::string hex(64, '0');
    for (int index = 0; index < 32; ++index) {
        hex[index * 2] = "0123456789abcdef"[digest[index] >> 4];
        hex[index * 2 + 1] = "0123456789abcdef"[digest[index] & 15];
    }
    return hex;
#else
    (void)bytes;
    throw std::runtime_error("当前系统不能批量导出原图");
#endif
}

void registerGameModelRoute(httplib::Server& svr, const ConfigStore& config_, UsageStore& usage_, request_cancel::Registry& translationTasks, GameModelCall callModel)
{
    svr.Post(R"(/api/(game-images|game-text)/model)", withCors([&config_, &usage_, &translationTasks, callModel](const httplib::Request& req, httplib::Response& res) {
        try {
            const bool textScreening = req.path == "/api/game-text/model";
            const auto body = json::parse(req.body);
            const bool textReview = textScreening && body.value("textSemanticReview", false);
            const auto id = body.at("taskId").get<std::string>();
            if (id.empty() || id.size() > 96) throw std::runtime_error("invalid taskId");
            LlmRequest request;
            request.apiUrl = body.at("apiUrl").get<std::string>(); request.apiKey = body.value("apiKey", "");
            request.model = body.at("model").get<std::string>(); request.requireComplete = true;
            request.nativeOllama = body.value("localModel", false) && body.value("ollamaNative", false);
            request.ollamaContextLength = body.value("ollamaContextLength", 0);
            const int maxOutputTokens = body.value("maxOutputTokens", 0);
            if (maxOutputTokens > 0 && maxOutputTokens <= 1048576) request.options["max_tokens"] = maxOutputTokens;
            const auto cfg = config_.snapshot();
            request.proxyMode = body.value("localModel", false) ? "direct" : cfg.proxyMode; request.httpProxy = cfg.httpProxy;
            const auto prompt = body.at("prompt").get<std::string>(), image = body.value("image", "");
            const bool imageClassification = !image.empty() && body.value("imageClassification", false);
            const auto modelFamily = request.model.substr(0, request.model.find(':'));
            const bool qwenReviewThinking = modelFamily == "qwen3.5" || modelFamily == "qwen3" || modelFamily == "qwen3-14b-ms";
            const auto reviewHost = UsageStore::hostFromApiUrl(request.apiUrl);
            const bool llamaReview = body.value("localModel", false) && !request.nativeOllama &&
                (body.value("llamaCpp", false) || request.model == "qwen3.5-llama-review") &&
                isLoopbackGameModel(reviewHost);
            const auto setReviewFormat = [&](const char* name, json schema) {
                if (request.nativeOllama) request.options["format"] = std::move(schema);
                else request.options["response_format"] = {{"type","json_schema"},
                    {"json_schema", {{"name",name},{"strict",true},{"schema",std::move(schema)}}}};
            };
            const auto ocrProtocol = body.value("imageOcrProtocol", "");
            const bool hunyuanOcr = ocrProtocol == "hunyuan-1.5";
            if (!ocrProtocol.empty()) {
                auto normalizedModel = request.model;
                std::transform(normalizedModel.begin(), normalizedModel.end(), normalizedModel.begin(),
                    [](unsigned char value) { return static_cast<char>(std::tolower(value)); });
                if (!hunyuanOcr || !llamaReview || normalizedModel.find("hunyuanocr-1.5") == std::string::npos ||
                    body.value("gameModelRole", "") != "recognize" || image.empty() || imageClassification ||
                    !body.value("imageOcr", false) || body.value("groupedImageOcr", false))
                    throw std::runtime_error("HunyuanOCR 协议仅支持本机 llama.cpp 识字与定位");
            }
            if (textReview && (request.nativeOllama || llamaReview) && image.empty()) {
                if (request.nativeOllama && qwenReviewThinking)
                    request.options["reasoning_effort"] = "none";
                setReviewFormat("game_text_review", json::parse(R"schema({
                    "type":"array","items":{"type":"object","required":["id","verdict","reason"],
                    "additionalProperties":false,"properties":{"id":{"type":"integer","minimum":0},
                    "verdict":{"enum":["keep","revise","uncertain"]},"reason":{"type":"string","minLength":1},
                    "translation":{"type":"string"}}}
                })schema"));
                if (llamaReview && body.contains("reviewCount")) {
                    const auto& count = body.at("reviewCount");
                    if (!count.is_number_integer() || count < 1 || count > 4)
                        throw std::runtime_error("语义复核每批应为 1 至 4 条");
                    auto& schema = request.options["response_format"]["json_schema"]["schema"];
                    schema["minItems"] = count;
                    schema["maxItems"] = count;
                    auto& item = schema["items"];
                    item["required"] = {"id", "verdict", "translation", "reason"};
                    if (body.value("reviewComparison", false) && body.value("reviewSingle", false)) {
                        item["properties"]["verdict"]["enum"] = {"revise", "uncertain"};
                        item["properties"]["translation"]["enum"] = {"A", ""};
                    } else if (body.value("reviewComparison", false))
                        item["properties"]["translation"]["enum"] = {"A", "B", ""};
                }
            }
            if (!textScreening && (request.nativeOllama || llamaReview) && image.empty() && body.value("imageSemanticReview", false)) {
                if (request.nativeOllama && qwenReviewThinking)
                    request.options["reasoning_effort"] = "none";
                request.options["temperature"] = 0;
                const int reviewTokens = llamaReview ? 1024 : 512;
                request.options["max_tokens"] = maxOutputTokens > 0 ? std::min(maxOutputTokens, reviewTokens) : reviewTokens;
                setReviewFormat("game_image_review", json::parse(R"schema({
                    "oneOf":[
                        {"type":"object","required":["verdict","translation","reason"],"additionalProperties":false,
                         "properties":{"verdict":{"enum":["accept","uncertain"]},
                         "translation":{"type":"string","enum":[""]},"reason":{"type":"string"}}},
                        {"type":"object","required":["verdict","translation","reason"],"additionalProperties":false,
                         "properties":{"verdict":{"enum":["correct"]},
                         "translation":{"type":"string","minLength":1},"reason":{"type":"string"}}}
                    ]
                })schema"));
            }
            if (imageClassification) {
                request.options["max_tokens"] = maxOutputTokens > 0 ? std::min(maxOutputTokens, 256) : 256;
                request.options["temperature"] = 0;
                if (request.nativeOllama) {
                    request.options["reasoning_effort"] = "none";
                    request.options["format"] = json::parse(R"schema({
                        "type":"object","required":["text_probability"],"additionalProperties":false,
                        "properties":{"text_probability":{"type":"number","minimum":0,"maximum":100}}
                    })schema");
                }
            }
            const bool mosaicReview = !image.empty() && body.value("mosaicReview", false);
            if (mosaicReview) {
                request.options["temperature"] = 0;
                if (request.nativeOllama) {
                    request.options["max_tokens"] = maxOutputTokens > 0 ? std::min(maxOutputTokens, 256) : 256;
                    request.options["reasoning_effort"] = "none";
                    request.options["format"] = json::parse(R"schema({
                        "type":"object","required":["pixelation","boxes","confidence"],"additionalProperties":false,
                        "properties":{
                            "pixelation":{"type":"boolean"},
                            "confidence":{"type":"number","minimum":0,"maximum":1},
                            "boxes":{"type":"array","maxItems":3,"items":{
                                "type":"array","minItems":4,"maxItems":4,
                                "items":{"type":"number","minimum":0,"maximum":1000}
                            }}
                        }
                    })schema");
                }
            }
            const bool imageReread = body.contains("imageRereadCount");
            if (imageReread) {
                const auto& count = body.at("imageRereadCount");
                auto name = request.model;
                std::transform(name.begin(), name.end(), name.begin(),
                    [](unsigned char c) { return c == '_' ? '-' : static_cast<char>(std::tolower(c)); });
                if (!llamaReview || name.find("qwen4-35b-a3b") == std::string::npos || textScreening ||
                    body.value("gameModelRole", "") != "recognize" || image.empty() || imageClassification ||
                    !ocrProtocol.empty() || mosaicReview || !body.value("imageOcr", false) ||
                    body.value("redrawImageOcr", false) || body.value("groupedImageOcr", false))
                    throw std::runtime_error("局部复读仅支持本机 llama.cpp 的 Qwen4-35B-A3B 识字与定位");
                if (!count.is_number_integer() || count < 1 || count > 8)
                    throw std::runtime_error("局部复读每张图应为 1 至 8 行");
                auto schema = json::parse(R"schema({
                    "type":"array","items":{"type":"object","required":["left","right"],"additionalProperties":false,
                    "properties":{"left":{"type":"string"},"right":{"type":"string"}}}
                })schema");
                schema["minItems"] = schema["maxItems"] = count;
                setReviewFormat("game_image_reread", std::move(schema));
            } else if (hunyuanOcr) {
                request.options["temperature"] = 0;
                setReviewFormat("hunyuan_image_ocr", json::parse(R"schema({
                    "type":"array","items":{"type":"object","required":["box","text"],"additionalProperties":false,
                        "properties":{"box":{"type":"array","minItems":4,"maxItems":4,
                            "items":{"type":"number","minimum":0,"maximum":1000}},
                            "text":{"type":"string","minLength":1}}}
                })schema"));
            } else if ((request.nativeOllama || llamaReview) && !imageClassification && !image.empty() && body.value("groupedImageOcr", false)) {
                request.options["temperature"] = 0;
                setReviewFormat("game_grouped_ocr", json::parse(R"schema({
                    "type":"object","required":["regions"],"additionalProperties":false,
                    "properties":{"regions":{"type":"array","maxItems":10,"items":{
                        "type":"object","required":["index","text","confidence"],"additionalProperties":false,
                        "properties":{"index":{"type":"integer","minimum":1,"maximum":10},
                            "text":{"type":"string","minLength":1},"confidence":{"type":"number","minimum":0,"maximum":100}}
                    }}}})schema"));
            } else if ((request.nativeOllama || llamaReview) && !imageClassification && !image.empty() && body.value("imageOcr", false)) {
                if (body.value("redrawImageOcr", false) && body.value("gameModelRole", "") == "recognize")
                    request.options["temperature"] = 0;
                setReviewFormat("game_image_ocr", json::parse(R"schema({
                    "type":"object","required":["regions"],"additionalProperties":false,
                    "properties":{"regions":{"type":"array","items":{
                        "type":"object","required":["text","confidence","x0","y0","x1","y1"],"additionalProperties":false,
                        "properties":{"text":{"type":"string","minLength":1},"confidence":{"type":"number","minimum":0,"maximum":100},
                        "x0":{"type":"number","minimum":0,"maximum":1000},"y0":{"type":"number","minimum":0,"maximum":1000},
                        "x1":{"type":"number","minimum":0,"maximum":1000},"y1":{"type":"number","minimum":0,"maximum":1000}}
                    }}}})schema"));
            }
            if ((request.nativeOllama || llamaReview) && image.empty() && body.value("imageLayout", false)) {
                if (llamaReview && request.model == "llama-local-qwen3.5_3a4b") {
                    request.options["reasoning_effort"] = "none";
                    request.options["temperature"] = 0;
                }
                setReviewFormat("game_image_layout", json::parse(R"schema({
                    "type":"object","required":["regions"],"additionalProperties":false,
                    "properties":{"regions":{"type":"array","items":{
                        "type":"object","required":["index","breakAfter"],"additionalProperties":false,
                        "properties":{"index":{"type":"integer","minimum":0},
                            "breakAfter":{"type":"array","items":{"type":"integer","minimum":1}}}
                    }}}})schema"));
            }
            request.options.update(gameLlamaParameters(body, llamaReview));
            if (imageReread) {
                request.options["temperature"] = 0;
                request.options["max_tokens"] = 512;
                request.options.erase("reasoning_budget_tokens");
                request.options.erase("reasoning_effort");
                request.options["chat_template_kwargs"]["enable_thinking"] = false;
            }
            if (request.apiUrl.empty() || request.model.empty() || prompt.empty() || prompt.size() > 2000000) throw std::runtime_error("处理模型、接口或请求内容无效");
            json content = json::array({json{{"type","text"},{"text",prompt}}});
            if (!image.empty()) {
                if (image.rfind("data:image/png;base64,", 0) != 0 || image.size() > 20000000) throw std::runtime_error("图片输入须为不超过 20 MB 的 PNG 数据");
                content.push_back(json{{"type","image_url"},{"image_url",json{{"url",image}}}});
            }
            if (hunyuanOcr) std::swap(content.front(), content.back());
            request.messages = json::array({json{{"role","user"},{"content",textScreening ? json(prompt) : content}}});
            const auto task = translationTasks.begin(id);
            if (!task) { res.status = 429; res.set_content(errorJson("在线任务较多，请稍后重试").dump(), "application/json"); return; }
            request_cancel::Scope cancellation(translationTasks, id, task);
            if (task->stopped()) { res.status = 499; res.set_content(errorJson("任务已取消").dump(), "application/json"); return; }
            auto event = UsageStore::makeEventSkeleton();
            event.feature = textReview ? "unity" : textScreening ? "game_text_screening" : "game_image_model";
            event.endpoint = textReview ? "game-text/review" : textScreening ? "game-text/model" : "game-images/model"; event.channel = "llm"; event.model = request.model;
            const auto role = body.value("gameModelRole", "");
            if (textReview) event.note = "正文语义复核";
            else if (textScreening) event.note = "文本筛选";
            else if (imageClassification) event.note = "图片文字预筛";
            else if (mosaicReview) event.note = "打码复筛";
            else if (role == "mosaic-target") event.note = "蒙版部位识别";
            else if (role == "review") event.note = "图片语义复核";
            else if (role == "layout") event.note = "译图断行";
            else if (role == "refine") event.note = "图片复筛";
            else if (role == "screen") event.note = "图片筛选";
            else if (imageReread) event.note = "识字与定位局部复读";
            else if (role == "recognize") event.note = body.value("groupedImageOcr", false) ? "分组识字或局部补读" : "整图识字与定位";
            event.apiHost = UsageStore::hostFromApiUrl(request.apiUrl);
            event.vendor = UsageStore::vendorFromHostOrModel(event.apiHost, request.model, "");
            ScopedUsageLog usageLog(usage_, event);
            LlmHttpTrace httpTrace;
            request.httpTrace = &httpTrace;
            const auto started = request_cancel::Clock::now();
            const auto runId = body.value("performanceTaskId", "").substr(0, 96);
            const auto logModel = [&](const json& entry) {
                std::osyncstream(std::cerr) << (mosaicReview ? "[mosaic-review] " : "[game-model] ")
                    << entry.dump(-1, ' ', false, json::error_handler_t::replace) << '\n' << std::flush;
            };
            if (mosaicReview) {
                logModel({{"stage", "request_begin"}, {"id", id}, {"model", request.model.substr(0, 160)},
                    {"host", event.apiHost}, {"nativeOllama", request.nativeOllama}, {"imagePayloadBytes", image.size()},
                    {"contextLength", request.ollamaContextLength},
                    {"timeoutMs", std::chrono::duration_cast<std::chrono::milliseconds>(task->deadline - started).count()}});
            }
            auto response = callModel(request);
            task->applyStop(response.ok, response.errorCode, response.error);
            auto& ev = usageLog.ev();
            ev.ok = response.ok;
            ev.promptTokens = response.promptTokens; ev.completionTokens = response.completionTokens;
            ev.totalTokens = response.totalTokens; ev.cacheReadTokens = response.cacheReadTokens; ev.cacheWriteTokens = response.cacheWriteTokens;
            if (response.externalCall && response.totalTokens <= 0) {
                ev.promptTokens = ev.completionTokens = ev.totalTokens = kUsageTokensUnknown;
                ev.cacheReadTokens = ev.cacheWriteTokens = kUsageTokensUnknown;
            }
            ev.errorCode = ev.ok ? "" : response.errorCode.empty() ? "ERROR" : response.errorCode;
            if (mosaicReview || !runId.empty() || !ev.ok) {
                json trace = {{"stage", "request_end"}, {"id", id}, {"outcome", ev.ok ? "OK" : ev.errorCode},
                    {"endpoint", ev.endpoint}, {"model", request.model.substr(0, 160)},
                    {"elapsedMs", std::chrono::duration_cast<std::chrono::milliseconds>(request_cancel::Clock::now() - started).count()},
                    {"status", response.statusCode},
                    {"completionTokens", response.completionTokens}};
                if (!runId.empty()) trace["performanceTaskId"] = runId;
                appendHttpTrace(trace, httpTrace);
                appendServiceTiming(trace, response.serviceTiming);
                logModel(trace);
            }
            ev.errorMessage = ev.ok ? "" : response.error;
            if (!ev.ok) {
                res.status = request_cancel::failureStatus(ev.errorCode, response.statusCode >= 400 && response.statusCode < 600 ? response.statusCode : 502);
                json failure = {{"error", ev.errorMessage}, {"code", ev.errorCode},
                    {"outputTokenLimit", request.options.value("max_tokens", 0)},
                    {"promptTokens", response.promptTokens}, {"completionTokens", response.completionTokens}};
                if (response.retryAfterMs) failure["retryAfterMs"] = *response.retryAfterMs;
                if (httpTrace.failureStage) failure["transportStage"] = httpTrace.failureStage;
                res.set_content(failure.dump(), "application/json");
                return;
            }
            json result = {{"ok", true}, {"content", response.content}, {"completionTokens", response.completionTokens},
                {"generationTokensPerSecond", response.generationTokensPerSecond}};
            appendServiceTiming(result, response.serviceTiming);
            res.set_content(result.dump(), "application/json");
        } catch (const std::exception& error) { res.status = 400; res.set_content(errorJson(error.what()).dump(), "application/json"); }
    }));
}

void registerGameTextProjectRoutes(httplib::Server& svr)
{
    for (const std::string operation : {"load", "save", "workflow", "checkpoint"}) svr.Post("/api/game-text/" + operation, withCors([operation](const httplib::Request& req, httplib::Response& res) {
        try { const auto body = json::parse(req.body); res.set_content((operation == "load" ? gametext::load(body) : operation == "workflow" ? gametext::workflow(body) : operation == "checkpoint" ? gametext::checkpoint(body) : gametext::save(body)).dump(), "application/json"); }
        catch (const std::exception& e) { res.status = 400; res.set_content(errorJson(e.what()).dump(), "application/json"); }
    }));
}

void registerGameImageProjectRoutes(httplib::Server& svr, RpgImageProject& gameImages)
{
    for(const std::string operation:{"info","load","scan","save","save-many","apply","uninstall","stop-read","current-sources","mosaic-status","mosaic-prepare","mosaic-apply","mosaic-uninstall"})svr.Post("/api/game-images/"+operation,withCors([&gameImages,operation](const httplib::Request& req,httplib::Response& res){try{const auto body=json::parse(req.body);const auto game=utf8path::pathFromUtf8(body.at("gamePath").get<std::string>());json value;if(operation=="info")value=gameImages.info(game);else if(operation=="current-sources")value=gameImages.currentSources(game,body.at("sources"));else if(operation=="stop-read")value=gameImages.stopReading(game);else if(operation=="load")value=gameImages.load(game);else if(operation=="scan")value=gameImages.scan(game);else if(operation=="save-many")value=gameImages.saveMany(game,body.at("images"));else if(operation=="save")value=gameImages.saveImage(game,body.at("image"));else if(operation=="uninstall")value=gameImages.uninstall(game);else if(operation=="mosaic-uninstall")value=gameImages.uninstall(game,true,body.at("imageIds"));else if(operation=="mosaic-status")value=gameImages.mosaicStatus(game);else if(operation=="mosaic-prepare")value=gameImages.prepareMosaic(game,body.at("imageIds"),body.at("patchId").get<std::string>());else value=gameImages.apply(game,body.value("backupMode","auto")!="manual",body.value("backupScopes",json::array({"images"})),body.value("imageIds",json(nullptr)),operation=="mosaic-apply",body.value("patchId",""));res.set_content(value.dump(),"application/json");}catch(const std::exception& e){res.status=400;res.set_content(errorJson(e.what()).dump(),"application/json");}}));
    svr.Post("/api/game-images/translation-status", withCors([&gameImages](const httplib::Request& req, httplib::Response& res) {
        try {
            const auto body = json::parse(req.body);
            const auto game = utf8path::pathFromUtf8(body.at("gamePath").get<std::string>());
            res.set_content(gameImages.translationStatus(game).dump(), "application/json");
        } catch (const std::exception& error) {
            res.status = 400;
            res.set_content(errorJson(error.what()).dump(), "application/json");
        }
    }));
    svr.Post("/api/game-images/load-stream",withCors([&gameImages](const httplib::Request& req,httplib::Response& res){
        try{const auto game=utf8path::pathFromUtf8(json::parse(req.body).at("gamePath").get<std::string>());res.set_chunked_content_provider("application/x-ndjson",[&gameImages,game](size_t,httplib::DataSink& sink){auto send=[&](const json& event){const auto line=event.dump()+"\n";if(!sink.write(line.data(),line.size()))throw std::runtime_error("图片工程读取已取消");};try{send({{"type","progress"},{"completed",0},{"total",0},{"detail","正在读取已有图片工程"}});auto project=gameImages.load(game,[&](size_t completed,size_t total,const std::string& detail){send({{"type","progress"},{"completed",completed},{"total",total},{"detail",detail}});});send({{"type","result"},{"project",project}});}catch(const std::exception& e){const auto line=json({{"type","error"},{"error",e.what()}}).dump()+"\n";sink.write(line.data(),line.size());}sink.done();return true;});}catch(const std::exception& e){res.status=400;res.set_content(errorJson(e.what()).dump(),"application/json");}
    }));
    svr.Post("/api/game-images/scan-stream",withCors([&gameImages](const httplib::Request& req,httplib::Response& res){
        try{const auto game=utf8path::pathFromUtf8(json::parse(req.body).at("gamePath").get<std::string>());res.set_chunked_content_provider("application/x-ndjson",[&gameImages,game](size_t,httplib::DataSink& sink){auto send=[&](const json& event){auto line=event.dump()+"\n";if(!sink.write(line.data(),line.size()))throw std::runtime_error("图片扫描已取消");};try{send({{"type","progress"},{"completed",0},{"total",0},{"detail","正在准备图片扫描"}});auto project=gameImages.scan(game,[&](size_t completed,size_t total,const std::string& detail){send({{"type","progress"},{"completed",completed},{"total",total},{"detail",detail}});});send({{"type","result"},{"project",project}});}catch(const std::exception& e){auto line=json({{"type","error"},{"error",e.what()}}).dump()+"\n";sink.write(line.data(),line.size());}sink.done();return true;});}catch(const std::exception& e){res.status=400;res.set_content(errorJson(e.what()).dump(),"application/json");}
    }));
    svr.Post("/api/game-images/dataset-originals",withCors([&gameImages](const httplib::Request& req,httplib::Response& res){
        try{
            const auto body=json::parse(req.body);
            const auto game=utf8path::pathFromUtf8(body.at("gamePath").get<std::string>());
#ifndef _WIN32
            res.status=501;return;
#endif
            const auto& ids=body.at("ids");
            if(!ids.is_array()||ids.empty()||ids.size()>24)throw std::runtime_error("导出批次无效");
            const auto images=datasetImagesDirectory(body.at("directory").get<std::string>());
            json written=json::array(),failures=json::array();
            for(const auto& idValue:ids){
                if(!idValue.is_string()){failures.push_back(json{{"id",""},{"error","图片编号无效"}});continue;}
                const auto id=idValue.get<std::string>();
                try{
                    auto bytes=gameImages.preview(game,id,false);
                    if(bytes.size()<24 || !bytes.starts_with("\x89PNG\r\n\x1a\n") || bytes.compare(12,4,"IHDR")!=0)throw std::runtime_error("图片不是有效 PNG");
                    const auto word=[&](int at){uint32_t value=0;for(int index=0;index<4;++index)value=(value<<8)|static_cast<unsigned char>(bytes[at+index]);return value;};
                    const auto hash=sha256Hex(bytes);
                    const auto path=images/(hash+".png");
                    if(!word(16)||!word(20))throw std::runtime_error("PNG 尺寸无效");
                    {
                        static std::mutex publish;
                        std::lock_guard lock(publish);
                        if(storage::linked(path))throw std::runtime_error("图片路径不能是链接");
                        if(fs::exists(path)){
                            if(!fs::is_regular_file(path)||fs::file_size(path)!=bytes.size()||gamefiles::read(path)!=bytes)
                                throw std::runtime_error("已存在的原图与内容哈希不符");
                        }else{
                            std::string error;
                            auto temporary=path; temporary += ".tmp";
                            if(fs::exists(temporary)||storage::linked(temporary))throw std::runtime_error("图片临时路径已被占用");
                            if(!atomicfile::writeText(path,bytes,&error))throw std::runtime_error(error);
                        }
                    }
                    written.push_back(json{{"id",id},{"sha256",hash},{"width",word(16)},{"height",word(20)}});
                }catch(const std::exception& error){failures.push_back(json{{"id",id},{"error",error.what()}});}
            }
            res.set_content(json{{"images",written},{"failures",failures}}.dump(-1,' ',false,json::error_handler_t::replace),"application/json");
        }catch(const std::exception& error){res.status=400;res.set_content(errorJson(error.what()).dump(-1,' ',false,json::error_handler_t::replace),"application/json");}
    }));
    svr.Get("/api/game-images/preview", withCors([&gameImages](const httplib::Request& req, httplib::Response& res) {
        try {
            auto png = gameImages.preview(utf8path::pathFromUtf8(req.get_param_value("gamePath")),
                                          req.get_param_value("id"), req.get_param_value("translated") == "1");
#ifdef _WIN32
            if (req.get_param_value("thumbnail") == "1")
                png = rpgimagecompose::PngCodec().thumbnail(std::move(png));
#endif
            res.set_content(std::move(png), "image/png");
        } catch (const std::exception& e) {
            res.status = 400;
            res.set_content(errorJson(e.what()).dump(), "application/json");
        }
    }));
    svr.Get("/api/game-images/mosaic",withCors([&gameImages](const httplib::Request& req,httplib::Response& res){
        try{res.set_content(gameImages.previewMosaic(utf8path::pathFromUtf8(req.get_param_value("gamePath")),req.get_param_value("id")),"image/png");}
        catch(const std::exception& e){res.status=400;res.set_content(errorJson(e.what()).dump(),"application/json");}
    }));
    svr.Post("/api/game-images/mosaic",withCors([&gameImages](const httplib::Request& req,httplib::Response& res){
        try{res.set_content(gameImages.saveMosaic(utf8path::pathFromUtf8(req.get_param_value("gamePath")),req.get_param_value("id"),req.get_param_value("sourceHash"),req.body).dump(),"application/json");}
        catch(const std::exception& e){res.status=400;res.set_content(errorJson(e.what()).dump(),"application/json");}
    }));
    svr.Post("/api/game-images/render",withCors([&gameImages](const httplib::Request& req,httplib::Response& res){try{res.set_content(gameImages.render(utf8path::pathFromUtf8(req.get_param_value("gamePath")),req.get_param_value("id"),req.body).dump(),"application/json");}catch(const std::exception& e){res.status=400;res.set_content(errorJson(e.what()).dump(),"application/json");}}));
}

void registerGameMosaicRoutes(httplib::Server& svr)
{
    for (const std::string operation : {"status","preview","install","rule","uninstall"}) {
        svr.Post("/api/game-mosaic/" + operation, withCors([operation](const httplib::Request& req, httplib::Response& res) {
            try {
                const auto body = json::parse(req.body);
                const auto game = fs::canonical(utf8path::pathFromUtf8(body.at("gamePath").get<std::string>()));
                const auto detected = JsonEmbedding::detect(game);
                if (detected.size() != 1 || !fs::equivalent(game,utf8path::pathFromUtf8(detected[0].at("path").get<std::string>())))
                    throw std::runtime_error("无法识别当前游戏目录");
                const auto engine = detected[0].at("engine").get<std::string>();
                const bool isUnreal = engine == unreal::engine;
                if (!isUnreal && engine != "Unity") throw std::runtime_error("请打开 UE 或 Unity 游戏工程");
                json result;
                if (operation == "status") result = mosaic::status(game,isUnreal);
                else if (operation == "uninstall") result = mosaic::uninstall(game,isUnreal);
                else if (operation == "rule") result = mosaic::installRule(game,isUnreal,body);
                else {
                    const auto source = utf8path::pathFromUtf8(body.at("source").get<std::string>());
                    const auto target = body.value("target","game");
                    if (operation == "preview") {
                        const auto bundle = mosaic::package(game,isUnreal,source,target);
                        result = {{"files",bundle.list},{"ignored",bundle.ignored}};
                    } else result = mosaic::install(game,isUnreal,source,target,body.at("files"));
                }
                res.set_content(result.dump(),"application/json");
            } catch (const std::exception& e) {
                res.status=400;
                res.set_content(errorJson(e.what()).dump(-1,' ',false,json::error_handler_t::replace),"application/json");
            }
        }));
    }
}

}
