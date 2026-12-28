# 개발 문서

## 구조

| 위치 | 내용 |
|---|---|
| `src/analyze.cpp` | slang으로 RTL을 읽어 계층, 연결, FF, 도메인, FSM을 추출 |
| `src/main.cpp` | 명령줄, 화면용 API, 브라우저 실행 |
| `src/server.cpp` | 127.0.0.1 전용 HTTP 서버 |
| `ui/` | 화면. 라이브러리 없는 JavaScript와 Canvas 2D |
| `third_party/elkjs/` | 자동 배치 |
| `example/mini_soc/` | 예제 설계 (AXI4-Lite, APB, async FIFO, CDC, DRAM/SRAM 블랙박스) |

화면 파일은 빌드할 때 실행 파일 안에 들어갑니다. 주소에 붙는 토큰이 없으면 API가 응답하지 않습니다.

`ui/`는 RHEL 8의 오래된 Firefox에서도 돌아야 합니다. `?.`, `??`, `||=` 문법을 쓰지 않습니다. `tests/run.sh`가 확인합니다.

## 빌드

CMake, Ninja, Python 패키지 `ziglang`이 필요합니다. Linux에서 두 OS용을 모두 만들어 `dist/`에 묶습니다.

    pip install ziglang==0.17.1
    ./package.sh

slang은 빌드할 때 내려받습니다. 사본이 있으면 `SLANG_DIR`로 지정합니다. 버전은 `CMakeLists.txt`와 `src/app.manifest`에 있습니다.

## 시험

    tests/run.sh <실행 파일>      # 분석 결과와 버스 인식 (Python 3, 일부는 Node)
    tests/mini_soc.sh             # 예제 설계 시뮬레이션 (Verilator 5)

## 릴리즈

1. `CMakeLists.txt`와 `src/app.manifest`의 버전을 올리고 `CHANGELOG.md`에 같은 버전의 항목을 씁니다.
2. GitHub의 Actions에서 Release를 골라 Run workflow를 누릅니다. 빌드와 시험을 거쳐 태그와 릴리즈가 만들어집니다.
