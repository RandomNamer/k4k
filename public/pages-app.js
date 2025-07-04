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
        keySpy: true, // TEMPORARY: Enable key spy for Kindle page turn detection
        touchEnabled: true, // Flag for touch navigation
        isPageAVisible: true // Track which image is currently visible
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
        readerMain: null
    };

    // Initialize the reader
    function init() {
        // Get data from server-rendered page
        if (window.READER_DATA) {
            state.bookId = window.READER_DATA.bookId;
            state.currentPage = window.READER_DATA.currentPage;
            state.totalPages = window.READER_DATA.totalPages;
            state.pages = window.READER_DATA.pages;
            state.book = window.READER_DATA.book;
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

        // Hide toolbar initially for full-screen experience
        hideToolbar();

        // Initialize touch zones based on state
        updateTouchZones();

        // Initialize menu text
        updateMenuText();

        // Initialize menu check state
        updateTouchCheckIcon();

        console.log('Full-screen manga reader initialized');
    }

    function convertToFloatingControls() {
        // Find existing back button and convert to floating
        var existingBackBtn = document.querySelector('.btn-back');
        if (existingBackBtn) {
            existingBackBtn.innerHTML = '←';
            existingBackBtn.title = 'Back to series';
            elements.btnBack = existingBackBtn;
        }

        // Convert menu button to floating
        if (elements.btnMenu) {
            elements.btnMenu.innerHTML = '⋯';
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
        });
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
        if (hiddenImg.src && hiddenImg.src.includes('/pages/' + nextPageNumber)) {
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
        hiddenImg.src = '/api/books/' + state.bookId + '/pages/' + prevPageNumber;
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

        visibleImg.src = '/api/books/' + state.bookId + '/pages/' + pageNumber;
        visibleImg.alt = 'Page ' + pageNumber;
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

        hiddenImg.src = '/api/books/' + state.bookId + '/pages/' + nextPageNumber;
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
                    window.location.href = '/book/' + nextBook.id;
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
                    window.location.href = '/book/' + prevBook.id;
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
