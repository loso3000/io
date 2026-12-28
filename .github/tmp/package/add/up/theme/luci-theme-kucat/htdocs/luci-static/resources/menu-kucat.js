/*
 *  luci-theme-kucat
 *  Copyright (C) 2022-2026 The Sirpdboy <herboy2008@gmail.com>
 *
 *  Licensed to the public under the Apache License 2.0
 */

'use strict';
'require baseclass';
'require ui';
'require fs';
'require rpc';

var speed_interval = null;
// ★ 缓存：检测结果 + LAN CIDR
var wan_acct_method = null;   // 'nft' | 'iptables' | 'fallback'
var wan_acct_lancidr = null;
var speed_last_stats = null;
var speed_last_time = 0;

// 从 localStorage 恢复上次采样
try {
    var _cached = JSON.parse(localStorage.getItem('kucat-wan-speed') || 'null');
    if (_cached) {
        speed_last_stats = _cached.stats || null;
        speed_last_time  = _cached.time  || 0;
    }
} catch (e) {}



(function() {
    const originalConsoleWarn = console.warn;
    const originalConsoleError = console.error;
    const originalConsoleLog = console.log;

    console.warn = function(...args) {
        const message = args.join(' ');
        const ignoredWarnings = [
            'X-Frame-Options may only be set',
            'Added non-passive event listener',
            'Direct use XHR() is deprecated'
        ];
        if (ignoredWarnings.some(w => message.includes(w))) return;
        originalConsoleWarn.apply(console, args);
    };

    console.debug = function(...args) {
        if (localStorage.getItem('debug') === 'true') {
            originalConsoleLog.apply(console, ['[DEBUG]', ...args]);
        }
    };
})();

/**
 * Lightweight animation utilities for menu interactions
 */
const KucatAnimations = {
    durations: { fast: 100, normal: 200, slow: 400 },

    slideDown: function(element, duration = 'normal') {
        if (!element) return;
        const animDuration = typeof duration === 'string' ?
            this.durations[duration] || this.durations.normal : duration;
        const originalDisplay = element.style.display;
        const originalHeight = element.style.height;
        element.style.display = 'block';
        element.style.overflow = 'hidden';
        element.style.height = '0px';
        element.style.transition = `height ${animDuration}ms ease-out`;
        requestAnimationFrame(() => { element.style.height = element.scrollHeight + 'px'; });
        setTimeout(() => {
            element.style.height = originalHeight;
            element.style.overflow = '';
            element.style.transition = '';
            if (originalDisplay === 'none') element.style.display = 'block';
        }, animDuration);
    },

    slideUp: function(element, duration = 'normal') {
        if (!element) return;
        const animDuration = typeof duration === 'string' ?
            this.durations[duration] || this.durations.normal : duration;
        const originalHeight = element.style.height;
        element.style.overflow = 'hidden';
        element.style.height = element.scrollHeight + 'px';
        element.style.transition = `height ${animDuration}ms ease-out`;
        requestAnimationFrame(() => { element.style.height = '0px'; });
        setTimeout(() => {
            element.style.display = 'none';
            element.style.height = originalHeight;
            element.style.overflow = '';
            element.style.transition = '';
        }, animDuration);
    }
};

