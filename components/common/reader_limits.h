#ifndef READER_LIMITS_H
#define READER_LIMITS_H
#include <errno.h>
#include <seccomp.h>
#include <stdbool.h>
#include <stddef.h>
#include <sys/resource.h>
#include <unistd.h>

static bool limit(int resource, rlim_t value) {
    struct rlimit bound = { value, value };
    return setrlimit(resource, &bound) == 0;
}

static bool confine(rlim_t memory, rlim_t seconds, rlim_t file_bytes) {
    closefrom(3);
    if (!limit(RLIMIT_AS, memory) || !limit(RLIMIT_CPU, seconds)
        || !limit(RLIMIT_FSIZE, file_bytes) || !limit(RLIMIT_CORE, 0)) return false;
    scmp_filter_ctx filter = seccomp_init(SCMP_ACT_ERRNO(EPERM));
    if (!filter) return false;
    /* No syscall to open a path, create a socket, start a process or acquire new descriptors. */
    const int allowed[] = {
        SCMP_SYS(read), SCMP_SYS(pread64), SCMP_SYS(write), SCMP_SYS(lseek), SCMP_SYS(close),
        SCMP_SYS(fstat), SCMP_SYS(newfstatat), SCMP_SYS(brk), SCMP_SYS(mmap),
        SCMP_SYS(mremap), SCMP_SYS(munmap), SCMP_SYS(mprotect), SCMP_SYS(madvise),
        SCMP_SYS(clock_gettime), SCMP_SYS(gettimeofday), SCMP_SYS(getrandom),
        SCMP_SYS(futex), SCMP_SYS(rt_sigaction), SCMP_SYS(rt_sigprocmask),
        SCMP_SYS(rt_sigreturn), SCMP_SYS(getpid), SCMP_SYS(exit), SCMP_SYS(exit_group)
    };
    bool ok = true;
    for (size_t i = 0; i < sizeof(allowed)/sizeof(allowed[0]); i++) {
        if (seccomp_rule_add(filter, SCMP_ACT_ALLOW, allowed[i], 0) < 0) { ok = false; break; }
    }
    if (ok) ok = seccomp_load(filter) == 0;
    seccomp_release(filter);
    return ok;
}
#endif
