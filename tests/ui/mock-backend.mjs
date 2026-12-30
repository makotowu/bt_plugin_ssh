/**
 * SSH 管理中心 · 预览用 mock 后端（仅开发/预览，不随插件发布）
 * 所有账号、密钥、日志均为内存里的假数据，不会触碰本机系统。
 */
import crypto from 'node:crypto';
import { isIP } from 'node:net';

export const SCENARIOS = ['normal', 'empty', 'degraded', 'logs-error', 'slow', 'api-error'];

const LOGIN_SHELLS = ['/bin/bash', '/bin/sh', '/bin/zsh', '/usr/bin/bash'];
const NOLOGIN_SHELLS = ['/usr/sbin/nologin', '/sbin/nologin', '/bin/false'];
const ALL_SHELLS = LOGIN_SHELLS.concat(NOLOGIN_SHELLS);
const RANGE_SECONDS = { '1h': 3600, '24h': 86400, '7d': 604800, '30d': 2592000 };
const RANGE_LABELS = { '1h': '最近 1 小时', '24h': '最近 24 小时', '7d': '最近 7 天', '30d': '最近 30 天' };
const PAGE_SIZES = [20, 50, 100];
const USERNAME_RE = /^[a-z_][a-z0-9_-]{0,31}$/;
const FINGERPRINT_RE = /^SHA256:[A-Za-z0-9+/]{43}=?$/;
const PUBLIC_KEY_TYPES = ['ssh-ed25519', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521', 'ssh-rsa'];
const ACTION_LABELS = {
    'account.create': '创建账号',
    'account.set_password': '设置密码',
    'account.lock_password': '锁定密码',
    'account.unlock_password': '解锁密码',
    'account.set_shell': '修改登录 Shell',
    'account.delete': '删除账号',
    'keys.add': '添加公钥',
    'keys.remove': '删除公钥',
    'keys.restore': '恢复公钥备份'
};
const RESULT_LABELS = { success: '成功', partial: '部分成功', failed: '失败' };

export class MockError extends Error {
    constructor(code, message, details) {
        super(message);
        this.name = 'MockError';
        this.code = code || 'INTERNAL';
        this.details = details || {};
    }
}

function nowSec() {
    return Math.floor(Date.now() / 1000);
}

function pad2(n) {
    return (n < 10 ? '0' : '') + n;
}

function formatTime(ts, offsetSeconds) {
    if (offsetSeconds === undefined) offsetSeconds = -new Date().getTimezoneOffset() * 60;
    const d = new Date((Number(ts) + offsetSeconds) * 1000);
    return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate()) + ' ' +
        pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes()) + ':' + pad2(d.getUTCSeconds());
}

function sha256Base64(text) {
    return crypto.createHash('sha256').update(text).digest('base64');
}

function fingerprintOf(blobB64) {
    let raw;
    try { raw = Buffer.from(blobB64, 'base64'); } catch (e) { raw = Buffer.alloc(0); }
    return 'SHA256:' + crypto.createHash('sha256').update(raw).digest('base64').replace(/=+$/, '');
}

function fakeFingerprint(label) {
    return 'SHA256:' + sha256Base64('fp:' + label).replace(/=+$/, '');
}

function randomPassword() {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    const bytes = crypto.randomBytes(20);
    let out = '';
    for (let i = 0; i < 20; i++) out += alphabet[bytes[i] % alphabet.length];
    return out;
}

function passwordState(hash) {
    const value = hash === undefined || hash === null ? '' : String(hash);
    if (value === '') return 'empty';
    if (value[0] === '!' || value[0] === '*') {
        const rest = value.replace(/^!+/, '');
        return rest.indexOf('$') === 0 ? 'locked' : 'unset';
    }
    return 'set';
}

function shellIsLogin(shell) {
    return LOGIN_SHELLS.indexOf(shell) >= 0 || (ALL_SHELLS.indexOf(shell) < 0 && !!shell);
}

function hashPassword(password) {
    return '$mock$' + sha256Base64(password + ':ssh-center-mock');
}

function cloneKeys(keys) {
    return (keys || []).map((k) => ({ ...k }));
}

function paginate(items, page, pageSize) {
    const total = items.length;
    const pages = Math.max(1, Math.ceil(total / pageSize));
    let p = Math.max(1, parseInt(page, 10) || 1);
    if (p > pages) p = pages;
    const start = (p - 1) * pageSize;
    return { items: items.slice(start, start + pageSize), total, page: p, pages };
}

function normalizePageSize(value, fallback) {
    const n = Number(value);
    return PAGE_SIZES.indexOf(n) >= 0 ? n : fallback;
}

function csvCell(value) {
    let s = value === null || value === undefined ? '' : String(value);
    s = s.replace(/\r?\n/g, ' ');
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
}

function timezoneName() {
    try {
        const parts = new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' }).formatToParts(new Date());
        const found = parts.find((p) => p.type === 'timeZoneName');
        return found ? found.value : 'LOCAL';
    } catch (e) {
        return 'LOCAL';
    }
}

export class MockCenter {
    constructor(scenario) {
        this.scenario = SCENARIOS.indexOf(scenario) >= 0 ? scenario : 'normal';
        this.now = nowSec();
        this.offsetSeconds = -new Date().getTimezoneOffset() * 60;
        this.accounts = [];
        this.audit = [];
        this.auditSeq = 0;
        this.backupSeq = 0;
        this.nextUid = 1001;
        this.logs = [];
        this._seed();
    }

