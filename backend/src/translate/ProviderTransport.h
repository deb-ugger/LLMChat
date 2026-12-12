#pragma once

#include <string>

#ifdef _WIN32
#include <windows.h>
#include <winhttp.h>
#endif

namespace translation {

std::string toLower(std::string s);
std::string withZhHint(const std::string& english, const std::string& zh);
bool looksLikeNetworkError(const std::string& err);

#ifdef _WIN32
struct ProxyScope {
    ProxyScope(const std::string& mode, const std::string& proxy);
    ~ProxyScope();
    ProxyScope(const ProxyScope&) = delete;
    ProxyScope& operator=(const ProxyScope&) = delete;

private:
    std::string prevMode;
    std::string prevProxy;
};

struct HttpResult {
    bool ok = false;
    int status = 0;
    std::string body;
    std::string error;
    /** Cookie request header value collected from Set-Cookie (name=value; …). */
    std::string cookies;
    std::string finalUrl;
};

std::string urlEncode(const std::string& value);
std::wstring toWide(const std::string& s);
std::string fromWide(const std::wstring& w);
std::string trimCopy(std::string s);
bool parseUrl(const std::string& url, bool& https, std::wstring& host, INTERNET_PORT& port, std::wstring& path);
bool looksLikeHtml(const std::string& body);
void describeProviderHttpError(HttpResult& result);
HttpResult winHttpGet(const std::string& url);
HttpResult winHttpPost(const std::string& url, const std::string& body, const std::wstring& headers);
#endif

} // namespace translation
