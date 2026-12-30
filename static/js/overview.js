/*!
 * SSH 管理中心 · 概览
 */
(function () {
    'use strict';

    var SSHC = window.SSHC;
    if (!SSHC) return;

    var state = {
        root: null, ctx: null, data: null, error: null, loading: true, mounted: false,
        seq: 0, refreshBtn: null, firstLoad: true
    };

    function navigateLogs(filters) {
        if (!state.ctx) return;
        var merged = { range: '24h', status: 'failed' };
        for (var k in filters || {}) {
            if (Object.prototype.hasOwnProperty.call(filters, k)) merged[k] = filters[k];
        }
        state.ctx.navigate('logs', { filters: merged });
    }

    function joinNotes(source) {
        if (!source) return '未找到可读取的 SSH 登录日志。';
        if (source.notes && source.notes.length) return source.notes.join('；');
        return '未找到可读取的 SSH 登录日志。';
    }

    function statusBadge(label, tone, pulse) {
        var b = SSHC.el('span', { class: 'sc-badge sc-badge-' + tone });
        b.appendChild(SSHC.el('span', { class: 'sc-dot' + (pulse ? ' sc-dot-pulse' : '') }));
        b.appendChild(SSHC.el('span', { text: label }));
        return b;
    }

    function makeHeader(busy) {
        var refreshBtn = SSHC.iconButton({
            icon: 'refresh', label: busy ? '正在刷新' : '刷新概览',
            disabled: !!busy,
            onClick: function () { load(true); }
        });
        if (busy) refreshBtn.classList.add('is-busy');
        else state.refreshBtn = refreshBtn;
        return SSHC.pageHeader({
            title: '概览',
            actions: [refreshBtn]
        });
    }

    function buildSkeleton() {
        var wrap = SSHC.el('div');
        var lead = SSHC.el('div', { class: 'sc-overview-lead' });
        var main = SSHC.el('div', { class: 'sc-overview-main' });
        var sshd = SSHC.el('section', { class: 'sc-panel', style: { padding: '14px 16px' } });
        sshd.appendChild(SSHC.el('div', { class: 'sc-actions-row', style: { justifyContent: 'space-between' } },
            SSHC.skeletonBlock(18, '130px'), SSHC.skeletonBlock(18, '60px')));
        for (var i = 0; i < 3; i++) {
            sshd.appendChild(SSHC.el('div', { style: { marginTop: '10px' } }, SSHC.skeletonBlock(11, i === 0 ? '96%' : (i === 1 ? '78%' : '90%'))));
        }
        main.appendChild(sshd);
        var mix = SSHC.el('section', { class: 'sc-panel', style: { padding: '14px 16px' } });
        mix.appendChild(SSHC.skeletonBlock(14, '96px'));
        mix.appendChild(SSHC.el('div', { style: { marginTop: '10px' } }, SSHC.skeletonBlock(38, '100%')));
        main.appendChild(mix);
        lead.appendChild(main);
        wrap.appendChild(lead);
        var bottom = SSHC.el('section', { class: 'sc-panel', style: { padding: '14px 16px' } });
        bottom.appendChild(SSHC.skeletonBlock(14, '160px'));
        bottom.appendChild(SSHC.el('div', { style: { marginTop: '14px' } }, SSHC.skeletonBlock(12, '100%')));
        bottom.appendChild(SSHC.el('div', { style: { marginTop: '8px' } }, SSHC.skeletonBlock(12, '82%')));
        wrap.appendChild(bottom);
        return wrap;
    }

    function sshdStateInfo(sshd) {
        var s = sshd && sshd.state;
        if (s === 'active') return { label: '运行中', tone: 'success', pulse: true };
        if (s === 'inactive') return { label: '未运行', tone: 'danger', pulse: false };
        if (s === 'unknown') return { label: '状态未知', tone: 'neutral', pulse: false };
        return { label: '无法检测', tone: 'neutral', pulse: false };
    }

    function rootLoginLabel(value) {
        if (value === 'yes') return '允许直接登录';
        if (value === 'prohibit-password' || value === 'without-password') return '仅允许密钥登录';
        if (value === 'forced-commands-only') return '仅允许强制命令';
        if (value === 'no') return '禁止登录';
        return value || '未知';
    }

    function makeSetting(label, valueText, tone, iconName) {
        var valueCls = 'sc-setting-value' + (tone === 'warn' ? ' is-warn' : (tone === 'ok' ? ' is-ok' : (tone === 'muted' ? ' is-muted' : '')));
        var valueNode = SSHC.el('div', { class: valueCls });
        if (iconName) valueNode.appendChild(SSHC.icon(iconName, 12));
        valueNode.appendChild(SSHC.el('span', { text: valueText }));
        return SSHC.el('div', { class: 'sc-setting' },
            SSHC.el('div', { class: 'sc-setting-label', text: label }), valueNode);
    }

    function renderSshdPanel(sshd) {
        sshd = sshd || {};
        var panel = SSHC.el('section', { class: 'sc-panel sc-sshd-panel', 'aria-label': 'SSHD 服务状态' });
        var info = sshdStateInfo(sshd);
        var top = SSHC.el('div', { class: 'sc-sshd-top' });
        top.appendChild(SSHC.el('div', { class: 'sc-sshd-title-row' },
            SSHC.el('span', { class: 'sc-sshd-name', text: 'SSHD 服务' }),
            statusBadge(info.label, info.tone, info.pulse)));

        var portsWrap = SSHC.el('div', { class: 'sc-sshd-ports' });
        var ports = Array.isArray(sshd.ports) ? sshd.ports : [];
        portsWrap.appendChild(SSHC.el('span', { class: 'sc-ports-label', text: ports.length ? '监听端口' : '监听端口未知' }));
        if (ports.length) {
            var chips = SSHC.el('div', { class: 'sc-port-chips' });
            ports.forEach(function (port) {
                chips.appendChild(SSHC.el('span', { class: 'sc-port-chip' }, SSHC.icon('terminal', 12), SSHC.el('span', { text: String(port) })));
            });
            portsWrap.appendChild(chips);
        }
        top.appendChild(portsWrap);
        panel.appendChild(top);

        var settings = sshd.settings;
        var grid = SSHC.el('div', { class: 'sc-sshd-settings' });
        if (!settings) {
            grid.appendChild(makeSetting('密码登录', '无法读取', 'muted', 'info'));
            grid.appendChild(makeSetting('Root 登录', '无法读取', 'muted', 'info'));
            grid.appendChild(makeSetting('公钥登录', '无法读取', 'muted', 'info'));
            grid.appendChild(makeSetting('键盘交互', '无法读取', 'muted', 'info'));
        } else {
            var pass = settings.password_authentication;
            grid.appendChild(makeSetting('密码登录', pass === 'yes' ? '已开启' : (pass === 'no' ? '已关闭' : '未知'),
                pass === 'yes' ? 'warn' : (pass === 'no' ? 'ok' : 'muted'), pass === 'yes' ? 'alert' : (pass === 'no' ? 'check' : 'info')));
            var rootLogin = settings.permit_root_login || '';
            var rootTone = rootLogin === 'yes' ? 'warn' : (rootLogin === 'no' || rootLogin === 'prohibit-password' || rootLogin === 'without-password' ? 'ok' : 'muted');
            grid.appendChild(makeSetting('Root 登录', rootLoginLabel(rootLogin), rootTone, rootLogin === 'yes' ? 'alert' : (rootTone === 'ok' ? 'check' : 'info')));
            var pubkey = settings.pubkey_authentication;
            grid.appendChild(makeSetting('公钥登录', pubkey === 'yes' ? '已开启' : (pubkey === 'no' ? '已关闭' : '未知'),
                pubkey === 'yes' ? 'ok' : (pubkey === 'no' ? 'warn' : 'muted'), pubkey === 'no' ? 'alert' : (pubkey === 'yes' ? 'check' : 'info')));
            var kbd = settings.keyboard_interactive;
            grid.appendChild(makeSetting('键盘交互', kbd === 'yes' ? '已开启' : (kbd === 'no' ? '已关闭' : '未知'),
                kbd === 'no' ? 'ok' : (kbd === 'yes' ? '' : 'muted'), kbd === 'no' ? 'check' : null));
        }
        panel.appendChild(grid);

        if (!settings) {
            var reason = sshd.error || (sshd.notes && sshd.notes.length ? sshd.notes.join('；') : '');
            var note = SSHC.el('div', { class: 'sc-sshd-note' });
            note.appendChild(SSHC.icon('shield', 14));
            note.appendChild(SSHC.el('span', { text: reason ? '无法读取生效配置：' + reason : '无法读取生效配置' }));
            panel.appendChild(note);
        }
        return panel;
    }

    function renderAccountMix(data) {
        var a = data.accounts || {};
        var panel = SSHC.el('section', { class: 'sc-panel sc-account-mix', 'aria-label': '账号构成' });
        var head = SSHC.el('div', { class: 'sc-panel-head' });
        var heading = SSHC.el('div', { class: 'sc-panel-heading' });
        heading.appendChild(SSHC.el('div', { class: 'sc-panel-title' }, SSHC.icon('users', 15), SSHC.el('span', { text: '账号构成' })));
        head.appendChild(heading);
        panel.appendChild(head);
        var body = SSHC.el('div', { class: 'sc-panel-body' });
        var grid = SSHC.el('div', { class: 'sc-mix-grid' });
        var items = [
            { label: '可登录 Shell', value: a.ssh_shell || 0 },
            { label: '已禁用 Shell', value: a.disabled_shell || 0 },
            { label: '密码已设置', value: a.password_set || 0 },
            { label: '密码已锁定', value: a.password_locked || 0 },
            { label: '无公钥', value: a.no_key || 0 }
        ];
        items.forEach(function (item) {
            var cell = SSHC.el('div', { class: 'sc-mix-item' });
            cell.appendChild(SSHC.el('div', { class: 'sc-mix-value sc-num', text: SSHC.formatCount(item.value) }));
            cell.appendChild(SSHC.el('div', { class: 'sc-mix-label', text: item.label }));
            grid.appendChild(cell);
        });
        body.appendChild(grid);
        panel.appendChild(body);
        return panel;
    }

    function renderTopBlock(title, iconName, items, kind) {
        var block = SSHC.el('div', { class: 'sc-top-block' });
        block.appendChild(SSHC.el('div', { class: 'sc-top-block-title' }, SSHC.icon(iconName, 13), SSHC.el('span', { text: title })));
        var list = SSHC.el('div', { class: 'sc-top-list' });
        if (!items || !items.length) {
            list.appendChild(SSHC.el('p', { class: 'sc-top-empty', text: '暂无失败记录' }));
        } else {
            var max = 1;
            items.forEach(function (it) { if ((it.count || 0) > max) max = it.count || 0; });
            items.slice(0, 5).forEach(function (it) {
                var value = kind === 'ip' ? (it.ip || '未知 IP') : (it.user || '未知账号');
                var btn = SSHC.el('button', {
                    type: 'button', class: 'sc-top-item', title: '在登录日志中筛选 ' + value,
                    onClick: function () {
                        var f = { status: 'failed' };
                        f[kind === 'ip' ? 'ip' : 'user'] = value;
                        navigateLogs(f);
                    }
                });
                var itemTop = SSHC.el('div', { class: 'sc-top-item-top' });
                itemTop.appendChild(SSHC.el('span', { class: 'sc-top-item-label', text: value }));
                itemTop.appendChild(SSHC.el('span', { class: 'sc-top-item-value', text: SSHC.formatCount(it.count || 0) + ' 次' }));
                btn.appendChild(itemTop);
                var bar = SSHC.el('span', { class: 'sc-top-bar' });
                bar.appendChild(SSHC.el('span', { class: 'sc-top-bar-fill', style: { width: Math.max(4, Math.round(((it.count || 0) / max) * 100)) + '%' } }));
                btn.appendChild(bar);
                list.appendChild(btn);
            });
        }
        block.appendChild(list);
        return block;
    }

    function renderLogPanel(data) {
        var logins = data.logins || {};
        var source = logins.source || {};
        var panel = SSHC.el('section', { class: 'sc-panel sc-log-panel', 'aria-label': '最近 24 小时登录尝试' });
        var head = SSHC.el('div', { class: 'sc-panel-head' });
        var heading = SSHC.el('div', { class: 'sc-panel-heading' });
        heading.appendChild(SSHC.el('div', { class: 'sc-panel-title' }, SSHC.icon('logs', 15), SSHC.el('span', { text: '登录尝试 · 最近 24 小时' })));
        head.appendChild(heading);
        var actions = SSHC.el('div', { class: 'sc-panel-actions' });
        actions.appendChild(SSHC.button({
            label: '打开登录日志', icon: 'arrow-right', variant: 'secondary', size: 'sm',
            onClick: function () { navigateLogs({ status: 'all' }); }
        }));
        head.appendChild(actions);
        panel.appendChild(head);

        var body = SSHC.el('div', { class: 'sc-log-overview' });
        if (!logins.available) {
            panel.appendChild(SSHC.el('div', { style: { padding: '0 18px 18px' } },
                SSHC.notice('warning', '暂无法统计登录尝试', joinNotes(source), SSHC.button({
                    label: '查看日志来源状态', icon: 'logs', variant: 'secondary', size: 'sm',
                    onClick: function () { navigateLogs({ status: 'all' }); }
                }))));
            return panel;
        }

        var total = logins.total_attempts || 0;
        var okCount = logins.success_attempts || 0;
        var failCount = logins.failed_attempts || 0;
        var totals = SSHC.el('div', { class: 'sc-log-totals' });
        var totalRow = SSHC.el('div', { class: 'sc-log-total-row' });
        totalRow.appendChild(SSHC.el('span', { class: 'sc-log-total-number', text: SSHC.formatCount(total) }));
        totalRow.appendChild(SSHC.el('span', { class: 'sc-log-total-label', text: '次认证尝试' }));
        totals.appendChild(totalRow);
        if (total > 0) {
            var okPct = Math.round((okCount / total) * 1000) / 10;
            var failPct = Math.round((failCount / total) * 1000) / 10;
            var bar = SSHC.el('div', { class: 'sc-log-ratio-bar', role: 'img', 'aria-label': '成功 ' + okCount + ' 次，失败 ' + failCount + ' 次' });
            bar.appendChild(SSHC.el('span', { class: 'sc-log-ratio-ok', style: { width: okPct + '%' } }));
            bar.appendChild(SSHC.el('span', { class: 'sc-log-ratio-fail', style: { width: failPct + '%' } }));
            totals.appendChild(bar);
        }
        var legend = SSHC.el('div', { class: 'sc-log-ratio-legend' });
        legend.appendChild(SSHC.el('span', {}, SSHC.el('span', { class: 'sc-legend-dot sc-legend-ok' }), SSHC.el('span', { text: '成功 ' + SSHC.formatCount(okCount) + ' 次' })));
        legend.appendChild(SSHC.el('span', {}, SSHC.el('span', { class: 'sc-legend-dot sc-legend-fail' }), SSHC.el('span', { text: '失败 ' + SSHC.formatCount(failCount) + ' 次' })));
        totals.appendChild(legend);
        body.appendChild(totals);

        var columns = SSHC.el('div', { class: 'sc-top-columns' });
        columns.appendChild(renderTopBlock('失败来源 IP', 'server', logins.top_ips || [], 'ip'));
        columns.appendChild(renderTopBlock('失败账号', 'user', logins.top_users || [], 'user'));
        body.appendChild(columns);
        panel.appendChild(body);

        var footText = '数据来源：' + (source.label || '未知来源') + (source.files && source.files.length ? ' · ' + source.files.join('、') : '');
        panel.appendChild(SSHC.el('div', { class: 'sc-panel-foot', text: footText }));
        return panel;
    }

    function render() {
        if (!state.mounted || !state.root) return;
        var root = state.root;
        SSHC.clear(root);
        state.refreshBtn = null;

        if (state.loading && !state.data) {
            root.appendChild(makeHeader(true));
            root.appendChild(buildSkeleton());
            return;
        }
        if (state.error && !state.data) {
            root.appendChild(makeHeader(false));
            var wrap = SSHC.el('div', { class: 'sc-panel' }, SSHC.errorState(state.error, function () { load(false); }));
            root.appendChild(wrap);
            return;
        }
        if (!state.data) return;

        root.appendChild(makeHeader(false));
        var lead = SSHC.el('div', { class: 'sc-overview-lead' });
        var mainCol = SSHC.el('div', { class: 'sc-overview-main' });
        mainCol.appendChild(renderSshdPanel(state.data.sshd));
        mainCol.appendChild(renderAccountMix(state.data));
        lead.appendChild(mainCol);
        root.appendChild(lead);
        root.appendChild(renderLogPanel(state.data));
    }

    function load(isRefresh) {
        var seq = ++state.seq;
        if (!isRefresh || !state.data) {
            state.loading = true;
            state.error = null;
            render();
        } else if (state.refreshBtn) {
            SSHC.setButtonBusy(state.refreshBtn, true, '刷新中');
        }
        SSHC.api('dashboard.get', {}).then(function (data) {
            if (seq !== state.seq || !state.mounted) return;
            state.data = data || {};
            state.loading = false;
            state.error = null;
            render();
        }).catch(function (err) {
            if (seq !== state.seq || !state.mounted) return;
            state.loading = false;
            if (state.data) {
                if (state.refreshBtn) SSHC.setButtonBusy(state.refreshBtn, false);
                SSHC.toast(SSHC.errorMessage(err), 'error');
            } else {
                state.error = SSHC.errorMessage(err);
                render();
            }
        });
    }

    function mount(root, ctx) {
        state.root = root;
        state.ctx = ctx;
        state.mounted = true;
        state.data = null;
        state.error = null;
        state.loading = true;
        state.seq += 1;
        load(false);
    }

    function unmount() {
        state.mounted = false;
        state.seq += 1;
        state.root = null;
    }

    SSHC.overview = { mount: mount, unmount: unmount };
})();
