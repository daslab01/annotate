/**
 * Annotate — PDF reader for peer review (journal papers, theses)
 * Core Application Logic
 */

import * as pdfjsLib from './libs/pdfjs/pdf.min.mjs';

(function () {
  'use strict';

  const pdfAssets = new URL('./libs/pdfjs/', import.meta.url);
  window.pdfjsLib = pdfjsLib;
  pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('pdf.worker.min.mjs', pdfAssets).href;

  const maxDocumentBytes = 128 * 1024 * 1024;
  const maxPages = 5000;
  const maxCanvasPixels = 8_000_000;
  const maxCanvasSide = 8192;

  // Application State
  const state = {
    pdfDoc: null,
    pdfBytes: null,
    storageKey: null,
    fileName: 'Document.pdf',
    numPages: 0,
    currentPage: 1,
    zoomScale: 1.0,
    isCommentMode: false,
    isSidebarCollapsed: false,
    comments: [], // { id, pageNum, normX, normY, text, time, severity: 'minor'|'major', quote, rects: [[x,y,w,h]] }
    chapters: [], // { id, name, pageNum, normY } — where each chapter starts
    docIdentity: null,
    documentHash: null,
    docToken: null,   // from the native side; lets notes be written next to the PDF
    search: { q: '', hits: [], i: -1 },
    pageRenders: new Map(), // pageNum -> { canvas, pageObj, viewport }
    tts: {
      active: false,
      paused: false,
      pageNum: 0,
      runs: [],       // { start, end, nx, ny, nw, nh } per text run, normalised to the page
      queue: [],      // sentences of the current page, with char offsets
      index: -1,
      spoken: null,
      audioCache: new Map(),
      gen: 0,          // bumped on every start/skip/stop so stale audio is discarded
      engineReady: false,
      rate: 1.0,
      voiceId: null,
      voices: [],
      pageText: '',
      resumeAt: null   // { pageNum, at } — where reading last stopped
    },
    activeHoverCommentId: null
  };

  // DOM Elements
  const DOM = {
    docTitle: document.getElementById('doc-title'),
    fileInput: document.getElementById('file-input'),
    btnFileMenu: document.getElementById('btn-file-menu'),
    fileMenu: document.getElementById('file-menu'),
    menuItemOpen: document.getElementById('menu-item-open'),
    menuItemSave: document.getElementById('menu-item-save'),
    menuItemSaveAs: document.getElementById('menu-item-save-as'),
    menuItemPrint: document.getElementById('menu-item-print'),
    menuItemExport: document.getElementById('menu-item-export'),
    menuItemExportTxt: document.getElementById('menu-item-export-txt'),
    btnExportComments: document.getElementById('btn-export-comments'),
    saveStatus: document.getElementById('save-status'),
    btnPrevPage: document.getElementById('btn-prev-page'),
    btnNextPage: document.getElementById('btn-next-page'),
    pageNumInput: document.getElementById('page-num-input'),
    pageCount: document.getElementById('page-count'),
    btnZoomIn: document.getElementById('btn-zoom-in'),
    btnZoomOut: document.getElementById('btn-zoom-out'),
    btnFitWidth: document.getElementById('btn-fit-width'),
    zoomLevel: document.getElementById('zoom-level'),
    btnAddComment: document.getElementById('btn-add-comment'),
    btnRead: document.getElementById('btn-read'),
    readBar: document.getElementById('read-bar'),
    btnReadPlay: document.getElementById('btn-read-play'),
    btnReadStop: document.getElementById('btn-read-stop'),
    readVoice: document.getElementById('read-voice'),
    readRate: document.getElementById('read-rate'),
    readNote: document.getElementById('read-note'),
    btnToggleSidebar: document.getElementById('btn-toggle-sidebar'),
    placementBanner: document.getElementById('placement-banner'),
    btnCancelPlacement: document.getElementById('btn-cancel-placement'),
    viewerContainer: document.getElementById('viewer-container'),
    welcomeScreen: document.getElementById('welcome-screen'),
    btnWelcomeOpen: document.getElementById('btn-welcome-open'),
    btnLoadSample: document.getElementById('btn-load-sample'),
    pagesContainer: document.getElementById('pages-container'),
    connectorSvg: document.getElementById('connector-lines-svg'),
    commentsSidebar: document.getElementById('comments-sidebar'),
    commentsList: document.getElementById('comments-list'),
    commentBadge: document.getElementById('comment-badge'),
    btnClearComments: document.getElementById('btn-clear-comments'),
    btnAddChapter: document.getElementById('btn-add-chapter'),
    recentSidebar: document.getElementById('recent-sidebar'),
    recentList: document.getElementById('recent-list'),
    btnToggleRecent: document.getElementById('btn-toggle-recent'),
    btnClearRecent: document.getElementById('btn-clear-recent'),
    btnCollapseSidebar: document.getElementById('btn-collapse-sidebar'),
    toast: document.getElementById('toast'),
    searchBar: document.getElementById('search-bar'),
    searchInput: document.getElementById('search-input'),
    searchCount: document.getElementById('search-count'),
    btnSearchPrev: document.getElementById('btn-search-prev'),
    btnSearchNext: document.getElementById('btn-search-next'),
    btnSearchClose: document.getElementById('btn-search-close')
  };

  // =========================================================================
  // Initialization & Event Listeners
  // =========================================================================
  function init() {
    setupEventListeners();
    setupSearch();
    setupDragAndDrop();
    setupKeyboardShortcuts();
    setupReadAloud();
  }

  function setupEventListeners() {
    // File Menu Toggle
    DOM.btnFileMenu.addEventListener('click', (e) => {
      e.stopPropagation();
      DOM.fileMenu.classList.toggle('hidden');
    });
    document.addEventListener('click', () => DOM.fileMenu.classList.add('hidden'));

    // File Menu Actions
    DOM.menuItemOpen.addEventListener('click', () => DOM.fileInput.click());
    DOM.menuItemSave.addEventListener('click', () => saveAnnotatedDocument(false));
    DOM.menuItemSaveAs.addEventListener('click', () => saveAnnotatedDocument(true));
    DOM.menuItemPrint.addEventListener('click', printDocument);
    DOM.menuItemExport.addEventListener('click', exportCommentsDocx);
    DOM.menuItemExportTxt.addEventListener('click', exportCommentsText);
    DOM.btnExportComments.addEventListener('click', exportCommentsDocx);

    // Notes must never be lost by quitting or closing mid-review.
    window.addEventListener('pagehide', flushSave);
    document.addEventListener('visibilitychange', () => { if (document.hidden) flushSave(); });
    window.__flushSave = () => { flushSave(); savePosition(); return true; };

    // Welcome Screen File Loading
    DOM.btnWelcomeOpen.addEventListener('click', () => DOM.fileInput.click());
    DOM.fileInput.addEventListener('change', handleFileSelect);
    DOM.btnLoadSample.addEventListener('click', loadSamplePDF);

    // Page Navigation
    DOM.btnPrevPage.addEventListener('click', () => scrollToPage(state.currentPage - 1));
    DOM.btnNextPage.addEventListener('click', () => scrollToPage(state.currentPage + 1));
    DOM.pageNumInput.addEventListener('change', (e) => {
      const p = parseInt(e.target.value, 10);
      if (!isNaN(p) && p >= 1 && p <= state.numPages) {
        scrollToPage(p);
      } else {
        e.target.value = state.currentPage;
      }
    });

    // Zoom Controls
    DOM.btnZoomIn.addEventListener('click', () => setZoom(state.zoomScale + 0.15));
    DOM.btnZoomOut.addEventListener('click', () => setZoom(Math.max(0.4, state.zoomScale - 0.15)));
    DOM.btnFitWidth.addEventListener('click', fitToWidth);

    // Comments & Placement
    DOM.btnAddComment.addEventListener('click', toggleCommentMode);
    DOM.btnCancelPlacement.addEventListener('click', () => setCommentMode(false));

    // Sidebar Toggle
    DOM.btnToggleSidebar.addEventListener('click', toggleSidebar);
    DOM.btnCollapseSidebar.addEventListener('click', () => setSidebarCollapsed(true));
    DOM.btnClearComments.addEventListener('click', clearAllComments);
    DOM.btnAddChapter.addEventListener('click', addChapter);
    DOM.btnToggleRecent.addEventListener('click', () => setRecentCollapsed(!DOM.recentSidebar.classList.contains('collapsed')));
    DOM.btnClearRecent.addEventListener('click', () => recentSend({ action: 'clear' }));
    setRecentCollapsed(safeGet('annotate_recent_collapsed') === '1');
    DOM.commentsList.addEventListener('scroll', scheduleConnectorLines, { passive: true });

    // Read Aloud
    DOM.btnRead.addEventListener('click', toggleReadAloud);
    DOM.btnReadPlay.addEventListener('click', toggleReadPause);
    DOM.btnReadStop.addEventListener('click', stopReadAloud);
    DOM.readVoice.addEventListener('change', (e) => {
      state.tts.voiceId = e.target.value;
      safeSet('kichuna_voice', state.tts.voiceId);
      if (state.tts.active) restartCurrentPage();
    });
    DOM.readRate.addEventListener('change', (e) => {
      state.tts.rate = parseFloat(e.target.value);
      safeSet('kichuna_rate', String(state.tts.rate));
      if (state.tts.active) restartCurrentPage();
    });


    // Drag the window by empty space in the top toolbar; double-click to zoom.
    const topBar = document.querySelector('.top-bar');
    const winHandler = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.windowDrag;
    if (topBar && winHandler) {
      topBar.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        if (e.target.closest('button, input, select, textarea, a, label, .dropdown-menu, .page-display')) return;
        e.preventDefault();
        winHandler.postMessage(e.detail >= 2 ? 'zoom' : 'drag');
      });
    }

    // Continuous Scroll Observer
    DOM.viewerContainer.addEventListener('scroll', handleViewerScroll);
    window.addEventListener('resize', handleWindowResize);
    
    // Pinch-to-zoom on Mac Trackpad
    DOM.viewerContainer.addEventListener('wheel', (e) => {
        if (e.ctrlKey) {
            e.preventDefault();
            const zoomDelta = e.deltaY * -0.01;
            setZoom(state.zoomScale + zoomDelta);
        }
    });
  }

  // =========================================================================
  // Keyboard Shortcuts
  // =========================================================================
  function setupKeyboardShortcuts() {
    window.addEventListener('keydown', (e) => {
      const cmd = e.metaKey || e.ctrlKey;
      if (cmd && !e.altKey && (e.key === 'f' || e.key === 'F')) { e.preventDefault(); openSearch(); return; }
      if (cmd && !e.altKey && (e.key === 'g' || e.key === 'G')) { e.preventDefault(); stepSearch(e.shiftKey ? -1 : 1); return; }
      // Don't trigger shortcuts if user is typing in a textarea or input
      if (['INPUT', 'TEXTAREA'].includes(e.target.tagName)) {
        if (e.key === 'Escape') e.target.blur();
        return;
      }

      const plain = !e.metaKey && !e.ctrlKey && !e.altKey;

      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && (e.key === 'z' || e.key === 'Z')) {
        // ⌘Z brings back the last deleted comment(s). Inside a note, the text
        // box keeps its own undo (handled above by the INPUT/TEXTAREA return).
        if (undoStack.length) { e.preventDefault(); undoDelete(); }
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        saveAnnotatedDocument(true);
      } else if ((e.metaKey || e.ctrlKey) && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        saveAnnotatedDocument(false);
      } else if ((e.metaKey || e.ctrlKey) && (e.key === 'e' || e.key === 'E')) {
        e.preventDefault();
        if (e.shiftKey) exportCommentsText(); else exportCommentsDocx();
      } else if ((e.metaKey || e.ctrlKey) && (e.key === 'p' || e.key === 'P')) {
        e.preventDefault();
        printDocument();
      } else if ((e.metaKey || e.ctrlKey) && (e.key === 'o' || e.key === 'O')) {
        e.preventDefault();
        DOM.fileInput.click();
      } else if (plain && (e.key === '+' || e.key === 'c' || e.key === 'C')) {
        e.preventDefault();
        toggleCommentMode();
      } else if (plain && (e.key === 'r' || e.key === 'R')) {
        e.preventDefault();
        toggleReadAloud();
      } else if (e.key === ' ' && state.tts.active) {
        e.preventDefault();
        toggleReadPause();
      } else if (e.key === 'Escape') {
        closeSearch();
        setCommentMode(false);
        stopReadAloud();
      } else if (plain && (e.key === 'ArrowDown' || e.key === 'j')) {
        scrollToPage(state.currentPage + 1);
      } else if (plain && (e.key === 'ArrowUp' || e.key === 'k')) {
        scrollToPage(state.currentPage - 1);
      }
    });
  }

  // =========================================================================
  // Drag and Drop PDF Handling
  // =========================================================================
  function setupDragAndDrop() {
    const dropZone = document.body;

    ['dragenter', 'dragover'].forEach(eventName => {
      dropZone.addEventListener(eventName, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropZone.style.boxShadow = 'inset 0 0 0 3px #f59e0b';
      }, false);
    });

    ['dragleave', 'drop'].forEach(eventName => {
      dropZone.addEventListener(eventName, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropZone.style.boxShadow = 'none';
      }, false);
    });

    dropZone.addEventListener('drop', (e) => {
      const files = e.dataTransfer.files;
      if (files.length > 0 && files[0].type === 'application/pdf') {
        loadFile(files[0]);
      } else {
        showToast('Please drop a valid PDF file.');
      }
    });
  }

  // =========================================================================
  // PDF Document Loading & Continuous Rendering Pipeline
  // =========================================================================
  function handleFileSelect(e) {
    const file = e.target.files[0];
    e.target.value = '';   // so re-opening the same file still fires
    if (file) loadFile(file);
  }

  async function loadFile(file) {
    const token = ++loadToken;
    try {
      if (file.size > maxDocumentBytes) throw new Error('The file exceeds 128 MB.');
      return await renderPDF(new Uint8Array(await file.arrayBuffer()), { name: file.name }, token);
    } catch (err) {
      if (token === loadToken) showToast(err.message || 'Could not read the PDF.');
      return false;
    }
  }

  // Keep the current document and its writable notes active until the next
  // document has successfully loaded and its page layout has been validated.
  let pageObserver = null;
  let zoomTimer = null;
  let loadToken = 0;
  let pendingLoad = null;

  async function renderPDF(data, source, token) {
    if (token !== loadToken) return false;
    if (pendingLoad && !pendingLoad.destroyed) pendingLoad.destroy().catch(() => {});
    let loadingTask;
    try {
      showToast('Loading document...');
      if (data.byteLength > maxDocumentBytes) throw new Error('The file exceeds 128 MB.');
      const hash = source.hash || (!source.sample && crypto.subtle
        ? Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)),
                     b => b.toString(16).padStart(2, '0')).join('')
        : null);
      if (token !== loadToken) return false;
      // PDF.js transfers its copy to its worker. Save needs the original.
      loadingTask = pdfjsLib.getDocument({
        data: data.slice(),
        enableXfa: false,
        useWasm: false,
        disableWorkerRendering: true,
        maxImageSize: 32_000_000,
        canvasMaxAreaInBytes: 32_000_000,
        cMapUrl: new URL('cmaps/', pdfAssets).href,
        standardFontDataUrl: new URL('standard_fonts/', pdfAssets).href,
        iccUrl: new URL('iccs/', pdfAssets).href,
        wasmUrl: new URL('wasm/', pdfAssets).href
      });
      pendingLoad = loadingTask;
      const doc = await loadingTask.promise;
      if (token !== loadToken) return false;
      if (doc.numPages < 1 || doc.numPages > maxPages) throw new Error('Unsupported PDF page count.');
      const pages = [];
      for (let n = 1; n <= doc.numPages; n++) {
        const page = await doc.getPage(n);
        if (token !== loadToken) return false;
        const viewport = page.getViewport({ scale: 1 });
        if (![viewport.width, viewport.height].every(value =>
          Number.isFinite(value) && value > 0 && value <= 200000)) {
          throw new Error('Unsupported PDF page size.');
        }
        pages.push(page);
      }

      flushSave();
      savePosition();
      positionReady = false;
      stopReadAloud();
      if (pageObserver) pageObserver.disconnect();
      for (const r of state.pageRenders.values()) releasePage(r);
      if (state.pdfDoc) state.pdfDoc.loadingTask.destroy().catch(() => {});
      pendingLoad = null;

      state.pdfDoc = doc;
      state.pdfBytes = data;
      state.docToken = source.token || null;
      sidecarWarning = false;
      state.docIdentity = source.identity || null;
      state.documentHash = hash;
      state.fileName = source.name;
      state.storageKey = source.sample ? null
        : `annotate_doc_${source.identity || 'file'}|${hash || doc.fingerprints[0]}|${source.name}`;
      DOM.docTitle.textContent = source.name;
      DOM.docTitle.title = source.name;
      state.numPages = doc.numPages;
      DOM.pageCount.textContent = doc.numPages;
      state.currentPage = 1;
      DOM.pageNumInput.value = '1';
      speechCache.clear();
      resetSearch();
      undoStack.length = 0;
      const legacyKey = `kichuna_doc_${source.name}|${data.length}`;
      loadSavedState(source, legacyKey);

      DOM.welcomeScreen.classList.add('hidden');
      DOM.pagesContainer.classList.remove('hidden');
      DOM.pagesContainer.textContent = '';
      DOM.viewerContainer.scrollTop = 0;
      state.pageRenders.clear();
      pageObserver = new IntersectionObserver(onPageVisibility, {
        root: DOM.viewerContainer,
        rootMargin: '1200px 0px'
      });
      pages.forEach((page, index) => createPageContainer(index + 1, page));

      renderAllComments();
      scheduleConnectorLines();
      const back = state.storageKey ? restorePosition(legacyKey) : 0;
      positionReady = true;
      if (state.docIdentity) safeSet(`annotate_recent_${state.docIdentity}`, state.storageKey);
      renderRecent();
      const count = state.comments.length;
      showToast(`Loaded ${doc.numPages} page${doc.numPages > 1 ? 's' : ''}` +
                (count ? ` · ${count} comment${count > 1 ? 's' : ''} restored` : '') +
                (back ? ` · back on page ${back}` : ''));
      setSaveStatus(count ? 'saved' : 'idle');
      return true;
    } catch (err) {
      if (token === loadToken) {
        console.error('Error loading PDF:', err);
        showToast(err.name === 'PasswordException' ? 'This PDF requires a password.'
          : 'Could not open this PDF. ' + (err.message || ''));
      }
      return false;
    } finally {
      if (pendingLoad === loadingTask) pendingLoad = null;
      if (loadingTask && !loadingTask.destroyed && state.pdfDoc?.loadingTask !== loadingTask) {
        loadingTask.destroy().catch(() => {});
      }
    }
  }

  function createPageContainer(pageNum, page) {
    const unscaledViewport = page.getViewport({ scale: 1.0 });

    const pageDiv = document.createElement('div');
    pageDiv.className = 'page-container';
    pageDiv.id = `page-container-${pageNum}`;
    pageDiv.dataset.pageNum = pageNum;

    const pageTag = document.createElement('div');
    pageTag.className = 'page-number-tag';
    pageTag.textContent = `PAGE ${pageNum}`;
    pageDiv.appendChild(pageTag);

    const canvas = document.createElement('canvas');
    canvas.className = 'pdf-canvas';
    canvas.id = `page-canvas-${pageNum}`;
    canvas.width = 0;   // no bitmap until the page is actually drawn
    canvas.height = 0;
    pageDiv.appendChild(canvas);

    // Interactive overlay for comment markers
    const overlay = document.createElement('div');
    overlay.className = 'page-overlay';
    overlay.id = `page-overlay-${pageNum}`;
    overlay.dataset.pageNum = pageNum;
    overlay.addEventListener('click', (e) => handleOverlayClick(e, pageNum));
    pageDiv.appendChild(overlay);

    DOM.pagesContainer.appendChild(pageDiv);

    state.pageRenders.set(pageNum, {
      canvas, pageDiv, pageObj: page, unscaledViewport,
      renderedScale: 0, task: null, visible: false
    });
    sizePageBox(pageNum);
    pageObserver.observe(pageDiv);
  }

  function sizePageBox(pageNum) {
    const r = state.pageRenders.get(pageNum);
    const w = Math.floor(r.unscaledViewport.width * state.zoomScale);
    const h = Math.floor(r.unscaledViewport.height * state.zoomScale);
    r.pageDiv.style.width = `${w}px`;
    r.pageDiv.style.height = `${h}px`;
    // Until the redraw lands, the old bitmap is stretched rather than blank.
    r.canvas.style.width = `${w}px`;
    r.canvas.style.height = `${h}px`;
  }

  function onPageVisibility(entries) {
    for (const entry of entries) {
      const pageNum = Number(entry.target.dataset.pageNum);
      const r = state.pageRenders.get(pageNum);
      if (!r || r.pageDiv !== entry.target) continue;
      r.visible = entry.isIntersecting;
      if (r.visible) drawPage(pageNum);
      else releasePage(r);
    }
  }

  // Far-off pages give their bitmap back; a long paper at 2x zoom would
  // otherwise hold hundreds of megabytes of canvas.
  function releasePage(r) {
    if (r.task) { r.task.cancel(); r.task = null; }
    if (r.textTask) r.textTask.cancel();
    if (r.textLayer) { r.textLayer.remove(); r.textLayer = null; r.textLayerScale = 0; }
    if (r.renderedScale) {
      r.canvas.width = 0;
      r.canvas.height = 0;
      r.renderedScale = 0;
    }
  }

  async function drawPage(pageNum) {
    const r = state.pageRenders.get(pageNum);
    if (!r || r.renderedScale === state.zoomScale) return;
    if (r.task) { r.task.cancel(); r.task = null; }

    const scale = state.zoomScale;
    const viewport = r.pageObj.getViewport({ scale });
    const ratio = Math.min(window.devicePixelRatio || 1, maxCanvasSide / viewport.width,
      maxCanvasSide / viewport.height, Math.sqrt(maxCanvasPixels / (viewport.width * viewport.height)));
    const off = document.createElement('canvas');
    off.width = Math.max(1, Math.floor(viewport.width * ratio));
    off.height = Math.max(1, Math.floor(viewport.height * ratio));
    let task;
    try {
      task = r.pageObj.render({
        canvas: off,
        viewport,
        transform: [ratio, 0, 0, ratio, 0, 0]
      });
      r.task = task;
      await task.promise;
    } catch (err) {
      if (r.task === task) r.task = null;
      if (err.name !== 'RenderingCancelledException') console.warn('Page rendering failed:', err);
      return;
    }
    if (r.task !== task) return;
    r.task = null;
    r.canvas.width = off.width;
    r.canvas.height = off.height;
    r.canvas.getContext('2d').drawImage(off, 0, 0);
    r.renderedScale = scale;
    ensureTextLayer(pageNum);
  }

  // Invisible, selectable text on top of the page bitmap: drag to select,
  // ⌘C to copy. Sits underneath comment carets and the reading highlight.
  async function ensureTextLayer(pageNum) {
    const r = state.pageRenders.get(pageNum);
    if (!r || r.textLayerPending || (r.textLayer && r.textLayerScale === state.zoomScale)) return;
    r.textLayerPending = true;
    const scale = state.zoomScale;
    const div = document.createElement('div');
    try {
      const textContent = await r.pageObj.getTextContent();
      if (state.pageRenders.get(pageNum) !== r || !r.visible || scale !== state.zoomScale) return;
      div.className = 'textLayer';
      div.style.setProperty('--total-scale-factor', String(scale));
      const overlay = r.pageDiv.querySelector('.page-overlay');
      overlay.insertBefore(div, overlay.firstChild);
      r.textTask = new pdfjsLib.TextLayer({
        textContentSource: textContent,
        container: div,
        viewport: r.pageObj.getViewport({ scale })
      });
      await r.textTask.render();
      if (state.pageRenders.get(pageNum) !== r || !r.visible || scale !== state.zoomScale) return;
      if (r.textLayer) r.textLayer.remove();
      r.textLayer = div;
      r.textLayerScale = scale;
    } catch (err) {
      if (err.name !== 'AbortException') console.warn('Text layer failed for page', pageNum, err);
    } finally {
      if (r.textLayer !== div) div.remove();
      r.textTask = null;
      r.textLayerPending = false;
      if (state.pageRenders.get(pageNum) === r && r.visible && scale !== state.zoomScale) {
        ensureTextLayer(pageNum);
      }
    }
  }

  // =========================================================================
  // Zoom & Fit Controls
  // =========================================================================
  function setZoom(newScale) {
    const clamped = Math.min(3.0, Math.max(0.4, Math.round(newScale * 100) / 100));
    if (clamped === state.zoomScale || !isFinite(clamped)) return;

    // Keep the same spot of the document under the viewport while zooming.
    const vc = DOM.viewerContainer;
    const anchor = vc.scrollHeight ? (vc.scrollTop + vc.clientHeight / 2) / vc.scrollHeight : 0;

    state.zoomScale = clamped;
    DOM.zoomLevel.textContent = `${Math.round(state.zoomScale * 100)}%`;
    state.pageRenders.forEach((r, n) => {
      sizePageBox(n);
      if (r.textLayer) r.textLayer.style.setProperty('--scale-factor', String(clamped));
    });
    vc.scrollTo({ top: anchor * vc.scrollHeight - vc.clientHeight / 2, behavior: 'instant' });
    scheduleConnectorLines();

    // Pinch-zoom fires dozens of events a second; redraw once it settles.
    clearTimeout(zoomTimer);
    zoomTimer = setTimeout(() => {
      state.pageRenders.forEach((r, n) => { if (r.visible) drawPage(n); });
    }, 140);
  }


  function fitToWidth() {
    if (!state.pdfDoc || state.pageRenders.size === 0) return;
    const firstPage = state.pageRenders.get(1);
    if (!firstPage) return;

    const availableWidth = DOM.viewerContainer.clientWidth - 80;
    const unscaledWidth = firstPage.unscaledViewport.width;
    const targetScale = availableWidth / unscaledWidth;
    setZoom(targetScale);
  }

  // =========================================================================
  // Continuous Scroll & Viewport Tracker
  // =========================================================================
  // Scroll fires far more often than the screen repaints; do the work once a frame.
  let scrollFrame = 0;
  function handleViewerScroll() {
    clearTimeout(positionTimer);
    positionTimer = setTimeout(savePosition, 600);
    if (scrollFrame) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0;
      updateCurrentPageFromScroll();
      updateConnectorLines();
    });
  }

  let linesFrame = 0;
  function scheduleConnectorLines() {
    if (linesFrame) return;
    linesFrame = requestAnimationFrame(() => {
      linesFrame = 0;
      updateConnectorLines();
    });
  }

  function updateCurrentPageFromScroll() {
    if (!state.pdfDoc) return;
    const centerY = DOM.viewerContainer.scrollTop + DOM.viewerContainer.clientHeight / 3;

    for (const [i, r] of state.pageRenders) {
      const top = r.pageDiv.offsetTop;
      if (centerY >= top && centerY <= top + r.pageDiv.offsetHeight) {
        if (state.currentPage !== i) {
          state.currentPage = i;
          DOM.pageNumInput.value = i;
        }
        break;
      }
    }
  }

  function scrollToPage(pageNum) {
    if (pageNum < 1 || pageNum > state.numPages) return;
    const pageEl = document.getElementById(`page-container-${pageNum}`);
    if (pageEl) {
      pageEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
      state.currentPage = pageNum;
      DOM.pageNumInput.value = pageNum;
    }
  }

  function handleWindowResize() {
    scheduleConnectorLines();
  }

  // =========================================================================
  // Track-changes comments: a thin caret where you clicked, the note in the
  // right-hand gutter, and a hairline joining the two. Nothing sits on top of
  // the text you are reading.
  // =========================================================================
  // With text selected, C (or the Comment button) comments on exactly that
  // passage. Otherwise it arms click-to-place.
  function toggleCommentMode() {
    if (!state.isCommentMode && commentFromSelection()) return;
    setCommentMode(!state.isCommentMode);
  }

  function commentFromSelection() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return false;
    const quote = String(sel).replace(/\s+/g, ' ').trim();
    if (!quote) return false;
    const range = sel.getRangeAt(0);
    const node = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    const overlay = node && node.closest('.page-overlay');
    if (!overlay) return false;
    const ob = overlay.getBoundingClientRect();
    const clamp = v => Math.round(Math.min(1, Math.max(0, v)) * 10000) / 10000;
    // Only the part on the page where the selection starts.
    const rects = [...range.getClientRects()]
      .filter(r => r.width > 1 && r.height > 1 && r.bottom > ob.top && r.top < ob.bottom)
      .slice(0, 40)
      .map(r => [clamp((r.left - ob.left) / ob.width), clamp((r.top - ob.top) / ob.height),
                 clamp(r.width / ob.width), clamp(r.height / ob.height)]);
    if (!rects.length) return false;
    sel.removeAllRanges();
    const [x, y, , h] = rects[0];
    createComment(Number(overlay.dataset.pageNum), Math.max(0.01, x),
                  Math.min(0.99, Math.max(0.01, y + h / 2)), { quote: quote.slice(0, 1000), rects });
    return true;
  }

  function setCommentMode(active) {
    state.isCommentMode = active;
    if (active) {
      DOM.btnAddComment.classList.add('active');
      DOM.placementBanner.classList.remove('hidden');
      DOM.viewerContainer.classList.add('comment-placement-mode');
    } else {
      DOM.btnAddComment.classList.remove('active');
      DOM.placementBanner.classList.add('hidden');
      DOM.viewerContainer.classList.remove('comment-placement-mode');
    }
  }

  function overlayPoint(e) {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0.01, Math.min(0.99, (e.clientX - rect.left) / rect.width)),
      y: Math.max(0.01, Math.min(0.99, (e.clientY - rect.top) / rect.height))
    };
  }

  function handleOverlayClick(e, pageNum) {
    // ⌥-click comments straight away, without going through Comment mode.
    if (state.isCommentMode || e.altKey) {
      const p = overlayPoint(e);
      createComment(pageNum, p.x, p.y);
      setCommentMode(false);
    } else if (state.tts.active) {
      // While reading, click a word to jump there. When not reading, a click
      // does nothing, so selecting text or clicking around never starts speech.
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && String(sel).trim()) return;
      const rect = e.currentTarget.getBoundingClientRect();
      readFromPoint(pageNum,
        (e.clientX - rect.left) / rect.width,
        (e.clientY - rect.top) / rect.height);
    }
  }

  function newId(prefix) {
    return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  function createComment(pageNum, normX, normY, extra) {
    const newComment = Object.assign({
      id: newId('cmt_'),
      pageNum,
      normX,
      normY,
      text: '',
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      severity: 'minor',
      quote: '',
      rects: []
    }, extra);

    state.comments.push(newComment);
    setSidebarCollapsed(false);
    renderAllComments();
    saveCurrentState();

    requestAnimationFrame(() => {
      const textarea = document.getElementById(`textarea-${newComment.id}`);
      if (textarea) {
        textarea.focus({ preventScroll: true });
        textarea.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });
  }

  function sortedComments() {
    return [...state.comments].sort((a, b) =>
      a.pageNum !== b.pageNum ? a.pageNum - b.pageNum : a.normY - b.normY);
  }

  function el(tag, className, text) {
    const n = document.createElement(tag);
    if (className) n.className = className;
    if (text != null) n.textContent = text;
    return n;
  }

  // =========================================================================
  // Chapters (for long theses): a chapter starts at a point in the document;
  // every comment after it, up to the next chapter, belongs to it.
  // =========================================================================
  const CHAPTER_COLORS = ['#2563eb', '#059669', '#9333ea', '#ea580c', '#0891b2', '#db2777', '#65a30d', '#7c3aed'];
  const before = (a, b) => a.pageNum !== b.pageNum ? a.pageNum < b.pageNum : a.normY <= b.normY;

  function sortedChapters() {
    return [...state.chapters].sort((a, b) =>
      a.pageNum !== b.pageNum ? a.pageNum - b.pageNum : a.normY - b.normY);
  }

  function chapterOf(cmt, chapters) {
    let found = null;
    for (const ch of chapters) if (before(ch, cmt)) found = ch;
    return found;
  }

  function chapterColor(ch, chapters) {
    return CHAPTER_COLORS[chapters.indexOf(ch) % CHAPTER_COLORS.length];
  }

  // Starts at the top of what is on screen, so scroll to where the chapter
  // begins and press + Chapter.
  function addChapter() {
    if (!state.pdfDoc) { showToast('Please open a PDF document first.'); return; }
    const { pageNum, normY } = viewTop();
    const ch = { id: newId('ch_'), name: '', pageNum, normY };
    state.chapters.push(ch);
    setSidebarCollapsed(false);
    renderAllComments();
    saveCurrentState();
    requestAnimationFrame(() => {
      const input = document.getElementById(`chapter-name-${ch.id}`);
      if (input) { input.focus(); input.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
    });
  }

  function chapterDivider(ch, color) {
    const row = el('div', 'chapter-divider');
    row.style.setProperty('--ch', color);
    const name = el('input', 'chapter-name');
    name.id = `chapter-name-${ch.id}`;
    name.type = 'text';
    name.maxLength = 200;
    name.placeholder = 'Chapter name';
    name.value = ch.name;
    name.addEventListener('input', () => { ch.name = name.value; scheduleSave(); });
    name.addEventListener('change', () => { flushSave(); renderChapterFlags(); });
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') name.blur(); });

    const from = el('label', 'chapter-from', 'from p.');
    const page = el('input', 'chapter-page');
    page.type = 'number';
    page.min = 1;
    page.max = state.numPages || 1;
    page.value = ch.pageNum;
    page.title = 'Page where this chapter starts';
    page.addEventListener('change', () => {
      const p = parseInt(page.value, 10);
      if (p >= 1 && p <= state.numPages) { ch.pageNum = p; ch.normY = 0; saveCurrentState(); renderAllComments(); }
      else page.value = ch.pageNum;
    });
    from.appendChild(page);

    const del = el('button', 'comment-action-btn delete', '✕');
    del.title = 'Remove chapter (its comments join the previous chapter)';
    del.addEventListener('click', () => {
      state.chapters = state.chapters.filter(c => c !== ch);
      renderAllComments();
      saveCurrentState();
    });
    row.append(name, from, del);
    return row;
  }

  // A small label on the page where each chapter starts.
  function renderChapterFlags() {
    document.querySelectorAll('.page-overlay .chapter-flag').forEach(f => f.remove());
    const chapters = sortedChapters();
    for (const ch of chapters) {
      const overlay = document.getElementById(`page-overlay-${ch.pageNum}`);
      if (!overlay) continue;
      const flag = el('div', 'chapter-flag', ch.name || 'Untitled chapter');
      flag.style.top = `${ch.normY * 100}%`;
      flag.style.setProperty('--ch', chapterColor(ch, chapters));
      overlay.appendChild(flag);
    }
  }

  function renderAllComments() {
    document.querySelectorAll('.page-overlay .comment-marker, .page-overlay .comment-highlight').forEach(m => m.remove());
    renderChapterFlags();

    const sorted = sortedComments();
    const chapters = sortedChapters();

    sorted.forEach((cmt, index) => {
      const overlay = document.getElementById(`page-overlay-${cmt.pageNum}`);
      if (!overlay) return;
      for (const [x, y, w, h] of cmt.rects || []) {
        const hl = el('div', 'comment-highlight');
        hl.dataset.cmt = cmt.id;
        hl.style.left = `${x * 100}%`;
        hl.style.top = `${y * 100}%`;
        hl.style.width = `${w * 100}%`;
        hl.style.height = `${h * 100}%`;
        overlay.appendChild(hl);
      }
      const marker = el('div', 'comment-marker' + (cmt.severity === 'major' ? ' major' : ''));
      marker.id = `marker-${cmt.id}`;
      marker.style.left = `${cmt.normX * 100}%`;
      marker.style.top = `${cmt.normY * 100}%`;
      marker.title = `#${index + 1}: ${cmt.text || '(empty note)'}`;

      marker.addEventListener('mouseenter', () => highlightComment(cmt.id, true));
      marker.addEventListener('mouseleave', () => highlightComment(cmt.id, false));
      marker.addEventListener('click', (e) => {
        e.stopPropagation();
        setSidebarCollapsed(false);
        highlightComment(cmt.id, true);
        const ta = document.getElementById(`textarea-${cmt.id}`);
        if (ta) { ta.focus({ preventScroll: true }); ta.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
      });
      overlay.appendChild(marker);
    });

    DOM.commentBadge.textContent = state.comments.length;
    DOM.commentsList.textContent = '';

    if (sorted.length === 0 && chapters.length === 0) {
      const empty = el('div', 'empty-comments-state');
      empty.appendChild(el('p', null, 'No comments yet.'));
      empty.appendChild(el('p', 'empty-sub',
        'Press C then click the text, or ⌥-click anywhere, to add a note.'));
      DOM.commentsList.appendChild(empty);
      DOM.connectorSvg.textContent = '';
      return;
    }

    // Built node by node, never via innerHTML: comment text is user content.
    // Chapter dividers are interleaved in reading order.
    let nextCh = 0;
    const dividersUpTo = (pos) => {
      while (nextCh < chapters.length && (!pos || before(chapters[nextCh], pos))) {
        const ch = chapters[nextCh++];
        DOM.commentsList.appendChild(chapterDivider(ch, chapterColor(ch, chapters)));
      }
    };
    sorted.forEach((cmt, index) => {
      dividersUpTo(cmt);
      const card = el('div', 'comment-card');
      card.id = `card-${cmt.id}`;
      const ch = chapterOf(cmt, chapters);
      if (ch) {
        card.classList.add('in-chapter');
        card.style.setProperty('--ch', chapterColor(ch, chapters));
      }

      const top = el('div', 'comment-card-top');
      const meta = el('div', 'comment-card-meta');
      const sev = el('button', 'severity-toggle');
      const paintSev = () => {
        const major = cmt.severity === 'major';
        sev.textContent = major ? 'Major' : 'Minor';
        sev.classList.toggle('major', major);
        const mk = document.getElementById(`marker-${cmt.id}`);
        if (mk) mk.classList.toggle('major', major);
      };
      sev.title = 'Click to switch between Major and Minor';
      sev.addEventListener('click', (e) => {
        e.stopPropagation();
        cmt.severity = cmt.severity === 'major' ? 'minor' : 'major';
        paintSev();
        saveCurrentState();
      });
      paintSev();
      meta.append(el('span', 'comment-ref-badge', `#${index + 1}`), sev,
                  el('span', 'comment-page-badge', `P.${cmt.pageNum}`),
                  el('span', 'comment-time', cmt.time || ''));
      const actions = el('div', 'comment-card-actions');
      const del = el('button', 'comment-action-btn delete', '✕');
      del.title = 'Delete comment';
      actions.appendChild(del);
      top.append(meta, actions);

      const textarea = el('textarea', 'comment-textarea');
      textarea.id = `textarea-${cmt.id}`;
      textarea.placeholder = 'Add your note…';
      textarea.value = cmt.text || '';
      textarea.rows = 2;
      autoGrow(textarea);
      textarea.addEventListener('input', () => {
        cmt.text = textarea.value;
        autoGrow(textarea);
        scheduleSave();
        scheduleConnectorLines();
      });
      textarea.addEventListener('blur', flushSave);

      del.addEventListener('click', (e) => {
        e.stopPropagation();
        deleteComment(cmt.id);
      });

      card.addEventListener('mouseenter', () => highlightComment(cmt.id, true));
      card.addEventListener('mouseleave', () => highlightComment(cmt.id, false));
      card.addEventListener('click', (e) => { if (e.target !== textarea) scrollToMarker(cmt); });

      card.append(top);
      if (cmt.quote) card.append(el('div', 'comment-quote', `“${cmt.quote}”`));
      card.append(textarea);
      DOM.commentsList.appendChild(card);
    });
    dividersUpTo(null);

    scheduleConnectorLines();
  }

  function autoGrow(ta) {
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight || 0, 320) || 44}px`;
  }

  // Typing a note no longer rewrites localStorage on every keystroke.
  let saveTimer = null;
  let saveRevision = 0;
  let lastLocalSave = false;
  let sidecarWarning = false;
  function scheduleSave() {
    clearTimeout(saveTimer);
    if (state.storageKey) setSaveStatus('saving');
    saveTimer = setTimeout(saveCurrentState, 400);
  }

  // Writes any pending note immediately (quit, window close, leaving a note).
  function flushSave() {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; saveCurrentState(); }
  }

  function setSaveStatus(kind) {
    const s = DOM.saveStatus;
    if (!s) return;
    s.classList.toggle('saving', kind === 'saving');
    s.classList.toggle('error', kind === 'error');
    s.textContent = kind === 'saving' ? 'Saving…' : kind === 'saved' ? 'Saved'
                  : kind === 'error' ? 'Not saved!' : '';
    s.title = kind === 'error'
      ? 'Notes could not be stored. Use Export or Save to keep a copy.'
      : 'Notes are saved automatically and come back when you reopen this PDF.';
  }

  function highlightComment(commentId, active) {
    const marker = document.getElementById(`marker-${commentId}`);
    const card = document.getElementById(`card-${commentId}`);
    const line = document.getElementById(`line-${commentId}`);

    if (marker) marker.classList.toggle('active', active);
    document.querySelectorAll(`.comment-highlight[data-cmt="${commentId}"]`)
      .forEach(h => h.classList.toggle('active', active));
    if (card) card.classList.toggle('active', active);
    if (line) line.classList.toggle('active', active);

    state.activeHoverCommentId = active ? commentId : null;
  }

  function scrollToMarker(cmt) {
    const marker = document.getElementById(`marker-${cmt.id}`);
    const target = marker || document.getElementById(`page-container-${cmt.pageNum}`);
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  // Deleting is one click, so every delete can be undone (⌘Z or the toast).
  const undoStack = [];   // snapshots of state.comments taken before a delete
  function snapshotForUndo() {
    undoStack.push(state.comments.map(c => Object.assign({}, c)));
    if (undoStack.length > 30) undoStack.shift();
  }

  function undoDelete() {
    const prev = undoStack.pop();
    if (!prev) return false;
    state.comments = prev;
    setSidebarCollapsed(false);
    renderAllComments();
    saveCurrentState();
    showToast('Comment restored');
    return true;
  }

  function deleteComment(commentId) {
    const cmt = state.comments.find(c => c.id === commentId);
    if (!cmt) return;
    snapshotForUndo();
    state.comments = state.comments.filter(c => c.id !== commentId);
    renderAllComments();
    saveCurrentState();
    showToast(cmt.text && cmt.text.trim() ? 'Comment deleted' : 'Empty comment deleted',
              'Undo ⌘Z', undoDelete);
  }

  function clearAllComments() {
    const n = state.comments.length;
    if (n === 0) return;
    snapshotForUndo();
    state.comments = [];
    renderAllComments();
    saveCurrentState();
    showToast(`Cleared ${n} comment${n > 1 ? 's' : ''}`, 'Undo ⌘Z', undoDelete);
  }

  // =========================================================================
  // Connector hairlines: caret on the page → its card in the gutter
  // =========================================================================
  const SVG_NS = 'http://www.w3.org/2000/svg';

  function updateConnectorLines() {
    const svg = DOM.connectorSvg;
    if (state.isSidebarCollapsed || state.comments.length === 0) {
      svg.textContent = '';
      return;
    }

    // Coordinates are relative to the (non-scrolling) workspace the SVG fills.
    const base = svg.parentElement.getBoundingClientRect();
    const view = DOM.viewerContainer.getBoundingClientRect();
    const list = DOM.commentsList.getBoundingClientRect();
    svg.setAttribute('width', base.width);
    svg.setAttribute('height', base.height);

    const frag = document.createDocumentFragment();
    for (const cmt of state.comments) {
      const marker = document.getElementById(`marker-${cmt.id}`);
      const card = document.getElementById(`card-${cmt.id}`);
      if (!marker || !card) continue;

      const m = marker.getBoundingClientRect();
      if (m.bottom < view.top || m.top > view.bottom) continue;   // caret scrolled out of view
      const c = card.getBoundingClientRect();

      const x1 = m.left + m.width / 2 - base.left;
      const y1 = m.top + m.height / 2 - base.top;
      const x2 = c.left - base.left;
      // A card scrolled out of the list is pointed at from the list's edge.
      const y2 = Math.min(Math.max(c.top + 16, list.top + 4), list.bottom - 4) - base.top;

      const dx = (x2 - x1) * 0.45;
      const path = document.createElementNS(SVG_NS, 'path');
      path.id = `line-${cmt.id}`;
      path.setAttribute('class', 'connector-line' + (state.activeHoverCommentId === cmt.id ? ' active' : ''));
      path.setAttribute('d', `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`);
      frag.appendChild(path);
    }
    svg.textContent = '';
    svg.appendChild(frag);
  }

  // =========================================================================
  // Sidebar Collapse / Expand
  // =========================================================================
  function toggleSidebar() {
    setSidebarCollapsed(!state.isSidebarCollapsed);
  }

  function setSidebarCollapsed(collapsed) {
    state.isSidebarCollapsed = collapsed;
    DOM.commentsSidebar.classList.toggle('collapsed', collapsed);
    DOM.btnToggleSidebar.classList.toggle('active', !collapsed);
    setTimeout(scheduleConnectorLines, 220);
  }

  // =========================================================================
  // Read Aloud — Kokoro neural TTS via the local Python sidecar
  // =========================================================================
  const KOKORO_LOOKAHEAD = 2;   // chunks synthesised ahead of the one playing

  let ttsAudio = null;
  let ttsReqId = 0;
  const ttsPending = new Map();  // request id -> { resolve, reject, timer }
  const speechCache = new Map(); // pageNum -> { text, runs }  (text extraction is not free)

  function ttsSend(msg) {
    const h = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.tts;
    if (!h) return false;
    h.postMessage(msg);
    return true;
  }

  function setupReadAloud() {
    if (!ttsSend({ action: 'start' })) {
      DOM.btnRead.classList.add('hidden');
      return;
    }

    ttsAudio = new Audio();
    ttsAudio.addEventListener('ended', () => playNextSentence());
    ttsAudio.addEventListener('timeupdate', () => trackSpokenPosition());

    window.__kokoroReady = ({ voices }) => {
      state.tts.voices = Array.isArray(voices) ? voices.filter(v => typeof v === 'string') : [];
      const saved = safeGet('kichuna_voice');
      state.tts.voiceId = state.tts.voices.includes(saved) ? saved
        : state.tts.voices.includes('af_heart') ? 'af_heart' : state.tts.voices[0];
      DOM.readVoice.textContent = '';
      state.tts.voices.forEach(v => {
        const opt = document.createElement('option');
        opt.value = v;
        opt.textContent = kokoroVoiceLabel(v);
        if (v === state.tts.voiceId) opt.selected = true;
        DOM.readVoice.appendChild(opt);
      });
      const rate = parseFloat(safeGet('kichuna_rate'));
      if (rate >= 0.5 && rate <= 2) { state.tts.rate = rate; DOM.readRate.value = String(rate); }
      DOM.readNote.classList.add('hidden');
      state.tts.engineReady = true;
    };

    window.__kokoroAudio = (msg) => {
      const waiting = msg && ttsPending.get(msg.id);
      if (!waiting) return;           // superseded request — drop it
      ttsPending.delete(msg.id);
      clearTimeout(waiting.timer);
      if (msg.error || typeof msg.wav !== 'string') waiting.reject(new Error(msg.error || 'no audio'));
      else waiting.resolve(msg);
    };

    window.__kokoroFailed = ({ reason }) => {
      state.tts.engineReady = false;
      DOM.readNote.textContent = String(reason || 'Speech engine unavailable.');
      DOM.readNote.classList.remove('hidden');
      DOM.readBar.classList.remove('hidden');
      showToast('Kokoro engine unavailable.');
    };
  }

  function safeGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function safeSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }

  // Voice ids are coded: first letter language, second gender.
  function kokoroVoiceLabel(id) {
    const [prefix, name] = id.split('_');
    const region = { a: 'US', b: 'UK', e: 'ES', f: 'FR', h: 'HI', i: 'IT', j: 'JP', p: 'PT', z: 'ZH' }[prefix[0]] || '';
    const gender = prefix[1] === 'f' ? 'F' : prefix[1] === 'm' ? 'M' : '';
    const pretty = name ? name[0].toUpperCase() + name.slice(1) : id;
    return `${pretty} — ${region}${gender ? ' ' + gender : ''}`;
  }

  function synthesize(text) {
    const id = ++ttsReqId;
    return new Promise((resolve, reject) => {
      // A wedged engine must not leave the queue waiting forever.
      const timer = setTimeout(() => {
        if (ttsPending.delete(id)) reject(new Error('speech timed out'));
      }, 30000);
      ttsPending.set(id, { resolve, reject, timer });
      ttsSend({ action: 'synth', id, text, gen: state.tts.gen,
                voice: state.tts.voiceId, speed: state.tts.rate });
    });
  }

  // Synthesis cost is linear in chunk length — a 234-character chunk takes about
  // 4.7s before any sound. Semicolons and colons therefore end a chunk too.
  const CHUNK_MAX = 200;
  const FIRST_CHUNK_MAX = 90;   // the one the listener is actually waiting on

  // Splits text[from..] into chunks whose offsets index into the full page text.
  function splitSentences(text, from) {
    const out = [];
    let start = from;
    for (let i = from; i < text.length; i++) {
      const c = text[i];
      const ends = '.!?;:'.includes(c) && /\s/.test(text[i + 1] || ' ') && !isAbbrev(text, i);
      const overlong = (i - start) > CHUNK_MAX && /\s/.test(c);
      if (ends || overlong || i === text.length - 1) {
        const raw = text.slice(start, i + 1);
        if (raw.trim().length > 1) out.push({ start, end: i + 1, text: tidyForSpeech(raw) });
        start = i + 1;
      }
    }
    return out;
  }

  // "e.g.", "et al.", "Fig. 2", "vs." must not end a chunk mid-thought.
  const ABBREV = /(?:^|[\s(])(?:e\.g|i\.e|et al|Fig|Figs|Eq|Eqs|Ref|Refs|vs|approx|cf|No|Dr|Prof|Tab|Suppl|ca)\.$/i;
  function isAbbrev(text, i) {
    return text[i] === '.' && ABBREV.test(text.slice(Math.max(0, i - 8), i + 1));
  }

  // Line-wrap newlines and citation brackets read badly aloud.
  function tidyForSpeech(s) {
    return s.replace(/\s+/g, ' ')
            .replace(/\[(?:\d+(?:[–\-,]\s*\d+)*)\]/g, '')   // [12], [3-5], [1, 4]
            .replace(/\s+([.,;:!?])/g, '$1')
            .trim();
  }

  // Nothing is cached when reading starts or jumps, so the first chunk is dead
  // air. Cut it at a word boundary so sound starts sooner.
  function splitFirstChunk(chunks) {
    const first = chunks[0];
    if (!first || first.text.length <= FIRST_CHUNK_MAX) return chunks;

    const raw = state.tts.pageText.slice(first.start, first.end);
    const cut = raw.lastIndexOf(' ', FIRST_CHUNK_MAX);
    if (cut < 30) return chunks;

    const head = { start: first.start, end: first.start + cut, text: tidyForSpeech(raw.slice(0, cut)) };
    const tail = { start: first.start + cut, end: first.end, text: tidyForSpeech(raw.slice(cut)) };
    if (!head.text || !tail.text) return chunks;
    return [head, tail, ...chunks.slice(1)];
  }

  // Content-stream order, which is reading order for most single- and
  // two-column papers produced by LaTeX or Word.
  //
  // What a reviewer does not want read out is left out of the text entirely
  // (so it is never spoken, highlighted or jumped to):
  //   * line numbers in the margins (manuscript proofs, bioRxiv)
  //   * running headers and footers (journal name, "Page 9 of 29", URLs)
  //   * superscript citation numbers (Nature style: "...in mice¹²,¹³.")
  //   * small-print footnotes at the bottom of the page
  // A "References" heading is remembered so reading can stop there.
  const REFS_HEADING = /^(references|references and notes|bibliography|literature cited|works cited)$/i;

  function percentile(values, p) {
    if (!values.length) return 0;
    const s = [...values].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.max(0, Math.floor(p * (s.length - 1))))];
  }

  async function getPageSpeech(pageNum) {
    if (speechCache.has(pageNum)) return speechCache.get(pageNum);
    const r = state.pageRenders.get(pageNum);
    if (!r) return { text: '', runs: [], refsAt: null };

    const content = await r.pageObj.getTextContent();
    const vp = r.unscaledViewport;

    // Geometry of every run first, so the body text column can be measured.
    const items = [];
    for (const item of content.items) {
      if (!item.str) continue;
      const tx = pdfjsLib.Util.transform(vp.transform, item.transform);
      const h = Math.hypot(tx[2], tx[3]);
      items.push({
        item, s: item.str.trim(),
        nx: tx[4] / vp.width, ny: (tx[5] - h) / vp.height,
        nw: item.width / vp.width, nh: h / vp.height
      });
    }

    const body = items.filter(it => it.s.length >= 20);
    const hasBody = body.length >= 3;
    const leftEdge = hasBody ? percentile(body.map(it => it.nx), 0.05) : 0;
    const rightEdge = hasBody ? percentile(body.map(it => it.nx + it.nw), 0.95) : 1;
    const bodyH = percentile((hasBody ? body : items).map(it => it.nh), 0.5);

    const lineNums = [];   // margin line numbers, kept for "line 180" in exports
    const skip = (it) => {
      const s = it.s;
      if (!s) return false;
      const numeric = /\d/.test(s) && /^[\d\s.,;:–\-()\[\]]+$/.test(s);
      // Line numbers: short numbers outside the text column.
      if (numeric && s.length <= 5 &&
          (it.nx + it.nw <= leftEdge + 0.004 || it.nx >= rightEdge - 0.004)) {
        if (/^\d+$/.test(s)) lineNums.push({ n: parseInt(s, 10), nx: it.nx, cy: it.ny + it.nh / 2, nh: it.nh });
        return true;
      }
      // Running header / footer bands.
      if ((it.ny + it.nh < 0.065 || it.ny > 0.935) && s.length < 140) return true;
      // Superscript citation numbers.
      if (numeric && bodyH && it.nh < 0.8 * bodyH) return true;
      // Small-print footnotes in the lower part of the page.
      if (bodyH && it.ny > 0.75 && it.nh < 0.82 * bodyH) return true;
      return false;
    };

    let text = '';
    const runs = [];
    let refsAt = null;

    for (const it of items) {
      if (skip(it)) {
        if (it.item.hasEOL && text && !/\s$/.test(text)) text += ' ';
        continue;
      }
      if (refsAt === null && REFS_HEADING.test(it.s) && (!bodyH || it.nh >= 0.9 * bodyH)) {
        refsAt = text.length;
      }
      const start = text.length;
      text += it.item.str;
      runs.push({ start, end: text.length, nx: it.nx, ny: it.ny, nw: it.nw, nh: it.nh });
      if (it.item.hasEOL) {
        if (text.endsWith('-')) { text = text.slice(0, -1); runs[runs.length - 1].end -= 1; }
        else text += '\n';
      } else if (!text.endsWith(' ')) {
        text += ' ';
      }
    }
    const result = { text, runs, refsAt, lineNums };
    speechCache.set(pageNum, result);
    return result;
  }

  // The character under the pointer: nearest text run, then the proportional
  // position inside it, snapped back to the start of that word.
  function charAtPoint(text, runs, nx, ny) {
    let best = null, bestDist = Infinity;
    for (const r of runs) {
      const cx = Math.min(Math.max(nx, r.nx), r.nx + r.nw);
      const cy = Math.min(Math.max(ny, r.ny), r.ny + r.nh);
      // Vertical distance weighs more: a click belongs to the line it is on.
      const d = (nx - cx) * (nx - cx) + 4 * (ny - cy) * (ny - cy);
      if (d < bestDist) { bestDist = d; best = r; }
    }
    if (!best) return -1;
    const frac = best.nw > 0 ? Math.min(1, Math.max(0, (nx - best.nx) / best.nw)) : 0;
    let at = best.start + Math.floor(frac * (best.end - best.start));
    while (at > best.start && /\S/.test(text[at - 1])) at--;
    return at;
  }

  // First line of text at or below a vertical position on the page.
  function charAtTopOf(runs, ny) {
    let best = null;
    for (const r of runs) {
      if (r.ny + r.nh * 0.5 >= ny && (!best || r.ny < best.ny - 0.002 ||
          (Math.abs(r.ny - best.ny) <= 0.002 && r.nx < best.nx))) best = r;
    }
    return best ? best.start : 0;
  }

  // Abandons everything in flight: the sidecar drops queued work with an older
  // generation, and any promise still outstanding here stops mattering.
  function bumpGeneration() {
    state.tts.gen += 1;
    ttsPending.forEach(p => { clearTimeout(p.timer); p.reject(new Error('superseded')); });
    ttsPending.clear();
    state.tts.audioCache = new Map();
  }

  // R / the Read button: resume where reading last stopped if that spot is on
  // screen; otherwise start at the first line visible in the window.
  async function toggleReadAloud() {
    if (!state.pdfDoc) { showToast('Please open a PDF document first.'); return; }
    if (state.tts.active) { stopReadAloud(); return; }

    const last = state.tts.resumeAt;
    if (last && isPageOnScreen(last.pageNum)) {
      startReadAloud(last.pageNum, last.at);
      return;
    }
    // The page showing at the top of the window, and how far down it we are.
    const top = DOM.viewerContainer.scrollTop + 24;
    let pageNum = state.currentPage, topNy = 0;
    for (const [n, r] of state.pageRenders) {
      if (r.pageDiv.offsetTop + r.pageDiv.offsetHeight > top) {
        pageNum = n;
        topNy = Math.max(0, (top - r.pageDiv.offsetTop) / r.pageDiv.offsetHeight);
        break;
      }
    }
    const { runs } = await getPageSpeech(pageNum);
    startReadAloud(pageNum, topNy > 0 ? charAtTopOf(runs, topNy) : 0);
  }

  function isPageOnScreen(pageNum) {
    const r = state.pageRenders.get(pageNum);
    if (!r) return false;
    const a = r.pageDiv.getBoundingClientRect(), v = DOM.viewerContainer.getBoundingClientRect();
    return a.bottom > v.top && a.top < v.bottom;
  }

  async function startReadAloud(pageNum, fromChar) {
    bumpGeneration();
    if (ttsAudio) { ttsAudio.pause(); ttsAudio.removeAttribute('src'); }
    state.tts.active = true;
    state.tts.paused = false;
    state.tts.pageNum = pageNum;
    state.tts.follow = true;   // bring the first highlighted line into view
    DOM.btnRead.classList.add('active');
    DOM.readBar.classList.remove('hidden');
    DOM.viewerContainer.classList.add('reading');
    setReadPlayLabel();
    const gen = state.tts.gen;
    await loadPageQueue(pageNum, fromChar || 0);
    if (gen !== state.tts.gen) return;   // another click arrived meanwhile
    playNextSentence();
  }

  async function loadPageQueue(pageNum, fromChar) {
    const { text, runs, refsAt } = await getPageSpeech(pageNum);
    const from = Math.max(0, fromChar);
    state.tts.runs = runs;
    state.tts.pageText = text;
    let chunks = splitSentences(text, from);
    // Reading stops at "References" — unless you started inside them.
    state.tts.refsAt = null;
    if (refsAt !== null && from < refsAt) {
      state.tts.refsAt = refsAt;
      chunks = chunks
        .filter(c => c.start < refsAt)
        .map(c => c.end <= refsAt ? c
          : { start: c.start, end: refsAt, text: tidyForSpeech(text.slice(c.start, refsAt)) })
        .filter(c => c.text.length > 1);
    }
    state.tts.queue = splitFirstChunk(chunks);
    state.tts.index = -1;
    state.tts.audioCache = new Map();
  }

  async function readFromPoint(pageNum, normX, normY) {
    const { text, runs } = await getPageSpeech(pageNum);
    const at = runs.length ? charAtPoint(text, runs, normX, normY) : -1;
    if (at < 0) { showToast('No selectable text there.'); return; }
    clearSpokenHighlight();
    startReadAloud(pageNum, at);
  }

  function prefetchAhead() {
    const q = state.tts.queue;
    const end = Math.min(q.length, state.tts.index + KOKORO_LOOKAHEAD + 1);
    for (let i = Math.max(0, state.tts.index); i < end; i++) {
      if (state.tts.audioCache.has(i)) continue;
      const p = synthesize(q[i].text);
      p.catch(() => {});  // a dropped prefetch is not an error
      state.tts.audioCache.set(i, p);
    }
  }

  async function playNextSentence() {
    if (!state.tts.active || state.tts.paused) return;

    state.tts.index += 1;
    const q = state.tts.queue;

    if (state.tts.index >= q.length) {
      if (state.tts.refsAt !== null && state.tts.refsAt !== undefined) {
        const at = { pageNum: state.tts.pageNum, at: state.tts.refsAt };
        stopReadAloud();
        state.tts.resumeAt = at;   // R reads the references, if you want them
        showToast('Stopped at References. Press R to read them.');
        return;
      }
      if (state.tts.pageNum >= state.numPages) {
        showToast('Finished reading.');
        state.tts.resumeAt = null;
        stopReadAloud();
        return;
      }
      state.tts.pageNum += 1;
      state.tts.follow = true;
      scrollToPage(state.tts.pageNum);
      const gen = state.tts.gen;
      await loadPageQueue(state.tts.pageNum, 0);
      if (gen === state.tts.gen) playNextSentence();
      return;
    }

    prefetchAhead();

    const gen = state.tts.gen;
    const index = state.tts.index;
    let clip;
    try {
      clip = await state.tts.audioCache.get(index);
    } catch (err) {
      if (gen !== state.tts.gen) return;   // a newer passage took over
      console.error('Kokoro synthesis failed:', err);
      playNextSentence();                  // skip the bad chunk rather than stall
      return;
    }
    if (!state.tts.active || !clip || gen !== state.tts.gen) return;
    state.tts.audioCache.delete(index - 1);  // free audio already spoken

    ttsAudio.src = `data:audio/wav;base64,${clip.wav}`;
    ttsAudio.play().catch(() => {});
    highlightSentence(index);
  }

  function toggleReadPause() {
    if (!state.tts.active) return;
    state.tts.paused = !state.tts.paused;
    if (state.tts.paused) {
      ttsAudio.pause();
    } else if (ttsAudio.src && !ttsAudio.ended) {
      ttsAudio.play().catch(() => {});
    } else {
      state.tts.index -= 1;   // paused between chunks: replay the pending one
      playNextSentence();
    }
    setReadPlayLabel();
  }

  function setReadPlayLabel() {
    DOM.btnReadPlay.textContent = state.tts.paused ? 'Resume' : 'Pause';
  }

  function stopReadAloud() {
    if (!state.tts.active) return;
    const cur = state.tts.queue[state.tts.index];
    if (cur) state.tts.resumeAt = { pageNum: state.tts.pageNum, at: cur.start };
    state.tts.active = false;
    state.tts.paused = false;
    state.tts.spoken = null;
    bumpGeneration();
    if (ttsAudio) { ttsAudio.pause(); ttsAudio.removeAttribute('src'); ttsAudio.load(); }
    clearSpokenHighlight();
    DOM.btnRead.classList.remove('active');
    DOM.readBar.classList.add('hidden');
    DOM.viewerContainer.classList.remove('reading');
  }

  function restartCurrentPage() {
    if (!state.tts.active) return;
    // Voice and speed are baked into the audio, so anything already synthesised
    // is stale and has to be thrown away.
    const resumeAt = state.tts.queue[state.tts.index];
    startReadAloud(state.tts.pageNum, resumeAt ? resumeAt.start : 0);
  }

  function highlightSentence(index) {
    const sentence = state.tts.queue[index];
    if (!sentence) return;
    state.tts.spoken = sentence;
    paintHighlight(sentence.start);
  }

  // Kokoro returns audio without word timings, so the marker is advanced by how
  // far through the clip we are. Even pacing makes this track closely enough.
  function trackSpokenPosition() {
    if (!state.tts.active) return;   // a late timeupdate after Stop must not repaint
    const sentence = state.tts.spoken;
    if (!sentence || !ttsAudio || !ttsAudio.duration) return;
    const progress = Math.min(1, ttsAudio.currentTime / ttsAudio.duration);
    paintHighlight(sentence.start + progress * (sentence.end - sentence.start));
  }

  let lastRun = null;
  function paintHighlight(at) {
    if (!state.tts.active) return;
    const run = state.tts.runs.find(r => at >= r.start && at < r.end)
             || state.tts.runs.find(r => r.end > at);
    if (!run) return;

    const overlay = document.getElementById(`page-overlay-${state.tts.pageNum}`);
    if (!overlay) return;

    let mark = document.getElementById('tts-highlight');
    if (!mark || mark.parentElement !== overlay) {
      clearSpokenHighlight();
      mark = el('div', 'tts-highlight');
      mark.id = 'tts-highlight';
      overlay.appendChild(mark);
    }
    if (run === lastRun && mark.isConnected) return;  // timeupdate fires ~4x/s
    lastRun = run;

    mark.style.left = `${run.nx * 100}%`;
    mark.style.top = `${(run.ny + run.nh * 0.18) * 100}%`;
    mark.style.width = `${run.nw * 100}%`;
    mark.style.height = `${run.nh * 1.06 * 100}%`;
    keepHighlightVisible(mark);
  }

  let autoScrollUntil = 0;
  function keepHighlightVisible(mark) {
    if (performance.now() < autoScrollUntil) return;
    const vc = DOM.viewerContainer;
    const box = mark.getBoundingClientRect();
    const view = vc.getBoundingClientRect();
    const offScreen = box.bottom < view.top || box.top > view.bottom;
    if (offScreen && !state.tts.follow) return;   // you scrolled away: stay put
    state.tts.follow = false;
    if (box.top < view.top + 70 || box.bottom > view.bottom - 60) {
      autoScrollUntil = performance.now() + 700;
      vc.scrollTo({ top: vc.scrollTop + (box.top - view.top) - view.height / 3, behavior: 'smooth' });
    }
  }

  function clearSpokenHighlight() {
    lastRun = null;
    const mark = document.getElementById('tts-highlight');
    if (mark) mark.remove();
  }


  // =========================================================================
  // File Menu Operations: Save, Save As, Print
  // =========================================================================
  // Standard PDF fonts are WinAnsi-only; a stray smart quote or emoji in a
  // comment would otherwise throw and abort the whole save.
  function winAnsi(str) {
    return String(str)
      .replace(/[‘’]/g, "'")
      .replace(/[“”]/g, '"')
      .replace(/[–—]/g, '-')
      .replace(/[^\x20-\x7E\xA0-\xFF\n]/g, '?');
  }

  function wrapText(text, font, size, maxWidth) {
    const out = [];
    for (const para of text.split('\n')) {
      let line = '';
      for (const word of para.split(/\s+/)) {
        const tryLine = line ? line + ' ' + word : word;
        if (font.widthOfTextAtSize(tryLine, size) <= maxWidth || !line) line = tryLine;
        else { out.push(line); line = word; }
      }
      out.push(line);
    }
    return out;
  }

  // Remove automatic actions, action chains, embedded files and active
  // annotation types from an annotated copy. Keep internal navigation and
  // ordinary web links that require a click in the receiving PDF reader.
  function stripActiveContent(pdfDoc) {
    const { PDFName, PDFDict, PDFArray, PDFRawStream, PDFString, PDFHexString } = PDFLib;
    const n = key => PDFName.of(key);
    const catalog = pdfDoc.catalog;
    const names = catalog.lookup(n('Names'));
    if (names instanceof PDFDict) {
      names.delete(n('JavaScript'));
      names.delete(n('EmbeddedFiles'));
    }
    const form = catalog.lookup(n('AcroForm'));
    if (form instanceof PDFDict) form.delete(n('XFA'));

    const safeAction = action => {
      if (!(action instanceof PDFDict)) return false;
      const kind = action.lookup(n('S'));
      if (kind === n('GoTo')) return true;
      if (kind !== n('URI')) return false;
      const uri = action.lookup(n('URI'));
      if (!(uri instanceof PDFString || uri instanceof PDFHexString)) return false;
      try { return ['https:', 'http:'].includes(new URL(uri.decodeText()).protocol); }
      catch (_) { return false; }
    };

    const seen = new Set();
    const objects = pdfDoc.context.enumerateIndirectObjects().map(([, obj]) => obj);
    while (objects.length) {
      const obj = objects.pop();
      if (seen.has(obj)) continue;
      if (obj instanceof PDFRawStream) { objects.push(obj.dict); continue; }
      if (!(obj instanceof PDFDict || obj instanceof PDFArray)) continue;
      seen.add(obj);
      if (obj instanceof PDFArray) {
        for (let i = 0; i < obj.size(); i++) objects.push(obj.get(i));
        continue;
      }
      const action = obj.lookup(n('A'));
      if (action instanceof PDFDict && action.has(n('S')) && !safeAction(action)) obj.delete(n('A'));
      // An action dictionary can also exist on its own in the object table.
      if (obj.get(n('Type')) === n('Action') || obj.has(n('JS')) || obj.has(n('Next'))) {
        if (obj.get(n('S')) instanceof PDFName) obj.delete(n('Next'));
        if (obj.has(n('JS'))) { obj.delete(n('JS')); obj.delete(n('S')); }
      }
      for (const key of ['AA', 'OpenAction', 'AF', 'EF']) obj.delete(n(key));
      for (const [, value] of obj.entries()) objects.push(value);
    }

    const active = new Set(['FileAttachment', 'RichMedia', 'Screen', 'Movie', 'Sound', '3D']
      .map(n));
    for (const page of pdfDoc.getPages()) {
      const annots = page.node.lookup(n('Annots'));
      if (!(annots instanceof PDFArray)) continue;
      for (let i = annots.size() - 1; i >= 0; i--) {
        const annotation = annots.lookup(i);
        if (annotation instanceof PDFDict && active.has(annotation.lookup(n('Subtype')))) annots.remove(i);
      }
    }
  }

  async function saveAnnotatedDocument(isSaveAs) {
    if (!state.pdfBytes) {
      showToast('Please open a PDF document first.');
      return;
    }

    try {
      showToast('Saving document...');
      const sourceName = state.fileName;
      const outFileName = `annotated-${sourceName}`;
      const sorted = sortedComments().map(comment => ({ ...comment }));
      const chapters = sortedChapters().map(chapter => ({ ...chapter }));
      const viewports = Array.from(state.pageRenders.values(), item => item.unscaledViewport);
      const { PDFDocument, rgb, StandardFonts, degrees } = PDFLib;
      const pdfDoc = await PDFDocument.load(state.pdfBytes);
      stripActiveContent(pdfDoc);
      const helveticaFont = await pdfDoc.embedFont(StandardFonts.Helvetica);
      const helveticaBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
      const pages = pdfDoc.getPages();

      // Comments: a thin caret where the note was placed and the note's number
      // in the right margin at the same height. Nothing is drawn over the words.
      const amber = rgb(0.85, 0.47, 0.04);

      sorted.forEach((cmt, index) => {
        if (cmt.pageNum > pages.length) return;
        const page = pages[cmt.pageNum - 1];
        const view = viewports[cmt.pageNum - 1];
        if (!view) return;
        const { width, height } = view;
        const point = (x, y) => {
          const [pdfX, pdfY] = view.convertToPdfPoint(x, y);
          return { x: pdfX, y: pdfY };
        };
        const x = width * cmt.normX;
        const y = height * cmt.normY;
        for (const [rx, ry, rw, rh] of cmt.rects || []) {
          const first = point(width * rx, height * ry);
          const last = point(width * (rx + rw), height * (ry + rh));
          page.drawRectangle({ x: Math.min(first.x, last.x), y: Math.min(first.y, last.y),
            width: Math.abs(last.x - first.x), height: Math.abs(last.y - first.y),
            color: rgb(1, 0.85, 0.2), opacity: 0.35 });
        }
        page.drawLine({ start: point(x, y - 6), end: point(x, y + 6), thickness: 1.2, color: amber });
        page.drawText(String(index + 1), {
          ...point(width - 14, y + 2.5), rotate: degrees(view.rotation),
          size: 7, font: helveticaBold, color: amber
        });
      });

      // Comments page(s): every note, wrapped, spilling onto further pages as needed.
      if (sorted.length > 0) {
        const margin = 50, lineH = 13, size = 10;
        let page, y, pageWidth;
        const newPage = () => {
          page = pdfDoc.addPage();
          const sz = page.getSize();
          pageWidth = sz.width;
          y = sz.height - margin;
        };
        newPage();
        page.drawText('Comments', { x: margin, y, size: 16, font: helveticaBold, color: rgb(0.1, 0.1, 0.1) });
        y -= 18;
        page.drawText(winAnsi(`${sourceName} — ${sorted.length} note${sorted.length > 1 ? 's' : ''}`),
                      { x: margin, y, size: 9, font: helveticaFont, color: rgb(0.45, 0.45, 0.45) });
        y -= 24;

        sorted.forEach((cmt, idx) => {
          const lines = wrapText(winAnsi(cmt.text || '(no text)'), helveticaFont, size,
                                 pageWidth - margin * 2 - 15);
          if (y - lineH * Math.min(lines.length + 1, 3) < margin) newPage();
          const ch = chapterOf(cmt, chapters);
          page.drawText(winAnsi(`#${idx + 1}  ·  page ${cmt.pageNum}  ·  ${cmt.severity === 'major' ? 'Major' : 'Minor'}` +
                                (ch ? `  ·  ${ch.name || 'Untitled chapter'}` : '')), {
            x: margin, y, size: 9.5, font: helveticaBold, color: amber
          });
          y -= lineH + 1;
          for (const line of lines) {
            if (y < margin) newPage();
            page.drawText(line, { x: margin + 15, y, size, font: helveticaFont, color: rgb(0.2, 0.2, 0.2) });
            y -= lineH;
          }
          y -= 10;
        });
      }

      const modifiedBytes = await pdfDoc.save();

      // Convert Uint8Array to base64 using FileReader (non-blocking and handles large files)
      const blob = new Blob([modifiedBytes], { type: 'application/pdf' });
      const reader = new FileReader();
      if (modifiedBytes.length > maxDocumentBytes) {
        showToast('The exported PDF exceeds 128 MB.');
        return;
      }
      reader.onerror = () => showToast('Could not encode the PDF for saving.');
      reader.onload = function() {
          const base64Data = reader.result.split(',')[1];
          
          if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.nativeSave) {
              window.webkit.messageHandlers.nativeSave.postMessage({
                  pdfData: base64Data,
                  fileName: outFileName,
                  isSaveAs: isSaveAs
              });
          } else {
              downloadBlob(modifiedBytes, outFileName, 'application/pdf');
          }
          
          showToast(`Saving ${outFileName}...`);
      };
      reader.readAsDataURL(blob);
    } catch (err) {
      console.error('Save error:', err);
      showToast('Failed to save document.');
    }
  }

  function printDocument() {
    if (!state.pdfDoc) {
      showToast('Please open a PDF document first.');
      return;
    }
    
    if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.nativePrint) {
        window.webkit.messageHandlers.nativePrint.postMessage({});
    } else {
        window.print();
    }
  }

  function downloadBlob(bytes, filename, mimeType) {
    const blob = new Blob([bytes], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  // =========================================================================
  // Export Comments as plain text — ready to paste into a review form.
  //
  //   #3  Page 10, line 180
  //       "…because each matched pair is nested within a single cohort…"
  //       Why paired design if pairs are nested within cohort? Justify.
  // =========================================================================
  // The manuscript line number beside a point on the page, if the PDF has them.
  // With two columns of numbers (per-page and running), the running one — the
  // column nearest the text — is what reviewers cite.
  function lineNumberAt(lineNums, ny) {
    if (!lineNums || !lineNums.length) return null;
    let best = null;
    for (const l of lineNums) {
      const d = Math.abs(l.cy - ny);
      if (d > Math.max(0.012, l.nh * 0.9)) continue;
      if (!best || d < best.d - 0.002 || (Math.abs(d - best.d) <= 0.002 && l.nx > best.nx)) {
        best = { d, n: l.n, nx: l.nx };
      }
    }
    return best ? best.n : null;
  }

  // A short quote of the words at the comment's caret.
  function quoteAt(text, runs, nx, ny) {
    if (!runs.length) return '';
    const at = charAtPoint(text, runs, nx, ny);
    if (at < 0) return '';
    let a = Math.max(0, at - 45), b = Math.min(text.length, at + 75);
    while (a > 0 && /\S/.test(text[a - 1])) a--;
    while (b < text.length && /\S/.test(text[b])) b++;
    const q = text.slice(a, b).replace(/\s+/g, ' ').trim();
    return q ? `${a > 0 ? '…' : ''}${q}${b < text.length ? '…' : ''}` : '';
  }

  // [{ n, where, quote, lines, major }] — one entry per note, in reading order.
  async function collectComments() {
    const out = [];
    const sorted = sortedComments();
    const chapters = sortedChapters();
    for (let i = 0; i < sorted.length; i++) {
      const c = sorted[i];
      let where = `Page ${c.pageNum}`, quote = '';
      try {
        const sp = await getPageSpeech(c.pageNum);
        const ln = lineNumberAt(sp.lineNums, c.normY);
        if (ln !== null) where += `, line ${ln}`;
        quote = c.quote || quoteAt(sp.text, sp.runs, c.normX, c.normY);
      } catch (e) { quote = c.quote || ''; /* page text unavailable: page number alone */ }
      const note = (c.text || '').trim();
      out.push({ n: i + 1, where, quote, major: c.severity === 'major', chapter: chapterOf(c, chapters),
                 lines: note ? note.split(/\r?\n/) : ['(no note)'] });
    }
    return out;
  }

  function exportHeader(count) {
    const when = new Date().toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
    return [`Review of ${state.fileName}`,
            `Exported ${when} · ${count} comment${count === 1 ? '' : 's'}`];
  }

  // The report an editor expects. Placeholders are for the reviewer to fill in.
  // Each section: [heading, placeholder | items | null, level]. With chapters,
  // comments go chapter by chapter, each split into major and minor.
  function reportSections(items) {
    const split = (list, level) => [
      ['Major comments', list.filter(it => it.major), level],
      ['Minor comments', list.filter(it => !it.major), level]];
    const chapters = sortedChapters();
    let body;
    if (!chapters.length) {
      body = split(items, 1);
    } else {
      body = [];
      const pre = items.filter(it => !it.chapter);
      if (pre.length) body.push(['Before the first chapter', null, 1], ...split(pre, 2));
      chapters.forEach((ch, k) => {
        const list = items.filter(it => it.chapter === ch);
        body.push([ch.name.trim() || `Chapter ${k + 1}`, list.length ? null : 'No comments.', 1]);
        if (list.length) body.push(...split(list, 2).filter(([, l]) => l.length));
      });
    }
    return [
      ['Summary', '[Summarise the manuscript, its main claims and your overall assessment.]', 1],
      ['Recommendation', '[Accept / Minor revision / Major revision / Reject]', 1],
      ...body,
      ['Confidential comments to the editor', '[Not for the authors.]', 1]
    ];
  }

  async function buildCommentsText() {
    const items = await collectComments();
    const out = [...exportHeader(items.length), ''];
    for (const [head, body, level] of reportSections(items)) {
      out.push(level === 1 ? head.toUpperCase() : `— ${head}`, '');
      if (body === null) continue;
      if (typeof body === 'string') { out.push(body, ''); continue; }
      if (!body.length) out.push('None.', '');
      body.forEach((it, k) => {
        out.push(`${k + 1}. ${it.where}`);
        if (it.quote) out.push(`   "${it.quote}"`);
        it.lines.forEach(l => out.push(`   ${l}`));
        out.push('');
      });
    }
    return out.join('\n');
  }

  function bytesToBase64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  async function exportCommentsDocx() {
    if (!state.pdfDoc) { showToast('Please open a PDF document first.'); return; }
    if (!state.comments.length) { showToast('No comments to export yet.'); return; }
    flushSave();
    const items = await collectComments();
    const [title, sub] = exportHeader(items.length);
    const paras = [{ text: title, bold: true, size: 16, after: 2 }, { text: sub, color: '777777', size: 9, after: 18 }];
    for (const [head, body, level] of reportSections(items)) {
      paras.push(level === 1 ? { text: head, bold: true, size: 13, after: 6 }
                             : { text: head, bold: true, italic: true, size: 11, color: '444444', after: 4 });
      if (body === null) continue;
      if (typeof body === 'string') { paras.push({ text: body, color: '888888', after: 16 }); continue; }
      if (!body.length) paras.push({ text: 'None.', after: 16 });
      body.forEach((it, k) => {
        paras.push({ text: `${k + 1}.  ${it.where}`, bold: true, after: 2 });
        if (it.quote) paras.push({ text: `“${it.quote}”`, italic: true, color: '666666', indent: 18, after: 4 });
        it.lines.forEach((l, j) => paras.push({ text: l, indent: 18, after: j === it.lines.length - 1 ? 14 : 2 }));
      });
    }
    const bytes = window.ReviewDocx.buildDocx(paras);
    const fileName = `${state.fileName.replace(/\.pdf$/i, '')} – review.docx`;
    const h = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.nativeSaveText;
    if (h) h.postMessage({ docx: bytesToBase64(bytes), fileName });
    else downloadBlob(bytes, fileName, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  }

  async function exportCommentsText() {
    if (!state.pdfDoc) { showToast('Please open a PDF document first.'); return; }
    if (!state.comments.length) { showToast('No comments to export yet.'); return; }
    flushSave();
    const text = await buildCommentsText();
    const base = state.fileName.replace(/\.pdf$/i, '');
    const fileName = `${base} – comments.txt`;
    const h = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.nativeSaveText;
    if (h) h.postMessage({ text, fileName });
    else downloadBlob(new TextEncoder().encode(text), fileName, 'text/plain');
  }

  // =========================================================================
  // State Persistence (localStorage)
  // =========================================================================
  function saveCurrentState() {
    saveTimer = null;
    if (!state.pdfDoc && !state.comments.length) return;
    if (!state.storageKey) return;
    const storageKey = state.storageKey;
    const data = {
      app: 'Annotate',
      pdf: state.fileName,
      documentHash: state.documentHash,
      savedAt: new Date().toISOString(),
      comments: state.comments,
      chapters: state.chapters
    };
    const json = JSON.stringify(data);
    lastLocalSave = false;
    try {
      localStorage.setItem(storageKey, json);
      lastLocalSave = true;
    } catch (e) {}
    const h = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.notesFile;
    if (h && state.docToken) {
      if (!lastLocalSave) setSaveStatus('saving');
      h.postMessage({ token: state.docToken, revision: ++saveRevision, json });
    }
    if (lastLocalSave || !h || !state.docToken) {
      setSaveStatus(!lastLocalSave ? 'error' : state.comments.length ? 'saved' : 'idle');
    }
    renderRecent();
  }

  // localStorage is treated as untrusted input: anything malformed is dropped
  // rather than rendered.
  function parseNotes(json) {
    try { const p = JSON.parse(json || 'null'); return p && typeof p === 'object' ? p : null; }
    catch (e) { return null; }
  }

  // Notes come from local storage and/or the .annotate.json file beside the
  // PDF; the newer of the two wins. Both are untrusted (the file may have come
  // with the manuscript), so anything malformed is dropped rather than rendered.
  function loadSavedState(source, legacyKey) {
    state.comments = [];
    state.chapters = [];
    if (!state.storageKey) return;
    const binding = `annotate_legacy_${legacyKey}`;
    const boundKey = safeGet(binding);
    const useLegacy = !boundKey || boundKey === state.storageKey;
    if (!boundKey) safeSet(binding, state.storageKey);
    const local = parseNotes(safeGet(state.storageKey) || (useLegacy &&
      (safeGet(legacyKey) || safeGet(`kichuna_doc_${source.name}`))));
    const file = parseNotes(source.notes);
    const validFile = file && (!file.documentHash || file.documentHash === state.documentHash) ? file : null;
    const time = p => {
      const timestamp = p && typeof p.savedAt === 'string' ? Date.parse(p.savedAt) : NaN;
      return Number.isFinite(timestamp) ? Math.min(timestamp, Date.now()) : 0;
    };
    const parsed = time(validFile) > time(local) ? validFile : (local || validFile);
    if (!parsed) return;

    const num = v => typeof v === 'number' && isFinite(v);
    const unit = v => num(v) && v >= 0 && v <= 1;
    const page = v => Number.isInteger(v) && v >= 1 && v <= state.numPages;
    const id = v => typeof v === 'string' && /^[\w-]{1,64}$/.test(v);

    if (Array.isArray(parsed.comments)) {
      state.comments = parsed.comments.filter(c => c && id(c.id) && page(c.pageNum) &&
        unit(c.normX) && unit(c.normY)).map(c => ({
          id: c.id, pageNum: c.pageNum, normX: c.normX, normY: c.normY,
          text: typeof c.text === 'string' ? c.text.slice(0, 20000) : '', time: typeof c.time === 'string' ? c.time.slice(0, 20) : '',
          severity: c.severity === 'major' ? 'major' : 'minor',
          quote: typeof c.quote === 'string' ? c.quote.slice(0, 1000) : '',
          rects: Array.isArray(c.rects)
            ? c.rects.filter(r => Array.isArray(r) && r.length === 4 && r.every(unit)).slice(0, 40)
            : []
        })).slice(0, 5000);
    }
    if (Array.isArray(parsed.chapters)) {
      state.chapters = parsed.chapters.filter(c => c && id(c.id) && page(c.pageNum) && unit(c.normY))
        .slice(0, 500)
        .map(c => ({ id: c.id, pageNum: c.pageNum, normY: c.normY,
                     name: typeof c.name === 'string' ? c.name.slice(0, 200) : '' }));
    }
  }

  // =========================================================================
  // Sample PDF Generator for Instant Preview
  // =========================================================================
  async function loadSamplePDF() {
    const token = ++loadToken;
    try {
      showToast('Generating sample document...');
      const { PDFDocument, rgb, StandardFonts } = PDFLib;
      const pdfDoc = await PDFDocument.create();
      const helvetica = await pdfDoc.embedFont(StandardFonts.Helvetica);
      const helveticaBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

      // Page 1: Overview
      const page1 = pdfDoc.addPage([595, 842]);
      page1.drawText('Annotate — PDF reader for peer review', {
        x: 50,
        y: 780,
        size: 22,
        font: helveticaBold,
        color: rgb(0.1, 0.1, 0.1)
      });
      page1.drawText('A clean, minimalist reading & commenting environment for macOS', {
        x: 50,
        y: 755,
        size: 12,
        font: helvetica,
        color: rgb(0.4, 0.4, 0.4)
      });

      const bodyText1 = [
        'Annotate is a small PDF reader for peer review: journal manuscripts and theses.',
        '',
        'How to review:',
        '1. Select some text, then press C to comment on exactly that passage.',
        '   Or press C and click a spot, or just Option-click the text.',
        '2. Each note has a Minor / Major tag: click it to switch.',
        '3. Press Cmd-F to search the document.',
        '4. Press Cmd-E to export a Word report for the editor: summary,',
        '   recommendation, major and minor comments, confidential comments.',
        '',
        'Notes save as you type, to the app and to a .annotate.json file',
        'next to the PDF, so they survive moving the review to another Mac.',
        '',
        'Try it: select the words "matched cohort design" below and press C.',
        '',
        'Methods. We used a matched cohort design with 412 participants.'
      ];

      let yPos = 700;
      bodyText1.forEach(line => {
        page1.drawText(line, { x: 50, y: yPos, size: 11, font: helvetica, color: rgb(0.2, 0.2, 0.2) });
        yPos -= 20;
      });

      const page2 = pdfDoc.addPage([595, 842]);
      page2.drawText('Results', { x: 50, y: 780, size: 18, font: helveticaBold, color: rgb(0.1, 0.1, 0.1) });
      ['The matched cohort showed a 12% reduction in readmission (95% CI 4-19%).',
       'Sensitivity analyses excluding the first cohort gave similar estimates.',
       'Search for "cohort" with Cmd-F to see matches across both pages.'
      ].forEach((line, i) => page2.drawText(line, { x: 50, y: 740 - i * 22, size: 11, font: helvetica, color: rgb(0.2, 0.2, 0.2) }));

      const pdfBytes = await pdfDoc.save();
      const loaded = await renderPDF(pdfBytes, { name: 'Annotate_Sample.pdf', sample: true }, token);
      if (!loaded) return;

      // Starter sample comment with yellow reference dot
      state.comments = [
        {
          id: 'cmt_demo_1',
          pageNum: 1,
          normX: 0.52,
          normY: 0.32,
          text: 'Sample note. Click the Minor tag above to mark it Major.',
          time: '12:00 PM', severity: 'minor', quote: '', rects: []
        }
      ];
      renderAllComments();
    } catch (err) {
      console.error('Sample generation failed:', err);
      showToast('Could not create sample document.');
    }
  }

  // =========================================================================
  // Find (⌘F): Enter / ⌘G next, ⇧Enter / ⇧⌘G previous, Esc closes
  // =========================================================================
  const searchCache = new Map();   // pageNum -> { text, runs } of every text item

  async function getPageSearchText(pageNum) {
    if (searchCache.has(pageNum)) return searchCache.get(pageNum);
    const r = state.pageRenders.get(pageNum);
    const vp = r.unscaledViewport;
    const tc = await r.pageObj.getTextContent();
    let text = '';
    const runs = [];
    for (const item of tc.items) {
      if (item.str) {
        const tx = pdfjsLib.Util.transform(vp.transform, item.transform);
        const h = Math.hypot(tx[2], tx[3]);
        const start = text.length;
        text += item.str;
        runs.push({ start, end: text.length, nx: tx[4] / vp.width, ny: (tx[5] - h) / vp.height,
                    nw: item.width / vp.width, nh: h / vp.height });
      }
      if (item.hasEOL) text += ' ';
    }
    const res = { text, runs };
    searchCache.set(pageNum, res);
    return res;
  }

  function setupSearch() {
    let timer = null;
    DOM.searchInput.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(runSearch, 200);
    });
    DOM.searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); stepSearch(e.shiftKey ? -1 : 1); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeSearch(); }
    });
    DOM.btnSearchNext.addEventListener('click', () => stepSearch(1));
    DOM.btnSearchPrev.addEventListener('click', () => stepSearch(-1));
    DOM.btnSearchClose.addEventListener('click', closeSearch);
  }

  function openSearch() {
    if (!state.pdfDoc) return;
    DOM.searchBar.classList.remove('hidden');
    DOM.searchInput.focus();
    DOM.searchInput.select();
  }

  function closeSearch() {
    if (DOM.searchBar.classList.contains('hidden')) return;
    DOM.searchBar.classList.add('hidden');
    document.querySelectorAll('.search-hit').forEach(h => h.remove());
    DOM.searchInput.blur();
  }

  function resetSearch() {
    searchCache.clear();
    state.search = { q: '', hits: [], i: -1 };
    DOM.searchCount.textContent = '';
    closeSearch();
  }

  let searchRun = 0;
  async function runSearch() {
    const q = DOM.searchInput.value.trim();
    const run = ++searchRun;
    state.search = { q, hits: [], i: -1 };
    document.querySelectorAll('.search-hit').forEach(h => h.remove());
    if (!q || !state.pdfDoc) { DOM.searchCount.textContent = ''; return; }
    // Any run of spaces in the query matches any whitespace in the page.
    const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'), 'gi');
    DOM.searchCount.textContent = '…';
    const hits = [];
    for (let p = 1; p <= state.numPages; p++) {
      const { text } = await getPageSearchText(p);
      if (run !== searchRun) return;   // a newer query took over
      for (const m of text.matchAll(re)) {
        if (m[0].length) hits.push({ pageNum: p, start: m.index, end: m.index + m[0].length });
        if (hits.length >= 5000) break;
      }
    }
    state.search.hits = hits;
    if (!hits.length) { DOM.searchCount.textContent = 'No matches'; return; }
    // Start at the first match on or after the page being read.
    const first = hits.findIndex(h => h.pageNum >= state.currentPage);
    showSearchHit(first < 0 ? 0 : first);
  }

  function stepSearch(dir) {
    const { hits, i } = state.search;
    if (!hits.length) { openSearch(); return; }
    showSearchHit((i + dir + hits.length) % hits.length);
  }

  async function showSearchHit(i) {
    const hit = state.search.hits[i];
    state.search.i = i;
    DOM.searchCount.textContent = `${i + 1} of ${state.search.hits.length}`;
    document.querySelectorAll('.search-hit').forEach(h => h.remove());
    const overlay = document.getElementById(`page-overlay-${hit.pageNum}`);
    if (!overlay) return;
    const { runs } = await getPageSearchText(hit.pageNum);
    let firstBox = null;
    for (const r of runs) {
      if (r.end <= hit.start || r.start >= hit.end) continue;
      const len = Math.max(1, r.end - r.start);
      const a = (Math.max(hit.start, r.start) - r.start) / len;
      const b = (Math.min(hit.end, r.end) - r.start) / len;
      const box = el('div', 'search-hit');
      box.style.left = `${(r.nx + a * r.nw) * 100}%`;
      box.style.top = `${(r.ny + r.nh * 0.1) * 100}%`;
      box.style.width = `${Math.max(0.004, (b - a) * r.nw) * 100}%`;
      box.style.height = `${r.nh * 1.05 * 100}%`;
      overlay.appendChild(box);
      firstBox = firstBox || box;
    }
    (firstBox || overlay).scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  // =========================================================================
  // Recent documents (left panel) and "where I left off"
  // =========================================================================
  // The page at the top of the window, and how far down it (0–1).
  function viewTop() {
    const top = DOM.viewerContainer.scrollTop + 24;
    for (const [n, r] of state.pageRenders) {
      if (r.pageDiv.offsetTop + r.pageDiv.offsetHeight > top) {
        const y = Math.min(0.99, Math.max(0, (top - r.pageDiv.offsetTop) / r.pageDiv.offsetHeight));
        return { pageNum: n, normY: Math.round(y * 1000) / 1000 };
      }
    }
    return { pageNum: state.currentPage, normY: 0 };
  }

  let positionTimer = null;
  let positionReady = false;   // false while a document loads: its scroll resets must not overwrite where you were
  function savePosition() {
    clearTimeout(positionTimer);
    if (!positionReady || !state.pdfDoc || !state.storageKey) return;
    safeSet(`annotate_pos_${state.storageKey}`, JSON.stringify(viewTop()));
  }

  // Returns the page number scrolled back to, or 0.
  function restorePosition(legacyKey) {
    let pos = null;
    try {
      const legacy = safeGet(`annotate_legacy_${legacyKey}`) === state.storageKey
        ? safeGet(`annotate_pos_${legacyKey}`) : null;
      pos = JSON.parse(safeGet(`annotate_pos_${state.storageKey}`) || legacy || 'null');
    } catch (e) {}
    if (!pos || !Number.isInteger(pos.pageNum) || typeof pos.normY !== 'number' || !isFinite(pos.normY)) return 0;
    const r = state.pageRenders.get(pos.pageNum);
    if (!r || (pos.pageNum === 1 && pos.normY < 0.05)) return 0;
    DOM.viewerContainer.scrollTop = r.pageDiv.offsetTop + Math.min(1, Math.max(0, pos.normY)) * r.pageDiv.offsetHeight - 24;
    return pos.pageNum;
  }

  let recentItems = [];
  function recentSend(msg) {
    const h = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.recent;
    if (h) h.postMessage(msg);
  }

  // From the native side: [{ name, folder, size }] — no paths.
  window.__recent = function (items) {
    recentItems = Array.isArray(items) ? items.slice(0, 50) : [];
    renderRecent();
  };

  function setRecentCollapsed(collapsed) {
    DOM.recentSidebar.classList.toggle('collapsed', collapsed);
    DOM.btnToggleRecent.classList.toggle('active', !collapsed);
    safeSet('annotate_recent_collapsed', collapsed ? '1' : '0');
    setTimeout(scheduleConnectorLines, 220);
  }

  function renderRecent() {
    DOM.recentList.textContent = '';
    if (!recentItems.length) {
      DOM.recentList.appendChild(el('p', 'recent-empty', 'PDFs you open appear here.'));
      return;
    }
    recentItems.forEach((it, index) => {
      const name = String(it.name || ''), size = Number(it.size);
      const key = it.identity ? safeGet(`annotate_recent_${it.identity}`)
        : `kichuna_doc_${name}|${size}`;
      const current = it.identity ? it.identity === state.docIdentity
        : state.fileName === name && state.pdfBytes?.length === size;
      const row = el('button', 'recent-item');
      row.title = name;
      row.append(el('span', 'recent-name', name.replace(/\.pdf$/i, '')));
      const bits = [String(it.folder || '')];
      if (size < 0) {
        row.classList.add('missing');
        row.disabled = true;
        row.title = `${name} — moved or deleted`;
        bits.push('missing');
      } else {
        let n = 0;
        try { const d = JSON.parse(safeGet(key) || 'null'); n = d && Array.isArray(d.comments) ? d.comments.length : 0; } catch (e) {}
        let p = 0;
        try { const pos = JSON.parse(safeGet(`annotate_pos_${key}`) || 'null'); p = pos && Number.isInteger(pos.pageNum) ? pos.pageNum : 0; } catch (e) {}
        if (n) bits.push(`${n} note${n > 1 ? 's' : ''}`);
        if (p > 1) bits.push(`p. ${p}`);
      }
      row.append(el('span', 'recent-meta', bits.filter(Boolean).join(' · ')));
      if (current) row.classList.add('current');
      row.addEventListener('click', () => {
        if (current) return;
        savePosition();
        flushSave();
        recentSend({ action: 'open', index, name, identity: it.identity });
      });
      DOM.recentList.appendChild(row);
    });
  }

  // =========================================================================
  // Toast Notifications
  // =========================================================================
  let toastTimer = null;
  function showToast(msg, actionLabel, onAction) {
    if (toastTimer) clearTimeout(toastTimer);
    DOM.toast.textContent = '';
    DOM.toast.appendChild(document.createTextNode(msg));
    if (actionLabel && onAction) {
      const btn = el('button', 'toast-action', actionLabel);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        DOM.toast.classList.add('hidden');
        onAction();
      });
      DOM.toast.appendChild(btn);
    }
    DOM.toast.classList.remove('hidden');
    toastTimer = setTimeout(() => {
      DOM.toast.classList.add('hidden');
    }, actionLabel ? 8000 : 2800);
  }

  // Opened from Finder / the Dock. The host hands over the bytes because a
  // file:// page cannot read anything outside its own directory.
  window.__openPDF = async function (b64, name, token, notes, identity, hash) {
    const request = ++loadToken;
    document.body.style.boxShadow = 'none';
    if (b64.length > Math.ceil(maxDocumentBytes / 3) * 4) return false;
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return renderPDF(bytes, { name, token, notes, identity, hash }, request);
  };
  window.__notesFileResult = function ({ token, revision, saved }) {
    if (token !== state.docToken || revision !== saveRevision || saveTimer) return;
    setSaveStatus(!saved && !lastLocalSave ? 'error' : state.comments.length ? 'saved' : 'idle');
    if (!saved && !sidecarWarning) {
      sidecarWarning = true;
      showToast(lastLocalSave ? 'The notes file could not be written. Notes are saved in the app.'
        : 'Notes could not be saved. Export a copy before closing.');
    }
  };

  // Start app
  init();
})();
