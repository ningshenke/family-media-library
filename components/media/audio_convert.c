/* This process handles one input and exits. Only the selected audio stream is decoded. */
#include "audio_convert.h"
#include <libavutil/samplefmt.h>

enum { MAX_DECODED_SAMPLES = 8192 };

static AVFrame *buffer(AVCodecContext *encoder, int samples) {
    AVFrame *frame = av_frame_alloc();
    if (!frame) return NULL;
    frame->format = encoder->sample_fmt;
    frame->sample_rate = encoder->sample_rate;
    frame->nb_samples = samples;
    if (av_channel_layout_copy(&frame->ch_layout, &encoder->ch_layout) < 0 ||
        av_frame_get_buffer(frame, 0) < 0) {
        av_frame_free(&frame);
    }
    return frame;
}

int audio_convert_open(AudioConvert *a, AVStream *source, AVStream *destination, AVFormatContext *mp4) {
    AVCodecParameters *par = source->codecpar;
    const AVCodec *decoder = avcodec_find_decoder(par->codec_id);
    const AVCodec *encoder = avcodec_find_encoder(AV_CODEC_ID_AAC);
    if (!decoder || !encoder) return AVERROR(ENOSYS);
    a->decoder = avcodec_alloc_context3(decoder);
    a->encoder = avcodec_alloc_context3(encoder);
    if (!a->decoder || !a->encoder) return AVERROR(ENOMEM);
    if (avcodec_parameters_to_context(a->decoder, par) < 0) return AVERROR_INVALIDDATA;
    a->decoder->pkt_timebase = source->time_base;
    a->decoder->thread_count = 1;
    int ret = avcodec_open2(a->decoder, decoder, NULL);
    if (ret < 0) return ret;

    if (par->sample_rate <= 0 || par->ch_layout.nb_channels <= 0) return AVERROR_INVALIDDATA;
    a->encoder->sample_rate = par->sample_rate;
    a->encoder->time_base = (AVRational){1, par->sample_rate};
    a->encoder->sample_fmt = AV_SAMPLE_FMT_FLTP;
    av_channel_layout_default(&a->encoder->ch_layout, par->ch_layout.nb_channels == 1 ? 1 : 2);
    a->encoder->bit_rate = a->encoder->ch_layout.nb_channels == 1 ? 96000 : 160000;
    a->encoder->flags |= AV_CODEC_FLAG_GLOBAL_HEADER | AV_CODEC_FLAG_BITEXACT;
    a->encoder->thread_count = 1;
    ret = avcodec_open2(a->encoder, encoder, NULL);
    if (ret < 0) return ret;
    destination->time_base = a->encoder->time_base;
    ret = avcodec_parameters_from_context(destination->codecpar, a->encoder);
    if (ret < 0) return ret;
    a->decoded = av_frame_alloc();
    a->mixed = buffer(a->encoder, MAX_DECODED_SAMPLES);
    a->block = buffer(a->encoder, a->encoder->frame_size);
    a->packet = av_packet_alloc();
    a->input = source;
    a->output = destination;
    a->container = mp4;
    if (!a->decoded || !a->mixed || !a->block || !a->packet) return AVERROR(ENOMEM);
    return 0;
}

static int encode(AudioConvert *a, AVFrame *frame) {
    int ret = avcodec_send_frame(a->encoder, frame);
    if (ret < 0) return ret;
    while ((ret = avcodec_receive_packet(a->encoder, a->packet)) >= 0) {
        av_packet_rescale_ts(a->packet, a->encoder->time_base, a->output->time_base);
        a->packet->stream_index = a->output->index;
        ret = av_interleaved_write_frame(a->container, a->packet);
        if (ret < 0) return ret;
    }
    return ret == AVERROR(EAGAIN) || ret == AVERROR_EOF ? 0 : ret;
}

