#!/usr/bin/env node
/**
 * SSH 管理中心 · 零依赖预览服务
 * 用法：node tests/ui/mock-server.mjs
 * 仅监听 127.0.0.1，仅提供假数据。所有账号、公钥与日志都在内存中。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MockCenter, MockError, SCENARIOS } from './mock-backend.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '../..');
const STATIC_ROOT = path.join(PLUGIN_ROOT, 'static');
const INDEX_FILE = path.join(PLUGIN_ROOT, 'index.html');
const PANEL_PREVIEW_CSS = path.join(__dirname, 'panel-preview.css');
const PANEL_STATIC_CANDIDATES = process.env.SSHC_PANEL_STATIC
    ? [process.env.SSHC_PANEL_STATIC]
    : [
        path.resolve(__dirname, '../../../BaoTa/BTPanel/static'),
        path.resolve(__dirname, '../../BaoTa/BTPanel/static')
    ];
const PANEL_STATIC = PANEL_STATIC_CANDIDATES.find((dir) =>
    fs.existsSync(path.join(dir, 'layer/layer.js')) && fs.existsSync(path.join(dir, 'js/jquery-2.2.4.min.js'))
) || PANEL_STATIC_CANDIDATES[0];
const PANEL_LAYER_JS = path.join(PANEL_STATIC, 'layer/layer.js');
const PANEL_JQUERY_JS = path.join(PANEL_STATIC, 'js/jquery-2.2.4.min.js');
const HOST = process.env.SSHC_MOCK_HOST || '127.0.0.1';
const PORT = Number(process.env.SSHC_MOCK_PORT || process.env.PORT || 8787);
const COOKIE = 'ssh_center_mock_scenario';
const centers = new Map();

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon'
};

function parseCookies(header) {
    const out = {};
    String(header || '').split(';').forEach((part) => {
        const idx = part.indexOf('=');
        if (idx < 0) return;
        const key = part.slice(0, idx).trim();
        const value = part.slice(idx + 1).trim();
        if (key) out[key] = decodeURIComponent(value);
    });
    return out;
}

function safeScenario(value) {
    return SCENARIOS.indexOf(value) >= 0 ? value : '';
}

function makeCenter(scenario) {
    return new MockCenter(scenario);
}

function delayed(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function send(res, status, body, headers) {
    const data = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
    res.writeHead(status, Object.assign({
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
        'Content-Length': data.length
    }, headers || {}));
    res.end(data);
}

function sendJson(res, payload, status) {
    send(res, status || 200, JSON.stringify(payload), { 'Content-Type': 'application/json; charset=utf-8' });
}

function sendOk(res, data) {
    sendJson(res, { status: true, msg: '', data: data === undefined ? {} : data });
}

function sendFail(res, code, message, details) {
    sendJson(res, { status: false, msg: message, data: { code: code, details: details || {} } });
}

function readBody(req, limit) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        req.on('data', (chunk) => {
            size += chunk.length;
            if (size > limit) {
                reject(new MockError('VALIDATION_ERROR', '请求体过大。'));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        req.on('error', reject);
    });
}

function readIndex() {
    return fs.readFileSync(INDEX_FILE, 'utf8');
}

function layerHarnessHtml() {
    return '<!doctype html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n' +
        '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
        '<title>SSH 管理中心 · 宝塔 layer 载入回归</title>\n' +
        '<link rel="stylesheet" href="/static/css/style.css">\n' +
        '<style>html,body{height:100%;margin:0;background:#eef1f5}body{font-family:"Microsoft YaHei",Arial,sans-serif}' +
        '.layui-layer{position:fixed;background:#fff;box-shadow:0 12px 40px rgba(0,0,0,.22);border-radius:8px;z-index:19891014}' +
        '.layui-layer-title{height:42px;line-height:42px;display:flex;align-items:center;padding:0 56px 0 20px;box-sizing:border-box;border-bottom:1px solid #ebeef5;font-size:14px;font-weight:500;color:#303133}' +
        '.layui-layer-content{position:relative;overflow:auto}' +
        '.layui-layer-setwin{position:absolute;display:flex;right:15px;top:15px;font-size:0;line-height:initial}' +
        '.layui-layer-setwin a{position:relative;display:block;width:16px;height:16px;margin-right:16px;text-align:center;font-size:16px;text-decoration:none;box-sizing:border-box;color:#000}' +
        '.layui-layer-setwin .layui-layer-close::before{content:"×";font-size:18px;position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);color:#fff}' +
        '.layui-layer-setwin .layui-layer-close2{position:absolute;right:-28px;top:-28px;width:28px;height:28px;padding:3px;border:3px solid;background:#787878;color:#fff;font-size:16px;font-weight:bold;border-radius:50%;margin-left:0}' +
        '.layui-layer-move{position:fixed;inset:0;z-index:-1}</style>\n' +
        '</head>\n<body>\n' +
        '<script src="/vendor/jquery.min.js"></script>\n' +
        '<script src="/vendor/layer.js"></script>\n' +
        '<script>\n' +
        '(function () {\n' +
        '  window.vite_public_request_token = "harness-csrf-token";\n' +
        '  var originalFetch = window.fetch;\n' +
        '  window.fetch = function (input, init) {\n' +
        '    try { if (String(input).indexOf("/plugin?") >= 0 && init && init.headers) window.__layerHarnessFetchHeaders = init.headers; } catch (e) {}\n' +
        '    return originalFetch.apply(this, arguments);\n' +
        '  };\n' +
        '})();\n' +
        '</script>\n' +
        '<script>\n' +
        '(function () {\n' +
        '  var xhr = new XMLHttpRequest();\n' +
        '  xhr.open("POST", "/plugin?action=getConfigHtml&name=ssh_center", true);\n' +
        '  xhr.setRequestHeader("Content-Type", "application/x-www-form-urlencoded");\n' +
        '  xhr.onload = function () {\n' +
        '    var $ = window.jQuery;\n' +
        '    layer.open({\n' +
        '      type: 1, shift: 5, offset: "auto", closeBtn: 2, area: "700px", title: "SSH 管理中心", content: xhr.responseText,\n' +
        '      success: function (layero) {\n' +
        '        /* 复刻 software.js 的 success 回调：layer 高度小于窗口时清掉内联样式。 */\n' +
        '        var $layero = $(layero);\n' +
        '        if ($layero.height() < ($(window).height() || 0)) {\n' +
        '          $layero.find(".layui-layer-content").removeAttr("style").css({ backgroundColor: "#fff" });\n' +
        '          $layero.find(".layui-layer-close").addClass("layui-layer-close2").removeClass("layui-layer-close1");\n' +
        '        }\n' +
        '        window.__layerHarnessOpened = true;\n' +
        '      }\n' +
        '    });\n' +
        '    window.__layerHarnessIndex = 1;\n' +
        '  };\n' +
        '  xhr.onerror = function () { document.body.innerHTML = "<pre>layer harness: index request failed</pre>"; };\n' +
        '  xhr.send("name=ssh_center");\n' +
        '})();\n' +
        '</script>\n</body>\n</html>\n';
}

