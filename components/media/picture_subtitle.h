#ifndef READER_PICTURE_SUBTITLE_H
#define READER_PICTURE_SUBTITLE_H
#include <libavcodec/avcodec.h>

typedef struct PictureSubtitle PictureSubtitle;
PictureSubtitle *picture_subtitle_open(int fd, unsigned slot);
int picture_subtitle_draw(PictureSubtitle *sub, AVFrame *out, int64_t ms,
                          int video_width, int video_height, enum AVColorSpace colorspace);
#endif
