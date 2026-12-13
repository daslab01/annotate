#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <CommonCrypto/CommonDigest.h>
#import <fcntl.h>
#import <sys/stat.h>
#import <unistd.h>

// The title bar is transparent and the page fills the whole window, so the
// web view covers the strip you would normally drag. The page tells us when a
// press lands on empty toolbar space; we then hand that press to the window
// server with performWindowDragWithEvent:, which moves the window natively.
static NSEvent *KNLastMouseDown = nil;
static const NSUInteger MaxDocumentBytes = 128 * 1024 * 1024;
static const NSUInteger MaxNotesBytes = 5 * 1024 * 1024;

static NSData *ReadRegularFile(NSURL *url, NSUInteger limit, BOOL noSymlinks) {
    if (!url.isFileURL) return nil;
    int fd = open(url.fileSystemRepresentation, O_RDONLY | O_NONBLOCK | O_CLOEXEC |
                  (noSymlinks ? O_NOFOLLOW : 0));
    if (fd < 0) return nil;
    struct stat info;
    if (fstat(fd, &info) != 0 || !S_ISREG(info.st_mode) || info.st_size < 0 ||
        (uint64_t)info.st_size > limit) {
        close(fd);
        return nil;
    }
    NSFileHandle *file = [[NSFileHandle alloc] initWithFileDescriptor:fd closeOnDealloc:YES];
    NSData *data = [file readDataUpToLength:(NSUInteger)info.st_size + 1 error:nil];
    [file closeFile];
    return data.length <= limit ? data : nil;
}

// Create the file with owner-only permissions before writing any review text.
static BOOL WritePrivateNotes(NSData *data, NSURL *url) {
    NSString *template = [url.URLByDeletingLastPathComponent.path
        stringByAppendingPathComponent:@".annotate-XXXXXX"];
    char *path = strdup(template.fileSystemRepresentation);
    if (!path) return NO;
    int fd = mkstemp(path);
    if (fd < 0) { free(path); return NO; }
    NSFileHandle *file = [[NSFileHandle alloc] initWithFileDescriptor:fd closeOnDealloc:YES];
    BOOL written = [file writeData:data error:nil] && [file synchronizeAndReturnError:nil];
    BOOL closed = [file closeAndReturnError:nil];
    BOOL saved = written && closed && rename(path, url.fileSystemRepresentation) == 0;
    if (!saved) unlink(path);
    free(path);
    return saved;
}

@interface KNWebView : WKWebView
@end

@interface AppDelegate : NSObject
- (void)openPDFURL:(NSURL *)url;
@end

@implementation KNWebView
- (void)mouseDown:(NSEvent *)event {
    KNLastMouseDown = event;
    [super mouseDown:event];
}

// A PDF or Word file dropped on the window is opened natively, so we know its
// path and can keep its notes file beside it. Anything else goes to WebKit.
- (BOOL)performDragOperation:(id<NSDraggingInfo>)sender {
    NSArray<NSURL *> *urls = [[sender draggingPasteboard] readObjectsForClasses:@[ [NSURL class] ]
        options:@{ NSPasteboardURLReadingFileURLsOnlyKey: @YES }];
    NSURL *url = urls.firstObject;
    NSString *ext = url.pathExtension.lowercaseString;
    if (url && [@[ @"pdf", @"docx", @"doc" ] containsObject:ext]) {
        [(AppDelegate *)NSApp.delegate openPDFURL:url];
        return YES;
    }
    return [super performDragOperation:sender];
}
@end

@interface AppDelegate () <NSApplicationDelegate, NSWindowDelegate, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate>
@property (strong, nonatomic) NSWindow *window;
@property (strong, nonatomic) WKWebView *webView;
@property (strong, nonatomic) NSURL *pendingOpenURL;
@property (assign, nonatomic) BOOL webViewReady;
@property (strong, nonatomic) NSTask *ttsTask;
@property (strong, nonatomic) NSFileHandle *ttsIn;
@property (strong, nonatomic) NSMutableData *ttsBuffer;
// The open PDF's notes file ("<name>.annotate.json" beside it) and the token
// the page must quote to write it. A new token per open, so a stale page or
// the built-in sample can never write over another paper's notes.
@property (strong, nonatomic) NSURL *notesURL;
@property (copy, nonatomic) NSString *docToken;
@end

@implementation AppDelegate