function wrapperHtml(fragment, scenario, theme) {
    const dark = theme === 'dark';
    return '<!doctype html>\n<html lang="zh-CN"' + (dark ? ' class="dark" data-theme="dark"' : '') + '>\n<head>\n<meta charset="utf-8">\n' +
        '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
        '<title>SSH 管理中心 · 预览 · ' + scenario + (dark ? ' · 深色' : '') + '</title>\n' +
        '<style>html,body{height:100%;margin:0;background:' + (dark ? '#141414' : '#ffffff') + ';overflow:hidden}#ssh-center-app{height:100%}</style>\n' +
        '</head>\n<body>\n' + fragment + '\n</body>\n</html>\n';
}

function serveStatic(req, res, pathname) {
    let rel = '';
    const marker = '/static/';
    const idx = pathname.indexOf(marker);
    if (idx >= 0) rel = pathname.slice(idx + marker.length);
    if (!rel) {
        send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8' });
        return;
    }
    let decoded;
    try { decoded = decodeURIComponent(rel); } catch (e) { decoded = ''; }
    const parts = decoded.split(/[\\/]+/);
    if (!decoded || decoded.indexOf('\0') >= 0 || parts.indexOf('..') >= 0) {
        send(res, 400, 'Bad path', { 'Content-Type': 'text/plain; charset=utf-8' });
        return;
    }
    const file = path.resolve(STATIC_ROOT, decoded);
    if (file !== STATIC_ROOT && !file.startsWith(STATIC_ROOT + path.sep)) {
        send(res, 403, 'Forbidden', { 'Content-Type': 'text/plain; charset=utf-8' });
        return;
    }
    fs.stat(file, (err, stat) => {
        if (err || !stat.isFile()) {
            send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8' });
            return;
        }
        const ext = path.extname(file).toLowerCase();
        const type = MIME[ext] || 'application/octet-stream';
        fs.readFile(file, (readErr, data) => {
            if (readErr) {
                send(res, 500, 'Read error', { 'Content-Type': 'text/plain; charset=utf-8' });
                return;
            }
            send(res, 200, data, { 'Content-Type': type, 'Cache-Control': 'no-store' });
        });
    });
}

