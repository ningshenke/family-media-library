#define _GNU_SOURCE
#define _FILE_OFFSET_BITS 64
#include "styled_subtitle.h"
#include "matroska_input.h"
#include "subtitle_color.h"
#include <ass/ass.h>
#include <libavcodec/avcodec.h>
#include <stdio.h>

enum { SCRIPT_LIMIT = 4*1024*1024, FONT_LIMIT = 32*1024*1024, EVENT_LIMIT = 100000 };
typedef struct { char *data; int size; } Buffer;
struct StyledSubtitle {
    ASS_Library *library;
    ASS_Renderer *renderer;
    ASS_Track *track;
    Buffer fonts[2], script;
    int width, height, source_width, source_height;
    AVRational aspect;
};

static int load(const char *path, int limit, Buffer *buffer) {
    FILE *f = fopen(path,"rb");
    if (!f) return -1;
    struct stat st;
    int ret = -1;
    if (fstat(fileno(f),&st) == 0 && S_ISREG(st.st_mode) && st.st_size>0 && st.st_size<=limit) {
        buffer->size = (int)st.st_size;
        buffer->data = av_mallocz((size_t)buffer->size+1);
        if (buffer->data && fread(buffer->data,1,buffer->size,f)==(size_t)buffer->size) ret=0;
    }
    fclose(f);
    return ret;
}
static const char *const fallback[] = {
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc"
};

StyledSubtitle *styled_resources(const char *script_path) {
    StyledSubtitle *s=av_mallocz(sizeof(*s));
    if (!s) return NULL;
    for (size_t i=0;i<2;i++) if (load(fallback[i],FONT_LIMIT,&s->fonts[i])<0) return NULL;
    if (script_path && load(script_path,SCRIPT_LIMIT,&s->script)<0) return NULL;
    return s;
}

static int read_events(StyledSubtitle *s, int fd, unsigned slot, const char *demuxer) {
    AVFormatContext *input=open_media(&fd,demuxer);
    if (!input || slot>=input->nb_streams) return -1;
    AVStream *st=input->streams[slot];
    AVCodecParameters *par=st->codecpar;
    AVCodecContext *decoder=NULL;
    const uint8_t *header=par->extradata;
    int header_size=par->extradata_size;
    if (par->codec_id==AV_CODEC_ID_SUBRIP || par->codec_id==AV_CODEC_ID_WEBVTT || par->codec_id==AV_CODEC_ID_MOV_TEXT) {
        const AVCodec *codec=avcodec_find_decoder(par->codec_id);
        if (!codec || !(decoder=avcodec_alloc_context3(codec)) ||
            avcodec_parameters_to_context(decoder,par)<0) return -1;
        decoder->pkt_timebase=st->time_base;
        if (avcodec_open2(decoder,codec,NULL)<0) return -1;
        header=decoder->subtitle_header;
        header_size=decoder->subtitle_header_size;
    } else if (par->codec_id!=AV_CODEC_ID_ASS && par->codec_id!=AV_CODEC_ID_SSA) return -1;
    if (!header || header_size<=0 || header_size>SCRIPT_LIMIT) return -1;
    s->track=ass_new_track(s->library);
    if (!s->track) return -1;
    ass_process_codec_private(s->track,(char*)header,header_size);
    for (unsigned i=0;i<input->nb_streams;i++) if (i!=slot) input->streams[i]->discard=AVDISCARD_ALL;
    AVPacket *pkt=av_packet_alloc();
    if (!pkt) return -1;
    size_t total=0; int count=0,ret;
    while ((ret=av_read_frame(input,pkt))>=0) {
        if (pkt->stream_index==(int)slot) {
            // A two-byte empty tx3g sample clears the display and may have zero duration.
            if (par->codec_id==AV_CODEC_ID_MOV_TEXT && pkt->size==2 && !pkt->data[0] && !pkt->data[1]) {
                av_packet_unref(pkt);
                continue;
            }
            if (pkt->pts==AV_NOPTS_VALUE || pkt->duration<=0 || pkt->size<=0 ||
                (total+=(size_t)pkt->size)>16*1024*1024 || ++count>EVENT_LIMIT) return -1;
            int64_t pts=av_rescale_q(pkt->pts,st->time_base,(AVRational){1,1000});
            int64_t duration=av_rescale_q(pkt->duration,st->time_base,(AVRational){1,1000});
            if (pts < -3600000000000LL || pts > 3600000000000LL || duration<=0 || duration>3600000000000LL) return -1;
            if (decoder) {
                AVSubtitle sub={0}; int got=0;
                if (avcodec_decode_subtitle2(decoder,&sub,&got,pkt)<0) return -1;
                if (got) {
                    int64_t end=sub.end_display_time;
                    if (end==UINT32_MAX || end<=sub.start_display_time) end=duration;
                    if (end>sub.start_display_time) {
                        for (unsigned i=0;i<sub.num_rects;i++) {
                            const char *line=sub.rects[i]->ass;
                            if (!line) return -1;
                            size_t bytes=strlen(line);
                            if ((total+=bytes)>16*1024*1024 || s->track->n_events>=EVENT_LIMIT) return -1;
                            ass_process_chunk(s->track,(char*)line,(int)bytes,
                                pts+sub.start_display_time,end-sub.start_display_time);
                        }
                    }
                }
                avsubtitle_free(&sub);
            } else {
                ass_process_chunk(s->track,(char*)pkt->data,pkt->size,pts,duration);
            }
        }
        av_packet_unref(pkt);
    }
    av_packet_free(&pkt);
    avcodec_free_context(&decoder);
    avformat_close_input(&input);
    return ret==AVERROR_EOF ? 0 : -1;
}

