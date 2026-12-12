// The list pages' menu: the button toggles the dropdown, a tap elsewhere closes it. ES5.
(function () {
    var button = document.getElementById('menu-btn');
    var menu = document.getElementById('dropdown-menu');
    if (!button || !menu) {
        return;
    }
    button.onclick = function (e) {
        menu.style.display = menu.style.display === 'none' ? 'block' : 'none';
        if (e && e.stopPropagation) {
            e.stopPropagation();
        }
    };
    document.addEventListener('click', function (e) {
        if (menu.style.display !== 'none' && !menu.contains(e.target)) {
            menu.style.display = 'none';
        }
    }, false);
})();
