/*!
 * SSH 管理中心 · 登录日志
 */
(function () {
    'use strict';

    var SSHC = window.SSHC;
    if (!SSHC) return;

    var RANGES = [
        { key: '1h', label: '1 小时' },
        { key: '24h', label: '24 小时' },
        { key: '7d', label: '7 天' },
        { key: '30d', label: '30 天' }
    ];
    var STATUSES = [
        { key: 'all', label: '全部' },
        { key: 'success', label: '成功' },
        { key: 'failed', label: '失败' }
    ];
    var DEFAULTS = { range: '24h', status: 'all', user: '', ip: '', keyword: '' };
    var RANGE_KEYS = { '1h': true, '24h': true, '7d': true, '30d': true };
    var STATUS_KEYS = { all: true, success: true, failed: true };
    var state = {
        root: null, ctx: null, mounted: false, seq: 0,
        filters: copyDefaults(), page: 1, pageSize: 50,
        data: null, loading: false, error: null, refreshing: false,
        silentBusy: false,
        auto: false, timer: null, lastLoaded: 0,
        exporting: false, exportNote: '', refreshIssue: '',
        expanded: {}, els: {}, textTimer: null
    };

    function copyDefaults() {
        return { range: DEFAULTS.range, status: DEFAULTS.status, user: '', ip: '', keyword: '' };
    }

    function normalizeFilters(input) {
        var out = copyDefaults();
        input = input || {};
        if (RANGE_KEYS[input.range]) out.range = input.range;
        if (STATUS_KEYS[input.status]) out.status = input.status;
        out.user = typeof input.user === 'string' ? input.user.trim() : '';
        out.ip = typeof input.ip === 'string' ? input.ip.trim() : '';
        out.keyword = typeof input.keyword === 'string' ? input.keyword.trim() : '';
        return out;
    }

    function hasActiveFilters() {
        return state.filters.range !== DEFAULTS.range || state.filters.status !== DEFAULTS.status ||
            state.filters.user !== '' || state.filters.ip !== '' || state.filters.keyword !== '';
    }

    function authLabel(auth) {
        var value = String(auth || '').toLowerCase();
        if (value === 'password') return '密码认证';
        if (value === 'publickey') return '公钥认证';
        if (value === 'keyboard-interactive/pam' || value === 'keyboard-interactive') return '键盘交互';
        if (value === 'gssapi-with-mic') return 'GSSAPI';
        if (value === 'none') return '无认证';
        return auth || '未知';
    }

    function rowKey(item) {
        return [item.ts, item.user, item.ip, item.port, item.raw].join('|');
    }

    function splitTime(text) {
        var value = String(text || '');
        var idx = value.indexOf(' ');
        if (idx < 0) return { date: '', time: value };
        return { date: value.slice(0, idx), time: value.slice(idx + 1) };
    }

    function notesText(source) {
        if (!source) return '';
        if (source.notes && source.notes.length) return source.notes.join('；');
        return '';
    }

    function sourceDisplay(source) {
        if (!source) return '未知来源';
        var parts = [];
        parts.push(source.label || (source.kind === 'journal' ? 'systemd journal' : '系统日志文件'));
        if (source.files && source.files.length) parts.push(source.files.join('、'));
        return parts.join(' · ');
    }

    function updateResetVisibility() {
        if (state.els.resetBtn) SSHC.setHidden(state.els.resetBtn, !hasActiveFilters());
    }

    function syncSegments() {
        var els = state.els;
        if (!els) return;
        if (els.rangeButtons) {
            RANGES.forEach(function (r) {
                if (els.rangeButtons[r.key]) {
                    els.rangeButtons[r.key].classList.toggle('is-active', state.filters.range === r.key);
                    els.rangeButtons[r.key].setAttribute('aria-pressed', state.filters.range === r.key ? 'true' : 'false');
                }
            });
        }
        if (els.statusButtons) {
            STATUSES.forEach(function (s) {
                if (els.statusButtons[s.key]) {
                    els.statusButtons[s.key].classList.toggle('is-active', state.filters.status === s.key);
                    els.statusButtons[s.key].setAttribute('aria-pressed', state.filters.status === s.key ? 'true' : 'false');
                }
            });
        }
    }

    function syncFilterControls() {
        var els = state.els;
        if (!els || !els.filterPanel) return;
        syncSegments();
        if (els.userInput) els.userInput.value = state.filters.user;
        if (els.ipInput) els.ipInput.value = state.filters.ip;
        if (els.keywordInput) els.keywordInput.value = state.filters.keyword;
        updateResetVisibility();
    }

    function updateSegmentButtonStates(buttons, activeKey) {
        // 保留给分段控件的通用更新（当前由 syncSegments 统一处理）。
        return buttons;
    }

    /* ------------------------------ 查询与加载 ------------------------------ */

    function queryParams() {
        var params = {
            range: state.filters.range,
            status: state.filters.status,
            page: state.page,
            page_size: state.pageSize
        };
        if (state.filters.user) params.user = state.filters.user;
        if (state.filters.ip) params.ip = state.filters.ip;
        if (state.filters.keyword) params.keyword = state.filters.keyword;
        return params;
    }

    function exportParams() {
        var params = { range: state.filters.range, status: state.filters.status };
        if (state.filters.user) params.user = state.filters.user;
        if (state.filters.ip) params.ip = state.filters.ip;
        if (state.filters.keyword) params.keyword = state.filters.keyword;
        return params;
    }

    function updateToolbarBusy() {
        var els = state.els;
        if (!els) return;
        var busyForUi = state.loading && !state.silentBusy;
        if (els.refreshBtn) SSHC.setButtonBusy(els.refreshBtn, busyForUi);
        if (els.exportBtn) {
            if (state.exporting) {
                SSHC.setButtonBusy(els.exportBtn, true, '导出中');
            } else {
                SSHC.setButtonBusy(els.exportBtn, false);
                var data = state.data;
                var can = !!data && !busyForUi && !state.error && data.source && data.source.available === true && (data.total_rows || 0) > 0;
                els.exportBtn.disabled = !can;
            }
        }
        if (els.tableHost) {
            var veil = state.loading && !state.silentBusy && !!state.data;
            els.tableHost.classList.toggle('sc-table-loading-veil', veil);
            els.tableHost.setAttribute('aria-busy', state.loading ? 'true' : 'false');
        }
    }

    function setTableSub(text) {
        if (state.els.tableSub) state.els.tableSub.textContent = text || '';
    }

    function updatedLabel() {
        var els = state.els;
        if (!els || !els.updated) return;
        if (!state.data || !state.data.source) {
            els.updated.textContent = '';
            els.updated.title = '';
            return;
        }
        var offset = state.data.window && state.data.window.offset_seconds !== undefined ? state.data.window.offset_seconds : 0;
        var generated = state.data.source.generated_at;
        if (!generated) {
            els.updated.textContent = '';
            return;
        }
        var text = SSHC.formatEpoch(generated, offset);
        var parts = text.split(' ');
        var shortText = parts.length > 1 ? parts[1] : text;
        els.updated.textContent = '更新于 ' + shortText;
        els.updated.title = '数据生成时间（服务器时间）：' + text;
    }

    function renderNotices() {
        var area = state.els.notices;
        if (!area) return;
        SSHC.clear(area);
        var data = state.data;
        var source = data && data.source ? data.source : null;
        if (source && source.available === false) {
            var text = notesText(source) || '未找到可读取的 SSH 登录日志来源。';
            area.appendChild(SSHC.notice('warning', '无法读取 SSH 登录日志', text));
        }
        if (state.refreshIssue) {
            area.appendChild(SSHC.notice('danger', '刷新失败，当前仍显示上一次结果', state.refreshIssue, SSHC.button({
                label: '重试', icon: 'refresh', variant: 'secondary', size: 'sm',
                disabled: state.loading,
                onClick: function () { load('keep', { manual: true }); }
            })));
        }
        if (state.exportNote) {
            area.appendChild(SSHC.notice('info', '导出说明', state.exportNote));
        }
    }

    function renderStatsSkeleton() {
        var stats = state.els.stats;
        SSHC.clear(stats);
        for (var i = 0; i < 3; i++) {
            stats.appendChild(SSHC.el('div', { class: 'sc-log-stat', style: { minHeight: '76px' } },
                SSHC.el('div', { style: { flex: '1' } }, SSHC.skeletonBlock(10, '52%'), SSHC.el('div', { style: { height: '9px' } }), SSHC.skeletonBlock(21, '32%')),
                SSHC.skeletonBlock(32, '32px')));
        }
    }

    function renderStats() {
        var stats = state.els.stats;
        SSHC.clear(stats);
        var data = state.data;
        var source = data && data.source ? data.source : null;
        var available = !!(data && source && source.available);
        var values = data && data.stats ? data.stats : {};
        var defs = [
            { key: 'success', label: '成功尝试', value: values.success_attempts, icon: 'check' },
            { key: 'danger', label: '失败尝试', value: values.failed_attempts, icon: 'alert' },
            { key: 'brand', label: '合计尝试', value: values.total_attempts, icon: 'logs' }
        ];
        defs.forEach(function (def) {
            var card = SSHC.el('div', { class: 'sc-log-stat is-' + def.key });
            var copy = SSHC.el('div', { class: 'sc-log-stat-copy' });
            copy.appendChild(SSHC.el('p', { class: 'sc-log-stat-label', text: def.label }));
            var valueText = available ? SSHC.formatCount(def.value || 0) : '—';
            copy.appendChild(SSHC.el('div', { class: 'sc-log-stat-value' + (available ? '' : ' is-empty'), text: valueText }));
            if (!available) copy.appendChild(SSHC.el('div', { class: 'sc-log-stat-foot', text: '来源不可用' }));
            card.appendChild(copy);
            card.appendChild(SSHC.el('span', { class: 'sc-log-stat-icon' }, SSHC.icon(def.icon, 17)));
            stats.appendChild(card);
        });
    }

    function buildHotBlock(title, items, kind) {
        var block = SSHC.el('div', { class: 'sc-hot-block' });
        var titleRow = SSHC.el('div', { class: 'sc-hot-block-title' }, SSHC.icon('alert', 13), SSHC.el('span', { text: title }));
        block.appendChild(titleRow);
        if (!items || !items.length) {
            block.appendChild(SSHC.el('p', { class: 'sc-hot-empty', text: '暂无失败记录' }));
            return block;
        }
        var max = 1;
        items.slice(0, 5).forEach(function (it) { if ((it.count || 0) > max) max = it.count || 0; });
        var list = SSHC.el('div', { class: 'sc-hot-list' });
        items.slice(0, 5).forEach(function (it, idx) {
            var value = kind === 'ip' ? (it.ip || '未知 IP') : (it.user || '未知账号');
            var btn = SSHC.el('button', {
                type: 'button', class: 'sc-hot-item', title: '只看该' + (kind === 'ip' ? '来源 IP' : '账号') + '的失败记录',
                onClick: function () { useHotFilter(kind, value); }
            });
            btn.appendChild(SSHC.el('span', { class: 'sc-hot-rank', text: '0' + (idx + 1) }));
            var main = SSHC.el('span', { class: 'sc-hot-main' });
            var labelRow = SSHC.el('span', { class: 'sc-hot-label-row' });
            labelRow.appendChild(SSHC.el('span', { class: 'sc-hot-label', text: value }));
            labelRow.appendChild(SSHC.el('span', { class: 'sc-hot-count', text: SSHC.formatCount(it.count || 0) + ' 次' }));
            main.appendChild(labelRow);
            var bar = SSHC.el('span', { class: 'sc-hot-bar' });
            bar.appendChild(SSHC.el('span', { class: 'sc-hot-bar-fill', style: { width: Math.max(4, Math.round(((it.count || 0) / max) * 100)) + '%' } }));
            main.appendChild(bar);
            btn.appendChild(main);
            list.appendChild(btn);
        });
        block.appendChild(list);
        return block;
    }

    function renderHot() {
        var hot = state.els.hot;
        SSHC.clear(hot);
        var data = state.data;
        var available = !!(data && data.source && data.source.available);
        if (!available) {
            hot.hidden = true;
            return;
        }
        var topIps = data.top_ips || [];
        var topUsers = data.top_users || [];
        if (!topIps.length && !topUsers.length) {
            hot.hidden = true;
            return;
        }
        hot.hidden = false;
        var head = SSHC.el('div', { class: 'sc-panel-head' });
        var heading = SSHC.el('div', { class: 'sc-panel-heading' });
        heading.appendChild(SSHC.el('div', { class: 'sc-panel-title' }, SSHC.icon('alert', 15), SSHC.el('span', { text: '失败尝试热点' })));

        head.appendChild(heading);
        hot.appendChild(head);
        var grid = SSHC.el('div', { class: 'sc-hot-grid' });
        grid.appendChild(buildHotBlock('来源 IP', topIps, 'ip'));
        grid.appendChild(buildHotBlock('账号', topUsers, 'user'));
        hot.appendChild(grid);
    }

    function renderStatsErrorPlaceholder() {
        SSHC.clear(state.els.stats);
    }

    function renderEmptyOrError() {
        var area = state.els.tableArea;
        var pager = state.els.pagerArea;
        SSHC.clear(pager);
        if (state.error) {
            SSHC.replace(area, SSHC.errorState(state.error, function () { load(state.data ? 'keep' : 'replace', { manual: true }); }));
            return true;
        }
        var data = state.data;
        var items = data && data.items ? data.items : [];
        if (items.length) return false;
        var source = data && data.source ? data.source : null;
        if (source && source.available === false) {
            SSHC.replace(area, SSHC.emptyState({
                icon: 'logs',
                title: '暂无可展示的登录记录',
                message: '未找到可读取的 SSH 登录日志来源。',
                action: SSHC.button({ label: '重新读取', icon: 'refresh', variant: 'secondary', size: 'sm', onClick: function () { load('replace'); } })
            }));
            return true;
        }
        if (hasActiveFilters()) {
            SSHC.replace(area, SSHC.emptyState({
                icon: 'filter',
                title: '没有符合条件的登录记录',
                action: SSHC.button({ label: '重置筛选', icon: 'rotate-ccw', variant: 'secondary', size: 'sm', onClick: function () { resetFilters(); } })
            }));
        } else {
            SSHC.replace(area, SSHC.emptyState({
                icon: 'logs',
                title: '这段时间没有 SSH 登录记录',
                action: SSHC.button({ label: '查看 7 天', icon: 'clock', variant: 'secondary', size: 'sm', onClick: function () { setRangeFromEmpty('7d'); } })
            }));
        }
        return true;
    }

    function setRangeFromEmpty(range) {
        state.filters.range = range;
        state.page = 1;
        state.expanded = {};
        state.exportNote = '';
        syncSegments();
        updateResetVisibility();
        load('replace');
    }

    function toggleExpanded(key) {
        if (state.expanded[key]) delete state.expanded[key];
        else state.expanded[key] = true;
        renderTableAndPager();
        if (!state.els.tableArea) return;
        var buttons = state.els.tableArea.querySelectorAll('.sc-log-expand');
        for (var i = 0; i < buttons.length; i++) {
            if (buttons[i].dataset.logKey === key) {
                try { buttons[i].focus({ preventScroll: true }); } catch (e) { /* noop */ }
                break;
            }
        }
    }

    function copyRaw(text) {
        SSHC.copyText(text).then(function () {
            SSHC.toast('已复制原始日志行', 'success');
        }).catch(function () {
            SSHC.toast('复制失败，请手动选择文本复制。', 'error');
        });
    }

    function buildLogRow(item) {
        var key = rowKey(item);
        var expanded = !!state.expanded[key];
        var tr = SSHC.el('tr');

        var timeCell = SSHC.el('td');
        var split = splitTime(item.time);
        var timeBox = SSHC.el('div', { class: 'sc-log-time', title: item.time || '' });
        timeBox.appendChild(SSHC.el('span', { class: 'sc-log-time-main', text: split.time || '—' }));
        if (split.date) timeBox.appendChild(SSHC.el('span', { class: 'sc-log-time-sub', text: split.date }));
        timeCell.appendChild(timeBox);
        tr.appendChild(timeCell);

        var resultCell = SSHC.el('td');
        var resultWrap = SSHC.el('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '4px' } });
        var statusLabel = item.status === 'success' ? '成功' : '失败';
        resultWrap.appendChild(SSHC.badge(statusLabel, item.status === 'success' ? 'success' : 'danger', item.status === 'success' ? 'check' : 'x'));
        if ((item.repeat || 1) > 1) resultWrap.appendChild(SSHC.el('span', { class: 'sc-log-repeat', text: '合并 ' + item.repeat + ' 次', title: 'rsyslog 重复消息计数，统计尝试次数按 ' + item.repeat + ' 计' }));
        resultCell.appendChild(resultWrap);
        tr.appendChild(resultCell);

        var userCell = SSHC.el('td');
        var accountBox = SSHC.el('div', { class: 'sc-log-account' });
        accountBox.appendChild(SSHC.el('span', { class: 'sc-log-user', text: item.user || '—' }));
        if (item.invalid_user) accountBox.appendChild(SSHC.badge('无效用户', 'warning'));
        userCell.appendChild(accountBox);
        tr.appendChild(userCell);

        var ipCell = SSHC.el('td');
        var ipBox = SSHC.el('div', { class: 'sc-log-ip' });
        ipBox.appendChild(SSHC.el('span', { class: 'sc-log-ip-main', text: item.ip || '—' }));
        if (item.port !== undefined && item.port !== null && item.port !== '') {
            ipBox.appendChild(SSHC.el('span', { class: 'sc-log-ip-port', text: '端口 ' + item.port }));
        }
        ipCell.appendChild(ipBox);
        tr.appendChild(ipCell);

        var authCell = SSHC.el('td');
        var authBox = SSHC.el('div', { class: 'sc-log-auth' });
        authBox.appendChild(SSHC.el('span', { class: 'sc-log-auth-main', text: authLabel(item.auth) }));
        if (item.fingerprint) authBox.appendChild(SSHC.el('span', { class: 'sc-log-auth-sub', text: '密钥 ' + item.fingerprint, title: item.fingerprint }));
        authCell.appendChild(authBox);
        tr.appendChild(authCell);

        var actionCell = SSHC.el('td', { class: 'sc-cell-actions' });
        var expandBtn = SSHC.el('button', {
            type: 'button', class: 'sc-log-expand', dataset: { logKey: key },
            'aria-expanded': expanded ? 'true' : 'false',
            'aria-label': (expanded ? '收起 ' : '展开 ') + (item.user || '未知账号') + ' 的原始记录',
            onClick: function () { toggleExpanded(key); }
        }, SSHC.el('span', { text: expanded ? '收起原文' : '查看原文' }), SSHC.icon('chevron-right', 13));
        actionCell.appendChild(expandBtn);
        tr.appendChild(actionCell);

        if (!expanded) return [tr];
        var detailTr = SSHC.el('tr', { class: 'sc-log-row-detail' });
        var detailTd = SSHC.el('td', { colspan: '6' });
        var rawBox = SSHC.el('div', { class: 'sc-log-raw' });
        var rawHead = SSHC.el('div', { class: 'sc-log-raw-head' });
        rawHead.appendChild(SSHC.el('span', { text: '服务器原始日志行（已解析为上方结构化字段）' }));
        rawHead.appendChild(SSHC.button({
            label: '复制原文', icon: 'copy', variant: 'ghost', size: 'sm',
            onClick: function () { copyRaw(item.raw || ''); }
        }));
        rawBox.appendChild(rawHead);
        rawBox.appendChild(SSHC.el('pre', { class: 'sc-log-raw-pre', text: item.raw || '（无原始内容）' }));
        detailTd.appendChild(rawBox);
        detailTr.appendChild(detailTd);
        return [tr, detailTr];
    }

    function renderTableAndPager() {
        var area = state.els.tableArea;
        var pagerArea = state.els.pagerArea;
        if (!area || !pagerArea) return;
        SSHC.clear(area);
        SSHC.clear(pagerArea);
        if (renderEmptyOrError()) {
            updateToolbarBusy();
            return;
        }
        var data = state.data;
        var wrap = SSHC.el('div', { class: 'sc-table-wrap sc-table-wrap-flush' });
        var table = SSHC.el('table', { class: 'sc-table sc-table-logs' });
        var thead = SSHC.el('thead', {}, SSHC.el('tr', {},
            SSHC.el('th', { text: '时间（服务器）' }),
            SSHC.el('th', { text: '结果' }),
            SSHC.el('th', { text: '账号' }),
            SSHC.el('th', { text: '来源 IP' }),
            SSHC.el('th', { text: '认证方式' }),
            SSHC.el('th', { class: 'sc-cell-actions', text: '原始记录' })
        ));
        var tbody = SSHC.el('tbody');
        (data.items || []).forEach(function (item) {
            buildLogRow(item).forEach(function (row) { tbody.appendChild(row); });
        });
        table.appendChild(thead);
        table.appendChild(tbody);
        wrap.appendChild(table);
        area.appendChild(wrap);

        var pager = SSHC.pagination({
            page: data.page || state.page,
            pageSize: data.page_size || state.pageSize,
            total: data.total_rows || 0,
            pageSizes: [20, 50, 100],
            onPage: function (next) {
                if (state.loading) return;
                state.page = next;
                state.expanded = {};
                state.exportNote = '';
                load('replace');
            },
            onPageSize: function (nextSize) {
                if (state.loading) return;
                state.pageSize = nextSize;
                state.page = 1;
                state.expanded = {};
                state.exportNote = '';
                load('replace');
            }
        });
        pagerArea.appendChild(pager);
        updateToolbarBusy();
    }

    function renderTableSub() {
        var data = state.data;
        if (!data || !data.source) {
            setTableSub(state.error ? '读取失败' : (state.loading ? '读取中…' : ''));
            return;
        }
        var source = data.source;
        setTableSub(source.available ? '来源：' + sourceDisplay(source) : '日志来源不可用');
    }

    function renderDynamic() {
        if (!state.mounted) return;
        renderNotices();
        renderStats();
        renderHot();
        renderTableAndPager();
        renderTableSub();
        updatedLabel();
        updateResetVisibility();
        updateToolbarBusy();
    }

    function renderLoading() {
        renderNotices();
        renderStatsSkeleton();
        if (state.els.hot) {
            SSHC.clear(state.els.hot);
            state.els.hot.hidden = true;
        }
        if (state.els.tableArea) SSHC.replace(state.els.tableArea, SSHC.skeletonTable(7, 5));
        if (state.els.pagerArea) SSHC.clear(state.els.pagerArea);
        setTableSub('读取中…');
        if (state.els.updated) { state.els.updated.textContent = ''; state.els.updated.title = ''; }
        updateToolbarBusy();
    }

    function load(mode, options) {
        options = options || {};
        if (state.loading && (options.auto || options.manual || mode === 'keep')) {
            if (options.auto) return;
        }
        var replace = mode !== 'keep' || !state.data;
        if (state.loading && options.manual && !replace) {
            // 刷新按钮在加载中应无效。
            return;
        }
        if (state.loading && !replace && !options.auto) return;
        var seq = ++state.seq;
        state.loading = true;
        state.refreshing = !replace;
        state.silentBusy = !!options.auto && !replace;
        if (replace) {
            state.data = null;
            state.error = null;
            state.refreshIssue = '';
            state.exportNote = '';
            state.exporting = false;
            renderLoading();
        } else {
            updateToolbarBusy();
        }
        SSHC.api('logs.query', queryParams()).then(function (data) {
            if (seq !== state.seq || !state.mounted) return;
            data = data || {};
            var total = Number(data.total_rows) || 0;
            var pageSize = Number(data.page_size) || state.pageSize;
            var pages = Math.max(1, Math.ceil(total / pageSize));
            var actualPage = Number(data.page) || state.page;
            if (actualPage > pages) {
                state.page = pages;
                state.loading = false;
                state.data = null;
                load('replace');
                return;
            }
            state.page = actualPage;
            state.data = data;
            state.loading = false;
            state.refreshing = false;
            state.silentBusy = false;
            state.error = null;
            state.refreshIssue = '';
            state.lastLoaded = Date.now();
            renderDynamic();
        }).catch(function (err) {
            if (seq !== state.seq || !state.mounted) return;
            state.loading = false;
            state.refreshing = false;
            state.silentBusy = false;
            var message = SSHC.errorMessage(err);
            if (state.data) {
                if (!options.auto) state.refreshIssue = message;
                else state.refreshIssue = message;
                renderNotices();
                updateToolbarBusy();
            } else {
                state.error = message;
                renderDynamic();
            }
        });
    }

    function applyFilterChange() {
        if (state.textTimer) { clearTimeout(state.textTimer); state.textTimer = null; }
        state.page = 1;
        state.expanded = {};
        state.exportNote = '';
        state.refreshIssue = '';
        updateResetVisibility();
        load('replace');
    }

    function setSegmentFilter(name, value) {
        if (state.filters[name] === value) return;
        state.filters[name] = value;
        syncSegments();
        if (name === 'range' || name === 'status') {
            // 时间范围或结果切换后，当前账号 / IP / 关键字仍然保留。
            applyFilterChange();
        } else {
            applyFilterChange();
        }
    }

    function applyTextFilters() {
        if (state.textTimer) { clearTimeout(state.textTimer); state.textTimer = null; }
        var els = state.els;
        if (!els) return;
        var nextUser = els.userInput ? els.userInput.value.trim() : state.filters.user;
        var nextIp = els.ipInput ? els.ipInput.value.trim() : state.filters.ip;
        var nextKeyword = els.keywordInput ? els.keywordInput.value.trim() : state.filters.keyword;
        if (nextUser === state.filters.user && nextIp === state.filters.ip && nextKeyword === state.filters.keyword) return;
        state.filters.user = nextUser;
        state.filters.ip = nextIp;
        state.filters.keyword = nextKeyword;
        applyFilterChange();
    }

    function scheduleTextApply() {
        if (state.textTimer) clearTimeout(state.textTimer);
        state.textTimer = setTimeout(function () {
            state.textTimer = null;
            applyTextFilters();
        }, 380);
    }

    function resetFilters() {
        if (state.textTimer) { clearTimeout(state.textTimer); state.textTimer = null; }
        state.filters = copyDefaults();
        state.page = 1;
        state.expanded = {};
        state.exportNote = '';
        state.refreshIssue = '';
        syncFilterControls();
        load('replace');
    }

    function useHotFilter(kind, value) {
        state.filters.status = 'failed';
        state.filters.user = kind === 'user' ? value : '';
        state.filters.ip = kind === 'ip' ? value : '';
        state.filters.keyword = '';
        state.page = 1;
        state.expanded = {};
        state.exportNote = '';
        state.refreshIssue = '';
        if (state.textTimer) { clearTimeout(state.textTimer); state.textTimer = null; }
        syncFilterControls();
        load('replace');
    }

    function onFilterInputKeydown(event) {
        if (event.key === 'Enter') {
            event.preventDefault();
            applyTextFilters();
        }
    }

    /* ------------------------------ 导出 ------------------------------ */

    function triggerDownload(filename, content) {
        var blob = new Blob([content], { type: 'text/csv;charset=utf-8' });
        var url = URL.createObjectURL(blob);
        var link = document.createElement('a');
        link.href = url;
        link.download = filename;
        link.style.display = 'none';
        document.body.appendChild(link);
        link.click();
        setTimeout(function () {
            if (link.parentNode) link.parentNode.removeChild(link);
            URL.revokeObjectURL(url);
        }, 1500);
    }

    function exportCsv() {
        if (state.exporting || state.loading || !state.data || !state.data.source || !state.data.source.available) return;
        state.exporting = true;
        state.exportNote = '';
        updateToolbarBusy();
        SSHC.api('logs.export', exportParams()).then(function (res) {
            if (!state.mounted) return;
            state.exporting = false;
            res = res || {};
            var content = typeof res.content === 'string' ? res.content : '';
            var filename = res.filename || 'ssh-login.csv';
            triggerDownload(filename, content);
            var notes = [];
            if (res.row_count !== undefined) notes.push('已导出 ' + SSHC.formatCount(res.row_count) + ' 条记录');
            state.exportNote = notes.join('；') || '导出完成';
            renderNotices();
            updateToolbarBusy();
            SSHC.toast('CSV 已生成，请查看浏览器下载。', 'success');
        }).catch(function (err) {
            state.exporting = false;
            if (!state.mounted) return;
            updateToolbarBusy();
            SSHC.toast(SSHC.errorMessage(err), 'error');
        });
    }

    /* ------------------------------ 自动刷新与生命周期 ------------------------------ */

    function stopTimer() {
        if (state.timer) {
            clearInterval(state.timer);
            state.timer = null;
        }
    }

    function startTimer() {
        stopTimer();
        if (!state.auto || !state.mounted) return;
        state.timer = setInterval(function () {
            if (!state.mounted || !state.auto || document.hidden || state.loading || !state.data) return;
            load('keep', { auto: true });
        }, 15000);
    }

    document.addEventListener('visibilitychange', function () {
        if (document.hidden || !state.mounted || !state.auto || state.loading || !state.data) return;
        if (Date.now() - state.lastLoaded >= 15000) load('keep', { auto: true });
    });

    /* ------------------------------ 界面搭建 ------------------------------ */

    function buildSegmentGroup(options, current, onSelect, storage, ariaLabel) {
        var group = SSHC.el('div', { class: 'sc-segmented', role: 'group' });
        if (ariaLabel) group.setAttribute('aria-label', ariaLabel);
        options.forEach(function (opt) {
            var btn = SSHC.el('button', {
                type: 'button', class: 'sc-seg' + (opt.key === current ? ' is-active' : ''),
                'aria-pressed': opt.key === current ? 'true' : 'false',
                onClick: function () { onSelect(opt.key); }
            }, SSHC.el('span', { text: opt.label }));
            storage[opt.key] = btn;
            group.appendChild(btn);
        });
        return group;
    }

    function buildFilterPanel() {
        var els = state.els;
        var panel = SSHC.el('section', { class: 'sc-filter-panel', 'aria-label': '日志筛选' });
        els.rangeButtons = {};
        els.statusButtons = {};

        var row1 = SSHC.el('div', { class: 'sc-filter-row' });
        row1.appendChild(buildSegmentGroup(RANGES, state.filters.range, function (value) { setSegmentFilter('range', value); }, els.rangeButtons, '时间范围'));
        row1.appendChild(buildSegmentGroup(STATUSES, state.filters.status, function (value) { setSegmentFilter('status', value); }, els.statusButtons, '登录结果'));
        panel.appendChild(row1);

        var row2 = SSHC.el('div', { class: 'sc-filter-row' });
        var inputs = SSHC.el('div', { class: 'sc-filter-inputs' });
        var userInput = SSHC.el('input', {
            type: 'text', class: 'sc-input sc-filter-field', placeholder: '账号',
            autocomplete: 'off', autocapitalize: 'off', spellcheck: false, 'aria-label': '按账号精确筛选'
        });
        var ipInput = SSHC.el('input', {
            type: 'text', class: 'sc-input sc-filter-field', placeholder: '来源 IP',
            autocomplete: 'off', autocapitalize: 'off', spellcheck: false, 'aria-label': '按来源 IP 精确筛选'
        });
        var keywordWrap = SSHC.el('div', { class: 'sc-search sc-filter-field sc-filter-wide' });
        keywordWrap.appendChild(SSHC.icon('search', 15));
        var keywordInput = SSHC.el('input', {
            type: 'text', class: 'sc-input', placeholder: '关键字',
            autocomplete: 'off', spellcheck: false, 'aria-label': '按原始日志关键字包含筛选'
        });
        keywordWrap.appendChild(keywordInput);
        userInput.value = state.filters.user;
        ipInput.value = state.filters.ip;
        keywordInput.value = state.filters.keyword;
        els.userInput = userInput;
        els.ipInput = ipInput;
        els.keywordInput = keywordInput;
        [userInput, ipInput, keywordInput].forEach(function (input) {
            input.addEventListener('input', function () {
                updateResetVisibility();
                scheduleTextApply();
            });
            input.addEventListener('keydown', onFilterInputKeydown);
        });
        inputs.appendChild(userInput);
        inputs.appendChild(ipInput);
        inputs.appendChild(keywordWrap);
        row2.appendChild(inputs);
        row2.appendChild(SSHC.el('span', { class: 'sc-filter-spacer' }));
        var resetBtn = SSHC.button({
            label: '重置筛选', icon: 'rotate-ccw', variant: 'ghost', size: 'sm',
            onClick: function () { resetFilters(); }
        });
        els.resetBtn = resetBtn;
        row2.appendChild(resetBtn);
        panel.appendChild(row2);
        els.filterPanel = panel;
        updateResetVisibility();
        return panel;
    }

    function buildShell() {
        var root = state.root;
        SSHC.clear(root);
        state.els = {};

        var els = state.els;
        var autoLabel = SSHC.el('label', { class: 'sc-auto-refresh', title: '开启后每 15 秒刷新当前筛选结果；页面不可见时暂停。' });
        var autoInput = SSHC.el('input', { type: 'checkbox', role: 'switch', 'aria-label': '自动刷新（每 15 秒）' });
        autoInput.checked = state.auto;
        autoLabel.appendChild(autoInput);
        autoLabel.appendChild(SSHC.el('span', { class: 'sc-switch-track', 'aria-hidden': 'true' }));
        autoLabel.appendChild(SSHC.el('span', { text: '自动刷新' }));
        autoInput.addEventListener('change', function () {
            state.auto = autoInput.checked;
            startTimer();
            if (state.auto && state.mounted && !state.loading && state.data) {
                load('keep', { auto: false });
            }
        });
        els.autoInput = autoInput;

        var refreshBtn = SSHC.iconButton({
            icon: 'refresh', label: '刷新当前筛选结果',
            onClick: function () { load('keep', { manual: true }); }
        });
        els.refreshBtn = refreshBtn;
        var exportBtn = SSHC.button({ label: '导出 CSV', icon: 'download', variant: 'secondary', onClick: exportCsv });
        exportBtn.disabled = true;
        els.exportBtn = exportBtn;

        root.appendChild(SSHC.pageHeader({

            title: '登录日志',

            actions: [autoLabel, refreshBtn, exportBtn]
        }));

        els.notices = SSHC.el('div', { class: 'sc-log-notices', 'aria-live': 'polite' });
        root.appendChild(els.notices);

        els.stats = SSHC.el('div', { class: 'sc-log-stats', 'aria-label': '登录尝试统计' });
        root.appendChild(els.stats);

        var hot = SSHC.el('section', { class: 'sc-panel sc-log-hot', 'aria-label': '失败尝试热点', hidden: true });
        root.appendChild(hot);
        els.hot = hot;

        root.appendChild(buildFilterPanel());

        var panel = SSHC.el('section', { class: 'sc-panel', 'aria-label': 'SSH 认证记录' });
        var head = SSHC.el('div', { class: 'sc-panel-head' });
        var heading = SSHC.el('div', { class: 'sc-panel-heading', style: { minWidth: '0' } });
        heading.appendChild(SSHC.el('div', { class: 'sc-panel-title' }, SSHC.icon('logs', 15), SSHC.el('span', { text: '认证记录' })));
        var tableSub = SSHC.el('p', { class: 'sc-panel-sub', text: '' });
        els.tableSub = tableSub;
        heading.appendChild(tableSub);
        head.appendChild(heading);
        var updated = SSHC.el('span', { class: 'sc-updated' });
        els.updated = updated;
        head.appendChild(SSHC.el('div', { class: 'sc-panel-actions' }, updated));
        panel.appendChild(head);

        var tableHost = SSHC.el('div', { class: 'sc-log-table-host' });
        els.tableHost = tableHost;
        els.tableArea = SSHC.el('div');
        els.pagerArea = SSHC.el('div', { class: 'sc-log-pagination' });
        tableHost.appendChild(els.tableArea);
        tableHost.appendChild(els.pagerArea);
        panel.appendChild(tableHost);
        root.appendChild(panel);

        syncSegments();
        syncFilterControls();
    }

    function mount(root, ctx, options) {
        state.root = root;
        state.ctx = ctx;
        state.mounted = true;
        state.seq += 1;
        state.loading = false;
        state.refreshing = false;
        state.error = null;
        var external = options && options.filters ? normalizeFilters(options.filters) : null;
        if (external) {
            state.filters = external;
            state.page = 1;
            state.expanded = {};
            state.exportNote = '';
            state.refreshIssue = '';
            state.data = null;
            state.page = state.page || 1;
        }
        if (state.textTimer) { clearTimeout(state.textTimer); state.textTimer = null; }
        buildShell();
        startTimer();
        if (state.data) {
            // 保留上次查看的结果，进入视图时在后台校验并刷新。
            renderDynamic();
            load('keep', { auto: false });
        } else {
            load('replace');
        }
    }

    function unmount() {
        state.mounted = false;
        state.seq += 1;
        stopTimer();
        if (state.textTimer) { clearTimeout(state.textTimer); state.textTimer = null; }
        state.loading = false;
        state.refreshing = false;
        state.silentBusy = false;
        state.exporting = false;
        state.root = null;
        state.els = {};
        state.ctx = null;
    }

    SSHC.logs = { mount: mount, unmount: unmount };
})();
