#!/bin/sh
# Linux(정적 링크)와 Windows용 실행 파일을 만들어 dist/에 zip으로 묶는다.
# slang 사본이 있으면 SLANG_DIR로 지정한다.
set -e
cd "$(dirname "$0")"
name=$(sed -n 's/^set(APP_NAME \(.*\))$/\1/p' CMakeLists.txt)
rm -rf dist
for t in linux-musl windows-gnu; do
  b=${BUILD_ROOT:-build}/b-$t
  export ZIG_TARGET=x86_64-$t
  cmake -G Ninja -S . -B "$b" -DCMAKE_TOOLCHAIN_FILE="$PWD/cmake/zig-toolchain.cmake" ${SLANG_DIR:+-DSLANG_DIR="$SLANG_DIR"} > /dev/null
  ninja -C "$b" "$name" > /dev/null
  os=${t%%-*}; exe=$name; [ "$os" = windows ] && exe=$name.exe
  d=dist/$name; rm -rf "$d"; mkdir -p "$d"
  cp "$b/$exe" README.md THIRD_PARTY.txt "$d/"
  (cd dist && python3 -c 'import shutil,sys; shutil.make_archive(sys.argv[1], "zip", ".", sys.argv[2])' "$name-$os" "$name")
done
rm -rf "dist/$name"; ls -la dist
