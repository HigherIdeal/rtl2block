#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <mutex>
#include <random>
#include <sstream>
#include <thread>
#include <tuple>

#include "analyze.h"
#include "assets.h"
#include "server.h"

#ifdef _WIN32
#include <windows.h>
#include <shellapi.h>
#else
#include <fcntl.h>
#include <spawn.h>
#include <sys/wait.h>
#include <unistd.h>
#endif

namespace fs = std::filesystem;

static const char* usage =
    APP_NAME " - Verilog/SystemVerilog 계층 블록 다이어그램 뷰어\n\n"
    "사용법: " APP_NAME " [폴더] [옵션]\n"
    "  폴더              분석할 폴더. 생략하면 화면에서 고릅니다.\n"
    "  -f 파일           filelist(.f). 지정하면 이 목록의 파일만 읽습니다.\n"
    "  -I 경로           include 경로 추가\n"
    "  -D 이름[=값]      define 추가\n"
    "  --top 이름        top 모듈 지정 (기본: 자동)\n"
    "  --exclude 문자열  경로에 이 문자열이 있는 파일 제외 (여러 번 가능)\n"
    "  --single-unit     모든 파일을 한 컴파일 단위로 처리\n"
    "  --port 번호       화면 포트 (기본: 자동)\n"
    "  --browser 이름    화면을 띄울 브라우저 (예: firefox, /opt/chrome/chrome)\n"
    "  --no-browser      브라우저를 열지 않고 주소만 표시\n"
    "  --report 파일     화면 없이 FF 리포트를 CSV로 저장하고 종료\n";

static std::mutex lock;       // 아래 두 값 보호
static Design design;
static AnalyzeOptions current;
static std::mutex analyzing;  // 분석은 한 번에 하나만

static std::string randomToken() {
    std::random_device rd;
    std::string t;
    for (int i = 0; i < 4; i++) {
        char b[9];
        snprintf(b, sizeof b, "%08x", unsigned(rd()));
        t += b;
    }
    return t;
}

#ifndef _WIN32
// PATH와 흔한 설치 위치에서 실행 파일을 찾는다.
static std::string findProgram(const std::string& name) {
    if (name.find('/') != name.npos) return access(name.c_str(), X_OK) ? "" : name;
    const char* env = getenv("PATH");
    std::istringstream dirs(std::string(env ? env : "") +
                            ":/usr/bin:/usr/local/bin:/opt/google/chrome:/opt/microsoft/msedge:/usr/lib64/firefox:/snap/bin");
    for (std::string d; std::getline(dirs, d, ':');) {
        std::error_code ec;
        fs::path p = fs::path(d) / name;
        if (!d.empty() && fs::is_regular_file(p, ec) && !access(p.c_str(), X_OK)) return p.string();
    }
    return "";
}

// 띄우는 데 성공하면 true. 곧바로 오류로 끝나면 false를 돌려 다음 후보를 쓰게 한다.
static bool launch(const std::string& path, std::vector<std::string> args, int waitMs = 3000) {
    // EDA 툴 환경의 라이브러리 경로가 시스템 브라우저를 깨뜨리는 일이 흔해서 빼고 넘긴다.
    std::vector<char*> env, argv{const_cast<char*>(path.c_str())};
    for (char** e = environ; *e; e++)
        if (strncmp(*e, "LD_LIBRARY_PATH=", 16) && strncmp(*e, "LD_PRELOAD=", 11)) env.push_back(*e);
    env.push_back(nullptr);
    for (auto& a : args) argv.push_back(a.data());
    argv.push_back(nullptr);

    posix_spawn_file_actions_t io;
    posix_spawn_file_actions_init(&io);
    for (int fd : {0, 1, 2}) posix_spawn_file_actions_addopen(&io, fd, "/dev/null", O_RDWR, 0);
    posix_spawnattr_t attr;
    posix_spawnattr_init(&attr);
    posix_spawnattr_setflags(&attr, POSIX_SPAWN_SETSID);  // Ctrl+C가 브라우저까지 끄지 않게 한다
    pid_t pid = 0;
    int failed = posix_spawn(&pid, path.c_str(), &io, &attr, argv.data(), env.data());
    posix_spawn_file_actions_destroy(&io);
    posix_spawnattr_destroy(&attr);
    if (failed) return false;
    for (int t = 0; t < waitMs; t += 100) {
        int st = 0;
        if (waitpid(pid, &st, WNOHANG) == pid) return WIFEXITED(st) && WEXITSTATUS(st) == 0;
        std::this_thread::sleep_for(std::chrono::milliseconds(100));
    }
    std::thread([pid] { waitpid(pid, nullptr, 0); }).detach();
    return true;
}
#endif

