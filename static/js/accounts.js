/*!
 * SSH 管理中心 · 账号管理
 */
(function () {
    'use strict';

    var SSHC = window.SSHC;
    if (!SSHC) return;

    var USERNAME_RE = /^[a-z_][a-z0-9_-]{0,31}$/;
    var FILTER_OPTIONS = [
        { key: 'all', label: '全部账号' },
        { key: 'ssh', label: '可登录 Shell' },
        { key: 'disabled', label: '已禁用 Shell' },
        { key: 'locked', label: '密码已锁定' },
        { key: 'nopassword', label: '未设置密码' },
        { key: 'nokey', label: '无公钥' }
    ];
    var PASSWORD_LABELS = {
        set: { label: '已设置', tone: 'success' },
        locked: { label: '已锁定', tone: 'warning' },
        unset: { label: '未设置', tone: 'neutral' },
        empty: { label: '空密码', tone: 'danger' },
        unknown: { label: '未知', tone: 'neutral' }
    };

    var state = {
        root: null, ctx: null, mounted: false, seq: 0,
        search: '', filter: 'all', page: 1, pageSize: 20,
        data: null, loading: false, listError: null,
        listSeq: 0,
        drawer: null,
        shellOptions: null,
        shellOptionsPromise: null,
        createOpening: false,
        els: {}
    };

    function safeArray(value) {
        return Array.isArray(value) ? value : [];
    }

    function fallbackShellOptions() {
        var login = ['/bin/bash', '/bin/sh'];
        var nologin = ['/usr/sbin/nologin', '/sbin/nologin', '/bin/false'];
        return { login: login, nologin: nologin, all: login.concat(nologin) };
    }

    function normalizeShellOptions(raw) {
        if (!raw || typeof raw !== 'object') return fallbackShellOptions();
        var login = safeArray(raw.login).filter(function (x) { return typeof x === 'string' && x; });
        var nologin = safeArray(raw.nologin).filter(function (x) { return typeof x === 'string' && x; });
        var all = safeArray(raw.all).filter(function (x) { return typeof x === 'string' && x; });
        if (!all.length) all = login.concat(nologin);
        if (!login.length) login = all.filter(function (x) { return nologin.indexOf(x) < 0; });
        if (!login.length) return fallbackShellOptions();
        return { login: login, nologin: nologin, all: all };
    }

    function fieldWrap(labelText, control, hint, required, forId) {
        var field = SSHC.el('div', { class: 'sc-field' });
        var label = SSHC.el('label', { class: 'sc-label', for: forId || null });
        label.appendChild(SSHC.el('span', { text: labelText }));
        if (required) label.appendChild(SSHC.el('span', { class: 'sc-required', text: '*', 'aria-hidden': 'true' }));
        field.appendChild(label);
        field.appendChild(control);
        if (hint) field.appendChild(SSHC.el('p', { class: 'sc-hint', text: hint }));
        return field;
    }

    function bulletList(lines) {
        var ul = SSHC.el('ul', { class: 'sc-note-list' });
        safeArray(lines).forEach(function (line) { ul.appendChild(SSHC.el('li', { text: line })); });
        return ul;
    }

    function passwordInput(id, placeholder, autocomplete) {
        var wrap = SSHC.el('div', { class: 'sc-input-affix' });
        var input = SSHC.el('input', {
            type: 'password', class: 'sc-input', id: id, placeholder: placeholder || '',
            autocomplete: autocomplete || 'new-password', autocapitalize: 'off', spellcheck: false
        });
        var toggle = SSHC.iconButton({
            icon: 'eye', label: '显示密码', size: 15, className: 'sc-affix-btn',
            onClick: function () {
                var visible = input.type === 'text';
                input.type = visible ? 'password' : 'text';
                toggle.setAttribute('aria-label', visible ? '显示密码' : '隐藏密码');
                var glyph = toggle.querySelector('.sc-icon-btn-glyph');
                if (glyph) SSHC.replace(glyph, SSHC.icon(visible ? 'eye' : 'eye-off', 15));
                input.focus();
            }
        });
        wrap.appendChild(input);
        wrap.appendChild(toggle);
        return { wrap: wrap, input: input, toggle: toggle };
    }

    function passwordStrength(password, username) {
        var pwd = String(password || '');
        if (!pwd) return { score: 0, label: '至少 12 个字符', tone: 'weak' };
        if (pwd.length < 12) return { score: 0, label: '不足 12 个字符', tone: 'weak' };
        var classes = 0;
        if (/[a-z]/.test(pwd)) classes += 1;
        if (/[A-Z]/.test(pwd)) classes += 1;
        if (/[0-9]/.test(pwd)) classes += 1;
        if (/[^A-Za-z0-9]/.test(pwd)) classes += 1;
        var score = 1;
        if (pwd.length >= 14) score += 1;
        if (classes >= 2) score += 1;
        if (classes >= 3 || pwd.length >= 18) score += 1;
        if (pwd.length > 32) score += 1;
        if (score > 4) score = 4;
        var label = score <= 1 ? '较弱' : (score === 2 ? '一般' : (score === 3 ? '良好' : '很强'));
        if (username && pwd.toLowerCase() === String(username).toLowerCase()) return { score: 0, label: '不能与用户名相同', tone: 'weak' };
        return { score: score, label: label, tone: score <= 1 ? 'weak' : (score === 2 ? 'fair' : (score === 3 ? 'good' : 'strong')) };
    }

    function buildStrengthMeter(username) {
        var wrap = SSHC.el('div', { class: 'sc-strength' });
        var bars = SSHC.el('span', { class: 'sc-strength-bars', 'aria-hidden': 'true' });
        var segments = [];
        for (var i = 0; i < 4; i++) {
            var seg = SSHC.el('span', { class: 'sc-strength-seg' });
            segments.push(seg);
            bars.appendChild(seg);
        }
        var label = SSHC.el('span', { class: 'sc-strength-label', text: '至少 12 个字符' });
        wrap.appendChild(bars);
        wrap.appendChild(label);
        function update(password) {
            var info = passwordStrength(password, username);
            wrap.className = 'sc-strength sc-strength-' + info.tone;
            for (var j = 0; j < segments.length; j++) segments[j].classList.toggle('is-on', j < info.score);
            label.textContent = password ? ('密码强度：' + info.label) : '至少 12 个字符';
        }
        return { node: wrap, update: update };
    }

    function validatePasswordValue(password, confirm, username) {
        if (!password) return '请输入密码。';
        if (password.length < 12) return '密码至少需要 12 个字符。';
        if (password.length > 128) return '密码不能超过 128 个字符。';
        if (password.indexOf('\n') >= 0 || password.indexOf('\r') >= 0) return '密码不能包含换行。';
        if (password.toLowerCase() === String(username || '').toLowerCase()) return '密码不能与用户名相同。';
        if (password !== confirm) return '两次输入的密码不一致。';
        return '';
    }

    function formatBytes(size) {
        var n = Number(size);
        if (!n || n < 0) return '';
        if (n < 1024) return n + ' B';
        if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
        return (n / 1024 / 1024).toFixed(1) + ' MB';
    }

    /* ------------------------------ 列表 ------------------------------ */

    function updateSearchClear() {
        if (!state.els.clearBtn || !state.els.searchInput) return;
        SSHC.setHidden(state.els.clearBtn, !state.els.searchInput.value);
    }

    function updateToolbarState() {
        var els = state.els;
        if (!els) return;
        if (els.countNode) {
            if (state.loading) els.countNode.textContent = '';
            else if (state.listError) els.countNode.textContent = '';
            else if (state.data) els.countNode.textContent = '共 ' + SSHC.formatCount(state.data.total || 0) + ' 个账号';
            else els.countNode.textContent = '';
        }
        if (els.refreshBtn) SSHC.setButtonBusy(els.refreshBtn, state.loading);
    }

    function showListSkeleton() {
        if (!state.els.listArea) return;
        SSHC.replace(state.els.listArea, SSHC.skeletonTable(5, 5));
        if (state.els.pagerArea) SSHC.clear(state.els.pagerArea);
    }

    function renderListError() {
        if (!state.els.listArea) return;
        SSHC.replace(state.els.listArea, SSHC.errorState(state.listError || '加载失败', function () { loadList({}); }));
        if (state.els.pagerArea) SSHC.clear(state.els.pagerArea);
    }

    function passwordBadgeHtml(stateKey) {
        var info = PASSWORD_LABELS[stateKey] || PASSWORD_LABELS.unknown;
        return SSHC.badge(info.label, info.tone);
    }

    function buildAccountRow(account) {
        var tr = SSHC.el('tr');

        var nameCell = SSHC.el('td');
        var cell = SSHC.el('div', { class: 'sc-account-cell' });
        cell.appendChild(SSHC.accountMonogram(account.username));
        var copy = SSHC.el('div', { class: 'sc-account-copy' });
        var nameRow = SSHC.el('div', { class: 'sc-account-name' });
        nameRow.appendChild(SSHC.el('span', { text: account.username }));
        if (account.is_root) nameRow.appendChild(SSHC.badge('Root', 'brand'));
        copy.appendChild(nameRow);
        var subText = account.gecos || ('家目录 ' + (account.home || '—'));
        copy.appendChild(SSHC.el('div', { class: 'sc-account-sub', text: subText, title: account.home || '' }));
        cell.appendChild(copy);
        nameCell.appendChild(cell);
        tr.appendChild(nameCell);

        tr.appendChild(SSHC.el('td', {}, SSHC.el('span', { class: 'sc-mono sc-num', text: String(account.uid) })));

        var shellCell = SSHC.el('td');
        var shellBox = SSHC.el('div', { class: 'sc-shell-cell' });
        var shellTone = account.ssh_shell ? 'success' : 'neutral';
        shellBox.appendChild(SSHC.badge(account.ssh_shell ? '可登录' : '已禁用', shellTone, account.ssh_shell ? 'terminal' : 'lock'));
        shellBox.appendChild(SSHC.el('span', { class: 'sc-shell-path', text: account.shell || '—', title: account.shell || '' }));
        shellCell.appendChild(shellBox);
        tr.appendChild(shellCell);

        tr.appendChild(SSHC.el('td', {}, passwordBadgeHtml(account.password_state)));

        var keyCell = SSHC.el('td');
        var keyCount = SSHC.el('span', { class: 'sc-key-count' + ((account.key_count || 0) === 0 ? ' is-zero' : '') },
            SSHC.icon('key', 14),
            SSHC.el('span', { text: (account.key_count || 0) === 0 ? '无公钥' : (SSHC.formatCount(account.key_count) + ' 把') }));
        keyCell.appendChild(keyCount);
        tr.appendChild(keyCell);

        var actionCell = SSHC.el('td', { class: 'sc-cell-actions' });
        var manageBtn = SSHC.button({
            label: '管理', icon: 'chevron-right', variant: 'secondary', size: 'sm', className: 'sc-row-manage',
            onClick: function () { openAccountDrawer(account.username, manageBtn); }
        });
        actionCell.appendChild(manageBtn);
        tr.appendChild(actionCell);
        return tr;
    }

    function renderList() {
        if (!state.mounted || !state.els.listArea) return;
        var area = state.els.listArea;
        var pagerArea = state.els.pagerArea;
        SSHC.clear(area);
        SSHC.clear(pagerArea);

        if (state.loading) {
            SSHC.replace(area, SSHC.skeletonTable(5, 5));
            updateToolbarState();
            return;
        }
        if (state.listError) {
            renderListError();
            updateToolbarState();
            return;
        }
        var data = state.data || {};
        var items = data.items || [];
        if (!items.length) {
            var filtered = !!(state.search || state.filter !== 'all');
            if (filtered) {
                SSHC.replace(area, SSHC.emptyState({
                    icon: 'search',
                    title: '没有符合条件的账号',
                    message: '换一个关键字或筛选条件，查看全部账号。',
                    action: SSHC.button({
                        label: '清除筛选', icon: 'rotate-ccw', variant: 'secondary', size: 'sm',
                        onClick: clearFilters
                    })
                }));
            } else {
                SSHC.replace(area, SSHC.emptyState({
                    icon: 'users',
                    title: '本机没有可显示的账号',
                    message: '本机 /etc/passwd 中没有本地账号。',
                    action: SSHC.button({
                        label: '新建账号', icon: 'user-plus', variant: 'primary', size: 'sm',
                        onClick: function () { openCreateModal(); }
                    })
                }));
            }
            updateToolbarState();
            return;
        }

        var wrap = SSHC.el('div', { class: 'sc-table-wrap sc-table-wrap-flush' });
        var table = SSHC.el('table', { class: 'sc-table sc-table-accounts' });
        table.appendChild(SSHC.el('thead', {}, SSHC.el('tr', {},
            SSHC.el('th', { text: '账号' }),
            SSHC.el('th', { text: 'UID' }),
            SSHC.el('th', { text: '登录 Shell' }),
            SSHC.el('th', { text: '密码' }),
            SSHC.el('th', { text: '公钥' }),
            SSHC.el('th', { class: 'sc-cell-actions', text: '操作' })
        )));
        var tbody = SSHC.el('tbody');
        items.forEach(function (account) { tbody.appendChild(buildAccountRow(account)); });
        table.appendChild(tbody);
        wrap.appendChild(table);
        area.appendChild(wrap);

        var pager = SSHC.pagination({
            page: data.page || state.page,
            pageSize: data.page_size || state.pageSize,
            total: data.total || 0,
            pageSizes: [20, 50, 100],
            onPage: function (next) {
                if (state.loading) return;
                state.page = next;
                loadList({});
            },
            onPageSize: function (nextSize) {
                if (state.loading) return;
                state.pageSize = nextSize;
                state.page = 1;
                loadList({});
            }
        });
        pagerArea.appendChild(pager);
        updateToolbarState();
    }

    function loadList(opts) {
        opts = opts || {};
        var seq = ++state.listSeq;
        state.loading = true;
        state.listError = null;
        if (!opts.silent) {
            state.data = null;
            showListSkeleton();
        }
        updateToolbarState();
        var params = { filter: state.filter, page: state.page, page_size: state.pageSize };
        if (state.search) params.search = state.search;
        SSHC.api('accounts.list', params).then(function (data) {
            if (seq !== state.listSeq || !state.mounted) return;
            data = data || {};
            var total = Number(data.total) || 0;
            var pageSize = Number(data.page_size) || state.pageSize;
            var pages = Math.max(1, Math.ceil(total / pageSize));
            if ((Number(data.page) || state.page) > pages && state.page > pages) {
                state.page = pages;
                state.loading = false;
                loadList({});
                return;
            }
            state.data = data;
            state.loading = false;
            state.listError = null;
            state.page = Number(data.page) || state.page;
            renderList();
        }).catch(function (err) {
            if (seq !== state.listSeq || !state.mounted) return;
            state.loading = false;
            if (opts.silent && state.data) {
                updateToolbarState();
                SSHC.toast('刷新账号列表失败：' + SSHC.errorMessage(err), 'error');
            } else {
                state.data = null;
                state.listError = SSHC.errorMessage(err);
                state.listErrorShort = true;
                SSHC.replace(state.els.listArea, SSHC.errorState(state.listError, function () { loadList({}); }));
                if (state.els.pagerArea) SSHC.clear(state.els.pagerArea);
                updateToolbarState();
            }
        });
    }

    function applySearchDebounced() {
        if (!state.mounted) return;
        var value = state.els.searchInput ? state.els.searchInput.value.trim() : '';
        if (value === state.search) return;
        state.search = value;
        state.page = 1;
        loadList({});
    }
    var onSearchInputDebounced = SSHC.debounce(applySearchDebounced, 300);

    function clearFilters() {
        state.search = '';
        state.filter = 'all';
        state.page = 1;
        if (state.els.searchInput) state.els.searchInput.value = '';
        if (state.els.filterSelect) state.els.filterSelect.value = 'all';
        updateSearchClear();
        loadList({});
    }

    function refreshListSilent() {
        if (!state.mounted) return;
        loadList({ silent: true });
    }

    function afterMutation(message) {
        if (message) SSHC.toast(message, 'success');
        refreshListSilent();
        if (state.drawer) loadDrawerData(state.drawer, false);
    }

    function apiWithPartialRefresh(op, params) {
        return SSHC.api(op, params).catch(function (err) {
            if (err && err.code === 'PARTIAL') {
                refreshListSilent();
                if (state.drawer) loadDrawerData(state.drawer, false);
            }
            throw err;
        });
    }

    /* ------------------------------ Shell 选项 ------------------------------ */

    function fetchShellOptions() {
        if (state.shellOptions) return Promise.resolve(state.shellOptions);
        if (state.shellOptionsPromise) return state.shellOptionsPromise;
        var candidates = ['root'];
        var items = state.data && state.data.items ? state.data.items : [];
        for (var i = 0; i < items.length && candidates.length < 2; i++) {
            if (candidates.indexOf(items[i].username) < 0) candidates.push(items[i].username);
        }
        var chain = Promise.reject(new Error('no candidate'));
        candidates.forEach(function (username) {
            chain = chain.catch(function () {
                return SSHC.api('accounts.detail', { username: username }).then(function (data) {
                    var opts = normalizeShellOptions(data && data.shell_options);
                    state.shellOptions = opts;
                    return opts;
                });
            });
        });
        state.shellOptionsPromise = chain.catch(function () {
            return fallbackShellOptions();
        }).then(function (opts) {
            state.shellOptionsPromise = null;
            return opts;
        });
        return state.shellOptionsPromise;
    }

    function shellSelectOptions(select, options, groups) {
        SSHC.clear(select);
        groups.forEach(function (group) {
            var items = safeArray(options[group.key]);
            if (!items.length) return;
            var og = SSHC.el('optgroup', { label: group.label });
            items.forEach(function (value) {
                og.appendChild(SSHC.el('option', { value: value, text: value }));
            });
            select.appendChild(og);
        });
    }

    /* ------------------------------ 一次性密码 / 结果弹层 ------------------------------ */

    function showSecretModal(opts) {
        opts = opts || {};
        var body = [];
        var lead = SSHC.el('div', { class: 'sc-confirm-lead' });
        lead.appendChild(SSHC.el('span', { class: 'sc-confirm-glyph sc-tone-success' }, SSHC.icon('check', 20)));
        lead.appendChild(SSHC.el('p', { class: 'sc-confirm-msg', text: opts.message || '操作已完成。' }));
        body.push(lead);
        var stack = SSHC.el('div', { class: 'sc-form-stack', style: { marginTop: '14px' } });
        var copyBtn = null;
        if (opts.secret) {
            stack.appendChild(SSHC.notice('warning', '只显示这一次', '关闭后无法再次查看，请立即保存。'));
            var box = SSHC.el('div', { class: 'sc-secret-box' });
            box.appendChild(SSHC.el('span', { class: 'sc-secret-value', text: opts.secret }));
            copyBtn = SSHC.button({
                label: '复制密码', icon: 'copy', variant: 'secondary', size: 'sm',
                onClick: function () {
                    SSHC.copyText(opts.secret).then(function () { SSHC.toast('已复制密码', 'success'); })
                        .catch(function () { SSHC.toast('复制失败，请手动选择密码复制。', 'error'); });
                }
            });
            box.appendChild(copyBtn);
            stack.appendChild(box);
        }
        if (opts.note) {
            var note = SSHC.el('div', { class: 'sc-form-note' });
            SSHC.appendChildren(note, opts.note);
            stack.appendChild(note);
        }
        if (opts.warnings && opts.warnings.length) {
            stack.appendChild(SSHC.notice('warning', '请留意', opts.warnings.join('；')));
        }
        body.push(stack);
        var closeBtn = SSHC.button({
            label: opts.closeLabel || '我已保存，关闭', variant: 'primary',
            onClick: function () { ctrl.close(true); }
        });
        var ctrl = SSHC.openModal({
            title: opts.title || '操作完成',
            subtitle: opts.subtitle || '',
            size: 'sm',
            body: body,
            footer: [closeBtn],
            dismissible: false,
            initialFocus: copyBtn || closeBtn,
            onClose: function () {
                if (typeof opts.onClose === 'function') opts.onClose();
            }
        });
        return ctrl;
    }

    /* ------------------------------ 新建账号 ------------------------------ */

    function openCreateModal() {
        if (state.createOpening) return;
        var createBtn = state.els.createBtn;
        state.createOpening = true;
        if (createBtn) SSHC.setButtonBusy(createBtn, true, '准备中');
        fetchShellOptions().then(function (shellOptions) {
            state.createOpening = false;
            if (createBtn) SSHC.setButtonBusy(createBtn, false);
            if (!state.mounted) return;
            showCreateModal(shellOptions);
        }).catch(function (err) {
            state.createOpening = false;
            if (createBtn) SSHC.setButtonBusy(createBtn, false);
            SSHC.toast(SSHC.errorMessage(err), 'error');
        });
    }

    function showCreateModal(shellOptions) {
        var form = SSHC.el('div', { class: 'sc-form-stack' });
        var usernameId = SSHC.uid('sc-username');
        var usernameInput = SSHC.el('input', {
            type: 'text', class: 'sc-input', id: usernameId, placeholder: '例如 alice 或 deploy',
            autocomplete: 'off', autocapitalize: 'off', spellcheck: false, maxLength: 32
        });
        form.appendChild(fieldWrap('用户名', usernameInput, '小写字母、数字、_、-，最多 32 位。', true, usernameId));

        var shellId = SSHC.uid('sc-shell');
        var shellSelect = SSHC.el('select', { class: 'sc-select', id: shellId });
        shellSelectOptions(shellSelect, shellOptions, [
            { key: 'login', label: '登录 Shell' },
            { key: 'nologin', label: '禁用登录（nologin）' }
        ]);
        shellSelect.value = shellOptions.login.indexOf('/bin/bash') >= 0 ? '/bin/bash' : shellOptions.login[0];
        form.appendChild(fieldWrap('登录 Shell', shellSelect, null, true, shellId));

        var modeName = SSHC.uid('sc-password-mode');
        var choices = SSHC.el('div', { class: 'sc-choices', role: 'radiogroup', 'aria-label': '初始凭据方式' });
        var radioModes = ['generate', 'custom', 'none'];
        var radioLabels = {
            generate: { title: '生成强密码', desc: '随机 20 位，只显示一次' },
            custom: { title: '自定义密码', desc: '至少 12 个字符' },
            none: { title: '仅 SSH 公钥', desc: '不设置密码' }
        };
        var radios = {};
        radioModes.forEach(function (mode) {
            var input = SSHC.el('input', { type: 'radio', name: modeName, value: mode });
            if (mode === 'generate') input.checked = true;
            radios[mode] = input;
            var label = SSHC.el('label', { class: 'sc-choice' });
            label.appendChild(input);
            var body = SSHC.el('span', { class: 'sc-choice-body' });
            body.appendChild(SSHC.el('span', { class: 'sc-choice-title', text: radioLabels[mode].title }));
            body.appendChild(SSHC.el('span', { class: 'sc-choice-desc', text: radioLabels[mode].desc }));
            label.appendChild(body);
            choices.appendChild(label);
        });
        var credField = SSHC.el('div', { class: 'sc-field' });
        credField.appendChild(SSHC.el('span', { class: 'sc-label', text: '初始凭据' }));
        credField.appendChild(choices);
        form.appendChild(credField);

        var customFields = SSHC.el('div', { class: 'sc-form-stack' });
        customFields.hidden = true;
        var pwdId = SSHC.uid('sc-new-password');
        var pwdInput = passwordInput(pwdId, '至少 12 个字符', 'new-password');
        var confirmId = SSHC.uid('sc-new-password-confirm');
        var confirmInput = passwordInput(confirmId, '再次输入密码', 'new-password');
        var strength = buildStrengthMeter('');
        pwdInput.input.addEventListener('input', function () {
            strength.update(pwdInput.input.value);
        });
        customFields.appendChild(fieldWrap('密码', pwdInput.wrap, null, true, pwdId));
        customFields.appendChild(strength.node);
        customFields.appendChild(fieldWrap('确认密码', confirmInput.wrap, null, true, confirmId));
        form.appendChild(customFields);

        var forceWrap = SSHC.el('label', { class: 'sc-check' });
        var forceCheck = SSHC.el('input', { type: 'checkbox' });
        forceWrap.appendChild(forceCheck);
        forceWrap.appendChild(SSHC.el('span', {}, SSHC.el('strong', { text: '下次登录时要求修改密码' })));
        form.appendChild(forceWrap);

        var keyId = SSHC.uid('sc-new-key');
        var keyInput = SSHC.el('textarea', {
            class: 'sc-textarea sc-mono', id: keyId, rows: 3, spellcheck: false, autocomplete: 'off',
            placeholder: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5... 我的笔记本'
        });
        keyInput.value = '';
        var keyField = fieldWrap('SSH 公钥（可选）', keyInput, '单行 OpenSSH 公钥；不支持 options、证书或私钥。', false, keyId);
        form.appendChild(keyField);
        var keyLabelNode = keyField.querySelector('.sc-label span');

        var errorBox = SSHC.formErrorBox();
        form.appendChild(errorBox);

        function currentMode() {
            for (var i = 0; i < radioModes.length; i++) {
                if (radios[radioModes[i]].checked) return radioModes[i];
            }
            return 'generate';
        }

        function syncModes() {
            var mode = currentMode();
            customFields.hidden = mode !== 'custom';
            forceWrap.hidden = mode === 'none';
            var keyOptional = mode !== 'none';
            keyLabelNode.textContent = keyOptional ? 'SSH 公钥（可选）' : 'SSH 公钥（必填，仅公钥登录）';
            if (mode === 'none') {
                keyField.classList.add('sc-field-emphasis');
            } else {
                keyField.classList.remove('sc-field-emphasis');
            }
        }
        radioModes.forEach(function (mode) {
            radios[mode].addEventListener('change', syncModes);
        });
        syncModes();

        var cancelBtn = SSHC.button({ label: '取消', variant: 'secondary', onClick: function () { if (!ctrl.busy) ctrl.close(false); } });
        var submitBtn = SSHC.button({ label: '创建账号', icon: 'user-plus', variant: 'primary', onClick: submit });
        var submitting = false;

        function fail(message, focusNode) {
            SSHC.showFormError(errorBox, message);
            if (focusNode) { try { focusNode.focus(); } catch (e) { /* noop */ } }
            if (errorBox.scrollIntoView) { try { errorBox.scrollIntoView({ block: 'nearest' }); } catch (e1) { /* noop */ } }
        }

        function submit() {
            if (submitting) return;
            var username = usernameInput.value.trim();
            var mode = currentMode();
            var shell = shellSelect.value;
            var password = pwdInput.input.value;
            var confirm = confirmInput.input.value;
            var publicKey = keyInput.value.trim();
            if (!username) { fail('请输入用户名。', usernameInput); return; }
            if (!USERNAME_RE.test(username)) { fail('用户名需以小写字母或下划线开头，只能包含小写字母、数字、_ 和 -，最长 32 位。', usernameInput); return; }
            if (!shell) { fail('请选择登录 Shell。', shellSelect); return; }
            if (mode === 'custom') {
                var pwdError = validatePasswordValue(password, confirm, username);
                if (pwdError) { fail(pwdError, password.length < 12 ? pwdInput.input : confirmInput.input); return; }
            }
            if (mode === 'none' && !publicKey) {
                fail('仅公钥登录时需要填写一个 SSH 公钥；也可以改用生成密码或自定义密码。', keyInput);
                return;
            }
            if (publicKey && /[\r\n]/.test(publicKey)) {
                fail('一次只能添加一个公钥，请移除多余的换行或改为逐个添加。', keyInput);
                return;
            }
            var params = {
                username: username,
                shell: shell,
                password_mode: mode,
                force_change: mode === 'none' ? false : !!forceCheck.checked
            };
            if (mode === 'custom') params.password = password;
            if (publicKey) params.public_key = publicKey;
            SSHC.showFormError(errorBox, '');
            submitting = true;
            SSHC.setButtonBusy(submitBtn, true, '创建中…');
            cancelBtn.disabled = true;
            ctrl.setBusy(true);
            SSHC.api('accounts.create', params).then(function (res) {
                submitting = false;
                ctrl.setBusy(false);
                ctrl.close(true);
                refreshListSilent();
                showCreateResult(res || {}, username);
            }).catch(function (err) {
                submitting = false;
                ctrl.setBusy(false);
                SSHC.setButtonBusy(submitBtn, false);
                cancelBtn.disabled = false;
                if (err && err.code === 'PARTIAL') refreshListSilent();
                fail(SSHC.errorMessage(err));
            });
        }

        SSHC.bindEnterSubmit(form, submit);
        var ctrl = SSHC.openModal({
            title: '新建 SSH 账号',

            size: 'lg',
            body: form,
            footer: [cancelBtn, submitBtn],
            initialFocus: usernameInput
        });
        usernameInput.addEventListener('input', function () { SSHC.showFormError(errorBox, ''); });
        setTimeout(function () {
            if (ctrl && !ctrl.closed) {
                try { usernameInput.focus({ preventScroll: true }); } catch (e) { /* noop */ }
            }
        }, 80);
    }

    function showCreateResult(res, fallbackUsername) {
        var account = res.account || {};
        var username = account.username || fallbackUsername;
        var pwd = res.generated_password || '';
        var methodBits = [];
        if (pwd) methodBits.push('已生成初始密码');
        else if (account.password_state === 'set') methodBits.push('已设置自定义密码');
        else methodBits.push('未设置密码');
        if (res.key_added) methodBits.push('已添加 SSH 公钥');
        var note = SSHC.el('div');
        note.appendChild(SSHC.el('p', {}, SSHC.el('strong', { text: '账号：' }), SSHC.el('span', { class: 'sc-mono', text: username })));
        note.appendChild(SSHC.el('p', {}, SSHC.el('strong', { text: '登录 Shell：' }), SSHC.el('span', { class: 'sc-mono', text: account.shell || '' })));
        note.appendChild(SSHC.el('p', {}, SSHC.el('strong', { text: '登录方式：' }), SSHC.el('span', { text: methodBits.join('，') })));

        showSecretModal({
            title: pwd ? '账号已创建 · 请保存初始密码' : '账号已创建',

            message: '账号 ' + username + ' 已创建。',
            secret: pwd,
            note: note,
            warnings: Array.isArray(res.warnings) ? res.warnings : [],
            closeLabel: '我已保存，关闭',
            onClose: function () {
                if (state.mounted && state.els.createBtn && !state.els.createBtn.disabled) {
                    try { state.els.createBtn.focus({ preventScroll: true }); } catch (e) { /* noop */ }
                }
            }
        });
    }

    /* ------------------------------ 账号抽屉 ------------------------------ */

    function focusDrawerPanel() {
        if (state.drawer && state.drawer.ctrl && !state.drawer.ctrl.closed) {
            try { state.drawer.ctrl.panel.focus({ preventScroll: true }); } catch (e) { /* noop */ }
        }
    }

    function drawerSkeleton() {
        var wrap = SSHC.el('div', { class: 'sc-drawer-loading' });
        wrap.appendChild(SSHC.el('div', { class: 'sc-actions-row' }, SSHC.skeletonBlock(46, '46px'), SSHC.el('div', { style: { flex: '1' } }, SSHC.skeletonBlock(17, '180px'), SSHC.el('div', { style: { height: '8px' } }), SSHC.skeletonBlock(11, '240px'))));
        for (var i = 0; i < 3; i++) {
            wrap.appendChild(SSHC.el('div', { style: { marginTop: '10px', paddingTop: '16px', borderTop: '1px solid #edf2f0' } },
                SSHC.skeletonBlock(13, '140px'), SSHC.el('div', { style: { height: '10px' } }), SSHC.skeletonBlock(11, '92%'),
                SSHC.el('div', { style: { height: '8px' } }), SSHC.skeletonBlock(11, '66%')));
        }
        return wrap;
    }

    function openAccountDrawer(username, trigger) {
        if (state.drawer) {
            var old = state.drawer;
            state.drawer = null;
            try { old.ctrl.close(true); } catch (e) { /* noop */ }
        }
        var drawer = {
            ctrl: null, username: username, usernameLower: username, seq: 0,
            loading: true, fatalError: null, detail: null,
            keys: null, keysError: null, backups: null, backupsError: null
        };
        var ctrl = SSHC.openModal({
            variant: 'drawer', title: '账号详情',
            body: drawerSkeleton(), footer: null,
            onClose: function () {
                if (state.drawer === drawer) state.drawer = null;
            }
        });
        drawer.ctrl = ctrl;
        state.drawer = drawer;
        loadDrawerData(drawer, true);
    }

    function settle(promise) {
        return promise.then(function (data) {
            return { ok: true, data: data };
        }, function (err) {
            return { ok: false, error: err };
        });
    }

    function loadDrawerData(drawer, initial) {
        if (!drawer || state.drawer !== drawer || drawer.ctrl.closed) return;
        var seq = ++drawer.seq;
        if (initial) {
            drawer.loading = true;
            drawer.fatalError = null;
            drawer.ctrl.setTitle('账号详情');
            drawer.ctrl.setBody(drawerSkeleton());
        }
        Promise.all([
            settle(SSHC.api('accounts.detail', { username: drawer.username })),
            settle(SSHC.api('keys.list', { username: drawer.username })),
            settle(SSHC.api('keys.backups', { username: drawer.username }))
        ]).then(function (results) {
            if (state.drawer !== drawer || drawer.ctrl.closed || seq !== drawer.seq) return;
            var detailRes = results[0];
            var keysRes = results[1];
            var backupsRes = results[2];
            drawer.loading = false;
            if (!detailRes.ok) {
                var message = SSHC.errorMessage(detailRes.error);
                if (initial || !drawer.detail) {
                    drawer.fatalError = message;
                    drawer.ctrl.setTitle('账号详情');
                    drawer.ctrl.setBody(SSHC.errorState(message, function () { loadDrawerData(drawer, true); }));
                } else {
                    SSHC.toast('刷新账号信息失败：' + message, 'error');
                }
                return;
            }
            drawer.fatalError = null;
            drawer.detail = detailRes.data || {};
            drawer.keys = keysRes.ok ? (keysRes.data || {}) : null;
            drawer.keysError = keysRes.ok ? null : SSHC.errorMessage(keysRes.error);
            drawer.backups = backupsRes.ok ? (backupsRes.data || {}) : null;
            drawer.backupsError = backupsRes.ok ? null : SSHC.errorMessage(backupsRes.error);
            renderDrawer(drawer);
        });
    }

    function renderDrawer(drawer) {
        if (!drawer || state.drawer !== drawer || drawer.ctrl.closed || !drawer.detail) return;
        var account = drawer.detail.account || {};
        drawer.ctrl.setTitle('账号详情');
        var scrollTop = drawer.ctrl.body.scrollTop;
        drawer.ctrl.setBody(buildDrawerBody(drawer));
        drawer.ctrl.body.scrollTop = scrollTop;
    }

    function buildDrawerBody(drawer) {
        var detail = drawer.detail || {};
        var account = detail.account || {};
        var caps = account.capabilities || {};
        var shellOptions = normalizeShellOptions(detail.shell_options);
        var wrap = SSHC.el('div', { class: 'sc-drawer-content' });

        var hero = SSHC.el('div', { class: 'sc-account-hero' });
        hero.appendChild(SSHC.accountMonogram(account.username));
        var heroCopy = SSHC.el('div', { class: 'sc-account-hero-copy' });
        var nameRow = SSHC.el('div', { class: 'sc-account-hero-name' });
        nameRow.appendChild(SSHC.el('span', { text: account.username || drawer.username }));
        if (account.is_root) nameRow.appendChild(SSHC.badge('Root', 'brand'));
        if (account.uid === 0 && !account.is_root) nameRow.appendChild(SSHC.badge('UID 0', 'warning'));
        nameRow.appendChild(SSHC.badge(account.ssh_shell ? '可登录 Shell' : 'Shell 已禁用', account.ssh_shell ? 'success' : 'neutral'));
        heroCopy.appendChild(nameRow);
        var meta = SSHC.el('div', { class: 'sc-account-hero-meta' });
        meta.appendChild(SSHC.el('span', {}, SSHC.el('span', { text: 'UID ' }), SSHC.el('span', { class: 'sc-mono', text: String(account.uid) })));
        meta.appendChild(SSHC.el('span', {}, SSHC.el('span', { text: '家目录 ' }), SSHC.el('span', { class: 'sc-mono', text: account.home || '—' })));
        if (account.gecos) meta.appendChild(SSHC.el('span', { text: account.gecos }));
        heroCopy.appendChild(meta);
        hero.appendChild(heroCopy);
        wrap.appendChild(hero);

        wrap.appendChild(buildShellSection(account, caps, shellOptions, drawer));
        wrap.appendChild(buildPasswordSection(account, caps, drawer));
        wrap.appendChild(buildKeysSection(account, caps, drawer));
        if (caps.delete === true) {
            wrap.appendChild(buildDangerSection(account));
        }
        return wrap;
    }

    /* ------------------------------ 抽屉：Shell ------------------------------ */

    function saveShell(account, shell, btn) {
        if (!shell) return;
        SSHC.setButtonBusy(btn, true, '保存中…');
        apiWithPartialRefresh('accounts.set_shell', { username: account.username, shell: shell }).then(function () {
            afterMutation('已更新 ' + account.username + ' 的登录 Shell');
        }).catch(function (err) {
            SSHC.setButtonBusy(btn, false);
            SSHC.toast(SSHC.errorMessage(err), 'error');
        });
    }

    function confirmDisableSsh(account, shellOptions) {
        var nologin = shellOptions.nologin && shellOptions.nologin.length ? shellOptions.nologin[0] : '';
        if (!nologin) {
            SSHC.toast('系统未提供可用的 nologin Shell，暂时无法禁用登录。', 'error');
            return;
        }
        SSHC.confirmAction({
            title: '禁用 SSH 登录 · ' + account.username,
            message: '将把登录 Shell 改为 ' + nologin + '。此后该账号的新 SSH 登录会被拒绝，但不会结束已登录会话。',
            confirmLabel: '禁用 SSH 登录',
            danger: true,
            busyLabel: '正在禁用…',
            onConfirm: function () {
                return apiWithPartialRefresh('accounts.set_shell', { username: account.username, shell: nologin }).then(function (res) {
                    afterMutation(null);
                    return res;
                });
            }
        }).then(function (result) {
            if (result) SSHC.toast('已禁用 ' + account.username + ' 的 SSH 登录', 'success');
        });
    }

    function buildShellSection(account, caps, shellOptions, drawer) {
        var section = SSHC.el('section', { class: 'sc-drawer-section' });
        var head = SSHC.el('div', { class: 'sc-section-head' });
        var heading = SSHC.el('div', { class: 'sc-section-heading' });
        heading.appendChild(SSHC.el('div', { class: 'sc-section-title' }, SSHC.icon('terminal', 15), SSHC.el('span', { text: '登录 Shell' })));

        head.appendChild(heading);
        section.appendChild(head);

        var current = SSHC.el('div', { class: 'sc-shell-current' });
        current.appendChild(SSHC.badge(account.ssh_shell ? '可登录 Shell' : 'Shell 已禁用', account.ssh_shell ? 'success' : 'neutral'));
        current.appendChild(SSHC.el('code', { text: account.shell || '—' }));
        section.appendChild(current);

        if (caps.change_shell !== true) {
        section.appendChild(SSHC.el('p', { class: 'sc-hint', style: { marginTop: '10px' }, text: 'Root 的登录 Shell 不能在此修改。' }));
            return section;
        }
        var loginShells = shellOptions.login || [];
        if (!loginShells.length) {
            section.appendChild(SSHC.el('p', { class: 'sc-hint', style: { marginTop: '10px' }, text: '系统中没有可用的登录 Shell（/etc/shells），暂时无法修改。' }));
            return section;
        }

        var targetShell = account.ssh_shell && loginShells.indexOf(account.shell) >= 0 ? account.shell : null;
        if (!targetShell) {
            var remembered = drawer && drawer.detail && account.previous_shell;
            targetShell = remembered && loginShells.indexOf(remembered) >= 0 ? remembered : loginShells[0];
        }
        var selectId = SSHC.uid('sc-detail-shell');
        var select = SSHC.el('select', { class: 'sc-select', id: selectId });
        shellSelectOptions(select, { login: loginShells, nologin: [] }, [{ key: 'login', label: '登录 Shell' }]);
        select.value = targetShell;

        var formRow = SSHC.el('div', { class: 'sc-shell-form' });
        var field = SSHC.el('div', { class: 'sc-field' });
        field.appendChild(SSHC.el('label', { class: 'sc-label', for: selectId, text: '目标登录 Shell' }));
        field.appendChild(select);
        formRow.appendChild(field);

        var saveBtn = SSHC.button({
            label: account.ssh_shell ? '保存 Shell' : '恢复登录 Shell',
            icon: 'check', variant: 'secondary', size: 'sm',
            onClick: function () { saveShell(account, select.value, saveBtn); }
        });
        function syncSave() {
            saveBtn.disabled = account.ssh_shell && select.value === account.shell;
        }
        select.addEventListener('change', syncSave);
        syncSave();
        formRow.appendChild(saveBtn);

        if (account.ssh_shell === true) {
            var disableBtn = SSHC.button({
                label: '禁用 SSH 登录', icon: 'lock', variant: 'danger-outline', size: 'sm',
                onClick: function () { confirmDisableSsh(account, shellOptions); }
            });
            formRow.appendChild(disableBtn);
        }
        section.appendChild(formRow);
        return section;
    }

    /* ------------------------------ 抽屉：密码 ------------------------------ */

    function passwordDescription(stateKey) {
        if (stateKey === 'set') return '已设置可用的密码哈希，可用于密码认证（需 sshd 允许密码登录）。';
        if (stateKey === 'locked') return '密码哈希已锁定，当前不能用于密码认证；解锁后可恢复原密码。公钥认证不受影响。';
        if (stateKey === 'unset') return '未设置可用密码，当前只能使用公钥等其他认证方式；设置密码后会启用密码认证。';
        if (stateKey === 'empty') return '密码为空。任何允许密码登录的远程用户都可能直接登录，请立即设置强密码。';
        return '无法读取密码状态；可能是账号条目或系统 shadow 信息不可用。';
    }

    function lockPassword(account) {
        SSHC.confirmAction({
            title: '锁定密码 · ' + account.username,
            message: '锁定后，该账号将不能使用密码认证登录；这不等于禁用 SSH。',
            confirmLabel: '锁定密码',
            tone: 'warning',
            busyLabel: '正在锁定…',
            onConfirm: function () {
                return apiWithPartialRefresh('accounts.lock_password', { username: account.username }).then(function (res) {
                    afterMutation(null);
                    return res;
                });
            }
        }).then(function (result) {
            if (result) SSHC.toast('已锁定 ' + account.username + ' 的密码', 'success');
        });
    }

    function unlockPassword(account) {
        SSHC.confirmAction({
            title: '解锁密码 · ' + account.username,
            message: '解锁后，该账号可以使用原密码再次登录（是否允许密码登录仍取决于 sshd 生效配置）。',
            confirmLabel: '解锁密码',
            tone: 'warning',
            busyLabel: '正在解锁…',
            onConfirm: function () {
                return apiWithPartialRefresh('accounts.unlock_password', { username: account.username }).then(function (res) {
                    afterMutation(null);
                    return res;
                });
            }
        }).then(function (result) {
            if (result) SSHC.toast('已解锁 ' + account.username + ' 的密码', 'success');
        });
    }

    function buildPasswordSection(account, caps, drawer) {
        var section = SSHC.el('section', { class: 'sc-drawer-section' });
        var head = SSHC.el('div', { class: 'sc-section-head' });
        var heading = SSHC.el('div', { class: 'sc-section-heading' });
        heading.appendChild(SSHC.el('div', { class: 'sc-section-title' }, SSHC.icon('lock', 15), SSHC.el('span', { text: '密码认证' })));

        head.appendChild(heading);
        section.appendChild(head);

        var card = SSHC.el('div', { class: 'sc-password-card' });
        var copy = SSHC.el('div', { class: 'sc-password-card-copy' });
        copy.appendChild(SSHC.el('div', { class: 'sc-password-card-title' }, passwordBadgeHtml(account.password_state)));
        card.appendChild(copy);

        var actions = SSHC.el('div', { class: 'sc-actions-row' });
        if (caps.reset_password === true) {
            actions.appendChild(SSHC.button({
                label: account.is_root ? '重置 Root 密码' : '设置密码', icon: 'key', variant: 'secondary', size: 'sm',
                onClick: function () { openPasswordModal(account); }
            }));
        }
        if (caps.lock_password === true && account.password_state === 'set') {
            actions.appendChild(SSHC.button({
                label: '锁定密码', icon: 'lock', variant: 'secondary', size: 'sm',
                onClick: function () { lockPassword(account); }
            }));
        }
        if (caps.unlock_password === true && account.password_state === 'locked') {
            actions.appendChild(SSHC.button({
                label: '解锁密码', icon: 'unlock', variant: 'secondary', size: 'sm',
                onClick: function () { unlockPassword(account); }
            }));
        }
        if (actions.childNodes.length) card.appendChild(actions);
        section.appendChild(card);
        if (account.is_root) {
            section.appendChild(SSHC.el('p', { class: 'sc-hint', style: { marginTop: '8px' }, text: 'Root 账号的密码锁定/解锁不在此提供；如需更换凭据，请使用“重置 Root 密码”，并输入 root 确认。' }));
        } else if (account.password_state === 'unset' && caps.reset_password === true) {
            section.appendChild(SSHC.el('p', { class: 'sc-hint', style: { marginTop: '8px' }, text: '未设置密码的账号不能直接“解锁”；请通过“设置密码”建立新的可用密码。' }));
        }
        return section;
    }

    function openPasswordModal(account) {
        var isRoot = account.is_root === true;
        var requiresUnlockConfirm = account.password_state === 'locked' || account.password_state === 'unset' || account.password_state === 'empty';
        var form = SSHC.el('div', { class: 'sc-form-stack' });
        var warningText = '';
        if (account.password_state === 'locked' || account.password_state === 'unset') {
            warningText = '该账号当前不能使用密码登录。设置新密码后会启用密码认证（是否允许仍取决于 sshd 生效配置）。';
        } else if (account.password_state === 'empty') {
            warningText = '该账号当前为空密码，存在较高风险。设置强密码会替换空密码。';
        }
        if (warningText) form.appendChild(SSHC.notice('warning', '请留意', warningText));

        var modeName = SSHC.uid('sc-reset-mode');
        var choices = SSHC.el('div', { class: 'sc-choices', role: 'radiogroup', 'aria-label': '新密码方式' });
        var modes = ['generate', 'custom'];
        var modeInfo = {
            generate: { title: '生成强密码', desc: '随机 20 位，只显示一次' },
            custom: { title: '自定义密码', desc: '至少 12 个字符' }
        };
        var radios = {};
        modes.forEach(function (mode) {
            var input = SSHC.el('input', { type: 'radio', name: modeName, value: mode });
            if (mode === 'generate') input.checked = true;
            radios[mode] = input;
            var label = SSHC.el('label', { class: 'sc-choice' });
            label.appendChild(input);
            var body = SSHC.el('span', { class: 'sc-choice-body' });
            body.appendChild(SSHC.el('span', { class: 'sc-choice-title', text: modeInfo[mode].title }));
            body.appendChild(SSHC.el('span', { class: 'sc-choice-desc', text: modeInfo[mode].desc }));
            label.appendChild(body);
            choices.appendChild(label);
        });
        var modeField = SSHC.el('div', { class: 'sc-field' });
        modeField.appendChild(SSHC.el('span', { class: 'sc-label', text: '新密码方式' }));
        modeField.appendChild(choices);
        form.appendChild(modeField);

        var customFields = SSHC.el('div', { class: 'sc-form-stack' });
        customFields.hidden = true;
        var pwdId = SSHC.uid('sc-reset-password');
        var pwdInput = passwordInput(pwdId, '至少 12 个字符', 'new-password');
        var confirmId = SSHC.uid('sc-reset-password-confirm');
        var confirmInput = passwordInput(confirmId, '再次输入密码', 'new-password');
        var strength = buildStrengthMeter(account.username);
        pwdInput.input.addEventListener('input', function () { strength.update(pwdInput.input.value); });
        customFields.appendChild(fieldWrap('新密码', pwdInput.wrap, null, true, pwdId));
        customFields.appendChild(strength.node);
        customFields.appendChild(fieldWrap('确认新密码', confirmInput.wrap, null, true, confirmId));
        form.appendChild(customFields);

        var forceWrap = SSHC.el('label', { class: 'sc-check' });
        var forceCheck = SSHC.el('input', { type: 'checkbox' });
        forceWrap.appendChild(forceCheck);
        forceWrap.appendChild(SSHC.el('span', {}, SSHC.el('strong', { text: '下次登录时要求修改密码' })));
        form.appendChild(forceWrap);

        var unlockCheck = null;
        var unlockBox = SSHC.el('div', { hidden: true });
        if (requiresUnlockConfirm) {
            unlockBox.appendChild(SSHC.notice('warning', '需要确认启用密码登录', '该账号当前不可使用密码登录；设置后将恢复密码登录。'));
            var uLabel = SSHC.el('label', { class: 'sc-check', style: { marginTop: '9px' } });
            unlockCheck = SSHC.el('input', { type: 'checkbox' });
            uLabel.appendChild(unlockCheck);
            uLabel.appendChild(SSHC.el('span', {}, SSHC.el('strong', { text: '我确认：' }), SSHC.el('span', { text: '设置密码后允许该账号使用密码登录' })));
            unlockBox.appendChild(uLabel);
            form.appendChild(unlockBox);
        }

        var confirmUserInput = null;
        if (isRoot) {
            var confirmUserId = SSHC.uid('sc-root-password-confirm');
            confirmUserInput = SSHC.el('input', {
                type: 'text', class: 'sc-input', id: confirmUserId, placeholder: 'root', autocomplete: 'off',
                autocapitalize: 'off', spellcheck: false
            });

            form.appendChild(fieldWrap('确认用户名', confirmUserInput, '必须精确输入 root。', true, confirmUserId));
        }

        var errorBox = SSHC.formErrorBox();
        form.appendChild(errorBox);

        function currentMode() {
            return radios.custom.checked ? 'custom' : 'generate';
        }
        function syncMode() {
            customFields.hidden = currentMode() !== 'custom';
        }
        modes.forEach(function (mode) { radios[mode].addEventListener('change', syncMode); });
        syncMode();

        var submitting = false;
        function fail(message, focusNode) {
            SSHC.showFormError(errorBox, message);
            if (focusNode) { try { focusNode.focus(); } catch (e) { /* noop */ } }
            if (errorBox.scrollIntoView) { try { errorBox.scrollIntoView({ block: 'nearest' }); } catch (e1) { /* noop */ } }
        }

        var cancelBtn = SSHC.button({ label: '取消', variant: 'secondary', onClick: function () { if (!ctrl.busy) ctrl.close(false); } });
        var submitBtn = SSHC.button({ label: '设置密码', icon: 'key', variant: 'primary', onClick: submit });

        function submit() {
            if (submitting) return;
            var mode = currentMode();
            var password = pwdInput.input.value;
            var confirm = confirmInput.input.value;
            var params = {
                username: account.username,
                password_mode: mode,
                force_change: !!forceCheck.checked
            };
            if (mode === 'custom') {
                var err = validatePasswordValue(password, confirm, account.username);
                if (err) { fail(err, password.length < 12 ? pwdInput.input : confirmInput.input); return; }
                params.password = password;
            }
            if (isRoot) {
                var confirmUser = confirmUserInput.value.trim();
                if (confirmUser !== 'root') { fail('请输入 root 以确认修改 Root 密码。', confirmUserInput); return; }
                params.confirm_username = confirmUser;
            }
            if (unlockCheck && unlockCheck.checked) params.confirm_unlock = true;
            SSHC.showFormError(errorBox, '');
            submitting = true;
            SSHC.setButtonBusy(submitBtn, true, '正在设置…');
            cancelBtn.disabled = true;
            ctrl.setBusy(true);
            SSHC.api('accounts.set_password', params).then(function (res) {
                submitting = false;
                ctrl.setBusy(false);
                ctrl.close(true);
                res = res || {};
                afterMutation(null);
                if (res.generated_password) {
                    focusDrawerPanel();
                    showSecretModal({
                        title: '密码已更新 · 请保存新密码',
                        message: '账号 ' + account.username + ' 的密码已更新。',
                        secret: res.generated_password,
                        warnings: Array.isArray(res.warnings) ? res.warnings : [],
                        closeLabel: '我已保存，关闭',
                        onClose: function () { focusDrawerPanel(); }
                    });
                } else {
                    SSHC.toast('已更新 ' + account.username + ' 的密码', 'success');
                }
            }).catch(function (err) {
                submitting = false;
                ctrl.setBusy(false);
                SSHC.setButtonBusy(submitBtn, false);
                cancelBtn.disabled = false;
                if (err && err.code === 'CONFLICT' && err.details && err.details.requires_unlock_confirmation) {
                    if (requiresUnlockConfirm) {
                        unlockBox.hidden = false;
                        SSHC.showFormError(errorBox, '该账号当前不能使用密码登录。请勾选上方确认后，再点一次“设置密码”。');
                        if (unlockBox.scrollIntoView) { try { unlockBox.scrollIntoView({ block: 'nearest' }); } catch (e2) { /* noop */ } }
                    } else {
                        SSHC.showFormError(errorBox, SSHC.errorMessage(err));
                    }
                } else {
                    SSHC.showFormError(errorBox, SSHC.errorMessage(err));
                }
            });
        }

        if (unlockCheck) {
            unlockCheck.addEventListener('change', function () {
                if (unlockCheck.checked) SSHC.showFormError(errorBox, '');
            });
        }
        SSHC.bindEnterSubmit(form, submit);
        var ctrl = SSHC.openModal({
            title: (isRoot ? '重置 Root 密码' : '设置新密码') + ' · ' + account.username,
            size: 'md',
            body: form,
            footer: [cancelBtn, submitBtn],
            initialFocus: radios.generate
        });
        setTimeout(function () {
            if (ctrl && !ctrl.closed) {
                try { (isRoot ? confirmUserInput : radios.generate).focus({ preventScroll: true }); } catch (e) { /* noop */ }
            }
        }, 80);
    }

    /* ------------------------------ 抽屉：公钥 ------------------------------ */

    function buildKeysSection(account, caps, drawer) {
        var section = SSHC.el('section', { class: 'sc-drawer-section' });
        var head = SSHC.el('div', { class: 'sc-section-head' });
        var heading = SSHC.el('div', { class: 'sc-section-heading' });
        heading.appendChild(SSHC.el('div', { class: 'sc-section-title' }, SSHC.icon('key', 15), SSHC.el('span', { text: 'SSH 公钥' })));

        head.appendChild(heading);
        var actions = SSHC.el('div', { class: 'sc-section-actions' });
        var canManage = caps.manage_keys === true;
        var keys = drawer.keys;
        var canEdit = !!(keys && keys.can_edit === true && canManage && !drawer.keysError && !drawer.fatalError);
        if (canManage) {
            var addBtn = SSHC.button({
                label: '添加公钥', icon: 'plus', variant: 'secondary', size: 'sm',
                disabled: !canEdit,
                title: canEdit ? '添加一个 OpenSSH 公钥' : '请先修复公钥文件问题后再添加',
                onClick: function () { openAddKeyModal(account); }
            });
            actions.appendChild(addBtn);
        }
        head.appendChild(actions);
        section.appendChild(head);

        if (canManage) {
            section.appendChild(SSHC.el('p', { class: 'sc-hint', style: { marginTop: '2px' }, text: '~/.ssh/authorized_keys' }));
        }

        if (drawer.keysError) {
            section.appendChild(SSHC.el('div', { style: { marginTop: '10px' } },
                SSHC.notice('danger', '无法读取公钥信息', drawer.keysError, SSHC.button({
                    label: '重试', icon: 'refresh', variant: 'secondary', size: 'sm',
                    onClick: function () { loadDrawerData(drawer, false); }
                }))));
            return section;
        }
        if (!keys) {
            section.appendChild(SSHC.el('div', { style: { marginTop: '10px' } }, SSHC.skeletonBlock(54, '100%'),
                SSHC.el('div', { style: { height: '8px' } }), SSHC.skeletonBlock(54, '100%')));
            return section;
        }

        var issues = safeArray(keys.issues);
        var warnings = safeArray(keys.warnings);
        if (issues.length) {
            section.appendChild(SSHC.el('div', { style: { marginTop: '10px' } },
                SSHC.notice('danger', '暂时无法修改公钥', issues.join('；'))));
        }
        if (warnings.length) {
            section.appendChild(SSHC.el('div', { style: { marginTop: '8px' } },
                SSHC.notice('warning', '公钥文件权限提示', warnings.join('；'))));
        }

        var keyItems = safeArray(keys.keys);
        if (!keyItems.length) {
            section.appendChild(SSHC.el('p', { class: 'sc-backup-inline-empty', text: '暂无公钥' }));
        } else {
            var list = SSHC.el('div', { class: 'sc-key-list', style: { marginTop: '10px' } });
            keyItems.forEach(function (key) {
                list.appendChild(buildKeyItem(account, caps, drawer, key, canEdit));
            });
            section.appendChild(list);
        }

        section.appendChild(buildBackupsBlock(account, caps, drawer, canEdit));
        return section;
    }

    function buildKeyItem(account, caps, drawer, key, canEdit) {
        var item = SSHC.el('div', { class: 'sc-key-item' });
        var head = SSHC.el('div', { class: 'sc-key-head' });
        var ident = SSHC.el('div', { class: 'sc-key-ident' });
        ident.appendChild(SSHC.el('span', { class: 'sc-key-glyph' }, SSHC.icon('key', 15)));
        var copy = SSHC.el('div', { class: 'sc-key-copy' });
        copy.appendChild(SSHC.el('div', { class: 'sc-key-comment', text: key.comment || '无备注' }));
        copy.appendChild(SSHC.el('div', { class: 'sc-key-type', text: (key.type || '未知类型') + ' · OpenSSH 公钥' }));
        ident.appendChild(copy);
        head.appendChild(ident);

        var actions = SSHC.el('div', { class: 'sc-key-actions' });
        var copyBtn = SSHC.el('button', {
            type: 'button', class: 'sc-icon-text-btn', title: '复制公钥（不含注释与选项）',
            onClick: function () {
                if (!key.public_key) { SSHC.toast('该公钥没有可复制的公钥内容。', 'warning'); return; }
                SSHC.copyText(key.public_key).then(function () { SSHC.toast('已复制公钥', 'success'); })
                    .catch(function () { SSHC.toast('复制失败，请手动选择文本复制。', 'error'); });
            }
        }, SSHC.icon('copy', 13), SSHC.el('span', { text: '复制' }));
        actions.appendChild(copyBtn);
        if (canEdit) {
            var delBtn = SSHC.el('button', {
                type: 'button', class: 'sc-icon-text-btn sc-danger', title: '删除该公钥',
                disabled: !key.fingerprint,
                onClick: function () { confirmRemoveKey(account, caps, key); }
            }, SSHC.icon('trash', 13), SSHC.el('span', { text: '删除' }));
            actions.appendChild(delBtn);
        }
        head.appendChild(actions);
        item.appendChild(head);

        var meta = SSHC.el('div', { class: 'sc-key-meta' });
        meta.appendChild(SSHC.badge(key.managed ? '插件添加' : '外部添加', key.managed ? 'brand' : 'neutral'));
        if (key.options_present) meta.appendChild(SSHC.badge('带选项', 'outline'));
        if ((key.duplicate_count || 1) > 1) meta.appendChild(SSHC.badge('重复 ' + key.duplicate_count + ' 条', 'warning'));
        if (key.supported === false) meta.appendChild(SSHC.badge('类型不受支持', 'warning'));
        if (key.managed && key.added_at_text) meta.appendChild(SSHC.el('span', { text: '添加于 ' + key.added_at_text }));
        item.appendChild(meta);
        item.appendChild(SSHC.el('div', { class: 'sc-key-fingerprint', text: key.fingerprint || '（无指纹）', title: key.fingerprint || '' }));
        return item;
    }

    function buildBackupsBlock(account, caps, drawer, canEdit) {
        var block = SSHC.el('div', { style: { marginTop: '14px' } });
        var head = SSHC.el('div', { class: 'sc-actions-row', style: { justifyContent: 'space-between' } });
        head.appendChild(SSHC.el('span', { class: 'sc-label', text: '公钥备份' }));
        var retention = drawer.backups && drawer.backups.retention ? drawer.backups.retention : 5;

        block.appendChild(head);
        if (drawer.backupsError) {
            var retry = SSHC.el('div', { class: 'sc-backup-inline-empty' }, SSHC.el('span', { text: '读取备份失败：' + drawer.backupsError + ' ' }));
            retry.appendChild(SSHC.button({
                label: '重试', icon: 'refresh', variant: 'ghost', size: 'sm',
                onClick: function () { loadDrawerData(drawer, false); }
            }));
            block.appendChild(retry);
            return block;
        }
        var items = drawer.backups && Array.isArray(drawer.backups.items) ? drawer.backups.items : null;
        if (!items) {
            block.appendChild(SSHC.el('div', { class: 'sc-backup-inline-empty', text: '正在读取备份列表…' }));
            return block;
        }
        if (!items.length) {
            block.appendChild(SSHC.el('p', { class: 'sc-backup-inline-empty', text: '暂无备份' }));
            return block;
        }
        var list = SSHC.el('div', { class: 'sc-backup-list' });
        items.forEach(function (backup) {
            var row = SSHC.el('div', { class: 'sc-backup-item' });
            var copy = SSHC.el('div', { class: 'sc-backup-copy' });
            copy.appendChild(SSHC.el('div', { class: 'sc-backup-time', text: backup.created_at_text || '未知时间' }));
            var metaBits = [];
            if (backup.key_count !== undefined) metaBits.push(SSHC.formatCount(backup.key_count) + ' 把公钥');
            if (backup.size) metaBits.push(formatBytes(backup.size));
            copy.appendChild(SSHC.el('div', { class: 'sc-backup-meta', text: metaBits.join(' · ') || '历史授权文件' }));
            row.appendChild(copy);
            if (canEdit) {
                row.appendChild(SSHC.button({
                    label: '恢复', icon: 'rotate-ccw', variant: 'secondary', size: 'sm',
                    onClick: function () { confirmRestoreBackup(account, caps, backup); }
                }));
            }
            list.appendChild(row);
        });
        block.appendChild(list);
        return block;
    }

    function openAddKeyModal(account) {
        var isRoot = account.is_root === true;
        var form = SSHC.el('div', { class: 'sc-form-stack' });

        var keyId = SSHC.uid('sc-add-key');
        var keyInput = SSHC.el('textarea', {
            class: 'sc-textarea sc-mono', id: keyId, rows: 5, placeholder: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5... 我的笔记本',
            spellcheck: false, autocomplete: 'off'
        });
        keyInput.value = '';
        form.appendChild(fieldWrap('公钥内容', keyInput, '单行 OpenSSH 公钥；不支持 options、证书或私钥。', true, keyId));
        var confirmId = SSHC.uid('sc-add-key-confirm');
        var confirmInput = null;
        if (isRoot) {
            confirmInput = SSHC.el('input', {
                type: 'text', class: 'sc-input', id: confirmId, placeholder: 'root', autocomplete: 'off',
                autocapitalize: 'off', spellcheck: false
            });

            form.appendChild(fieldWrap('确认用户名', confirmInput, '必须精确输入 root。', true, confirmId));
        }
        var errorBox = SSHC.formErrorBox();
        form.appendChild(errorBox);
        var submitting = false;

        var cancelBtn = SSHC.button({ label: '取消', variant: 'secondary', onClick: function () { if (!ctrl.busy) ctrl.close(false); } });
        var submitBtn = SSHC.button({ label: '添加公钥', icon: 'plus', variant: 'primary', onClick: submit });

        function fail(message, focusNode) {
            SSHC.showFormError(errorBox, message);
            if (focusNode) { try { focusNode.focus(); } catch (e) { /* noop */ } }
            if (errorBox.scrollIntoView) { try { errorBox.scrollIntoView({ block: 'nearest' }); } catch (e1) { /* noop */ } }
        }

        function submit() {
            if (submitting) return;
            var text = keyInput.value.trim();
            if (!text) { fail('请粘贴一个 SSH 公钥。', keyInput); return; }
            if (/[\r\n]/.test(text)) { fail('一次只能添加一个公钥；请移除多余的换行。', keyInput); return; }
            if (text.length > 8192) { fail('公钥内容过长，请确认粘贴的是单个 OpenSSH 公钥。', keyInput); return; }
            var params = { username: account.username, public_key: text };
            if (isRoot) {
                var confirm = confirmInput.value.trim();
                if (confirm !== 'root') { fail('请输入 root 以确认添加 Root 公钥。', confirmInput); return; }
                params.confirm_username = confirm;
            }
            SSHC.showFormError(errorBox, '');
            submitting = true;
            SSHC.setButtonBusy(submitBtn, true, '添加中…');
            cancelBtn.disabled = true;
            ctrl.setBusy(true);
            apiWithPartialRefresh('keys.add', params).then(function () {
                submitting = false;
                ctrl.setBusy(false);
                ctrl.close(true);
                afterMutation('已添加公钥');
            }).catch(function (err) {
                submitting = false;
                ctrl.setBusy(false);
                SSHC.setButtonBusy(submitBtn, false);
                cancelBtn.disabled = false;
                fail(SSHC.errorMessage(err));
            });
        }

        SSHC.bindEnterSubmit(form, submit);
        var ctrl = SSHC.openModal({
            title: '添加 SSH 公钥 · ' + account.username,

            size: 'md',
            body: form,
            footer: [cancelBtn, submitBtn],
            initialFocus: keyInput
        });
    }

    function confirmRemoveKey(account, caps, key) {
        var isRoot = account.is_root === true;
        var fp = key.fingerprint || '';
        var msg = '移除后，使用对应私钥的客户端将无法再以此账号登录。';
        if ((key.duplicate_count || 1) > 1) msg += ' 当前有 ' + key.duplicate_count + ' 条重复条目会被一并移除。';
        var opts = {
            title: '删除 SSH 公钥 · ' + account.username,
            message: msg,
            details: SSHC.el('div', { class: 'sc-code-block', text: fp || '（无指纹）' }),
            confirmLabel: '删除公钥',
            danger: true,
            busyLabel: '正在删除…',
            onConfirm: function () {
                var params = { username: account.username, fingerprint: fp };
                if (isRoot) params.confirm_username = 'root';
                return apiWithPartialRefresh('keys.remove', params).then(function (res) {
                    afterMutation(null);
                    return res;
                });
            }
        };
        if (isRoot) {
            opts.requireText = 'root';
            opts.textLabel = '输入 root 以确认删除公钥';
            opts.textPlaceholder = 'root';
            opts.textHint = '删除 Root 的公钥可能影响后续登录方式，请确认仍有其他可用凭据。';
        }
        SSHC.confirmAction(opts).then(function (result) {
            if (result) SSHC.toast('已删除公钥', 'success');
        });
    }

    function confirmRestoreBackup(account, caps, backup) {
        var isRoot = account.is_root === true;
        var msg = '将把 ' + account.username + ' 的 authorized_keys 恢复为 ' + (backup.created_at_text || '所选') + ' 的备份（' +
            (backup.key_count !== undefined ? backup.key_count + ' 把公钥' : '历史文件') + '）。恢复前会先备份当前文件，之后仍可回退。';
        var opts = {
            title: '恢复公钥备份 · ' + account.username,
            message: msg,
            confirmLabel: '恢复此备份',
            danger: true,
            busyLabel: '正在恢复…',
            onConfirm: function () {
                var params = { username: account.username, backup_id: backup.id };
                if (isRoot) params.confirm_username = 'root';
                return apiWithPartialRefresh('keys.restore', params).then(function (res) {
                    afterMutation(null);
                    return res;
                });
            }
        };
        if (isRoot) {
            opts.requireText = 'root';
            opts.textLabel = '输入 root 以确认恢复公钥备份';
            opts.textPlaceholder = 'root';
        }
        SSHC.confirmAction(opts).then(function (result) {
            if (result) SSHC.toast('已恢复公钥备份', 'success');
        });
    }

    /* ------------------------------ 抽屉：危险操作 ------------------------------ */

    function buildDangerSection(account) {
        var section = SSHC.el('section', { class: 'sc-drawer-section sc-danger-zone' });
        section.appendChild(SSHC.el('div', { class: 'sc-section-title' }, SSHC.icon('trash', 15), SSHC.el('span', { text: '删除账号' })));

        var row = SSHC.el('div', { class: 'sc-danger-row' });
        row.appendChild(SSHC.el('div', { class: 'sc-danger-copy', text: '删除后不可恢复。' }));
        row.appendChild(SSHC.button({
            label: '删除账号', icon: 'trash', variant: 'danger-outline', size: 'sm',
            onClick: function () { confirmDeleteAccount(account); }
        }));
        section.appendChild(row);
        return section;
    }

    function confirmDeleteAccount(account) {
        var removeWrap = SSHC.el('label', { class: 'sc-check' });
        var removeCheck = SSHC.el('input', { type: 'checkbox' });
        removeWrap.appendChild(removeCheck);
        removeWrap.appendChild(SSHC.el('span', {}, SSHC.el('strong', { text: '同时删除家目录和邮件' }), SSHC.el('span', { text: '（默认保留）' })));
        SSHC.confirmAction({
            title: '删除账号 · ' + account.username,
            message: '删除账号 ' + account.username + ' 后无法恢复。若该账号仍有活动进程或登录会话，操作会被拒绝。',
            content: removeWrap,
            requireText: account.username,
            textLabel: '输入 ' + account.username + ' 以确认删除',
            textPlaceholder: account.username,

            confirmLabel: '删除账号',
            danger: true,
            busyLabel: '正在删除…',
            onConfirm: function () {
                return SSHC.api('accounts.delete', {
                    username: account.username,
                    remove_home: !!removeCheck.checked,
                    confirm_username: account.username
                });
            }
        }).then(function (result) {
            if (!result) return;
            if (state.drawer) {
                var old = state.drawer;
                state.drawer = null;
                try { old.ctrl.close(true); } catch (e) { /* noop */ }
            }
            state.page = 1;
            loadList({});
            SSHC.toast(result.home_removed ? '账号及其家目录已删除' : '账号已删除，家目录已保留', 'success');
        });
    }

    /* ------------------------------ 生命周期 ------------------------------ */

    function buildShell() {
        var root = state.root;
        SSHC.clear(root);
        state.els = {};
        var els = state.els;

        var refreshBtn = SSHC.iconButton({
            icon: 'refresh', label: '刷新账号列表',
            onClick: function () { if (!state.loading) loadList({}); }
        });
        els.refreshBtn = refreshBtn;
        var createBtn = SSHC.button({
            label: '新建账号', icon: 'user-plus', variant: 'primary',
            onClick: function () { openCreateModal(); }
        });
        els.createBtn = createBtn;
        root.appendChild(SSHC.pageHeader({

            title: '账号管理',

            actions: [refreshBtn, createBtn]
        }));

        var toolbar = SSHC.el('div', { class: 'sc-toolbar sc-accounts-toolbar' });
        var left = SSHC.el('div', { class: 'sc-toolbar-group', style: { flex: '1 1 auto' } });
        var search = SSHC.el('div', { class: 'sc-search' });
        search.appendChild(SSHC.icon('search', 15));
        var searchInput = SSHC.el('input', {
            type: 'search', class: 'sc-input', placeholder: '搜索账号名、备注或家目录…',
            autocomplete: 'off', spellcheck: false, 'aria-label': '搜索账号'
        });
        searchInput.value = state.search;
        els.searchInput = searchInput;
        var clearBtn = SSHC.iconButton({
            icon: 'x', label: '清空搜索', size: 14, className: 'sc-search-clear',
            onClick: function () {
                searchInput.value = '';
                state.search = '';
                state.page = 1;
                updateSearchClear();
                loadList({});
                searchInput.focus();
            }
        });
        els.clearBtn = clearBtn;
        search.appendChild(searchInput);
        search.appendChild(clearBtn);
        left.appendChild(search);

        var filterSelect = SSHC.el('select', { class: 'sc-select sc-toolbar-select', 'aria-label': '按账号状态筛选' });
        FILTER_OPTIONS.forEach(function (opt) {
            filterSelect.appendChild(SSHC.el('option', { value: opt.key, text: opt.label }));
        });
        filterSelect.value = state.filter;
        els.filterSelect = filterSelect;
        left.appendChild(filterSelect);
        toolbar.appendChild(left);

        var countNode = SSHC.el('span', { class: 'sc-toolbar-count' });
        els.countNode = countNode;
        toolbar.appendChild(countNode);
        root.appendChild(toolbar);

        searchInput.addEventListener('input', function () {
            updateSearchClear();
            onSearchInputDebounced();
        });
        searchInput.addEventListener('keydown', function (event) {
            if (event.key === 'Enter') {
                event.preventDefault();
                state.search = searchInput.value.trim();
                state.page = 1;
                loadList({});
            }
        });
        filterSelect.addEventListener('change', function () {
            state.filter = filterSelect.value;
            state.page = 1;
            loadList({});
        });
        updateSearchClear();

        var panel = SSHC.el('section', { class: 'sc-panel sc-accounts-panel', 'aria-label': '账号列表' });
        els.listArea = SSHC.el('div');
        els.pagerArea = SSHC.el('div');
        panel.appendChild(els.listArea);
        panel.appendChild(els.pagerArea);
        root.appendChild(panel);
    }

    function mount(root, ctx) {
        state.root = root;
        state.ctx = ctx;
        state.mounted = true;
        state.seq += 1;
        state.createOpening = false;
        state.drawer = null;
        state.loading = true;
        state.listError = null;
        state.data = null;
        buildShell();
        loadList({});
    }

    function unmount() {
        state.mounted = false;
        state.seq += 1;
        state.listSeq += 1;
        state.loading = false;
        state.createOpening = false;
        if (state.drawer) {
            var old = state.drawer;
            state.drawer = null;
            try { old.ctrl.close(true); } catch (e) { /* noop */ }
        }
        state.root = null;
        state.els = {};
        state.ctx = null;
    }

    SSHC.accounts = { mount: mount, unmount: unmount };
})();
