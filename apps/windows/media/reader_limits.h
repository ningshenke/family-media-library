#ifndef READER_WINDOWS_LIMITS_H
#define READER_WINDOWS_LIMITS_H
#include <stdbool.h>
#include <stdint.h>
bool confine(uint64_t memory, unsigned seconds, uint64_t file_bytes);
#endif
