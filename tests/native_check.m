#define main annotate_application_main
#import "../mac/main.m"
#undef main

static BOOL Check(BOOL succeeded, const char *label) {
    if (!succeeded) fprintf(stderr, "FAIL: %s\n", label);
    return succeeded;
}

int main(void) {
    @autoreleasepool {
        NSFileManager *fm = NSFileManager.defaultManager;
        NSURL *dir = [fm.temporaryDirectory URLByAppendingPathComponent:NSUUID.UUID.UUIDString isDirectory:YES];
        if (![fm createDirectoryAtURL:dir withIntermediateDirectories:NO attributes:nil error:nil]) return 1;

        NSURL *original = [dir URLByAppendingPathComponent:@"original.txt"];
        NSURL *notes = [dir URLByAppendingPathComponent:@"test.annotate.json"];
        NSData *input = [@"original" dataUsingEncoding:NSUTF8StringEncoding];
        NSData *review = [@"{\"comments\":[]}" dataUsingEncoding:NSUTF8StringEncoding];
        BOOL ok = Check([input writeToURL:original atomically:YES], "synthetic fixture");
        ok &= Check(symlink(original.fileSystemRepresentation, notes.fileSystemRepresentation) == 0, "sidecar link fixture");
        ok &= Check(ReadRegularFile(notes, 64, YES) == nil, "notes reads reject links");
        ok &= Check(ReadRegularFile(original, 3, NO) == nil, "read limit is enforced");
        ok &= Check(ReadRegularFile(dir, 64, NO) == nil, "read rejects directories");
        ok &= Check(WritePrivateNotes(review, notes), "private atomic write succeeds");
        ok &= Check([ReadRegularFile(notes, 64, YES) isEqual:review], "sidecar link is replaced");
        ok &= Check([ReadRegularFile(original, 64, YES) isEqual:input], "link target is intact");
        struct stat saved;
        ok &= Check(stat(notes.fileSystemRepresentation, &saved) == 0 &&
            (saved.st_mode & 0777) == 0600, "sidecar is owner-only");

        [fm removeItemAtURL:dir error:nil];
        if (ok) puts("PASS native file limits, sidecar permissions and atomic writes");
        return ok ? 0 : 1;
    }
}
