/*!
 * SSH 管理中心 · 前端基础层
 * 负责安全的 DOM 构造、面板 API、弹层/抽屉、提示与通用组件。
 */
(function () {
    'use strict';

    var SSHC = window.SSHC = window.SSHC || {};
    SSHC.version = '1.0.0';

    var SVG_NS = 'http://www.w3.org/2000/svg';

    var ICONS = {
        overview: [['rect', { x: 3, y: 3, width: 7, height: 7, rx: 1.5 }], ['rect', { x: 14, y: 3, width: 7, height: 7, rx: 1.5 }], ['rect', { x: 3, y: 14, width: 7, height: 7, rx: 1.5 }], ['rect', { x: 14, y: 14, width: 7, height: 7, rx: 1.5 }]],
        users: [['path', { d: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2' }], ['circle', { cx: 9, cy: 7, r: 4 }], ['path', { d: 'M22 21v-2a4 4 0 0 0-3-3.87' }], ['path', { d: 'M16 3.13a4 4 0 0 1 0 7.75' }]],
        logs: [['path', { d: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z' }], ['path', { d: 'M14 2v6h6' }], ['path', { d: 'M8 13h8' }], ['path', { d: 'M8 17h5' }]],
        audit: [['circle', { cx: 12, cy: 12, r: 9 }], ['path', { d: 'M12 7v5l3 2' }]],
        key: [['circle', { cx: 7.5, cy: 15.5, r: 3.5 }], ['path', { d: 'M10 13l9-9' }], ['path', { d: 'M15 4l5 5' }], ['path', { d: 'M18 7l2-2' }]],
        shield: [['path', { d: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z' }], ['path', { d: 'M9 12l2 2 4-4' }]],
        terminal: [['rect', { x: 2, y: 4, width: 20, height: 16, rx: 2 }], ['path', { d: 'M6 9l3 3-3 3' }], ['path', { d: 'M13 15h5' }]],
        refresh: [['path', { d: 'M20 11a8 8 0 0 0-14.9-3' }], ['path', { d: 'M4 4v4h4' }], ['path', { d: 'M4 13a8 8 0 0 0 14.9 3' }], ['path', { d: 'M20 20v-4h-4' }]],
        plus: [['path', { d: 'M12 5v14' }], ['path', { d: 'M5 12h14' }]],
        search: [['circle', { cx: 11, cy: 11, r: 7 }], ['path', { d: 'M21 21l-4.3-4.3' }]],
        x: [['path', { d: 'M6 6l12 12' }], ['path', { d: 'M18 6L6 18' }]],
        'chevron-right': [['path', { d: 'M9 6l6 6-6 6' }]],
        'chevron-left': [['path', { d: 'M15 6l-6 6 6 6' }]],
        'chevron-down': [['path', { d: 'M6 9l6 6 6-6' }]],
        copy: [['rect', { x: 9, y: 9, width: 11, height: 11, rx: 2 }], ['path', { d: 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1' }]],
        check: [['path', { d: 'M5 12l5 5L20 7' }]],
        alert: [['path', { d: 'M12 3l10 18H2L12 3z' }], ['path', { d: 'M12 9v5' }], ['circle', { cx: 12, cy: 17.2, r: 0.9, fill: 'currentColor', stroke: 'none' }]],
        info: [['circle', { cx: 12, cy: 12, r: 9 }], ['path', { d: 'M12 11v5' }], ['circle', { cx: 12, cy: 7.5, r: 0.9, fill: 'currentColor', stroke: 'none' }]],
        trash: [['path', { d: 'M3 6h18' }], ['path', { d: 'M8 6V4h8v2' }], ['path', { d: 'M19 6l-1 14H6L5 6' }], ['path', { d: 'M10 11v6' }], ['path', { d: 'M14 11v6' }]],
        eye: [['path', { d: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z' }], ['circle', { cx: 12, cy: 12, r: 3 }]],
        'eye-off': [['path', { d: 'M3 3l18 18' }], ['path', { d: 'M10.6 5.2A10.7 10.7 0 0 1 12 5c6.5 0 10 7 10 7a17.8 17.8 0 0 1-3.2 4.2' }], ['path', { d: 'M6.2 6.4A17.6 17.6 0 0 0 2 12s3.5 7 10 7a10.5 10.5 0 0 0 4.2-.9' }], ['path', { d: 'M9.9 9.9a3 3 0 0 0 4.2 4.2' }]],
        download: [['path', { d: 'M12 3v12' }], ['path', { d: 'M7 10l5 5 5-5' }], ['path', { d: 'M4 21h16' }]],
        lock: [['rect', { x: 4, y: 10, width: 16, height: 11, rx: 2 }], ['path', { d: 'M8 10V7a4 4 0 0 1 8 0v3' }]],
        unlock: [['rect', { x: 4, y: 10, width: 16, height: 11, rx: 2 }], ['path', { d: 'M8 10V7a4 4 0 0 1 7.5-2' }]],
        'arrow-right': [['path', { d: 'M5 12h14' }], ['path', { d: 'M13 6l6 6-6 6' }]],
        server: [['rect', { x: 2, y: 4, width: 20, height: 7, rx: 2 }], ['rect', { x: 2, y: 13, width: 20, height: 7, rx: 2 }], ['path', { d: 'M6 7.5h.01' }], ['path', { d: 'M6 16.5h.01' }]],
        clock: [['circle', { cx: 12, cy: 12, r: 9 }], ['path', { d: 'M12 7v5l3 2' }]],
        user: [['circle', { cx: 12, cy: 8, r: 4 }], ['path', { d: 'M4 21a8 8 0 0 1 16 0' }]],
        'rotate-ccw': [['path', { d: 'M3 12a9 9 0 1 0 3-6.7L3 8' }], ['path', { d: 'M3 3v5h5' }]],
        'user-plus': [['circle', { cx: 9, cy: 8, r: 4 }], ['path', { d: 'M2 21a7 7 0 0 1 11-5.7' }], ['path', { d: 'M19 8v6' }], ['path', { d: 'M16 11h6' }]],
        filter: [['path', { d: 'M3 5h18l-7 8v5l-4 2v-7z' }]]
    };

    function icon(name, size, extraClass) {
        var def = ICONS[name] || ICONS.info;
        var svg = document.createElementNS(SVG_NS, 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('width', String(size || 18));
        svg.setAttribute('height', String(size || 18));
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', 'currentColor');
        svg.setAttribute('stroke-width', '1.7');
        svg.setAttribute('stroke-linecap', 'round');
        svg.setAttribute('stroke-linejoin', 'round');
        svg.setAttribute('aria-hidden', 'true');
        svg.setAttribute('focusable', 'false');
        if (extraClass) svg.setAttribute('class', extraClass);
        for (var i = 0; i < def.length; i++) {
            var part = def[i];
            var node = document.createElementNS(SVG_NS, part[0]);
            var attrs = part[1] || {};
            for (var key in attrs) {
                if (Object.prototype.hasOwnProperty.call(attrs, key)) node.setAttribute(key, String(attrs[key]));
            }
            svg.appendChild(node);
        }
        return svg;
    }

    function appendChildren(parent, child) {
        if (child === null || child === undefined || child === false || child === true) return;
        if (Array.isArray(child)) {
            for (var i = 0; i < child.length; i++) appendChildren(parent, child[i]);
            return;
        }
        if (child instanceof Node) {
            parent.appendChild(child);
            return;
        }
        parent.appendChild(document.createTextNode(String(child)));
    }

    /**
     * 创建元素。文本一律通过 textContent / 文本节点写入，属性值不拼入 innerHTML。
     * props: class, text, dataset, style(对象), onXxx(函数)，其他按 DOM 属性或特性设置。
     */
    function el(tag, props) {
        var node = document.createElement(tag);
        if (props) {
            for (var key in props) {
                if (!Object.prototype.hasOwnProperty.call(props, key)) continue;
                var value = props[key];
                if (value === null || value === undefined || value === false) continue;
                if (key === 'class') {
                    node.className = value;
                } else if (key === 'text') {
                    node.textContent = value;
                } else if (key === 'dataset') {
                    for (var dk in value) {
                        if (Object.prototype.hasOwnProperty.call(value, dk)) node.dataset[dk] = String(value[dk]);
                    }
                } else if (key === 'style' && typeof value === 'object') {
                    for (var sk in value) {
                        if (Object.prototype.hasOwnProperty.call(value, sk)) node.style[sk] = value[sk];
                    }
                } else if (key.length > 2 && key.slice(0, 2) === 'on' && typeof value === 'function') {
                    node.addEventListener(key.slice(2).toLowerCase(), value);
                } else if (key === 'for') {
                    node.setAttribute('for', value);
                } else if (key in node && key !== 'list' && key !== 'form' && key !== 'style') {
                    try {
                        node[key] = value;
                    } catch (e1) {
                        node.setAttribute(key, value === true ? '' : String(value));
                    }
                } else if (value === true) {
                    node.setAttribute(key, '');
                } else {
                    node.setAttribute(key, String(value));
                }
            }
        }
        for (var i = 2; i < arguments.length; i++) appendChildren(node, arguments[i]);
        return node;
    }

    function clear(node) {
        while (node && node.firstChild) node.removeChild(node.firstChild);
        return node;
    }

    function replace(node, children) {
        clear(node);
        for (var i = 1; i < arguments.length; i++) appendChildren(node, arguments[i]);
        return node;
    }

    function setHidden(node, hidden) {
        if (!node) return;
        if (hidden) node.setAttribute('hidden', '');
        else node.removeAttribute('hidden');
    }

    var idCounter = 0;
    function uid(prefix) {
        idCounter += 1;
        return (prefix || 'sc') + '-' + idCounter;
    }

    function debounce(fn, wait) {
        var timer = null;
        return function () {
            var args = arguments;
            var self = this;
            if (timer) clearTimeout(timer);
            timer = setTimeout(function () {
                timer = null;
                fn.apply(self, args);
            }, wait);
        };
    }

    function pad2(value) {
        return (value < 10 ? '0' : '') + value;
    }

    function formatEpoch(epochSeconds, offsetSeconds) {
        if (epochSeconds === null || epochSeconds === undefined || epochSeconds === '') return '';
        var offset = Number(offsetSeconds);
        if (isNaN(offset)) offset = 0;
        var date = new Date((Number(epochSeconds) + offset) * 1000);
        if (isNaN(date.getTime())) return '';
        return date.getUTCFullYear() + '-' + pad2(date.getUTCMonth() + 1) + '-' + pad2(date.getUTCDate()) + ' ' +
            pad2(date.getUTCHours()) + ':' + pad2(date.getUTCMinutes()) + ':' + pad2(date.getUTCSeconds());
    }

    function formatCount(value) {
        var num = Number(value);
        if (isNaN(num)) return '0';
        return String(num).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    }

    function basename(path) {
        if (!path) return '';
        var parts = String(path).split('/');
        return parts[parts.length - 1] || path;
    }

    function truncateText(text, max) {
        var value = String(text === null || text === undefined ? '' : text);
        if (value.length <= max) return value;
        return value.slice(0, Math.max(0, max - 1)) + '…';
    }

    function ApiError(code, message, details) {
        this.name = 'ApiError';
        this.code = code || 'INTERNAL';
        this.message = message || '操作失败，请稍后重试。';
        this.details = details || {};
        if (typeof Error.captureStackTrace === 'function') Error.captureStackTrace(this, ApiError);
    }
    ApiError.prototype = Object.create(Error.prototype);
    ApiError.prototype.constructor = ApiError;

    function errorMessage(err) {
        if (!err) return '操作失败，请稍后重试。';
        if (err.message) return err.message;
        return '操作失败，请稍后重试。';
    }

    /* 宝塔面板的接口 CSRF 校验要求携带 x-http-token（会话 HTML token）。
     * 面板自带的 jQuery 会由 bt.ajaxSetup 自动加请求头；这里改用 fetch，必须手动补齐，
     * 否则真实面板会返回 INIT_CSRF_ERR（“权限认证失败”）。 */
    function readTokenFromWindow(win) {
        try {
            if (win.vite_public_request_token) return String(win.vite_public_request_token);
            var doc = win.document;
            if (doc) {
                var holder = doc.getElementById('request_token_head');
                if (holder) {
                    var attr = holder.getAttribute('token');
                    if (attr) return String(attr);
                }
                var metas = doc.querySelectorAll('meta[name="csrf-token"], meta[name="request-token"], meta[name="x-http-token"]');
                for (var i = 0; i < metas.length; i++) {
                    var content = metas[i].getAttribute('content');
                    if (content) return String(content);
                }
            }
        } catch (e) { /* 跨域/无权限时忽略，继续尝试其他来源 */ }
        return '';
    }

    function panelRequestToken() {
        var token = readTokenFromWindow(window);
        if (token) return token;
        try { if (window.parent && window.parent !== window) { token = readTokenFromWindow(window.parent); if (token) return token; } } catch (e1) { /* noop */ }
        try { if (window.top && window.top !== window.parent) { token = readTokenFromWindow(window.top); if (token) return token; } } catch (e2) { /* noop */ }
        return '';
    }

    function panelCookieToken() {
        try {
            var name = window.location.protocol === 'https:' ? 'https_request_token' : 'request_token';
            var parts = String(document.cookie || '').split(';');
            for (var i = 0; i < parts.length; i++) {
                var part = parts[i].replace(/^\s+|\s+$/g, '');
                var eq = part.indexOf('=');
                if (eq < 0) continue;
                var key = decodeURIComponent(part.slice(0, eq));
                if (key === name || key === 'request_token' || key === 'https_request_token') {
                    var value = decodeURIComponent(part.slice(eq + 1));
                    if (value) return value;
                }
            }
        } catch (e) { /* cookie 不可读时忽略 */ }
        return '';
    }

    function api(op, params) {
        var endpoint = window.__SSH_CENTER_API__ || '/plugin?action=a&name=ssh_center&s=api';
        var body = new URLSearchParams();
        body.set('op', op);
        body.set('params', JSON.stringify(params || {}));

        var requestHeaders = {
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            'X-Requested-With': 'XMLHttpRequest'
        };
        var csrfToken = panelRequestToken();
        if (csrfToken) requestHeaders['x-http-token'] = csrfToken;
        var cookieToken = panelCookieToken();
        if (cookieToken) requestHeaders['x-cookie-token'] = cookieToken;

        var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        var timer = controller ? setTimeout(function () { controller.abort(); }, 45000) : null;
        var options = {
            method: 'POST',
            credentials: 'same-origin',
            headers: requestHeaders,
            body: body.toString()
        };
        if (controller) options.signal = controller.signal;

        return fetch(endpoint, options).then(function (res) {
            if (!res.ok) throw new ApiError('HTTP_' + res.status, '面板接口返回异常（HTTP ' + res.status + '），请稍后重试。');
            return res.text();
        }).then(function (text) {
            var payload;
            try {
                payload = JSON.parse(text);
            } catch (e) {
                throw new ApiError('BAD_RESPONSE', '无法解析面板响应，请确认面板登录状态后重试。');
            }
            if (!payload || payload.status !== true) {
                var data = payload && payload.data ? payload.data : {};
                throw new ApiError(data.code || 'INTERNAL', (payload && payload.msg) || '操作失败，请稍后重试。', data.details || {});
            }
            return payload.data;
        }).catch(function (err) {
            if (err && err.name === 'ApiError') throw err;
            if (err && err.name === 'AbortError') throw new ApiError('TIMEOUT', '请求超时，服务器可能正忙，请稍后重试。');
            throw new ApiError('NETWORK', '无法连接面板接口，请检查网络或面板状态后重试。');
        }).then(function (result) {
            if (timer) clearTimeout(timer);
            return result;
        }, function (err) {
            if (timer) clearTimeout(timer);
            throw err;
        });
    }

    function legacyCopy(text) {
        return new Promise(function (resolve, reject) {
            var area = el('textarea', { value: text, style: { position: 'fixed', left: '-9999px', top: '0' } });
            area.setAttribute('readonly', 'readonly');
            document.body.appendChild(area);
            area.focus();
            area.select();
            var ok = false;
            try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
            if (area.parentNode) area.parentNode.removeChild(area);
            if (ok) resolve(); else reject(new Error('copy failed'));
        });
    }

    function copyText(text) {
        if (navigator.clipboard && window.isSecureContext) {
            return navigator.clipboard.writeText(String(text)).catch(function () { return legacyCopy(String(text)); });
        }
        return legacyCopy(String(text));
    }

    /* ------------------------------ 主机与提示 ------------------------------ */

    var hosts = { app: null, overlays: null, toasts: null };

    function bindHosts(next) {
        hosts.app = next.app || null;
        hosts.overlays = next.overlays || null;
        hosts.toasts = next.toasts || null;
    }

    function toast(message, type, duration) {
        if (!hosts.toasts) return;
        var kind = type || 'success';
        var iconName = kind === 'success' ? 'check' : (kind === 'info' ? 'info' : 'alert');
        var text = String(message === null || message === undefined ? '' : message);
        var node = el('div', { class: 'sc-toast sc-toast-' + kind, role: kind === 'error' ? 'alert' : 'status' });
        var glyph = el('span', { class: 'sc-toast-icon' }, icon(iconName, 16));
        var body = el('div', { class: 'sc-toast-text', text: text });
        var closeBtn = el('button', { type: 'button', class: 'sc-toast-close', 'aria-label': '关闭提示' }, icon('x', 14));
        node.appendChild(glyph);
        node.appendChild(body);
        node.appendChild(closeBtn);
        hosts.toasts.appendChild(node);
        while (hosts.toasts.children.length > 3) {
            hosts.toasts.removeChild(hosts.toasts.firstElementChild);
        }
        var timer = null;
        function dismiss() {
            if (timer) clearTimeout(timer);
            if (!node.parentNode) return;
            node.classList.add('is-leaving');
            setTimeout(function () {
                if (node.parentNode) node.parentNode.removeChild(node);
            }, 180);
        }
        closeBtn.addEventListener('click', dismiss);
        var ttl = duration || (kind === 'error' ? 6500 : 3800);
        timer = setTimeout(dismiss, ttl);
        node.addEventListener('mouseenter', function () { if (timer) clearTimeout(timer); });
        node.addEventListener('mouseleave', function () { timer = setTimeout(dismiss, 1800); });
    }

    /* ------------------------------ 按钮与徽标 ------------------------------ */

    function button(opts) {
        opts = opts || {};
        var variant = opts.variant || 'secondary';
        var classes = 'sc-btn sc-btn-' + variant + (opts.size === 'sm' ? ' sc-btn-sm' : '') + (opts.className ? ' ' + opts.className : '');
        var btn = el('button', {
            type: opts.type || 'button',
            class: classes,
            title: opts.title || null,
            'aria-label': opts.ariaLabel || null,
            disabled: !!opts.disabled
        });
        var spinner = el('span', { class: 'sc-spinner sc-btn-spinner', 'aria-hidden': 'true' });
        var iconWrap = opts.icon ? el('span', { class: 'sc-btn-icon' }, icon(opts.icon, opts.size === 'sm' ? 14 : 15)) : null;
        var label = el('span', { class: 'sc-btn-label', text: opts.label || '' });
        btn.appendChild(spinner);
        if (iconWrap) btn.appendChild(iconWrap);
        btn.appendChild(label);
        if (opts.busy) setButtonBusy(btn, true, opts.busyLabel || null);
        if (opts.onClick) btn.addEventListener('click', opts.onClick);
        return btn;
    }

    function setButtonBusy(btn, busy, busyLabel) {
        if (!btn) return;
        var label = btn.querySelector('.sc-btn-label');
        if (label) {
            if (!btn.dataset.scLabel) btn.dataset.scLabel = label.textContent;
            label.textContent = busy ? (busyLabel || btn.dataset.scLabel) : btn.dataset.scLabel;
            if (busy && busyLabel) btn.dataset.scBusyLabel = busyLabel;
        }
        if (busy) {
            btn.classList.add('is-busy');
            btn.disabled = true;
            btn.setAttribute('aria-busy', 'true');
        } else {
            btn.classList.remove('is-busy');
            btn.disabled = false;
            btn.removeAttribute('aria-busy');
        }
    }

    function iconButton(opts) {
        opts = opts || {};
        var classes = 'sc-icon-btn' + (opts.variant ? ' sc-icon-btn-' + opts.variant : '') + (opts.className ? ' ' + opts.className : '');
        var btn = el('button', {
            type: 'button',
            class: classes,
            title: opts.label || opts.title || null,
            'aria-label': opts.ariaLabel || opts.label || opts.title || '按钮',
            disabled: !!opts.disabled
        });
        btn.appendChild(el('span', { class: 'sc-icon-btn-glyph' }, icon(opts.icon || 'info', opts.size || 17)));
        btn.appendChild(el('span', { class: 'sc-spinner sc-btn-spinner', 'aria-hidden': 'true' }));
        if (opts.onClick) btn.addEventListener('click', opts.onClick);
        if (opts.busy) {
            btn.classList.add('is-busy');
            btn.disabled = true;
        }
        return btn;
    }

    function badge(label, tone, iconName) {
        var cls = 'sc-badge sc-badge-' + (tone || 'neutral');
        var b = el('span', { class: cls });
        if (iconName) b.appendChild(icon(iconName, 12));
        b.appendChild(el('span', { text: label }));
        return b;
    }

    function notice(tone, title, content, action) {
        var kind = tone || 'info';
        var glyphName = kind === 'danger' ? 'alert' : (kind === 'warning' ? 'alert' : (kind === 'success' ? 'check' : 'info'));
        var div = el('div', { class: 'sc-notice sc-notice-' + kind, role: kind === 'danger' || kind === 'warning' ? 'status' : 'note' });
        div.appendChild(el('span', { class: 'sc-notice-icon' }, icon(glyphName, 17)));
        var body = el('div', { class: 'sc-notice-body' });
        if (title) body.appendChild(el('p', { class: 'sc-notice-title', text: title }));
        if (content !== null && content !== undefined) {
            if (content instanceof Node || Array.isArray(content)) {
                var contentWrap = el('div', { class: 'sc-notice-text' });
                appendChildren(contentWrap, content);
                body.appendChild(contentWrap);
            } else {
                body.appendChild(el('p', { class: 'sc-notice-text', text: String(content) }));
            }
        }
        if (action) body.appendChild(el('div', { class: 'sc-notice-actions' }, action));
        div.appendChild(body);
        return div;
    }

    function formErrorBox() {
        return el('div', { class: 'sc-form-error', role: 'alert' });
    }

    function showFormError(box, message) {
        if (!box) return;
        if (!message) {
            box.hidden = true;
            box.textContent = '';
            return;
        }
        box.hidden = false;
        box.textContent = String(message);
    }

    /* ------------------------------ 弹层 / 抽屉 ------------------------------ */

    var modalSeq = 0;
    var modalStack = [];

    function getFocusable(panel) {
        var selector = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
        var list = panel.querySelectorAll(selector);
        var out = [];
        for (var i = 0; i < list.length; i++) {
            var item = list[i];
            if (item.getClientRects().length > 0) out.push(item);
        }
        return out;
    }

    function trapTab(event, top) {
        var focusable = getFocusable(top.panel);
        if (!focusable.length) {
            event.preventDefault();
            try { top.panel.focus(); } catch (e) { /* noop */ }
            return;
        }
        var first = focusable[0];
        var last = focusable[focusable.length - 1];
        var active = document.activeElement;
        if (!top.panel.contains(active)) {
            event.preventDefault();
            first.focus();
            return;
        }
        if (event.shiftKey && active === first) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && active === last) {
            event.preventDefault();
            first.focus();
        }
    }

    document.addEventListener('keydown', function (event) {
        if (!modalStack.length) return;
        var top = modalStack[modalStack.length - 1];
        if (event.key === 'Escape' || event.key === 'Esc') {
            if (!top.busy && top.dismissible !== false) {
                event.preventDefault();
                event.stopPropagation();
                closeModal(top, false);
            }
            return;
        }
        if (event.key === 'Tab') trapTab(event, top);
    }, true);

    function openModal(opts) {
        opts = opts || {};
        var variant = opts.variant === 'drawer' ? 'drawer' : 'dialog';
        var dismissible = opts.dismissible !== false;
        var titleId = 'sc-modal-title-' + (++modalSeq);
        var overlay = el('div', { class: 'sc-overlay' + (variant === 'drawer' ? ' sc-overlay-drawer' : '') });
        var panel = el(variant === 'drawer' ? 'aside' : 'section', {
            class: 'sc-modal ' + (variant === 'drawer' ? 'sc-drawer' : 'sc-dialog') +
                (opts.size ? ' sc-modal-' + opts.size : '') + (opts.className ? ' ' + opts.className : ''),
            role: 'dialog',
            'aria-modal': 'true',
            'aria-labelledby': titleId,
            tabindex: '-1'
        });

        var titleNode = el('h2', { class: 'sc-modal-title', id: titleId, text: opts.title || '' });
        var subtitleNode = el('p', { class: 'sc-modal-subtitle', text: opts.subtitle || '' });
        if (!opts.subtitle) subtitleNode.hidden = true;
        var head = el('header', { class: 'sc-modal-head' },
            el('div', { class: 'sc-modal-heading' }, titleNode, subtitleNode));
        var body = el('div', { class: 'sc-modal-body' });
        var footer = el('footer', { class: 'sc-modal-foot' });
        footer.hidden = !opts.footer;
        var closeBtn = null;
        if (dismissible) {
            closeBtn = iconButton({ icon: 'x', label: '关闭', className: 'sc-modal-close', onClick: function () { closeModal(ctrl, false); } });
            head.appendChild(closeBtn);
        }
        panel.appendChild(head);
        panel.appendChild(body);
        panel.appendChild(footer);
        overlay.appendChild(panel);
        if (opts.body) appendChildren(body, opts.body);
        if (opts.footer) appendChildren(footer, opts.footer);

        var ctrl = {
            variant: variant, overlay: overlay, panel: panel, body: body, footer: footer,
            titleNode: titleNode, subtitleNode: subtitleNode, busy: false, closed: false,
            dismissible: dismissible, previousFocus: document.activeElement,
            onClose: opts.onClose || null, token: titleId
        };
        ctrl.setTitle = function (text, subtitle) {
            titleNode.textContent = text || '';
            if (arguments.length > 1) {
                subtitleNode.textContent = subtitle || '';
                subtitleNode.hidden = !subtitle;
            }
        };
        ctrl.setBody = function (children) {
            replace(body, children);
            return ctrl;
        };
        ctrl.setFooter = function (children) {
            replace(footer, children);
            footer.hidden = !children || (Array.isArray(children) && children.length === 0);
            return ctrl;
        };
        ctrl.setBusy = function (busy) {
            ctrl.busy = !!busy;
            panel.setAttribute('aria-busy', busy ? 'true' : 'false');
        };
        ctrl.close = function (force) { closeModal(ctrl, !!force); };

        overlay.addEventListener('mousedown', function (event) {
            if (event.target !== overlay) return;
            if (ctrl.busy || ctrl.dismissible === false) return;
            closeModal(ctrl, false);
        });

        modalStack.push(ctrl);
        if (!hosts.overlays) return ctrl;
        hosts.overlays.appendChild(overlay);
        if (hosts.app) hosts.app.classList.add('sc-overlay-open');

        var focusTarget = opts.initialFocus || null;
        if (typeof focusTarget === 'string') focusTarget = panel.querySelector(focusTarget);
        if (!focusTarget && opts.autofocusSelector) focusTarget = panel.querySelector(opts.autofocusSelector);
        if (!focusTarget) {
            var candidates = panel.querySelectorAll('.sc-modal-body input:not([disabled]):not([type="hidden"]), .sc-modal-body textarea:not([disabled]), .sc-modal-body select:not([disabled])');
            focusTarget = candidates.length ? candidates[0] : null;
        }
        if (!focusTarget || (opts.preferSafeFocus && !opts.initialFocus)) focusTarget = closeBtn || panel;
        setTimeout(function () {
            if (ctrl.closed) return;
            try { focusTarget.focus({ preventScroll: true }); } catch (e) { try { focusTarget.focus(); } catch (e2) { /* noop */ } }
        }, 40);
        return ctrl;
    }

    function closeModal(ctrl, force) {
        if (!ctrl || ctrl.closed) return;
        if (ctrl.busy && !force) return;
        if (ctrl.dismissible === false && !force) return;
        ctrl.closed = true;
        var idx = modalStack.indexOf(ctrl);
        if (idx >= 0) modalStack.splice(idx, 1);
        if (ctrl.overlay && ctrl.overlay.parentNode) ctrl.overlay.parentNode.removeChild(ctrl.overlay);
        if (hosts.app) hosts.app.classList.toggle('sc-overlay-open', modalStack.length > 0);
        if (typeof ctrl.onClose === 'function') {
            try { ctrl.onClose(); } catch (e) { /* onClose 不应阻断关闭 */ }
        }
        var target = ctrl.previousFocus;
        if (target && target.closest && target.closest('.sc-overlay')) target = null;
        if (target && document.documentElement.contains(target) && typeof target.focus === 'function') {
            try { target.focus({ preventScroll: true }); } catch (e1) { try { target.focus(); } catch (e2) { /* noop */ } }
        } else if (modalStack.length) {
            var top = modalStack[modalStack.length - 1];
            try { top.panel.focus({ preventScroll: true }); } catch (e3) { /* noop */ }
        }
    }

    /**
     * 异步确认：点击确认后执行 onConfirm，成功自动关闭并 resolve 结果；失败时留在弹层内显示错误。
     * 取消/关闭 resolve(null)。可达根号不进入任何审计或状态。
     */
    function confirmAction(opts) {
        opts = opts || {};
        return new Promise(function (resolve) {
            var settled = false;
            var ctrl = null;
            var input = null;
            var errorBox = formErrorBox();
            var confirmBtn = null;
            var cancelBtn = button({ label: opts.cancelLabel || '取消', variant: 'secondary', onClick: function () { finish(null, true); } });

            function finish(value, shouldClose) {
                if (settled) return;
                settled = true;
                if (shouldClose && ctrl && !ctrl.closed) ctrl.close(true);
                resolve(value);
            }

            function updateConfirmState() {
                if (!confirmBtn) return;
                if (confirmBtn.classList.contains('is-busy')) return;
                var ok = true;
                if (opts.requireText && input) ok = input.value === opts.requireText;
                confirmBtn.disabled = !ok;
            }

            function handleConfirm() {
                if (!confirmBtn || confirmBtn.disabled) return;
                if (opts.requireText && input && input.value !== opts.requireText) return;
                showFormError(errorBox, '');
                setButtonBusy(confirmBtn, true, opts.busyLabel || '处理中…');
                cancelBtn.disabled = true;
                ctrl.setBusy(true);
                Promise.resolve().then(function () {
                    return opts.onConfirm();
                }).then(function (result) {
                    ctrl.setBusy(false);
                    finish(result === undefined ? true : result, true);
                }).catch(function (err) {
                    ctrl.setBusy(false);
                    setButtonBusy(confirmBtn, false);
                    cancelBtn.disabled = false;
                    updateConfirmState();
                    showFormError(errorBox, errorMessage(err));
                });
            }

            confirmBtn = button({ label: opts.confirmLabel || '确认', variant: opts.danger ? 'danger' : 'primary', onClick: handleConfirm, icon: opts.confirmIcon || null });

            var tone = opts.danger ? 'danger' : (opts.tone || 'brand');
            var body = [];
            var lead = el('div', { class: 'sc-confirm-lead' });
            lead.appendChild(el('span', { class: 'sc-confirm-glyph sc-tone-' + tone }, icon(opts.danger ? 'alert' : 'shield', 20)));
            lead.appendChild(el('p', { class: 'sc-confirm-msg', text: opts.message || '' }));
            body.push(lead);
            if (opts.details) {
                var details = el('div', { class: 'sc-confirm-details' });
                appendChildren(details, opts.details);
                body.push(details);
            }
            if (opts.content) {
                var extra = el('div', { class: 'sc-confirm-extra' });
                appendChildren(extra, opts.content);
                body.push(extra);
            }
            if (opts.requireText) {
                input = el('input', {
                    type: 'text', class: 'sc-input', autocomplete: 'off', autocapitalize: 'off', spellcheck: false,
                    placeholder: opts.textPlaceholder || opts.requireText,
                    'aria-label': opts.textLabel || ('输入 ' + opts.requireText + ' 以确认')
                });
                input.addEventListener('input', updateConfirmState);
                body.push(el('div', { class: 'sc-field sc-confirm-type' },
                    el('label', { class: 'sc-label', text: opts.textLabel || ('输入 ' + opts.requireText + ' 以确认') }),
                    input,
                    opts.textHint ? el('p', { class: 'sc-hint', text: opts.textHint }) : null));
                confirmBtn.disabled = true;
            }
            body.push(errorBox);
            if (opts.danger) confirmBtn.classList.add('sc-btn-danger');

            ctrl = openModal({
                title: opts.title || '请确认',
                subtitle: opts.subtitle || '',
                size: opts.size || 'sm',
                className: opts.className || '',
                body: body,
                footer: [cancelBtn, confirmBtn],
                initialFocus: input || (opts.danger ? cancelBtn : confirmBtn),
                onClose: function () {
                    if (!settled) {
                        settled = true;
                        resolve(null);
                    }
                }
            });
            if (input) {
                input.addEventListener('keydown', function (event) {
                    if (event.key === 'Enter' && !event.isComposing) {
                        event.preventDefault();
                        handleConfirm();
                    }
                });
            }
        });
    }

    /* ------------------------------ 状态与反馈组件 ------------------------------ */

    function skeletonBlock(height, width, extraClass) {
        return el('div', { class: 'sc-skel ' + (extraClass || ''), style: { height: (height || 12) + 'px', width: width || '100%' } });
    }

    function skeletonTable(rows, cols) {
        var count = rows || 5;
        var colCount = cols || 5;
        var wrap = el('div', { class: 'sc-table-skeleton', 'aria-hidden': 'true' });
        for (var r = 0; r < count; r++) {
            var row = el('div', { class: 'sc-table-skeleton-row' });
            for (var c = 0; c < colCount; c++) {
                var widths = ['34%', '70%', '52%', '64%', '44%'];
                row.appendChild(skeletonBlock(11, widths[(r + c) % widths.length]));
            }
            wrap.appendChild(row);
        }
        return wrap;
    }

    function emptyState(opts) {
        opts = opts || {};
        var wrap = el('div', { class: 'sc-state' });
        wrap.appendChild(el('span', { class: 'sc-state-glyph' }, icon(opts.icon || 'info', 26)));
        wrap.appendChild(el('h3', { class: 'sc-state-title', text: opts.title || '暂无内容' }));
        if (opts.message) wrap.appendChild(el('p', { class: 'sc-state-text', text: opts.message }));
        if (opts.action) wrap.appendChild(el('div', { class: 'sc-state-actions' }, opts.action));
        return wrap;
    }

    function errorState(message, onRetry, extraAction) {
        var wrap = el('div', { class: 'sc-state sc-state-error' });
        wrap.appendChild(el('span', { class: 'sc-state-glyph' }, icon('alert', 26)));
        wrap.appendChild(el('h3', { class: 'sc-state-title', text: '暂时无法加载' }));
        wrap.appendChild(el('p', { class: 'sc-state-text', text: message || '请求失败，请稍后重试。' }));
        var actions = [];
        if (onRetry) actions.push(button({ label: '重试', icon: 'refresh', variant: 'primary', onClick: onRetry }));
        if (extraAction) actions.push(extraAction);
        if (actions.length) wrap.appendChild(el('div', { class: 'sc-state-actions' }, actions));
        return wrap;
    }

    function pageHeader(opts) {
        opts = opts || {};
        var head = el('header', { class: 'sc-page-head' });
        var heading = el('div', { class: 'sc-page-heading' });
        if (opts.eyebrow) heading.appendChild(el('p', { class: 'sc-eyebrow', text: opts.eyebrow }));
        heading.appendChild(el('h1', { class: 'sc-page-title', text: opts.title || '' }));
        if (opts.subtitle) heading.appendChild(el('p', { class: 'sc-page-subtitle', text: opts.subtitle }));
        head.appendChild(heading);
        if (opts.actions) head.appendChild(el('div', { class: 'sc-page-actions' }, opts.actions));
        return head;
    }

    function pagination(opts) {
        opts = opts || {};
        var page = Math.max(1, Number(opts.page) || 1);
        var pageSize = Number(opts.pageSize) || 20;
        var total = Math.max(0, Number(opts.total) || 0);
        var pages = Math.max(1, Math.ceil(total / pageSize));
        if (page > pages) page = pages;
        var start = total === 0 ? 0 : (page - 1) * pageSize + 1;
        var end = Math.min(total, page * pageSize);
        var wrap = el('div', { class: 'sc-pager', role: 'navigation', 'aria-label': '分页' });
        var info = el('p', { class: 'sc-pager-info' },
            el('span', { text: '第 ' + formatCount(start) + '–' + formatCount(end) + ' 条，共 ' + formatCount(total) + ' 条' }),
            el('span', { class: 'sc-pager-dot', text: '·' }));
        var pageText = el('p', { class: 'sc-pager-page', text: '第 ' + page + ' / ' + pages + ' 页' });
        var left = el('div', { class: 'sc-pager-left' }, info, pageText);
        var right = el('div', { class: 'sc-pager-right' });
        if (opts.pageSizes && opts.pageSizes.length) {
            var select = el('select', { class: 'sc-select sc-select-sm', 'aria-label': '每页条数' });
            for (var i = 0; i < opts.pageSizes.length; i++) {
                var size = opts.pageSizes[i];
                select.appendChild(el('option', { value: String(size), text: String(size) + ' 条 / 页' }));
            }
            select.value = String(pageSize);
            select.addEventListener('change', function () {
                if (opts.onPageSize) opts.onPageSize(Number(select.value));
            });
            right.appendChild(select);
        }
        var prev = iconButton({ icon: 'chevron-left', label: '上一页', onClick: function () { if (page > 1 && opts.onPage) opts.onPage(page - 1); }, disabled: page <= 1 });
        var next = iconButton({ icon: 'chevron-right', label: '下一页', onClick: function () { if (page < pages && opts.onPage) opts.onPage(page + 1); }, disabled: page >= pages });
        right.appendChild(el('div', { class: 'sc-pager-buttons' }, prev, next));
        wrap.appendChild(left);
        wrap.appendChild(right);
        return wrap;
    }

    function accountMonogram(username) {
        var name = String(username || '?');
        var letters = name.replace(/[^a-zA-Z0-9_\u4e00-\u9fa5]/g, '').slice(0, 2).toUpperCase();
        if (!letters) letters = '?';
        var hash = 0;
        for (var i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
        return el('span', { class: 'sc-monogram sc-monogram-' + (hash % 6), 'aria-hidden': 'true', text: letters });
    }

    function bindEnterSubmit(container, handler) {
        container.addEventListener('keydown', function (event) {
            if (event.key !== 'Enter' || event.isComposing) return;
            var target = event.target;
            if (!target || target.tagName === 'TEXTAREA' || target.tagName === 'BUTTON') return;
            if (target.tagName === 'INPUT' || target.tagName === 'SELECT') {
                event.preventDefault();
                handler();
            }
        });
    }

    SSHC.ApiError = ApiError;
    SSHC.api = api;
    SSHC.el = el;
    SSHC.icon = icon;
    SSHC.clear = clear;
    SSHC.replace = replace;
    SSHC.appendChildren = appendChildren;
    SSHC.setHidden = setHidden;
    SSHC.uid = uid;
    SSHC.debounce = debounce;
    SSHC.formatEpoch = formatEpoch;
    SSHC.formatCount = formatCount;
    SSHC.basename = basename;
    SSHC.truncateText = truncateText;
    SSHC.errorMessage = errorMessage;
    SSHC.copyText = copyText;
    SSHC.bindHosts = bindHosts;
    SSHC.toast = toast;
    SSHC.button = button;
    SSHC.iconButton = iconButton;
    SSHC.setButtonBusy = setButtonBusy;
    SSHC.badge = badge;
    SSHC.notice = notice;
    SSHC.formErrorBox = formErrorBox;
    SSHC.showFormError = showFormError;
    SSHC.openModal = openModal;
    SSHC.confirmAction = confirmAction;
    SSHC.skeletonBlock = skeletonBlock;
    SSHC.skeletonTable = skeletonTable;
    SSHC.emptyState = emptyState;
    SSHC.errorState = errorState;
    SSHC.pageHeader = pageHeader;
    SSHC.pagination = pagination;
    SSHC.accountMonogram = accountMonogram;
    SSHC.bindEnterSubmit = bindEnterSubmit;
    SSHC.modalStack = modalStack;
})();
