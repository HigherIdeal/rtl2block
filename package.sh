#!/bin/sh
# Linux(정적 링크)와 Windows용 실행 파일을 만들어 dist/에 묶는다. (zip, Linux는 tar.gz도)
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
  cp "$b/$exe" README.md CHANGELOG.md THIRD_PARTY.txt "$d/"
  cp -r docs "$d/"; mkdir "$d/example"; cp -r example/mini_soc "$d/example/"
  chmod 755 "$d/$exe"
  (cd dist && python3 -c 'import shutil,sys; shutil.make_archive(sys.argv[1], "zip", ".", sys.argv[2])' "$name-$os" "$name")
  # 최소 설치 Linux에는 unzip이 없을 수 있어 tar.gz도 만든다.
  [ "$os" = linux ] && tar -C dist --owner=0 --group=0 -czf "dist/$name-$os.tar.gz" "$name"
done
rm -rf "dist/$name"
(cd dist && sha256sum * > SHA256SUMS)
ls -la dist
