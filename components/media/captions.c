/* List movie tracks or extract one selected text subtitle as WebVTT. */
#define _GNU_SOURCE
#define _FILE_OFFSET_BITS 64
#include "reader_limits.h"
#include "matroska_input.h"
#include <libavcodec/avcodec.h>
#include <inttypes.h>
#include <libavutil/intreadwrite.h>
#include <signal.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { INVALID = 2, UNSUPPORTED = 3, LIMIT = 4, UNAVAILABLE = 5 };
enum { MAX_CUE = 256 * 1024, MAX_CUES = 32768, MAX_OUTPUT = 4 * 1024 * 1024 };

static bool media_error;

static void note_error(void *context, int level, const char *message, va_list args) {
    (void)context; (void)message; (void)args;
    if (level <= AV_LOG_ERROR) media_error = true;
}

static const char *format_name(enum AVCodecID id) {
    switch (id) {
    case AV_CODEC_ID_MOV_TEXT: return "Timed Text";
    case AV_CODEC_ID_SUBRIP: return "SRT";
    case AV_CODEC_ID_ASS: case AV_CODEC_ID_SSA: return "ASS";
    case AV_CODEC_ID_WEBVTT: return "WebVTT";
    default: return NULL;
    }
}

static void metadata(AVStream *st, const char *key) {
    AVDictionaryEntry *entry = av_dict_get(st->metadata, key, NULL, 0);
    if (entry) fwrite(entry->value, 1, strnlen(entry->value, 240), stdout);
    putchar(0);
}

static int list(AVFormatContext *input, bool mov) {
    for (unsigned i = 0; i < input->nb_streams; i++) {
        AVStream *st = input->streams[i];
        const char *format = format_name(st->codecpar->codec_id);
        if (st->codecpar->codec_type == AVMEDIA_TYPE_AUDIO) {
            printf("%u%caudio/%s%c", i, 0, avcodec_get_name(st->codecpar->codec_id), 0);
        } else if (st->codecpar->codec_type == AVMEDIA_TYPE_VIDEO && !(st->disposition & AV_DISPOSITION_ATTACHED_PIC)) {
            const char *name = avcodec_get_name(st->codecpar->codec_id);
            if (st->codecpar->codec_id == AV_CODEC_ID_H264 && st->codecpar->format != AV_PIX_FMT_YUV420P &&
                st->codecpar->format != AV_PIX_FMT_YUVJ420P) name = "h264-other";
            printf("%u%cvideo/%s%c", i, 0, name, 0);
        } else if (mov && st->codecpar->codec_id != AV_CODEC_ID_MOV_TEXT) continue;
        else if (st->codecpar->codec_id == AV_CODEC_ID_HDMV_PGS_SUBTITLE ||
                   st->codecpar->codec_id == AV_CODEC_ID_DVD_SUBTITLE ||
                   st->codecpar->codec_id == AV_CODEC_ID_DVB_SUBTITLE) {
            printf("%u%cpicture/%s%c",i,0,avcodec_get_name(st->codecpar->codec_id),0);
        } else if (format) {
            printf("%u%c%s%c", i, 0, format, 0);
        } else continue;
        metadata(st, "language");
        if (mov && !av_dict_get(st->metadata, "title", NULL, 0))
            metadata(st, "handler_name");
        else metadata(st, "title");
        printf("%u%c", (unsigned)st->disposition, 0);
    }
    return fflush(stdout) == 0 && !ferror(stdout) ? 0 : LIMIT;
}

static void timestamp(int64_t ms) {
    printf("%02" PRId64 ":%02" PRId64 ":%02" PRId64 ".%03" PRId64,
        ms / 3600000, (ms / 60000) % 60, (ms / 1000) % 60, ms % 1000);
}

static int cue(AVPacket *pkt, AVStream *stream, AVCodecContext *decoder,
               AVCodecContext *encoder, uint8_t *text) {
    AVSubtitle sub = {0};
    int got = 0;
    if (avcodec_decode_subtitle2(decoder, &sub, &got, pkt) < 0) return INVALID;
    int length = got && sub.num_rects ? avcodec_encode_subtitle(encoder, text, MAX_CUE, &sub) : 0;
    int64_t offset = sub.start_display_time, end_offset = sub.end_display_time;
    avsubtitle_free(&sub);
    if (length < 0 || length >= MAX_CUE) return INVALID;
    if (!length) return 0;
    if (pkt->pts == AV_NOPTS_VALUE) return INVALID;
    AVRational ms = {1, 1000};
    int64_t base = av_rescale_q(pkt->pts, stream->time_base, ms);
    if (end_offset <= offset || end_offset == UINT32_MAX) {
        end_offset = av_rescale_q(pkt->duration, stream->time_base, ms);
    }
    const int64_t max_ms = 3600000000000LL;
    if (base < -max_ms || base > max_ms || end_offset <= offset || end_offset > max_ms) return INVALID;
    int64_t start = base + offset, end = base + end_offset;
    if (end <= 0) return 0;
    timestamp(start < 0 ? 0 : start);
    fputs(" --> ", stdout);
    timestamp(end);
    putchar('\n');
    bool line_empty = true;
    for (int i = 0; i < length; ++i) {
        if (!text[i]) return INVALID;
        if (text[i] == '\r') continue;
        if (text[i] == '\n' && line_empty) fputs("\xE2\x80\x8B", stdout);
        putchar(text[i]);
        line_empty = text[i] == '\n';
    }
    if (!line_empty) putchar('\n');
    putchar('\n');
    return ferror(stdout) ? LIMIT : 0;
}

