// uitest — drives the page in a WKWebView with a stubbed Kokoro bridge and checks
// the read-aloud queue: voices populate, sentences are prefetched ahead of play,
// the spoken line is highlighted, and clicking the page skips to that point.
//   clang -framework Cocoa -framework WebKit mac/uitest.m -o /tmp/uitest
//   /tmp/uitest [project-dir]
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

static NSString *const kSilentWav = @"UklGRuQDAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YcADAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

static NSString *const kTest = @""
"const sleep = ms => new Promise(r => setTimeout(r, ms));"
"{"
"  document.getElementById('btn-load-sample').click();"
"  await sleep(2500);"
"  const voiceCount = document.getElementById('read-voice').options.length;"
"  const ov0 = document.getElementById('page-overlay-1');"
"  const ob0 = ov0.getBoundingClientRect();"
"  ov0.dispatchEvent(new MouseEvent('click', { bubbles: true,"
"      clientX: ob0.left + ob0.width * 0.5, clientY: ob0.top + ob0.height * 0.45 }));"
"  await sleep(1500);"
"  const idleClickStarted = (window.__synthLog || []).length > 0;"
"  document.getElementById('btn-read-stop').click();"
"  await sleep(200);"
"  window.__synthLog = [];"
"  document.getElementById('btn-read').click();"
"  await sleep(2500);"
"  const firstText = (window.__synthLog || [])[0] || '';"
"  const prefetched = (window.__synthLog || []).length;"
"  const mark = document.getElementById('tts-highlight');"
"  const markWidth = mark ? parseFloat(mark.style.width) : 0;"
"  const before = (window.__synthLog || []).length;"
"  const ov = document.getElementById('page-overlay-1');"
"  const ob = ov.getBoundingClientRect();"
"  ov.dispatchEvent(new MouseEvent('click', { bubbles: true,"
"      clientX: ob.left + ob.width * 0.5, clientY: ob.top + ob.height * 0.62 }));"
"  await sleep(1500);"
"  const afterText = (window.__synthLog || [])[before] || '';"
"  document.getElementById('btn-read-stop').click();"
"  await sleep(200);"
"  const longest = Math.max(0, ...(window.__synthLog || []).map(t => t.length));"
"  return JSON.stringify({ voiceCount, prefetched, firstText, afterText, markWidth,"
"    idleClickStarted, firstLen: firstText.length, longest,"
"    skipped: afterText.length > 0 && afterText !== firstText,"
"    clearedMark: !document.getElementById('tts-highlight') });"
"}";

@interface T : NSObject <WKNavigationDelegate, WKScriptMessageHandler>
@property (strong) NSString *result; @property (assign) BOOL done; @property (assign) WKWebView *web;
@end