static void openBrowser(const std::string& url, const std::string& wanted) {
#ifdef _WIN32
    if (wanted.empty()) ShellExecuteA(nullptr, "open", url.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
    else ShellExecuteA(nullptr, "open", wanted.c_str(), url.c_str(), nullptr, SW_SHOWNORMAL);
#else
    if (!getenv("DISPLAY") && !getenv("WAYLAND_DISPLAY")) {
        fprintf(stderr, "그래픽 화면을 찾지 못했습니다(DISPLAY 없음). 데스크톱의 터미널에서 실행하세요.\n");
        return;
    }
    auto open = [&](const std::string& name) {
        auto p = findProgram(name);
        if (p.empty()) return false;
        // Chrome 계열은 주소창 없는 창으로, Firefox는 새 창으로 띄운다.
        if (name.find("chrom") != name.npos || name.find("edge") != name.npos) return launch(p, {"--app=" + url});
        if (name.find("firefox") != name.npos) return launch(p, {"--new-window", url});
        return launch(p, {url});
    };
    if (!wanted.empty()) {
        if (!open(wanted)) fprintf(stderr, "브라우저를 띄우지 못했습니다: %s\n", wanted.c_str());
        return;
    }
    for (auto name : {"google-chrome", "google-chrome-stable", "chromium-browser", "chromium", "microsoft-edge",
                      "microsoft-edge-stable", "firefox", "firefox-esr", "xdg-open"})
        if (open(name)) return;
    fprintf(stderr, "브라우저를 띄우지 못했습니다. 위의 화면 주소를 브라우저에 붙여 넣으세요.\n");
#endif
}

// 소스를 vi 계열 편집기로 연다. 연 프로그램 이름을 돌려주고, 못 열면 빈 문자열.
// editor는 gvim, vim, vi 중 하나이거나, 비어 있으면 있는 것을 순서대로 쓴다.
static std::string openEditor(const std::string& editor, const std::string& file, size_t line) {
    std::vector<std::string> names = editor.empty() ? std::vector<std::string>{"gvim", "vim", "vi"}
                                                    : std::vector<std::string>{editor};
    const std::string at = "+" + std::to_string(line ? line : 1);
#ifdef _WIN32
    auto find = [](const std::string& name) -> std::string {
        char buf[MAX_PATH];
        if (SearchPathA(nullptr, name.c_str(), ".exe", MAX_PATH, buf, nullptr)) return buf;
        for (auto var : {"ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"}) {
            const char* base = getenv(var);
            if (!base) continue;
            std::error_code ec;
            for (auto dir : {fs::path(base) / "Vim", fs::path(base) / "Programs" / "Vim"})
                for (auto it = fs::directory_iterator(dir, ec); !ec && it != fs::directory_iterator(); it.increment(ec))
                    if (auto p = it->path() / (name + ".exe"); fs::exists(p, ec)) return p.string();
            if (auto p = fs::path(base) / "Git" / "usr" / "bin" / (name + ".exe"); fs::exists(p, ec)) return p.string();
        }
        return "";
    };
    auto run = [](const std::string& exe, const std::string& args) {
        return reinterpret_cast<INT_PTR>(ShellExecuteA(nullptr, "open", exe.c_str(), args.c_str(), nullptr, SW_SHOWNORMAL)) > 32;
    };
    const std::string quoted = "\"" + file + "\"";
    for (auto& name : names) {
        auto exe = find(name);
        // gvim은 창 하나에 탭으로 모은다.
        std::string remote = name == "gvim" ? "--servername RTL2BLOCK --remote-tab-silent " : "";
        if (!exe.empty() && run(exe, remote + at + " " + quoted)) return name;
    }
    if (editor.empty() && run("notepad.exe", quoted)) return "Notepad";
#else
    if (!getenv("DISPLAY") && !getenv("WAYLAND_DISPLAY")) return "";
    // 터미널마다 실행할 명령을 넘기는 방법이 다르다.
    static const std::pair<const char*, const char*> terminals[] = {
        {"gnome-terminal", "--"}, {"ptyxis", "--"}, {"konsole", "-e"}, {"xfce4-terminal", "-x"},
        {"mate-terminal", "-x"},  {"xterm", "-e"},  {"x-terminal-emulator", "-e"}};
    for (auto& name : names) {
        auto exe = findProgram(name);
        if (exe.empty()) continue;
        if (name == "gvim") {
            // 창 하나에 탭으로 모은다. 이 기능이 없는 gvim이면 새 창으로 연다.
            if (launch(exe, {"--servername", "RTL2BLOCK", "--remote-tab-silent", at, file}, 1000) ||
                launch(exe, {at, file}, 1000))
                return name;
            continue;
        }
        for (auto& [term, flag] : terminals)
            if (auto t = findProgram(term); !t.empty() && launch(t, {flag, exe, at, file}, 1000)) return name;
    }
#endif
    return "";
}

static std::string u8(const fs::path& p) {
    auto s = p.generic_u8string();
    return {reinterpret_cast<const char*>(s.data()), s.size()};
}

static std::vector<std::string> lines(const std::string& s) {
    std::vector<std::string> v;
    std::istringstream in(s);
    for (std::string l; std::getline(in, l);) {
        while (!l.empty() && isspace((unsigned char)l.back())) l.pop_back();
        size_t a = l.find_first_not_of(" \t");
        if (a != l.npos) v.push_back(l.substr(a));
    }
    return v;
}

static Response error(int status, const std::string& msg) {
    return {status, "application/json; charset=utf-8", "{\"error\":" + jsonStr(msg) + "}"};
}

static Response browse(std::string path) {
    std::error_code ec;
#ifdef _WIN32
    if (path == "/") {  // 드라이브 목록
        std::string o = "{\"path\":\"/\",\"parent\":null,\"rtl\":0,\"dirs\":[";
        DWORD mask = GetLogicalDrives();
        bool first = true;
        for (int i = 0; i < 26; i++)
            if (mask >> i & 1) {
                o += std::string(first ? "" : ",") + "\"" + char('A' + i) + ":/\"";
                first = false;
            }
        return {200, "application/json; charset=utf-8", o + "]}"};
    }
    const char* home = getenv("USERPROFILE");
#else
    const char* home = getenv("HOME");
#endif
    if (path.empty()) path = home ? home : ".";
    fs::path p = fs::weakly_canonical(fs::path(path), ec);
    if (!fs::is_directory(p, ec)) return error(404, "Not a folder: " + path);
    std::vector<std::string> dirs;
    int rtl = 0;
    for (auto it = fs::directory_iterator(p, fs::directory_options::skip_permission_denied, ec);
         !ec && it != fs::directory_iterator(); it.increment(ec)) {
        std::error_code e2;
        auto n = u8(it->path().filename());
        if (it->is_directory(e2)) {
            if (n[0] != '.') dirs.push_back(n);
        }
        else if (auto e = it->path().extension(); e == ".v" || e == ".sv") rtl++;
    }
    std::sort(dirs.begin(), dirs.end());
    std::string parent = p.has_relative_path() ? jsonStr(u8(p.parent_path())) : "null";
#ifdef _WIN32
    if (!p.has_relative_path()) parent = "\"/\"";
#endif
    std::string o = "{\"path\":" + jsonStr(u8(p)) + ",\"parent\":" + parent +
                    ",\"rtl\":" + std::to_string(rtl) + ",\"dirs\":[";
    for (size_t i = 0; i < dirs.size(); i++) o += (i ? "," : "") + jsonStr(dirs[i]);
    return {200, "application/json; charset=utf-8", o + "]}"};
}

static std::string optionsJson(const AnalyzeOptions& o) {
    auto arr = [](const std::vector<std::string>& v) {
        std::string s = "[";
        for (size_t i = 0; i < v.size(); i++) s += (i ? "," : "") + jsonStr(v[i]);
        return s + "]";
    };
    return "{\"root\":" + jsonStr(o.root) + ",\"excludes\":" + arr(o.excludes) + ",\"incs\":" +
           arr(o.includeDirs) + ",\"defines\":" + arr(o.defines) + ",\"filelists\":" + arr(o.filelists) +
           ",\"top\":" + jsonStr(o.top) + ",\"single\":" + (o.singleUnit ? "true" : "false") + "}";
}

// 옵션과 저장한 뷰를 사용자 설정 폴더에 보관한다. 포트가 매번 바뀌어 브라우저 저장소는 쓸 수 없다.
static Response store(const Request& r) {
    auto it = r.query.find("key");
    if (it == r.query.end()) return error(400, "Missing key");
    uint64_t h = 14695981039346656037ull;  // 실행 환경이 달라도 같은 파일 이름이 나오도록 FNV-1a를 쓴다
    for (unsigned char c : it->second) h = (h ^ c) * 1099511628211ull;
#ifdef _WIN32
    const char* base = getenv("APPDATA");
    fs::path dir = fs::path(base ? base : ".") / APP_NAME;
#else
    const char *x = getenv("XDG_CONFIG_HOME"), *home = getenv("HOME");
    fs::path dir = (x && *x ? fs::path(x) : fs::path(home ? home : ".") / ".config") / APP_NAME;
#endif
    char name[32];
    snprintf(name, sizeof name, "%016llx.json", static_cast<unsigned long long>(h));
    static std::mutex m;
    std::lock_guard g(m);
    if (r.method == "POST") {
        std::error_code ec;
        fs::create_directories(dir, ec);
        auto tmp = dir / (std::string(name) + ".tmp");
        std::ofstream f(tmp, std::ios::binary);
        f << r.body;
        f.close();
        if (f) fs::rename(tmp, dir / name, ec);
        if (!f || ec) return error(500, "Could not save settings: " + u8(dir));
        return {200, "application/json; charset=utf-8", "{}"};
    }
    std::ifstream f(dir / name, std::ios::binary);
    std::stringstream s;
    s << f.rdbuf();
    return {200, "application/json; charset=utf-8", s.str().empty() ? "null" : s.str()};
}

static Response api(const Request& r) {
    if (r.path == "/api/browse") {
        auto it = r.query.find("path");
        return browse(it == r.query.end() ? "" : it->second);
    }
    if (r.path == "/api/state") {
        std::lock_guard g(lock);
        return {200, "application/json; charset=utf-8",
                "{\"app\":\"" APP_NAME "\",\"options\":" + optionsJson(current) + ",\"design\":" + (design.ok ? design.summary : "null") +
                    ",\"error\":" + jsonStr(design.error) + "}"};
    }
    if (r.path == "/api/open" && r.method == "POST") {
        AnalyzeOptions o;
        std::istringstream in(r.body);  // key=value&... (application/x-www-form-urlencoded)
        std::map<std::string, std::string> f;
        for (std::string kv; std::getline(in, kv, '&');) {
            size_t c = kv.find('=');
            if (c != kv.npos) f[urlDecode(kv.substr(0, c))] = urlDecode(kv.substr(c + 1));
        }
        o.root = f["root"];
        o.excludes = lines(f["excludes"]);
        o.includeDirs = lines(f["incs"]);
        o.defines = lines(f["defines"]);
        o.filelists = lines(f["filelists"]);
        o.top = f["top"];
        o.singleUnit = f["single"] == "1";
        std::lock_guard a(analyzing);
        Design d = analyze(o);
        if (!d.ok) return error(400, d.error);
        std::lock_guard g(lock);
        design = std::move(d);
        current = o;
        return {200, "application/json; charset=utf-8", design.summary};
    }
    if (r.path == "/api/module") {
        std::lock_guard g(lock);
        auto it = r.query.find("id");
        size_t id = it == r.query.end() ? size_t(-1) : size_t(strtoull(it->second.c_str(), nullptr, 10));
        if (id >= design.modules.size()) return error(404, "No such module");
        return {200, "application/json; charset=utf-8", design.modules[id]};
    }
    if (r.path == "/api/edit" && r.method == "POST") {  // 파일 이름이 아니라 모듈 번호만 받는다
        auto id = r.query.find("id"), ed = r.query.find("editor");
        std::string editor = ed == r.query.end() ? "" : ed->second;
        if (!editor.empty() && editor != "gvim" && editor != "vim" && editor != "vi") return error(400, "Unknown editor");
        std::pair<std::string, size_t> at;
        {
            std::lock_guard g(lock);
            size_t n = id == r.query.end() ? size_t(-1) : size_t(strtoull(id->second.c_str(), nullptr, 10));
            if (n < design.sources.size()) at = design.sources[n];
        }
        std::error_code ec;
        if (at.first.empty() || !fs::exists(fs::path(at.first), ec)) return error(404, "Source file not found");
        auto used = openEditor(editor, at.first, at.second);
        if (used.empty())
#ifdef _WIN32
            return error(500, "Could not find " + editor + ". Install Vim or add it to PATH");
#else
            return error(500, "Could not start " + (editor.empty() ? "gvim, vim or vi" : editor) + (editor == "gvim" ? "" : " (vim and vi also need a terminal such as gnome-terminal or xterm)"));
#endif
        return {200, "application/json; charset=utf-8", "{\"editor\":" + jsonStr(used) + "}"};
    }
    if (r.path == "/api/signals") {  // 신호 이름 검색: [[모듈 id, net 번호, 이름], ...]
        auto it = r.query.find("q");
        std::string q = it == r.query.end() ? "" : it->second;
        auto low = [](std::string s) { for (auto& c : s) c = char(tolower((unsigned char)c)); return s; };
        q = low(q);
        std::vector<std::tuple<int, size_t, size_t, std::string>> hits;  // 점수가 낮을수록 먼저
        std::lock_guard g(lock);
        for (size_t m = 0; !q.empty() && m < design.netNames.size(); m++)
            for (size_t n = 0; n < design.netNames[m].size(); n++) {
                auto s = low(design.netNames[m][n]);
                size_t at = s.find(q);
                if (at != s.npos) hits.push_back({s == q ? 0 : at == 0 ? 1 : 2, m, n, design.netNames[m][n]});
            }
        size_t keep = std::min<size_t>(hits.size(), 100);
        std::partial_sort(hits.begin(), hits.begin() + long(keep), hits.end());
        std::string o = "[";
        for (size_t i = 0; i < keep; i++) {
            auto& [s, m, n, name] = hits[i];
            o += std::string(i ? "," : "") + "[" + std::to_string(m) + "," + std::to_string(n) + "," + jsonStr(name) + "]";
        }
        return {200, "application/json; charset=utf-8", o + "]"};
    }
    if (r.path == "/api/changed") {
        AnalyzeOptions o;
        std::vector<std::string> files;
        uint64_t old;
        {
            std::lock_guard g(lock);
            if (!design.ok) return {200, "application/json; charset=utf-8", "{\"changed\":false,\"ms\":0}"};
            o = current; files = design.files; old = design.fingerprint;
        }
        auto t = std::chrono::steady_clock::now();
        bool ch = fingerprint(o, files) != old;
        auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - t).count();
        return {200, "application/json; charset=utf-8",
                std::string("{\"changed\":") + (ch ? "true" : "false") + ",\"ms\":" + std::to_string(ms) + "}"};
    }
    if (r.path == "/api/store") return store(r);
    if (r.path == "/api/ff.csv") {
        std::lock_guard g(lock);
        return {200, "text/csv; charset=utf-8", "\xEF\xBB\xBF" + design.ffCsv};
    }
    return error(404, "not found");
}

