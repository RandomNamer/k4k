// Manga Reader - Full-screen optimized with floating controls
(function() {
    'use strict';

    // Global state
    var state = {
        bookId: '',
        currentPage: 1,
        totalPages: 1,
        pages: [],
        book: {},
        isLoading: false,
        toolbarVisible: true,
        keySpy: false, // TEMPORARY: Enable key spy for Kindle page turn detection
        touchEnabled: true, // Flag for touch navigation
        isPageAVisible: true, // Track which image is currently visible
        swipeStartX: 0,
        swipeStartY: 0,
        swipeStartTime: 0,
        isSwiping: false,
        swipeMinDistance: 50, // Calculated based on window width
        // swipeMaxVerticalDistance: 100 // Calculated based on window width
        fullscreenRequested: false // Track if fullscreen has been requested
    };

    // DOM elements
    var elements = {
        pageA: null,
        pageB: null,
        pageInfo: null,
        currentPageSpan: null,
        totalPagesSpan: null,
        toolbar: null,
        loading: null,
        pageContainer: null,
        touchZoneLeft: null,
        touchZoneRight: null,
        touchZoneCenter: null,
        btnBack: null,
        btnMenu: null,
        dropdownMenu: null,
        menuHome: null,
        menuTouchToggle: null,
        touchCheck: null,
        readerMain: null,
        indicatorPage: null,
        indicatorTime: null
    };

    // Initialize the reader
    function init() {
        // Get data from server-rendered page
        if (window.READER_DATA) {
            state.bookId = window.READER_DATA.bookId;
            state.currentPage = window.READER_DATA.currentPage;
            state.totalPages = window.READER_DATA.totalPages;
            state.pageQuery = window.READER_DATA.pageQuery || '';
            state.srGate = window.READER_DATA.srGate || null;
            state.pages = window.READER_DATA.pages;
            state.book = window.READER_DATA.book;
        }

        // Check URL parameters for touchEnabled state
        var urlParams = new URLSearchParams(window.location.search);
        if (urlParams.has('touchEnabled')) {
            state.touchEnabled = urlParams.get('touchEnabled') === 'true';
        }

        // Get existing DOM elements
        elements.pageA = document.getElementById('page-a');
        elements.pageB = document.getElementById('page-b');
        elements.currentPageSpan = document.getElementById('current-page');
        elements.totalPagesSpan = document.getElementById('total-pages');
        elements.toolbar = document.getElementById('toolbar');
        elements.loading = document.getElementById('loading');
        elements.pageContainer = document.getElementById('page-container');
        elements.touchZoneLeft = document.getElementById('touch-left');
        elements.touchZoneRight = document.getElementById('touch-right');
        elements.btnMenu = document.getElementById('menu-btn');
        elements.dropdownMenu = document.getElementById('dropdown-menu');
        elements.menuHome = document.getElementById('menu-home');
        elements.menuTouchToggle = document.getElementById('menu-touch-toggle');
        elements.touchCheck = document.getElementById('touch-check');
        elements.readerMain = document.getElementById('reader-main');
        elements.indicatorPage = document.getElementById('indicator-page');
        elements.indicatorTime = document.getElementById('indicator-time');

        // Convert existing controls to floating style
        convertToFloatingControls();

        // Create center touch zone
        createCenterTouchZone();

        // Set up event listeners
        setupEventListeners();

        // Optimize image for full screen
        optimizeImageDisplay();

        // Start preloading next page
        preloadNextPage();

        window.addEventListener('pagehide', releasePageImages, false);
        // Super resolution: leaving the book stops this visit's run on the server.
        if (state.srGate && state.srGate.rid && navigator.sendBeacon) {
            window.addEventListener('pagehide', function () {
                navigator.sendBeacon('/api/sr/cancel/' + state.bookId + '?r=' + state.srGate.rid);
            }, false);
        }
        window.onunload = function () {};

        // Hide toolbar initially for full-screen experience
        hideToolbar();

        // Initialize touch zones based on state
        updateTouchZones();

        // Initialize menu text
        updateMenuText();

        // Initialize menu check state
        updateTouchCheckIcon();

        // Calculate swipe thresholds based on window width
        calculateSwipeThresholds();

        // Initialize time indicator
        updateTimeIndicator();
        setInterval(updateTimeIndicator, 10000); // Low update frequency for older devices

        // Initialize page indicator
        updatePageIndicator();

        // Request fullscreen on first user interaction, not working for Kindle.
        // setupFullscreenOnInteraction();

        console.log('Full-screen manga reader initialized');
    }

    function clientLog(level, type, message, context) {
        // Log to console
        var consoleMessage = '[' + (level || 'info').toUpperCase() + '] ' + (type || 'unknown') + ': ' + (message || 'No message');
        if (context) {
            consoleMessage += ' (context: ' + context + ')';
        }

        if (level === 'error') {
            console.error(consoleMessage);
        } else {
            console.log(consoleMessage);
        }

        // Send to server for logging
        try {
            var xhr = new XMLHttpRequest();
            xhr.open('POST', '/api/client-log', true);
            xhr.setRequestHeader('Content-Type', 'application/json');
            xhr.send(JSON.stringify({
                level: level || 'info',
                type: type || 'unknown',
                message: message || 'No message',
                context: context || 'unknown',
                userAgent: navigator.userAgent,
                timestamp: Date.now(),
                url: window.location.href
            }));
        } catch (logError) {
            // Silently fail if logging fails
            console.log('Failed to send log to server:', logError);
        }
    }

    function requestFullscreen() {
        // Only request once
        if (state.fullscreenRequested) {
            return;
        }
        state.fullscreenRequested = true;

        var element = document.documentElement;

        // Try different fullscreen methods for browser compatibility
        if (element.requestFullscreen) {
            element.requestFullscreen().catch(function(err) {
                // Log permission errors to server
                clientLog('error', 'permission', err.message || String(err), 'requestFullscreen');
            });
        } else if (element.webkitEnterFullScreen ) {
            // Safari
            try {
                element.webkitEnterFullScreen();
            } catch (err) {
                clientLog('error', 'permission', err.message || String(err), 'webkitRequestFullscreen');
            }
        } else if (element.mozRequestFullScreen) {
            // Firefox
            try {
                element.mozRequestFullScreen();
            } catch (err) {
                clientLog('error', 'permission', err.message || String(err), 'mozRequestFullScreen');
            }
        } else if (element.msRequestFullscreen) {
            // IE/Edge
            try {
                element.msRequestFullscreen();
            } catch (err) {
                clientLog('error', 'permission', err.message || String(err), 'msRequestFullscreen');
            }
        } else {
            clientLog('error', 'permission', 'Fullscreen API not supported', 'requestFullscreen');
        }
    }

    function setupFullscreenOnInteraction() {
        // Request fullscreen on first user interaction (click, touch, or keyboard)
        var requestFullscreenOnce = function() {
            if (!state.fullscreenRequested) {
                requestFullscreen();
            }
        };

        // Listen for various user interactions
        var events = ['click', 'touchstart', 'keydown'];
        var handler = function(e) {
            requestFullscreenOnce();
            // Remove listeners after first interaction
            events.forEach(function(eventType) {
                document.removeEventListener(eventType, handler, true);
            });
        };

        // Add listeners with capture phase to catch early
        events.forEach(function(eventType) {
            document.addEventListener(eventType, handler, true);
        });
    }

    function convertToFloatingControls() {
        // Find existing back button and convert to floating
        var existingBackBtn = document.querySelector('.btn-back');
        if (existingBackBtn) {
            existingBackBtn.title = 'Back to series';
            elements.btnBack = existingBackBtn;
        }

        // Convert menu button to floating
        if (elements.btnMenu) {
            elements.btnMenu.title = 'Toggle controls';
        }
    }

    function createCenterTouchZone() {
        // Create center touch zone for toggling toolbar
        elements.touchZoneCenter = document.createElement('div');
        elements.touchZoneCenter.className = 'touch-zone-center';
        elements.touchZoneCenter.addEventListener('click', function() {
            toggleToolbar();
        });

        // Add to reader main
        if (elements.readerMain) {
            elements.readerMain.appendChild(elements.touchZoneCenter);
        }
    }

    function setupEventListeners() {
        // TEMPORARY: Key spy for Kindle page turn button detection
        if (state.keySpy) {
            setupKeySpy();
        }

        // Touch zones for navigation
        if (elements.touchZoneLeft) {
            elements.touchZoneLeft.addEventListener('click', function(e) {
                if (state.touchEnabled) {
                    goToPreviousPage();
                }
            });
        }

        if (elements.touchZoneRight) {
            elements.touchZoneRight.addEventListener('click', function(e) {
                if (state.touchEnabled) {
                    goToNextPage();
                }
            });
        }

        // Menu button
        if (elements.btnMenu) {
            elements.btnMenu.addEventListener('click', function(e) {
                e.stopPropagation();
                toggleDropdownMenu();
            });
        }

        // Menu items
        if (elements.menuHome) {
            elements.menuHome.addEventListener('click', function() {
                goToHome();
                hideDropdownMenu();
            });
        }

        if (elements.menuTouchToggle) {
            elements.menuTouchToggle.addEventListener('click', function() {
                toggleTouchNavigation();
                hideDropdownMenu();
            });
        }

        // Close dropdown when clicking outside
        document.addEventListener('click', function(e) {
            if (elements.dropdownMenu && !elements.dropdownMenu.contains(e.target)) {
                hideDropdownMenu();
            }
        });

        // Keyboard navigation
        document.addEventListener('keydown', function(e) {
            var keyCode = e.keyCode || e.which;
            switch(keyCode) {
                case 37: // Left arrow
                case 65: // A key
                case 33: // PageUp - Potential Kindle previous page button
                    e.preventDefault();
                    goToPreviousPage();
                    break;
                case 39: // Right arrow
                case 68: // D key
                case 34: // PageDown - Kindle Oasis page turn button (confirmed working)
                    e.preventDefault();
                    goToNextPage();
                    break;
                case 27: // Escape
                    e.preventDefault();
                    toggleToolbar();
                    break;
            }
        });

        // Prevent context menu on long press
        document.addEventListener('contextmenu', function(e) {
            e.preventDefault();
        });

        // Handle window resize
        window.addEventListener('resize', function() {
            optimizeImageDisplay();
            calculateSwipeThresholds();
        });

        // Setup swipe gesture detection
        setupSwipeGestures();
    }

    // TEMPORARY: Key spy function to detect Kindle page turn buttons
    function setupKeySpy() {
        return; //disabled
        console.log('🔍 Key spy activated - all key events will be logged to server console');

        // Capture all key events (keydown, keyup, keypress)
        ['keydown', 'keyup', 'keypress'].forEach(function(eventType) {
            document.addEventListener(eventType, function(e) {
                var keyData = {
                    type: eventType,
                    keyCode: e.keyCode || e.which,
                    key: e.key || 'unknown',
                    code: e.code || 'unknown',
                    timestamp: Date.now(),
                    userAgent: navigator.userAgent
                };

                // Send to server for logging (fire and forget)
                var xhr = new XMLHttpRequest();
                xhr.open('POST', '/api/key-spy', true);
                xhr.setRequestHeader('Content-Type', 'application/json');
                xhr.send(JSON.stringify(keyData));

                // Also log locally for immediate feedback
                console.log('🔍 Key event:', keyData);
            }, true); // Use capture phase to catch all events
        });

        // Also capture button events in case Kindle uses those
        document.addEventListener('click', function(e) {
            if (e.target.tagName === 'BUTTON' || e.target.type === 'button') {
                var buttonData = {
                    type: 'button-click',
                    target: e.target.tagName,
                    className: e.target.className,
                    id: e.target.id,
                    timestamp: Date.now(),
                    userAgent: navigator.userAgent
                };

                var xhr = new XMLHttpRequest();
                xhr.open('POST', '/api/key-spy', true);
                xhr.setRequestHeader('Content-Type', 'application/json');
                xhr.send(JSON.stringify(buttonData));

                console.log('🔍 Button event:', buttonData);
            }
        });
    }

    function calculateSwipeThresholds() {
        // Calculate thresholds based on window width
        // Use percentages to scale with screen size
        var windowWidth = window.innerWidth || document.documentElement.clientWidth || 0;

        // Minimum swipe distance
        state.swipeMinDistance = Math.max(30, Math.floor(windowWidth * 0.1));

        console.log('Swipe thresholds calculated:', {
            minDistance: state.swipeMinDistance,
            windowWidth: windowWidth
        });
    }

    function setupSwipeGestures() {
        // Swipe detection constants
        var MAX_SWIPE_TIME = 500; // Maximum time in ms for a swipe gesture

        var touchTarget = elements.readerMain || document.body;

        // Touch start - record initial position
        touchTarget.addEventListener('touchstart', function(e) {
            if (e.touches && e.touches.length === 1) {
                var touch = e.touches[0];
                state.swipeStartX = touch.clientX;
                state.swipeStartY = touch.clientY;
                state.swipeStartTime = Date.now();
                state.isSwiping = false;
            }
        }, { passive: true });

        // Touch move - track swipe progress
        touchTarget.addEventListener('touchmove', function(e) {
            if (!state.swipeStartX || !state.swipeStartY) {
                return;
            }

            if (e.touches && e.touches.length === 1) {
                var touch = e.touches[0];
                var deltaX = touch.clientX - state.swipeStartX;
                var deltaY = touch.clientY - state.swipeStartY;
                var absDeltaX = Math.abs(deltaX);
                var absDeltaY = Math.abs(deltaY);

                // Check if this is a horizontal swipe (more horizontal than vertical)
                // Use 20% of min swipe distance as threshold for detecting horizontal movement
                var horizontalThreshold = Math.max(10, Math.floor(state.swipeMinDistance * 0.2));
                if (absDeltaX > absDeltaY && absDeltaX > horizontalThreshold) {
                    state.isSwiping = true;
                    // Prevent default scrolling during horizontal swipe
                    e.preventDefault();
                }
            }
        }, { passive: false });

        // Touch end - detect swipe and trigger navigation
        touchTarget.addEventListener('touchend', function(e) {
            if (!state.swipeStartX || !state.swipeStartY) {
                return;
            }

            if (e.changedTouches && e.changedTouches.length === 1) {
                var touch = e.changedTouches[0];
                var deltaX = touch.clientX - state.swipeStartX;
                var deltaY = touch.clientY - state.swipeStartY;
                var absDeltaX = Math.abs(deltaX);
                var absDeltaY = Math.abs(deltaY);
                var swipeTime = Date.now() - state.swipeStartTime;

                // Reset swipe tracking
                var wasSwiping = state.isSwiping;
                state.swipeStartX = 0;
                state.swipeStartY = 0;
                state.swipeStartTime = 0;
                state.isSwiping = false;

                // Check if this qualifies as a swipe
                if (wasSwiping &&
                    absDeltaX > absDeltaY &&
                    absDeltaX >= state.swipeMinDistance &&
                    swipeTime <= MAX_SWIPE_TIME) {

                    // Prevent default behavior
                    e.preventDefault();

                    // Determine swipe direction and navigate
                    if (deltaX > 0) {
                        // Swipe right = previous page
                        goToPreviousPage();
                    } else {
                        // Swipe left = next page
                        goToNextPage();
                    }
                }
            }
        }, { passive: false });

        // Touch cancel - reset swipe state
        touchTarget.addEventListener('touchcancel', function(e) {
            state.swipeStartX = 0;
            state.swipeStartY = 0;
            state.swipeStartTime = 0;
            state.isSwiping = false;
        }, { passive: true });
    }

    function optimizeImageDisplay() {
        // Make both images full screen
        if (elements.pageA) {
            elements.pageA.style.width = '100vw';
            elements.pageA.style.height = '100vh';
            elements.pageA.style.objectFit = 'contain';
            elements.pageA.style.position = 'absolute';
            elements.pageA.style.top = '0';
            elements.pageA.style.left = '0';
        }

        if (elements.pageB) {
            elements.pageB.style.width = '100vw';
            elements.pageB.style.height = '100vh';
            elements.pageB.style.objectFit = 'contain';
            elements.pageB.style.position = 'absolute';
            elements.pageB.style.top = '0';
            elements.pageB.style.left = '0';
        }
    }

    function showLoading() {
        if (elements.loading) {
            elements.loading.style.display = 'flex';
        }
    }

    function hideLoading() {
        if (elements.loading) {
            elements.loading.style.display = 'none';
        }
    }

    function updatePageInfo() {
        if (elements.currentPageSpan) {
            elements.currentPageSpan.textContent = state.currentPage;
        }
        if (elements.totalPagesSpan) {
            elements.totalPagesSpan.textContent = state.totalPages;
        }
        updatePageIndicator();
    }

    function updatePageIndicator() {
        if (elements.indicatorPage) {
            elements.indicatorPage.textContent = `${state.currentPage} / ${state.totalPages}`;
        }
    }

    function updateTimeIndicator() {
        if (elements.indicatorTime) {
            var now = new Date();
            var hours = now.getHours();
            var minutes = now.getMinutes();
            // Format as HH:MM with leading zeros
            var timeString = (hours < 10 ? '0' : '') + hours + ':' + (minutes < 10 ? '0' : '') + minutes;
            elements.indicatorTime.textContent = timeString;
        }
    }

    function updateReadProgress(pageNumber) {
        // Send read progress update to Komga API
        var xhr = new XMLHttpRequest();
        xhr.open('PATCH', '/api/books/' + state.bookId + '/read-progress', true);
        xhr.setRequestHeader('Content-Type', 'application/json');

        // Fire and forget - don't wait for response
        xhr.send(JSON.stringify({
            page: pageNumber
        }));

        console.log('Updated read progress to page:', pageNumber);
    }

    function swapToNextPage() {
        if (state.currentPage >= state.totalPages || state.isLoading) {
            return;
        }

        var nextPageNumber = state.currentPage + 1;
        var visibleImg = state.isPageAVisible ? elements.pageA : elements.pageB;
        var hiddenImg = state.isPageAVisible ? elements.pageB : elements.pageA;

        // Check if hidden image has the next page loaded
        if (hiddenImg.getAttribute('src') === pageUrl(nextPageNumber)) {
            // Simply toggle visibility
            visibleImg.style.visibility = 'hidden';
            hiddenImg.style.visibility = 'visible';

            // Toggle which image is visible
            state.isPageAVisible = !state.isPageAVisible;

            // Update state
            state.currentPage = nextPageNumber;
            updatePageInfo();
            updateReadProgress(nextPageNumber);

            // Preload next page
            preloadNextPage();

            console.log('Swapped to page:', nextPageNumber);
        } else {
            // Fallback to loading if preload failed
            loadPageDirectly(nextPageNumber);
        }
    }

    function swapToPreviousPage() {
        if (state.currentPage <= 1 || state.isLoading) {
            return;
        }

        var prevPageNumber = state.currentPage - 1;
        var visibleImg = state.isPageAVisible ? elements.pageA : elements.pageB;
        var hiddenImg = state.isPageAVisible ? elements.pageB : elements.pageA;

        // Start loading the previous page into the currently hidden image
        state.isLoading = true;
        showLoading();

        hiddenImg.onload = function() {
            // Rotate visibility
            visibleImg.style.visibility = 'hidden';
            hiddenImg.style.visibility = 'visible';
            state.isPageAVisible = !state.isPageAVisible;

            state.currentPage = prevPageNumber;
            updatePageInfo();
            hideLoading();
            state.isLoading = false;

            // Update read progress on Komga server
            updateReadProgress(prevPageNumber);
        };

        hiddenImg.onerror = function() {
            console.error('Failed to load page:', prevPageNumber);
            hideLoading();
            state.isLoading = false;
        };

        // Load the previous page into the hidden image
        hiddenImg.src = pageUrl(prevPageNumber);
        hiddenImg.alt = 'Page ' + prevPageNumber;
    }

    function loadPageDirectly(pageNumber) {
        if (pageNumber < 1 || pageNumber > state.totalPages || state.isLoading) {
            return;
        }

        state.isLoading = true;
        showLoading();

        var visibleImg = state.isPageAVisible ? elements.pageA : elements.pageB;

        visibleImg.onload = function() {
            visibleImg.style.visibility = 'visible';
            state.currentPage = pageNumber;
            updatePageInfo();
            hideLoading();
            state.isLoading = false;

            // Update read progress on Komga server
            updateReadProgress(pageNumber);

            // Only preload next page if this wasn't called from swapToPreviousPage
            if (!state.isLoading) {
                preloadNextPage();
            }
        };

        visibleImg.onerror = function() {
            console.error('Failed to load page:', pageNumber);
            hideLoading();
            state.isLoading = false;
        };

        visibleImg.src = pageUrl(pageNumber);
        visibleImg.alt = 'Page ' + pageNumber;
    }

    // A page image's URL; on the basic tier pageQuery asks for the transcoded page (?w=&h=).
    // With super resolution on (?sr=1), only pages under the size gate ask for it; larger pages load as they are.
    function pageUrl(pageNumber) {
        var query = state.pageQuery;
        if (state.srGate && query.indexOf('?sr=1') === 0) {
            var p = state.pages && state.pages[pageNumber - 1];
            var ok = p && p.width && p.height && Math.min(p.width, p.height) < state.srGate.maxShortEdge &&
                p.width * p.height <= state.srGate.maxInputMP * 1e6;
            if (!ok) query = '';
        }
        return '/api/books/' + state.bookId + '/pages/' + pageNumber + query;
    }

    // Leaving the reader: drop both page images so the browser can free their decoded bitmaps (each original
    // page is ~24 MB decoded). The unload handler keeps WebKit from holding the whole page in its
    // back/forward cache. Old Kindles slowed to ~5 s per page load after reading.
    function releasePageImages() {
        var images = [elements.pageA, elements.pageB];
        for (var i = 0; i < images.length; i++) {
            if (images[i]) {
                images[i].removeAttribute('src');
            }
        }
    }

    function preloadNextPage() {
        var nextPageNumber = state.currentPage + 1;
        var hiddenImg = state.isPageAVisible ? elements.pageB : elements.pageA;

        if (nextPageNumber > state.totalPages) {
            return;
        }

        hiddenImg.onload = function() {
            console.log('Preloaded page:', nextPageNumber);
        };

        hiddenImg.onerror = function() {
            console.error('Failed to preload page:', nextPageNumber);
        };

        hiddenImg.src = pageUrl(nextPageNumber);
        hiddenImg.alt = 'Page ' + nextPageNumber;
        hiddenImg.style.visibility = 'hidden';
    }

    function goToNextPage() {
        if (state.currentPage < state.totalPages) {
            swapToNextPage();
        } else {
            // Try to load next book
            loadNextBook();
        }
    }

    function goToPreviousPage() {
        if (state.currentPage > 1) {
            swapToPreviousPage();
        } else {
            // Try to load previous book
            loadPreviousBook();
        }
    }

    function loadNextBook() {
        var xhr = new XMLHttpRequest();
        xhr.open('GET', '/api/books/' + state.bookId + '/next', true);
        xhr.onreadystatechange = function() {
            if (xhr.readyState === 4) {
                if (xhr.status === 200) {
                    var nextBook = JSON.parse(xhr.responseText);
                    // Preserve all URL parameters from current page
                    var url = new URL('/book/' + nextBook.id, window.location.origin);
                    var currentUrl = new URL(window.location.href);
                    currentUrl.searchParams.forEach(function(value, key) {
                        url.searchParams.set(key, value);
                    });
                    // Ensure touchEnabled is set to current state
                    url.searchParams.set('touchEnabled', state.touchEnabled);
                    window.location.href = url.pathname + url.search;
                } else {
                    console.log('No next book available');
                }
            }
        };
        xhr.send();
    }

    function loadPreviousBook() {
        var xhr = new XMLHttpRequest();
        xhr.open('GET', '/api/books/' + state.bookId + '/previous', true);
        xhr.onreadystatechange = function() {
            if (xhr.readyState === 4) {
                if (xhr.status === 200) {
                    var prevBook = JSON.parse(xhr.responseText);
                    // Preserve all URL parameters from current page
                    var url = new URL('/book/' + prevBook.id, window.location.origin);
                    var currentUrl = new URL(window.location.href);
                    currentUrl.searchParams.forEach(function(value, key) {
                        url.searchParams.set(key, value);
                    });
                    // Ensure touchEnabled is set to current state
                    url.searchParams.set('touchEnabled', state.touchEnabled);
                    window.location.href = url.pathname + url.search;
                } else {
                    console.log('No previous book available');
                }
            }
        };
        xhr.send();
    }

    function showToolbar() {
        if (elements.toolbar) {
            elements.toolbar.classList.remove('hidden');
            state.toolbarVisible = true;
        }
    }

    function hideToolbar() {
        if (elements.toolbar) {
            elements.toolbar.classList.add('hidden');
            state.toolbarVisible = false;
        }
    }

    function toggleToolbar() {
        if (state.toolbarVisible) {
            hideToolbar();
        } else {
            showToolbar();
        }
    }

    function toggleTouchNavigation() {
        state.touchEnabled = !state.touchEnabled;
        updateTouchZones();
        updateMenuText();

        // Update URL parameter to remember the state
        var url = new URL(window.location.href);
        url.searchParams.set('touchEnabled', state.touchEnabled);
        window.history.replaceState({}, '', url);
    }

    function updateTouchZones() {
        if (elements.touchZoneLeft && elements.touchZoneRight) {
            if (state.touchEnabled) {
                elements.touchZoneLeft.style.pointerEvents = 'auto';
                elements.touchZoneRight.style.pointerEvents = 'auto';
            } else {
                elements.touchZoneLeft.style.pointerEvents = 'none';
                elements.touchZoneRight.style.pointerEvents = 'none';
            }
        }
    }

    function updateTouchCheckIcon() {
        if (elements.touchCheck) {
            elements.touchCheck.style.visibility = state.touchEnabled ? 'hidden' : 'visible';
        }
    }

    function toggleDropdownMenu() {
        if (elements.dropdownMenu) {
            var isVisible = elements.dropdownMenu.style.display !== 'none';
            elements.dropdownMenu.style.display = isVisible ? 'none' : 'block';
        }
    }

    function hideDropdownMenu() {
        if (elements.dropdownMenu) {
            elements.dropdownMenu.style.display = 'none';
        }
    }

    function updateMenuText() {
        if (elements.menuTouchToggle) {
            elements.menuTouchToggle.innerHTML = '<span>' +
                (state.touchEnabled ? 'Disable' : 'Enable') +
                ' Touch Zones</span>';
        }
    }

    function goToHome() {
        // Navigate to the root URL
        window.location.href = '/';
    }

    // Public API
    window.MangaReader = {
        nextPage: goToNextPage,
        prevPage: goToPreviousPage,
        goToPage: loadPageDirectly,
        toggleToolbar: toggleToolbar,
        showToolbar: showToolbar,
        hideToolbar: hideToolbar,
        toggleTouchNavigation: toggleTouchNavigation,
        state: state,
        log: clientLog, // Public logging function for client-side errors and messages
        // TEMPORARY: Key spy controls
        enableKeySpy: function() {
            state.keySpy = true;
            setupKeySpy();
            console.log('🔍 Key spy enabled');
        },
        disableKeySpy: function() {
            state.keySpy = false;
            console.log('🔍 Key spy disabled (page refresh required to fully stop)');
        }
    };

    // Initialize when DOM is loaded
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
