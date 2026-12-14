/* Decode one bounded RGB frame from the inherited input. No paths or URLs.
   Bytes 0..4 are little endian width, height and clockwise quarter turns. */
#define _GNU_SOURCE
#define _FILE_OFFSET_BITS 64
#include "reader_limits.h"
#include "matroska_input.h"
#include <libavcodec/avcodec.h>
#include <libavutil/display.h>
#include <libavutil/imgutils.h>
#include <libswscale/swscale.h>
#include <string.h>
#include <stdlib.h>

static int emit_frame(AVStream *stream, AVFrame *frame) {
    AVRational sar = frame->sample_aspect_ratio;
    if (sar.num<=0 || sar.den<=0) sar = stream->sample_aspect_ratio;
    double ratio = (double)frame->width / frame->height;
    if (sar.num>0 && sar.den>0) ratio *= av_q2d(sar);
    if (!(ratio >= 0.025 && ratio <= 40)) return 2;
    int w = ratio > 1 ? 480 : (int)(480*ratio+.5);
    int h = ratio > 1 ? (int)(480/ratio+.5) : 480;
    size_t size = 0;
    const uint8_t *data = av_stream_get_side_data(stream,AV_PKT_DATA_DISPLAYMATRIX,&size);
    int turns = 0;
    if (data && size >= 9*sizeof(int32_t)) {
        double angle = -av_display_rotation_get((const int32_t *)data);
        if (angle >= -180 && angle <= 180) turns = (int)((angle+405)/90)%4;
    }
    uint8_t *rgb[4] = {0};
    int stride[4] = {0};
    if (av_image_alloc(rgb,stride,w,h,AV_PIX_FMT_RGB24,32)<0) return 4;
    struct SwsContext *scale = sws_getContext(frame->width,frame->height,frame->format,
        w,h,AV_PIX_FMT_RGB24,SWS_BILINEAR,NULL,NULL,NULL);
    if (!scale || sws_scale(scale,(const uint8_t *const *)frame->data,frame->linesize,
            0,frame->height,rgb,stride) != h) return 2;
    uint8_t header[] = {w & 255,w>>8,h & 255,h>>8,turns};
    if (write(STDOUT_FILENO,header,5)!=5) return 4;
    for (int y=0; y<h; ++y)
        if (write(STDOUT_FILENO,rgb[0]+y*stride[0],w*3)!=w*3) return 4;
    return 0;
}

int poster_frame(const char *value, const char *format) {
    char *end;
    unsigned long percent = strtoul(value,&end,10);
    if (!*value || *end || percent>99 || (strcmp(format,"mov") && strcmp(format,"matroska"))) return 2;
    if (!confine(768ULL*1024*1024,6,1024*1024)) return 5;
    av_log_set_level(AV_LOG_QUIET);
    int fd = STDIN_FILENO;
    AVFormatContext *input = open_media(&fd,format);
    if (!input || avformat_find_stream_info(input,NULL)<0) return 2;
    AVStream *stream = NULL;
    for (unsigned i=0; i<input->nb_streams; i++) {
        AVStream *s = input->streams[i];
        if (s->codecpar->codec_type==AVMEDIA_TYPE_VIDEO && !(s->disposition & AV_DISPOSITION_ATTACHED_PIC)) {
            stream = s;
            break;
        }
    }
    if (!stream) return 3;
    const AVCodec *codec = avcodec_find_decoder(stream->codecpar->codec_id);
    if (!codec) return 3;
    AVCodecContext *ctx = avcodec_alloc_context3(codec);
    if (!ctx || avcodec_parameters_to_context(ctx,stream->codecpar)<0) return 4;
    ctx->thread_count = 1;
    ctx->max_pixels = 36*1024*1024;
    if (avcodec_open2(ctx,codec,NULL)<0) return 3;
    int64_t duration = stream->duration;
    if (duration<=0 && input->duration>0)
        duration = av_rescale_q(input->duration,AV_TIME_BASE_Q,stream->time_base);
    int64_t target = stream->start_time == AV_NOPTS_VALUE ? 0 : stream->start_time;
    if (percent && duration>0) {
        int64_t offset = av_rescale(duration,percent,100);
        if (offset<0 || target>INT64_MAX-offset) return 2;
        target += offset;
        if (av_seek_frame(input,stream->index,target,AVSEEK_FLAG_BACKWARD)<0) return 2;
    } else if (percent) return 2;
    AVPacket *pkt = av_packet_alloc();
    AVFrame *frame = av_frame_alloc(), *last = av_frame_alloc();
    if (!pkt || !frame || !last) return 4;
    int count = 0;
    for (int i=0; i<32768; ++i) {
        int rc = av_read_frame(input,pkt);
        bool eof = rc==AVERROR_EOF;
        if (rc<0 && !eof) return 2;
        if (!eof && pkt->stream_index!=stream->index) { av_packet_unref(pkt); continue; }
        rc = avcodec_send_packet(ctx,eof ? NULL : pkt);
        av_packet_unref(pkt);
        if (rc<0) return 2;
        while ((rc=avcodec_receive_frame(ctx,frame))>=0) {
            if (++count>600 || frame->width<1 || frame->height<1) return 4;
            if (!percent || frame->best_effort_timestamp==AV_NOPTS_VALUE ||
                frame->best_effort_timestamp>=target) return emit_frame(stream,frame);
            av_frame_unref(last);
            av_frame_move_ref(last,frame);
        }
        if (rc!=AVERROR(EAGAIN) && rc!=AVERROR_EOF) return 2;
        if (eof) return last->data[0] ? emit_frame(stream,last) : 2;
    }
    return 4;
}