async function handleApi(req, res, scenario) {
    if (req.method !== 'POST') {
        send(res, 405, JSON.stringify({ status: false, msg: '请使用 POST 调用 mock 接口。', data: { code: 'METHOD_NOT_ALLOWED', details: {} } }),
            { 'Content-Type': 'application/json; charset=utf-8', 'Allow': 'POST' });
        return;
    }
    let op = '';
    let params = {};
    try {
        const body = await readBody(req, 1024 * 1024);
        const form = new URLSearchParams(body);
        op = form.get('op') || '';
        const rawParams = form.get('params');
        if (rawParams) {
            try { params = JSON.parse(rawParams); } catch (e) { throw new MockError('VALIDATION_ERROR', 'params 不是合法 JSON。'); }
        }
        if (!op) throw new MockError('VALIDATION_ERROR', '缺少 op 参数。');
        if (!params || typeof params !== 'object' || Array.isArray(params)) throw new MockError('VALIDATION_ERROR', 'params 必须是对象。');
        if (scenario === 'api-error') {
            if (scenario === 'api-error') await delayed(80);
            throw new MockError('INTERNAL', '模拟的接口故障：演示错误状态时可以切换场景。');
        }
        if (scenario === 'slow') await delayed(900);
        if (!centers.has(scenario)) centers.set(scenario, makeCenter(scenario));
        const center = centers.get(scenario);
        const data = center.handle(op, params);
        sendOk(res, data);
    } catch (err) {
        if (err instanceof MockError) {
            sendFail(res, err.code || 'INTERNAL', err.message || '模拟接口返回错误。', err.details || {});
        } else {
            console.error('[mock] 未预期错误', op, err);
            sendFail(res, 'INTERNAL', '模拟服务内部错误：' + (err && err.message ? err.message : '未知错误'));
        }
    }
}

