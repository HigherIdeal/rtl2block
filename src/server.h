#pragma once
#include <functional>
#include <map>
#include <string>

struct Request {
    std::string method, path, body;
    std::map<std::string, std::string> query, headers;  // 헤더 이름은 소문자
};
struct Response {
    int status = 200;
    std::string type = "application/json; charset=utf-8";
    std::string body;
};
using Handler = std::function<Response(const Request&)>;

// 127.0.0.1에만 바인드한다. port가 0이면 빈 포트를 고른다. 실패하면 -1.
int listenLocal(int port);
int boundPort();
void serveForever(const Handler& h);
std::string urlDecode(const std::string& s);
