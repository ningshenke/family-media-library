#ifndef READER_MATROSKA_INPUT_H
#define READER_MATROSKA_INPUT_H
#include <errno.h>
#include <libavformat/avformat.h>
#include <libavutil/mem.h>
#include <sys/stat.h>
#include <unistd.h>
#ifdef _WIN32
#include <io.h>
#endif

enum { MAX_STREAMS = 64 };

/* Independent logical positions let the subtitle reader look ahead of reordered video. */
typedef struct { int fd; int64_t offset, size; } MediaInput;

static int pull(void *opaque, uint8_t *buf, int size) {
    MediaInput *in = opaque;
#ifdef _WIN32
    /* Both demuxers are driven synchronously on the same worker thread. */
    if (_lseeki64(in->fd, in->offset, SEEK_SET) < 0) return AVERROR(errno);
    int n = _read(in->fd, buf, size);
#else
    ssize_t n = pread(in->fd, buf, size, in->offset);
#endif
    if (n <= 0) return n == 0 ? AVERROR_EOF : AVERROR(errno);
    in->offset += n;
    return (int)n;
}

static int64_t seek_input(void *opaque, int64_t offset, int whence) {
    MediaInput *in = opaque;
    whence &= ~AVSEEK_FORCE;
    if (whence == AVSEEK_SIZE) return in->size;
    if (whence != SEEK_CUR && whence != SEEK_END && whence != SEEK_SET) return AVERROR(EINVAL);
    int64_t base = whence == SEEK_CUR ? in->offset : whence == SEEK_END ? in->size : 0;
    if (offset < -base || offset > in->size - base) return AVERROR(EINVAL);
    return in->offset = base + offset;
}

static AVFormatContext *open_input(MediaInput *in, const char *demuxer,
                                   int (*read_bytes)(void *, uint8_t *, int)) {
    AVFormatContext *input = avformat_alloc_context();
    uint8_t *buffer = av_malloc(64 * 1024);
    if (!input || !buffer) return NULL;
    input->pb = avio_alloc_context(buffer, 64 * 1024, 0, in, read_bytes, NULL, seek_input);
    if (!input->pb) return NULL;
    input->flags |= AVFMT_FLAG_CUSTOM_IO;
    input->max_streams = MAX_STREAMS;
    const AVInputFormat *format = av_find_input_format(demuxer);
    if (!format || avformat_open_input(&input, NULL, format, NULL) < 0 ||
        input->nb_streams > MAX_STREAMS) return NULL;
    return input;
}

static AVFormatContext *open_media(int *fd, const char *demuxer) {
#ifdef _WIN32
    int64_t size = _filelengthi64(*fd);
    if (size < 0) return NULL;
#else
    struct stat st;
    if (fstat(*fd, &st) || !S_ISREG(st.st_mode) || st.st_size < 0) return NULL;
    int64_t size = st.st_size;
#endif
    MediaInput *in = av_mallocz(sizeof(*in));
    if (!in) return NULL;
    in->fd = *fd;
    in->size = size;
    return open_input(in, demuxer, pull);
}
#endif
