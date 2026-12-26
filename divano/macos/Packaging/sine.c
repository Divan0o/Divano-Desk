// This helper is signed with the app. No bearer material in argv, stdout,
// environment, shell history or desktop packets. One request per connection.
#include <sys/socket.h>
#include <sys/un.h>
#include <sys/stat.h>
#include <unistd.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <signal.h>
#include <limits.h>

static int same_user(int fd) {
    uid_t uid;
    gid_t gid;
    return getpeereid(fd, &uid, &gid) == 0 && uid == geteuid();
}
static int send_all(int fd, const char *p, size_t count) {
    while (count) {
        ssize_t sent = write(fd, p, count);
        if (sent <= 0) return 0;
        count -= (size_t)sent;
        p += sent;
    }
    return 1;
}
static int invoke(int argc, char **argv) {
    if (argc < 2 || argc > 4 || isatty(STDIN_FILENO)) return 1;
    const char *home = getenv("HOME");
    if (!home || *home != '/') return 1;
    struct sockaddr_un addr = { .sun_family = AF_UNIX };
    int n = snprintf(addr.sun_path, sizeof(addr.sun_path),
        "%s/Library/Application Support/Divano Desk T3/sine-daemon/sine.sock",home);
    struct stat st;
    if (n <= 0) return 1;
    if ((size_t)n >= sizeof(addr.sun_path)) {
        char vault[PATH_MAX], dir[sizeof(addr.sun_path)];
        n = snprintf(vault,sizeof(vault),"%s/Library/Application Support/Divano Desk T3/sine-daemon",home);
        if (n <= 0 || (size_t)n >= sizeof(vault) || lstat(vault,&st) || !S_ISDIR(st.st_mode) ||
            st.st_uid != geteuid() || (st.st_mode & 07777) != 0700) return 1;
        n = snprintf(dir,sizeof(dir),"/private/tmp/sine-%u-%llu-%llu",(unsigned)geteuid(),
            (unsigned long long)st.st_dev,(unsigned long long)st.st_ino);
        if (n <= 0 || (size_t)n >= sizeof(dir) || lstat(dir,&st) || !S_ISDIR(st.st_mode) ||
            st.st_uid != geteuid() || (st.st_mode & 07777) != 0700) return 1;
        n = snprintf(addr.sun_path,sizeof(addr.sun_path),"%s/sine.sock",dir);
        if (n <= 0 || (size_t)n >= sizeof(addr.sun_path)) return 1;
    }
    if (lstat(addr.sun_path,&st) || !S_ISSOCK(st.st_mode) ||
        st.st_uid != geteuid() || (st.st_mode & 0777) != 0600) return 1;
    int fd = socket(AF_UNIX,SOCK_STREAM,0);
    if (fd < 0 || connect(fd,(struct sockaddr *)&addr,sizeof(addr)) || !same_user(fd)) return 1;
    char line[160];
    if (!fgets(line,sizeof(line),stdin)) return 1;
    size_t len = strcspn(line,"\r\n");
    if (len != 101 || !send_all(fd,line,len)) return 1;
    memset_s(line,sizeof(line),0,sizeof(line));
    for (int i=1;i<argc;i++) {
        if (!*argv[i] || strspn(argv[i],"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-") != strlen(argv[i]) ||
            strlen(argv[i]) > 64 || !send_all(fd," ",1) || !send_all(fd,argv[i],strlen(argv[i]))) return 1;
    }
    if (!send_all(fd,"\n",1)) return 1;
    FILE *reply = fdopen(fd,"r");
    if (!reply || !fgets(line,sizeof(line),reply) || strncmp(line,"ok ",3)) return 1;
    if (strspn(line+3,"abcdefghijklmnopqrstuvwxyz0123456789_-\n") != strlen(line+3)) return 1;
    fputs(line+3,stdout);
    return 0;
}
int main(int argc,char **argv) {
    if (argc==2 && !strcmp(argv[1],"--peer")) {
        if (!same_user(STDIN_FILENO)) return 1;
        printf("%u\n",(unsigned)geteuid());
        return 0;
    }
    signal(SIGPIPE,SIG_IGN);
    alarm(5);
    return invoke(argc,argv);
}