int styled_open(StyledSubtitle *s, AVFormatContext *media, int fd, int slot, const char *demuxer) {
    s->library=ass_library_init();
    if (!s->library) return -1;
    ass_set_extract_fonts(s->library,1);
    size_t total=0;
    for (unsigned i=0;i<media->nb_streams;i++) {
        AVStream *st=media->streams[i];
        AVCodecParameters *par=st->codecpar;
        if (par->codec_type!=AVMEDIA_TYPE_ATTACHMENT ||
            (par->codec_id!=AV_CODEC_ID_TTF && par->codec_id!=AV_CODEC_ID_OTF)) continue;
        if (!par->extradata || par->extradata_size<=0 || par->extradata_size>FONT_LIMIT ||
            (total+=(size_t)par->extradata_size)>64*1024*1024) return -1;
        /* The name is a memory-font identifier. No path in the movie is opened. */
        char name[48]; snprintf(name,sizeof(name),"attachment-%u.%s",i,par->codec_id==AV_CODEC_ID_OTF?"otf":"ttf");
        ass_add_font(s->library,name,(char*)par->extradata,par->extradata_size);
    }
    for (size_t i=0;i<2;i++) {
        ass_add_font(s->library,strrchr(fallback[i],'/')+1,s->fonts[i].data,s->fonts[i].size);
        av_freep(&s->fonts[i].data);
    }
    if (slot>=0) {
        if (read_events(s,fd,(unsigned)slot,demuxer)<0) return -1;
    } else {
        if (!s->script.data) return -1;
        s->track=ass_read_memory(s->library,s->script.data,s->script.size,"UTF-8");
        av_freep(&s->script.data);
    }
    if (!s->track || s->track->n_events<1 || s->track->n_events>EVENT_LIMIT) return -1;
    s->renderer=ass_renderer_init(s->library);
    if (!s->renderer) return -1;
    ass_set_fonts(s->renderer,NULL,"Noto Sans CJK SC",ASS_FONTPROVIDER_NONE,NULL,0);
    return 0;
}

static void blend(AVFrame *out, const ASS_Image *img, bool hd) {
    if (!img->w || !img->h) return;
    const int left=FFMAX(0,img->dst_x), top=FFMAX(0,img->dst_y);
    const int right=FFMIN(out->width,img->dst_x+img->w), bottom=FFMIN(out->height,img->dst_y+img->h);
    uint32_t rgba=img->color;
    Color c=palette_color(((255-(rgba&255))<<24)|(rgba>>8),hd);
    for(int y=top&~1;y<bottom;y+=2) for(int x=left&~1;x<right;x+=2) {
        int alpha=0;
        for(int yy=FFMAX(y,top);yy<FFMIN(y+2,bottom);yy++) {
            const uint8_t *mask=img->bitmap+(size_t)(yy-img->dst_y)*img->stride;
            uint8_t *luma=out->data[0]+yy*out->linesize[0];
            for(int xx=FFMAX(x,left);xx<FFMIN(x+2,right);xx++) {
                int a=(c.a*mask[xx-img->dst_x]+127)/255;
                luma[xx]=(c.y*a+luma[xx]*(255-a)+127)/255;
                alpha+=a;
            }
        }
        uint8_t *cb=out->data[1]+(y/2)*out->linesize[1]+x/2, *cr=out->data[2]+(y/2)*out->linesize[2]+x/2;
        *cb=(c.u*alpha+*cb*(1020-alpha)+510)/1020;
        *cr=(c.v*alpha+*cr*(1020-alpha)+510)/1020;
    }
}

int styled_draw(StyledSubtitle *s, AVFrame *out, const AVFrame *source, int64_t ms) {
    AVRational aspect = source->sample_aspect_ratio;
    if (aspect.num<=0 || aspect.den<=0) aspect=(AVRational){1,1};
    if (s->width!=out->width || s->height!=out->height || s->source_width!=source->width ||
        s->source_height!=source->height || av_cmp_q(s->aspect,aspect)!=0) {
        s->width=out->width; s->height=out->height; s->source_width=source->width; s->source_height=source->height;
        s->aspect=aspect;
        ass_set_frame_size(s->renderer,s->width,s->height);
        ass_set_storage_size(s->renderer,s->source_width,s->source_height);
        ass_set_pixel_aspect(s->renderer,av_q2d(s->aspect));
    }
    int changed;
    for(ASS_Image *img=ass_render_frame(s->renderer,s->track,ms,&changed);img;img=img->next) {
        if (img->w<0 || img->h<0 || img->w>out->width || img->h>out->height || img->stride<img->w) return AVERROR_INVALIDDATA;
        blend(out,img,source->colorspace==AVCOL_SPC_BT709);
    }
    return 0;
}
