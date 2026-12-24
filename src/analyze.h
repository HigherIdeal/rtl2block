#pragma once
#include <map>
#include <string>
#include <vector>

struct AnalyzeOptions {
    std::string root;                      // 분석할 폴더
    std::vector<std::string> excludes;     // 경로에 포함되면 제외할 문자열
    std::vector<std::string> includeDirs;  // 추가 include 경로
    std::vector<std::string> defines;      // NAME 또는 NAME=VALUE
    std::vector<std::string> filelists;    // .f 파일
    std::string top;                       // 비어 있으면 자동
    bool singleUnit = false;               // 모든 파일을 한 컴파일 단위로
};

struct Design {
    bool ok = false;
    std::string error;
    std::string summary;               // 요약 JSON: tops, modules, 파일 문제
    std::vector<std::string> modules;  // 모듈별 상세 JSON (id 순서)
    std::string ffCsv;
};

Design analyze(const AnalyzeOptions& opt);

// JSON 문자열 이스케이프 (따옴표 포함)
std::string jsonStr(std::string_view s);
