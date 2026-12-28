# rtl2block

Verilog/SystemVerilog 폴더를 고르면 계층과 top 모듈을 찾아 무한 캔버스에 블록 다이어그램으로 보여 줍니다.

![예제 설계의 첫 화면](docs/images/main.png)

- 파일 하나로 실행합니다. 설치, 패키지, 인터넷 연결이 필요 없습니다.
- `+`로 한 단계씩 펼치고, 확대하면 FF 수와 포트 이름이 나타납니다.
- FSM, FIFO, 메모리와 AXI, APB 같은 버스를 알아봅니다.
- 필요 없는 인터페이스와 포트는 체크박스로 숨깁니다.
- 블록을 두 번 누르면 소스가 gvim, vim, vi로 열립니다.
- FF 리포트, FF 히트맵, 클럭과 리셋 도메인, CDC 후보, 상태 전이도, SVG/PDF 저장을 지원합니다.

## 실행

[Releases](https://github.com/HigherIdeal/rtl2block/releases/latest)에서 받아 압축을 풉니다.

**Linux** (RHEL 8 이상, x86_64)

    tar xzf rtl2block-linux.tar.gz
    cd rtl2block
    ./rtl2block example/mini_soc      # 예제 열기
    ./rtl2block /path/to/rtl          # 내 설계 열기
    ./rtl2block                       # 화면에서 폴더 고르기

**Windows** (10 이상, x64): `rtl2block-windows.zip`을 풀고 `rtl2block.exe`를 두 번 누릅니다.

화면은 PC에 이미 있는 브라우저(Chrome, Edge, Firefox)에 뜹니다. 분석은 모두 PC 안에서 하며 설계를 밖으로 보내지 않습니다.

## 문서

- [사용 설명서](docs/USER_GUIDE.md): 조작, 화면 읽는 법, 명령줄 옵션, 문제 해결
- [개발 문서](docs/DEVELOPMENT.md): 구조, 빌드, 시험
- [변경 내역](CHANGELOG.md)
- [사용한 오픈소스](THIRD_PARTY.txt)