- (void)applicationDidFinishLaunching:(NSNotification *)aNotification {
    NSRect frame = NSMakeRect(100, 100, 1120, 820);
    NSUInteger styleMask = NSWindowStyleMaskTitled |
                           NSWindowStyleMaskClosable |
                           NSWindowStyleMaskMiniaturizable |
                           NSWindowStyleMaskResizable |
                           NSWindowStyleMaskFullSizeContentView;

    self.window = [[NSWindow alloc] initWithContentRect:frame
                                              styleMask:styleMask
                                                backing:NSBackingStoreBuffered
                                                  defer:NO];

    [self.window setTitle:@"Annotate"];
    [self.window setTitlebarAppearsTransparent:YES];
    [self.window setTitleVisibility:NSWindowTitleHidden];
    [self.window setMinSize:NSMakeSize(800, 600)];
    // Remember where the window was left; centre it only the first time.
    if (![self.window setFrameUsingName:@"AnnotateMainWindow"]) {
        [self.window center];
    }
    [self.window setFrameAutosaveName:@"AnnotateMainWindow"];
    [self.window setDelegate:self];

    [self setupMenuBar];

    WKWebViewConfiguration *config = [[WKWebViewConfiguration alloc] init];
    WKUserContentController *userContentController = [[WKUserContentController alloc] init];
    [userContentController addScriptMessageHandler:self name:@"nativeSave"];
    [userContentController addScriptMessageHandler:self name:@"nativePrint"];
    [userContentController addScriptMessageHandler:self name:@"tts"];
    [userContentController addScriptMessageHandler:self name:@"windowDrag"];
    [userContentController addScriptMessageHandler:self name:@"nativeSaveText"];
    [userContentController addScriptMessageHandler:self name:@"notesFile"];
    [userContentController addScriptMessageHandler:self name:@"recent"];
    config.userContentController = userContentController;
    // Speech is started from our own UI, not a click on a media element, so
    // without this the audio element is silently refused permission to play.
    config.mediaTypesRequiringUserActionForPlayback = WKAudiovisualMediaTypeNone;

    // pdf.js loads its worker from a file:// URL. Read access is still limited
    // to the bundle's Resources folder by loadFileURL:allowingReadAccessToURL:.
    [config.preferences setValue:@YES forKey:@"allowFileAccessFromFileURLs"];

    self.webView = [[KNWebView alloc] initWithFrame:self.window.contentView.bounds configuration:config];
    self.webView.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    self.webView.navigationDelegate = self;
    self.webView.UIDelegate = self;

    [self.window.contentView addSubview:self.webView];
    [self.window makeKeyAndOrderFront:nil];
    [NSApp activateIgnoringOtherApps:YES];

    // The reader is fully offline. Every load is blocked at the WebKit level
    // unless it is file:, data: or blob: — default-deny, so a scheme nobody
    // thought of is blocked too. Content loads only once the block is in place.
    // (Content-blocker regexes have no "|", hence one rule per scheme.)
    NSString *rules =
        @"[{\"trigger\":{\"url-filter\":\".*\"},\"action\":{\"type\":\"block\"}},"
        @" {\"trigger\":{\"url-filter\":\"^file:\"},\"action\":{\"type\":\"ignore-previous-rules\"}},"
        @" {\"trigger\":{\"url-filter\":\"^data:\"},\"action\":{\"type\":\"ignore-previous-rules\"}},"
        @" {\"trigger\":{\"url-filter\":\"^blob:\"},\"action\":{\"type\":\"ignore-previous-rules\"}}]";
    [[WKContentRuleListStore defaultStore]
        compileContentRuleListForIdentifier:@"annotate.offline"
                     encodedContentRuleList:rules
                          completionHandler:^(WKContentRuleList *list, NSError *error) {
        dispatch_async(dispatch_get_main_queue(), ^{
            if (!list) {
                // Fail closed: never show untrusted PDFs without the network block.
                NSAlert *alert = [[NSAlert alloc] init];
                alert.messageText = @"Couldn't start safely";
                alert.informativeText = [NSString stringWithFormat:
                    @"The offline network block could not be installed (%@).",
                    error.localizedDescription ?: @"unknown error"];
                [alert runModal];
                [NSApp terminate:nil];
                return;
            }
            [userContentController addContentRuleList:list];
            [self loadAppContent];
        });
    }];
}