/* Accumulate decoded samples (or silence in a timestamp gap) into AAC blocks. */
static int append(AudioConvert *a, uint8_t **planes, int offset, int64_t count) {
    AVFrame *block = a->block;
    while (count > 0) {
        if (!a->filled) {
            int ret = av_frame_make_writable(block);
            if (ret < 0) return ret;
            block->pts = a->next_pts;
        }
        int n = (int)FFMIN(count, block->nb_samples - a->filled);
        int channels = block->ch_layout.nb_channels;
        int ret = planes
            ? av_samples_copy(block->data, planes, a->filled, offset, n, channels, block->format)
            : av_samples_set_silence(block->data, a->filled, n, channels, block->format);
        if (ret < 0) return ret;
        if (planes) offset += n;
        a->filled += n;
        a->next_pts += n;
        count -= n;
        if (a->filled == block->nb_samples) {
            ret = encode(a, block);
            if (ret < 0) return ret;
            a->filled = 0;
        }
    }
    return 0;
}

static int mix_frame(AudioConvert *a) {
    AVFrame *frame = a->decoded;
    if (frame->nb_samples <= 0 || frame->nb_samples > MAX_DECODED_SAMPLES ||
        frame->sample_rate != a->encoder->sample_rate) return AVERROR_INVALIDDATA;
    if (!a->mixer || a->input_format != frame->format ||
        av_channel_layout_compare(&a->input_layout, &frame->ch_layout)) {
        swr_free(&a->mixer);
        av_channel_layout_uninit(&a->input_layout);
        int ret = av_channel_layout_copy(&a->input_layout, &frame->ch_layout);
        if (ret < 0) return ret;
        a->input_format = frame->format;
        ret = swr_alloc_set_opts2(&a->mixer, &a->encoder->ch_layout, a->encoder->sample_fmt,
            frame->sample_rate, &a->input_layout, a->input_format, frame->sample_rate, 0, NULL);
        if (ret < 0) return ret;
        ret = swr_init(a->mixer);
        if (ret < 0) return ret;
    }
    int samples = swr_convert(a->mixer, a->mixed->data, MAX_DECODED_SAMPLES,
        (const uint8_t **)frame->extended_data, frame->nb_samples);
    if (samples != frame->nb_samples) return AVERROR_INVALIDDATA;

    int64_t stamp = frame->best_effort_timestamp;
    if (stamp == AV_NOPTS_VALUE && !a->has_samples) return AVERROR_INVALIDDATA;
    int64_t start = stamp == AV_NOPTS_VALUE ? a->next_pts :
        av_rescale_q(stamp, a->input->time_base, a->encoder->time_base);
    if (start < INT64_MIN/4 || start > INT64_MAX/4) return AVERROR_INVALIDDATA;
    if (!a->has_samples) {
        a->next_pts = start;
        a->has_samples = true;
    }
    int64_t delta = start - a->next_pts;
    int64_t tick = FFMAX(1, av_rescale_q(1, a->input->time_base, a->encoder->time_base));
    int skip = 0;
    if (delta > tick) {
        // Bound the work from a corrupt timestamp; the process also has a CPU deadline.
        if (delta > (int64_t)frame->sample_rate * 24 * 3600) return AVERROR_INVALIDDATA;
        int ret = append(a, NULL, 0, delta);
        if (ret < 0) return ret;
    } else if (delta < -tick) {
        if (-delta > samples) return AVERROR_INVALIDDATA;
        skip = (int)-delta;
    }
    return append(a, a->mixed->data, skip, samples - skip);
}

int audio_convert_packet(AudioConvert *a, const AVPacket *input) {
    int ret = avcodec_send_packet(a->decoder, input);
    if (ret < 0) return ret;
    while ((ret = avcodec_receive_frame(a->decoder, a->decoded)) >= 0) {
        ret = mix_frame(a);
        av_frame_unref(a->decoded);
        if (ret < 0) return ret;
    }
    return ret == AVERROR(EAGAIN) || ret == AVERROR_EOF ? 0 : ret;
}

int audio_convert_finish(AudioConvert *a) {
    int ret = audio_convert_packet(a, NULL);
    if (ret < 0) return ret;
    if (!a->has_samples) return AVERROR_INVALIDDATA;
    if (a->filled) {
        a->block->nb_samples = a->filled;
        ret = encode(a, a->block);
        if (ret < 0) return ret;
    }
    return encode(a, NULL);
}
