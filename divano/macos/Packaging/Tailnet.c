// The parent passes an already-address-bound listening socket on fd 3.
// Refuse to enable it until Darwin has also pinned the interface index.
#include <arpa/inet.h>
#include <ifaddrs.h>
#include <net/if.h>
#include <netinet/in.h>
#include <string.h>
#include <sys/socket.h>

static int pin_interface(int fd, unsigned int index) {
    unsigned int actual = 0;
    socklen_t size = sizeof actual;
    return index != 0 &&
        setsockopt(fd, IPPROTO_IP, IP_BOUND_IF, &index, sizeof index) == 0 &&
        getsockopt(fd, IPPROTO_IP, IP_BOUND_IF, &actual, &size) == 0 &&
        size == sizeof actual && actual == index;
}

int main(int argc, char **argv) {
    if (argc == 2 && !strcmp(argv[1], "probe")) return 0;
    if (argc != 3 || strncmp(argv[1], "utun", 4) || !argv[1][4] ||
        strspn(argv[1]+4, "0123456789") != strlen(argv[1]+4)) return 1;
    struct in_addr expected;
    if (inet_pton(AF_INET,argv[2],&expected) != 1 ||
        (ntohl(expected.s_addr) & 0xffc00000u) != 0x64400000u) return 1;
    struct sockaddr_in local = {0};
    socklen_t size = sizeof local;
    int accepting = 0;
    socklen_t len = sizeof accepting;
    if (getsockname(3,(struct sockaddr *)&local,&size) ||
        size != sizeof local || local.sin_family != AF_INET ||
        local.sin_addr.s_addr != expected.s_addr || !local.sin_port ||
        getsockopt(3,SOL_SOCKET,SO_ACCEPTCONN,&accepting,&len) || !accepting) return 1;

    struct ifaddrs *list;
    if (getifaddrs(&list)) return 1;
    int matches = 0, up = 0;
    unsigned int flags = IFF_UP | IFF_RUNNING | IFF_POINTOPOINT;
    for (struct ifaddrs *it = list; it; it = it->ifa_next) {
        if (!it->ifa_addr || it->ifa_addr->sa_family != AF_INET ||
            ((struct sockaddr_in *)it->ifa_addr)->sin_addr.s_addr != expected.s_addr) continue;
        matches++;
        up = !strcmp(it->ifa_name,argv[1]) && (it->ifa_flags & flags) == flags;
    }
    freeifaddrs(list);
    return matches == 1 && up && pin_interface(3, if_nametoindex(argv[1])) ? 0 : 1;
}
