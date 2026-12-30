#!/usr/bin/env node
/**
 * SSH 管理中心 · 预览界面 CDP 自检（仅开发用）
 * 前置：已运行 node tests/ui/mock-server.mjs（默认 http://127.0.0.1:8787）
 * 用法：node tests/ui/check-ui.mjs
 * 可选环境变量：SSHC_MOCK_URL、CHROME_BIN、SSHC_SHOT_DIR
 * 不依赖 puppeteer/playwright，使用 Node 内置 WebSocket 与 Chrome DevTools Protocol。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE_URL = (process.env.SSHC_MOCK_URL || 'http://127.0.0.1:8787').replace(/\/+$/, '');
const SHOT_DIR = process.env.SSHC_SHOT_DIR || path.join(__dirname, 'shots');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function findChrome() {
    const candidates = [
        process.env.CHROME_BIN,
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'
    ].filter(Boolean);
    return candidates.find((p) => fs.existsSync(p)) || '';
}

class Cdp {
    constructor(url) {
        this.ws = new WebSocket(url);
        this.nextId = 1;
        this.pending = new Map();
        this.handlers = new Map();
        this.closed = false;
    }
    open() {
        return new Promise((resolve, reject) => {
            this.ws.addEventListener('open', () => resolve());
            this.ws.addEventListener('error', () => reject(new Error('无法连接 Chrome 调试端口')));
            this.ws.addEventListener('message', (event) => {
                let msg;
                try { msg = JSON.parse(String(event.data)); } catch (e) { return; }
                if (msg.id) {
                    const pending = this.pending.get(msg.id);
                    if (!pending) return;
                    this.pending.delete(msg.id);
                    if (msg.error) pending.reject(new Error(msg.error.message || 'CDP 错误'));
                    else pending.resolve(msg.result);
                } else if (msg.method) {
                    const handlers = this.handlers.get(msg.method) || [];
                    handlers.forEach((fn) => { try { fn(msg.params); } catch (e) { /* noop */ } });
                }
            });
            this.ws.addEventListener('close', () => { this.closed = true; });
        });
    }
    send(method, params) {
        if (this.closed) return Promise.reject(new Error('Chrome 已关闭'));
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
            this.ws.send(JSON.stringify({ id, method, params: params || {} }));
        });
    }
    on(method, fn) {
        if (!this.handlers.has(method)) this.handlers.set(method, []);
        this.handlers.get(method).push(fn);
    }
}

async function fetchJson(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
}

const PAGE_HELPERS = String.raw`(function () {
    window.__t = {
        norm: function (node) { return node ? node.textContent.replace(/\s+/g, ' ').trim() : ''; },
        visible: function (node) { return !!node && node.getClientRects().length > 0; },
        clickIn: function (scopeSel, text) {
            var scope = scopeSel ? document.querySelector(scopeSel) : document;
            if (!scope) return 'missing-scope:' + scopeSel;
            var btns = Array.prototype.slice.call(scope.querySelectorAll('button'));
            var found = btns.filter(function (b) { return this.visible(b); }, this);
            var exact = found.filter(function (b) { return this.norm(b) === text; }, this);
            var b = exact[0] || found.filter(function (x) { return this.norm(x).indexOf(text) >= 0; }, this)[0];
            if (!b) return 'missing:' + text;
            b.click();
            return 'ok';
        },
        clickText: function (text) { return this.clickIn(null, text); },
        clickSel: function (sel, scopeSel) {
            var scope = scopeSel ? document.querySelector(scopeSel) : document;
            if (!scope) return 'missing-scope:' + scopeSel;
            var el = scope.querySelector(sel);
            if (!el) return 'missing:' + sel;
            el.click();
            return 'ok';
        },
        top: function () {
            var list = document.querySelectorAll('.sc-overlay');
            return list.length ? list[list.length - 1] : null;
        },
        topClick: function (text) {
            var top = this.top();
            if (!top) return 'no-overlay';
            var btns = Array.prototype.slice.call(top.querySelectorAll('button')).filter(function (b) { return this.visible(b); }, this);
            var b = btns.filter(function (x) { return this.norm(x) === text; }, this)[0] ||
                btns.filter(function (x) { return this.norm(x).indexOf(text) >= 0; }, this)[0];
            if (!b) return 'missing-top:' + text;
            if (b.disabled) return 'disabled:' + text;
            b.click();
            return 'ok';
        },
        topClickSel: function (sel) {
            var top = this.top();
            if (!top) return 'no-overlay';
            var el = top.querySelector(sel);
            if (!el) return 'missing-top:' + sel;
            if (el.disabled) return 'disabled:' + sel;
            el.click();
            return 'ok';
        },
        setEl: function (el, value) {
            if (!el) return false;
            var proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
                : (el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype);
            var desc = Object.getOwnPropertyDescriptor(proto, 'value');
            if (desc && desc.set) desc.set.call(el, value); else el.value = value;
            el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
            return true;
        },
        setInput: function (sel, value, scopeSel) {
            var scope = scopeSel ? document.querySelector(scopeSel) : document;
            if (!scope) return 'missing-scope';
            return this.setEl(scope.querySelector(sel), value);
        },
        topSet: function (sel, value) {
            var top = this.top();
            if (!top) return 'no-overlay';
            return this.setEl(top.querySelector(sel), value);
        },
        text: function (sel, scopeSel) {
            var scope = scopeSel ? document.querySelector(scopeSel) : document;
            if (!scope) return '';
            var el = sel ? scope.querySelector(sel) : scope;
            return this.norm(el);
        },
        count: function (sel, scopeSel) {
            var scope = scopeSel ? document.querySelector(scopeSel) : document;
            return scope ? scope.querySelectorAll(sel).length : 0;
        },
        exists: function (sel, scopeSel) {
            var scope = scopeSel ? document.querySelector(scopeSel) : document;
            return !!(scope && scope.querySelector(sel));
        },
        value: function (sel, scopeSel) {
            var scope = scopeSel ? document.querySelector(scopeSel) : document;
            var el = scope && scope.querySelector(sel);
            return el ? el.value : null;
        },
        overlayCount: function () { return document.querySelectorAll('.sc-overlay').length; }
    };
})();`;

