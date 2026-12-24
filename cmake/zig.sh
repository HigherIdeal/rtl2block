#!/bin/sh
# zig을 일반 컴파일러처럼 쓰기 위한 래퍼. 링크(ZIG_TOOL)로 종류를 고른다.
case "$(basename "$0")" in
  zig-cc)     exec python3 -m ziglang cc  -target "$ZIG_TARGET" "$@";;
  zig-cxx)
    # mimalloc은 .c 파일을 C++로 컴파일한다. zig는 확장자로 판단하므로 언어를 명시한다.
    for a in "$@"; do case "$a" in *.c) exec python3 -m ziglang c++ -target "$ZIG_TARGET" -x c++ "$@";; esac; done
    exec python3 -m ziglang c++ -target "$ZIG_TARGET" "$@";;
  zig-ar)     exec python3 -m ziglang ar "$@";;
  zig-ranlib) exec python3 -m ziglang ranlib "$@";;
  zig-rc)     exec python3 -m ziglang rc "$@";;
esac
