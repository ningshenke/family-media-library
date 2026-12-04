/* Read a seekable MOBI on stdin. The only output is a bounded stream of named parts. */
#define _GNU_SOURCE
#include <errno.h>
#include <mobi.h>
#include <seccomp.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/resource.h>
#include <unistd.h>

enum { INVALID = 2, PROTECTED = 3, LIMIT = 4, UNAVAILABLE = 5 };
static const size_t max_output = 96u * 1024 * 1024;
static size_t total, entries;

#include "reader_limits.h"

static int emit(const MOBIPart *part, const char *prefix) {
    for (; part; part = part->next) {
        if (!part->size) continue;
        if (++entries > 8192 || part->size > 16u * 1024 * 1024 || part->size > max_output-total) return LIMIT;
        MOBIFileMeta type = mobi_get_filemeta_by_type(part->type);
        char name[64];
        int n = type.type == T_OPF ? snprintf(name,sizeof(name),"content.opf") :
            snprintf(name,sizeof(name),"%s%05zu.%s",prefix,part->uid,type.extension);
        if (n <= 0 || (size_t)n >= sizeof(name) || !part->data) return INVALID;
        if (printf("%s %zu\n",name,part->size)<0 || fwrite(part->data,1,part->size,stdout)!=part->size) return LIMIT;
        total += part->size;
    }
    return 0;
}

int main(void) {
    if (!confine(480u * 1024 * 1024, 25, max_output + 1024 * 1024)) return UNAVAILABLE;
    MOBIData *doc = mobi_init();
    if (!doc || mobi_load_file(doc, stdin) != MOBI_SUCCESS) return INVALID;
    if (mobi_is_encrypted(doc) || (doc->next && mobi_is_encrypted(doc->next))) return PROTECTED;
    MOBIRawml *content = mobi_init_rawml(doc);
    if (!content || mobi_parse_rawml(content, doc) != MOBI_SUCCESS || !content->markup) return INVALID;
    int result = emit(content->markup,"part");
    /* Flow zero holds the raw markup already reconstructed into chapter documents. */
    if (!result && content->flow) result = emit(content->flow->next,"flow");
    if (!result) result = emit(content->resources,"resource");
    if (!result && (puts("END")<0 || fflush(stdout)!=0)) result = LIMIT;
    mobi_free_rawml(content);
    mobi_free(doc);
    return result;
}