    _fmt(ts) {
        return formatTime(ts, this.offsetSeconds);
    }

    _seed() {
        const normalData = this.scenario !== 'empty';
        if (normalData) {
            const now = this.now;
            const mkKey = (type, comment, label, opts) => {
                opts = opts || {};
                const b64 = sha256Base64('key:' + label) + sha256Base64('key2:' + label).slice(0, 12);
                return {
                    type: type,
                    comment: comment,
                    public_key: type + ' ' + b64,
                    options_present: !!opts.options,
                    duplicate_count: 1,
                    managed: opts.managed !== false,
                    added_at: opts.addedAt || null,
                    added_at_text: opts.addedAt ? this._fmt(opts.addedAt) : '',
                    supported: true,
                    fingerprint: opts.fingerprint || fingerprintOf(b64)
                };
            };
            const aliceLaptop = mkKey('ssh-ed25519', 'alice@laptop', 'alice-laptop', { addedAt: now - 864000 });
            const aliceCi = mkKey('ssh-rsa', 'ci-deploy@github', 'alice-ci', { managed: false });
            const rootKey = mkKey('ssh-ed25519', 'bastion-laptop', 'root-bastion', { addedAt: now - 2592000 });
            const deployKey = mkKey('ssh-ed25519', 'deploy-runner', 'deploy-runner', { addedAt: now - 172800 });
            const opsKey = mkKey('ecdsa-sha2-nistp256', 'ops-shared (legacy)', 'ops-shared', { options: true, managed: false });

            const aliceBackupKeys = cloneKeys([mkKey('ssh-ed25519', 'alice@laptop (old)', 'alice-old', { addedAt: now - 2000000 })]);

            this.accounts.push({
                username: 'root', uid: 0, gid: 0, gecos: '系统管理员', home: '/root', shell: '/bin/bash',
                passwordHash: '$mock$root-hash', keys: [rootKey], keysIssues: [], keysWarnings: [],
                previous_shell: '', backups: []
            });
            this.accounts.push({
                username: 'alice', uid: 1001, gid: 1001, gecos: 'Alice Chen · 应用运维', home: '/home/alice', shell: '/bin/bash',
                passwordHash: '$mock$alice-hash', keys: [aliceLaptop, aliceCi], keysIssues: [], keysWarnings: [],
                previous_shell: '', backups: [{
                    id: this._newBackupId(now - 1500000), created_at: now - 1500000, created_at_text: this._fmt(now - 1500000),
                    size: 820, key_count: aliceBackupKeys.length, keys: aliceBackupKeys
                }]
            });
            this.accounts.push({
                username: 'deploy', uid: 1002, gid: 1002, gecos: '部署专用 · 已停用交互登录', home: '/home/deploy', shell: '/usr/sbin/nologin',
                passwordHash: '!$mock$deploy-hash', keys: [deployKey], keysIssues: [], keysWarnings: [],
                previous_shell: '/bin/bash', backups: []
            });
            this.accounts.push({
                username: 'ops', uid: 1003, gid: 1003, gecos: 'Ops shared account', home: '/home/ops', shell: '/bin/bash',
                passwordHash: '*', keys: [], keysIssues: [],
                keysWarnings: ['~/.ssh 目录权限为 0777，可能被 sshd 的 StrictModes 拒绝；建议为 0700。'],
                previous_shell: '', backups: []
            });
            this.accounts.push({
                username: 'backup', uid: 1004, gid: 1004, gecos: 'Backup operator', home: '/home/backup', shell: '/bin/zsh',
                passwordHash: '', keys: [opsKey], keysIssues: [], keysWarnings: [],
                previous_shell: '', backups: []
            });
            this.accounts.push({
                username: 'daemon', uid: 1, gid: 1, gecos: '系统守护进程', home: '/usr/sbin', shell: '/usr/sbin/nologin',
                passwordHash: '*', keys: [], keysIssues: [], keysWarnings: [],
                previous_shell: '', backups: []
            });
            this.accounts.push({
                username: 'www', uid: 33, gid: 33, gecos: 'Web 服务账号', home: '/www', shell: '/usr/sbin/nologin',
                passwordHash: '*', keys: [], keysIssues: [], keysWarnings: [],
                previous_shell: '', backups: []
            });
            this.accounts.push({
                username: 'nobody', uid: 65534, gid: 65534, gecos: 'Nobody', home: '/nonexistent', shell: '/usr/sbin/nologin',
                passwordHash: '*', keys: [], keysIssues: [], keysWarnings: [],
                previous_shell: '', backups: []
            });
            this.nextUid = 1005;

            this.logs = this._buildLogs();

            this._audit('keys.add', 'alice', 'success', '添加公钥 alice@laptop（示例记录）', now - 9000, 'admin', '192.0.2.10');
            this._audit('account.set_password', 'alice', 'success', '已更新 alice 的密码（示例记录）', now - 7200, 'admin', '192.0.2.10');
            this._audit('account.create', 'Admin_User', 'failed', '用户名包含大写字母，不符合本机账号规则（示例失败记录）', now - 5400, 'ops-admin', '192.0.2.15');
            this._audit('account.lock_password', 'deploy', 'success', '锁定 deploy 的密码（示例记录）', now - 3600, 'admin', '192.0.2.10');
            this._audit('keys.remove', 'alice', 'success', '删除 fingerprint=示例指纹 的公钥（示例记录）', now - 600, 'admin', '192.0.2.10');
        }
    }