- (void)setupMenuBar {
    NSMenu *mainMenu = [[NSMenu alloc] init];

    // App Menu
    NSMenuItem *appMenuItem = [[NSMenuItem alloc] init];
    NSMenu *appMenu = [[NSMenu alloc] initWithTitle:@"Annotate"];
    [appMenu addItemWithTitle:@"About Annotate" action:@selector(orderFrontStandardAboutPanel:) keyEquivalent:@""];
    [appMenu addItem:[NSMenuItem separatorItem]];
    [appMenu addItemWithTitle:@"Hide Annotate" action:@selector(hide:) keyEquivalent:@"h"];
    [appMenu addItemWithTitle:@"Hide Others" action:@selector(hideOtherApplications:) keyEquivalent:@"h"];
    [appMenu addItemWithTitle:@"Show All" action:@selector(unhideAllApplications:) keyEquivalent:@""];
    [appMenu addItem:[NSMenuItem separatorItem]];
    [appMenu addItemWithTitle:@"Quit Annotate" action:@selector(terminate:) keyEquivalent:@"q"];
    [appMenuItem setSubmenu:appMenu];
    [mainMenu addItem:appMenuItem];

    // File Menu (Save, Save As, Print, Open)
    NSMenuItem *fileMenuItem = [[NSMenuItem alloc] init];
    NSMenu *fileMenu = [[NSMenu alloc] initWithTitle:@"File"];
    
    NSMenuItem *openItem = [[NSMenuItem alloc] initWithTitle:@"Open..." action:@selector(menuOpen:) keyEquivalent:@"o"];
    [openItem setTarget:self];
    [fileMenu addItem:openItem];
    
    [fileMenu addItem:[NSMenuItem separatorItem]];

    NSMenuItem *saveItem = [[NSMenuItem alloc] initWithTitle:@"Save" action:@selector(menuSave:) keyEquivalent:@"s"];
    [saveItem setTarget:self];
    [fileMenu addItem:saveItem];

    NSMenuItem *saveAsItem = [[NSMenuItem alloc] initWithTitle:@"Save As..." action:@selector(menuSaveAs:) keyEquivalent:@"S"];
    [saveAsItem setTarget:self];
    [fileMenu addItem:saveAsItem];

    NSMenuItem *exportItem = [[NSMenuItem alloc] initWithTitle:@"Export Comments for Word..." action:@selector(menuExportComments:) keyEquivalent:@"e"];
    [exportItem setTarget:self];
    [fileMenu addItem:exportItem];

    NSMenuItem *exportTxtItem = [[NSMenuItem alloc] initWithTitle:@"Export Comments as Text..." action:@selector(menuExportCommentsText:) keyEquivalent:@"E"];
    [exportTxtItem setTarget:self];
    [fileMenu addItem:exportTxtItem];

    [fileMenu addItem:[NSMenuItem separatorItem]];

    NSMenuItem *printItem = [[NSMenuItem alloc] initWithTitle:@"Print..." action:@selector(menuPrint:) keyEquivalent:@"p"];
    [printItem setTarget:self];
    [fileMenu addItem:printItem];

    [fileMenuItem setSubmenu:fileMenu];
    [mainMenu addItem:fileMenuItem];

    // Edit Menu
    NSMenuItem *editMenuItem = [[NSMenuItem alloc] init];
    NSMenu *editMenu = [[NSMenu alloc] initWithTitle:@"Edit"];
    [editMenu addItemWithTitle:@"Undo" action:@selector(undo:) keyEquivalent:@"z"];
    [editMenu addItemWithTitle:@"Redo" action:@selector(redo:) keyEquivalent:@"Z"];
    [editMenu addItem:[NSMenuItem separatorItem]];
    [editMenu addItemWithTitle:@"Cut" action:@selector(cut:) keyEquivalent:@"x"];
    [editMenu addItemWithTitle:@"Copy" action:@selector(copy:) keyEquivalent:@"c"];
    [editMenu addItemWithTitle:@"Paste" action:@selector(paste:) keyEquivalent:@"v"];
    [editMenu addItemWithTitle:@"Select All" action:@selector(selectAll:) keyEquivalent:@"a"];
    [editMenuItem setSubmenu:editMenu];
    [mainMenu addItem:editMenuItem];

    [NSApp setMainMenu:mainMenu];
}

- (void)menuOpen:(id)sender {
    [self.webView evaluateJavaScript:@"document.getElementById('file-input').click();" completionHandler:nil];
}

- (void)menuSave:(id)sender {
    [self.webView evaluateJavaScript:@"document.getElementById('menu-item-save').click();" completionHandler:nil];
}

- (void)menuSaveAs:(id)sender {
    [self.webView evaluateJavaScript:@"document.getElementById('menu-item-save-as').click();" completionHandler:nil];
}

- (void)menuExportComments:(id)sender {
    [self.webView evaluateJavaScript:@"document.getElementById('menu-item-export').click();" completionHandler:nil];
}

- (void)menuExportCommentsText:(id)sender {
    [self.webView evaluateJavaScript:@"document.getElementById('menu-item-export-txt').click();" completionHandler:nil];
}

- (void)menuPrint:(id)sender {
    [self.webView evaluateJavaScript:@"document.getElementById('menu-item-print').click();" completionHandler:nil];
}

// The page is only ever loaded from inside the signed bundle — never from a
// folder next to it or in Documents, where anything could replace it.
- (NSURL *)entryURL {
    return [[NSBundle mainBundle] URLForResource:@"index" withExtension:@"html"];
}

- (BOOL)isReaderFrame:(WKFrameInfo *)frame {
    return frame.isMainFrame && [frame.request.URL isEqual:[self entryURL]];
}

- (void)loadAppContent {
    NSURL *indexURL = [self entryURL];
    [self.webView loadFileURL:indexURL allowingReadAccessToURL:indexURL.URLByDeletingLastPathComponent];
}

