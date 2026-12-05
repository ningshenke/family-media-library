#ifndef READER_STYLED_SUBTITLE_H
#define READER_STYLED_SUBTITLE_H
#include <libavformat/avformat.h>

typedef struct StyledSubtitle StyledSubtitle;
/* Read only packaged fonts and the parent's optional verified script before confinement. */
StyledSubtitle *styled_resources(const char *script_path);
int styled_open(StyledSubtitle *s, AVFormatContext *media, int input_fd, int slot, const char *demuxer);
int styled_draw(StyledSubtitle *s, AVFrame *output, const AVFrame *source, int64_t ms);
#endif