return baseclass.extend({
    menuIcons: {
        'status': 'status',
        'system': 'system',
        'services': 'services',
        'network': 'network',
        'netwizard': 'netwizard',
        'docker': 'docker',
        'vpn': 'vpn',
        'nas': 'nas',
        'control': 'control'
    },
    defaultIcon: 'default',
    menuCategories: { basic: [] },
    currentCategory: 'basic',
    menuRendered: false,

    __init__: function() {
        try {
            this.loadSavedCategory();
            this.loadMenuConfig().then(() => {
                ui.menu.load().then(L.bind(this.render, this));
            });
        } catch (e) {
            console.debug('Init error:', e);
        }
    try { this.ensureFirewallInclude(); } catch (e) { console.debug('ensureFirewallInclude error:', e); }
    try { this.startNetSpeedMonitor(); } catch (e) { console.debug('startNetSpeedMonitor error:', e); }
    },


    loadMenuConfig: function() {
        return new Promise((resolve) => {
            fs.read('/etc/config/kucat').then((content) => {
                var basicMenus = [];
                var lines = content.split('\n');
                lines.forEach(line => {
                    var match = line.match(/list item ['"](.+)['"]/);
                    if (match) basicMenus.push(match[1]);
                });
                if (basicMenus.length > 0) {
                    this.menuCategories.basic = basicMenus;
                } else {
                    this.menuCategories.basic = this.getDefaultBasicMenus();
                }
                resolve();
            }).catch(() => {
                this.menuCategories.basic = this.getDefaultBasicMenus();
                resolve();
            });
        });
    },

    getDefaultBasicMenus: function() {
        return [
            'status/overview',
            'status/realtime',
            'netwizard',
            'system/system',
            'system/admin',
            'system/partexp',
            'system/advancedplus',
            'system/ota',
            'system/reboot',
            'system/poweroffdevice',
            'system/ttyd',
            'system/kucat-config',
            'services/passwall',
            'control/eqosplus',
            'control/timecontrol',
            'control/watchdog',
            'control/taskplan',
            'network/firewall',
            'network/netspeedtest',
            'network/network',
            'network/firewall',
        ];
    },

    loadSavedCategory: function() {
        try {
            const savedCategory = localStorage.getItem('luci-menu-kucat');
            if (savedCategory === 'basic' || savedCategory === 'allmenu') {
                this.currentCategory = savedCategory;
            }
        } catch (e) {
            console.debug('Load category error:', e);
        }
    },

    render: function(tree) {
        try {
            var node = tree, url = '';
            this.renderModeMenu(tree);
            this.hideAllMenus();

            if (L.env.dispatchpath.length >= 3) {
                for (var i = 0; i < 3 && node; i++) {
                    node = node.children[L.env.dispatchpath[i]];
                    url = url + (url ? '/' : '') + L.env.dispatchpath[i];
                }
                if (node) this.renderTabMenu(node, url);
            }

            this.initSidebar();
            this.hideLoading();
            this.initResponsive();

            setTimeout(() => {
                try { this.addCategorySwitchButton(); }
                catch (e) { console.debug('Add category button error:', e); }
            }, 100);

            this.menuRendered = true;

            setTimeout(() => {
                try { this.applyCategoryFilter(this.currentCategory); }
                catch (e) { console.debug('Apply category filter error:', e); }
            }, 150);

        } catch (e) {
            console.debug('Render error:', e);
        }
    },

    hideAllMenus: function() {
        try {
            const existingStyle = document.getElementById('menu-hide-style');
            if (existingStyle) existingStyle.remove();
            const style = document.createElement('style');
            style.id = 'menu-hide-style';
            style.textContent = '#mainmenu .nav > li { display: none !important; }';
            document.head.appendChild(style);
        } catch (e) {
            console.debug('Hide menus error:', e);
        }
    },

    showMenus: function() {
        try {
            const hideStyle = document.getElementById('menu-hide-style');
            if (hideStyle) hideStyle.remove();
        } catch (e) {
            console.debug('Show menus error:', e);
        }
    },

    addCategorySwitchButton: function() {
        try {
            const logoutContainer = document.querySelector('.logout-container') ||
                                   document.querySelector('.pull-right') ||
                                   document.querySelector('header .right') ||
                                   document.querySelector('.main-right .pull-right');
            if (logoutContainer) this.insertSwitchButton(logoutContainer);
        } catch (e) {
            console.debug('Add category button error:', e);
        }
    },

    insertSwitchButton: function(container) {
        if (!container) return;
        try {
            if (container.querySelector('.category-switch')) return;
            const switchBtn = E('a', {
                'href': '#',
                'class': 'category-switch',
                'title': this.currentCategory === 'basic' ? _('Switch to Full Menus') : _('Switch to Custom Menus')
            }, [
                E('span', {
                    'class': 'switch-icon ' + (this.currentCategory === 'basic' ? 'icon-allmenu' : 'icon-basic')
                })
            ]);
            switchBtn.addEventListener('click', (e) => {
                e.preventDefault();
                this.toggleCategory();
            });
            const logoutBtn = container.querySelector('a[href*="logout"], a[href*="sysauth"]');
            if (logoutBtn) container.insertBefore(switchBtn, logoutBtn);
            else container.appendChild(switchBtn);
        } catch (e) {
            console.debug('Insert button error:', e);
        }
    },

    toggleCategory: function() {
        try {
            const newCategory = this.currentCategory === 'basic' ? 'allmenu' : 'basic';
            this.switchCategory(newCategory);
            const switchBtn = document.querySelector('.category-switch');
            if (switchBtn) {
                const iconSpan = switchBtn.querySelector('.switch-icon');
                const textSpan = switchBtn.querySelector('.switch-text');
                if (iconSpan) {
                    iconSpan.className = 'switch-icon ' + (newCategory === 'basic' ? 'icon-allmenu' : 'icon-basic');
                }
                switchBtn.title = newCategory === 'basic' ? _('Switch to Full Menus') : _('Switch to Custom Menus');
            }
        } catch (e) {
            console.debug('Toggle category error:', e);
        }
    },

    switchCategory: function(category) {
        if (category === this.currentCategory) return;
        try {
            this.currentCategory = category;
            localStorage.setItem('luci-menu-kucat', category);
            this.applyCategoryFilter(category);
        } catch (e) {
            console.debug('Switch category error:', e);
        }
    },

    isBasicMenu: function(menuPath) {
        try {
            if (!menuPath || !this.menuCategories || !this.menuCategories.basic) return false;
            return this.menuCategories.basic.some(basicPath => basicPath === menuPath);
        } catch (e) {
            return false;
        }
    },

    applyCategoryFilter: function(category) {
        try {
            this.showMenus();
            const allMenuItems = document.querySelectorAll('#mainmenu .nav > li, #mainmenu .slide-menu li');
            const menuPaths = new Map();
            allMenuItems.forEach(item => {
                try {
                    const link = item.querySelector('a');
                    if (!link) return;
                    const href = link.getAttribute('href');
                    if (!href) return;
                    const pathMatch = href.match(/\/admin\/(.+)/);
                    if (pathMatch) menuPaths.set(item, pathMatch[1]);
                } catch (e) {}
            });

            if (category === 'basic') {
                allMenuItems.forEach(item => {
                    try {
                        const fullPath = menuPaths.get(item);
                        if (!fullPath) { item.style.display = 'none'; return; }
                        item.style.display = this.isBasicMenu(fullPath) ? 'block' : 'none';
                    } catch (e) {}
                });
                this.ensureParentMenusVisible();
            } else {
                allMenuItems.forEach(item => { item.style.display = 'block'; });
            }
            this.ensureCurrentMenuVisible();
        } catch (e) {
            console.debug('Apply category filter error:', e);
        }
    },

    ensureParentMenusVisible: function() {
        try {
            const slideMenus = document.querySelectorAll('#mainmenu .slide-menu');
            slideMenus.forEach(slideMenu => {
                const hasVisibleChildren = Array.from(slideMenu.children).some(child =>
                    child.style.display !== 'none'
                );
                if (hasVisibleChildren) {
                    const parentLi = slideMenu.closest('li.slide');
                    if (parentLi) parentLi.style.display = 'block';
                }
            });
        } catch (e) {
            console.debug('Ensure parent menus visible error:', e);
        }
    },

    ensureCurrentMenuVisible: function() {
        try {
            const currentPath = window.location.pathname;
            const menuItems = document.querySelectorAll('#mainmenu .nav > li, #mainmenu .slide-menu li');
            menuItems.forEach(item => {
                const link = item.querySelector('a');
                if (!link) return;
                const href = link.getAttribute('href');
                if (href && currentPath.includes(href)) {
                    item.style.display = 'block';
                    let parent = item.parentElement?.closest('li.slide');
                    while (parent) {
                        parent.style.display = 'block';
                        parent = parent.parentElement?.closest('li.slide');
                    }
                    if (item.classList.contains('slide')) {
                        item.classList.add('active');
                        const slideMenu = item.querySelector('.slide-menu');
                        if (slideMenu) slideMenu.style.display = 'block';
                    }
                }
            });
        } catch (e) {
            console.debug('Ensure menu visible error:', e);
        }
    },

    extractMenuName: function(link) {
        try {
            const href = link.getAttribute('href');
            if (!href) return '';
            const matches = href.match(/\/([^\/]+)$/);
            return matches ? matches[1] : '';
        } catch (e) {
            return '';
        }
    },

    getMenuIcon: function(menuName) {
        return this.menuIcons[menuName] || this.defaultIcon;
    },

    generateMenuIconClass: function(menuName) {
        const iconName = this.getMenuIcon(menuName);
        return `menu-icon-${iconName}`;
    },

    initSidebar: function() {
        try {
            var showSide = document.querySelector('.showSide');
            var darkMask = document.querySelector('.darkMask');
            var mainRight = document.querySelector('.main-right');
            if (showSide) showSide.addEventListener('click', L.bind(this.toggleSidebar, this));
            if (darkMask) darkMask.addEventListener('click', L.bind(this.toggleSidebar, this));
            if (mainRight) mainRight.addEventListener('click', L.bind(this.handleMainClick, this));
        } catch (e) {
            console.debug('Init sidebar error:', e);
        }
    },

    initResponsive: function() {
        try {
            if (window.innerWidth <= 920) this.closeSidebar();
            let resizeTimeout;
            window.addEventListener('resize', L.bind(function() {
                clearTimeout(resizeTimeout);
                resizeTimeout = setTimeout(() => {
                    try { this.handleResize(); }
                    catch (e) { console.debug('Resize handler error:', e); }
                }, 100);
            }, this));
        } catch (e) {
            console.debug('Init responsive error:', e);
        }
    },

    handleResize: function() {
        try {
            var width = window.innerWidth;
            var mainLeft = document.querySelector('.main-left');
            var darkMask = document.querySelector('.darkMask');
            var switchBtn = document.querySelector('.category-switch');

            if (width > 920) {
                if (mainLeft) {
                    mainLeft.style.width = '';
                    mainLeft.style.visibility = 'visible';
                }
                if (darkMask) {
                    darkMask.style.visibility = 'hidden';
                    darkMask.style.opacity = '0';
                }
                if (switchBtn) switchBtn.style.display = 'inline-flex';
                this.applyCategoryFilter(this.currentCategory);
            } else {
                this.closeSidebar();
            }
        } catch (e) {
            console.debug('Handle resize error:', e);
        }
    },

    toggleSidebar: function() {
        try {
            var mainLeft = document.querySelector('.main-left');
            var darkMask = document.querySelector('.darkMask');
            var mainRight = document.querySelector('.main-right');
            if (!mainLeft || !darkMask) return;
            var isOpen = mainLeft.style.width !== '0px' && mainLeft.style.width !== '0';
            if (isOpen) this.closeSidebar();
            else this.openSidebar();
        } catch (e) {
            console.debug('Toggle sidebar error:', e);
        }
    },

    handleMainClick: function(ev) {
        try {
            if (window.innerWidth <= 920 && document.body.classList.contains('sidebar-open')) {
                if (!ev.target.closest('.showSide')) {
                    this.closeSidebar();
                    ev.stopPropagation();
                }
            }
        } catch (e) {
            console.debug('Main click error:', e);
        }
    },

    openSidebar: function() {
        try {
            var mainLeft = document.querySelector('.main-left');
            var darkMask = document.querySelector('.darkMask');
            var mainRight = document.querySelector('.main-right');
            if (mainLeft) {
                mainLeft.style.width = '15rem';
                mainLeft.style.visibility = 'visible';
            }
            if (darkMask) {
                darkMask.style.visibility = 'visible';
                darkMask.style.opacity = '1';
            }
            if (mainRight) mainRight.style.overflowY = 'hidden';
            document.body.classList.add('sidebar-open');
        } catch (e) {
            console.debug('Open sidebar error:', e);
        }
    },

    closeSidebar: function() {
        try {
            var mainLeft = document.querySelector('.main-left');
            var darkMask = document.querySelector('.darkMask');
            var mainRight = document.querySelector('.main-right');
            if (mainLeft) {
                mainLeft.style.width = '0';
                mainLeft.style.visibility = 'hidden';
            }
            if (darkMask) {
                darkMask.style.visibility = 'hidden';
                darkMask.style.opacity = '0';
            }
            if (mainRight) mainRight.style.overflowY = 'auto';
            document.body.classList.remove('sidebar-open');
        } catch (e) {
            console.debug('Close sidebar error:', e);
        }
    },

    hideLoading: function() {
        try {
            var loading = document.querySelector('.main > .loading');
            if (loading) {
                loading.style.opacity = '0';
                loading.style.visibility = 'hidden';
                setTimeout(() => {
                    if (loading && loading.parentNode) loading.parentNode.removeChild(loading);
                }, 300);
            }
        } catch (e) {
            console.debug('Hide loading error:', e);
        }
    },

    handleMenuExpand: function(ev) {
        try {
            var target = ev.target;
            var slideItem = target.parentNode;
            var slideMenu = target.nextElementSibling;
            ev.preventDefault();
            ev.stopPropagation();
            if (!slideMenu || !slideMenu.classList.contains('slide-menu')) return;
            var isActive = slideItem.classList.contains('active');
            var allSlideItems = document.querySelectorAll('.main .main-left .nav > li.slide');
            allSlideItems.forEach(function(item) {
                if (item !== slideItem) {
                    var otherMenu = item.querySelector('.slide-menu');
                    if (otherMenu && otherMenu.style.display !== 'none') {
                        item.classList.remove('active');
                        item.querySelector('a.menu').classList.remove('active');
                        KucatAnimations.slideUp(otherMenu, 'fast');
                    }
                }
            });
            if (isActive) {
                slideItem.classList.remove('active');
                target.classList.remove('active');
                KucatAnimations.slideUp(slideMenu, 'fast');
            } else {
                slideItem.classList.add('active');
                target.classList.add('active');
                KucatAnimations.slideDown(slideMenu, 'fast');
            }
            target.blur();
        } catch (e) {
            console.debug('Menu expand error:', e);
        }
    },

    renderMainMenu: function(tree, url, level) {
        try {
            var currentLevel = (level || 0) + 1;
            var ul = E('ul', { 'class': level ? 'slide-menu' : 'nav' });
            var children = ui.menu.getChildren(tree);
            if (children.length === 0 || currentLevel > 2) return E([]);

            for (var i = 0; i < children.length; i++) {
                var child = children[i];
                var isActive = this.isMenuItemActive(child, tree, currentLevel);
                var submenu = this.renderMainMenu(child, url + '/' + child.name, currentLevel);
                var hasChildren = submenu.children.length > 0;
                var slideClass = hasChildren ? 'slide' : '';
                var menuClass = hasChildren ? 'menu' : '';

                if (isActive) {
                    slideClass += ' active';
                    menuClass += ' active';
                    ul.classList.add('active');
                }
                if (currentLevel === 1) {
                    const iconClass = this.generateMenuIconClass(child.name);
                    menuClass += ' ' + iconClass;
                }

                var menuItem = E('li', { 'class': slideClass.trim() }, [
                    E('a', {
                        'href': L.url(url, child.name),
                        'click': (currentLevel === 1 && hasChildren) ?
                                 ui.createHandlerFn(this, 'handleMenuExpand') : null,
                        'class': menuClass.trim(),
                        'data-title': child.title.replace(/ /g, '_'),
                    }, [_(child.title)]),
                    submenu
                ]);
                ul.appendChild(menuItem);
            }

            if (currentLevel === 1) {
                var container = document.querySelector('#mainmenu');
                if (container) {
                    container.appendChild(ul);
                    container.style.display = '';
                }
            }
            return ul;
        } catch (e) {
            console.debug('Render main menu error:', e);
            return E([]);
        }
    },

    isMenuItemActive: function(child, parent, level) {
        try {
            return (L.env.dispatchpath[level] === child.name) &&
                   (L.env.dispatchpath[level - 1] === parent.name);
        } catch (e) {
            return false;
        }
    },

    renderModeMenu: function(tree) {
        try {
            var ul = document.querySelector('#modemenu');
            var children = ui.menu.getChildren(tree);
            if (!ul) return;
            for (var i = 0; i < children.length; i++) {
                var isActive = (L.env.requestpath.length ?
                    children[i].name == L.env.requestpath[0] : i == 0);
                ul.appendChild(E('li', {}, [
                    E('a', {
                        'href': L.url(children[i].name),
                        'class': isActive ? 'active' : null
                    }, [_(children[i].title)])
                ]));
                if (isActive) this.renderMainMenu(children[i], children[i].name);
                if (i > 0 && i < children.length - 1) {
                    ul.appendChild(E('li', {'class': 'divider'}, [E('span')]));
                }
            }
            if (children.length > 1) ul.parentElement.style.display = '';
        } catch (e) {
            console.debug('Render mode menu error:', e);
        }
    },

    renderTabMenu: function(tree, url, level) {
        try {
            var container = document.querySelector('#tabmenu');
            var currentLevel = (level || 0) + 1;
            var ul = E('ul', { 'class': 'tabs' });
            var children = ui.menu.getChildren(tree);
            var activeNode = null;
            if (children.length === 0 || !container) return E([]);

            for (var i = 0; i < children.length; i++) {
                var child = children[i];
                var isActive = (L.env.dispatchpath[currentLevel + 2] === child.name);
                var activeClass = isActive ? ' active' : '';
                var className = 'tabmenu-item-%s %s'.format(child.name, activeClass);
                ul.appendChild(E('li', { 'class': className.trim() }, [
                    E('a', { 'href': L.url(url, child.name) }, [_(child.title)])
                ]));
                if (isActive) activeNode = child;
            }
            container.appendChild(ul);
            container.style.display = '';
            if (activeNode) {
                container.appendChild(this.renderTabMenu(
                    activeNode, url + '/' + activeNode.name, currentLevel
                ));
            }
            return ul;
        } catch (e) {
            console.debug('Render tab menu error:', e);
            return E([]);
        }
    },
ensureFirewallInclude: function() {
    var self = this;
    var scriptPath = '/etc/kucat-wan-acct.sh';

    // ★ 用 shell 一次完成"检查 + 配置"，避免依赖 uci 模块
    var cmd = [
        'path=$(uci -q get firewall.wan_traffic_acct.path 2>/dev/null)',
        'if [ "$path" = "' + scriptPath + '" ]; then exit 0; fi',
        'uci set firewall.wan_traffic_acct=include',
        'uci set firewall.wan_traffic_acct.enabled=1',
        'uci set firewall.wan_traffic_acct.type=script',
        'uci set firewall.wan_traffic_acct.path=' + scriptPath,
        'uci set firewall.wan_traffic_acct.reload=1',
        'uci commit firewall && (/etc/init.d/firewall reload >/dev/null 2>&1 &)'
    ].join('\n');

    // 用 fs.exec 调 sh，等结果返回后按需重载防火墙
    return fs.exec('/bin/sh', ['-c', cmd])
        .then(function(res) {
            if (res.code !== 0) {
                console.debug('ensureFirewallInclude: exit=' + res.code, res.stderr);
                return;
            }
            // 检查是否需要 reload firewall（可选：只在首次配置时执行）
            return fs.exec('/bin/sh', ['-c',
                'path=$(uci -q get firewall.wan_traffic_acct.path 2>/dev/null); ' +
                'if [ "$path" = "' + scriptPath + '" ]; then echo OK; fi'
            ]);
        })
        .catch(function(e) {
            console.debug('ensureFirewallInclude error:', e);
        });
},
/**
 * ★ 检测防火墙类型，读后端脚本留下的标记文件
 * 优先读 /tmp/wan-acct-method，文件不存在则运行时探测
 */
detectWanAcctMethod: function() {
    if (wan_acct_method) return Promise.resolve(wan_acct_method);

    return fs.read('/tmp/wan-acct-method')
        .then(L.bind(function(content) {
            var m = (content || '').trim();
            if (m === 'nft' || m === 'iptables') {
                wan_acct_method = m;
                return m;
            }
            return this.probeFirewallMethod();
        }, this))
        .catch(L.bind(function() {
            return this.probeFirewallMethod();
        }, this));
},

probeFirewallMethod: function() {
    // 探测：先试 nft
    return fs.exec('/usr/sbin/nft', ['list', 'table', 'inet', 'wan_acct'])
        .then(function(res) {
            if (res && res.code === 0) {
                wan_acct_method = 'nft';
                return 'nft';
            }
            return fs.exec('/usr/sbin/iptables', ['-L', 'WAN_ACCT', '-n'])
                .then(function(r2) {
                    if (r2 && r2.code === 0) {
                        wan_acct_method = 'iptables';
                        return 'iptables';
                    }
                    wan_acct_method = 'fallback';   // 规则不存在
                    return 'fallback';
                });
        })
        .catch(function() {
            wan_acct_method = 'fallback';
            return 'fallback';
        });
},
startNetSpeedMonitor: function() {
    try {
        if (speed_interval) {
            clearInterval(speed_interval);
            speed_interval = null;
        }

        // 先渲染占位 widget（即使还没数据）
        this.renderSpeedWidget(null, null);

        // 首次：检测 + 拉数据
        this.detectWanAcctMethod().then(L.bind(function(method) {
            this.fetchWanSpeed();
            speed_interval = setInterval(L.bind(this.fetchWanSpeed, this), 3000);
        }, this));
    } catch (e) {
        console.debug('Start net speed monitor error:', e);
    }
},

fetchWanSpeed: function() {
    if (wan_acct_method === 'nft')          this.fetchViaNft();
    else if (wan_acct_method === 'iptables') this.fetchViaIptables();
    // fallback：不读，widget 显示 "N/A"
},
fetchViaNft: function() {
    fs.exec('/usr/sbin/nft', ['list', 'counters', 'table', 'inet', 'wan_acct'])
        .then(L.bind(function(res) {
            if (!res || res.code !== 0 || !res.stdout) return;
            var down = null, up = null;
            var current = null;
            res.stdout.split('\n').forEach(function(line) {
                var m1 = line.match(/counter\s+(\S+)\s*\{/);
                if (m1) { current = m1[1]; return; }
                var m2 = line.match(/bytes\s+(\d+)/);
                if (m2 && current) {
                    if (current === 'wan_down') down = parseInt(m2[1], 10);
                    if (current === 'wan_up')   up   = parseInt(m2[1], 10);
                    current = null;
                }
            });
            if (down !== null && up !== null)
                this.processWanSpeed(up, down);
        }, this))
        .catch(function() {});
},
fetchViaIptables: function() {
    var self = this;
    var promises = [
        fs.exec('/usr/sbin/iptables', ['-L', 'PREROUTING', '-n', '-v', '-x']),
        fs.exec('/usr/sbin/iptables', ['-L', 'POSTROUTING', '-n', '-v', '-x'])
    ];

    Promise.all(promises)
        .then(function(results) {
            var up = null, down = null;

            // 解析 PREROUTING（上传）
            if (results[0] && results[0].code === 0 && results[0].stdout) {
                results[0].stdout.split('\n').forEach(function(line) {
                    if (line.indexOf('wan_acct_up') !== -1) {
                        var m = line.match(/^\s*\d+\s+(\d+)\s/);
                        if (m) up = parseInt(m[1], 10);
                    }
                });
            }

            // 解析 POSTROUTING（下载）
            if (results[1] && results[1].code === 0 && results[1].stdout) {
                results[1].stdout.split('\n').forEach(function(line) {
                    if (line.indexOf('wan_acct_down') !== -1) {
                        var m = line.match(/^\s*\d+\s+(\d+)\s/);
                        if (m) down = parseInt(m[1], 10);
                    }
                });
            }

            if (up !== null && down !== null) {
                self.processWanSpeed(up, down);
            }
        })
        .catch(function() {});
},

processWanSpeed: function(up_bytes, down_bytes) {
    var now = Date.now();
    var diff = (now - speed_last_time) / 1000;
    if (diff <= 0 || diff > 30) diff = 1;

    var rx_rate = null, tx_rate = null;
    if (speed_last_stats && speed_last_time > 0) {
        rx_rate = Math.max(0, (down_bytes - speed_last_stats.down) / diff);
        tx_rate = Math.max(0, (up_bytes   - speed_last_stats.up)   / diff);
    }

    speed_last_stats = { up: up_bytes, down: down_bytes };
    speed_last_time = now;

    try {
        localStorage.setItem('kucat-wan-speed', JSON.stringify({
            stats: speed_last_stats, time: speed_last_time
        }));
    } catch (e) {}

    this.renderSpeedWidget(rx_rate, tx_rate);
},

    formatSpeed: function(bytesPerSec) {
        if (bytesPerSec === null || bytesPerSec === undefined)
            return _('...');
        var units = ['B/s', 'KB/s', 'MB/s', 'GB/s', 'TB/s'];
        var i = 0;
        while (bytesPerSec >= 1024 && i < units.length - 1) {
            bytesPerSec /= 1024;
            i++;
        }
        return bytesPerSec.toFixed(1) + ' ' + units[i];
    },

    renderSpeedWidget: function(rx_rate, tx_rate) {
        var widget = document.getElementById('kucat-net-speed');

        if (!widget) {
            // 样式只注入一次
            if (!document.getElementById('kucat-net-speed-style')) {
                var style = document.createElement('style');
                style.id = 'kucat-net-speed-style';
                style.textContent = [
                    '.kucat-net-speed-box{',
                    '  display:inline-flex;align-items:center;gap:12px;',
                    '  padding:6px 12px;border-radius:6px;',
                    '  font-size:14px;',
                    '  margin-right:10px;white-space:nowrap;',
                    '  background:rgba(0,0,0,.15);',
                    '}',
                    '.kucat-net-speed-box .iface{color:#888;font-size:14px;}',
                    '.kucat-net-speed-box .rx{color:#31e1ffbd;font-weight:500;}',
                    '.kucat-net-speed-box .tx{color:#49eb75;font-weight:500;}',
                    '@media(max-width:768px){',
                    '  .kucat-net-speed-box{font-size:13px;padding:2px 6px;gap:6px;}',
                    '  .kucat-net-speed-box .iface{display:none;}',
                    '}'
                ].join('');
                document.head.appendChild(style);
            }

            var anchor = document.querySelector('#indicators');
            if (!anchor) anchor = document.querySelector('.logout-container');
            if (!anchor) anchor = document.querySelector('header .right');
            if (!anchor) anchor = document.querySelector('.pull-right');
            if (!anchor) anchor = document.querySelector('header');
            if (!anchor) return;   // 找不到就等下次轮询再试

            widget = document.createElement('div');
            widget.id = 'kucat-net-speed';
            widget.innerHTML =
                '<div class="kucat-net-speed-box">' +
                    // '<span class="iface">' + TARGET_IFACE + '</span>' +  
		    // '<span class="iface">WAN</span>' +  
                    '<span class="rx">↓ -</span>' +
                    '<span class="tx">↑ -</span>' +
                '</div>';

            if (anchor.parentNode) {
                anchor.parentNode.insertBefore(widget, anchor);
            } else {
                anchor.appendChild(widget);
            }
        }

                var rx_el = widget.querySelector('.rx');
                var tx_el = widget.querySelector('.tx');
                if (rx_el) rx_el.textContent = '↓ ' + this.formatSpeed(rx_rate);
                if (tx_el) tx_el.textContent = '↑ ' + this.formatSpeed(tx_rate);
    }
});