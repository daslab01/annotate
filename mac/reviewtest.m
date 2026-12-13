// reviewtest — drives the real page in a WKWebView and checks the reviewing
// features: select text + C comments on that passage, the Minor/Major toggle,
// ⌘F search, the Word/text report export, and the notes file bridge (token
// required, malformed notes dropped).
//   clang -fobjc-arc -framework Cocoa -framework WebKit mac/reviewtest.m -o /tmp/reviewtest
//   /tmp/reviewtest [project-dir]        → prints PASS or FAIL lines
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

static NSString *const kTest = @""
"const sleep = ms => new Promise(r => setTimeout(r, ms));"
"const key = (k, o = {}) => document.body.dispatchEvent(new KeyboardEvent('keydown', Object.assign({ key: k, bubbles: true }, o)));"
"const out = {}; window.__notes = []; window.__saved = [];"
// A two-page test paper, opened the way Finder/Open hands it over, with a notes file.
"const d = await PDFLib.PDFDocument.create();"
"const f = await d.embedFont(PDFLib.StandardFonts.Helvetica);"
"d.addPage([595, 842]).drawText('Methods. We used a matched cohort design.', { x: 50, y: 700, size: 12, font: f });"
"const p2 = d.addPage([595, 842]); p2.drawText('The cohort was large.', { x: 50, y: 700, size: 12, font: f });"
"p2.drawText('A second cohort replicated it.', { x: 50, y: 670, size: 12, font: f });"
"d.addPage([595, 842]); d.addPage([595, 842]);"   // room to scroll page 2 to the top
"const bytes = await d.save();"
"let bin = ''; bytes.forEach(b => bin += String.fromCharCode(b));"
"const notes = JSON.stringify({ savedAt: '2999-01-01T00:00:00Z', comments: ["
"  { id: 'cmt_ok', pageNum: 1, normX: 0.5, normY: 0.5, text: 'from file', severity: 'major', rects: [[0.1,0.1,0.2,0.02],[2,0,0,0]] },"
"  { id: '<img src=x>', pageNum: 1, normX: 0.5, normY: 0.5, text: 'bad id' },"
"  { id: 'cmt_bad2', pageNum: 0, normX: 0.5, normY: 0.5 } ] });"
"window.__openPDF(btoa(bin), 'unit-test-paper.pdf', 'tok-1', notes, 'test-paper');"
"for (let k = 0; k < 40 && !document.getElementById('page-overlay-4'); k++) await sleep(100);"
"await sleep(300);"
"out.fileCards = document.querySelectorAll('.comment-card').length;"
"out.fileMajor = document.querySelector('.severity-toggle').textContent;"
"out.fileHighlights = document.querySelectorAll('.comment-highlight').length;"
// Text layer built here, so the test does not depend on the window being on screen.
"const doc = await pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;"
"const pg = await doc.getPage(1);"
"const tl = document.createElement('div'); tl.className = 'textLayer'; tl.style.setProperty('--total-scale-factor', '1');"
"const ov = document.getElementById('page-overlay-1'); ov.insertBefore(tl, ov.firstChild);"
"await new pdfjsLib.TextLayer({ textContentSource: await pg.getTextContent(), container: tl, viewport: pg.getViewport({ scale: 1 }) }).render();"
"const walker = document.createTreeWalker(tl, NodeFilter.SHOW_TEXT);"
"let node; while ((node = walker.nextNode()) && !node.data.includes('matched cohort design')) {}"
"out.foundText = !!node;"
"if (node) {"
"  const i = node.data.indexOf('matched cohort design');"
"  const r = document.createRange(); r.setStart(node, i); r.setEnd(node, i + 21);"
"  getSelection().removeAllRanges(); getSelection().addRange(r);"
"  key('c'); await sleep(300);"
"}"
"out.quoted = [...document.querySelectorAll('.comment-quote')].some(q => q.textContent.includes('matched cohort design'));"
"out.highlights = document.querySelectorAll('.comment-highlight').length;"
"out.cards = document.querySelectorAll('.comment-card').length;"
// New note → Major; the file's note → Minor.
"const cards = [...document.querySelectorAll('.comment-card')];"
"const fresh = cards.find(c => c.querySelector('.comment-quote')), old = cards.find(c => !c.querySelector('.comment-quote'));"
"const ta = fresh.querySelector('textarea'); ta.value = 'Why a matched design here?'; ta.dispatchEvent(new Event('input'));"
"fresh.querySelector('.severity-toggle').click();"
"old.querySelector('.severity-toggle').click();"
"out.toggleText = fresh.querySelector('.severity-toggle').textContent;"
"out.majorMarkers = document.querySelectorAll('.comment-marker.major').length;"
"ta.blur(); await sleep(600);"
// Search
"key('f', { metaKey: true }); await sleep(100);"
"const si = document.getElementById('search-input'); si.value = 'cohort'; si.dispatchEvent(new Event('input'));"
"await sleep(1200);"
"out.searchCount = document.getElementById('search-count').textContent;"
"out.searchHits = document.querySelectorAll('.search-hit').length;"
"key('g', { metaKey: true }); await sleep(200);"
"out.searchCount2 = document.getElementById('search-count').textContent;"
"key('Escape'); await sleep(100);"
"out.searchClosed = document.getElementById('search-bar').classList.contains('hidden');"
// Exports
"key('e', { metaKey: true, shiftKey: true }); await sleep(800);"
"key('e', { metaKey: true }); await sleep(800);"
"out.saved = window.__saved.slice();"
// Chapters: one at the top, one where page 2 starts; a note on page 2.
// (Inputs are looked up, not taken from focus: a hidden window runs no rAF.)
"const vc = document.getElementById('viewer-container');"
"vc.scrollTop = 0; await sleep(100);"
"document.getElementById('btn-add-chapter').click(); await sleep(100);"
"let nm = document.querySelectorAll('.chapter-name')[0]; nm.value = 'Introduction'; nm.dispatchEvent(new Event('input')); nm.dispatchEvent(new Event('change'));"
"vc.scrollTop = document.getElementById('page-container-2').offsetTop - 20; await sleep(200);"
"document.getElementById('btn-add-chapter').click(); await sleep(100);"
"nm = document.querySelectorAll('.chapter-name')[1]; nm.value = 'Results'; nm.dispatchEvent(new Event('input')); nm.dispatchEvent(new Event('change'));"
"const ov2 = document.getElementById('page-overlay-2'), b2 = ov2.getBoundingClientRect();"
"ov2.dispatchEvent(new MouseEvent('click', { bubbles: true, altKey: true, clientX: b2.left + b2.width * 0.4, clientY: b2.top + b2.height * 0.3 }));"
"await sleep(200);"
"const ta2 = [...document.querySelectorAll('.comment-textarea')].find(t => !t.value); ta2.value = 'Results need CIs.'; ta2.dispatchEvent(new Event('input')); ta2.blur(); await sleep(600);"
"out.dividers = document.querySelectorAll('.chapter-divider').length;"
"out.colouredCards = document.querySelectorAll('.comment-card.in-chapter').length;"
"out.cardColours = new Set([...document.querySelectorAll('.comment-card.in-chapter')].map(c => c.style.getPropertyValue('--ch'))).size;"
"out.flags = [...document.querySelectorAll('.chapter-flag')].map(f => f.textContent);"
"out.listOrder = [...document.getElementById('comments-list').children].map(n => n.classList.contains('chapter-divider') ? 'CH' : 'C').join('');"
"window.__saved = []; key('e', { metaKey: true, shiftKey: true }); await sleep(800);"
"out.chapterTxt = (window.__saved[0] || {}).body || '';"
"out.notes = window.__notes;"
// Where I left off: scroll to page 2, switch to the sample, come back.
"vc.scrollTop = document.getElementById('page-container-2').offsetTop + 100; vc.dispatchEvent(new Event('scroll')); await sleep(900);"
"window.__recent([{ name: 'unit-test-paper.pdf', folder: 'Reviews', size: bytes.length, identity: 'test-paper' }, { name: 'gone.pdf', folder: 'Old', size: -1 }]);"
"const rows = [...document.querySelectorAll('.recent-item')];"
"out.recentRows = rows.length;"
"out.recentMeta = rows[0] ? rows[0].querySelector('.recent-meta').textContent : '';"
"out.recentCurrent = rows[0] ? rows[0].classList.contains('current') : false;"
"out.recentMissing = rows[1] ? rows[1].disabled : false;"
"document.getElementById('btn-load-sample').click(); await sleep(2000);"
"window.__recentMsgs = []; document.querySelector('.recent-item').click(); await sleep(100);"
"out.recentMsgs = window.__recentMsgs;"
"window.__openPDF(btoa(bin), 'unit-test-paper.pdf', 'tok-2', null, 'test-paper');"
"for (let k = 0; k < 30 && !document.getElementById('toast').textContent.includes('back on'); k++) await sleep(100);"
"out.backToast = document.getElementById('toast').textContent;"
"out.backScroll = vc.scrollTop >= document.getElementById('page-container-2').offsetTop;"
// The built-in sample has no token: it must not write a notes file.
"const before = window.__notes.length;"
"document.getElementById('btn-load-sample').click(); await sleep(2000);"
"document.querySelector('.severity-toggle').click(); await sleep(300);"
"out.sampleWrote = window.__notes.length - before;"
"return JSON.stringify(out);";