- (void)webView:(WKWebView *)webView
decidePolicyForNavigationAction:(WKNavigationAction *)action
decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler {
    BOOL ours = action.targetFrame.isMainFrame && [action.request.URL isEqual:[self entryURL]];
    decisionHandler(ours ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}

- (WKWebView *)webView:(WKWebView *)webView
createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration
   forNavigationAction:(WKNavigationAction *)navigationAction
        windowFeatures:(WKWindowFeatures *)windowFeatures {
    return nil;   // no pop-up windows
}

// If WebKit's content process dies, reload rather than leave a blank window.
- (void)webViewWebContentProcessDidTerminate:(WKWebView *)webView {
    self.webViewReady = NO;
    self.docToken = nil;
    self.notesURL = nil;
    [self loadAppContent];
}

// =========================================================================
// Read aloud — Kokoro neural TTS, run as a local Python sidecar
// =========================================================================

- (void)callJS:(NSString *)fn withRawJSON:(NSString *)json {
    NSString *js = [NSString stringWithFormat:@"window.%@ && window.%@(%@)", fn, fn, json];
    dispatch_async(dispatch_get_main_queue(), ^{
        [self.webView evaluateJavaScript:js completionHandler:nil];
    });
}

- (void)callJS:(NSString *)fn with:(id)payload {
    NSData *d = [NSJSONSerialization dataWithJSONObject:payload options:0 error:nil];
    [self callJS:fn withRawJSON:[[NSString alloc] initWithData:d encoding:NSUTF8StringEncoding]];
}

// The model and its virtualenv live outside the bundle — together they are well
// over 300 MB. Exactly one location is trusted: the folder the build recorded
// in the signed Info.plist. kokoro_server.py must still match the SHA-256 the
// build recorded, so swapping the script needs a rebuild, not just a file write.
static NSString *SHA256Hex(NSData *d) {
    unsigned char h[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(d.bytes, (CC_LONG)d.length, h);
    NSMutableString *s = [NSMutableString string];
    for (int i = 0; i < CC_SHA256_DIGEST_LENGTH; i++) [s appendFormat:@"%02x", h[i]];
    return s;
}

static NSString *DocumentIdentity(NSURL *url) {
    return SHA256Hex([url.URLByResolvingSymlinksInPath.path dataUsingEncoding:NSUTF8StringEncoding]);
}

- (NSString *)ttsDirectory {
    NSDictionary *info = [[NSBundle mainBundle] infoDictionary];
    NSString *dir = info[@"TTSDirectory"];
    NSString *want = info[@"TTSServerSHA256"];
    if (![dir isKindOfClass:[NSString class]] || ![want isKindOfClass:[NSString class]]) return nil;
    NSString *py = [dir stringByAppendingPathComponent:@"venv/bin/python"];
    NSData *server = [NSData dataWithContentsOfFile:[dir stringByAppendingPathComponent:@"kokoro_server.py"]];
    if (![[NSFileManager defaultManager] isExecutableFileAtPath:py] || !server) return nil;
    if (![SHA256Hex(server) isEqualToString:want]) {
        NSLog(@"Speech engine refused: kokoro_server.py changed since the app was built.");
        return nil;
    }
    return dir;
}

- (BOOL)startTTSEngine {
    if (self.ttsTask.isRunning) return YES;

    NSString *dir = [self ttsDirectory];
    if (!dir) {
        [self callJS:@"__kokoroFailed" with:@{ @"reason":
            @"Speech engine not found, or tts/kokoro_server.py changed since the "
            @"app was built. Rebuild with install_to_applications.sh." }];
        return NO;
    }

    self.ttsBuffer = [NSMutableData data];
    self.ttsTask = [[NSTask alloc] init];
    self.ttsTask.executableURL = [NSURL fileURLWithPath:
        [dir stringByAppendingPathComponent:@"venv/bin/python"]];
    // -I: isolated mode — ignore PYTHON* environment variables and the user
    // site-packages, so only the venv's own packages are ever imported.
    self.ttsTask.arguments = @[ @"-I", @"-u", [dir stringByAppendingPathComponent:@"kokoro_server.py"] ];
    self.ttsTask.currentDirectoryURL = [NSURL fileURLWithPath:dir];

    NSPipe *inPipe = [NSPipe pipe];
    NSPipe *outPipe = [NSPipe pipe];
    self.ttsTask.standardInput = inPipe;
    self.ttsTask.standardOutput = outPipe;
    self.ttsIn = inPipe.fileHandleForWriting;

    __weak AppDelegate *me = self;
    outPipe.fileHandleForReading.readabilityHandler = ^(NSFileHandle *fh) {
        NSData *chunk = fh.availableData;
        if (chunk.length == 0) { fh.readabilityHandler = nil; return; }   // engine exited
        [me consumeTTSOutput:chunk];
    };
    self.ttsTask.terminationHandler = ^(NSTask *task) {
        if (task.terminationStatus != 0) {
            [me callJS:@"__kokoroFailed" with:@{ @"reason": @"The speech engine stopped. Press Read to restart it." }];
        }
    };

    NSError *err = nil;
    if (![self.ttsTask launchAndReturnError:&err]) {
        [self callJS:@"__kokoroFailed" with:@{ @"reason": err.localizedDescription ?: @"could not start engine" }];
        return NO;
    }
    return YES;
}

// stdout is one JSON object per line, but a read can split or merge lines.
- (void)consumeTTSOutput:(NSData *)chunk {
    @synchronized (self) {
        [self.ttsBuffer appendData:chunk];
        const char *bytes = self.ttsBuffer.bytes;
        NSUInteger len = self.ttsBuffer.length, lineStart = 0;

        for (NSUInteger i = 0; i < len; i++) {
            if (bytes[i] != '\n') continue;
            NSData *lineData = [NSData dataWithBytes:bytes + lineStart length:i - lineStart];
            lineStart = i + 1;
            NSString *line = [[NSString alloc] initWithData:lineData encoding:NSUTF8StringEncoding];
            if (line.length == 0) continue;

            NSDictionary *obj = [NSJSONSerialization JSONObjectWithData:lineData options:0 error:nil];
            if (![obj isKindOfClass:[NSDictionary class]]) continue;

            if (obj[@"fatal"]) {
                [self callJS:@"__kokoroFailed" with:@{ @"reason": [obj[@"fatal"] description] }];
            } else if (obj[@"ready"]) {
                [self callJS:@"__kokoroReady" withRawJSON:line];
            } else {
                // Passed through verbatim: re-encoding a megabyte of base64 audio
                // just to hand it straight to JS would be wasted work.
                [self callJS:@"__kokoroAudio" withRawJSON:line];
            }
        }
        if (lineStart > 0) {
            [self.ttsBuffer replaceBytesInRange:NSMakeRange(0, lineStart) withBytes:NULL length:0];
        }
    }
}

// Messages from the page are checked for type and size before they reach the
// engine: the page renders untrusted PDFs, so it is not fully trusted either.
static id Typed(NSDictionary *d, NSString *key, Class cls) {
    id v = d[key];
    return [v isKindOfClass:cls] ? v : nil;
}

- (void)handleTTS:(id)message {
    if (![message isKindOfClass:[NSDictionary class]]) return;
    NSDictionary *body = message;
    NSString *action = Typed(body, @"action", [NSString class]);

    if ([action isEqualToString:@"start"]) {
        [self startTTSEngine];
        return;
    }
    if ([action isEqualToString:@"synth"]) {
        NSString *text = Typed(body, @"text", [NSString class]) ?: @"";
        if (text.length > 2000) text = [text substringToIndex:2000];
        NSString *voice = Typed(body, @"voice", [NSString class]) ?: @"af_heart";
        if (voice.length > 32) voice = @"af_heart";
        NSNumber *rid = Typed(body, @"id", [NSNumber class]) ?: @0;
        NSNumber *gen = Typed(body, @"gen", [NSNumber class]) ?: @0;
        NSNumber *speed = Typed(body, @"speed", [NSNumber class]) ?: @1.0;
        // NSJSONSerialization throws on NaN/Infinity, so never let one through.
        if (!isfinite(rid.doubleValue)) rid = @0;
        if (!isfinite(gen.doubleValue)) gen = @0;
        if (!isfinite(speed.doubleValue)) speed = @1.0;
        if (![self startTTSEngine]) return;
        // gen must reach the engine: it is how a click-to-skip discards the
        // queued sentences nobody will hear, instead of waiting for them.
        NSDictionary *req = @{ @"id": rid, @"op": @"synth", @"text": text,
                               @"voice": voice, @"speed": speed, @"gen": gen };
        NSMutableData *out = [[NSJSONSerialization dataWithJSONObject:req options:0 error:nil] mutableCopy];
        [out appendBytes:"\n" length:1];
        @try { [self.ttsIn writeData:out]; }
        @catch (NSException *e) { [self callJS:@"__kokoroFailed" with:@{ @"reason": @"engine stopped" }]; }
    }
}

- (void)reportSaveFailure:(NSString *)reason {
    NSAlert *alert = [[NSAlert alloc] init];
    [alert setMessageText:@"Couldn't save the document"];
    [alert setInformativeText:reason ?: @"Unknown error."];
    [alert beginSheetModalForWindow:self.window completionHandler:nil];
}

- (void)userContentController:(WKUserContentController *)userContentController didReceiveScriptMessage:(WKScriptMessage *)message {
    if (message.webView != self.webView || ![self isReaderFrame:message.frameInfo]) return;
    if ([message.name isEqualToString:@"nativeSave"]) {
        if (![message.body isKindOfClass:[NSDictionary class]]) return;
        NSDictionary *body = message.body;
        NSString *base64String = Typed(body, @"pdfData", [NSString class]);
        // Only a bare name is accepted as the suggestion; the user picks the folder.
        NSString *fileName = [Typed(body, @"fileName", [NSString class]) lastPathComponent];
        if (fileName.length == 0 || fileName.length > 255) fileName = @"Document.pdf";

        if (self.window.attachedSheet) return;
        if (base64String.length > ((MaxDocumentBytes + 2) / 3) * 4) {
            [self reportSaveFailure:@"The exported PDF exceeds 128 MB."];
            return;
        }
        NSData *pdfData = base64String ? [[NSData alloc] initWithBase64EncodedString:base64String options:0] : nil;

        if (pdfData.length < 5 || memcmp(pdfData.bytes, "%PDF-", 5) != 0) {
            [self reportSaveFailure:@"The document could not be encoded for saving."];
            return;
        }

        NSSavePanel *savePanel = [NSSavePanel savePanel];
        savePanel.allowedContentTypes = @[UTTypePDF];
        [savePanel setNameFieldStringValue:fileName];

        [savePanel beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse result) {
            if (result != NSModalResponseOK) return;
            NSError *error = nil;
            if (![pdfData writeToURL:[savePanel URL] options:NSDataWritingAtomic error:&error]) {
                [self reportSaveFailure:error.localizedDescription];
            }
        }];
    } else if ([message.name isEqualToString:@"nativeSaveText"]) {
        if (self.window.attachedSheet) return;
        if (![message.body isKindOfClass:[NSDictionary class]]) return;
        NSString *text = Typed(message.body, @"text", [NSString class]);
        NSString *docx = Typed(message.body, @"docx", [NSString class]);
        NSString *fileName = [Typed(message.body, @"fileName", [NSString class]) lastPathComponent];
        NSData *data = nil;
        UTType *type = UTTypePlainText;
        if (docx) {
            if (docx.length > 20000000) return;
            data = [[NSData alloc] initWithBase64EncodedString:docx options:0];
            // A .docx is a zip: refuse anything that is not.
            if (data.length < 4 || memcmp(data.bytes, "PK\x03\x04", 4) != 0) return;
            type = [UTType typeWithFilenameExtension:@"docx"] ?: UTTypeData;
            if (fileName.length == 0 || fileName.length > 255) fileName = @"comments.docx";
        } else {
            if (!text || text.length > 5000000) return;
            if (fileName.length == 0 || fileName.length > 255) fileName = @"comments.txt";
            data = [text dataUsingEncoding:NSUTF8StringEncoding];
        }

        NSSavePanel *savePanel = [NSSavePanel savePanel];
        savePanel.allowedContentTypes = @[type];
        [savePanel setNameFieldStringValue:fileName];
        [savePanel beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse result) {
            if (result != NSModalResponseOK) return;
            NSError *error = nil;
            if (![data writeToURL:[savePanel URL] options:NSDataWritingAtomic error:&error]) {
                [self reportSaveFailure:error.localizedDescription];
            }
        }];
    } else if ([message.name isEqualToString:@"recent"]) {
        [self handleRecent:message.body];
    } else if ([message.name isEqualToString:@"notesFile"]) {
        [self writeNotes:message.body];
    } else if ([message.name isEqualToString:@"windowDrag"]) {
        [self handleWindowDrag:message.body];
    } else if ([message.name isEqualToString:@"tts"]) {
        [self handleTTS:message.body];
    } else if ([message.name isEqualToString:@"nativePrint"]) {
        if (self.window.attachedSheet) return;
        NSPrintInfo *printInfo = [NSPrintInfo sharedPrintInfo];
        NSPrintOperation *printOperation = [self.webView printOperationWithPrintInfo:printInfo];
        // Sheet, not app-modal: a page spamming print can't wedge the app.
        [printOperation runOperationModalForWindow:self.window delegate:nil didRunSelector:NULL contextInfo:NULL];
    }
}

