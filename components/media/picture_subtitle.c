/* Render the selected bitmap display set onto the compatibility video, using its media clock. */
#define _GNU_SOURCE
#define _FILE_OFFSET_BITS 64
#include "picture_subtitle.h"
#include "matroska_input.h"
#include <stdbool.h>

struct PictureSubtitle {
    AVFormatContext *media;
    AVCodecContext *decoder;
    AVPacket *packet;
    unsigned slot;
    AVSubtitle active, next;
    int64_t begin, end, active_end;
    int next_width, next_height, width, height;
    bool queued, eof;
};

PictureSubtitle *picture_subtitle_open(int fd, unsigned slot) {
    PictureSubtitle *s = av_mallocz(sizeof(*s));
    if (!s) return NULL;
    s->media = open_media(&fd, "matroska");
    if (!s->media || slot >= s->media->nb_streams) return NULL;
    const AVStream *stream = s->media->streams[slot];
    enum AVCodecID id = stream->codecpar->codec_id;
    if (id != AV_CODEC_ID_HDMV_PGS_SUBTITLE && id != AV_CODEC_ID_DVD_SUBTITLE &&
        id != AV_CODEC_ID_DVB_SUBTITLE) return NULL;
    const AVCodec *codec = avcodec_find_decoder(id);
    if (!codec || !(s->decoder = avcodec_alloc_context3(codec))) return NULL;
    if (avcodec_parameters_to_context(s->decoder, stream->codecpar) < 0) return NULL;
    s->decoder->pkt_timebase = stream->time_base;
    s->decoder->max_pixels = 4096LL * 2304;
    s->decoder->thread_count = 1;
    if (avcodec_open2(s->decoder, codec, NULL) < 0 || !(s->packet = av_packet_alloc())) return NULL;
    s->slot = slot;
    for (unsigned i = 0; i < s->media->nb_streams; i++)
        if (i != slot) s->media->streams[i]->discard = AVDISCARD_ALL;
    return s;
}

static int next_display(PictureSubtitle *s) {
    const AVStream *st = s->media->streams[s->slot];
    int ret;
    while ((ret = av_read_frame(s->media, s->packet)) >= 0) {
        AVPacket *pkt = s->packet;
        int got = 0;
        int64_t pts = pkt->pts;
        if (pkt->stream_index == (int)s->slot)
            ret = avcodec_decode_subtitle2(s->decoder, &s->next, &got, pkt);
        av_packet_unref(pkt);
        if (ret < 0) return ret;
        if (!got) continue;
        int64_t ms;
        if (s->next.pts != AV_NOPTS_VALUE) ms = av_rescale_q(s->next.pts, AV_TIME_BASE_Q, (AVRational){1,1000});
        else if (pts != AV_NOPTS_VALUE) ms = av_rescale_q(pts, st->time_base, (AVRational){1,1000});
        else return AVERROR_INVALIDDATA;
        if (ms < -3600000000000LL || ms > 3600000000000LL || s->next.num_rects > 64) return AVERROR_INVALIDDATA;
        s->begin = ms + s->next.start_display_time;
        s->end = s->next.end_display_time == UINT32_MAX || s->next.end_display_time <= s->next.start_display_time
            ? INT64_MAX : ms + s->next.end_display_time;
        s->next_width = s->decoder->width;
        s->next_height = s->decoder->height;
        s->queued = true;
        return 0;
    }
    if (ret != AVERROR_EOF) return ret;
    s->eof = true;
    return 0;
}

typedef struct { int y, u, v, a; } Color;

static Color palette_color(uint32_t argb, bool hd) {
    int r = (argb >> 16) & 255, g = (argb >> 8) & 255, b = argb & 255;
    int y = hd ? 47*r+157*g+16*b : 66*r+129*g+25*b;
    int u = hd ? -26*r-87*g+112*b : -38*r-74*g+112*b;
    int v = hd ? 112*r-102*g-10*b : 112*r-94*g-18*b;
    return (Color){16 + ((y+128)>>8),128 + ((u+128)>>8),128 + ((v+128)>>8),(int)(argb>>24)};
}

static int draw_rect(AVFrame *out, const AVSubtitleRect *rect, int width, int height, bool hd) {
    if (rect->type != SUBTITLE_BITMAP || rect->w <= 0 || rect->h <= 0 || rect->w > 4096 || rect->h > 4096 ||
        rect->x < 0 || rect->y < 0 || rect->x > 8192 || rect->y > 8192 ||
        !rect->data[0] || !rect->data[1] || rect->linesize[0] < rect->w ||
        rect->nb_colors < 1 || rect->nb_colors > 256) return AVERROR_INVALIDDATA;
    Color pal[256] = {{0}};
    for (int i = 0; i < rect->nb_colors; i++) {
        uint32_t argb;
        memcpy(&argb, rect->data[1]+4*i, sizeof(argb));
        pal[i] = palette_color(argb, hd);
    }
    int left = av_rescale_rnd(rect->x,out->width,width,AV_ROUND_UP);
    int top = av_rescale_rnd(rect->y,out->height,height,AV_ROUND_UP);
    int right = FFMIN(out->width,av_rescale_rnd(rect->x+rect->w,out->width,width,AV_ROUND_UP));
    int bottom = FFMIN(out->height,av_rescale_rnd(rect->y+rect->h,out->height,height,AV_ROUND_UP));
    for (int y = top & ~1; y < bottom; y+=2) {
        for (int x = left & ~1; x < right; x+=2) {
            int alpha=0, u=0, v=0;
            for (int yy=FFMAX(y,top); yy<FFMIN(y+2,bottom); yy++) {
                int sy=yy*height/out->height-rect->y;
                const uint8_t *src=rect->data[0]+(size_t)sy*rect->linesize[0];
                uint8_t *luma=out->data[0]+yy*out->linesize[0];
                for (int xx=FFMAX(x,left); xx<FFMIN(x+2,right); xx++) {
                    int sx=xx*width/out->width-rect->x;
                    Color c=pal[src[sx]];
                    luma[xx]=(c.y*c.a+luma[xx]*(255-c.a)+127)/255;
                    alpha+=c.a; u+=c.u*c.a; v+=c.v*c.a;
                }
            }
            uint8_t *cb=out->data[1]+(y/2)*out->linesize[1]+x/2;
            uint8_t *cr=out->data[2]+(y/2)*out->linesize[2]+x/2;
            *cb=(u+*cb*(1020-alpha)+510)/1020;
            *cr=(v+*cr*(1020-alpha)+510)/1020;
        }
    }
    return 0;
}

int picture_subtitle_draw(PictureSubtitle *s, AVFrame *out, int64_t ms, int vw, int vh, enum AVColorSpace cs) {
    for (;;) {
        if (!s->queued && !s->eof) {
            int ret = next_display(s);
            if (ret < 0) return ret;
        }
        if (!s->queued || s->begin > ms) break;
        avsubtitle_free(&s->active);
        s->active = s->next;
        memset(&s->next, 0, sizeof(s->next));
        s->active_end = s->end;
        s->width = s->next_width; s->height = s->next_height;
        s->queued = false;
    }
    if (ms >= s->active_end || !s->active.num_rects) return 0;
    int width=s->width>0 ? s->width : vw, height=s->height>0 ? s->height : vh;
    if (width<1 || height<1 || width>8192 || height>8192) return AVERROR_INVALIDDATA;
    for (unsigned i=0; i<s->active.num_rects; i++) {
        int ret=draw_rect(out,s->active.rects[i],width,height,cs==AVCOL_SPC_BT709);
        if (ret<0) return ret;
    }
    return 0;
}
