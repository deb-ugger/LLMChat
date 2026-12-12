#include "ProviderTransport.h"
#include "http/HttpTransport.h"
#include "RequestCancellation.h"
#include <algorithm>
#include <cctype>
#include <cwctype>
#include <iomanip>
#include <memory>
#include <sstream>
#include <string_view>
#include <utility>

namespace translation {

std::string toLower(std::string s)
{
    std::transform(s.begin(), s.end(), s.begin(),
        [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return s;
}

std::string withZhHint(const std::string& english, const std::string& zh)
{
    if (english.empty()) return zh;
    if (zh.empty()) return english;
    // Already annotated
    if (english.find("（") != std::string::npos && english.find("）") != std::string::npos)
        return english;
    return english + "（" + zh + "）";
}

bool looksLikeNetworkError(const std::string& err)
{
    const std::string e = toLower(err);
    return e.find("http request failed") != std::string::npos
        || e.find("winhttp") != std::string::npos
        || e.find("connect failed") != std::string::npos
        || e.find("timed out") != std::string::npos
        || e.find("timeout") != std::string::npos
        || e.find("连接超时") != std::string::npos
        || e.find("无法连接") != std::string::npos
        || e.find("无法解析域名") != std::string::npos
        || e.find("网络请求失败") != std::string::npos
        || e.find("网络连接中断") != std::string::npos;
}

#ifdef _WIN32
namespace {
thread_local std::string g_proxyMode = "auto";
thread_local std::string g_httpProxy;
} // namespace

ProxyScope::ProxyScope(const std::string& mode, const std::string& proxy)
    : prevMode(g_proxyMode), prevProxy(g_httpProxy)
{
    g_proxyMode = mode.empty() ? "auto" : toLower(mode);
    g_httpProxy = proxy;
}

ProxyScope::~ProxyScope()
{
    g_proxyMode = std::move(prevMode);
    g_httpProxy = std::move(prevProxy);
}

std::string urlEncode(const std::string& value)
{
    std::ostringstream escaped;
    escaped.fill('0');
    escaped << std::hex << std::uppercase;
    for (unsigned char c : value)
    {
        if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z')
            || (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.' || c == '~')
        {
            escaped << c;
        }
        else if (c == ' ')
        {
            escaped << '+';
        }
        else
        {
            escaped << '%' << std::setw(2) << int(c);
        }
    }
    return escaped.str();
}

std::wstring toWide(const std::string& s)
{
    if (s.empty()) return {};
    const int len = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), -1, nullptr, 0);
    std::wstring out(static_cast<size_t>(len), L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.c_str(), -1, out.data(), len);
    if (!out.empty() && out.back() == L'\0') out.pop_back();
    return out;
}

std::string fromWide(const std::wstring& w)
{
    if (w.empty()) return {};
    const int n = WideCharToMultiByte(
        CP_UTF8, 0, w.c_str(), -1, nullptr, 0, nullptr, nullptr);
    if (n <= 1) return {};
    std::string out(static_cast<size_t>(n), '\0');
    WideCharToMultiByte(
        CP_UTF8, 0, w.c_str(), -1, out.data(), n, nullptr, nullptr);
    out.pop_back();
    return out;
}

void mergeCookiePair(std::string& jar, const std::string& pair)
{
    const auto eq = pair.find('=');
    if (eq == std::string::npos || eq == 0) return;
    const std::string name = pair.substr(0, eq);
    std::string next;
    std::size_t i = 0;
    while (i < jar.size())
    {
        while (i < jar.size() && (jar[i] == ' ' || jar[i] == ';')) ++i;
        const auto start = i;
        while (i < jar.size() && jar[i] != ';') ++i;
        const std::string item = jar.substr(start, i - start);
        if (item.rfind(name + "=", 0) != 0)
        {
            if (!next.empty()) next += "; ";
            next += item;
        }
    }
    if (!next.empty()) next += "; ";
    next += pair;
    jar = std::move(next);
}

void collectSetCookies(const std::wstring& raw, std::string& jar)
{
    std::wstringstream ss(raw);
    std::wstring line;
    while (std::getline(ss, line))
    {
        if (!line.empty() && line.back() == L'\r') line.pop_back();
        if (line.size() < 12) continue;
        if (_wcsnicmp(line.c_str(), L"Set-Cookie:", 11) != 0) continue;
        std::wstring v = line.substr(11);
        while (!v.empty() && iswspace(v.front())) v.erase(v.begin());
        const auto semi = v.find(L';');
        const std::wstring pairW =
            semi == std::wstring::npos ? v : v.substr(0, semi);
        mergeCookiePair(jar, fromWide(pairW));
    }
}

std::string trimCopy(std::string s)
{
    auto notSpace = [](unsigned char c) { return !std::isspace(c); };
    s.erase(s.begin(), std::find_if(s.begin(), s.end(), notSpace));
    s.erase(std::find_if(s.rbegin(), s.rend(), notSpace).base(), s.end());
    return s;
}

std::wstring normalizeProxyList(std::string proxy)
{
    proxy = trimCopy(std::move(proxy));
    const std::string low = toLower(proxy);
    if (low.rfind("http://", 0) == 0) proxy = proxy.substr(7);
    else if (low.rfind("https://", 0) == 0) proxy = proxy.substr(8);
    const auto slash = proxy.find('/');
    if (slash != std::string::npos) proxy = proxy.substr(0, slash);
    return toWide(proxy);
}

bool parseUrl(const std::string& url, bool& https, std::wstring& host, INTERNET_PORT& port, std::wstring& path)
{
    URL_COMPONENTS uc{};
    uc.dwStructSize = sizeof(uc);
    uc.dwSchemeLength = static_cast<DWORD>(-1);
    uc.dwHostNameLength = static_cast<DWORD>(-1);
    uc.dwUrlPathLength = static_cast<DWORD>(-1);
    uc.dwExtraInfoLength = static_cast<DWORD>(-1);
    const std::wstring wurl = toWide(url);
    if (!WinHttpCrackUrl(wurl.c_str(), 0, 0, &uc)) return false;
    https = (uc.nScheme == INTERNET_SCHEME_HTTPS);
    host.assign(uc.lpszHostName, uc.dwHostNameLength);
    port = uc.nPort;
    path.assign(uc.lpszUrlPath, uc.dwUrlPathLength);
    if (uc.dwExtraInfoLength > 0 && uc.lpszExtraInfo)
        path.append(uc.lpszExtraInfo, uc.dwExtraInfoLength);
    if (path.empty()) path = L"/";
    return true;
}

std::string winHttpErrMessage(DWORD err, const std::wstring& host = L"")
{
    const auto hostA = fromWide(host);
    const std::string hostSuffix = hostA.empty() ? "" : (" for " + hostA);

    switch (err)
    {
    case 12002: // ERROR_WINHTTP_TIMEOUT
        return withZhHint(
            "WinHTTP timeout (12002)" + hostSuffix,
            "连接超时；可尝试：设置→网络代理改为「直连」或填写 Clash 端口如 127.0.0.1:7890");
    case 12005: // ERROR_WINHTTP_INVALID_URL
        return withZhHint("WinHTTP invalid URL (12005)", "接口地址无效");
    case 12007: // ERROR_WINHTTP_NAME_NOT_RESOLVED
        return withZhHint(
            "WinHTTP name not resolved (12007)" + hostSuffix,
            "无法解析域名；若开了代理请改「直连」或检查代理/DNS");
    case 12029: // ERROR_WINHTTP_CANNOT_CONNECT
        return withZhHint(
            "WinHTTP cannot connect (12029)" + hostSuffix,
            "无法连接服务器；请检查代理模式（直连/系统/自定义）");
    case 12030: // ERROR_WINHTTP_CONNECTION_ERROR
        return withZhHint(
            "WinHTTP connection error (12030)" + hostSuffix,
            "网络连接中断，请检查网络或代理");
    default:
        if (err == 0)
            return withZhHint(
                "HTTP request failed" + hostSuffix,
                "网络请求失败，请检查网络或代理设置");
        return withZhHint(
            "WinHTTP error " + std::to_string(err) + hostSuffix,
            "网络请求失败；可尝试直连或填写本地代理端口");
    }
}

bool looksLikeHtml(const std::string& body)
{
    size_t i = 0;
    while (i < body.size()
        && (body[i] == ' ' || body[i] == '\n' || body[i] == '\r' || body[i] == '\t'))
        ++i;
    if (i >= body.size()) return false;
    if (body[i] == '<') return true;
    const std::string head = toLower(body.substr(i, std::min<size_t>(64, body.size() - i)));
    return head.find("<!doctype") != std::string::npos
        || head.find("<html") != std::string::npos;
}

HttpResult winHttpRequest(
    const std::string& method,
    const std::string& url,
    const std::string& body,
    const std::wstring& extraHeaders)
{
    HttpResult result;
    if (request_cancel::stopped()) { result.error = "翻译已取消"; return result; }
    bool https = true;
    std::wstring host;
    INTERNET_PORT port = INTERNET_DEFAULT_HTTPS_PORT;
    std::wstring path;
    if (!parseUrl(url, https, host, port, path))
    {
        result.error = withZhHint("Invalid URL", "接口地址无效");
        return result;
    }

    DWORD accessType = WINHTTP_ACCESS_TYPE_NO_PROXY;
    std::wstring proxyBuf;
    const auto& mode = g_proxyMode;
    if (mode == "direct" || mode == "none" || mode == "off")
    {
        accessType = WINHTTP_ACCESS_TYPE_NO_PROXY;
    }
    else if ((mode == "custom" || mode == "manual") && !trimCopy(g_httpProxy).empty())
    {
        accessType = WINHTTP_ACCESS_TYPE_NAMED_PROXY;
        proxyBuf = normalizeProxyList(g_httpProxy);
    }
    else
    {
        // Follow Windows system proxy / PAC (better than DEFAULT_PROXY for Win10+)
        accessType = WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY;
    }

    // Prefer TLS1.2+
    DWORD protocols = WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_2;
#ifdef WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_3
    protocols |= WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_3;
#endif
    std::wstring headers =
        L"User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        L"(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36\r\n"
        L"Accept: application/json,text/plain,*/*\r\n";
    if (!extraHeaders.empty()) headers += extraHeaders;

    const http_transport::Request request{
        {host, port, https},
        {L"Mozilla/5.0 LLMChatBackend/1.0", {accessType, proxyBuf}, {5000, 5000, 10000, 10000}, true, protocols},
        toWide(method), path, headers, body,
    };
    const auto cancellation = request_cancel::current ? request_cancel::current : std::make_shared<request_cancel::State>();
    std::wstring rawHeaders;
    const auto response = http_transport::perform(request, {
        [&](DWORD, const http_transport::ResponseHeaders& received) {
            result.finalUrl = fromWide(received.url());
            rawHeaders = received.raw();
            return true;
        },
        [&](std::string_view bytes) { result.body.append(bytes); return true; },
    }, {{}, &cancellation->cancelled, cancellation->deadline});
    if (response.failure && response.failure->stage != http_transport::Stage::read) {
        const auto [stage, code] = *response.failure;
        result.error = stage == http_transport::Stage::session
            ? withZhHint("WinHttpOpen failed", "无法初始化网络组件") : winHttpErrMessage(code, host);
        return result;
    }
    const DWORD status = response.status;
    result.status = static_cast<int>(status);
    if (!response.failure || response.failure->code != ERROR_WINHTTP_OPERATION_CANCELLED || !cancellation->stopped())
        collectSetCookies(rawHeaders, result.cookies);

    result.ok = (status >= 200 && status < 300);
    if (!result.ok) describeProviderHttpError(result);
    return result;
}

HttpResult winHttpGet(const std::string& url)
{
    return winHttpRequest("GET", url, {}, L"");
}

HttpResult winHttpPost(const std::string& url, const std::string& body, const std::wstring& headers)
{
    return winHttpRequest("POST", url, body, headers);
}
#endif

} // namespace translation