// The active token authorizes one sidecar. Replace the file atomically and
// leave it accessible only to the account that wrote the review.
- (void)writeNotes:(id)body {
    if (![body isKindOfClass:[NSDictionary class]] || !self.docToken) return;
    NSString *token = Typed(body, @"token", [NSString class]);
    NSNumber *revision = Typed(body, @"revision", [NSNumber class]);
    NSString *json = Typed(body, @"json", [NSString class]);
    if (![token isEqualToString:self.docToken] || !revision || !isfinite(revision.doubleValue)) return;
    NSData *data = json.length && json.length <= MaxNotesBytes ? [json dataUsingEncoding:NSUTF8StringEncoding] : nil;
    BOOL saved = self.notesURL && data && data.length <= MaxNotesBytes &&
        [[NSJSONSerialization JSONObjectWithData:data options:0 error:nil] isKindOfClass:[NSDictionary class]] &&
        WritePrivateNotes(data, self.notesURL);
    [self callJS:@"__notesFileResult" with:@{ @"token": token, @"revision": revision, @"saved": @(saved) }];
}

// =========================================================================
// Recent documents — macOS's own list (also feeds the Dock menu). The page
// sees names, never paths, and can only ask to reopen an entry of this list.
// =========================================================================
- (void)sendRecent {
    NSMutableArray *items = [NSMutableArray array];
    for (NSURL *url in [[NSDocumentController sharedDocumentController] recentDocumentURLs]) {
        NSDictionary *attrs = [[NSFileManager defaultManager] attributesOfItemAtPath:url.path error:nil];
        [items addObject:@{ @"name": url.lastPathComponent ?: @"",
                            @"folder": url.URLByDeletingLastPathComponent.lastPathComponent ?: @"",
                            @"size": attrs ? @([attrs fileSize]) : @(-1),
                            @"identity": DocumentIdentity(url) }];
    }
    [self callJS:@"__recent" with:items];
}