    _newBackupId(ts) {
        this.backupSeq += 1;
        const d = new Date((ts || this.now) * 1000 + this.offsetSeconds * 1000);
        const stamp = d.getUTCFullYear() + pad2(d.getUTCMonth() + 1) + pad2(d.getUTCDate()) + '-' +
            pad2(d.getUTCHours()) + pad2(d.getUTCMinutes()) + pad2(d.getUTCSeconds());
        return stamp + '-' + (this.backupSeq.toString(16).padStart(4, '0')) + '.bak';
    }

    _audit(action, target, result, message, ts, actor, clientIp) {
        this.auditSeq += 1;
        const at = ts || nowSec();
        this.audit.push({
            id: this.auditSeq,
            ts: at,
            actor: actor || 'admin',
            client_ip: clientIp || '192.0.2.10',
            action: action,
            action_label: ACTION_LABELS[action] || action,
            target: target || '—',
            result: result || 'success',
            result_label: RESULT_LABELS[result] || result || '成功',
            message: message || ''
        });
    }

    _buildLogs() {
        const now = this.now;
        const host = 'srv-mock';
        const mk = (offset, status, user, ip, port, auth, opts) => {
            opts = opts || {};
            const ts = now - offset;
            const time = this._fmt(ts);
            let message;
            if (status === 'success') {
                message = 'Accepted ' + auth + ' for ' + user + ' from ' + ip + ' port ' + port + ' ssh2' +
                    (opts.fingerprint ? ': ED25519 ' + opts.fingerprint : '');
            } else {
                message = 'Failed ' + auth + ' for ' + (opts.invalid ? 'invalid user ' : '') + user +
                    ' from ' + ip + ' port ' + port + ' ssh2';
            }
            return {
                ts: ts,
                time: time,
                status: status,
                user: user,
                ip: ip,
                port: port,
                auth: auth,
                invalid_user: !!opts.invalid,
                repeat: opts.repeat || 1,
                fingerprint: opts.fingerprint || '',
                raw: time + ' ' + host + ' sshd[4242]: ' + message
            };
        };
        const aliceFp = fakeFingerprint('alice-key');
        const rootFp = fakeFingerprint('root-key');
        return [
            mk(240, 'success', 'alice', '203.0.113.24', 51522, 'publickey', { fingerprint: aliceFp }),
            mk(360, 'success', 'alice', '198.51.100.7', 33110, 'password', {}),
            mk(520, 'failed', 'root', '203.0.113.66', 40210, 'password', { repeat: 7 }),
            mk(700, 'failed', 'admin', '192.0.2.45', 55123, 'password', { invalid: true, repeat: 2 }),
            mk(1100, 'failed', 'ops', '2001:db8::66', 22022, 'publickey', {}),
            mk(1900, 'success', 'alice', '2001:db8::1a', 60022, 'publickey', { fingerprint: aliceFp }),
            mk(2400, 'failed', 'deploy', '198.51.100.99', 41000, 'password', { repeat: 1 }),
            mk(3000, 'success', 'root', '203.0.113.5', 50022, 'publickey', { fingerprint: rootFp }),
            mk(86400 * 3, 'failed', 'test', '203.0.113.77', 44444, 'password', { invalid: true }),
            mk(86400 * 10, 'success', 'alice', '203.0.113.24', 51501, 'publickey', { fingerprint: aliceFp })
        ].sort((a, b) => b.ts - a.ts);
    }

    /* ------------------------------ 公共辅助 ------------------------------ */

    _account(username) {
        if (typeof username !== 'string' || !username) throw new MockError('VALIDATION_ERROR', '缺少账号名。', { field: 'username' });
        const acc = this.accounts.find((a) => a.username === username);
        if (!acc) throw new MockError('NOT_FOUND', '账号不存在：' + username);
        return acc;
    }

    _capabilities(acc, pwState) {
        if (acc.username === 'root') {
            return {
                reset_password: true, lock_password: false, unlock_password: false,
                change_shell: false, manage_keys: true, delete: false, require_confirm_username: true
            };
        }
        return {
            reset_password: true, lock_password: pwState === 'set', unlock_password: pwState === 'locked',
            change_shell: true, manage_keys: true, delete: true, require_confirm_username: false
        };
    }

    _accountView(acc) {
        const pw = passwordState(acc.passwordHash);
        return {
            username: acc.username, uid: acc.uid, gid: acc.gid, gecos: acc.gecos || '', home: acc.home,
            shell: acc.shell, is_root: acc.uid === 0 && acc.username === 'root',
            ssh_shell: shellIsLogin(acc.shell), password_state: pw,
            key_count: (acc.keys || []).length, previous_shell: acc.previous_shell || '',
            capabilities: this._capabilities(acc, pw)
        };
    }

    _shellOptions() {
        return { login: LOGIN_SHELLS.slice(), nologin: NOLOGIN_SHELLS.slice(), all: ALL_SHELLS.slice() };
    }

    _requireRootConfirm(acc, params) {
        if (acc.username === 'root' && (!params || params.confirm_username !== 'root')) {
            throw new MockError('VALIDATION_ERROR', '请输入 root 以确认此操作。', { field: 'confirm_username', requires_username_confirmation: true });
        }
    }

    _keyView(key) {
        return {
            fingerprint: key.fingerprint, type: key.type, comment: key.comment || '',
            public_key: key.public_key, options_present: !!key.options_present,
            duplicate_count: key.duplicate_count || 1, managed: !!key.managed,
            added_at: key.added_at || null,
            added_at_text: key.added_at_text || (key.added_at ? this._fmt(key.added_at) : ''),
            supported: key.supported !== false
        };
    }

