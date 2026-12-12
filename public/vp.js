// Keeps this browser's viewport in the cookie k4k_vp, which every request then carries
// (image loads and page navigations can't send custom headers).
// Format: <width>x<height>@<devicePixelRatio>_<screenWidth>x<screenHeight>, CSS px.
// ES5 only: it runs on Kindle's experimental browser.
(function () {
    function measure() {
        var d = document.documentElement;
        var w = window.innerWidth || (d && d.clientWidth) || 0;
        var h = window.innerHeight || (d && d.clientHeight) || 0;
        if (!w || !h) {
            return '';
        }
        var dpr = Math.round((window.devicePixelRatio || 1) * 100) / 100;
        var s = window.screen || {};
        return Math.round(w) + 'x' + Math.round(h) + '@' + dpr + '_' + (s.width || 0) + 'x' + (s.height || 0);
    }

    function save() {
        var value = measure();
        if (!value || document.cookie.indexOf('k4k_vp=' + value) !== -1) {
            return;
        }
        var expires = new Date(new Date().getTime() + 365 * 24 * 3600 * 1000).toUTCString();
        document.cookie = 'k4k_vp=' + value + '; path=/; expires=' + expires;
    }

    save();
    if (window.addEventListener) {
        window.addEventListener('load', save, false);
        window.addEventListener('resize', save, false);
        window.addEventListener('orientationchange', save, false);
    }
})();
