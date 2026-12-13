/* Bound this single-purpose child before it reads any media bytes. */
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <fcntl.h>
#include <io.h>
#include "reader_limits.h"

bool confine(uint64_t memory, unsigned seconds, uint64_t file_bytes) {
    if (!file_bytes || _setmode(0, _O_BINARY) < 0 || _setmode(1, _O_BINARY) < 0)
        return false;
    SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX);
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = {0};
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_ACTIVE_PROCESS |
        JOB_OBJECT_LIMIT_PROCESS_MEMORY | JOB_OBJECT_LIMIT_PROCESS_TIME;
    limits.BasicLimitInformation.ActiveProcessLimit = 1;
    limits.BasicLimitInformation.PerProcessUserTimeLimit.QuadPart = seconds * 10000000LL;
    limits.ProcessMemoryLimit = memory;
    /* Keep the handle alive until process exit. Output limits are enforced in
       the muxer's write callback and in the caption writer respectively. */
    HANDLE job = CreateJobObjectW(NULL, NULL);
    return job && SetInformationJobObject(job, JobObjectExtendedLimitInformation,
                                        &limits, sizeof(limits)) &&
           AssignProcessToJobObject(job, GetCurrentProcess());
}
