cmake_minimum_required(VERSION 3.24)
# 이름은 아직 임시다. 바꾸려면 아래 APP_NAME 한 줄만 고친다.
set(APP_NAME rtlcanvas)
project(${APP_NAME} VERSION 0.1.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_SCAN_FOR_MODULES OFF)
if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release)
endif()

# slang (MIT): 로컬 사본이 있으면 -DSLANG_DIR=... 로 지정, 없으면 내려받는다.
set(SLANG_DIR "" CACHE PATH "slang v12.3 source tree")
set(SLANG_INCLUDE_TOOLS OFF CACHE BOOL "" FORCE)
set(SLANG_INCLUDE_TESTS OFF CACHE BOOL "" FORCE)
set(SLANG_INCLUDE_INSTALL OFF CACHE BOOL "" FORCE)
if(SLANG_DIR)
  add_subdirectory(${SLANG_DIR} slang EXCLUDE_FROM_ALL)
else()
  include(FetchContent)
  FetchContent_Declare(slang GIT_REPOSITORY https://github.com/MikePopoloski/slang.git
                       GIT_TAG v12.3 GIT_SHALLOW ON)
  FetchContent_MakeAvailable(slang)
endif()

# ui/ 와 third_party/elkjs 를 실행 파일 안에 넣는다.
set(ASSETS
  "/=${CMAKE_SOURCE_DIR}/ui/index.html"
  "/app.js=${CMAKE_SOURCE_DIR}/ui/app.js"
  "/style.css=${CMAKE_SOURCE_DIR}/ui/style.css"
  "/elk-api.js=${CMAKE_SOURCE_DIR}/third_party/elkjs/elk-api.js"
  "/elk-worker.js=${CMAKE_SOURCE_DIR}/third_party/elkjs/elk-worker.min.js")
set(ASSET_FILES)
foreach(a ${ASSETS})
  string(REGEX REPLACE "^[^=]*=" "" f "${a}")
  list(APPEND ASSET_FILES ${f})
endforeach()
add_custom_command(
  OUTPUT ${CMAKE_BINARY_DIR}/assets.cpp
  COMMAND ${CMAKE_COMMAND} "-DOUT=${CMAKE_BINARY_DIR}/assets.cpp" "-DASSETS=${ASSETS}"
          -P ${CMAKE_SOURCE_DIR}/cmake/embed.cmake
  DEPENDS ${ASSET_FILES} cmake/embed.cmake VERBATIM)

add_executable(${APP_NAME} src/main.cpp src/analyze.cpp src/server.cpp ${CMAKE_BINARY_DIR}/assets.cpp)
target_include_directories(${APP_NAME} PRIVATE src)
target_compile_definitions(${APP_NAME} PRIVATE APP_NAME="${APP_NAME}" APP_VERSION="${PROJECT_VERSION}")
target_link_libraries(${APP_NAME} PRIVATE slang::slang)
if(WIN32)
  # 한글 경로를 위해 UTF-8 코드 페이지 매니페스트를 넣는다.
  target_sources(${APP_NAME} PRIVATE src/app.rc)
  target_link_libraries(${APP_NAME} PRIVATE ws2_32 shell32)
else()
  target_link_options(${APP_NAME} PRIVATE -static)
endif()
target_link_options(${APP_NAME} PRIVATE -s)
