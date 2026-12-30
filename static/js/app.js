/*!
 * SSH 管理中心 · 应用外壳与导航
 */
(function () {
    'use strict';

    var SSHC = window.SSHC;
    if (!SSHC) return;

    var NAV_ITEMS = [
        { id: 'overview', label: '概览', icon: 'overview' },
        { id: 'accounts', label: '账号管理', icon: 'users' },
        { id: 'logs', label: '登录日志', icon: 'logs' },
        { id: 'audit', label: '操作记录', icon: 'audit' }
    ];

    var appEl = null;
    var viewportEl = null;
    var viewEl = null;
    var navButtons = {};
    var currentView = null;
    var narrowFrame = null;

    function updateNarrow() {
        if (!appEl) return;
        var narrow = appEl.clientWidth > 0 && appEl.clientWidth < 850;
        appEl.classList.toggle('is-narrow', narrow);
    }

    function scheduleNarrow() {
        if (narrowFrame) return;
        narrowFrame = window.requestAnimationFrame(function () {
            narrowFrame = null;
            updateNarrow();
        });
    }

    function setActiveNav(view) {
        for (var id in navButtons) {
            if (!Object.prototype.hasOwnProperty.call(navButtons, id)) continue;
            var btn = navButtons[id];
            var active = id === view;
            btn.classList.toggle('is-active', active);
            if (active) btn.setAttribute('aria-current', 'page');
            else btn.removeAttribute('aria-current');
        }
    }

    function getModule(view) {
        var map = {
            overview: SSHC.overview,
            accounts: SSHC.accounts,
            logs: SSHC.logs,
            audit: SSHC.audit
        };
        return map[view] || null;
    }

    function navigate(view, options) {
        if (!viewEl) return;
        var next = getModule(view);
        if (!next || !next.mount) return;
        if (currentView && currentView !== view) {
            var prev = getModule(currentView);
            if (prev && typeof prev.unmount === 'function') {
                try { prev.unmount(); } catch (e) { /* 让新视图继续渲染 */ }
            }
        } else if (currentView === view) {
            var same = getModule(currentView);
            if (same && typeof same.unmount === 'function') {
                try { same.unmount(); } catch (e1) { /* noop */ }
            }
        }
        currentView = view;
        setActiveNav(view);
        SSHC.clear(viewEl);
        viewportEl.scrollTop = 0;
        var ctx = {
            navigate: function (target, opts) { navigate(target, opts || {}); },
            toast: SSHC.toast,
            getView: function () { return currentView; }
        };
        try {
            var result = next.mount(viewEl, ctx, options || {});
            if (result && typeof result.catch === 'function') {
                result.catch(function (err) {
                    SSHC.replace(viewEl, SSHC.errorState(SSHC.errorMessage(err), function () { navigate(view); }));
                });
            }
        } catch (err) {
            SSHC.replace(viewEl, SSHC.errorState(SSHC.errorMessage(err), function () { navigate(view); }));
        }
    }

    function buildShell(root) {
        appEl = SSHC.el('div', { class: 'sc-app' });
        var side = SSHC.el('aside', { class: 'sc-side', 'aria-label': '主导航' });

        var brand = SSHC.el('div', { class: 'sc-brand' });
        brand.appendChild(SSHC.el('span', { class: 'sc-brand-mark' }, SSHC.icon('shield', 21)));
        var brandCopy = SSHC.el('div', { class: 'sc-brand-copy' });
        brandCopy.appendChild(SSHC.el('div', { class: 'sc-brand-name', text: 'SSH 管理中心' }));
        brandCopy.appendChild(SSHC.el('div', { class: 'sc-brand-sub', text: 'LOCAL ACCESS' }));
        brand.appendChild(brandCopy);
        side.appendChild(brand);

        side.appendChild(SSHC.el('p', { class: 'sc-nav-label', text: '导航' }));
        var nav = SSHC.el('nav', { class: 'sc-nav', 'aria-label': '视图切换' });
        NAV_ITEMS.forEach(function (item) {
            var btn = SSHC.el('button', {
                type: 'button', class: 'sc-nav-item', title: item.label,
                onClick: function () { navigate(item.id); }
            });
            btn.appendChild(SSHC.el('span', { class: 'sc-nav-icon' }, SSHC.icon(item.icon, 17)));
            btn.appendChild(SSHC.el('span', { class: 'sc-nav-text', text: item.label }));
            navButtons[item.id] = btn;
            nav.appendChild(btn);
        });
        side.appendChild(nav);

        var foot = SSHC.el('div', { class: 'sc-side-foot' });
        var note = SSHC.el('div', { class: 'sc-side-note' });
        note.appendChild(SSHC.icon('shield', 15));
        note.appendChild(SSHC.el('span', { text: '仅管理本机账号与公钥。SSH 登录策略仍以 sshd 生效配置为准。' }));
        foot.appendChild(note);
        foot.appendChild(SSHC.el('div', { class: 'sc-side-version' },
            SSHC.el('span', { text: '宝塔 Linux 面板插件' }),
            SSHC.el('code', { text: 'v' + SSHC.version })));
        side.appendChild(foot);

        var main = SSHC.el('main', { class: 'sc-main' });
        viewportEl = SSHC.el('div', { class: 'sc-viewport', id: 'sc-viewport', tabindex: '-1' });
        viewEl = SSHC.el('div', { class: 'sc-view', id: 'sc-view' });
        viewportEl.appendChild(viewEl);
        main.appendChild(viewportEl);

        var overlays = SSHC.el('div', { class: 'sc-overlay-host' });
        var toasts = SSHC.el('div', { class: 'sc-toast-host', 'aria-live': 'polite', 'aria-atomic': 'false' });

        appEl.appendChild(side);
        appEl.appendChild(main);
        appEl.appendChild(overlays);
        appEl.appendChild(toasts);
        SSHC.replace(root, appEl);
        root.classList.remove('sc-boot', 'is-error');
        root.removeAttribute('aria-busy');
        SSHC.bindHosts({ app: appEl, overlays: overlays, toasts: toasts });
    }

    function init(root) {
        if (!root) return;
        if (!SSHC.overview || !SSHC.accounts || !SSHC.logs || !SSHC.audit) {
            SSHC.replace(root, SSHC.el('div', { class: 'sc-state sc-state-error', style: { height: '100%' } },
                SSHC.el('h3', { class: 'sc-state-title', text: '控制台模块未加载完整' }),
                SSHC.el('p', { class: 'sc-state-text', text: '请刷新重试；若问题持续，请重新导入插件包。' })));
            return;
        }
        try {
            buildShell(root);
            updateNarrow();
            if (typeof ResizeObserver !== 'undefined') {
                var ro = new ResizeObserver(scheduleNarrow);
                ro.observe(appEl);
            }
            window.addEventListener('resize', scheduleNarrow);
            if (window.visualViewport && window.visualViewport.addEventListener) {
                window.visualViewport.addEventListener('resize', scheduleNarrow);
            }
            navigate('overview');
        } catch (err) {
            SSHC.replace(root, SSHC.el('div', { class: 'sc-state sc-state-error', style: { height: '100%' } },
                SSHC.el('h3', { class: 'sc-state-title', text: '控制台初始化失败' }),
                SSHC.el('p', { class: 'sc-state-text', text: SSHC.errorMessage(err) })));
        }
    }

    SSHC.app = {
        init: init,
        navigate: navigate,
        getCurrentView: function () { return currentView; }
    };
})();