int main(int argc, char** argv) {
#ifdef _WIN32
    SetConsoleOutputCP(CP_UTF8);
#endif
    int port = 0;
    bool browser = true;
    std::string report, wanted;
    for (int i = 1; i < argc; i++) {
        std::string a = argv[i];
        auto next = [&]() -> std::string {
            if (i + 1 >= argc) {
                fprintf(stderr, "%s 뒤에 값이 필요합니다.\n", a.c_str());
                exit(2);
            }
            return argv[++i];
        };
        if (a == "-h" || a == "--help") { fputs(usage, stdout); return 0; }
        else if (a == "--version") { puts(APP_NAME " " APP_VERSION); return 0; }
        else if (a == "-f") current.filelists.push_back(next());
        else if (a == "-I") current.includeDirs.push_back(next());
        else if (a == "-D") current.defines.push_back(next());
        else if (a == "--top") current.top = next();
        else if (a == "--exclude") current.excludes.push_back(next());
        else if (a == "--single-unit") current.singleUnit = true;
        else if (a == "--port") port = atoi(next().c_str());
        else if (a == "--browser") wanted = next();
        else if (a == "--no-browser") browser = false;
        else if (a == "--report") report = next();
        else if (!a.empty() && a[0] == '-') {
            fprintf(stderr, "모르는 옵션: %s\n\n%s", a.c_str(), usage);
            return 2;
        }
        else current.root = a;
    }
    if (current.root.empty() && !current.filelists.empty()) current.root = ".";
    if (!current.root.empty()) {
        std::error_code ec;
        if (auto p = fs::weakly_canonical(fs::path(current.root), ec); !ec) current.root = u8(p);
        printf("분석 중: %s\n", current.root.c_str());
        fflush(stdout);
        design = analyze(current);
        if (!design.ok) fprintf(stderr, "%s\n", design.error.c_str());
    }
    if (!report.empty()) {
        if (!design.ok) return 1;
        std::ofstream f(fs::path(report), std::ios::binary);
        f << "\xEF\xBB\xBF" << design.ffCsv;
        f.close();
        if (!f) { fprintf(stderr, "저장하지 못했습니다: %s\n", report.c_str()); return 1; }
        printf("저장했습니다: %s\n", report.c_str());
        return 0;
    }

    if (listenLocal(port) < 0) {
        fprintf(stderr, "포트를 열지 못했습니다. --port 로 다른 번호를 지정해 보세요.\n");
        return 1;
    }
    // 같은 서버를 쓰는 다른 사용자가 소스를 볼 수 없도록 토큰을 요구한다.
    const std::string token = randomToken();
    const std::string host = "127.0.0.1:" + std::to_string(boundPort());
    const std::string url = "http://" + host + "/#" + token;
    printf("\n화면 주소: %s\n종료하려면 이 창에서 Ctrl+C 를 누르세요.\n", url.c_str());
    fflush(stdout);
    // 띄우는 동안에도 화면 요청에 답해야 하므로 따로 돌린다.
    if (browser) std::thread(openBrowser, url, wanted).detach();

    Handler h = [&](const Request& r) -> Response {
        auto hh = r.headers.find("host");
        if (hh == r.headers.end() || hh->second != host) return error(403, "forbidden");
        if (r.path.rfind("/api/", 0) == 0) {
            auto t = r.headers.find("x-token");
            if (t == r.headers.end() || t->second != token) return error(403, "The token in the address is not valid");
            return api(r);
        }
        for (int i = 0; i < assetCount; i++)
            if (r.path == assets[i].url) {
                std::string type = r.path == "/" ? "text/html; charset=utf-8"
                                   : r.path.ends_with(".css") ? "text/css; charset=utf-8"
                                                              : "text/javascript; charset=utf-8";
                return {200, type, {reinterpret_cast<const char*>(assets[i].data), assets[i].size}};
            }
        return error(404, "not found");
    };
    serveForever(h);
}
