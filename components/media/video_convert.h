#ifndef READER_VIDEO_CONVERT_H
#define READER_VIDEO_CONVERT_H
#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libswscale/swscale.h>
#include "picture_subtitle.h"
#include "styled_subtitle.h"

typedef struct {
    AVCodecContext *decoder, *encoder;
    AVFrame *decoded, *scaled;
    AVPacket *packet;
    struct SwsContext *scaler;
    AVStream *input, *output;
    AVFormatContext *container;
    int64_t last_pts;
    PictureSubtitle *subtitles;
    StyledSubtitle *styled;
} VideoConvert;

int video_convert_open(VideoConvert *v, AVStream *source, AVStream *destination, AVFormatContext *mp4);
int video_convert_packet(VideoConvert *v, const AVPacket *packet);
int video_convert_finish(VideoConvert *v);
#endif
