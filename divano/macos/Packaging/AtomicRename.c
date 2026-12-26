// Mac-only, unprivileged atomic rename. Both directories must be opened by
// the parent. No path traversal, filesystem discovery or command execution.
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static int app(const char *name) {
    return !strcmp(name, "Sine.app") || !strcmp(name, "Divano Desk.app");
}

static int owned(int dir, const char *name, int bundle) {
    struct stat st;
    if (fstatat(dir, name, &st, AT_SYMLINK_NOFOLLOW) || st.st_uid != geteuid()) return 0;
    if (bundle) return S_ISDIR(st.st_mode);
    return S_ISREG(st.st_mode) && st.st_nlink == 1 && !(st.st_mode & 0111);
}

static int stage(const char *s) {
    // .memory-<action uuid>.tmp
    return strlen(s) == 48 && !strncmp(s, ".memory-", 8) &&
        strspn(s + 8, "abcdef0123456789-") == 36 && !strcmp(s + 44, ".tmp");
}

int main(int argc, char **argv) {
    if (geteuid() != getuid()) return 1;
    if (argc == 2 && !strcmp(argv[1], "probe")) return 0;
    if (argc != 4) return 1;
    const int swap = !strcmp(argv[1], "exchange");
    if (!swap && strcmp(argv[1], "exclusive")) return 1;
    struct stat from, to;
    if (fstat(3, &from) || fstat(4, &to) ||
        !S_ISDIR(from.st_mode) || !S_ISDIR(to.st_mode) ||
        from.st_uid != geteuid() || to.st_uid != geteuid()) return 1;
    const int bundle = app(argv[2]) && app(argv[3]);
    if (!bundle) {
        if (from.st_dev != to.st_dev || from.st_ino != to.st_ino ||
            (from.st_mode & 07777) != 0700 || !stage(argv[2]) ||
            (strcmp(argv[3], "MEMORY.md") && strcmp(argv[3], "EXPERIENCE.md"))) return 1;
    }
    if (!owned(3, argv[2], bundle) || (swap && !owned(4, argv[3], bundle))) return 1;
    return renameatx_np(3, argv[2], 4, argv[3], swap ? RENAME_SWAP : RENAME_EXCL) == 0 ? 0 : 1;
}
