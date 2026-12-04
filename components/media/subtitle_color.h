#ifndef READER_SUBTITLE_COLOR_H
#define READER_SUBTITLE_COLOR_H
#include <stdbool.h>
#include <stdint.h>
typedef struct { int y, u, v, a; } Color;

static Color palette_color(uint32_t argb, bool hd) {
    int r = (argb >> 16) & 255, g = (argb >> 8) & 255, b = argb & 255;
    int y = hd ? 47*r+157*g+16*b : 66*r+129*g+25*b;
    int u = hd ? -26*r-87*g+112*b : -38*r-74*g+112*b;
    int v = hd ? 112*r-102*g-10*b : 112*r-94*g-18*b;
    return (Color){16 + ((y+128)>>8),128 + ((u+128)>>8),128 + ((v+128)>>8),(int)(argb>>24)};
}

#endif