- (void)handleRecent:(id)body {
    if (![body isKindOfClass:[NSDictionary class]]) return;
    NSString *action = Typed(body, @"action", [NSString class]);
    if ([action isEqualToString:@"clear"]) {
        [[NSDocumentController sharedDocumentController] clearRecentDocuments:nil];
        [self sendRecent];
    } else if ([action isEqualToString:@"open"]) {
        NSArray<NSURL *> *list = [[NSDocumentController sharedDocumentController] recentDocumentURLs];
        NSNumber *index = Typed(body, @"index", [NSNumber class]);
        NSString *name = Typed(body, @"name", [NSString class]);
        NSInteger i = index.integerValue;
        NSString *identity = Typed(body, @"identity", [NSString class]);
        if (!index || i < 0 || i >= (NSInteger)list.count || ![list[i].lastPathComponent isEqualToString:name] ||
            ![DocumentIdentity(list[i]) isEqualToString:identity]) {
            [self sendRecent];
            return;
        }
        [self openPDFURL:list[i]];
    }
}

// Drag (or double-click) on empty toolbar space, as on a normal title bar.
- (void)handleWindowDrag:(id)body {
    if ([body isEqual:@"zoom"]) {
        // Honour System Settings > Desktop & Dock > "Double-click a window's title bar to".
        NSString *action = [[NSUserDefaults standardUserDefaults] stringForKey:@"AppleActionOnDoubleClick"];
        if ([action isEqualToString:@"Minimize"]) [self.window performMiniaturize:nil];
        else if (![action isEqualToString:@"None"]) [self.window performZoom:nil];
        return;
    }
    NSEvent *down = KNLastMouseDown;
    if (!down || down.window != self.window) return;
    // Only while that press is still held and recent: a late message must not
    // start a drag after the button has been released.
    if (([NSEvent pressedMouseButtons] & 1) == 0) return;
    if ([[NSProcessInfo processInfo] systemUptime] - down.timestamp > 1.5) return;
    [self.window performWindowDragWithEvent:down];
}

- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)sender {
    if (!self.webView) return NSTerminateNow;
    __block BOOL replied = NO;
    void (^reply)(void) = ^{
        if (replied) return;
        replied = YES;
        [NSApp replyToApplicationShouldTerminate:YES];
    };
    [self.webView evaluateJavaScript:@"window.__flushSave && window.__flushSave()"
                   completionHandler:^(id result, NSError *error) {
        // Give WebKit a moment to write local storage to disk.
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(0.3 * NSEC_PER_SEC)),
                       dispatch_get_main_queue(), reply);
    }];
    // Never hang on quit if the page does not answer.
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(2.0 * NSEC_PER_SEC)),
                   dispatch_get_main_queue(), reply);
    return NSTerminateLater;
}

- (void)applicationWillTerminate:(NSNotification *)note {
    self.ttsTask.terminationHandler = nil;
    if (self.ttsTask.isRunning) [self.ttsTask terminate];
}

// =========================================================================
// <input type="file">
// WKWebView never shows a picker on its own; without this delegate method the
// click is silently dropped, which is why only drag-and-drop worked.
// =========================================================================

- (void)webView:(WKWebView *)webView
runOpenPanelWithParameters:(WKOpenPanelParameters *)parameters
initiatedByFrame:(WKFrameInfo *)frame
completionHandler:(void (^)(NSArray<NSURL *> *URLs))completionHandler {
    if (![self isReaderFrame:frame] || self.window.attachedSheet) {
        completionHandler(nil);
        return;
    }
    NSOpenPanel *panel = [NSOpenPanel openPanel];
    panel.canChooseFiles = YES;
    panel.canChooseDirectories = NO;
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection;
    panel.allowedContentTypes = @[ UTTypePDF,
        [UTType typeWithFilenameExtension:@"docx"] ?: UTTypePDF,
        [UTType typeWithFilenameExtension:@"doc"] ?: UTTypePDF ];
    [panel beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse result) {
        // The handler must fire exactly once or the web content stays wedged.
        // The page gets nothing; the file is opened natively so its path (and
        // notes file) is known.
        completionHandler(nil);
        if (result == NSModalResponseOK && panel.URLs.firstObject) [self openPDFURL:panel.URLs.firstObject];
    }];
}

// =========================================================================
// Opening a PDF from Finder (double-click, Open With, drop on the Dock icon)
// =========================================================================

// Word files are laid out by the macOS text system and printed to PDF, so the
// rest of the app (pages, notes, speech, export) sees an ordinary PDF. The type
// is forced from the extension: never let a ".docx" that is really HTML be
// sniffed and loaded through WebKit. Text, styles and tables survive; embedded
// pictures and Word's own exact pagination do not.
static NSData *WordToPDF(NSData *input, NSURL *url, NSError **error) {
    NSString *ext = url.pathExtension.lowercaseString;
    NSString *type = [ext isEqualToString:@"doc"] ? NSDocFormatTextDocumentType
                   : [ext isEqualToString:@"docx"] ? NSOfficeOpenXMLTextDocumentType : nil;
    if (!type) return nil;
    NSDictionary *meta = nil;
    if (!input.length) return nil;
    NSAttributedString *text = [[NSAttributedString alloc] initWithData:input
        options:@{ NSDocumentTypeDocumentOption: type } documentAttributes:&meta error:error];
    if (text.length == 0) return nil;

    NSPrintInfo *info = [[NSPrintInfo alloc] initWithDictionary:@{}];
    NSValue *paper = Typed(meta, NSPaperSizeDocumentAttribute, [NSValue class]);
    if (paper && strcmp(paper.objCType, @encode(NSSize)) == 0) {
        NSSize size = paper.sizeValue;
        if (size.width > 144 && size.width <= 14400 && size.height > 144 && size.height <= 14400) {
            info.paperSize = size;
        }
    }
    info.topMargin = info.bottomMargin = info.leftMargin = info.rightMargin = 72;
    info.horizontalPagination = NSPrintingPaginationModeFit;
    info.verticalPagination = NSPrintingPaginationModeAutomatic;
    info.horizontallyCentered = info.verticallyCentered = NO;

    NSTextView *view = [[NSTextView alloc] initWithFrame:
        NSMakeRect(0, 0, info.paperSize.width - info.leftMargin - info.rightMargin, 1)];
    [view.textStorage setAttributedString:text];
    [view.layoutManager ensureLayoutForTextContainer:view.textContainer];
    [view sizeToFit];

    // A real print job saved to a file paginates; PDFOperationWithView would
    // produce one endless page.
    NSURL *out = [[NSFileManager defaultManager].temporaryDirectory
                  URLByAppendingPathComponent:[NSUUID UUID].UUIDString];
    info.jobDisposition = NSPrintSaveJob;
    info.dictionary[NSPrintJobSavingURL] = out;
    NSPrintOperation *op = [NSPrintOperation printOperationWithView:view printInfo:info];
    op.showsPrintPanel = op.showsProgressPanel = NO;
    NSData *pdf = [op runOperation] ? ReadRegularFile(out, MaxDocumentBytes, YES) : nil;
    [[NSFileManager defaultManager] removeItemAtURL:out error:nil];
    return pdf.length ? pdf : nil;
}

