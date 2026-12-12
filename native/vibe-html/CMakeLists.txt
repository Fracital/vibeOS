# vibe-html: the vibeNative HTML/CSS engine (docs/VIBENATIVE_ROADMAP.md, phase N1).
#
# Targets:
#   vibe_html          static library: engine, DOM ops, software raster backend
#   vibe-html-render   headless renderer (tools/render.c): HTML file -> PNG
#
# Build:
#   cmake -S native/vibe-html -B ~/.cache/vibenative-build/html/build -G Ninja -DCMAKE_BUILD_TYPE=Release
#   cmake --build ~/.cache/vibenative-build/html/build
#
# VIBE_HTML_GL=ON adds the GL backend (needs a GL 4.5 / GLES3 loader header named gl.h); the
# default build has no GL and no window system dependency.
cmake_minimum_required(VERSION 3.16)
project(vibe_html C)

option(VIBE_HTML_GL "Build the GL backend next to the software rasterizer" OFF)

set(CMAKE_C_STANDARD 11)
set(CMAKE_C_STANDARD_REQUIRED ON)
if (NOT CMAKE_BUILD_TYPE)
    set(CMAKE_BUILD_TYPE Release)
endif ()

# FreeType: only the outline font formats the pages use; no zlib, PNG or HarfBuzz.
set(FT_DISABLE_ZLIB TRUE CACHE BOOL "" FORCE)
set(FT_DISABLE_BZIP2 TRUE CACHE BOOL "" FORCE)
set(FT_DISABLE_PNG TRUE CACHE BOOL "" FORCE)
set(FT_DISABLE_HARFBUZZ TRUE CACHE BOOL "" FORCE)
# WOFF2 web fonts (the desktop's Open Sans and Noto Sans packs) need a Brotli decoder: the
# system libbrotlidec when there is one, else WOFF2 faces fail to load and text falls back.
find_package(PkgConfig QUIET)
if (PKG_CONFIG_FOUND)
    pkg_check_modules(VH_BROTLIDEC QUIET libbrotlidec)
endif ()
if (VH_BROTLIDEC_FOUND)
    set(FT_DISABLE_BROTLI FALSE CACHE BOOL "" FORCE)
    set(FT_REQUIRE_BROTLI TRUE CACHE BOOL "" FORCE)
else ()
    set(FT_DISABLE_BROTLI TRUE CACHE BOOL "" FORCE)
endif ()
set(SKIP_INSTALL_ALL TRUE CACHE BOOL "" FORCE)
add_subdirectory(third_party/freetype EXCLUDE_FROM_ALL)
add_subdirectory(third_party/lexbor EXCLUDE_FROM_ALL)

file(GLOB VH_ENGINE_SOURCES CONFIGURE_DEPENDS src/engine/*.c)
list(REMOVE_ITEM VH_ENGINE_SOURCES
    ${CMAKE_CURRENT_SOURCE_DIR}/src/engine/gl_backend.c
    ${CMAKE_CURRENT_SOURCE_DIR}/src/engine/vh_tex_gl.c)

add_library(vibe_html STATIC
    ${VH_ENGINE_SOURCES}
    src/core/html_dom_core.c
    src/core/html_ui.c
    src/core/vibe_html.c
    src/core/vh_node.c
    src/core/vh_canvas_text.c
    src/third_party_impl.c)
target_include_directories(vibe_html
    PUBLIC include
    PRIVATE src/engine src/core
        third_party/stb third_party/nanosvg third_party/simplewebp)
find_package(Threads REQUIRED)
target_link_libraries(vibe_html PUBLIC lexbor freetype Threads::Threads m)
target_compile_options(vibe_html PRIVATE -Wall -Wno-unused-function -Wno-missing-braces)
if (VIBE_HTML_GL)
    target_sources(vibe_html PRIVATE src/engine/gl_backend.c src/engine/vh_tex_gl.c)
    target_compile_definitions(vibe_html PUBLIC VIBE_HTML_GL=1)
endif ()

add_executable(vibe-html-render tools/render.c)
target_include_directories(vibe-html-render PRIVATE src/engine src/core)
target_link_libraries(vibe-html-render PRIVATE vibe_html)
