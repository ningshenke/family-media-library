/* One local source and one compatibility rendition per confined helper process. */
#include "video_convert.h"
#include <libavutil/opt.h>

static int write_encoded(VideoConvert *v, const AVFrame *frame) {
    int ret = avcodec_send_frame(v->encoder, frame);
    if (ret < 0) return ret;
    while ((ret = avcodec_receive_packet(v->encoder, v->packet)) >= 0) {
        if (!v->packet->duration) v->packet->duration = 1;
        av_packet_rescale_ts(v->packet, v->encoder->time_base, v->output->time_base);
        v->packet->stream_index = v->output->index;
        ret = av_interleaved_write_frame(v->container, v->packet);
        if (ret < 0) return ret;
    }
    return ret == AVERROR(EAGAIN) || ret == AVERROR_EOF ? 0 : ret;
}

int video_convert_open(VideoConvert *v, AVStream *src, AVStream *dst, AVFormatContext *mp4) {
    const AVCodecParameters *par = src->codecpar;
    const AVCodec *decoder = avcodec_find_decoder(par->codec_id);
#ifdef _WIN32
    const AVCodec *encoder = avcodec_find_encoder_by_name("h264_mf");
#else
    const AVCodec *encoder = avcodec_find_encoder_by_name("libx264");
#endif
    if (!decoder || !encoder || par->width < 2 || par->height < 2 ||
        (int64_t)par->width * par->height > 4096LL * 2304) return AVERROR_INVALIDDATA;
    v->decoder = avcodec_alloc_context3(decoder);
    v->encoder = avcodec_alloc_context3(encoder);
    if (!v->decoder || !v->encoder) return AVERROR(ENOMEM);
    int ret = avcodec_parameters_to_context(v->decoder, par);
    if (ret < 0) return ret;
    v->decoder->pkt_timebase = src->time_base;
    v->decoder->thread_count = 1;
    v->decoder->max_pixels = 4096LL * 2304;
    if ((ret = avcodec_open2(v->decoder, decoder, NULL)) < 0) return ret;
    AVCodecContext *enc = v->encoder;
    /* Fit landscape and portrait within 1280 x 720 (or 720 x 1280) without upscaling. */
    int wide = par->width >= par->height ? 1280 : 720;
    int high = par->width >= par->height ? 720 : 1280;
    AVRational scale = av_make_q(1, 1);
    if (par->width > wide) scale = av_make_q(wide, par->width);
    if (av_cmp_q(scale, av_make_q(high, par->height)) > 0) scale = av_make_q(high, par->height);
    enc->width = FFMAX(2, av_rescale(par->width, scale.num, scale.den) & ~1LL);
    enc->height = FFMAX(2, av_rescale(par->height, scale.num, scale.den) & ~1LL);
    enc->pix_fmt = AV_PIX_FMT_YUV420P;
    enc->time_base = (AVRational){1,30};
    enc->framerate = (AVRational){30,1};
    enc->sample_aspect_ratio = par->sample_aspect_ratio;
    enc->thread_count = 1;
    enc->gop_size = 60;
    enc->max_b_frames = 0;
    enc->colorspace = par->color_space;
    enc->color_primaries = par->color_primaries;
    enc->color_trc = par->color_trc;
    enc->color_range = AVCOL_RANGE_MPEG;
    enc->flags |= AV_CODEC_FLAG_GLOBAL_HEADER;
    AVDictionary *options = NULL;
#ifdef _WIN32
    enc->bit_rate = av_clip(enc->width * enc->height * 4, 384000, 3600000);
    enc->profile = FF_PROFILE_H264_BASELINE;
#else
    av_dict_set(&options, "preset", "veryfast", 0);
    av_dict_set(&options, "tune", "zerolatency", 0);
    av_dict_set(&options, "profile", "baseline", 0);
    av_dict_set(&options, "crf", "23", 0);
#endif
    ret = avcodec_open2(enc, encoder, &options);
    av_dict_free(&options);
#ifdef _WIN32
    if (ret < 0) return AVERROR_ENCODER_NOT_FOUND;
#else
    if (ret < 0) return ret;
#endif
    dst->time_base = enc->time_base;
    if ((ret = avcodec_parameters_from_context(dst->codecpar, enc)) < 0) return ret;
    size_t matrix_size = 0;
    const uint8_t *matrix = av_stream_get_side_data(src, AV_PKT_DATA_DISPLAYMATRIX, &matrix_size);
    if (matrix && matrix_size == 9*sizeof(int32_t)) {
        uint8_t *target = av_stream_new_side_data(dst, AV_PKT_DATA_DISPLAYMATRIX, matrix_size);
        if (!target) return AVERROR(ENOMEM);
        memcpy(target, matrix, matrix_size);
    }
    v->decoded = av_frame_alloc();
    v->scaled = av_frame_alloc();
    v->packet = av_packet_alloc();
    if (!v->decoded || !v->scaled || !v->packet) return AVERROR(ENOMEM);
    v->scaled->format = enc->pix_fmt;
    v->scaled->width = enc->width;
    v->scaled->height = enc->height;
    v->input = src;
    v->output = dst;
    v->container = mp4;
    v->last_pts = AV_NOPTS_VALUE;
    return av_frame_get_buffer(v->scaled, 32);
}