    _parsePublicKey(text) {
        if (typeof text !== 'string') throw new MockError('VALIDATION_ERROR', '缺少公钥内容。', { field: 'public_key' });
        const value = text.trim();
        if (!value) throw new MockError('VALIDATION_ERROR', '请粘贴一个 SSH 公钥。', { field: 'public_key' });
        if (/[\r\n]/.test(value)) throw new MockError('VALIDATION_ERROR', '一次只能添加一个公钥，请移除多余的换行。', { field: 'public_key' });
        if (value.length > 8192) throw new MockError('VALIDATION_ERROR', '公钥内容过长。', { field: 'public_key' });
        const tokens = value.split(/\s+/);
        const type = tokens[0];
        if (PUBLIC_KEY_TYPES.indexOf(type) < 0) {
            throw new MockError('VALIDATION_ERROR', '不支持的公钥类型。仅支持 ssh-ed25519、ECDSA 和 RSA（≥ 2048 位）。', { field: 'public_key' });
        }
        const b64 = tokens[1] || '';
        if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64) || b64.length < 32) {
            throw new MockError('VALIDATION_ERROR', '公钥格式不正确。请粘贴一行完整的 OpenSSH 公钥（type + base64 + 可选注释）。', { field: 'public_key' });
        }
        const raw = Buffer.from(b64, 'base64');
        if (raw.length < 24) throw new MockError('VALIDATION_ERROR', '公钥内容无效或过短。', { field: 'public_key' });
        const comment = tokens.slice(2).join(' ').slice(0, 256);
        return {
            type: type, comment: comment, public_key: type + ' ' + b64,
            fingerprint: fingerprintOf(b64), options_present: false, duplicate_count: 1,
            managed: true, added_at: nowSec(), added_at_text: this._fmt(nowSec()), supported: true
        };
    }

    _pushBackup(acc) {
        const snapshot = cloneKeys(acc.keys);
        const ts = nowSec();
        acc.backups = acc.backups || [];
        acc.backups.unshift({
            id: this._newBackupId(ts), created_at: ts, created_at_text: this._fmt(ts),
            size: JSON.stringify(snapshot).length, key_count: snapshot.length, keys: snapshot
        });
        acc.backups = acc.backups.slice(0, 5);
    }

    _recordMutation(action, target, promiseFn) {
        return promiseFn();
    }

    /* ------------------------------ 登录日志 ------------------------------ */

    _source() {
        if (this.scenario === 'degraded') {
            return {
                kind: 'none', available: false, label: '不可用', files: [], notes: ['未找到 /var/log/auth.log、/var/log/secure，且 journalctl 不可用（模拟）。'],
                lines_scanned: 0, parse_errors: 0, generated_at: nowSec()
            };
        }
        if (this.scenario === 'logs-error') {
            throw new MockError('INTERNAL', '读取 SSH 日志时发生内部错误（模拟）。请稍后重试，或缩小时间范围。');
        }
        return {
            kind: 'file', available: true, label: '系统日志文件（auth.log）', files: ['auth.log', 'auth.log.1'],
            notes: [],
            lines_scanned: this.logs.length + 18, parse_errors: 0, generated_at: nowSec()
        };
    }

    _scriptLogs(params, forExport) {
        const source = this._source();
        const range = params.range === undefined ? '24h' : params.range;
        if (!RANGE_SECONDS[range]) throw new MockError('VALIDATION_ERROR', '时间范围参数不正确。', { field: 'range' });
        const status = params.status === undefined ? 'all' : params.status;
        if (['all', 'success', 'failed'].indexOf(status) < 0) throw new MockError('VALIDATION_ERROR', '结果筛选参数不正确。', { field: 'status' });
        const user = typeof params.user === 'string' ? params.user.trim() : '';
        const ip = typeof params.ip === 'string' ? params.ip.trim() : '';
        const keyword = typeof params.keyword === 'string' ? params.keyword.trim() : '';
        if (user.length > 64) throw new MockError('VALIDATION_ERROR', '账号筛选过长。', { field: 'user' });
        if (ip && (ip.length > 64 || isIP(ip) === 0)) throw new MockError('VALIDATION_ERROR', '来源 IP 格式不正确，请填写 IPv4 或 IPv6 地址。', { field: 'ip' });
        if (keyword.length > 100) throw new MockError('VALIDATION_ERROR', '关键字过长（最多 100 个字符）。', { field: 'keyword' });
        const since = this.now - RANGE_SECONDS[range];
        const until = this.now;
        const pageSize = normalizePageSize(params.page_size, 50);
        let page = parseInt(params.page, 10);
        if (!page || page < 1) page = 1;

        const window = {
            range: range, label: RANGE_LABELS[range], since: since, until: until,
            timezone: timezoneName(), offset_seconds: this.offsetSeconds
        };
        const emptyStats = { success_attempts: 0, failed_attempts: 0, total_attempts: 0 };
        if (!source.available) {
            return {
                items: [], total_rows: 0, page: 1, page_size: pageSize, stats: emptyStats,
                top_ips: [], top_users: [], window: window, source: source
            };
        }

        let scope = this.logs.filter((e) => e.ts >= since && e.ts <= until);
        if (user) scope = scope.filter((e) => e.user === user);
        if (ip) scope = scope.filter((e) => e.ip === ip);
        if (keyword) {
            const needle = keyword.toLowerCase();
            scope = scope.filter((e) => (e.raw || '').toLowerCase().indexOf(needle) >= 0 ||
                (e.user || '').toLowerCase().indexOf(needle) >= 0 || (e.ip || '').toLowerCase().indexOf(needle) >= 0);
        }
        let success = 0;
        let failed = 0;
        const ipCounts = new Map();
        const userCounts = new Map();
        scope.forEach((e) => {
            const weight = e.repeat || 1;
            if (e.status === 'success') success += weight;
            else {
                failed += weight;
                ipCounts.set(e.ip, (ipCounts.get(e.ip) || 0) + weight);
                userCounts.set(e.user, (userCounts.get(e.user) || 0) + weight);
            }
        });
        const topIps = Array.from(ipCounts.entries()).map(([k, v]) => ({ ip: k, count: v })).sort((a, b) => b.count - a.count || a.ip.localeCompare(b.ip)).slice(0, 5);
        const topUsers = Array.from(userCounts.entries()).map(([k, v]) => ({ user: k, count: v })).sort((a, b) => b.count - a.count || a.user.localeCompare(b.user)).slice(0, 5);
        const stats = { success_attempts: success, failed_attempts: failed, total_attempts: success + failed };
        let filtered = status === 'all' ? scope.slice() : scope.filter((e) => e.status === status);
        filtered.sort((a, b) => b.ts - a.ts);
        const total = filtered.length;

        if (forExport) {
            return { scope: filtered, stats: stats, top_ips: topIps, top_users: topUsers, window: window, source: source, total_rows: total };
        }

        const pages = Math.max(1, Math.ceil(total / pageSize));
        if (page > pages) page = pages;
        const start = (page - 1) * pageSize;
        return {
            items: filtered.slice(start, start + pageSize),
            total_rows: total,
            page: page,
            page_size: pageSize,
            stats: stats,
            top_ips: topIps,
            top_users: topUsers,
            window: window,
            source: source
        };
    }

    /* ------------------------------ 操作分发 ------------------------------ */

    handle(op, rawParams) {
        const params = rawParams || {};
        switch (op) {
            case 'meta.get': return this.meta();
            case 'dashboard.get': return this.dashboard();
            case 'accounts.list': return this.accountsList(params);
            case 'accounts.detail': return this.accountsDetail(params);
            case 'accounts.create': return this.accountsCreate(params);
            case 'accounts.set_password': return this.accountsSetPassword(params);
            case 'accounts.lock_password': return this.accountsLock(params);
            case 'accounts.unlock_password': return this.accountsUnlock(params);
            case 'accounts.set_shell': return this.accountsSetShell(params);
            case 'accounts.delete': return this.accountsDelete(params);
            case 'keys.list': return this.keysList(params);
            case 'keys.add': return this.keysAdd(params);
            case 'keys.remove': return this.keysRemove(params);
            case 'keys.backups': return this.keysBackups(params);
            case 'keys.restore': return this.keysRestore(params);
            case 'logs.query': return this.logsQuery(params);
            case 'logs.export': return this.logsExport(params);
            case 'audit.list': return this.auditList(params);
            default: throw new MockError('VALIDATION_ERROR', '未知操作：' + op);
        }
    }

    meta() {
        return {
        plugin: { name: 'ssh_center', title: 'SSH 管理中心', version: '1.0.0' },
            server: { now: nowSec(), timezone: timezoneName(), offset_seconds: this.offsetSeconds },
            ranges: [
                { key: '1h', label: '1 小时', seconds: 3600 },
                { key: '24h', label: '24 小时', seconds: 86400 },
                { key: '7d', label: '7 天', seconds: 604800 },
                { key: '30d', label: '30 天', seconds: 2592000 }
            ],
            page_sizes: PAGE_SIZES,
            limits: { audit_retention_days: 90 }
        };
    }

    dashboard() {
        const accounts = {
            total: 0, ssh_shell: 0, disabled_shell: 0, password_set: 0, password_locked: 0, no_key: 0
        };
        this.accounts.forEach((acc) => {
            const view = this._accountView(acc);
            accounts.total += 1;
            if (view.ssh_shell) accounts.ssh_shell += 1; else accounts.disabled_shell += 1;
            if (view.password_state === 'set') accounts.password_set += 1;
            if (view.password_state === 'locked') accounts.password_locked += 1;
            if (view.key_count === 0) accounts.no_key += 1;
        });

        let sshd;
        let logins;
        if (this.scenario === 'degraded') {
            sshd = {
                available: false, state: 'unavailable', unit: '', ports: [], settings: null,
                notes: ['模拟环境：sshd 服务管理与配置读取均不可用。'], error: '无法执行 sshd -T（模拟）'
            };
            logins = {
                available: false, label: '最近 24 小时', success_attempts: 0, failed_attempts: 0, total_attempts: 0,
                top_ips: [], top_users: [], source: this._source()
            };
        } else {
            sshd = {
                available: true, state: 'active', unit: 'sshd', ports: [22],
                settings: {
                    password_authentication: 'yes', permit_root_login: 'prohibit-password',
                    pubkey_authentication: 'yes', keyboard_interactive: 'yes'
                },
                notes: [], error: ''
            };
            let data;
            try {
                data = this._scriptLogs({ range: '24h', status: 'all' }, false);
                logins = {
                    available: true, label: '最近 24 小时',
                    success_attempts: data.stats.success_attempts, failed_attempts: data.stats.failed_attempts,
                    total_attempts: data.stats.total_attempts, top_ips: data.top_ips, top_users: data.top_users,
                    source: data.source
                };
            } catch (e) {
                const source = {
                    kind: 'none', available: false, label: '不可用', files: [],
                    notes: ['概览无法读取登录日志：' + (e && e.message ? e.message : '未知错误')],
                    lines_scanned: 0, parse_errors: 0, generated_at: nowSec()
                };
                logins = {
                    available: false, label: '最近 24 小时', success_attempts: 0, failed_attempts: 0, total_attempts: 0,
                    top_ips: [], top_users: [], source: source
                };
            }
        }
        return { sshd: sshd, accounts: accounts, logins: logins };
    }

    accountsList(params) {
        const search = typeof params.search === 'string' ? params.search.trim().toLowerCase() : '';
        const filter = params.filter || 'all';
        const allowed = ['all', 'ssh', 'disabled', 'locked', 'nopassword', 'nokey'];
        if (allowed.indexOf(filter) < 0) throw new MockError('VALIDATION_ERROR', '账号筛选参数不正确。', { field: 'filter' });
        const pageSize = normalizePageSize(params.page_size, 20);
        let page = parseInt(params.page, 10);
        if (!page || page < 1) page = 1;
        let views = this.accounts.map((acc) => this._accountView(acc));
        if (search) {
            views = views.filter((v) => (v.username + ' ' + (v.gecos || '') + ' ' + (v.home || '')).toLowerCase().indexOf(search) >= 0);
        }
        if (filter === 'ssh') views = views.filter((v) => v.ssh_shell);
        else if (filter === 'disabled') views = views.filter((v) => !v.ssh_shell);
        else if (filter === 'locked') views = views.filter((v) => v.password_state === 'locked');
        else if (filter === 'nopassword') views = views.filter((v) => v.password_state === 'unset' || v.password_state === 'empty' || v.password_state === 'unknown');
        else if (filter === 'nokey') views = views.filter((v) => v.key_count === 0);
        views.sort((a, b) => a.uid - b.uid || a.username.localeCompare(b.username));
        const paged = paginate(views, page, pageSize);
        return { items: paged.items, total: paged.total, page: paged.page, page_size: pageSize, uid_min: 1000 };
    }

    accountsDetail(params) {
        const acc = this._account(params.username);
        const view = this._accountView(acc);
        return {
            account: view,
            shell_options: this._shellOptions(),
            notes: acc.keysWarnings && acc.keysWarnings.length ? [] : []
        };
    }

    accountsCreate(params) {
        const username = typeof params.username === 'string' ? params.username.trim() : '';
        if (!username) throw new MockError('VALIDATION_ERROR', '请输入用户名。', { field: 'username' });
        if (!USERNAME_RE.test(username)) throw new MockError('VALIDATION_ERROR', '用户名需以小写字母或下划线开头，只能包含小写字母、数字、_ 和 -，最长 32 位。', { field: 'username' });
        if (this.accounts.some((a) => a.username === username)) throw new MockError('CONFLICT', '账号已存在：' + username, { field: 'username' });
        const shell = typeof params.shell === 'string' ? params.shell : '';
        if (ALL_SHELLS.indexOf(shell) < 0) throw new MockError('VALIDATION_ERROR', '登录 Shell 不在系统允许列表中。', { field: 'shell' });
        const mode = params.password_mode || 'none';
        if (['generate', 'custom', 'none'].indexOf(mode) < 0) throw new MockError('VALIDATION_ERROR', '初始凭据方式不正确。', { field: 'password_mode' });
        const publicKey = typeof params.public_key === 'string' ? params.public_key.trim() : '';
        if (mode === 'custom') {
            const password = typeof params.password === 'string' ? params.password : '';
            if (password.length < 12) throw new MockError('VALIDATION_ERROR', '密码至少需要 12 个字符。', { field: 'password' });
            if (password.length > 128) throw new MockError('VALIDATION_ERROR', '密码不能超过 128 个字符。', { field: 'password' });
            if (/[\r\n]/.test(password)) throw new MockError('VALIDATION_ERROR', '密码不能包含换行。', { field: 'password' });
            if (password.toLowerCase() === username.toLowerCase()) throw new MockError('VALIDATION_ERROR', '密码不能与用户名相同。', { field: 'password' });
        }
        if (mode === 'none' && !publicKey) {
            throw new MockError('VALIDATION_ERROR', '仅公钥登录时需要填写一个 SSH 公钥。', { field: 'public_key' });
        }
        let newKey = null;
        if (publicKey) newKey = this._parsePublicKey(publicKey);

        const uid = Math.max(1000, ...this.accounts.map((a) => a.uid || 0)) + 1;
        const generated = mode === 'generate' ? randomPassword() : null;
        let hash = '*';
        if (mode === 'generate') hash = hashPassword(generated);
        else if (mode === 'custom') hash = hashPassword(params.password);
        const acc = {
            username: username, uid: uid, gid: uid, gecos: '', home: '/home/' + username, shell: shell,
            passwordHash: hash, keys: newKey ? [newKey] : [], keysIssues: [], keysWarnings: [],
            previous_shell: '', backups: []
        };
        this.accounts.push(acc);
        this._audit('account.create', username, 'success', '创建账号 ' + username + '（Shell: ' + shell + '，' +
            (mode === 'generate' ? '初始密码已生成' : mode === 'custom' ? '已设置自定义密码' : '未设置密码') +
            (newKey ? '，已添加公钥' : '') + '）');
        const data = { account: this._accountView(acc), key_added: !!newKey, warnings: [] };
        if (generated) data.generated_password = generated;
        return data;
    }

    accountsSetPassword(params) {
        const acc = this._account(params.username);
        this._requireRootConfirm(acc, params);
        const mode = params.password_mode || 'custom';
        if (['generate', 'custom'].indexOf(mode) < 0) throw new MockError('VALIDATION_ERROR', '新密码方式不正确。', { field: 'password_mode' });
        const currentState = passwordState(acc.passwordHash);
        if (['locked', 'unset', 'empty'].indexOf(currentState) >= 0 && params.confirm_unlock !== true) {
            throw new MockError('CONFLICT', '该账号当前不能使用密码登录，设置密码后会启用密码认证。请确认后重试。', { requires_unlock_confirmation: true });
        }
        let generated = null;
        if (mode === 'custom') {
            const password = typeof params.password === 'string' ? params.password : '';
            if (password.length < 12) throw new MockError('VALIDATION_ERROR', '密码至少需要 12 个字符。', { field: 'password' });
            if (password.length > 128) throw new MockError('VALIDATION_ERROR', '密码不能超过 128 个字符。', { field: 'password' });
            if (/[\r\n]/.test(password)) throw new MockError('VALIDATION_ERROR', '密码不能包含换行。', { field: 'password' });
            if (password.toLowerCase() === acc.username.toLowerCase()) throw new MockError('VALIDATION_ERROR', '密码不能与用户名相同。', { field: 'password' });
            acc.passwordHash = hashPassword(password);
        } else {
            generated = randomPassword();
            acc.passwordHash = hashPassword(generated);
        }
        this._audit('account.set_password', acc.username, 'success', '已更新 ' + acc.username + ' 的密码' + (params.force_change ? '，并要求下次登录修改' : ''));
        const data = { account: this._accountView(acc), warnings: [] };
        if (generated) data.generated_password = generated;
        return data;
    }

    accountsLock(params) {
        const acc = this._account(params.username);
        if (acc.username === 'root') throw new MockError('FORBIDDEN', 'Root 账号不可在此锁定密码。');
        if (passwordState(acc.passwordHash) !== 'set') throw new MockError('CONFLICT', '当前没有可锁定的密码。');
        acc.passwordHash = '!' + acc.passwordHash;
        this._audit('account.lock_password', acc.username, 'success', '锁定 ' + acc.username + ' 的密码（不影响公钥与已登录会话）');
        return { account: this._accountView(acc) };
    }

    accountsUnlock(params) {
        const acc = this._account(params.username);
        if (acc.username === 'root') throw new MockError('FORBIDDEN', 'Root 账号不可在此解锁密码。');
        if (passwordState(acc.passwordHash) !== 'locked') throw new MockError('CONFLICT', '该账号当前没有被锁定的密码。');
        acc.passwordHash = acc.passwordHash.replace(/^!+/, '');
        this._audit('account.unlock_password', acc.username, 'success', '解锁 ' + acc.username + ' 的密码');
        return { account: this._accountView(acc), warnings: [] };
    }

    accountsSetShell(params) {
        const acc = this._account(params.username);
        if (acc.username === 'root') throw new MockError('FORBIDDEN', 'Root 账号的登录 Shell 不可在此修改。');
        const shell = typeof params.shell === 'string' ? params.shell : '';
        if (ALL_SHELLS.indexOf(shell) < 0) throw new MockError('VALIDATION_ERROR', '登录 Shell 不在系统允许列表中。', { field: 'shell' });
        const oldShell = acc.shell;
        if (shell === oldShell) {
            return { account: this._accountView(acc) };
        }
        const newIsLogin = LOGIN_SHELLS.indexOf(shell) >= 0;
        if (!newIsLogin) {
            if (LOGIN_SHELLS.indexOf(oldShell) >= 0) acc.previous_shell = oldShell;
            acc.shell = shell;
            this._audit('account.set_shell', acc.username, 'success', '禁用 ' + acc.username + ' 的 SSH 登录（Shell → ' + shell + '）');
        } else {
            acc.shell = shell;
            acc.previous_shell = '';
            this._audit('account.set_shell', acc.username, 'success', '将 ' + acc.username + ' 的登录 Shell 更新为 ' + shell);
        }
        return { account: this._accountView(acc) };
    }

    accountsDelete(params) {
        const acc = this._account(params.username);
        if (acc.username === 'root') throw new MockError('FORBIDDEN', 'Root 账号不可删除。');
        if (params.confirm_username !== acc.username) {
            throw new MockError('VALIDATION_ERROR', '请输入账号名 ' + acc.username + ' 以确认删除。', { field: 'confirm_username' });
        }
        const hadKeys = (acc.keys || []).length > 0;
        this.accounts = this.accounts.filter((a) => a.username !== acc.username);
        this._audit('account.delete', acc.username, 'success', '删除账号 ' + acc.username + (params.remove_home ? '，同时删除家目录与邮件' : '，保留家目录') + (hadKeys ? '；公钥已备份到插件数据目录' : ''));
        return { username: acc.username, home_removed: !!params.remove_home, backup_created: hadKeys, warnings: [] };
    }

    keysList(params) {
        const acc = this._account(params.username);
        const cap = this._capabilities(acc, passwordState(acc.passwordHash));
        const issues = acc.keysIssues || [];
        return {
            username: acc.username, path: '~/.ssh/authorized_keys', exists: (acc.keys || []).length > 0,
            keys: (acc.keys || []).map((k) => this._keyView(k)),
            issues: issues.slice(), warnings: (acc.keysWarnings || []).slice(),
            can_edit: issues.length === 0 && cap.manage_keys
        };
    }

    keysBackups(params) {
        const acc = this._account(params.username);
        const items = (acc.backups || []).map((b) => ({
            id: b.id, created_at: b.created_at, created_at_text: b.created_at_text, size: b.size, key_count: b.key_count
        }));
        return { username: acc.username, items: items, retention: 5 };
    }

    keysAdd(params) {
        const acc = this._account(params.username);
        this._requireRootConfirm(acc, params);
        if ((acc.keysIssues || []).length) throw new MockError('CONFLICT', '公钥文件存在问题，暂时无法修改：' + acc.keysIssues.join('；'));
        const key = this._parsePublicKey(params.public_key);
        if ((acc.keys || []).some((k) => k.fingerprint === key.fingerprint)) {
            throw new MockError('CONFLICT', '该公钥已存在，无需重复添加。', { field: 'public_key' });
        }
        this._pushBackup(acc);
        acc.keys = acc.keys || [];
        acc.keys.push(key);
        this._audit('keys.add', acc.username, 'success', '添加公钥' + (key.comment ? '「' + key.comment + '」' : '') + '（' + key.fingerprint + '）');
        return { username: acc.username, added: this._keyView(key), warnings: [] };
    }

    keysRemove(params) {
        const acc = this._account(params.username);
        this._requireRootConfirm(acc, params);
        const fp = typeof params.fingerprint === 'string' ? params.fingerprint : '';
        if (!FINGERPRINT_RE.test(fp)) throw new MockError('VALIDATION_ERROR', '公钥指纹格式不正确。', { field: 'fingerprint' });
        if ((acc.keysIssues || []).length) throw new MockError('CONFLICT', '公钥文件存在问题，暂时无法修改：' + acc.keysIssues.join('；'));
        const matches = (acc.keys || []).filter((k) => k.fingerprint === fp);
        if (!matches.length) throw new MockError('NOT_FOUND', '未找到指纹对应的公钥。');
        this._pushBackup(acc);
        acc.keys = (acc.keys || []).filter((k) => k.fingerprint !== fp);
        this._audit('keys.remove', acc.username, 'success', '删除公钥（' + fp + '）共 ' + matches.length + ' 条');
        return { username: acc.username, removed: matches.length, fingerprint: fp, warnings: [] };
    }

    keysRestore(params) {
        const acc = this._account(params.username);
        this._requireRootConfirm(acc, params);
        if ((acc.keysIssues || []).length) throw new MockError('CONFLICT', '公钥文件存在问题，暂时无法修改：' + acc.keysIssues.join('；'));
        const id = typeof params.backup_id === 'string' ? params.backup_id : '';
        const backup = (acc.backups || []).find((b) => b.id === id);
        if (!backup) throw new MockError('NOT_FOUND', '备份不存在或已被清理。');
        this._pushBackup(acc);
        acc.keys = cloneKeys(backup.keys);
        this._audit('keys.restore', acc.username, 'success', '恢复公钥备份 ' + id + '（' + acc.keys.length + ' 把公钥）');
        return { username: acc.username, restored: { id: backup.id, key_count: acc.keys.length }, warnings: [] };
    }

    logsQuery(params) {
        return this._scriptLogs(params || {}, false);
    }

    logsExport(params) {
        const data = this._scriptLogs(params || {}, true);
        if (!data.source.available) throw new MockError('UNSUPPORTED', '没有可导出的登录日志：日志来源不可用。');
        const rows = data.scope;
        const header = ['时间（服务器）', '结果', '账号', '无效用户', '来源 IP', '端口', '认证方式', '密钥指纹', '重复次数', '原始消息'];
        const lines = [header.map(csvCell).join(',')];
        rows.forEach((e) => {
            lines.push([
                e.time, e.status === 'success' ? '成功' : '失败', e.user, e.invalid_user ? '是' : '否',
                e.ip, e.port, e.auth, e.fingerprint || '', e.repeat || 1, e.raw || ''
            ].map(csvCell).join(','));
        });
        const content = '\ufeff' + lines.join('\r\n') + '\r\n';
        const stamp = formatTime(nowSec(), this.offsetSeconds).replace(/[-: ]/g, '').replace(/^(\d{8})(\d{6})$/, '$1-$2');
        return {
            filename: 'ssh-login-mock-' + stamp + '.csv',
            content: content,
            row_count: rows.length
        };
    }

    auditList(params) {
        const search = typeof params.keyword === 'string' ? params.keyword.trim().toLowerCase() : '';
        const pageSize = normalizePageSize(params.page_size, 20);
        let page = parseInt(params.page, 10);
        if (!page || page < 1) page = 1;
        let items = this.audit.slice();
        if (search) {
            items = items.filter((it) => [it.actor, it.action, it.action_label, it.target, it.message].join(' ').toLowerCase().indexOf(search) >= 0);
        }
        items.sort((a, b) => b.ts - a.ts || b.id - a.id);
        const mapped = items.map((it) => ({
            id: it.id, ts: it.ts, time: this._fmt(it.ts), actor: it.actor, client_ip: it.client_ip,
            action: it.action, action_label: it.action_label, target: it.target,
            result: it.result, result_label: it.result_label, message: it.message
        }));
        const paged = paginate(mapped, page, pageSize);
        return { items: paged.items, total: paged.total, page: paged.page, page_size: pageSize, retention_days: 90 };
    }
}
