#include <errno.h>
#include <libproc.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/proc.h>
#include <sys/proc_info.h>

int main(int argc, char **argv) {
  char *end;
  if (argc != 2) return 2;
  long group = strtol(argv[1], &end, 10);
  if (*end || group <= 1 || group > INT_MAX) return 2;

  int capacity = 128;
  while (capacity <= 65536) {
    int size = capacity * sizeof(pid_t);
    pid_t *pids = malloc(size);
    if (!pids) return 1;
    errno = 0;
    int count = proc_listpids(PROC_PGRP_ONLY, (unsigned int)group, pids, size);
    if (count < 0 || (count == 0 && errno != 0)) {
      free(pids);
      return 1;
    }
    if (count < size) {
      for (int i = 0; i < count / (int)sizeof(pid_t); i++) {
        if (pids[i] <= 1) continue;
        struct proc_bsdinfo info;
        errno = 0;
        int bytes = proc_pidinfo(pids[i], PROC_PIDTBSDINFO, 0, &info, sizeof(info));
        if (bytes != sizeof(info)) {
          if (errno == ESRCH || errno == ENOENT) continue;
          free(pids);
          return 1;
        }
        if (info.pbi_pgid == group && info.pbi_status != SZOMB)
          printf("%u %u\n", info.pbi_pid, info.pbi_ppid);
      }
      free(pids);
      return ferror(stdout) ? 1 : 0;
    }
    free(pids);
    capacity *= 2;
  }
  return 1;
}
