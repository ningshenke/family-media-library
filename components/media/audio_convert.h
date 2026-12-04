#ifndef READER_AUDIO_CONVERT_H
#define READER_AUDIO_CONVERT_H

#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libswresample/swresample.h>
#include <stdbool.h>

typedef struct {
    AVCodecContext *decoder, *encoder;
    SwrContext *mixer;
    AVChannelLayout input_layout;
    enum AVSampleFormat input_format;
    AVStream *input, *output;
    AVFormatContext *container;
    AVFrame *decoded, *mixed, *block;
    AVPacket *packet;
    int filled;
    int64_t next_pts;
    bool has_samples;
} AudioConvert;

int audio_convert_open(AudioConvert *audio, AVStream *source, AVStream *destination, AVFormatContext *mp4);
int audio_convert_packet(AudioConvert *audio, const AVPacket *input);
int audio_convert_finish(AudioConvert *audio);

#endif
