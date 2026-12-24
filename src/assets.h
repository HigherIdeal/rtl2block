#pragma once
#include <cstddef>
struct Asset {
    const char* url;
    const unsigned char* data;
    size_t size;
};
extern const Asset assets[];
extern const int assetCount;
