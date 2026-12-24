// 화면 제공용 최소 HTTP 서버. 외부 접속은 받지 않는다.
#include "server.h"

#include <cstdint>
#include <cstring>
#include <thread>

#ifdef _WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
using Sock = SOCKET;
static void closeSock(Sock s) { closesocket(s); }
#else
#include <arpa/inet.h>
#include <csignal>
#include <fcntl.h>
#include <netinet/in.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <unistd.h>
using Sock = int;
static void closeSock(Sock s) { close(s); }
#define INVALID_SOCKET (-1)
#endif

static Sock listener = INVALID_SOCKET;
static int thePort = 0;

int listenLocal(int port) {
#ifdef _WIN32
    WSADATA w;
    if (WSAStartup(MAKEWORD(2, 2), &w)) return -1;
#else
    signal(SIGPIPE, SIG_IGN);
#endif
    listener = socket(AF_INET, SOCK_STREAM, 0);
    if (listener == INVALID_SOCKET) return -1;
#ifndef _WIN32
    int one = 1;
    setsockopt(listener, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
    // 브라우저를 띄우는 자식 프로세스가 소켓을 물려받지 않게 한다.
    fcntl(listener, F_SETFD, FD_CLOEXEC);
#endif
    sockaddr_in a{};
    a.sin_family = AF_INET;
    a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    a.sin_port = htons(uint16_t(port));
    if (bind(listener, reinterpret_cast<sockaddr*>(&a), sizeof a) || listen(listener, 64)) return -1;
    socklen_t n = sizeof a;
    getsockname(listener, reinterpret_cast<sockaddr*>(&a), &n);
    return thePort = ntohs(a.sin_port);
}

int boundPort() { return thePort; }

std::string urlDecode(const std::string& s) {
    std::string o;
    for (size_t i = 0; i < s.size(); i++) {
        if (s[i] == '%' && i + 2 < s.size() && isxdigit((unsigned char)s[i + 1]) &&
            isxdigit((unsigned char)s[i + 2])) {
            o += char(std::stoi(s.substr(i + 1, 2), nullptr, 16));
            i += 2;
        }
        else o += s[i] == '+' ? ' ' : s[i];
    }
    return o;
}

static void handle(Sock s, const Handler& h) {
#ifdef _WIN32
    DWORD tv = 15000;
#else
    timeval tv{15, 0};
#endif
    setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, reinterpret_cast<const char*>(&tv), sizeof tv);

    std::string in;
    char buf[16384];
    size_t head;
    while ((head = in.find("\r\n\r\n")) == in.npos) {
        auto n = recv(s, buf, sizeof buf, 0);
        if (n <= 0 || in.size() > 65536) return closeSock(s);
        in.append(buf, size_t(n));
    }
    Request r;
    size_t eol = in.find("\r\n");
    std::string line = in.substr(0, eol);
    size_t a = line.find(' '), b = line.rfind(' ');
    if (a == line.npos || b <= a) return closeSock(s);
    r.method = line.substr(0, a);
    std::string target = line.substr(a + 1, b - a - 1);
    for (size_t p = eol + 2; p < head;) {
        size_t e = in.find("\r\n", p);
        std::string l = in.substr(p, e - p);
        if (size_t c = l.find(':'); c != l.npos) {
            std::string k = l.substr(0, c);
            for (auto& ch : k) ch = char(tolower(ch));
            size_t v = l.find_first_not_of(' ', c + 1);
            r.headers[k] = v == l.npos ? "" : l.substr(v);
        }
        p = e + 2;
    }
    size_t q = target.find('?');
    r.path = target.substr(0, q);
    while (q != target.npos) {
        size_t e = target.find('&', q + 1);
        std::string kv = target.substr(q + 1, e == target.npos ? e : e - q - 1);
        size_t c = kv.find('=');
        r.query[urlDecode(kv.substr(0, c))] = c == kv.npos ? "" : urlDecode(kv.substr(c + 1));
        q = e;
    }
    size_t len = size_t(strtoull(r.headers["content-length"].c_str(), nullptr, 10));
    if (len > (1u << 20)) return closeSock(s);
    r.body = in.substr(head + 4);
    while (r.body.size() < len) {
        auto n = recv(s, buf, sizeof buf, 0);
        if (n <= 0) return closeSock(s);
        r.body.append(buf, size_t(n));
    }

    Response out;
    try { out = h(r); }
    catch (const std::exception& e) { out = {500, "text/plain; charset=utf-8", e.what()}; }
    std::string msg = "HTTP/1.1 " + std::to_string(out.status) + " X\r\nContent-Type: " + out.type +
                      "\r\nContent-Length: " + std::to_string(out.body.size()) +
                      "\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff"
                      "\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n" + out.body;
    for (size_t i = 0; i < msg.size();) {
        auto n = send(s, msg.data() + i, int(std::min<size_t>(msg.size() - i, 1 << 20)), 0);
        if (n <= 0) break;
        i += size_t(n);
    }
#ifdef _WIN32
    shutdown(s, SD_SEND);
#else
    shutdown(s, SHUT_WR);
#endif
    closeSock(s);
}

void serveForever(const Handler& h) {
    while (true) {
        Sock s = accept(listener, nullptr, nullptr);
        if (s == INVALID_SOCKET) continue;
        std::thread([s, &h] { handle(s, h); }).detach();
    }
}
