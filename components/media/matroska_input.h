#ifndef READER_MATROSKA_INPUT_H
#define READER_MATROSKA_INPUT_H
#include <errno.h>
#include <libavformat/avformat.h>
#include <libavutil/mem.h>
#include <sys/stat.h>
#include <unistd.h>

enum { MAX_STREAMS = 64 };

static int pull(void *opaque, uint8_t *buf, int size) {
    ssize_t n = read(*(int *)opaque, buf, size);
    return n > 0 ? (int)n : n == 0 ? AVERROR_EOF : AVERROR(errno);
}

static int64_t seek_file(void *opaque, int64_t offset, int whence) {
    int fd = *(int *)opaque;
    if (whence == AVSEEK_SIZE) {
        struct stat st;
        return fstat(fd, &st) == 0 ? st.st_size : AVERROR(errno);
    }
    off_t pos = lseek(fd, offset, whence & ~AVSEEK_FORCE);
    return pos < 0 ? AVERROR(errno) : pos;
}

static AVFormatContext *open_media(int *fd, const char *demuxer) {
    if (lseek(*fd, 0, SEEK_SET) < 0) return NULL;
    AVFormatContext *input = avformat_alloc_context();
    uint8_t *buffer = av_malloc(64 * 1024);
    if (!input || !buffer) return NULL;
    input->pb = avio_alloc_context(buffer, 64 * 1024, 0, fd, pull, NULL, seek_file);
    if (!input->pb) return NULL;
    input->flags |= AVFMT_FLAG_CUSTOM_IO;
    input->max_streams = MAX_STREAMS;
    const AVInputFormat *format = av_find_input_format(demuxer);
    if (!format || avformat_open_input(&input, NULL, format, NULL) < 0 ||
        input->nb_streams > MAX_STREAMS) return NULL;
    return input;
}
#endif
