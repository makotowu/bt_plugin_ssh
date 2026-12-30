/*!
 * SSH 管理中心 · 操作记录
 */
(function () {
    'use strict';

    var SSHC = window.SSHC;
    if (!SSHC) return;

    var state = {
        root: null, ctx: null, mounted: false, seq: 0,
        search: '', page: 1, pageSize: 20,
        data: null, loading: true, error: null,
        listArea: null, pagerArea: null, searchInput: null, clearBtn: null, refreshBtn: null
    };

    function resultTone(result) {
        if (result === 'success') return 'success';
        if (result === 'partial') return 'warning';
        if (result === 'failed') return 'danger';
        return 'neutral';
    }

    function resultLabel(item) {
        if (item.result_label) return item.result_label;
        if (item.result === 'success') return '成功';
        if (item.result === 'partial') return '部分成功';
        if (item.result === 'failed') return '失败';
        return item.result || '未知';
    }

    function buildRow(item) {
        var tr = SSHC.el('tr');
        tr.appendChild(SSHC.el('td', {}, SSHC.el('span', { class: 'sc-log-time-main sc-num', text: item.time || '' })));

        var actorCell = SSHC.el('td');
        var actor = SSHC.el('div', { class: 'sc-actor-cell' });
        var name = SSHC.el('span', { class: 'sc-actor-name' }, SSHC.icon('user', 13), SSHC.el('span', { text: item.actor || 'system' }));
        actor.appendChild(name);
        if (item.client_ip) actor.appendChild(SSHC.el('span', { class: 'sc-actor-ip', text: item.client_ip }));
        actorCell.appendChild(actor);
        tr.appendChild(actorCell);

        tr.appendChild(SSHC.el('td', {}, SSHC.el('span', { class: 'sc-audit-action', text: item.action_label || item.action || '—' })));
        tr.appendChild(SSHC.el('td', {}, SSHC.el('span', { class: 'sc-audit-target', text: item.target || '—' })));
        tr.appendChild(SSHC.el('td', {}, SSHC.badge(resultLabel(item), resultTone(item.result))));
        tr.appendChild(SSHC.el('td', {}, SSHC.el('div', { class: 'sc-audit-msg', text: item.message || '—' })));
        return tr;
    }

    function renderList() {
        if (!state.mounted) return;
        var area = state.listArea;
        if (!area) return;
        SSHC.clear(area);
        SSHC.clear(state.pagerArea);

        if (state.loading) {
            SSHC.replace(area, SSHC.skeletonTable(6, 5));
            return;
        }
        if (state.error) {
            SSHC.replace(area, SSHC.errorState(state.error, function () { load(false); }));
            return;
        }
        var data = state.data || {};
        var items = data.items || [];
        if (!items.length) {
            var filtered = !!state.search;
            SSHC.replace(area, SSHC.emptyState({
                icon: filtered ? 'search' : 'audit',
                title: filtered ? '没有符合条件的操作记录' : '还没有操作记录',
                action: filtered ? SSHC.button({
                    label: '清空搜索', variant: 'secondary', size: 'sm',
                    onClick: function () {
                        state.search = '';
                        state.page = 1;
                        if (state.searchInput) state.searchInput.value = '';
                        updateClear();
                        load(false);
                        if (state.searchInput) state.searchInput.focus();
                    }
                }) : null
            }));
            return;
        }

        var wrap = SSHC.el('div', { class: 'sc-table-wrap sc-table-wrap-flush' });
        var table = SSHC.el('table', { class: 'sc-table sc-table-audit' });
        table.appendChild(SSHC.el('thead', {}, SSHC.el('tr', {},
            SSHC.el('th', { text: '时间' }),
            SSHC.el('th', { text: '操作人' }),
            SSHC.el('th', { text: '动作' }),
            SSHC.el('th', { text: '目标账号' }),
            SSHC.el('th', { text: '结果' }),
            SSHC.el('th', { text: '说明' })
        )));
        var tbody = SSHC.el('tbody');
        items.forEach(function (item) { tbody.appendChild(buildRow(item)); });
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
                load(false);
            },
            onPageSize: function (nextSize) {
                if (state.loading) return;
                state.pageSize = nextSize;
                state.page = 1;
                load(false);
            }
        });
        state.pagerArea.appendChild(pager);
    }

    function updateClear() {
        if (!state.clearBtn) return;
        SSHC.setHidden(state.clearBtn, !(state.searchInput && state.searchInput.value));
    }

    function load(keepFocus) {
        var seq = ++state.seq;
        state.loading = true;
        state.error = null;
        if (state.refreshBtn) SSHC.setButtonBusy(state.refreshBtn, true);
        renderList();
        var params = { page: state.page, page_size: state.pageSize };
        if (state.search) params.keyword = state.search;
        SSHC.api('audit.list', params).then(function (data) {
            if (seq !== state.seq || !state.mounted) return;
            state.data = data || {};
            state.loading = false;
            state.error = null;
            if (state.refreshBtn) SSHC.setButtonBusy(state.refreshBtn, false);
            renderList();
        }).catch(function (err) {
            if (seq !== state.seq || !state.mounted) return;
            state.loading = false;
            state.error = SSHC.errorMessage(err);
            if (state.refreshBtn) SSHC.setButtonBusy(state.refreshBtn, false);
            renderList();
        });
    }

    var debouncedSearch = SSHC.debounce(function () {
        if (!state.mounted) return;
        state.search = state.searchInput ? state.searchInput.value.trim() : '';
        state.page = 1;
        load(true);
    }, 300);

    function buildShell() {
        var root = state.root;
        SSHC.clear(root);

        var refreshBtn = SSHC.iconButton({
            icon: 'refresh', label: '刷新操作记录',
            onClick: function () { if (state.loading) return; load(false); }
        });
        state.refreshBtn = refreshBtn;
        root.appendChild(SSHC.pageHeader({

            title: '操作记录',

            actions: [refreshBtn]
        }));

        var toolbar = SSHC.el('div', { class: 'sc-toolbar sc-audit-toolbar' });
        var group = SSHC.el('div', { class: 'sc-toolbar-group', style: { flex: '1 1 auto' } });
        var search = SSHC.el('div', { class: 'sc-search' });
        search.appendChild(SSHC.icon('search', 15));
        var input = SSHC.el('input', {
            type: 'search', class: 'sc-input', placeholder: '搜索操作记录',
            autocomplete: 'off', spellcheck: false, 'aria-label': '搜索操作记录'
        });
        input.value = state.search;
        state.searchInput = input;
        var clearBtn = SSHC.iconButton({
            icon: 'x', label: '清空搜索', size: 14, className: 'sc-search-clear',
            onClick: function () {
                input.value = '';
                state.search = '';
                state.page = 1;
                updateClear();
                load(false);
                input.focus();
            }
        });
        state.clearBtn = clearBtn;
        search.appendChild(input);
        search.appendChild(clearBtn);
        group.appendChild(search);
        toolbar.appendChild(group);
        var count = SSHC.el('span', { class: 'sc-toolbar-count' });
        toolbar.appendChild(count);
        state.countNode = count;

        input.addEventListener('input', function () {
            updateClear();
            debouncedSearch();
        });
        input.addEventListener('keydown', function (event) {
            if (event.key === 'Enter') {
                event.preventDefault();
                state.search = input.value.trim();
                state.page = 1;
                load(false);
            }
        });
        updateClear();
        root.appendChild(toolbar);

        var panel = SSHC.el('section', { class: 'sc-panel', 'aria-label': '操作记录列表' });
        state.listArea = SSHC.el('div');
        state.pagerArea = SSHC.el('div');
        panel.appendChild(state.listArea);
        panel.appendChild(state.pagerArea);
        root.appendChild(panel);
    }

    function updateCount() {
        if (!state.countNode) return;
        if (state.loading || state.error || !state.data) {
            state.countNode.textContent = '';
        } else {
            state.countNode.textContent = '共 ' + SSHC.formatCount(state.data.total || 0) + ' 条记录';
        }
    }

    var originalRenderList = renderList;
    // 在每次渲染后同步计数，避免工具栏重建。
    renderList = function () {
        originalRenderList();
        updateCount();
    };

    function mount(root, ctx) {
        state.root = root;
        state.ctx = ctx;
        state.mounted = true;
        state.loading = true;
        state.error = null;
        state.seq += 1;
        buildShell();
        load(false);
    }

    function unmount() {
        state.mounted = false;
        state.seq += 1;
        state.root = null;
        state.listArea = null;
        state.pagerArea = null;
        state.searchInput = null;
        state.clearBtn = null;
        state.refreshBtn = null;
        state.countNode = null;
    }

    SSHC.audit = { mount: mount, unmount: unmount };
})();
