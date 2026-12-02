#pragma once

#ifdef _WIN32
#include <winsock2.h>
#include <windows.h>
#include <array>
#include <charconv>
#include <chrono>
#include <functional>
#include <string>
#include <string_view>

namespace local_gpu {

// The sidecar owns this connection until the upstream request has returned.
// A closed socket also removes a waiter that was cancelled before admission.
class Permit {
    SOCKET socket_ = INVALID_SOCKET;
    bool winsock_ = false;

public:
    Permit() = default;
    Permit(const Permit&) = delete;
    Permit& operator=(const Permit&) = delete;
    ~Permit() {
        if (socket_ != INVALID_SOCKET) closesocket(socket_);
        if (winsock_) WSACleanup();
    }

    template <class StopRequested>
    bool acquire(unsigned servicePort, std::string_view model, StopRequested stopped) {
        std::array<char, 64> config{};
        const auto size = GetEnvironmentVariableA("LLMCHAT_LOCAL_GPU", config.data(), static_cast<DWORD>(config.size()));
        if (!size) return true; // A standalone sidecar has no desktop GPU broker.
        if (size >= config.size()) return false;

        const auto value = std::string_view(config.data(), size);
        const auto colon = value.find(':');
        if (colon == value.npos || value.size() - colon != 33) return false;
        unsigned brokerPort{};
        const auto result = std::from_chars(value.data(), value.data() + colon, brokerPort);
        if (result.ec != std::errc{} || result.ptr != value.data() + colon || !brokerPort || brokerPort > 65535)
            return false;

        WSADATA data{};
        if (WSAStartup(MAKEWORD(2, 2), &data) != 0) return false;
        winsock_ = true;
        socket_ = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
        if (socket_ == INVALID_SOCKET) return false;
        sockaddr_in address{};
        address.sin_family = AF_INET;
        address.sin_port = htons(static_cast<unsigned short>(brokerPort));
        address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        const DWORD timeoutMs = 100;
        if (setsockopt(socket_, SOL_SOCKET, SO_RCVTIMEO, reinterpret_cast<const char*>(&timeoutMs), sizeof(timeoutMs)) ||
            setsockopt(socket_, SOL_SOCKET, SO_SNDTIMEO, reinterpret_cast<const char*>(&timeoutMs), sizeof(timeoutMs)) ||
            connect(socket_, reinterpret_cast<const sockaddr*>(&address), sizeof(address)) != 0)
            return false;

        const auto request = std::string(value.substr(colon + 1)) + " llm " + std::to_string(servicePort) +
            " " + std::to_string(std::hash<std::string_view>{}(model)) + "\n";
        for (size_t offset = 0; offset < request.size();) {
            const int sent = send(socket_, request.data() + offset, static_cast<int>(request.size() - offset), 0);
            if (sent <= 0) return false;
            offset += static_cast<size_t>(sent);
        }

        const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(330);
        while (!stopped() && std::chrono::steady_clock::now() < deadline) {
            char reply{};
            const int received = recv(socket_, &reply, 1, 0);
            if (received == 1) return reply == '+' || reply == '-';
            if (received == 0 || WSAGetLastError() != WSAETIMEDOUT) return false;
        }
        return false;
    }
};

} // namespace local_gpu
#endif