@interface T : NSObject <WKNavigationDelegate, WKScriptMessageHandler>
@property (strong) NSString *result; @property (assign) BOOL done; @property (assign) WKWebView *web;
@end

@implementation T
// Stand-ins for the native bridges: record what the page sends.
- (void)userContentController:(WKUserContentController *)u didReceiveScriptMessage:(WKScriptMessage *)m {
    NSDictionary *b = m.body;
    if (![b isKindOfClass:[NSDictionary class]]) return;
    if ([m.name isEqualToString:@"recent"]) {
        NSData *j = [NSJSONSerialization dataWithJSONObject:b options:0 error:nil];
        [self.web evaluateJavaScript:[NSString stringWithFormat:@"window.__recentMsgs && window.__recentMsgs.push(%@)",
            [[NSString alloc] initWithData:j encoding:NSUTF8StringEncoding]] completionHandler:nil];
        return;
    }
    NSString *kind = b[@"docx"] ? @"docx" : @"text";
    NSString *payload = b[@"docx"] ?: b[@"text"] ?: b[@"json"] ?: @"";
    NSString *arr = [m.name isEqualToString:@"notesFile"] ? @"__notes" : @"__saved";
    NSDictionary *rec = [m.name isEqualToString:@"notesFile"]
        ? @{ @"token": b[@"token"] ?: @"", @"json": payload }
        : @{ @"kind": kind, @"name": b[@"fileName"] ?: @"", @"body": payload };
    NSData *j = [NSJSONSerialization dataWithJSONObject:rec options:0 error:nil];
    NSString *js = [NSString stringWithFormat:@"window.%@ && window.%@.push(%@)", arr, arr,
                    [[NSString alloc] initWithData:j encoding:NSUTF8StringEncoding]];
    [self.web evaluateJavaScript:js completionHandler:nil];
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

static BOOL ok = YES;
static void check(BOOL cond, const char *what) {
    if (!cond) { fprintf(stderr, "FAIL: %s\n", what); ok = NO; }
}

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
        for (NSString *h in @[ @"nativeSaveText", @"notesFile", @"recent" ])
            [cfg.userContentController addScriptMessageHandler:t name:h];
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

        NSDictionary *d = [NSJSONSerialization JSONObjectWithData:
            [t.result dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil];
        if (!d) { fprintf(stderr, "FAIL: %s\n", t.result.UTF8String); return 1; }

        check([d[@"foundText"] boolValue], "sample text not in text layer");
        check([d[@"quoted"] boolValue], "select + C did not make a comment quoting the selection");
        check([d[@"highlights"] intValue] > 0, "selected passage not highlighted");
        check([d[@"cards"] intValue] == 2, "expected file note + new note");
        check([d[@"toggleText"] isEqual:@"Major"], "severity toggle did not switch to Major");
        check([d[@"majorMarkers"] intValue] == 1, "caret not marked major");
        check([d[@"searchCount"] hasPrefix:@"1 of "] && [[d[@"searchCount"] substringFromIndex:5] intValue] >= 3,
              "search for 'cohort' should find 3+ matches");
        check([d[@"searchHits"] intValue] > 0, "search match not highlighted");
        check([d[@"searchCount2"] hasPrefix:@"2 of "], "⌘G did not go to next match");
        check([d[@"searchClosed"] boolValue], "Esc did not close search");

        NSArray *saved = d[@"saved"];
        check(saved.count == 2, "expected a .txt and a .docx export");
        if (saved.count == 2) {
            NSString *txt = saved[0][@"body"];
            NSRange maj = [txt rangeOfString:@"MAJOR COMMENTS"], min = [txt rangeOfString:@"MINOR COMMENTS"];
            NSRange q = [txt rangeOfString:@"matched cohort design"], s = [txt rangeOfString:@"from file"];
            check(maj.location != NSNotFound && min.location != NSNotFound, "report sections missing");
            check([txt containsString:@"CONFIDENTIAL COMMENTS TO THE EDITOR"] && [txt containsString:@"RECOMMENDATION"],
                  "template sections missing");
            check(q.location > maj.location && q.location < min.location, "major comment not under Major");
            check(s.location > min.location, "minor comment not under Minor");
            check([saved[1][@"kind"] isEqual:@"docx"] && [saved[1][@"name"] hasSuffix:@"review.docx"], "docx not exported");
            NSData *z = [[NSData alloc] initWithBase64EncodedString:saved[1][@"body"] options:0];
            check(z.length > 4 && memcmp(z.bytes, "PK\x03\x04", 4) == 0, "docx is not a zip");
        }
        check([d[@"fileCards"] intValue] == 1, "notes file: expected 1 valid comment (2 malformed dropped)");
        check([d[@"fileMajor"] isEqual:@"Major"], "notes file: severity not restored");
        check([d[@"fileHighlights"] intValue] == 1, "notes file: out-of-range rect not dropped");
        NSArray *notes = d[@"notes"];
        check(notes.count >= 1 && [notes.lastObject[@"token"] isEqual:@"tok-1"], "notes file not written with its token");
        check(notes.count >= 1 && [notes.lastObject[@"json"] containsString:@"Why a matched design here?"], "notes file missing the note text");
        check([d[@"sampleWrote"] intValue] == 0, "sample document wrote a notes file");

        check([d[@"dividers"] intValue] == 2, "expected 2 chapter dividers");
        check([d[@"colouredCards"] intValue] == 3, "all 3 notes should take their chapter's colour");
        check([d[@"cardColours"] intValue] == 2, "two chapters should give two card colours");
        check([d[@"flags"] isEqual:(@[ @"Introduction", @"Results" ])], "chapter flags on the pages");
        check([d[@"listOrder"] isEqual:@"CHCCCHC"], "gutter order should be chapter, its notes, next chapter, its note");
        NSString *ct = d[@"chapterTxt"];
        NSRange intro = [ct rangeOfString:@"INTRODUCTION"], res = [ct rangeOfString:@"RESULTS"];
        NSRange n1 = [ct rangeOfString:@"matched cohort design"], n2 = [ct rangeOfString:@"Results need CIs."];
        check(intro.location != NSNotFound && res.location != NSNotFound && intro.location < res.location,
              "report should have a section per chapter, in order");
        check(n1.location > intro.location && n1.location < res.location, "page-1 note not under Introduction");
        check(n2.location != NSNotFound && n2.location > res.location, "page-2 note not under Results");
        check([ct containsString:@"— Major comments"] && [ct containsString:@"— Minor comments"], "major/minor split inside chapters");
        check(notes.count && [notes.lastObject[@"json"] containsString:@"\"Results\""], "chapters not saved to notes file");

        check([d[@"recentRows"] intValue] == 2, "recent list should show 2 rows");
        check([d[@"recentMeta"] containsString:@"Reviews"] && [d[@"recentMeta"] containsString:@"3 notes"] &&
              [d[@"recentMeta"] containsString:@"p. 2"], "recent row should show folder, note count, page");
        check([d[@"recentCurrent"] boolValue], "open document not marked current");
        check([d[@"recentMissing"] boolValue], "missing file should be disabled");
        NSArray *rm = d[@"recentMsgs"];
        check(rm.count == 1 && [rm[0][@"action"] isEqual:@"open"] && [rm[0][@"index"] intValue] == 0 &&
              [rm[0][@"name"] isEqual:@"unit-test-paper.pdf"], "clicking a recent row should ask native to open it");
        check([d[@"backToast"] containsString:@"back on page 2"], "reopening should say it went back to page 2");
        check([d[@"backScroll"] boolValue], "reopening should scroll back to page 2");

        if (ok) printf("PASS: select+C, Major toggle, search, report export, notes file, chapters, recent + resume\n");
        else printf("%s\n", t.result.UTF8String);
        return ok ? 0 : 1;
    }
}
