/* Convert a seekable Matroska stdin to seekable MP4 stdout. The parent owns both files. */
#define _GNU_SOURCE
#define _FILE_OFFSET_BITS 64
#include "reader_limits.h"
#include "matroska_input.h"
#include "audio_convert.h"
#include "video_convert.h"
#include <libavformat/avformat.h>
#include <libavutil/mem.h>
#include <libavutil/pixfmt.h>
#include <signal.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdlib.h>
#include <sys/stat.h>

enum { INVALID = 2, CODEC = 3, LIMIT = 4, UNAVAILABLE = 5, OUTPUT_FULL = 6, ENCODER_UNAVAILABLE = 7 };

static bool media_error;

static int mux_error(int error) {
    if (error == AVERROR(EFBIG)) return OUTPUT_FULL;
    if (error == AVERROR(ENOSPC) || error == AVERROR(ENOMEM)) return LIMIT;
    return INVALID;
}

static void note_error(void *ctx, int level, const char *fmt, va_list args) {
    (void)ctx; (void)fmt; (void)args;
    if (level <= AV_LOG_ERROR) media_error = true;
}

#ifdef _WIN32
static int64_t output_limit;
#endif

static int push(void *opaque, uint8_t *buf, int size) {
#ifdef _WIN32
    int64_t at = _telli64(*(int *)opaque);
    if (at < 0) return AVERROR(EIO);
    if (size > output_limit - at) return AVERROR(EFBIG);
#endif
    int done = 0;
    while (done < size) {
        ssize_t n = write(*(int *)opaque, buf + done, size - done);
        if (n <= 0) return AVERROR(n < 0 ? errno : EIO);
        done += (int)n;
    }
    return size;
}

static int64_t seek_file(void *opaque, int64_t offset, int whence) {
    int fd = *(int *)opaque;
#ifdef _WIN32
    int64_t pos = whence == AVSEEK_SIZE ? _filelengthi64(fd)
        : _lseeki64(fd, offset, whence & ~AVSEEK_FORCE);
    if (pos > output_limit) return AVERROR(EFBIG);
#else
    if (whence == AVSEEK_SIZE) {
        struct stat st;
        return fstat(fd, &st) == 0 ? st.st_size : AVERROR(errno);
    }
    off_t pos = lseek(fd, offset, whence & ~AVSEEK_FORCE);
#endif
    return pos < 0 ? AVERROR(errno) : pos;
}

static AVIOContext *output_io(int *fd) {
    const int size = 64 * 1024;
    uint8_t *buffer = av_malloc(size);
    if (!buffer) return NULL;
    AVIOContext *ctx = avio_alloc_context(buffer, size, 1, fd, NULL, push, seek_file);
    if (!ctx) av_free(buffer);
    return ctx;
}

