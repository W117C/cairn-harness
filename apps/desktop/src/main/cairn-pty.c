// Cairn 随包 PTY 助手（macOS）：替代开发期的 python3 桥，打包后不依赖系统 python。
// 协议与 pty-bridge.ts 一致：fd 0/1 为原始终端字节，fd 3 收换行 JSON {"cols":N,"rows":N}。
// 进程以登录 shell 启动；有界非阻塞队列避免大段粘贴与回显互相堵住。
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/select.h>
#include <sys/wait.h>
#include <termios.h>
#include <unistd.h>
#include <util.h>

#define LIMIT 65536
#define READ_BLOCK 8192

typedef struct {
  unsigned char *data;
  size_t len;
  size_t cap;
} Queue;

static int q_push(Queue *q, const unsigned char *src, size_t n) {
  if (q->len + n > q->cap) {
    size_t cap = q->cap == 0 ? 4096 : q->cap;
    while (cap < q->len + n) cap *= 2;
    unsigned char *next = realloc(q->data, cap);
    if (next == NULL) return -1;
    q->data = next;
    q->cap = cap;
  }
  memcpy(q->data + q->len, src, n);
  q->len += n;
  return 0;
}

static void q_consume(Queue *q, size_t n) {
  if (n >= q->len) {
    q->len = 0;
    return;
  }
  memmove(q->data, q->data + n, q->len - n);
  q->len -= n;
}

static void set_size(int fd, int cols, int rows) {
  struct winsize ws;
  memset(&ws, 0, sizeof ws);
  ws.ws_col = (unsigned short)cols;
  ws.ws_row = (unsigned short)rows;
  ioctl(fd, TIOCSWINSZ, &ws);
}

static int int_field(const char *line, const char *key, long *out) {
  const char *p = strstr(line, key);
  if (p == NULL) return 0;
  p += strlen(key);
  while (*p == ' ' || *p == '\t') p++;
  if (*p != ':') return 0;
  p++;
  while (*p == ' ' || *p == '\t') p++;
  if (*p < '0' || *p > '9') return 0;
  errno = 0;
  char *end = NULL;
  long v = strtol(p, &end, 10);
  if (errno != 0 || end == p) return 0;
  *out = v;
  return 1;
}

static void apply_control_line(const char *line, size_t len, int master) {
  char buf[512];
  if (len == 0 || len >= sizeof buf) return;
  memcpy(buf, line, len);
  buf[len] = '\0';
  long cols = 0;
  long rows = 0;
  if (int_field(buf, "\"cols\"", &cols) && int_field(buf, "\"rows\"", &rows)
      && cols > 0 && cols <= 65535 && rows > 0 && rows <= 65535) {
    set_size(master, (int)cols, (int)rows);
  }
}

