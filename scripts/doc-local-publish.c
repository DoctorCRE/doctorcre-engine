#include <CommonCrypto/CommonDigest.h>
#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <sys/param.h>

#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>

static bool same_directory(int fd, const char *device, const char *inode) {
    struct stat info;
    return fstat(fd, &info) == 0 && S_ISDIR(info.st_mode) &&
        (uintmax_t)info.st_dev == strtoumax(device, NULL, 10) &&
        (uintmax_t)info.st_ino == strtoumax(inode, NULL, 10);
}

static bool guarded(int root, int parent, char **args) {
    char root_path[MAXPATHLEN], parent_path[MAXPATHLEN];
    if (!same_directory(root, args[3], args[4]) ||
        !same_directory(parent, args[5], args[6]) ||
        fcntl(root, F_GETPATH, root_path) != 0 ||
        fcntl(parent, F_GETPATH, parent_path) != 0 || strcmp(root_path, args[1]) != 0 || strcmp(parent_path, args[12]) != 0)
        return false;
    size_t length = strlen(root_path);
    return strcmp(root_path, parent_path) == 0 ||
        (strncmp(root_path, parent_path, length) == 0 &&
         (root_path[length - 1] == '/' || parent_path[length] == '/'));
}

static int open_parent(int root, char *relative, char **leaf) {
    int parent = dup(root);
    char *segment;
    while ((segment = strsep(&relative, "/")) != NULL) {
        if (*segment == '\0' || strcmp(segment, ".") == 0 || strcmp(segment, "..") == 0) {
            close(parent);
            return -1;
        }
        if (!relative) {
            *leaf = segment;
            return parent;
        }
        int next = openat(parent, segment, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
        close(parent);
        if (next < 0) return -1;
        parent = next;
    }
    close(parent);
    return -1;
}

static bool transfer(int input, int output, const char *digest, uintmax_t count) {
    CC_SHA256_CTX hash;
    unsigned char bytes[16384], result[CC_SHA256_DIGEST_LENGTH];
    char hex[2 * CC_SHA256_DIGEST_LENGTH + 1];
    CC_SHA256_Init(&hash);
    for (;;) {
        ssize_t length = read(input, bytes, sizeof bytes);
        if (length < 0 && errno == EINTR) continue;
        if (length < 0 || (uintmax_t)length > count) return false;
        if (length == 0) break;
        count -= length;
        CC_SHA256_Update(&hash, bytes, (CC_LONG)length);
        if (output >= 0) {
            for (ssize_t offset = 0; offset < length;) {
                ssize_t written = write(output, bytes + offset, (size_t)(length - offset));
                if (written < 0 && errno == EINTR) continue;
                if (written <= 0) return false;
                offset += written;
            }
        }
    }
    CC_SHA256_Final(result, &hash);
    for (size_t i = 0; i < sizeof result; ++i) snprintf(hex + i * 2, 3, "%02x", result[i]);
    return count == 0 && strcmp(digest, hex) == 0;
}

static const char *recover(int parent, const char *leaf, FILE *intent, char **args) {
    uintmax_t device, inode;
    char digest[65];
    uintmax_t count;
    if (parent < 0 || fscanf(intent, "%ju %ju %64s %ju", &device, &inode, digest, &count) != 4 ||
        strcmp(digest, args[7]) != 0 || count != strtoumax(args[8], NULL, 10))
        return "receipt_pending";
    size_t path_length = strlen(args[2]);
    char path[MAXPATHLEN * 2];
    if (path_length >= sizeof path || fgetc(intent) != '\n' ||
        fread(path, 1, path_length + 1, intent) != path_length ||
        memcmp(path, args[2], path_length) != 0) return "receipt_pending";
    int file = openat(parent, leaf, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    struct stat info;
    bool matched = file >= 0 && fstat(file, &info) == 0 && S_ISREG(info.st_mode) &&
        (uintmax_t)info.st_dev == device && (uintmax_t)info.st_ino == inode &&
        transfer(file, -1, digest, count);
    if (file >= 0) close(file);
    if (!matched) return "receipt_pending";
    printf("saved %ju %ju\n", device, inode);
    return NULL;
}

static const char *publish(char **args) {
    const char *operation = args[10];
    int journal = open(args[9], O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
    if (journal < 0 || flock(3, LOCK_EX) != 0) return "receipt_pending";
    char receipt[64];
    snprintf(receipt, sizeof receipt, "%s.receipt", operation);
    struct stat existing;
    if (fstatat(journal, receipt, &existing, AT_SYMLINK_NOFOLLOW) == 0)
        return "receipt";
    if (errno != ENOENT) return "receipt_pending";
    int root = open(args[1], O_RDONLY | O_DIRECTORY | O_NOFOLLOW_ANY);
    char *leaf = NULL;
    int parent = root < 0 ? -1 : open_parent(root, strdup(args[2]), &leaf);
    bool contained = parent >= 0 && guarded(root, parent, args);
    int log = openat(journal, operation, O_RDONLY | O_NOFOLLOW);
    if (log >= 0) {
        FILE *intent = fdopen(log, "r");
        return intent ? recover(contained ? parent : -1, leaf, intent, args) : "receipt_pending";
    }
    if (errno != ENOENT) return "receipt_pending";
    if (strcmp(args[11], "recover") == 0) return "receipt_pending";
    if (strcmp(args[11], "replace") == 0) return "replace_unavailable";
    if (!contained) return "path_rejected";
    if (fstatat(parent, leaf, &existing, AT_SYMLINK_NOFOLLOW) == 0)
        return S_ISREG(existing.st_mode) ? "target_conflict" : "path_rejected";
    if (errno != ENOENT) return "write_failed";

    char staged[64];
    snprintf(staged, sizeof staged, ".doc-%s.tmp", operation);
    int file = openat(parent, staged, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0600);
    if (file < 0) return "write_failed";
    struct stat info;
    const char *failure = "write_failed";
    bool logged = false;
    if (!transfer(STDIN_FILENO, file, args[7], strtoumax(args[8], NULL, 10)) ||
        fsync(file) != 0 || fstat(file, &info) != 0 || fsync(parent) != 0)
        goto failed;
    log = openat(journal, operation, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0600);
    if (log < 0) goto failed;
    logged = true;
    bool synced = dprintf(log, "%ju %ju %s %s\n%s", (uintmax_t)info.st_dev,
                          (uintmax_t)info.st_ino, args[7], args[8], args[2]) > 0 && fsync(log) == 0;
    close(log);
    if (!synced || fsync(journal) != 0) goto failed;
    if (!guarded(root, parent, args)) {
        failure = "path_rejected";
        goto failed;
    }
    if (fstatat(parent, staged, &existing, AT_SYMLINK_NOFOLLOW) != 0 ||
        existing.st_dev != info.st_dev || existing.st_ino != info.st_ino) {
        return "receipt_pending";
    }
    if (renameatx_np(parent, staged, parent, leaf, RENAME_EXCL) != 0) {
        if (errno == EEXIST) failure = "target_conflict";
        goto failed;
    }
    if (fsync(parent) != 0 || !guarded(root, parent, args)) return "receipt_pending";
    if (fstatat(parent, leaf, &existing, AT_SYMLINK_NOFOLLOW) != 0 ||
        existing.st_dev != info.st_dev || existing.st_ino != info.st_ino)
        return "receipt_pending";
    printf("saved %ju %ju\n", (uintmax_t)info.st_dev, (uintmax_t)info.st_ino);
    return NULL;

failed:
    close(file);
    if (unlinkat(parent, staged, 0) != 0 || fsync(parent) != 0 ||
        (logged && (unlinkat(journal, operation, 0) != 0 || fsync(journal) != 0)))
        return "receipt_pending";
    return failure;
}

int main(int argc, char **argv) {
    if (argc != 13) return 1;
    const char *result = publish(argv);
    if (result) puts(result);
    return 0;
}
