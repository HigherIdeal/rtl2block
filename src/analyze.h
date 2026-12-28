#pragma once
#include <cstdint>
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
    std::vector<std::vector<std::string>> netNames;  // 모듈별 신호 이름 (검색용)
    std::vector<std::string> files;                  // 읽은 파일 (변경 감지용)
    std::vector<std::pair<std::string, size_t>> sources;  // 모듈별 원본 파일(절대 경로)과 줄. 정의가 없으면 빈 값
    uint64_t fingerprint = 0;
};

Design analyze(const AnalyzeOptions& opt);

// 파일 목록, 수정 시각, 크기를 합친 값. 소스가 바뀌었는지 확인할 때 쓴다.
uint64_t fingerprint(const AnalyzeOptions& opt, const std::vector<std::string>& files);

// JSON 문자열 이스케이프 (따옴표 포함)
std::string jsonStr(std::string_view s);