int video_convert_packet(VideoConvert *v, const AVPacket *packet) {
    int ret = avcodec_send_packet(v->decoder, packet);
    if (ret < 0) return ret;
    while ((ret = avcodec_receive_frame(v->decoder, v->decoded)) >= 0) {
        AVFrame *frame = v->decoded;
        if (frame->best_effort_timestamp == AV_NOPTS_VALUE || frame->decode_error_flags ||
            frame->width < 1 || frame->height < 1 || (int64_t)frame->width * frame->height > v->decoder->max_pixels)
            return AVERROR_INVALIDDATA;
        int64_t pts = av_rescale_q(frame->best_effort_timestamp, v->input->time_base, v->encoder->time_base);
        if (v->last_pts == AV_NOPTS_VALUE || pts > v->last_pts) {
            AVFrame *out = v->scaled;
            v->scaler = sws_getCachedContext(v->scaler, frame->width, frame->height, frame->format,
                out->width, out->height, out->format, SWS_BILINEAR, NULL, NULL, NULL);
            if (!v->scaler) return AVERROR_INVALIDDATA;
            if ((ret = av_frame_make_writable(out)) < 0) return ret;
            if (sws_scale(v->scaler, (const uint8_t *const *)frame->data, frame->linesize, 0, frame->height,
                          out->data, out->linesize) != out->height) return AVERROR_INVALIDDATA;
            if (v->subtitles) {
                int64_t ms = av_rescale_q(frame->best_effort_timestamp, v->input->time_base, (AVRational){1,1000});
                ret = picture_subtitle_draw(v->subtitles, out, ms, frame->width, frame->height, v->encoder->colorspace);
                if (ret < 0) return ret;
            }
#ifndef _WIN32
            if (v->styled) {
                int64_t ms = av_rescale_q(frame->best_effort_timestamp, v->input->time_base, (AVRational){1,1000});
                if ((ret=styled_draw(v->styled,out,frame,ms))<0) return ret;
            }
#endif
            out->pts = pts;
            if ((ret = write_encoded(v, out)) < 0) return ret;
            v->last_pts = pts;
        }
        av_frame_unref(frame);
    }
    return ret == AVERROR(EAGAIN) || ret == AVERROR_EOF ? 0 : ret;
}

int video_convert_finish(VideoConvert *v) {
    int ret = video_convert_packet(v, NULL);
    if (ret < 0) return ret;
    if (v->last_pts == AV_NOPTS_VALUE) return AVERROR_INVALIDDATA;
    return write_encoded(v, NULL);
}
