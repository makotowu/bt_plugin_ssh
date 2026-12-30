/*!
 * 宝塔面板主题跟随模块  theme-follow.js  v1.0
 * -------------------------------------------------------------
 * 无需修改面板源码。在插件 index.html 中引入本文件后会自动：
 *   1. 读取面板当前深色/浅色状态(html.dark)
 *   2. 读取面板当前【实际生效】的主题色(优先主面板文档的 --el-color-primary,含用户自定义色)
 *   3. 读取面板圆角设置(interface.rounded)
 * 并把结果注册为 --btp-* CSS 变量(挂在插件所在页面的 <html> 上),同时暴露 window.BTPanelTheme API。
 *
 * 使用步骤:
 *   1) 把本文件放到插件的 static/js/ 目录;
 *   2) 在插件 index.html 中(使用 BTPanelTheme 的脚本之前)引入:
 *        <script src="/你的插件名/static/js/theme-follow.js"></script>
 *   3) 样式里直接使用以下变量(带 fallback 更稳):
 *        var(--btp-primary, #20a53a)
 *        var(--btp-primary-dark-2, #16943b)
 *        var(--btp-primary-light-3/5/7/8/9, ...)
 *        var(--btp-radius-small/base/medium/large/extra-large/round/extra-round/circle, ...)
 *   4) JS 里使用 API(见文件底部注释)。
 *
 * 原理: 面板打开插件时,插件 HTML 被注入到「软件商店页面」的 layer 中,该页是主面板的
 *       iframe(软件商店为 /software)。主面板 runtime 会把当前主题色实时写入其文档的
 *       <style id="bt-theme-colors">(--el-color-primary)。本模块通过 window.parent 读取该值,
 *       并用与面板 software.js colorGenerator 完全一致的算法生成色板。
 */