int main(void) {
  signal(SIGPIPE, SIG_IGN);
  struct winsize ws;
  memset(&ws, 0, sizeof ws);
  ws.ws_col = 80;
  ws.ws_row = 24;
  int master = -1;
  pid_t pid = forkpty(&master, NULL, NULL, &ws);
  if (pid < 0) {
    perror("forkpty");
    return 1;
  }
  if (pid == 0) {
    close(3);
    const char *shell = getenv("SHELL");
    if (shell == NULL || *shell == '\0') shell = "/bin/zsh";
    execlp(shell, shell, "-l", (char *)NULL);
    _exit(127);
  }
  int flags = fcntl(master, F_GETFL);
  if (flags >= 0) fcntl(master, F_SETFL, flags | O_NONBLOCK);
  flags = fcntl(1, F_GETFL);
  if (flags >= 0) fcntl(1, F_SETFL, flags | O_NONBLOCK);

  Queue incoming = {0};
  Queue outgoing = {0};
  char control[4097];
  size_t control_len = 0;
  int stdin_open = 1;
  // 没有控制管道（例如手工从终端直接跑）时不 select 一个不存在的 fd。
  int control_open = fcntl(3, F_GETFL) >= 0;
  int master_open = 1;
  int exit_code = 0;

  while (master_open || outgoing.len > 0) {
    fd_set rd;
    fd_set wr;
    FD_ZERO(&rd);
    FD_ZERO(&wr);
    int maxfd = -1;
    if (control_open && master_open) { FD_SET(3, &rd); if (maxfd < 3) maxfd = 3; }
    if (stdin_open && master_open && incoming.len < LIMIT) { FD_SET(0, &rd); if (maxfd < 0) maxfd = 0; }
    if (master_open && outgoing.len < LIMIT) { FD_SET(master, &rd); if (master > maxfd) maxfd = master; }
    if (outgoing.len > 0) { FD_SET(1, &wr); if (maxfd < 1) maxfd = 1; }
    if (master_open && incoming.len > 0) { FD_SET(master, &wr); if (master > maxfd) maxfd = master; }
    int ready = select(maxfd + 1, &rd, &wr, NULL, NULL);
    if (ready < 0) {
      if (errno == EINTR) continue;
      exit_code = 1;
      break;
    }
    // 同一批里先处理尺寸，再转发命令，避免 stty/tui 先读到旧行列。
    if (control_open && FD_ISSET(3, &rd)) {
      char buf[4096];
      ssize_t n = read(3, buf, sizeof buf);
      if (n <= 0) {
        control_open = 0;
      } else {
        if (control_len + (size_t)n > sizeof control - 1) control_len = 0;
        memcpy(control + control_len, buf, (size_t)n);
        control_len += (size_t)n;
        size_t start = 0;
        for (size_t i = 0; i < control_len; i++) {
          if (control[i] == '\n') {
            apply_control_line(control + start, i - start, master);
            start = i + 1;
          }
        }
        if (start > 0) {
          memmove(control, control + start, control_len - start);
          control_len -= start;
        }
      }
    }
    if (FD_ISSET(0, &rd)) {
      unsigned char buf[READ_BLOCK];
      size_t room = LIMIT - incoming.len;
      size_t want = room < sizeof buf ? room : sizeof buf;
      ssize_t n = read(0, buf, want);
      if (n > 0) {
        if (q_push(&incoming, buf, (size_t)n) != 0) { exit_code = 1; break; }
      } else if (n == 0 || (errno != EAGAIN && errno != EINTR)) {
        stdin_open = 0;
      }
    }
    if (master_open && FD_ISSET(master, &rd)) {
      unsigned char buf[READ_BLOCK];
      size_t room = LIMIT - outgoing.len;
      size_t want = room < sizeof buf ? room : sizeof buf;
      ssize_t n = read(master, buf, want);
      if (n > 0) {
        if (q_push(&outgoing, buf, (size_t)n) != 0) { exit_code = 1; break; }
      } else if (n == 0 || (errno != EAGAIN && errno != EINTR)) {
        // EIO 表示子进程关闭了 PTY 从端。
        master_open = 0;
        incoming.len = 0;
      }
    }
    if (FD_ISSET(1, &wr)) {
      ssize_t n = write(1, outgoing.data, outgoing.len);
      if (n > 0) q_consume(&outgoing, (size_t)n);
      else if (n < 0 && errno != EAGAIN && errno != EINTR) { exit_code = 1; break; }
    }
    if (master_open && FD_ISSET(master, &wr)) {
      ssize_t n = write(master, incoming.data, incoming.len);
      if (n > 0) q_consume(&incoming, (size_t)n);
      else if (n < 0 && errno != EAGAIN && errno != EINTR) {
        master_open = 0;
        incoming.len = 0;
      }
    }
    if (!stdin_open && !control_open) break;
  }
  close(master);
  int status = 0;
  if (waitpid(pid, &status, 0) >= 0) {
    if (WIFEXITED(status)) exit_code = WEXITSTATUS(status);
    else if (WIFSIGNALED(status)) exit_code = 128 + WTERMSIG(status);
  }
  return exit_code;
}