static int configure_tracks(AVFormatContext *input, AVFormatContext *output, int *map, int audio, AudioConvert *convert, VideoConvert *video, bool encode, bool modern) {
    if (audio >= 0 && ((unsigned)audio >= input->nb_streams ||
        input->streams[audio]->codecpar->codec_type != AVMEDIA_TYPE_AUDIO)) return CODEC;
    unsigned videos = 0;
    for (unsigned i = 0; i < input->nb_streams; ++i) {
        AVStream *src = input->streams[i];
        AVCodecParameters *codec = src->codecpar;
        map[i] = -1;
        if (src->disposition & AV_DISPOSITION_ATTACHED_PIC) continue;
        if (codec->codec_type == AVMEDIA_TYPE_VIDEO) {
            bool avc = codec->codec_id == AV_CODEC_ID_H264 &&
                (codec->format == AV_PIX_FMT_YUV420P || codec->format == AV_PIX_FMT_YUVJ420P);
            bool mp4_codec = modern && (codec->codec_id == AV_CODEC_ID_HEVC ||
                codec->codec_id == AV_CODEC_ID_VP9 || codec->codec_id == AV_CODEC_ID_AV1);
            if (++videos > 1 || (!encode && !avc && !mp4_codec)) return CODEC;
        } else if (codec->codec_type == AVMEDIA_TYPE_AUDIO) {
            if (audio >= 0 && (unsigned)audio != i) continue;
            if (codec->codec_id != AV_CODEC_ID_AAC && audio < 0) return CODEC;
        } else continue;
        AVStream *dst = avformat_new_stream(output, NULL);
        if (!dst) return LIMIT;
        if (codec->codec_type == AVMEDIA_TYPE_VIDEO && encode) {
            int result = video_convert_open(video, src, dst, output);
#ifdef _WIN32
            if (result == AVERROR_ENCODER_NOT_FOUND) return ENCODER_UNAVAILABLE;
#endif
            if (result < 0) return CODEC;
        } else if (codec->codec_type == AVMEDIA_TYPE_AUDIO && codec->codec_id != AV_CODEC_ID_AAC) {
            if (audio_convert_open(convert, src, dst, output) < 0) return CODEC;
        } else {
            if (avcodec_parameters_copy(dst->codecpar, codec) < 0) return LIMIT;
            dst->time_base = src->time_base;
        }
        dst->codecpar->codec_tag = (!encode && codec->codec_id == AV_CODEC_ID_HEVC) ? MKTAG('h','v','c','1') : 0;
        dst->avg_frame_rate = src->avg_frame_rate;
        dst->sample_aspect_ratio = src->sample_aspect_ratio;
        dst->disposition = src->disposition;
        if (audio >= 0 && (unsigned)audio == i) dst->disposition |= AV_DISPOSITION_DEFAULT;
        AVDictionaryEntry *language = av_dict_get(src->metadata, "language", NULL, 0);
        if (language && av_dict_set(&dst->metadata, "language", language->value, 0) < 0) return LIMIT;
        map[i] = dst->index;
    }
    return videos == 1 ? 0 : CODEC;
}

int poster_frame(const char *value, const char *format);