@implementation T
- (void)userContentController:(WKUserContentController *)u didReceiveScriptMessage:(WKScriptMessage *)m {
    NSDictionary *b = m.body;
    if ([b[@"action"] isEqualToString:@"start"]) {
        [self.web evaluateJavaScript:@"window.__synthLog = []; window.__kokoroReady({ready:true,"
            "voices:['af_heart','af_bella','am_michael','bf_emma']})" completionHandler:nil];
    } else if ([b[@"action"] isEqualToString:@"synth"]) {
        NSData *j = [NSJSONSerialization dataWithJSONObject:b[@"text"] ?: @""
                        options:NSJSONWritingFragmentsAllowed error:nil];
        NSString *txt = [[NSString alloc] initWithData:j encoding:NSUTF8StringEncoding];
        NSString *js = [NSString stringWithFormat:
            @"window.__synthLog.push(%@); window.__kokoroAudio({id:%@, wav:'%@', seconds:0.06});",
            txt, b[@"id"], kSilentWav];
        [self.web evaluateJavaScript:js completionHandler:nil];
    }
}
- (void)webView:(WKWebView *)w didFinishNavigation:(WKNavigation *)n {
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(0.8 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        [w callAsyncJavaScript:kTest arguments:nil inFrame:nil inContentWorld:WKContentWorld.pageWorld
             completionHandler:^(id r, NSError *e) {
                 self.result = e ? [NSString stringWithFormat:@"ERROR: %@", e.userInfo] : [r description];
                 self.done = YES;
             }];
    });
}
@end

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        NSString *dir = (argc > 1) ? [@(argv[1]) stringByStandardizingPath]
                                   : [[NSFileManager defaultManager] currentDirectoryPath];
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];

        T *t = [[T alloc] init];
        WKWebViewConfiguration *cfg = [[WKWebViewConfiguration alloc] init];
        cfg.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
        [cfg.preferences setValue:@YES forKey:@"allowFileAccessFromFileURLs"];
        [cfg.userContentController addScriptMessageHandler:t name:@"tts"];
        cfg.mediaTypesRequiringUserActionForPlayback = WKAudiovisualMediaTypeNone;
        WKWebView *web = [[WKWebView alloc] initWithFrame:NSMakeRect(0,0,1120,820) configuration:cfg];
        t.web = web; web.navigationDelegate = t;

        NSWindow *win = [[NSWindow alloc] initWithContentRect:NSMakeRect(0,0,1120,820)
                            styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
        [win.contentView addSubview:web];
        [win orderBack:nil];
        [web loadFileURL:[NSURL fileURLWithPath:[dir stringByAppendingPathComponent:@"index.html"]]
   allowingReadAccessToURL:[NSURL fileURLWithPath:dir]];

        NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:60];
        while (!t.done && [deadline timeIntervalSinceNow] > 0)
            [[NSRunLoop currentRunLoop] runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
        if (!t.done) { fprintf(stderr, "FAIL: timed out\n"); return 1; }
        printf("%s\n", t.result.UTF8String);

        NSDictionary *d = [NSJSONSerialization JSONObjectWithData:
            [t.result dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil];
        if (!d) { fprintf(stderr, "FAIL: %s\n", t.result.UTF8String); return 1; }

        BOOL ok = YES;
        if ([d[@"voiceCount"] intValue] < 4) { fprintf(stderr, "FAIL: voice list not populated\n"); ok = NO; }
        if ([d[@"prefetched"] intValue] < 2) {
            fprintf(stderr, "FAIL: no lookahead — only %d sentence(s) synthesised\n", [d[@"prefetched"] intValue]); ok = NO; }
        if ([d[@"firstText"] length] == 0) { fprintf(stderr, "FAIL: no text sent to the engine\n"); ok = NO; }
        if ([d[@"markWidth"] doubleValue] <= 0) { fprintf(stderr, "FAIL: spoken line not highlighted\n"); ok = NO; }
        if (![d[@"skipped"] boolValue]) { fprintf(stderr, "FAIL: click did not skip to a new passage\n"); ok = NO; }
        if (![d[@"clearedMark"] boolValue]) { fprintf(stderr, "FAIL: highlight left behind after stop\n"); ok = NO; }
        if ([d[@"idleClickStarted"] boolValue]) { fprintf(stderr, "FAIL: clicking the page while idle started reading (it must not)\n"); ok = NO; }
        // Long chunks are the stall: synthesis cost is linear in chunk length.
        if ([d[@"firstLen"] intValue] > 130) {
            fprintf(stderr, "FAIL: first chunk %d chars — too slow to start\n", [d[@"firstLen"] intValue]); ok = NO; }
        if ([d[@"longest"] intValue] > 240) {
            fprintf(stderr, "FAIL: longest chunk %d chars\n", [d[@"longest"] intValue]); ok = NO; }
        if (ok) printf("PASS: %d voices, %d prefetched, first chunk %d chars, longest %d, click reads and skips\n",
                       [d[@"voiceCount"] intValue], [d[@"prefetched"] intValue],
                       [d[@"firstLen"] intValue], [d[@"longest"] intValue]);
        return ok ? 0 : 1;
    }
}
