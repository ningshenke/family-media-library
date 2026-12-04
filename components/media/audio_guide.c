/* Emit NUL-terminated UTF-8 fields: lyrics, then millisecond/title pairs. */
#define _GNU_SOURCE
#define _FILE_OFFSET_BITS 64
#include "reader_limits.h"
#include "matroska_input.h"
#include <inttypes.h>
#include <stdio.h>
#include <string.h>
#include <strings.h>

static const char *lyrics(const AVDictionary *tags) {
    const AVDictionaryEntry *tag = NULL;
    while ((tag = av_dict_get(tags, "", tag, AV_DICT_IGNORE_SUFFIX))) {
        if ((!strcasecmp(tag->key, "lyrics") || !strncasecmp(tag->key, "lyrics-", 7) ||
             !strcasecmp(tag->key, "unsyncedlyrics")) && *tag->value &&
            strnlen(tag->value, 65537) <= 65536) return tag->value;
    }
    return NULL;
}

int main(int argc, char **argv) {
    if (argc != 2 || !confine(256u * 1024 * 1024, 5, 512 * 1024)) return 2;
    av_log_set_level(AV_LOG_QUIET);
    int fd = STDIN_FILENO;
    AVFormatContext *media = open_media(&fd, argv[1]);
    if (!media) return 2;
    const char *text = lyrics(media->metadata);
    for (unsigned i = 0; !text && i < media->nb_streams; i++)
        if (media->streams[i]->codecpar->codec_type == AVMEDIA_TYPE_AUDIO)
            text = lyrics(media->streams[i]->metadata);
    if (text) fputs(text, stdout);
    putchar(0);
    for (unsigned i = 0; i < media->nb_chapters && i < 1024; i++) {
        AVChapter *ch = media->chapters[i];
        if (ch->start < 0 || ch->time_base.num <= 0 || ch->time_base.den <= 0) continue;
        int64_t ms = av_rescale_q(ch->start, ch->time_base, (AVRational){1,1000});
        if (ms < 0 || ms > INT64_C(31536000000)) continue;
        printf("%" PRId64 "%c", ms, 0);
        AVDictionaryEntry *title = av_dict_get(ch->metadata, "title", NULL, 0);
        if (title && strnlen(title->value, 321) <= 320) fputs(title->value, stdout);
        putchar(0);
    }
    return fflush(stdout) || ferror(stdout) ? 2 : 0;
}
