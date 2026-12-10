// The `agentos` MCP stdio helper the runtime CLIs launch. It forwards each
// JSON-RPC line from stdin to the turn's loopback bridge with the turn's
// bearer token and prints the reply. Native, so no separate Node install is
// needed; it links only libSystem, which Seatbelt already allows.
#include <arpa/inet.h>
#include <netinet/in.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <unistd.h>

#define MAX_LINE 65536
#define MAX_REPLY (16 * 1024 * 1024)

static int send_all(int fd, const char *data, size_t size) {
  while (size) {
    ssize_t sent = send(fd, data, size, 0);
    if (sent <= 0) return -1;
    data += sent;
    size -= (size_t)sent;
  }
  return 0;
}

// Returns the HTTP status, or -1. On 200 the body is left in *body.
static int post(int port, const char *token, const char *line, size_t size,
                char **body, size_t *body_size) {
  int fd = socket(AF_INET, SOCK_STREAM, 0);
  if (fd < 0) return -1;
  struct timeval timeout = {35, 0};
  setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof(timeout));
  setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof(timeout));
  struct sockaddr_in address = {0};
  address.sin_family = AF_INET;
  address.sin_port = htons((unsigned short)port);
  address.sin_addr.s_addr = htonl(0x7f000001); // 127.0.0.1
  char head[512];
  // HTTP/1.0: the reply is delimited by the connection closing.
  int head_size = snprintf(head, sizeof(head),
                           "POST /mcp HTTP/1.0\r\nHost: 127.0.0.1:%d\r\n"
                           "Authorization: Bearer %s\r\n"
                           "Content-Type: application/json\r\n"
                           "Content-Length: %zu\r\n\r\n",
                           port, token, size);
  char *reply = NULL;
  size_t used = 0;
  int status = -1;
  if (connect(fd, (struct sockaddr *)&address, sizeof(address)) ||
      head_size <= 0 || (size_t)head_size >= sizeof(head) ||
      send_all(fd, head, (size_t)head_size) || send_all(fd, line, size))
    goto done;
  reply = malloc(MAX_REPLY + 1);
  if (!reply) goto done;
  for (;;) {
    ssize_t got = recv(fd, reply + used, MAX_REPLY - used, 0);
    if (got < 0) goto done;
    if (got == 0) break;
    used += (size_t)got;
    if (used == MAX_REPLY) goto done;
  }
  reply[used] = '\0';
  int code;
  if (sscanf(reply, "HTTP/1.%*d %3d", &code) != 1) goto done;
  char *start = strstr(reply, "\r\n\r\n");
  if (!start) goto done;
  status = code;
  if (code == 200) {
    *body_size = used - (size_t)(start + 4 - reply);
    memmove(reply, start + 4, *body_size);
    *body = reply;
    reply = NULL;
  }
done:
  free(reply);
  close(fd);
  return status;
}

int main(void) {
  signal(SIGPIPE, SIG_IGN);
  const char *url = getenv("AGENTOS_TOOLS_URL");
  const char *token = getenv("AGENTOS_TOOLS_TOKEN");
  int port = 0, end = 0;
  if (!url || sscanf(url, "http://127.0.0.1:%5d/mcp%n", &port, &end) != 1 ||
      url[end] != '\0' || port <= 0 || port > 65535 || !token ||
      strlen(token) != 64 || strspn(token, "0123456789abcdef") != 64)
    return 1;
  // One line plus an optional "\r" before its "\n". A longer line ends the
  // session at the first byte past the limit, without reading any further.
  static char line[MAX_LINE + 1];
  for (;;) {
    size_t size = 0;
    int c;
    while ((c = getchar()) != EOF && c != '\n') {
      if (size == MAX_LINE + 1 || (size == MAX_LINE && c != '\r')) return 0;
      line[size++] = (char)c;
    }
    if (c == EOF && size == 0) break;
    if (size && line[size - 1] == '\r') size--;
    char *body = NULL;
    size_t body_size = 0;
    int status = post(port, token, line, size, &body, &body_size);
    if (status == 200) {
      int failed = fwrite(body, 1, body_size, stdout) != body_size ||
                   fputc('\n', stdout) == EOF || fflush(stdout);
      free(body);
      if (failed) break;
    } else if (status != 204) {
      break;
    }
  }
  return 0;
}