const state = { cdp: null, chrome: null, profile: '', port: 0, errors: [], passed: 0, failed: 0, pageErrors: [] };

async function evaluate(expression) {
    const result = await state.cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) {
        throw new Error('页面脚本异常：' + (result.exceptionDetails.exception && result.exceptionDetails.exception.description || result.exceptionDetails.text));
    }
    return result.result ? result.result.value : undefined;
}

async function injectHelpers() {
    await evaluate(PAGE_HELPERS);
}

async function waitFor(expression, timeout, label) {
    const limit = Date.now() + (timeout || 9000);
    while (Date.now() < limit) {
        let value = false;
        try { value = await evaluate(expression); } catch (e) { value = false; }
        if (value) return true;
        await sleep(110);
    }
    throw new Error('等待超时：' + (label || expression));
}

async function check(condition, message) {
    if (condition) {
        state.passed += 1;
    } else {
        state.failed += 1;
        state.pageErrors.push('断言失败：' + message);
        console.error('  ✗ ' + message);
    }
}

async function call(method, ...args) {
    const argsText = args.map((a) => JSON.stringify(a)).join(', ');
    return evaluate('window.__t.' + method + '(' + argsText + ')');
}

async function go(url, title) {
    state.cdp.send('Page.navigate', { url }).catch(() => {});
    await sleep(350);
    await waitFor("document.querySelector('.sc-view') && (document.querySelector('.sc-page-title') || document.querySelector('.sc-state-error'))", 12000, '页面加载 ' + url);
    await injectHelpers();
    if (title) {
        await waitFor('window.__t.text(".sc-page-title") === ' + JSON.stringify(title), 6000, '标题 ' + title);
    }
}

async function shot(name) {
    await sleep(420);
    const result = await state.cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    fs.writeFileSync(path.join(SHOT_DIR, name), Buffer.from(result.data, 'base64'));
}

async function setViewport(width, height) {
    await state.cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await sleep(250);
}

