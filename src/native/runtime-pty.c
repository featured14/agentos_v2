#include <errno.h>
#include <poll.h>
#include <stdint.h>
#include <sys/wait.h>
#include <unistd.h>
#include <util.h>

static int write_all(int fd, const char *data, size_t size) {
  while (size) {
    ssize_t n = write(fd, data, size);
    if (n < 0 && errno == EINTR) continue;
    if (n <= 0) return -1;
    data += n;
    size -= (size_t)n;
  }
  return 0;
}

int main(int argc, char **argv) {
  int master, slave;
  struct winsize size = { .ws_row = 32, .ws_col = 160 };
  if (argc < 2 || openpty(&master, &slave, NULL, NULL, &size) < 0) return 1;
  pid_t child = fork();
  if (child < 0) return 1;
  if (child == 0) {
    close(master);
    for (int fd = 0; fd <= 2; fd++) {
      if (dup2(slave, fd) < 0) _exit(1);
    }
    if (slave > 2) close(slave);
    execv(argv[1], argv + 1);
    _exit(1);
  }
  close(slave);
  struct pollfd fds[] = {{master, POLLIN, 0}, {STDIN_FILENO, POLLIN, 0}};
  char buf[4096];
  for (;;) {
    int ready = poll(fds, 2, -1);
    if (ready < 0 && errno == EINTR) continue;
    if (ready < 0) break;
    if (fds[0].revents) {
      ssize_t n = read(master, buf, sizeof(buf));
      if (n <= 0 || write_all(STDOUT_FILENO, buf, (size_t)n) < 0) break;
    }
    if (fds[1].revents) {
      ssize_t n = read(STDIN_FILENO, buf, sizeof(buf));
      if (n <= 0 || write_all(master, buf, (size_t)n) < 0) break;
    }
  }
  close(master);
  int status;
  while (waitpid(child, &status, 0) < 0) {
    if (errno != EINTR) return 1;
  }
  return WIFEXITED(status) ? WEXITSTATUS(status) : 1;
}
