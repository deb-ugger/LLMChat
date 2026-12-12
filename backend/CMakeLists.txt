cmake_minimum_required(VERSION 3.16)
project(llmchat_backend LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

add_executable(llmchat-backend
    src/main.cpp
    src/Config.cpp
    src/StoragePaths.cpp
    src/DashboardData.cpp
    src/http/SystemRoutes.cpp
    src/http/SystemPerformanceRoutes.cpp
    src/SystemPerformance.cpp
    src/http/FileRoutes.cpp
    src/http/HttpTransport.cpp
    src/ConversationManager.cpp
    src/http/ConversationRoutes.cpp
    src/LlmClient.cpp
    src/http/LlmRoutes.cpp
    src/TranslateClient.cpp
    src/translate/ProviderTransport.cpp
    src/translate/WebProviders.cpp
    src/translate/SignedProviders.cpp
    src/translate/Youdao.cpp
    src/translate/LlmTranslation.cpp
    src/translate/Bing.cpp
    src/UnityAutoTranslator.cpp
    src/unity_runtime/UnityGameDetection.cpp
    src/unity_runtime/UnityRuntimeDownload.cpp
    src/unity_runtime/UnityRuntimeFont.cpp
    src/unity_runtime/UnityRuntimePlan.cpp
    src/unity_runtime/UnityRuntimeInstall.cpp
    src/SqliteUsageDb.cpp
    src/UsageStore.cpp
    src/PricingStore.cpp
    src/OcrModelStore.cpp
    src/http/OcrRoutes.cpp
    src/GameImageExportConfirmation.cpp
    src/GameImageExportPackage.cpp
    src/GameImageExportSelection.cpp
    src/GameImageExportTransaction.cpp
    src/http/ExportRoutes.cpp
    src/HttpServer.cpp
    src/http/HttpRouter.cpp
    src/http/UnityRoutes.cpp
    src/http/TextRoutes.cpp
    src/http/ImageRoutes.cpp
    src/http/JsonEmbeddingRoutes.cpp
)

target_include_directories(llmchat-backend PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/src
    ${CMAKE_CURRENT_SOURCE_DIR}/third_party
)

if(WIN32)
    target_compile_definitions(llmchat-backend PRIVATE
        _CRT_SECURE_NO_WARNINGS
        NOMINMAX
        WIN32_LEAN_AND_MEAN
    )
    target_compile_options(llmchat-backend PRIVATE /utf-8)
    target_link_libraries(llmchat-backend PRIVATE winhttp ws2_32 advapi32 pathcch pdh ole32 oleaut32 wbemuuid)
endif()

install(TARGETS llmchat-backend RUNTIME DESTINATION bin)