static int extract(AVFormatContext *input, unsigned index, bool mov) {
    if (index >= input->nb_streams) return UNSUPPORTED;
    AVStream *st = input->streams[index];
    if (!format_name(st->codecpar->codec_id) || (mov && st->codecpar->codec_id!=AV_CODEC_ID_MOV_TEXT))
        return UNSUPPORTED;
    const AVCodec *dec = avcodec_find_decoder(st->codecpar->codec_id);
    const AVCodec *enc = avcodec_find_encoder(AV_CODEC_ID_WEBVTT);
    if (!dec || !enc) return UNAVAILABLE;
    AVCodecContext *decoder = avcodec_alloc_context3(dec), *encoder = avcodec_alloc_context3(enc);
    if (!decoder || !encoder || avcodec_parameters_to_context(decoder, st->codecpar) < 0) return LIMIT;
    decoder->pkt_timebase = st->time_base;
    if (avcodec_open2(decoder, dec, NULL) < 0) return INVALID;
    encoder->time_base = (AVRational){1, 1000};
    if (!decoder->subtitle_header || decoder->subtitle_header_size <= 0) return INVALID;
    size_t size = (size_t)decoder->subtitle_header_size;
    encoder->subtitle_header = av_mallocz(size + AV_INPUT_BUFFER_PADDING_SIZE);
    if (!encoder->subtitle_header) return LIMIT;
    memcpy(encoder->subtitle_header, decoder->subtitle_header, size);
    encoder->subtitle_header_size = (int)size;
    if (avcodec_open2(encoder, enc, NULL) < 0) return INVALID;
    for (unsigned i = 0; i < input->nb_streams; i++) {
        if (i != index) input->streams[i]->discard = AVDISCARD_ALL;
    }
    AVPacket *pkt = av_packet_alloc();
    uint8_t *text = av_malloc(MAX_CUE);
    if (!pkt || !text) return LIMIT;
    fputs("WEBVTT\n\n", stdout);
    int ret;
    unsigned count = 0;
    while ((ret = av_read_frame(input, pkt)) >= 0) {
        if (pkt->stream_index == (int)index) {
            if (pkt->flags & AV_PKT_FLAG_CORRUPT) return INVALID;
            if (++count > MAX_CUES) return LIMIT;
            int error = cue(pkt, st, decoder, encoder, text);
            if (error) return error;
#ifdef _WIN32
            long written = ftell(stdout);
            if (written < 0 || written > MAX_OUTPUT) return LIMIT;
#endif
        }
        av_packet_unref(pkt);
    }
    if (ret != AVERROR_EOF || media_error) return INVALID;
    return fflush(stdout) == 0 && !ferror(stdout) ? 0 : LIMIT;
}

// Request exact bytes from the Rust parent's authorized range reader. The child
// receives only a length and bytes; it has no NAS credentials or network access.
static int range_pull(void *opaque, uint8_t *buf, int size) {
    MediaInput *in = opaque;
    if (in->offset == in->size) return AVERROR_EOF;
    int n = FFMIN(FFMIN(size, 65536), in->size - in->offset);
    if (n <= 0) return AVERROR(EINVAL);
    uint8_t request[13] = {'R'};
    AV_WB64(request + 1, in->offset);
    AV_WB32(request + 9, n);
    if (write(STDOUT_FILENO, request, sizeof(request)) != sizeof(request)) return AVERROR(EIO);
    int received = 0;
    while (received < n) {
        ssize_t part = read(STDIN_FILENO, buf + received, n - received);
        if (part < 0 && errno == EINTR) continue;
        if (part <= 0) return AVERROR(EIO);
        received += (int)part;
    }
    in->offset += n;
    return n;
}

int main(int argc, char **argv) {
    bool ranged = argc == 4 && !strcmp(argv[2], "range-list");
    if ((!ranged && argc != 3) || (strcmp(argv[1], "mov") && strcmp(argv[1], "matroska"))) return UNAVAILABLE;
    bool probe = ranged || !strcmp(argv[2], "list");
    MediaInput remote = {0};
    if (ranged) {
        char *end;
        errno = 0;
        remote.size = strtoimax(argv[3], &end, 10);
        if (errno || *end || remote.size <= 0) return INVALID;
    }
    unsigned long index = 0;
    if (!probe) {
        char *end;
        index = strtoul(argv[2], &end, 10);
        if (!*argv[2] || *end || index >= MAX_STREAMS) return UNSUPPORTED;
    }
#ifndef _WIN32
    signal(SIGXFSZ, SIG_IGN);
#endif
    if (!confine(512u * 1024 * 1024, probe ? 15 : 180, probe ? 65536 : MAX_OUTPUT)) return UNAVAILABLE;
    av_log_set_level(AV_LOG_ERROR);
    av_log_set_callback(note_error);
    int fd = STDIN_FILENO;
    AVFormatContext *input = ranged ? open_input(&remote, argv[1], range_pull) : open_media(&fd, argv[1]);
    if (!input || (probe && avformat_find_stream_info(input, NULL) < 0)) return INVALID;
    bool mov = !strcmp(argv[1], "mov");
    if (ranged && write(STDOUT_FILENO, "D", 1) != 1) return INVALID;
    return probe ? list(input, mov) : extract(input, index, mov);
}