- (void)openPDFURL:(NSURL *)url {
    if (!url.isFileURL) return;
    if (!self.webViewReady) { self.pendingOpenURL = url; return; }
    NSError *error = nil;
    BOOL isPDF = [url.pathExtension caseInsensitiveCompare:@"pdf"] == NSOrderedSame;
    NSData *source = ReadRegularFile(url, MaxDocumentBytes, NO);
    NSData *data = isPDF ? source : WordToPDF(source, url, &error);
    if (data.length > MaxDocumentBytes) data = nil;
    NSString *shownName = isPDF ? url.lastPathComponent
        : [url.URLByDeletingPathExtension.lastPathComponent stringByAppendingPathExtension:@"pdf"];
    if (data.length == 0) {
        NSAlert *alert = [[NSAlert alloc] init];
        alert.messageText = @"Couldn't open the document";
        alert.informativeText = error.localizedDescription ?: @"The file is empty, unreadable, or over 128 MB.";
        [alert beginSheetModalForWindow:self.window completionHandler:nil];
        return;
    }
    NSURL *legacyNotesURL = [[url URLByDeletingPathExtension] URLByAppendingPathExtension:@"annotate.json"];
    NSURL *notesURL = isPDF ? legacyNotesURL : [url URLByAppendingPathExtension:@"annotate.json"];
    // Hash the source before selecting a notes file. Word's generated PDF can
    // change between opens even when the Word document stays the same.
    NSString *hash = SHA256Hex(source);
    NSData *notesData = ReadRegularFile(notesURL, MaxNotesBytes, YES);
    NSDictionary *previous = notesData
        ? [NSJSONSerialization JSONObjectWithData:notesData options:0 error:nil] : nil;
    NSString *previousHash = [previous isKindOfClass:[NSDictionary class]]
        ? Typed(previous, @"documentHash", [NSString class]) : nil;
    if (previousHash && ![previousHash isEqualToString:hash]) {
        NSString *extension = [NSString stringWithFormat:@"%@.annotate.json", [hash substringToIndex:16]];
        notesURL = [url URLByAppendingPathExtension:extension];
        notesData = ReadRegularFile(notesURL, MaxNotesBytes, YES);
    }
    if (!notesData && !previousHash && !isPDF) {
        BOOL unambiguous = YES;
        for (NSString *extension in @[ @"pdf", @"doc", @"docx" ]) {
            if ([extension caseInsensitiveCompare:url.pathExtension] == NSOrderedSame) continue;
            NSURL *neighbor = [url.URLByDeletingPathExtension URLByAppendingPathExtension:extension];
            if ([[NSFileManager defaultManager] fileExistsAtPath:neighbor.path]) unambiguous = NO;
        }
        if (unambiguous) notesData = ReadRegularFile(legacyNotesURL, MaxNotesBytes, YES);
    }
    NSString *notes = notesData ? [[NSString alloc] initWithData:notesData encoding:NSUTF8StringEncoding] : nil;
    NSString *token = NSUUID.UUID.UUIDString;
    NSDictionary *args = @{ @"payload": [data base64EncodedStringWithOptions:0],
        @"name": shownName, @"token": token, @"notes": notes ?: [NSNull null],
        @"identity": DocumentIdentity(url), @"hash": hash };
    [self.webView callAsyncJavaScript:@"return await window.__openPDF(payload, name, token, notes, identity, hash);"
                           arguments:args inFrame:nil inContentWorld:WKContentWorld.pageWorld
                    completionHandler:^(id result, NSError *jsError) {
        if (jsError || ![result isEqual:@YES]) return;
        self.notesURL = notesURL;
        self.docToken = token;
        [[NSDocumentController sharedDocumentController] noteNewRecentDocumentURL:url];
        [self sendRecent];
    }];
}

// On a launch-to-open this fires before the web view exists, so hold the URL
// until the page reports itself loaded.
- (void)application:(NSApplication *)sender openURLs:(NSArray<NSURL *> *)urls {
    NSURL *url = urls.lastObject;
    if (!url) return;
    if (self.webViewReady) {
        [self openPDFURL:url];
    } else {
        self.pendingOpenURL = url;
    }
}

- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
    self.webViewReady = YES;
    [self sendRecent];
    if (self.pendingOpenURL) {
        [self openPDFURL:self.pendingOpenURL];
        self.pendingOpenURL = nil;
    }
}

- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)sender {
    return YES;
}

@end

int main(int argc, const char * argv[]) {
    // Writing to a speech engine that has just died must not kill the app.
    signal(SIGPIPE, SIG_IGN);
    @autoreleasepool {
        NSApplication *app = [NSApplication sharedApplication];
        AppDelegate *delegate = [[AppDelegate alloc] init];
        [app setDelegate:delegate];
        [app run];
    }
    return 0;
}