const server = http.createServer(async (req, res) => {
    try {
        const url = new URL(req.url || '/', 'http://' + HOST + ':' + PORT);
        const pathname = url.pathname;
        const cookies = parseCookies(req.headers.cookie);

        if (req.method === 'GET' && (pathname === '/' || pathname === '/ssh_center/' || pathname === '/ssh_center/index.html')) {
            const queryScenario = url.searchParams.get('scenario');
            let scenario;
            let setCookie = '';
            if (queryScenario !== null) {
                scenario = safeScenario(queryScenario);
                if (!scenario) {
                    send(res, 400, '未知场景。可用：' + SCENARIOS.join('、'), { 'Content-Type': 'text/plain; charset=utf-8' });
                    return;
                }
                setCookie = COOKIE + '=' + encodeURIComponent(scenario) + '; Path=/; Max-Age=86400; SameSite=Lax';
                centers.set(scenario, makeCenter(scenario));
            } else {
                scenario = safeScenario(cookies[COOKIE]) || 'normal';
                if (!centers.has(scenario)) centers.set(scenario, makeCenter(scenario));
            }
            const theme = url.searchParams.get('theme') === 'dark' ? 'dark' : 'light';
            const html = wrapperHtml(readIndex(), scenario, theme);
            const headers = { 'Content-Type': 'text/html; charset=utf-8' };
            if (setCookie) headers['Set-Cookie'] = setCookie;
            send(res, 200, html, headers);
            return;
        }

        if (pathname === '/static/css/style.css') {
            fs.readFile(PANEL_PREVIEW_CSS, (err, data) => {
                if (err) { send(res, 500, 'Panel preview CSS missing', { 'Content-Type': 'text/plain; charset=utf-8' }); return; }
                send(res, 200, data, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-store' });
            });
            return;
        }

        if (pathname === '/layer-harness') {
            if (req.method !== 'GET' && req.method !== 'HEAD') {
                send(res, 405, 'Method not allowed', { 'Content-Type': 'text/plain; charset=utf-8' });
                return;
            }
            send(res, 200, layerHarnessHtml(), { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
            return;
        }

        if (pathname === '/raw-index') {
            fs.readFile(INDEX_FILE, (err, data) => {
                if (err) { send(res, 500, 'index missing', { 'Content-Type': 'text/plain; charset=utf-8' }); return; }
                send(res, 200, data, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
            });
            return;
        }

        if (pathname === '/vendor/jquery.min.js' || pathname === '/vendor/layer.js') {
            const file = pathname === '/vendor/layer.js' ? PANEL_LAYER_JS : PANEL_JQUERY_JS;
            fs.readFile(file, (err, data) => {
                if (err) { send(res, 404, 'vendor asset missing (set SSHC_PANEL_STATIC to a BaoTa panel static directory)', { 'Content-Type': 'text/plain; charset=utf-8' }); return; }
                send(res, 200, data, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
            });
            return;
        }

        if (pathname === '/favicon.ico') {
            res.writeHead(204);
            res.end();
            return;
        }

        if ((req.method === 'GET' || req.method === 'POST') && pathname === '/plugin' && url.searchParams.get('action') === 'getConfigHtml' && url.searchParams.get('name') === 'ssh_center') {
            fs.readFile(INDEX_FILE, (err, data) => {
                if (err) { send(res, 500, 'index missing', { 'Content-Type': 'text/plain; charset=utf-8' }); return; }
                send(res, 200, data, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
            });
            return;
        }

        if (pathname === '/plugin' || pathname.endsWith('/plugin')) {
            const scenario = safeScenario(cookies[COOKIE]) || 'normal';
            await handleApi(req, res, scenario);
            return;
        }

        if (pathname.indexOf('/static/') >= 0) {
            if (req.method !== 'GET' && req.method !== 'HEAD') {
                send(res, 405, 'Method not allowed', { 'Content-Type': 'text/plain; charset=utf-8' });
                return;
            }
            serveStatic(req, res, pathname);
            return;
        }

        send(res, 404, 'Not found. 打开 / 或 /?scenario=normal', { 'Content-Type': 'text/plain; charset=utf-8' });
    } catch (err) {
        console.error('[mock] 请求处理失败', err);
        if (!res.headersSent) sendFail(res, 'INTERNAL', '模拟服务内部错误。');
        else res.end();
    }
});

server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') {
        console.error('[mock] 端口 ' + PORT + ' 已被占用，请设置 SSHC_MOCK_PORT=其他端口 后重试。');
    } else {
        console.error('[mock] 服务启动失败：', err);
    }
    process.exitCode = 1;
});

server.listen(PORT, HOST, () => {
    console.log('[mock] SSH 管理中心预览已启动：http://' + HOST + ':' + PORT + '/');
    console.log('[mock] 可用场景（在 URL 后加 ?scenario=...）：' + SCENARIOS.join('、'));
    console.log('[mock] 例如：http://' + HOST + ':' + PORT + '/?scenario=empty');
    console.log('[mock] 仅使用内存假数据，不会修改本机账号或文件。按 Ctrl+C 结束。');
});