(function (window, document) {
    'use strict';

    /* ============ 调色算法(与面板 software.js colorGenerator 一致) ============ */
    var WHITE = { r: 255, g: 255, b: 255 }, BLACK = { r: 0, g: 0, b: 0 };
    var LIGHT_RATIOS = { 3: 0.3, 5: 0.5, 7: 0.7, 8: 0.8, 9: 0.9 };          // 浅色:light-N 向白色混合
    var DARK_LIGHT_RATIOS = { 3: 0.15, 5: 0.25, 7: 0.35, 8: 0.45, 9: 0.55 }; // 深色:light-N 向黑色混合
    var DARK_MODE_DARK_RATIOS = { 2: 0.3 };                                 // 深色:dark-2 向白色混合

    /* ============ 圆角取值表(与面板 runtime updateInterfaceRadius 一致) ============ */
    var RADIUS_MAP = {
        none:    ['0px', '0px', '0px', '0px', '0px', '0px', '50px'],
        smaller: ['2px', '2px', '2px', '4px', '6px', '4px', '25px'],
        small:   ['2px', '4px', '6px', '8px', '12px', '20px', '50px'],
        medium:  ['4px', '6px', '8px', '12px', '16px', '24px', '50px'],
        large:   ['6px', '8px', '12px', '16px', '20px', '28px', '50px']
    };
    var RADIUS_NAMES = ['small', 'base', 'medium', 'large', 'extra-large', 'round', 'extra-round'];

    /* ============ 颜色解析(兼容 hex / rgb / rgba) ============ */
    function parseColor(str) {
        str = (str || '').trim();
        if (!str) return null;
        var m = str.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
        if (m) {
            var h = m[1];
            if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
            return { r: parseInt(h.substr(0, 2), 16), g: parseInt(h.substr(2, 2), 16), b: parseInt(h.substr(4, 2), 16) };
        }
        m = str.match(/^rgba?\(([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
        if (m) return { r: Math.round(+m[1]), g: Math.round(+m[2]), b: Math.round(+m[3]) };
        return null;
    }
    function mixColors(c1, c2, ratio) {
        return {
            r: Math.round(c1.r * (1 - ratio) + c2.r * ratio),
            g: Math.round(c1.g * (1 - ratio) + c2.g * ratio),
            b: Math.round(c1.b * (1 - ratio) + c2.b * ratio)
        };
    }
    function rgbToHex(c) {
        return '#' + ((1 << 24) + (c.r << 16) + (c.g << 8) + c.b).toString(16).slice(1);
    }

    /* ============ 读取面板状态 ============ */
    // 主面板文档:插件在软件商店 iframe 中时,parent 即主面板;独立打开时 parent 即自身
    function panelDocument() {
        try { return (window.parent && window.parent.document) || document; } catch (e) { return document; }
    }

    // 面板当前实际生效的主题色:优先读主面板的 --el-color-primary(runtime 实时维护,含用户自定义)
    function readPanelColor() {
        var color = '';
        try {
            color = getComputedStyle(panelDocument().documentElement).getPropertyValue('--el-color-primary');
        } catch (e) { }
        color = (color || '').trim();
        if (!color) {
            var theme = window.vite_public_panel_theme || {};
            color = (theme.theme && theme.theme.color) || '';
        }
        return color || '#20a53a';
    }

    function readPanelRadius() {
        var theme = window.vite_public_panel_theme || {};
        var r = (theme.interface && theme.interface.rounded) || '';
        return RADIUS_MAP[r] ? r : 'medium';
    }

    function readIsDark() {
        return document.documentElement.classList.contains('dark');
    }

    /* ============ 状态与变量注册 ============ */
    var state = { isDark: false, color: '#20a53a', radius: 'medium' };
    var listeners = [];

    function applyVars() {
        var root = document.documentElement;
        var vars = {};

        // 主题色及其明暗变体
        var c = parseColor(state.color);
        if (c) {
            var lightRatios = state.isDark ? DARK_LIGHT_RATIOS : LIGHT_RATIOS;
            vars['--btp-primary'] = state.color;
            vars['--btp-primary-dark-2'] = rgbToHex(mixColors(c, state.isDark ? WHITE : BLACK, state.isDark ? DARK_MODE_DARK_RATIOS[2] : 0.2));
            Object.keys(lightRatios).forEach(function (k) {
                vars['--btp-primary-light-' + k] = rgbToHex(mixColors(c, state.isDark ? BLACK : WHITE, lightRatios[k]));
            });
        }

        // 圆角
        var vals = RADIUS_MAP[state.radius] || RADIUS_MAP.medium;
        RADIUS_NAMES.forEach(function (n, i) { vars['--btp-radius-' + n] = vals[i]; });
        vars['--btp-radius-circle'] = '100%';

        Object.keys(vars).forEach(function (k) { root.style.setProperty(k, vars[k]); });
    }

    function emit() {
        var snapshot = { isDark: state.isDark, color: state.color, radius: state.radius };
        listeners.slice().forEach(function (cb) {
            try { cb(snapshot); } catch (e) { }
        });
    }

    function refresh(source, colorHint) {
        state.isDark = readIsDark();
        state.color = colorHint || readPanelColor();
        state.radius = readPanelRadius();
        applyVars();
        emit();
    }

    /* ============ 事件监听(实时跟随) ============ */
    // 1) 面板 runtime 广播 {type:'theme-change', theme, preset, color}
    window.addEventListener('message', function (ev) {
        var d = ev.data;
        if (d && d.type === 'theme-change') {
            refresh('postMessage', d.color);
        }
    });

    // 2) 本页 html 的 class / data-theme 变化(深色切换兜底)
    if (window.MutationObserver) {
        new MutationObserver(function () { refresh('class'); })
            .observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] });
    }

    // 3) 主面板把主题色写入 <style id="bt-theme-colors">,监听其内容变化(捕获未广播场景)
    try {
        var ts = panelDocument().getElementById('bt-theme-colors');
        if (ts && window.MutationObserver) {
            new MutationObserver(function () { refresh('panelStyle'); })
                .observe(ts, { childList: true, characterData: true, subtree: true });
        }
    } catch (e) { }

    /* ============ 初始化 ============ */
    refresh('init');

    /* ============ 公开 API ============
     * BTPanelTheme.isDark()   -> bool   当前是否深色
     * BTPanelTheme.color()    -> string 当前主题色(hex/rgb)
     * BTPanelTheme.radius()   -> string 当前圆角档位(none|smaller|small|medium|large)
     * BTPanelTheme.onChange(cb) -> 订阅变化,回调参数 {isDark, color, radius}
     * BTPanelTheme.refresh()  -> 手动刷新
     */
    window.BTPanelTheme = {
        isDark: function () { return state.isDark; },
        color: function () { return state.color; },
        radius: function () { return state.radius; },
        onChange: function (cb) { if (typeof cb === 'function') listeners.push(cb); return window.BTPanelTheme; },
        refresh: function () { refresh('manual'); return window.BTPanelTheme; }
    };
})(window, document);