async function main() {
    const chromeBin = findChrome();
    if (!chromeBin) {
        console.log('未找到 Chrome/Edge，跳过 CDP 自检（不影响插件运行）。');
        return;
    }
    try {
        const health = await fetch(BASE_URL + '/?scenario=normal');
        if (!health.ok) throw new Error('HTTP ' + health.status);
    } catch (e) {
        console.error('无法连接预览服务 ' + BASE_URL + '。请先运行：node tests/ui/mock-server.mjs');
        process.exitCode = 2;
        return;
    }
    state.port = 9300 + Math.floor(Math.random() * 200);
    state.profile = fs.mkdtempSync(path.join(os.tmpdir(), 'sshc-ui-'));
    const chromeFlags = [
        '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
        '--remote-debugging-port=' + state.port, '--user-data-dir=' + state.profile, '--window-size=1240,860'
    ];
    if (process.platform === 'linux') chromeFlags.push('--no-sandbox', '--disable-dev-shm-usage');
    chromeFlags.push('about:blank');
    state.chrome = spawn(chromeBin, chromeFlags, { stdio: 'ignore' });

    let target = null;
    for (let i = 0; i < 80; i++) {
        try {
            const list = await fetchJson('http://127.0.0.1:' + state.port + '/json/list');
            target = list.find((t) => t.type === 'page');
            if (target) break;
        } catch (e) { /* retry */ }
        await sleep(150);
    }
    if (!target) throw new Error('无法获取 Chrome 页面目标');
    state.cdp = new Cdp(target.webSocketDebuggerUrl);
    await state.cdp.open();
    await state.cdp.send('Page.enable');
    await state.cdp.send('Runtime.enable');
    state.cdp.on('Runtime.exceptionThrown', (params) => {
        const d = params.exceptionDetails || {};
        state.errors.push('异常：' + (d.exception && d.exception.description || d.text || 'unknown'));
    });
    state.cdp.on('Runtime.consoleAPICalled', (params) => {
        if (params.type === 'error') {
            state.errors.push('console.error：' + (params.args || []).map((a) => a.value || a.description || '').join(' '));
        }
    });
    await setViewport(1240, 860);
    const normal = BASE_URL + '/?scenario=normal';

    console.log('1/9 概览与账号列表');
    await go(normal, '概览');
    await waitFor('window.__t.text(".sc-sshd-name") === "SSHD 服务"', 6000, '概览内容');
    const styleAudit = await evaluate([
        "(() => {",
        "    const side = document.querySelector('.sc-side');",
        "    const active = document.querySelector('.sc-nav-item.is-active');",
        "    const button = document.querySelector('.sc-view .sc-btn') || document.querySelector('.sc-page-actions .sc-btn');",
        "    const panel = document.querySelector('.sc-panel');",
        "    const title = document.querySelector('.sc-page-title');",
        "    const brand = document.querySelector('.sc-brand');",
        "    const sideNums = (getComputedStyle(side).backgroundColor.match(/[0-9.]+/g) || []).map(Number);",
        "    const probe = document.createElement('span');",
        "    probe.style.backgroundColor = 'var(--btp-primary)'; document.body.appendChild(probe);",
        "    const themeBg = getComputedStyle(probe).backgroundColor; probe.remove();",
        "    return {",
        "      themeLoaded: !!window.BTPanelTheme && typeof window.BTPanelTheme.color === 'function',",
        "      brandHidden: !brand || getComputedStyle(brand).display === 'none',",
        "      sideLight: sideNums.length >= 3 && (sideNums[0] + sideNums[1] + sideNums[2]) / 3 > 200,",
        "      activeThemed: getComputedStyle(active).backgroundColor === themeBg,",
        "      panelRadius: parseFloat(getComputedStyle(panel).borderTopLeftRadius) || 0,",
        "      buttonHeight: parseFloat(getComputedStyle(button).height) || 0,",
        "      titleSize: parseFloat(getComputedStyle(title).fontSize) || 0",
        "    };",
        "})()"
    ].join(' '));
    await check(styleAudit.themeLoaded === true, '已加载宝塔 theme-follow 主题跟随模块');
    await check(styleAudit.brandHidden === true, '侧边栏为宝塔式纯菜单（无品牌横幅与页脚）');
    await check(styleAudit.sideLight === true, '侧边菜单使用宝塔浅色填充');
    await check(styleAudit.activeThemed === true, '当前菜单项使用面板主题色');
    await check(styleAudit.panelRadius > 0 && styleAudit.panelRadius <= 6, '面板卡片使用宝塔原生小圆角');
    await check(styleAudit.buttonHeight >= 28 && styleAudit.buttonHeight <= 34, '按钮高度符合宝塔面板紧凑规格');
    await check(styleAudit.titleSize >= 16 && styleAudit.titleSize <= 20, '页面标题字号符合宝塔插件层级');
    await check((await call('text', '.sc-account-mix')).indexOf('账号构成') >= 0, '概览包含账号构成面板');
    await check((await call('count', '.sc-advice-panel')) === 0 && (await call('count', '.sc-stat-grid')) === 0, '概览不再渲染重复的观察提示与统计卡');
    await shot('overview-1240.png');
    await call('clickIn', '.sc-nav', '账号管理');
    await waitFor('window.__t.text(".sc-page-title") === "账号管理"', 6000, '账号管理视图');
    await waitFor('window.__t.count(".sc-table-accounts tbody tr") >= 8', 6000, '账号列表加载');
    await check((await call('count', '.sc-table-accounts tbody tr')) === 8, '账号列表有 8 行（含系统账号）');
    await check((await call('text', '.sc-table-accounts')).indexOf('alice') >= 0, '账号列表包含 alice');
    const accountListText = await call('text', '.sc-table-accounts');
    await check(accountListText.indexOf('daemon') >= 0 && accountListText.indexOf('nobody') >= 0 && accountListText.indexOf('www') >= 0, '账号列表显示 daemon / www / nobody 系统账号');
    await shot('accounts-1240.png');

    console.log('2/9 账号抽屉：Shell、密码与公钥');
    const openAlice = "(() => { const tr = Array.from(document.querySelectorAll('.sc-table-accounts tbody tr')).find((t) => t.textContent.indexOf('alice') >= 0); if (!tr) return 'missing-row'; tr.querySelector('.sc-row-manage').click(); return 'ok'; })()";
    await check((await evaluate(openAlice)) === 'ok', '打开 alice 抽屉');
    await waitFor('window.__t.exists(".sc-drawer .sc-account-hero-name") && window.__t.text(".sc-drawer .sc-account-hero-name").indexOf("alice") >= 0', 6000, '抽屉加载');
    await waitFor('window.__t.exists(".sc-drawer .sc-key-item")', 6000, '公钥列表加载');
    await check((await call('count', '.sc-drawer .sc-key-item')) === 2, 'alice 初始有 2 把公钥');
    await shot('account-drawer-1240.png');

    // 禁用并恢复登录 Shell
    await check((await call('topClick', '禁用 SSH 登录')) === 'ok', '点击禁用 SSH 登录');
    await waitFor('window.__t.overlayCount() === 2', 4000, '禁用确认框');
    await waitFor('window.__t.text(".sc-overlay:last-child .sc-modal-title").indexOf("禁用 SSH 登录") >= 0', 4000, '禁用确认标题');
    await call('topClick', '禁用 SSH 登录');
    await waitFor("window.__t.text('.sc-drawer .sc-account-hero-name').indexOf('Shell 已禁用') >= 0", 6000, '禁用后抽屉刷新');
    await waitFor("window.__t.exists('.sc-drawer .sc-btn', '恢复登录 Shell') || (window.__t.text('.sc-drawer .sc-shell-form').indexOf('恢复登录 Shell') >= 0)", 5000, '出现恢复按钮');
    await check((await call('text', '.sc-drawer .sc-shell-form')).indexOf('恢复登录 Shell') >= 0, '禁用后出现恢复登录 Shell');
    await call('clickIn', '.sc-drawer', '恢复登录 Shell');
    await waitFor("window.__t.text('.sc-drawer .sc-account-hero-name').indexOf('Shell 已禁用') < 0 && window.__t.text('.sc-drawer .sc-account-hero-name').indexOf('可登录 Shell') >= 0", 6000, '恢复 Shell 后抽屉刷新');
    await check((await call('text', '.sc-drawer .sc-shell-current')).indexOf('/bin/bash') >= 0, 'Shell 已恢复为 /bin/bash');

    // 生成新密码，只显示一次
    await call('clickIn', '.sc-drawer', '设置密码');
    await waitFor("window.__t.text('.sc-overlay:last-child .sc-modal-title').indexOf('设置新密码 · alice') >= 0", 4000, '设置密码弹层');
    await call('topClick', '设置密码');
    await waitFor("window.__t.exists('.sc-overlay:last-child .sc-secret-value')", 5000, '生成密码结果弹层');
    const secret = await call('text', '.sc-secret-value');
    await check(secret.length === 20, '生成密码为 20 位');
    await check((await call('text', '.sc-overlay:last-child .sc-modal-title')).indexOf('密码已更新') >= 0, '显示密码已更新标题');
    await shot('password-once.png');
    await call('topClick', '我已保存，关闭');
    await waitFor("window.__t.overlayCount() === 1", 4000, '关闭一次性密码弹层');
    await sleep(400);
    const bodyTextAfter = await evaluate('document.body.innerText');
    await check(bodyTextAfter.indexOf(secret) < 0, '关闭后页面不再保留生成密码');
    await waitFor("window.__t.text('.sc-drawer .sc-password-card').indexOf('已设置') >= 0", 5000, '抽屉密码状态刷新');

    // 锁定 / 解锁
    await waitFor("window.__t.text('.sc-drawer .sc-password-card').indexOf('锁定密码') >= 0", 4000, '锁定密码按钮出现');
    await call('clickIn', '.sc-drawer .sc-password-card', '锁定密码');
    await waitFor("window.__t.overlayCount() === 2 && window.__t.text('.sc-overlay:last-child .sc-modal-title').indexOf('锁定密码') >= 0", 4000, '锁定确认框');
    await call('topClick', '锁定密码');
    await waitFor("window.__t.text('.sc-drawer .sc-password-card').indexOf('解锁密码') >= 0", 6000, '锁定后出现解锁按钮');
    await check((await call('text', '.sc-drawer .sc-password-card')).indexOf('已锁定') >= 0, '抽屉显示已锁定');
    await call('clickIn', '.sc-drawer .sc-password-card', '解锁密码');
    await waitFor("window.__t.overlayCount() === 2", 3500, '解锁确认框');
    await call('topClick', '解锁密码');
    await waitFor("window.__t.text('.sc-drawer .sc-password-card').indexOf('已锁定') < 0", 6000, '解锁后状态刷新');
    await waitFor("window.__t.text('.sc-drawer .sc-password-card').indexOf('锁定密码') >= 0", 4000, '解锁后重新出现锁定按钮');

    // 公钥：校验失败、添加、删除
    await call('clickIn', '.sc-drawer', '添加公钥');
    await waitFor("window.__t.text('.sc-overlay:last-child .sc-modal-title').indexOf('添加 SSH 公钥') >= 0", 4000, '添加公钥弹层');
    await call('topSet', 'textarea', 'ssh-rsa not-a-real-key');
    await call('topClick', '添加公钥');
    await waitFor("window.__t.exists('.sc-overlay:last-child .sc-form-error:not([hidden])')", 4000, '非法公钥错误提示');
    await check((await call('text', '.sc-overlay:last-child .sc-form-error')).length > 4, '非法公钥显示错误');
    await call('topClick', '取消');
    await waitFor("window.__t.overlayCount() === 1", 3000, '关闭错误提示弹层');
    await call('clickIn', '.sc-drawer', '添加公钥');
    await waitFor("window.__t.text('.sc-overlay:last-child .sc-modal-title').indexOf('添加 SSH 公钥') >= 0", 4000, '再次打开添加公钥');
    await call('topSet', 'textarea', 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl test@ui-check');
    await call('topClick', '添加公钥');
    await waitFor("window.__t.text('.sc-drawer').indexOf('test@ui-check') >= 0", 6000, '添加公钥后抽屉刷新');
    await check((await call('count', '.sc-drawer .sc-key-item')) === 3, '添加后公钥数量为 3');
    const removeCustomKey = "(() => { const item = Array.from(document.querySelectorAll('.sc-drawer .sc-key-item')).find((it) => it.textContent.indexOf('test@ui-check') >= 0); if (!item) return 'missing-item'; const btn = item.querySelector('.sc-icon-text-btn.sc-danger'); if (!btn) return 'missing-button'; btn.click(); return 'ok'; })()";
    await check((await evaluate(removeCustomKey)) === 'ok', '点击删除新增公钥');
    await waitFor("window.__t.text('.sc-overlay:last-child .sc-modal-title').indexOf('删除 SSH 公钥') >= 0", 4000, '删除公钥确认框');
    await call('topClick', '删除公钥');
    await waitFor("window.__t.text('.sc-drawer').indexOf('test@ui-check') < 0 && window.__t.count('.sc-drawer .sc-key-item') === 2", 6000, '删除公钥后抽屉刷新');
    await check((await call('count', '.sc-drawer .sc-key-item')) === 2, '删除后公钥数量恢复为 2');
    await call('clickSel', '.sc-overlay:last-child .sc-modal-close');
    await waitFor('window.__t.overlayCount() === 0', 4000, '关闭账号抽屉');

    console.log('3/9 新建账号与删除账号');
    await call('clickText', '新建账号');
    await waitFor("window.__t.text('.sc-overlay:last-child .sc-modal-title') === '新建 SSH 账号'", 6000, '新建账号弹层');
    await call('topSet', 'input[type="text"]', 'uicheck');
    await call('topClick', '创建账号');
    await waitFor("window.__t.overlayCount() === 1 && window.__t.exists('.sc-overlay:last-child .sc-secret-value')", 6000, '创建结果弹层');
    const createSecret = await call('text', '.sc-secret-value');
    await check(createSecret.length === 20 && createSecret !== secret, '新建账号显示一次性初始密码');
    await check((await call('text', '.sc-overlay:last-child')).indexOf('账号已创建') >= 0, '创建结果显示账号已创建');
    await shot('create-result.png');
    await call('topClick', '我已保存，关闭');
    await waitFor('window.__t.overlayCount() === 0', 4000, '关闭创建结果');
    await waitFor("window.__t.text('.sc-table-accounts').indexOf('uicheck') >= 0", 6000, '账号列表出现 uicheck');
    const openUiCheck = "(() => { const tr = Array.from(document.querySelectorAll('.sc-table-accounts tbody tr')).find((t) => t.textContent.indexOf('uicheck') >= 0); if (!tr) return 'missing-row'; tr.querySelector('.sc-row-manage').click(); return 'ok'; })()";
    await check((await evaluate(openUiCheck)) === 'ok', '打开 uicheck 抽屉');
    await waitFor("window.__t.text('.sc-drawer .sc-account-hero-name').indexOf('uicheck') >= 0", 6000, 'uicheck 抽屉加载');
    await call('clickIn', '.sc-drawer', '删除账号');
    await waitFor("window.__t.text('.sc-overlay:last-child .sc-modal-title').indexOf('删除账号 · uicheck') >= 0", 4000, '删除账号确认框');
    const disabledBefore = await evaluate("(() => { const top = Array.from(document.querySelectorAll('.sc-overlay')).pop(); const btn = top.querySelector('.sc-modal-foot .sc-btn:last-child'); return btn ? btn.disabled : null; })()");
    await check(disabledBefore === true, '未输入账号名时删除按钮禁用');
    await call('topSet', '.sc-confirm-type input', 'uicheck');
    await call('topClick', '删除账号');
    await waitFor("window.__t.overlayCount() === 0 && window.__t.text('.sc-table-accounts').indexOf('uicheck') < 0", 8000, '删除账号后列表刷新');
    await check((await call('text', '.sc-table-accounts')).indexOf('uicheck') < 0, '删除后列表不含 uicheck');


    console.log('3b/9 Root 保护与未设密码流程');
    await go(normal, '概览');
    await call('clickIn', '.sc-nav', '账号管理');
    await waitFor("window.__t.text('.sc-page-title') === '账号管理'", 6000, '保护账号检查：账号列表');
    await waitFor("window.__t.count('.sc-table-accounts tbody tr') === 8", 6000, '保护账号检查：列表加载');

    const openAccount = (username) => '(() => { const tr = Array.from(document.querySelectorAll(\'.sc-table-accounts tbody tr\')).find((t) => t.textContent.indexOf(' + JSON.stringify(username) + ') >= 0); if (!tr) return \'missing-row\'; tr.querySelector(\'.sc-row-manage\').click(); return \'ok\'; })()';

    // ops 当前未设置密码：设置密码时后端要求二次确认，勾选后才能重试成功。
    await check((await evaluate(openAccount('ops'))) === 'ok', '打开 ops 抽屉');
    await waitFor("window.__t.text('.sc-drawer .sc-account-hero-name').indexOf('ops') >= 0 && window.__t.count('.sc-drawer .sc-password-card') === 1", 6000, 'ops 抽屉加载');
    await call('clickIn', '.sc-drawer .sc-password-card', '设置密码');
    await waitFor("window.__t.text('.sc-overlay:last-child .sc-modal-title').indexOf('设置新密码 · ops') >= 0", 4000, 'ops 设置密码弹层');
    await call('topClick', '设置密码');
    await waitFor("window.__t.exists('.sc-overlay:last-child .sc-form-error:not([hidden])') && window.__t.text('.sc-overlay:last-child .sc-form-error').indexOf('密码登录') >= 0", 5000, '未设密码账号要求确认');
    const confirmUnlock = await evaluate("(() => { const top = Array.from(document.querySelectorAll('.sc-overlay')).pop(); const label = Array.from(top.querySelectorAll('label.sc-check')).find((l) => l.textContent.indexOf('我确认') >= 0); const cb = label ? label.querySelector('input[type=checkbox]') : null; if (!cb) return false; cb.click(); return cb.checked; })()");
    await check(confirmUnlock === true, '勾选允许密码登录的确认框');
    await call('topClick', '设置密码');
    await waitFor("window.__t.exists('.sc-overlay:last-child .sc-secret-value')", 6000, 'ops 确认后生成密码');
    await check((await call('text', '.sc-overlay:last-child .sc-modal-title')).indexOf('密码已更新') >= 0, 'ops 密码设置成功');
    await call('topClick', '我已保存，关闭');
    await waitFor("window.__t.overlayCount() === 1", 4000, '关闭 ops 密码结果');
    await waitFor("window.__t.text('.sc-drawer .sc-password-card').indexOf('已设置') >= 0", 6000, 'ops 密码状态变为已设置');
    await call('clickSel', '.sc-overlay:last-child .sc-modal-close');
    await waitFor('window.__t.overlayCount() === 0', 4000, '关闭 ops 抽屉');

    // root：不可删除、改 Shell、禁用、锁定/解锁；重置密码必须输入 root 确认。
    await check((await evaluate(openAccount('root'))) === 'ok', '打开 root 抽屉');
    await waitFor("window.__t.text('.sc-drawer .sc-account-hero-name').indexOf('root') >= 0 && window.__t.count('.sc-drawer .sc-key-item') >= 1", 6000, 'root 抽屉加载');
    const forbiddenRootButtons = await evaluate("(() => { const d = document.querySelector('.sc-drawer'); return ['禁用 SSH 登录', '锁定密码', '解锁密码', '删除账号'].filter((t) => Array.from(d.querySelectorAll('button')).some((b) => b.getClientRects().length > 0 && b.textContent.trim() === t)); })()");
    await check(Array.isArray(forbiddenRootButtons) && forbiddenRootButtons.length === 0, 'root 抽屉不提供删除、禁用、改 Shell、锁定/解锁操作');
    await check((await call('count', '.sc-drawer .sc-danger-zone')) === 0 && (await call('text', '.sc-drawer')).indexOf('Root') >= 0, 'root 抽屉不提供删除入口');
    await call('clickIn', '.sc-drawer .sc-password-card', '重置 Root 密码');
    await waitFor("window.__t.text('.sc-overlay:last-child .sc-modal-title').indexOf('重置 Root 密码 · root') >= 0", 4000, 'Root 重置密码弹层');
    await call('topClick', '设置密码');
    await waitFor("window.__t.text('.sc-overlay:last-child .sc-form-error').indexOf('root') >= 0", 5000, 'Root 重置密码必须输入确认');
    await check(true, 'Root 重置密码未确认时被拦截');
    await call('topSet', 'input[type="text"]', 'root');
    await call('topClick', '设置密码');
    await waitFor("window.__t.exists('.sc-overlay:last-child .sc-secret-value')", 6000, 'Root 重置密码成功');
    await check((await call('text', '.sc-overlay:last-child .sc-modal-title')).indexOf('密码已更新') >= 0, 'Root 重置密码成功并显示一次性密码');
    await call('topClick', '我已保存，关闭');
    await waitFor("window.__t.overlayCount() === 1", 4000, '关闭 Root 密码结果');
    await sleep(500);

    // root 添加与删除公钥都需要输入 root 确认。
    await call('clickIn', '.sc-drawer', '添加公钥');
    await waitFor("window.__t.text('.sc-overlay:last-child .sc-modal-title').indexOf('添加 SSH 公钥 · root') >= 0", 4000, 'Root 添加公钥弹层');
    await call('topSet', 'textarea', 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl root-test@ui-check');
    await call('topClick', '添加公钥');
    await waitFor("window.__t.text('.sc-overlay:last-child .sc-form-error').indexOf('root') >= 0", 5000, 'Root 添加公钥必须输入确认');
    await call('topSet', 'input[type="text"]', 'root');
    await call('topClick', '添加公钥');
    await waitFor("window.__t.text('.sc-drawer').indexOf('root-test@ui-check') >= 0", 6000, 'Root 添加公钥成功');
    await check((await call('text', '.sc-drawer')).indexOf('root-test@ui-check') >= 0, 'Root 添加公钥后列表刷新');
    const removeRootKey = "(() => { const item = Array.from(document.querySelectorAll('.sc-drawer .sc-key-item')).find((it) => it.textContent.indexOf('root-test@ui-check') >= 0); if (!item) return 'missing-item'; const btn = item.querySelector('.sc-icon-text-btn.sc-danger'); if (!btn) return 'missing-button'; btn.click(); return 'ok'; })()";
    await check((await evaluate(removeRootKey)) === 'ok', '点击删除 Root 新公钥');
    await waitFor("window.__t.text('.sc-overlay:last-child .sc-modal-title').indexOf('删除 SSH 公钥 · root') >= 0", 4000, 'Root 删除公钥确认框');
    const rootDeleteDisabled = await evaluate("(() => { const top = Array.from(document.querySelectorAll('.sc-overlay')).pop(); const input = top.querySelector('.sc-confirm-type input'); const btn = top.querySelector('.sc-modal-foot .sc-btn:last-child'); return !!input && !!btn && btn.disabled; })()");
    await check(rootDeleteDisabled === true, 'Root 删除公钥未输入确认时按钮禁用');
    await call('topSet', '.sc-confirm-type input', 'root');
    await call('topClick', '删除公钥');
    await waitFor("window.__t.text('.sc-drawer').indexOf('root-test@ui-check') < 0", 6000, 'Root 删除公钥成功');
    await check((await call('text', '.sc-drawer')).indexOf('root-test@ui-check') < 0, 'Root 删除公钥后列表刷新');
    await call('clickSel', '.sc-overlay:last-child .sc-modal-close');
    await waitFor('window.__t.overlayCount() === 0', 4000, '关闭 root 抽屉');

    console.log('4/9 登录日志：筛选、热点、原文与导出');
    await call('clickIn', '.sc-nav', '登录日志');
    await waitFor('window.__t.text(".sc-page-title") === "登录日志"', 6000, '登录日志视图');
    await waitFor('window.__t.count(".sc-table-logs tbody tr") >= 5', 8000, '日志列表加载');
    await check((await call('text', '.sc-log-stats')).indexOf('13') >= 0 || (await call('text', '.sc-log-stats')).indexOf('15') >= 0, '日志统计显示合计尝试');
    await shot('logs-1240.png');
    await call('clickIn', '.sc-filter-panel', '失败');
    await waitFor('window.__t.count(".sc-table-logs tbody tr .sc-badge-success") === 0 && window.__t.count(".sc-table-logs tbody tr") >= 3', 6000, '结果筛选为失败');
    await check((await call('count', '.sc-table-logs tbody tr .sc-badge-success')) === 0, '筛选失败后不再显示成功行');
    await call('clickSel', '.sc-hot-item');
    await waitFor('window.__t.value(".sc-filter-inputs > input:nth-of-type(2)", ".sc-filter-inputs") === "203.0.113.66"', 6000, '热点 IP 写入筛选');
    await waitFor('window.__t.text(".sc-table-logs").indexOf("root") >= 0', 6000, '按热点 IP 过滤后出现 root');
    await check((await call('text', '.sc-table-logs')).indexOf('invalid user') < 0 && (await call('text', '.sc-table-logs')).indexOf('admin') < 0, '热点 IP 过滤排除了其他来源');
    await call('clickIn', '.sc-filter-panel', '重置筛选');
    await waitFor('window.__t.value(".sc-filter-inputs > input:nth-of-type(2)", ".sc-filter-inputs") === ""', 6000, '重置筛选清空 IP');
    await waitFor('window.__t.count(".sc-table-logs tbody tr .sc-badge-danger") >= 3', 6000, '重置后重新显示失败记录');
    await call('clickSel', '.sc-table-logs .sc-log-expand');
    await waitFor('window.__t.exists(".sc-log-row-detail .sc-log-raw-pre")', 4000, '展开原始日志');
    await check((await call('text', '.sc-log-row-detail .sc-log-raw-pre')).indexOf('sshd[4242]') >= 0, '展开显示原始 sshd 日志');
    await call('clickIn', '.sc-filter-panel', '7 天');
    await waitFor("window.__t.text('.sc-filter-panel .sc-seg.is-active').indexOf('7 天') >= 0", 6000, '切换到 7 天范围');
    await waitFor("(() => { const b = Array.from(document.querySelectorAll('.sc-page-actions button')).find((x) => x.textContent.indexOf('导出 CSV') >= 0); return !!b && !b.disabled; })()", 8000, '导出按钮可用');
    await call('clickText', '导出 CSV');
    await waitFor("window.__t.text('.sc-log-notices').indexOf('导出说明') >= 0", 8000, '导出完成提示');
    await check((await call('text', '.sc-log-notices')).indexOf('已导出') >= 0, '导出后提示已导出');
    await sleep(500);
    await shot('logs-exported.png');

    console.log('5/9 操作记录');
    await call('clickIn', '.sc-nav', '操作记录');
    await waitFor('window.__t.text(".sc-page-title") === "操作记录"', 6000, '操作记录视图');
    await waitFor('window.__t.count(".sc-table tbody tr") >= 3', 6000, '操作记录加载');
    const auditText = await call('text', '.sc-table');
    await check(auditText.indexOf('创建账号') >= 0, '操作记录包含创建账号');
    await check(auditText.indexOf('uicheck') >= 0 || auditText.indexOf('alice') >= 0, '操作记录包含目标账号');
    await shot('audit-1240.png');

    console.log('6/9 完整日志与无截断提示');
    await go(BASE_URL + '/?scenario=normal', '概览');
    await waitFor("window.__t.text('.sc-log-panel').indexOf('登录尝试') >= 0", 6000, '完整场景概览登录面板');
    await check((await call('text', '.sc-view')).indexOf('仅部分数据') < 0, '概览不显示部分数据标记');
    await call('clickIn', '.sc-nav', '登录日志');
    await waitFor('window.__t.text(".sc-page-title") === "登录日志"', 6000, '完整场景登录日志');
    await waitFor("window.__t.count('.sc-table-logs tbody tr') >= 1", 6000, '完整场景日志加载');
    const fullLogsText = await call('text', '.sc-view');
    await check(fullLogsText.indexOf('仅统计已读取部分') < 0 && fullLogsText.indexOf('日志读取字节数达到上限') < 0 && fullLogsText.indexOf('仅覆盖已读取') < 0, '登录日志不显示读取上限或截断提示');

    console.log('7/9 空数据、降级与错误场景');
    await go(BASE_URL + '/?scenario=empty', '概览');
    await call('clickIn', '.sc-nav', '账号管理');
    await waitFor('window.__t.text(".sc-page-title") === "账号管理"', 6000, '空场景账号视图');
    await waitFor('window.__t.count(".sc-state") >= 1', 6000, '空场景账号空态');
    await check((await call('text', '.sc-state')).indexOf('本机没有可显示的账号') >= 0, '空账号列表显示空态');
    await call('clickIn', '.sc-nav', '登录日志');
    await waitFor('window.__t.text(".sc-page-title") === "登录日志"', 6000, '空场景登录日志');
    await waitFor("window.__t.text('.sc-state').indexOf('这段时间没有 SSH 登录记录') >= 0", 6000, '空日志显示空态');
    await check(true, '空日志场景通过');
    await shot('logs-empty.png');

    await go(BASE_URL + '/?scenario=degraded', '概览');
    await waitFor("window.__t.text('.sc-view').indexOf('无法检测') >= 0", 6000, '降级场景概览');
    await check((await call('text', '.sc-view')).indexOf('暂无法统计登录尝试') >= 0, '降级场景概览提示日志不可用');
    await shot('overview-degraded.png');
    await call('clickIn', '.sc-nav', '登录日志');
    await waitFor('window.__t.text(".sc-page-title") === "登录日志"', 6000, '降级场景登录日志');
    await waitFor("window.__t.text('.sc-log-notices').indexOf('无法读取 SSH 登录日志') >= 0", 6000, '来源不可用提示');
    await waitFor("window.__t.text('.sc-state').indexOf('暂无可展示的登录记录') >= 0", 5000, '来源不可用空态');
    await check(true, '降级场景通过');
    await shot('logs-degraded.png');

    await go(BASE_URL + '/?scenario=logs-error', '概览');
    await call('clickIn', '.sc-nav', '登录日志');
    await waitFor('window.__t.text(".sc-page-title") === "登录日志"', 6000, '日志出错场景');
    await waitFor('window.__t.exists(".sc-state-error")', 6000, '日志错误态');
    await check((await call('text', '.sc-state-error')).indexOf('内部错误') >= 0, '日志错误态显示后端说明');
    await shot('logs-error.png');

    await go(BASE_URL + '/?scenario=api-error', '概览');
    await waitFor('window.__t.exists(".sc-view .sc-state-error")', 6000, '全接口出错时概览错误态');
    await check((await call('text', '.sc-state-error')).indexOf('模拟的接口故障') >= 0, '概览错误态显示接口信息');
    await shot('overview-api-error.png');

    console.log('8/9 窄屏与抽屉适配');
    await go(normal, '概览');
    await setViewport(760, 700);
    await sleep(300);
    await check((await evaluate("document.querySelector('.sc-app').classList.contains('is-narrow')")) === true, '760 宽度切换为窄屏导航');
    await check((await evaluate("document.querySelector('.sc-viewport').scrollWidth <= document.querySelector('.sc-viewport').clientWidth + 1")) === true, '窄屏概览无横向溢出');
    await shot('overview-760.png');
    await call('clickIn', '.sc-nav', '账号管理');
    await waitFor('window.__t.count(".sc-table-accounts tbody tr") >= 5', 6000, '窄屏账号列表');
    await check((await evaluate("document.querySelector('.sc-viewport').scrollWidth <= document.querySelector('.sc-viewport').clientWidth + 1")) === true, '窄屏账号视图无页面级横向溢出');
    const narrowTable = await evaluate("(() => { const w = document.querySelector('.sc-table-accounts').parentElement; return { sw: w.scrollWidth, cw: w.clientWidth }; })()");
    await check(narrowTable.sw <= narrowTable.cw + 1, '窄屏账号表格无需横向滚动即可看到操作列');
    await shot('accounts-760.png');
    const openAliceNarrow = "(() => { const tr = Array.from(document.querySelectorAll('.sc-table-accounts tbody tr')).find((t) => t.textContent.indexOf('alice') >= 0); if (!tr) return 'missing-row'; tr.querySelector('.sc-row-manage').click(); return 'ok'; })()";
    await check((await evaluate(openAliceNarrow)) === 'ok', '窄屏打开 alice 抽屉');
    await waitFor("window.__t.exists('.sc-drawer') && window.__t.exists('.sc-drawer .sc-account-hero-name')", 6000, '窄屏抽屉加载');
    const drawerWidth = await evaluate("document.querySelector('.sc-drawer').getBoundingClientRect().width");
    await check(drawerWidth <= 760, '窄屏抽屉不超过视口宽度');
    await shot('account-drawer-760.png');
    await call('clickSel', '.sc-overlay:last-child .sc-modal-close');
    await waitFor('window.__t.overlayCount() === 0', 4000, '关闭窄屏抽屉');
    await call('clickIn', '.sc-nav', '登录日志');
    await waitFor('window.__t.count(".sc-table-logs tbody tr") >= 5', 7000, '窄屏登录日志');
    await check((await evaluate("document.querySelector('.sc-viewport').scrollWidth <= document.querySelector('.sc-viewport').clientWidth + 1")) === true, '窄屏日志视图无页面级横向溢出');
    await shot('logs-760.png');

    console.log('8b/9 深色主题跟随');
    await setViewport(1240, 860);
    await go(normal + '&theme=dark', '概览');
    await waitFor("document.documentElement.classList.contains('dark')", 5000, '深色模式挂载');
    const darkAudit = await evaluate([
        "(() => {",
        "    const side = document.querySelector('.sc-side');",
        "    const sideNums = (getComputedStyle(side).backgroundColor.match(/[0-9.]+/g) || []).map(Number);",
        "    return {",
        "      htmlDark: document.documentElement.classList.contains('dark'),",
        "      sideDark: sideNums.length >= 3 && (sideNums[0] + sideNums[1] + sideNums[2]) / 3 < 90,",
        "      apiDark: !!(window.BTPanelTheme && typeof window.BTPanelTheme.isDark === 'function' && window.BTPanelTheme.isDark())",
        "    };",
        "})()"
    ].join(' '));
    await check(darkAudit.htmlDark === true, 'AUTO DARK THEME 标记使插件进入深色模式');
    await check(darkAudit.sideDark === true, '深色模式下侧边菜单跟随宝塔深色填充');
    await check(darkAudit.apiDark === true, 'theme-follow API 报告深色模式');
    await shot('overview-dark-1240.png');

    console.log('8c/9 宝塔 layer 容器回归');
    const layerVendorAvailable = await fetch(BASE_URL + '/vendor/jquery.min.js').then((r) => r.ok).catch(() => false);
    if (!layerVendorAvailable) {
        console.log('    跳过 layer 容器回归：未找到 BaoTa/BTPanel/static 参考资源（可用 SSHC_PANEL_STATIC 指定）');
    } else {
    await setViewport(1240, 860);
    await go(BASE_URL + '/layer-harness', '概览');
    await waitFor("window.__layerHarnessOpened === true && !!document.querySelector('.layui-layer-content #ssh-center-app .sc-app')", 10000, 'layer 内插件初始化');
    await waitFor("!!document.querySelector('.layui-layer-page.ssh-center-layer-page')", 5000, 'layer 尺寸类挂载');
    await sleep(250);
    const layerAudit = await evaluate([
        "(() => {",
        "    const layer = document.querySelector('.layui-layer-page');",
        "    const content = layer ? layer.querySelector('.layui-layer-content') : null;",
        "    const root = document.getElementById('ssh-center-app');",
        "    const app = document.querySelector('.sc-app');",
        "    const side = document.querySelector('.sc-side');",
        "    const viewport = document.querySelector('.sc-viewport');",
        "    if (!layer || !content || !root || !app || !side || !viewport) return {};",
        "    const closeBtn = layer.querySelector('.layui-layer-setwin .layui-layer-close');",
        "    const closeRect = closeBtn ? closeBtn.getBoundingClientRect() : null;",
        "    const closeHit = closeRect ? document.elementFromPoint(closeRect.left + closeRect.width / 2, closeRect.top + closeRect.height / 2) : null;",
        "    return {",
        "      layerClass: layer.classList.contains('ssh-center-layer-page'),",
        "      closeVisible: !!(closeRect && closeRect.width >= 20 && closeRect.height >= 20 && closeRect.left >= 0 && closeRect.top >= 0 && closeRect.right <= window.innerWidth && closeRect.bottom <= window.innerHeight && closeBtn && (closeHit === closeBtn || closeBtn.contains(closeHit))),",
        "      contentHeight: Math.round(content.getBoundingClientRect().height),",
        "      rootHeight: Math.round(root.getBoundingClientRect().height),",
        "      appHeight: Math.round(app.getBoundingClientRect().height),",
        "      sideWidth: Math.round(side.getBoundingClientRect().width),",
        "      scrollable: getComputedStyle(viewport).overflowY === 'auto' && viewport.clientHeight >= 300,",
        "      csrfHeader: String((window.__layerHarnessFetchHeaders || {})['x-http-token'] || '')",
        "    };",
        "})()"
    ].join(' '));
    await check(layerAudit.layerClass === true, '插件所在 layer 被识别并加上尺寸类');
    await check(layerAudit.closeVisible === true, 'layer 右上角关闭按钮完整可见且可点击');
    await check((layerAudit.contentHeight || 0) >= 300 && (layerAudit.rootHeight || 0) >= 300 && (layerAudit.appHeight || 0) >= 300, 'layer 回调清理内联样式后插件内容区高度不塌陷');
    await check((layerAudit.sideWidth || 0) >= 80, 'layer 内左侧菜单可见');
    await check(layerAudit.scrollable === true, 'layer 内插件拥有独立滚动视图区');
    await check(layerAudit.csrfHeader === 'harness-csrf-token', '接口请求携带面板 CSRF 令牌（x-http-token）');
    await shot('layer-harness-1240.png');
    const layerErrors = state.errors.filter((e) => !/ResizeObserver loop|favicon/.test(e));
    await check(layerErrors.length === 0, '宝塔 layer 载入过程无 console.error / 未捕获异常');
    }

    console.log('9/9 检查结果');
    const relevantErrors = state.errors.filter((e) => !/ResizeObserver loop|favicon/.test(e));
    if (relevantErrors.length) {
        state.failed += relevantErrors.length;
        console.error('浏览器错误：');
        relevantErrors.forEach((e) => console.error('  - ' + e));
    } else {
        state.passed += 1;
    }
    console.log('断言通过 ' + state.passed + ' 项，失败 ' + state.failed + ' 项；截图目录：' + SHOT_DIR);
    if (state.failed > 0) {
        state.pageErrors.forEach((e) => console.error(' - ' + e));
        process.exitCode = 1;
    }
}

let exitCode = 0;
try {
    await main();
    if (process.exitCode) exitCode = process.exitCode;
} catch (err) {
    exitCode = 1;
    console.error('自检中断：' + (err && err.stack ? err.stack : err));
    try { if (state.cdp) await shot('failure.png'); } catch (e) { /* noop */ }
    try {
        if (state.cdp) {
            const debugText = await evaluate("document.body.innerText.slice(0, 1200)");
            console.error('页面文本片段：' + debugText);
        }
    } catch (e2) { /* noop */ }
} finally {
    try { if (state.cdp) await state.cdp.send('Browser.close'); } catch (e) { /* noop */ }
    try { if (state.chrome) state.chrome.kill(); } catch (e) { /* noop */ }
    try { if (state.profile) fs.rmSync(state.profile, { recursive: true, force: true }); } catch (e) { /* noop */ }
}
process.exit(exitCode);