int main(int argc, char **argv) {
    if (argc==4 && !strcmp(argv[1],"poster")) return poster_frame(argv[2],argv[3]);
    char *end;
    if (argc != 4 && argc != 5) return UNAVAILABLE;
    bool encode = !strcmp(argv[2], "h264"), modern = !strcmp(argv[2], "copy");
    int picture = -1;
    if (!strncmp(argv[2], "picture-", 8)) {
        unsigned long slot = strtoul(argv[2]+8, &end, 10);
        if (!argv[2][8] || *end || slot >= MAX_STREAMS || strcmp(argv[3],"matroska")) return CODEC;
        picture = (int)slot;
        encode = true;
    }
    bool styled_file = !strncmp(argv[2],"ass-file-",9) && strlen(argv[2]+9)==64;
    int styled_slot = -1;
    if (!strncmp(argv[2],"ass-track-",10)) {
        unsigned long slot = strtoul(argv[2]+10,&end,10);
        if (!argv[2][10] || *end || slot>=MAX_STREAMS) return CODEC;
        styled_slot = (int)slot;
    }
    if (styled_file || styled_slot>=0) encode=true;
    if (!encode && !modern && strcmp(argv[2], "remux")) return UNAVAILABLE;
    if (strcmp(argv[3], "mov") && strcmp(argv[3], "matroska")) return UNAVAILABLE;
    unsigned long long budget = strtoull(argv[1], &end, 10);
    if (!budget || *end || budget > (1ULL << 40)) return UNAVAILABLE;
    int audio = -1;
    if (argc == 5) {
        unsigned long slot = strtoul(argv[4], &end, 10);
        if (!*argv[4] || *end || slot >= MAX_STREAMS) return CODEC;
        audio = (int)slot;
    }
    unsigned long seconds = 300;
    const char *deadline = getenv("READER_AUDIO_CPU_SECONDS");
    if (deadline) {
        seconds = strtoul(deadline, &end, 10);
        if (*end || seconds < 10 || seconds > 7200) return UNAVAILABLE;
    }
#ifdef _WIN32
    output_limit = (int64_t)budget;
    if (styled_file || styled_slot >= 0) return UNAVAILABLE;
#else
    StyledSubtitle *styled=NULL;
    if (styled_file || styled_slot>=0) {
        const char *script=styled_file?getenv("READER_ASS_SCRIPT"):NULL;
        if ((styled_file && !script) || !(styled=styled_resources(script))) return UNAVAILABLE;
    }
    signal(SIGXFSZ, SIG_IGN);
#endif
    if (!confine(1024ULL * 1024 * 1024, seconds, budget)) return UNAVAILABLE;
    av_log_set_level(AV_LOG_ERROR);
    av_log_set_callback(note_error);
    int in_fd = STDIN_FILENO, out_fd = STDOUT_FILENO;
    AVFormatContext *input = open_media(&in_fd, argv[3]), *output = NULL;
    if (!input || avformat_find_stream_info(input, NULL) < 0 || input->nb_streams > MAX_STREAMS) return INVALID;
    if (avformat_alloc_output_context2(&output, NULL, "mp4", NULL) < 0) return UNAVAILABLE;
    if (!(output->pb = output_io(&out_fd))) return LIMIT;
    output->flags |= AVFMT_FLAG_CUSTOM_IO | AVFMT_FLAG_BITEXACT;
    int map[MAX_STREAMS];
    AudioConvert convert = {0};
    VideoConvert video = {0};
    if (picture >= 0 && !(video.subtitles = picture_subtitle_open(in_fd,(unsigned)picture))) return CODEC;
#ifndef _WIN32
    if (styled && styled_open(styled,input,in_fd,styled_slot,argv[3])<0) return CODEC;
    video.styled = styled;
#endif
    int result = configure_tracks(input, output, map, audio, &convert, &video, encode, modern);
    if (result) return result;
    if (avformat_write_header(output, NULL) < 0) return INVALID;
    AVPacket *pkt = av_packet_alloc();
    if (!pkt) return LIMIT;
    bool video_packet = false, audio_packet = false;
    int ret;
    while ((ret = av_read_frame(input, pkt)) >= 0) {
        if (pkt->stream_index < 0 || (unsigned)pkt->stream_index >= input->nb_streams) return INVALID;
        int index = pkt->stream_index;
        if (map[index] >= 0) {
            if (pkt->flags & AV_PKT_FLAG_CORRUPT) return INVALID;
            AVStream *src = input->streams[index];
            AVStream *dst = output->streams[map[index]];
            audio_packet |= index == audio;
            video_packet |= src->codecpar->codec_type == AVMEDIA_TYPE_VIDEO;
            if (video.input == src) {
                ret = video_convert_packet(&video, pkt);
            } else if (convert.input == src) {
                ret = audio_convert_packet(&convert, pkt);
            } else {
                av_packet_rescale_ts(pkt, src->time_base, dst->time_base);
                pkt->stream_index = dst->index;
                pkt->pos = -1;
                ret = av_interleaved_write_frame(output, pkt);
            }
            if (ret < 0) return mux_error(ret);
        }
        av_packet_unref(pkt);
    }
    if (ret != AVERROR_EOF || !video_packet || (audio >= 0 && !audio_packet) || media_error) return INVALID;
    if (video.input) {
        ret = video_convert_finish(&video);
        if (ret < 0) return mux_error(ret);
        if (media_error) return INVALID;
    }
    if (convert.input) {
        ret = audio_convert_finish(&convert);
        if (ret < 0) return mux_error(ret);
        if (media_error) return INVALID;
    }
    ret = av_write_trailer(output);
    if (ret < 0) return mux_error(output->pb->error ? output->pb->error : ret);
    avio_flush(output->pb);
    return output->pb->error ? mux_error(output->pb->error) : 0;
}
