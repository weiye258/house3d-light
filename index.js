/* 房屋状态锚定 (House State) · SillyTavern 扩展
 * 房间 = 酒馆群聊；世界观提示词 + 单人视线/听觉感知 + （）标签规则引擎。
 * 群聊下每个成员单独调 API 前（GROUP_MEMBER_DRAFTED）只注入「该角色自己」的感知行，
 * 物理上杜绝角色全知；预设/角色卡/世界书仍由酒馆原生 Generate 组装。
 */
const MODULE = 'house-state';
const VERSION = '1.62';
const MANIFEST_VERSION = '1.62.0';
const PROMPT_KEY = 'house-state-snapshot';
const LORE_KEY = 'house-state-lore';
const PROTOCOL_KEY = 'house-state-protocol';
const LOG_ENDPOINT = '/api/plugins/house-state-log/perception';
const DEFAULT_RES_BASE = 'http://127.0.0.1:8752';
const DEFAULT_RES_PORT = 8752;
const RES_PLUGIN_API = '/api/plugins/house-state-3d-res';
const VRM_FILE_RE = /^[A-Za-z0-9_.\-]+\.vrm$/;
const IN_CHAT = 1;           // extension_prompt_types.IN_CHAT (SillyTavern 1.18)
const ROLE_SYSTEM = 0;       // extension_prompt_roles.SYSTEM
const GROUP_CHATS_URL = '/scripts/group-chats.js';
const MAIN_URL = '../../../../script.js';

const MANIFEST_URL = (() => {
    try { return new URL('manifest.json', import.meta.url).href; }
    catch (e) { return '/scripts/extensions/third-party/house-state/manifest.json'; }
})();
const HOUSE_URL = (() => {
    try { return new URL('house.html?v=' + VERSION, import.meta.url).href; }
    catch (e) { return '/scripts/extensions/third-party/house-state/house.html?v=' + VERSION; }
})();
const VRM_URL = (() => {
    try { return new URL('house-vrm.html?v=' + VERSION, import.meta.url).href; }
    catch (e) { return '/scripts/extensions/third-party/house-state/house-vrm.html?v=' + VERSION; }
})();

let houseFrame = null;
let housePopup = null;
let houseVrmPopup = null;
let uiMounted = false;
let PHYS = null;

async function phys() {
    if (!PHYS) {
        await import('./physics.js?v=' + VERSION);
        PHYS = globalThis.HousePhysics;
    }
    return PHYS;
}
const P = () => PHYS || globalThis.HousePhysics;

function ctxNow() {
    try {
        return window.SillyTavern && typeof window.SillyTavern.getContext === 'function'
            ? window.SillyTavern.getContext() : null;
    } catch (e) { return null; }
}

function store(ctx) {
    const es = ctx && (ctx.extensionSettings || ctx.extension_settings);
    if (!es) return null;
    if (!es[MODULE] || typeof es[MODULE] !== 'object') es[MODULE] = { enabled: true, chats: {}, roomGroups: {}, lore: {} };
    const s = es[MODULE];
    if (!s.chats || typeof s.chats !== 'object') s.chats = {};
    if (!s.roomGroups || typeof s.roomGroups !== 'object') s.roomGroups = {};
    if (!s.lore || typeof s.lore !== 'object') s.lore = {};
    return s;
}

// VRM 3D 舞台资源服务地址（手机 Termux 的 house-state-3d-res 服务，默认 8752）
function getResBase(ctx) {
    const s = store(ctx);
    const raw = s && typeof s.resBase === 'string' ? s.resBase.trim() : '';
    return (raw || DEFAULT_RES_BASE).replace(/\/+$/, '');
}

function normResPort(v) {
    const n = Number(v);
    return (Number.isFinite(n) && n >= 1024 && n <= 65535) ? Math.round(n) : DEFAULT_RES_PORT;
}

// 手机目录：house-state-3d 资源包所在目录（和 Live2D/VRM 桌宠的「桌宠目录」同款设计）
function getResDir(ctx) {
    const s = store(ctx);
    return s && typeof s.resDir === 'string' ? s.resDir.trim() : '';
}
function getResPort(ctx) {
    const s = store(ctx);
    return normResPort(s && s.resPort);
}

async function resPluginReq(pathname, method, body) {
    try {
        const ctx = ctxNow();
        const headers = Object.assign({ 'Content-Type': 'application/json' }, ctx && ctx.getRequestHeaders ? ctx.getRequestHeaders() : {});
        const r = await fetch(RES_PLUGIN_API + pathname, {
            method: method || 'GET',
            headers,
            credentials: 'same-origin',
            body: body ? JSON.stringify(body) : undefined,
        });
        let j = null;
        try { j = await r.json(); } catch (e) {}
        if (!r.ok) return Object.assign({ ok: false, httpStatus: r.status, error: (j && (j.error || j.message)) || ('HTTP ' + r.status) }, j || {});
        return j || { ok: false, error: '资源服务插件返回空响应' };
    } catch (e) {
        return { ok: false, error: e.message };
    }
}

function resPluginStatusText(st) {
    if (!st || !st.ok) {
        if (st && st.httpStatus === 404) return '资源服务：未连接（酒馆未加载 house-state-3d-res 服务端插件；把插件放到 plugins/ 后重启酒馆）';
        return '资源服务：未连接' + (st && st.error ? '（' + st.error + '）' : '（服务端插件无响应）');
    }
    const how = st.owned ? '酒馆已拉起' : (st.external ? '已有服务在运行' : '未运行');
    const dir = st.resolvedResDir || st.resDir || '（未找到目录）';
    let t = '资源服务：' + (st.running ? '运行中 · ' + how : '未运行') + (st.pid ? ' · PID ' + st.pid : '') + ' · 端口 ' + st.port + ' · 目录 ' + dir;
    if (st.error) t += ' · ' + st.error;
    return t;
}

// 把原独立 house-state-3d 插件里绑定的 VRM 模型按角色名迁到合并后的存档（只补空值，不覆盖已选）
function migrateLegacyVrm(ctx) {
    if (!ctx) return 0;
    const es = ctx.extensionSettings || ctx.extension_settings;
    const legacy = es && es['house-state-3d'];
    if (!legacy || !legacy.chats) return 0;
    const st = getState(ctx);
    if (!st || !Array.isArray(st.actors)) return 0;
    const key = chatKey(ctx);
    const lc = legacy.chats[key] || legacy.chats.default;
    if (!lc || !Array.isArray(lc.actors)) return 0;
    const alias = (a) => {
        const names = [String(a && a.name || '').trim(), String(a && a.id || '')];
        if (names.includes('我') || names.includes('aser')) names.push('我', 'aser');
        return names.filter(Boolean);
    };
    let changed = 0;
    for (const a of st.actors) {
        if (!a || a.vrm && VRM_FILE_RE.test(a.vrm)) continue;
        const names = alias(a);
        const hit = lc.actors.find(x => x && x.vrm && VRM_FILE_RE.test(x.vrm) && alias(x).some(n => names.includes(n)));
        if (hit) { a.vrm = hit.vrm; changed++; }
    }
    if (changed) saveState(ctx, st);
    return changed;
}

// 即时落盘 + 同步指纹：替代 debounce，避免"用户改了但磁盘还是旧的"
// 串行合并写盘：酒馆在 Windows 上用 write-file-atomic，多个 saveSettings 并发会 EBUSY 报错；
// 同一时刻只允许一个保存请求在飞，期间的请求合并成下一轮，调用方拿到的 Promise 仍会等到落盘完成。
let saveRunning = false;
let saveQueuedCtx = null;
let saveWaiters = [];
let silentSaveTimer = 0;
// 3D 漫游静默回传的合批落盘：内存状态立即更新，磁盘最多每 ~400ms 写一次，避免边走边高频写 settings.json
function queueSilentSave() {
    if (silentSaveTimer) return;
    silentSaveTimer = setTimeout(() => {
        silentSaveTimer = 0;
        void saveNow(ctxNow());
    }, 400);
}
async function runSaveSettings(ctx) {
    try {
        if (ctx && typeof ctx.saveSettings === 'function') return await ctx.saveSettings();
        const main = await import(MAIN_URL);
        if (typeof main.saveSettings === 'function') return await main.saveSettings();
    } catch (e) {
        console.error('[house-state] saveSettings failed', e);
    }
}
async function drainSaveQueue() {
    try {
        while (saveQueuedCtx) {
            const c = saveQueuedCtx;
            saveQueuedCtx = null;
            const ws = saveWaiters;
            saveWaiters = [];
            await runSaveSettings(c);
            for (const w of ws) w();
        }
    } finally {
        saveRunning = false;
        // 极小概率：退出前又来了新请求
        if (saveQueuedCtx) { saveRunning = true; void drainSaveQueue(); }
    }
}
function saveNow(ctx) {
    if (silentSaveTimer) { clearTimeout(silentSaveTimer); silentSaveTimer = 0; }
    try {
        const s = store(ctx);
        if (s) {
            const key = chatKey(ctx);
            const st = s.chats && s.chats[key];
            const lk = loreKey(ctx);
            s.sync = {
                ts: Date.now(),
                version: VERSION,
                key,
                clock: st ? String(st.clock || '') : '',
                actors: st && Array.isArray(st.actors) ? st.actors.length : 0,
                loreKey: lk,
                loreLen: s.lore && Object.prototype.hasOwnProperty.call(s.lore, lk) ? String(s.lore[lk] || '').length : 0,
            };
        }
    } catch (e) {}
    return new Promise((resolve) => {
        saveQueuedCtx = ctx || saveQueuedCtx;
        saveWaiters.push(resolve);
        if (!saveRunning) { saveRunning = true; void drainSaveQueue(); }
    });
}

// 把任意 rejection reason 展开成可读文本：Error/stack、HTTP Response、普通对象、字符串
function describeErr(err) {
    if (err == null) return 'null';
    if (typeof err === 'string') return err;
    if (err instanceof Error || (err && err.stack)) {
        const st = String(err.stack || '').trim();
        if (st) return st;
        return ((err.name ? err.name + ': ' : '') + (err.message || '')).trim() || String(err);
    }
    if (typeof err === 'object') {
        if (typeof err.status === 'number') {
            return 'HTTP ' + err.status + (err.statusText ? ' ' + err.statusText : '') + (err.url ? ' ' + err.url : '') + (err.message ? ' | ' + err.message : '');
        }
        try {
            const seen = new WeakSet();
            const j = JSON.stringify(err, (k, v) => {
                if (typeof v === 'object' && v !== null) {
                    if (seen.has(v)) return '[circular]';
                    seen.add(v);
                }
                if (typeof v === 'string' && v.length > 300) return v.slice(0, 300) + '…';
                return v;
            });
            if (j && j !== '{}') return j;
        } catch (e) {}
        try {
            const keys = Object.keys(err);
            if (keys.length) return keys.map(k => k + '=' + String(err[k]).slice(0, 200)).join('; ');
        } catch (e) {}
        try { return Object.prototype.toString.call(err) + ' ' + String(err); } catch (e) {}
    }
    return String(err);
}

function chatKey(ctx) {
    if (!ctx) return 'default';
    if (ctx.groupId) return 'group:' + String(ctx.groupId);
    if (ctx.chatId) return 'chat:' + String(ctx.chatId);
    if (ctx.characterId !== null && ctx.characterId !== undefined) {
        const ch = ctx.characters && ctx.characters[ctx.characterId];
        return 'char:' + String(ch ? (ch.name || ctx.characterId) : ctx.characterId);
    }
    return 'default';
}

// 酒馆 groups[].members 存的是角色卡文件名（如 "王秀兰.png"），不是 characters 数组下标。
// 必须按 avatar 匹配角色卡，否则群成员永远解析成 0 人。
function charByAvatar(ctx, file) {
    if (!ctx || !Array.isArray(ctx.characters) || !file) return null;
    const hit = ctx.characters.find(c => c && c.avatar === file);
    if (hit) return hit;
    const idx = Number(file);
    return Number.isInteger(idx) && idx >= 0 && idx < ctx.characters.length ? ctx.characters[idx] : null;
}

function roster(ctx) {
    const names = [];
    if (ctx && ctx.name1) names.push(ctx.name1);
    if (ctx && ctx.groupId && Array.isArray(ctx.groups)) {
        const g = ctx.groups.find(x => x.id == ctx.groupId);
        if (g && Array.isArray(g.members)) {
            for (const m of g.members) {
                const ch = charByAvatar(ctx, m);
                if (ch && ch.name && !names.includes(ch.name)) names.push(ch.name);
            }
        }
    }
    if (ctx && Array.isArray(ctx.characters)) {
        for (const ch of ctx.characters) {
            if (ch && ch.name && !names.includes(ch.name)) names.push(ch.name);
        }
    }
    return names;
}

function cards(ctx) {
    const list = [];
    const thumb = (file) => {
        if (!file || file === 'none') return '';
        try { return ctx.getThumbnailUrl ? ctx.getThumbnailUrl('avatar', file) : ''; }
        catch (e) { return ''; }
    };
    const pushCard = (ch, inGroup) => {
        if (!ch || !ch.name) return;
        const idx = Array.isArray(ctx.characters) ? ctx.characters.indexOf(ch) : -1;
        list.push({ id: idx >= 0 ? String(idx) : '', name: ch.name, avatar: thumb(ch.avatar), isUser: false, inGroup: !!inGroup });
    };
    const me = (ctx && ctx.name1) || '我';
    list.push({ id: '', name: me, avatar: '', isUser: true, inGroup: false });
    if (ctx && ctx.groupId && Array.isArray(ctx.groups)) {
        const g = ctx.groups.find(x => x.id == ctx.groupId);
        if (g && Array.isArray(g.members)) {
            for (const m of g.members) pushCard(charByAvatar(ctx, m), true);
        }
    }
    if (ctx && Array.isArray(ctx.characters)) {
        ctx.characters.forEach((ch, idx) => {
            if (ch && ch.name && !list.some(x => x.name === ch.name)) pushCard(ch, false);
        });
    }
    return list;
}

function groupList(ctx) {
    if (!ctx || !Array.isArray(ctx.groups)) return [];
    return ctx.groups.map(g => ({
        id: String(g.id), name: String(g.name || '未命名群聊'), chatId: String(g.chat_id || ''),
        members: (Array.isArray(g.members) ? g.members : [])
            .map(m => { const ch = charByAvatar(ctx, m); return ch && ch.name; }).filter(Boolean),
        strategy: Number(g.activation_strategy ?? 0),
    }));
}

function roomMap(ctx) {
    const s = store(ctx);
    if (!s) return {};
    // 清理已被酒馆删掉的群聊映射
    const ids = new Set(groupList(ctx).map(g => g.id));
    let dirty = false;
    for (const k of Object.keys(s.roomGroups)) {
        if (!ids.has(String(s.roomGroups[k]))) { delete s.roomGroups[k]; dirty = true; }
    }
    if (dirty) { void saveNow(ctx); }
    return s.roomGroups;
}

function getRules(ctx) {
    const s = store(ctx);
    const lib = P();
    return (s && Array.isArray(s.rules) && s.rules.length) ? s.rules : (lib ? lib.DEFAULT_RULES : []);
}
function getMapId(ctx) {
    const s = store(ctx);
    const lib = P();
    const raw = s && s.mapId ? String(s.mapId) : '';
    if (lib && lib.getMap) return lib.getMap(raw).id;
    return raw || 'house';
}
function getCfg(ctx) {
    const s = store(ctx);
    const lib = P();
    const cfg = Object.assign({}, lib ? lib.DEFAULT_CFG : {}, (s && s.cfg) || {});
    cfg.mapId = getMapId(ctx);
    return cfg;
}
function loreKey(ctx) {
    return chatKey(ctx);
}
function adoptLoreFromMemberChat(s, ctx, key) {
    // 迁移旧数据：以前在世界观面板填的内容，可能落在单聊键 chat:<成员名> - <时间> 上
    // （比如地图当时被顶回单聊王秀兰）。进入含该成员的群聊房间时认领过来，只在群聊键完全不存在时才做。
    try {
        if (!s || !s.lore || typeof s.lore !== 'object') return null;
        if (!/^group:/.test(String(key))) return null;
        if (Object.prototype.hasOwnProperty.call(s.lore, key)) return null;
        const gid = String(key).slice(6);
        const g = ((ctx && ctx.groups) || []).find(x => String(x.id) === gid);
        const members = (g && Array.isArray(g.members) ? g.members : []).map(m => String(m).replace(/\.png$/i, ''));
        if (!members.length) return null;
        let found = '';
        for (const k of Object.keys(s.lore)) {
            if (!k.startsWith('chat:')) continue;
            const base = k.slice(5);
            if (members.some(m => m && base.startsWith(m + ' - '))) {
                const v = String(s.lore[k] || '');
                if (v.length > found.length) found = v;
            }
        }
        if (!found) return null;
        s.lore[key] = found;
        return found;
    } catch (e) { return null; }
}
function getLore(ctx) {
    const s = store(ctx);
    const key = loreKey(ctx);
    // settings 里已存在该房间的键（哪怕主动清空成空串）就以它为准，
    // 不再回退 localStorage，避免旧草稿把已清空的世界观"复活"或造成读/写不一致。
    if (s && s.lore && key && Object.prototype.hasOwnProperty.call(s.lore, key)) {
        return String(s.lore[key] || '');
    }
    const adopted = adoptLoreFromMemberChat(s, ctx, key);
    if (adopted !== null) {
        try { void saveNow(ctx); } catch (e) {}
        return adopted;
    }
    let v = '';
    if (key) {
        try { v = String(localStorage.getItem('house-state:lore:' + key) || ''); } catch (e) {}
    }
    return v;
}

// 当前群聊里的真实成员（不含玩家自己）：room = 酒馆群聊，成员以角色卡为准
function rosterCards(ctx) {
    if (!ctx || !ctx.groupId) return [];
    return cards(ctx).filter(c => c && c.inGroup && !c.isUser && c.name);
}

function defaultState(ctx) {
    const cs = cards(ctx);
    const me = cs.find(c => c.isUser) || cs[0] || { name: '我' };
    const members = rosterCards(ctx);
    const bots = members.length ? members : [cs.find(c => !c.isUser) || { name: '角色' }];
    const lib = P();
    const mapId = getMapId(ctx);
    const actors = [];
    const s1 = (lib && lib.suggestSpot) ? lib.suggestSpot(mapId, '客厅', 0) : { room: '客厅', x: 210, y: 190 };
    actors.push({ id: 'a1', name: me.name, cardId: me.id, avatar: me.avatar, room: s1.room, x: s1.x, y: s1.y, facing: 20 });
    bots.forEach((bot, k) => {
        const sp = (lib && lib.suggestSpot)
            ? lib.suggestSpot(mapId, k === 0 ? '厨房' : '客厅', k + 1)
            : { room: k === 0 ? '厨房' : '客厅', x: k === 0 ? 620 : 340, y: k === 0 ? 130 : 150 };
        actors.push({
            id: 'a' + (k + 2), name: bot.name, cardId: bot.id || '', avatar: bot.avatar || '',
            room: sp.room, x: sp.x, y: sp.y, facing: k === 0 ? 200 : 180,
        });
    });
    return { clock: '20:30', actors };
}

// 房间绑定的是酒馆群聊：群成员变化（或旧存档里只有「我 + 角色」占位时）自动把
// 真实群成员补进房间，替换默认占位「角色」，并记住本次群成员指纹，避免用户手动删除后被反复加回。
function reconcileRosterActors(ctx, st) {
    try {
        if (!ctx || !ctx.groupId || !st || !Array.isArray(st.actors)) return false;
        const members = rosterCards(ctx);
        if (!members.length) return false;
        const sig = String(ctx.groupId) + '::' + members.map(c => c.name).slice().sort().join('|');
        if (st.rosterSig === sig) return false;
        const cs = cards(ctx);
        const userCard = cs.find(c => c.isUser) || null;
        const memberNames = new Set(members.map(c => String(c.name)));
        const userNames = new Set([ctx.name1, userCard && userCard.name].filter(Boolean).map(String));
        if (!memberNames.has('我')) userNames.add('我'); // 旧存档里玩家叫「我」；若群成员里真有叫「我」的角色卡则不混用
        const knownNames = new Set(cs.map(c => String(c.name)));
        const isPlayer = (a) => a && (a.id === 'a1' || userNames.has(String(a.name || '')));
        // 旧版默认存档留下的空壳角色（名字是「角色」之类，没有绑定任何角色卡）
        const placeholders = st.actors.filter(a => a && !isPlayer(a)
            && !memberNames.has(String(a.name || ''))
            && !a.cardId && !a.avatar
            && !knownNames.has(String(a.name || '')));
        const lib = P();
        const mapId = getMapId(ctx);
        let ph = 0;
        let changed = false;
        for (const c of members) {
            if (st.actors.some(a => a && a.name === c.name)) continue;
            if (ph < placeholders.length) {
                const a = placeholders[ph++];
                a.name = c.name;
                a.cardId = c.id || '';
                a.avatar = c.avatar || '';
                changed = true;
            } else {
                const n = st.actors.length;
                const sp = (lib && lib.suggestSpot) ? lib.suggestSpot(mapId, '客厅', n) : { room: '客厅', x: 340, y: 150 };
                st.actors.push({
                    id: 'a' + Date.now().toString(36) + n, name: c.name, cardId: c.id || '', avatar: c.avatar || '',
                    room: sp.room, x: sp.x, y: sp.y, facing: 180,
                });
                changed = true;
            }
        }
        while (ph < placeholders.length) {
            const dead = placeholders[ph++];
            st.actors = st.actors.filter(a => a !== dead);
            changed = true;
        }
        st.rosterSig = sig;
        void saveNow(ctx);
        return changed;
    } catch (e) { return false; }
}

function getState(ctx) {
    const s = store(ctx);
    if (!s) return defaultState(ctx);
    const key = chatKey(ctx);
    if (!s.chats[key]) s.chats[key] = defaultState(ctx);
    const st = s.chats[key];
    // 当前地图变了（或旧存档坐标不合法）时，把角色坐标适配到这张地图的几何里
    const lib = P();
    if (lib && lib.remapActorToMap && Array.isArray(st.actors)) {
        const mapId = getMapId(ctx);
        const mp = lib.getMap ? lib.getMap(mapId) : null;
        const rev = (mp && mp.layoutRev) ? mp.layoutRev : 1;
        const revKey = (mp && mp.geomId) ? mp.geomId : mapId;
        if (!st.mapRev || typeof st.mapRev !== 'object') st.mapRev = {};
        const force = st.mapRev[revKey] !== rev; // 地图几何升级过：旧存档坐标全部重算，避免落在墙里
        let moved = 0;
        st.actors = st.actors.map((a, i) => {
            const pos = lib.remapActorToMap(a, mapId, i, force);
            if (!pos.moved) return a;
            moved++;
            return Object.assign({}, a, { room: pos.room, x: pos.x, y: pos.y });
        });
        if (force) st.mapRev[revKey] = rev;
        if (moved || force) void saveNow(ctx);
    }
    reconcileRosterActors(ctx, st);
    return st;
}

function saveState(ctx, state) {
    const s = store(ctx);
    if (!s) return;
    s.chats[chatKey(ctx)] = state;
    void saveNow(ctx);
}

function normActor(a, mapId) {
    const lib = P();
    const mid = mapId || getMapId(ctxNow());
    const mp = lib && lib.getMap ? lib.getMap(mid) : null;
    const rooms = mp ? mp.rooms : (lib ? lib.ROOMS : ['客厅']);
    const bb = (lib && lib.mapBounds) ? lib.mapBounds(mp) : [40, 40, 960, 580];
    const minX = bb[0] + 4, minY = bb[1] + 4, maxX = bb[2] - 4, maxY = bb[3] - 4;
    return {
        id: String(a.id || Math.random().toString(36).slice(2, 8)),
        name: String(a.name || '未命名').trim().slice(0, 40),
        cardId: a.cardId === undefined || a.cardId === null ? '' : String(a.cardId),
        avatar: String(a.avatar || '').slice(0, 300),
        room: rooms.includes(a.room) ? a.room : rooms[0],
        x: Math.round(Math.max(minX, Math.min(maxX, Number(a.x ?? (minX+maxX)/2) || (minX+maxX)/2))),
        y: Math.round(Math.max(minY, Math.min(maxY, Number(a.y ?? (minY+maxY)/2) || (minY+maxY)/2))),
        facing: Math.round(((Number(a.facing ?? 0) || 0) % 360 + 360) % 360),
        sprite: String(a.sprite || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32),
        vrm: VRM_FILE_RE.test(String(a.vrm || '')) ? String(a.vrm) : '',
        aliases: normalizeAliases(a.aliases),
    };
}

// 切换地图：把当前房间的角色位置适配到新地图几何（房间名兼容则保留该房间，否则回落到客厅安全站位）
function remapStateToMap(state, mapId) {
    const lib = P();
    if (!state || !Array.isArray(state.actors)) return 0;
    let moved = 0;
    if (lib && lib.remapActorToMap) {
        const mp = lib.getMap ? lib.getMap(mapId) : null;
        const rev = (mp && mp.layoutRev) ? mp.layoutRev : 1;
        const revKey = (mp && mp.geomId) ? mp.geomId : mapId;
        if (!state.mapRev || typeof state.mapRev !== 'object') state.mapRev = {};
        state.mapRev[revKey] = rev;
        state.actors = state.actors.map((a, i) => {
            const pos = lib.remapActorToMap(a, mapId, i);
            if (pos.moved) moved++;
            return Object.assign({}, a, { room: pos.room, x: pos.x, y: pos.y });
        });
    }
    return moved;
}

// 从当前聊天最后一条消息解析本次发声事件（音量/传播/定向目标）
function lastSpeech(ctx) {
    const lib = P();
    if (!lib || !ctx || !Array.isArray(ctx.chat)) return null;
    let last = null;
    for (let i = ctx.chat.length - 1; i >= 0; i--) {
        const m = ctx.chat[i];
        if (m && !m.is_system && m.mes) { last = m; break; }
    }
    if (!last) return null;
    const stripped = lib.stripMoveTags(last.mes);
    const parsed = lib.parseTags(stripped.text, getRules(ctx), roster(ctx));
    return Object.assign({ speaker: String(last.name || ''), text: stripped.text, cleanText: lib.stripTags(stripped.text), moveIntent: stripped.intent },
        parsed.effective, { targetNames: parsed.targetNames, rulesApplied: parsed.rulesApplied, unknownTags: parsed.unknownTags });
}

// 只构造「actorName 这个人」能看见/听见的快照，杜绝全知
function buildSnapshot(state, actorName, ctx, speech) {
    const lib = P();
    if (!lib) return '[空间事实：物理引擎尚未加载，暂不注入视野]';
    const actors = (Array.isArray(state.actors) ? state.actors : []).map(a => normActor(a, getMapId(ctx)));
    const me = actors.find(a => a.name === actorName) || null;
    const cfg = getCfg(ctx);
    const lines = [
        `[空间事实 · 时钟 ${String(state.clock || '--:--').slice(0, 16)}]`,
        `在场角色：${actors.map(a => `<${a.name}>`).join('、') || '无'}（房间归属仅由你自己的视线行提供）`,
        `隔断：实墙完全遮挡视线与声音；磨砂玻璃只见轮廓、声音发闷；门洞通视通声。`,
    ];
    lines.push('【约束】只依据上面的视野与听觉回应：你听不到或只听到残字的话，就当不知道或没听清，不要复述原文；你在哪个房间以「你所在」为准，系统没给你换位置前不要自称在别的房间；只有明确叫你（叫你的名字或称呼）、或明确对你说「过来/去某处」时，才在台词末尾写移动指令【接近:对方】或【去:房间名】；叫的是别人时不要抢着过去、不要替对方回应，否则系统不会让你挪动。');
    if (me) {
        const v = lib.visualFor ? lib.visualFor(me, actors, cfg) : { sight: lib.perceptionFor(me, actors, speech, cfg).sight, furniture: [] };
        const sight = (v.sight || []).map(s =>
            s.level === 'clear' ? `清晰看见<${s.name}>(${s.room}${s.anchor ? '·' + s.anchor + '旁' : ''})` :
            s.level === 'silhouette' ? `透过磨砂玻璃看见<${s.name}>的轮廓(${s.room})` : null
        ).filter(Boolean);
        const blind = (v.sight || []).filter(s => s.level === 'none').map(s => s.name);
        const furn = (v.furniture || []).slice(0, 4);
        let furnLine = furn.length ? furn.join('；') : '';
        if ((v.sight || []).some(s => s.level === 'silhouette') && !furn.some(x => x.includes('经门洞'))) {
            furnLine = furnLine ? furnLine + '；隔磨砂玻璃仅见人影与光亮，无法辨认陈设' : '隔磨砂玻璃仅见人影与光亮，无法辨认陈设';
        }
        // 一句话只有一个声源：只对最后发言者计算听觉，不把其他角色当成同时在说话
        const src = speech && speech.speaker ? actors.find(a => a.name === speech.speaker) : null;
        let hearLine = '无', heardLine = '';
        if (src && src.name !== me.name) {
            const d = lib.hearDetail(src, me, speech, cfg);
            if (d.level !== 'none') {
                const heard = lib.fragmentText(speech.text, d.keep, src.name + '->' + me.name);
                const q = d.level === 'clear' ? '完整' : d.level === 'muffled' ? '发闷漏字' : '只剩零星残字';
                hearLine = d.level === 'clear' ? `听清<${src.name}>` : `隐约听见<${src.name}>(${q})`;
                heardLine = `你听见<${src.name}>的话（${q}）：「${heard}」`;
                if (speech.rulesApplied.length) {
                    heardLine += `\n这句话的发声方式：${speech.rulesApplied.join(' + ')}${speech.targetNames.length ? '；定向对象：' + speech.targetNames.join('、') : ''}`;
                }
            }
        }
        // 当前角色的视野放在本轮上下文的最后一段
        const ownRoom = (lib.roomAt ? lib.roomAt(me.x, me.y, lib.getMap ? lib.getMap(cfg.mapId).roomRects : undefined) : '') || me.room;
        const ownAnchor = lib.nearestFurniture ? lib.nearestFurniture(me, cfg) : null;
        lines.push(`[你 = <${me.name}> 此刻的视野 · 只属于你 · 本轮最后追加]`);
        lines.push(`你所在：${ownRoom}${ownAnchor ? '·' + ownAnchor + '旁' : ''}`);
        lines.push(`视线：${sight.length ? sight.join('、') : '无清晰目标'}${blind.length ? '；看不到[' + blind.join('、') + ']' : ''}`);
        if (furnLine) lines.push(`可见陈设：${furnLine}`);
        lines.push(`听觉：${hearLine}`);
        if (heardLine) lines.push(heardLine);
    } else {
        const nm = String(actorName || '').trim();
        const names = actors.map(a => a.name).join('、') || '无';
        lines.push(nm
            ? `[单聊未绑定房间：当前角色卡 <${nm}> 不在本房间角色（${names}）里，没有你的独占视野。请先在副屏顶部「房间（群聊）」里选择已绑定的群聊再发消息。]`
            : `[未指定房间角色：本房间角色为（${names}）。群聊下会按发言角色逐个注入；单聊请先在副屏顶部「房间（群聊）」选已绑定的群聊。]`);
    }
    return lines.join('\n');
}

// 玩家全知视图：逐角色一行，只列「该角色能看到 / 听到什么」
function buildOverview(state, ctx, speech) {
    const lib = P();
    if (!lib) return [];
    const actors = (Array.isArray(state.actors) ? state.actors : []).map(a => normActor(a, getMapId(ctx)));
    const cfg = getCfg(ctx);
    const src = speech && speech.speaker ? actors.find(a => a.name === speech.speaker) : null;
    return actors.map((a) => {
        const v = lib.visualFor ? lib.visualFor(a, actors, cfg) : { sight: lib.perceptionFor(a, actors, speech, cfg).sight };
        const sight = (v.sight || []).map(s =>
            s.level === 'clear' ? `看见<${s.name}>(${s.room}${s.anchor ? '·' + s.anchor + '旁' : ''}${s.via === 'door' ? '·门洞' : ''})` :
            s.level === 'silhouette' ? `轮廓<${s.name}>(${s.room})` : null
        ).filter(Boolean).join('、') || '无';
        let hear = '无';
        if (src && src.name !== a.name) {
            const d = lib.hearDetail(src, a, speech, cfg);
            if (d.level !== 'none') {
                const heard = lib.fragmentText(speech.text, d.keep, src.name + '->' + a.name);
                hear = d.level === 'clear' ? `听清<${src.name}>：「${heard}」`
                    : d.level === 'muffled' ? `闷声漏字<${src.name}>「${heard}」`
                    : `残字<${src.name}>「${heard}」`;
            }
        }
        return `<${a.name}> 视线：${sight} ｜ 听觉：${hear}`;
    });
}

// 把精简的逐角色感知摘要打到酒馆后台 cmd（不发送世界观、预设或完整上下文）
let reportTimer = null;
let pendingReport = null;
let pendingMoveNote = '';
function reportPerception(ctx, state, speech) {
    pendingReport = { ctx, state, speech };
    if (reportTimer) return;
    reportTimer = setTimeout(() => {
        reportTimer = null;
        const cur = pendingReport;
        pendingReport = null;
        if (!cur || !cur.ctx) return;
        const lib = P();
        const lines = buildOverview(cur.state, cur.ctx, cur.speech);
        if (pendingMoveNote) { lines.unshift(pendingMoveNote); pendingMoveNote = ''; }
        if (cur.speech && cur.speech.speaker) {
            lines.unshift(`发言 <${cur.speech.speaker}>（${cur.speech.rulesApplied.join('+') || '正常'}）：「${lib ? lib.stripTags(cur.speech.text).slice(0, 140) : ''}」`);
        }
        const g = cur.ctx.groupId ? groupList(cur.ctx).find(x => x.id === String(cur.ctx.groupId)) : null;
        try {
            fetch(LOG_ENDPOINT, {
                method: 'POST',
                headers: Object.assign({ 'Content-Type': 'application/json' }, cur.ctx.getRequestHeaders ? cur.ctx.getRequestHeaders() : {}),
                body: JSON.stringify({ room: g ? g.name : '单聊', lines }),
            }).catch(() => {});
        } catch (e) {}
    }, 260);
}

// 模型在台词末尾写【接近:角色名】/【去:房间名】后，随机挑一个能看见目标的合法落点执行
const handledMessages = new WeakSet();
function resolveMoveIntentTarget(intent, actors, ctx) {
    if (!intent || !intent.target) return intent;
    const t = String(intent.target).trim();
    if (!t) return intent;
    const low = t.toLowerCase();
    if (actors.some(a => a && (String(a.name) === t || String(a.id) === t))) return intent;
    const me = actors.find(a => a && (a.id === 'a1' || a.name === '我'));
    if (me) {
        const aliases = ['我', '自己', '玩家', 'user', 'you'];
        if (ctx && ctx.name1) aliases.push(String(ctx.name1));
        try {
            const uc = (cards(ctx) || []).find(c => c && c.isUser);
            if (uc && uc.name) aliases.push(String(uc.name));
        } catch (e) {}
        // 模型常把提示里的玩家写成酒馆用户名（如 aser），房间里的玩家角色名是「我」
        if (aliases.some(n => n && n.trim().toLowerCase() === low)) return Object.assign({}, intent, { target: me.name });
    }
    // 只写名/字（如「建国」）时，唯一匹配到场角色名也认
    const part = actors.filter(a => a && a.name && a.name !== '我' &&
        (a.name.toLowerCase().includes(low) || low.includes(a.name.toLowerCase())));
    if (part.length === 1) return Object.assign({}, intent, { target: part[0].name });
    // 模型写称呼（如【接近:妈妈】）时按角色填的「称呼」或角色卡别称解析到真名
    try {
        const hit = [];
        for (const a of actors) {
            if (!a || !a.name) continue;
            const al = normalizeAliases(a.aliases);
            try {
                const ch = (Array.isArray(ctx && ctx.characters) ? ctx.characters : []).find(c => c && c.name === a.name);
                if (ch) for (const w of cardAliases(ch)) if (!al.includes(w)) al.push(w);
            } catch (e) {}
            if (al.some(w => w && w.toLowerCase() === low)) hit.push(a.name);
        }
        if (hit.length === 1) return Object.assign({}, intent, { target: hit[0] });
    } catch (e) {}
    return intent;
}
function moveMsgKey(ctx, message, index) {
    return [chatKey(ctx), String(index), String(message && message.name || ''), String(message && message.send_date || ''), String(message && message.mes || '').length].join('|');
}
function applyMoveIntent(ctx, message, moveKey) {
    if (!message || typeof message !== 'object' || handledMessages.has(message)) return false;
    handledMessages.add(message);
    try { return applyMoveIntentInner(ctx, message, moveKey); }
    catch (e) { reportError('applyMoveIntent', e); return false; }
}
function applyLastMoveIntent(ctx) {
    const chat = ctx && ctx.chat;
    if (!Array.isArray(chat) || !chat.length) return false;
    const idx = chat.length - 1;
    return applyMoveIntent(ctx, chat[idx], moveMsgKey(ctx, chat[idx], idx));
}
// 刷新/重载后补执行最后一条还没被记录的移动指令（例如旧版本因目标名不识别导致没走成）
function recoverLastMove(ctx) {
    try {
        const lib = P();
        const chat = ctx && ctx.chat;
        if (!lib || !Array.isArray(chat) || !chat.length) return false;
        const s = store(ctx);
        if (!s) return false;
        const idx = chat.length - 1;
        const m = chat[idx];
        if (!m || m.is_user || m.is_system) return false;
        const stripped = lib.stripMoveTags(m.mes);
        if (!stripped.intent) return false;
        const key = moveMsgKey(ctx, m, idx);
        if (s.lastMoveKey === key) return false;
        // 移动是地图状态，不受「注入到当前聊天上下文」开关影响：关掉注入也照样执行模型写出的移动
        return applyMoveIntent(ctx, m, key);
    } catch (e) { reportError('recoverLastMove', e); return false; }
}
let recoverMoveTimer = null, recoverMoveTries = 0;
function scheduleRecoverMove(tries) {
    clearTimeout(recoverMoveTimer);
    recoverMoveTries = tries == null ? 12 : tries;
    const step = () => {
        const c = ctxNow();
        if (recoverLastMove(c)) return;
        if (--recoverMoveTries > 0) recoverMoveTimer = setTimeout(step, 800);
    };
    recoverMoveTimer = setTimeout(step, 600);
}
function applyMoveIntentInner(ctx, message, moveKey) {
    const lib = P();
    if (!lib || !ctx || !Array.isArray(ctx.chat)) return false;
    const stripped = lib.stripMoveTags(message.mes);
    if (!stripped.intent) return false;
    const s0 = store(ctx);
    if (moveKey && s0 && s0.lastMoveKey === moveKey) return false;
    const state = getState(ctx);
    const actors = (state.actors || []).map(a => normActor(a, getMapId(ctx)));
    const mover = actors.find(a => a.name === String(message.name || ''));
    if (!mover) return false;
    const intent = resolveMoveIntentTarget(stripped.intent, actors, ctx);
    const plan = lib.planMove(mover, intent, actors, getCfg(ctx));
    if (!plan.ok) {
        pendingMoveNote = `[移动未执行] <${mover.name}> 想【${stripped.intent.target}】：${plan.reason}`;
        reportPerception(ctx, state, lastSpeech(ctx));
        return false;
    }
    const beforeRoom = mover.room;
    mover.x = plan.x; mover.y = plan.y; mover.room = plan.room; mover.facing = plan.facing;
    state.actors = actors;
    const s = store(ctx);
    if (s && moveKey) s.lastMoveKey = moveKey;
    saveState(ctx, state);
    pendingMoveNote = `[移动已执行] <${mover.name}> 从${beforeRoom}移至${plan.room}(${plan.x},${plan.y})，面向【${plan.target || intent.target}】`;
    syncPromptFor(null);
    refreshPreview();
    pushToViews(ctx, state);
    reportPerception(ctx, state, lastSpeech(ctx));
    return true;
}

// 历史遮蔽：酒馆群聊会把整份聊天记录原文发给每个成员，模型因此看得到自己「听不到」的话。
// 在请求发出前（CHAT_COMPLETION_PROMPT_READY）把当前成员听不到 / 只听到残字的他人消息
// 替换成他实际听到的样子；只改内存里即将发出的 messages，不动群聊记录与界面。
// 用不可见标记 U+2063 保证重复触发时幂等。
const MASK_MARK = '\u2063';
let draftedName = '';
// 诊断：把最终发往 API 的 messages 概况落盘到 settings.lastPrompt，
// 用来定位「400 Empty input messages」这类问题（是 messages 真为空，还是被裁光/被过滤）。
function diagPrompt(tag, arr) {
    try {
        const ctx = ctxNow();
        if (!ctx) return;
        const a = Array.isArray(arr) ? arr : [];
        const s = store(ctx);
        if (!s) return;
        const roles = {};
        for (const m of a) { const r = (m && m.role) || 'none'; roles[r] = (roles[r] || 0) + 1; }
        s.lastPrompt = {
            ts: Date.now(),
            version: VERSION,
            tag: String(tag || ''),
            n: a.length,
            roles,
            chatLen: Array.isArray(ctx.chat) ? ctx.chat.length : -1,
            groupId: String(ctx.groupId || ''),
            name2: String(ctx.name2 || ''),
            draft: String(draftedName || ''),
            sample: a.slice(0, 8).map(m => ({
                r: m && m.role,
                c: String((m && typeof m.content === 'string') ? m.content : JSON.stringify(m && m.content || '')).slice(0, 70),
            })),
        };
        void saveNow(ctx);
    } catch (e) { /* 诊断失败不能影响生成 */ }
}
// 流程打点：每轮发送后各阶段（发送→起草→prompt→收到→结束）的时间戳落到 settings.lastFlow，
// 用来判断「发了消息但没生成」是卡在哪一步（哪个点没来）。sent 会重置整轮。
function flowMark(name, extra) {
    try {
        const ctx = ctxNow();
        if (!ctx) return;
        const s = store(ctx);
        if (!s) return;
        const f = (name === 'sent') ? {} : (s.lastFlow || {});
        f[name] = Date.now();
        if (extra && typeof extra === 'object') Object.assign(f, extra);
        s.lastFlow = f;
        void saveNow(ctx);
    } catch (e) { /* 诊断失败不影响生成 */ }
}
function maskChatHistory(chat, ctx, meName) {
    try {
        const lib = P();
        if (!lib || !Array.isArray(chat) || !ctx || !ctx.groupId) return 0;
        const s = store(ctx);
        if (s && s.enabled === false) return 0;
        const state = getState(ctx);
        const actors = (Array.isArray(state.actors) ? state.actors : []).map(a => normActor(a, getMapId(ctx)));
        const me = actors.find(a => a.name === meName);
        if (!me) return 0;
        const cfg = getCfg(ctx);
        const rules = getRules(ctx);
        const names = Array.from(new Set([...actors.map(a => a.name), ...roster(ctx)]));
        const playerName = String(ctx.name1 || '我');
        // 只处理能明确对应到聊天记录的消息：先精确匹配原文，避免误伤人设/系统提示等无前缀文本
        const exact = new Map();
        if (Array.isArray(ctx.chat)) {
            for (const c of ctx.chat) {
                if (!c || c.is_system || !c.mes) continue;
                const mes = String(c.mes).replace(/\r/g, '');
                const nm = String(c.name || '');
                if (nm) exact.set((nm + ': ' + mes).trim(), c);
                exact.set(mes.trim(), c);
            }
        }
        let masked = 0;
        for (const m of chat) {
            if (!m || typeof m.content !== 'string' || m.role === 'system') continue;
            if (m.content.includes(MASK_MARK)) continue;
            let prefix = '', body = m.content, speaker = '', isPlayer = false;
            const rec = exact.get(m.content.trim());
            if (rec) {
                isPlayer = !!rec.is_user;
                speaker = String(rec.name || (rec.is_user ? playerName : ''));
                if (speaker) {
                    const head = body.startsWith(speaker + ': ') ? speaker + ': '
                        : body.startsWith(speaker + '：') ? speaker + '：' : '';
                    if (head) body = body.slice(head.length).replace(/^\s+/, '');
                }
            } else {
                // 退回：带群成员名字前缀的消息（长消息被截断时原文对不上，只能靠前缀认人）
                const pm = /^([^:\n]{1,32})[:：]\s?/.exec(body);
                if (!pm) continue;
                const cand = pm[1].trim();
                if (!names.includes(cand)) continue;
                speaker = cand; prefix = pm[0]; body = body.slice(pm[0].length);
                isPlayer = cand === playerName;
            }
            if (!speaker) continue;
            const stripped = lib.stripMoveTags(body);
            const lead = prefix || (speaker + ': ');
            // 玩家（我）就在场，自己/玩家的话永远不该被遮蔽，只剥移动指令
            if (isPlayer || speaker === playerName || speaker === me.name) {
                // 自己的话：原文保留，只剥掉给系统看的移动指令
                if (stripped.text !== body) m.content = lead + stripped.text;
                continue;
            }
            const src = actors.find(a => a.name === speaker);
            if (!src) {
                m.content = lead + `（${speaker}不在场，你听不见这句话）` + MASK_MARK;
                masked++;
                continue;
            }
            const parsed = lib.parseTags(stripped.text, rules, names);
            const ev = Object.assign({ speaker, text: stripped.text, cleanText: lib.stripTags(stripped.text) }, parsed.effective,
                { targetNames: parsed.targetNames, rulesApplied: parsed.rulesApplied });
            const d = lib.hearDetail(src, me, ev, cfg);
            if (d.level === 'none') {
                m.content = lead + '（这句话你听不见，只有隐约的说话声）' + MASK_MARK;
                masked++;
            } else if (d.level === 'clear') {
                if (stripped.text !== body) m.content = lead + stripped.text;
            } else {
                const heard = lib.fragmentText(stripped.text, d.keep, src.name + '->' + me.name);
                m.content = lead + '「' + heard + '」（听不清）' + MASK_MARK;
                masked++;
            }
        }
        return masked;
    } catch (e) { reportError('maskChatHistory', e); return 0; }
}

// 群聊谁接话：酒馆 NATURAL 模式自带「提到谁谁回答」，但点名用 extractAllWords（/\b\w+\b/ 只认 ASCII），
// 纯中文名永远抽不到词；而且它只是「被点名的人必回」，其他人仍按 talkativeness 掷骰，不是只让被点的接；
// 另外用户消息进 Generate 时 textarea 已清空，isUserInput=false → 上一位说话者会被 ban。
// 在用户发送时按「自然提到角色名（或角色卡 别称/别名/昵称 里的称呼）/ （角色名）标签 / 广播」接管：
// 临时调整在场成员的 talkativeness 与 allow_self_responses（只改内存，生成结束立刻还原）——
// 点到一个/多个人 → 只让被点的接；谁都没点到 → 广播，在场全员接。
function normalizeAliases(v) {
    const arr = Array.isArray(v) ? v : String(v || '').split(/[,，、\/|;；]+/);
    const out = [];
    for (const raw of arr) {
        const a = String(raw || '').trim().replace(/^[「『“"（(【\[]+|[」』”"）)】\]]+$/g, '');
        if (a && a.length <= 12 && !out.includes(a)) out.push(a);
    }
    return out.slice(0, 12);
}
function cardAliases(ch) {
    const out = [];
    try {
        if (!ch) return out;
        const desc = String(ch.description || (ch.data && ch.data.description) || '');
        // 角色卡里常见的称呼写法：别称：妈妈 / 关系：林凡的妈妈 / 称呼：妈
        const re = /(?:别称|别名|昵称|称呼|小名|关系|身份|角色)\s*[:：]\s*([^\n\r]+)/g;
        let m;
        while ((m = re.exec(desc))) {
            for (const w of m[1].split(/[，,、\/|;；\s]+/)) {
                const a = String(w || '').trim().replace(/^[「『“"（(【\[]+|[」』”"）)】\]]+$/g, '');
                if (!a) continue;
                const cands = [a];
                if (a.includes('的')) {
                    const tail = a.slice(a.lastIndexOf('的') + 1).trim();
                    if (tail) cands.push(tail);
                }
                for (const c of cands) {
                    if (c && c.length <= 8 && c !== String(ch.name || '') && !out.includes(c)) out.push(c);
                }
            }
        }
    } catch (e) {}
    return out;
}
let turnBackup = null;
let turnTimer = null;
function restoreTurn() {
    if (!turnBackup) return;
    const b = turnBackup;
    turnBackup = null;
    if (turnTimer) { clearTimeout(turnTimer); turnTimer = null; }
    try {
        if (b.group) b.group.allow_self_responses = b.allowSelf;
        for (const it of b.chars) it.ch.talkativeness = it.old;
    } catch (e) {}
}
// 从一句话里判断在叫谁：优先（角色名）标签 / 角色名，其次角色卡别称和扩展里给角色填的「称呼」
// 返回 { idxOk, namedTargets, targets, named, mentioned, byTag, broadcast }
function turnTargetInfo(ctx, textOverride) {
    const lib = P();
    if (!lib || !ctx || !ctx.groupId) return null;
    const g = (ctx.groups || []).find(x => String(x.id) === String(ctx.groupId));
    if (!g || !Array.isArray(g.members)) return null;
    const chars = ctx.characters || [];
    const disabled = Array.isArray(g.disabled_members) ? g.disabled_members : [];
    const enabled = g.members.filter(m => !disabled.includes(m));
    const idxOk = enabled.map(m => chars.findIndex(c => c && c.avatar === m)).filter(i => i >= 0);
    if (!idxOk.length) return null;
    const actors = (getState(ctx).actors || []).map(a => normActor(a, getMapId(ctx)));
    const present = new Set(actors.map(a => a.name));
    let text = textOverride;
    if (text == null) {
        const hist = Array.isArray(ctx.chat) ? ctx.chat : [];
        let last = null;
        for (let i = hist.length - 1; i >= 0; i--) { const m = hist[i]; if (m && !m.is_system) { last = m; break; } }
        text = last ? lib.stripMoveTags(String(last.mes || '')).text : '';
    }
    text = String(text || '');
    const parsed = lib.parseTags(text, getRules(ctx), actors.map(a => a.name));
    const named = new Set(parsed.targetNames || []);
    const aliases = new Map();
    const addAlias = (name, list) => {
        const cur = aliases.get(name) || [];
        for (const w of (list || [])) { const s = String(w || '').trim(); if (s && !cur.includes(s)) cur.push(s); }
        aliases.set(name, cur);
    };
    for (const i of idxOk) {
        const ch = chars[i];
        if (ch && ch.name) addAlias(String(ch.name), cardAliases(ch));
    }
    for (const a of actors) addAlias(a.name, normalizeAliases(a.aliases));
    const mentioned = [];
    for (const a of actors) {
        if (!present.has(a.name)) continue;
        const cands = [a.name].concat(aliases.get(a.name) || []);
        if (cands.some(w => w && text.includes(w))) {
            if (!named.has(a.name)) mentioned.push(a.name);
            named.add(a.name);
        }
    }
    const namedTargets = idxOk.filter(i => named.has(String(chars[i].name || '')) && present.has(String(chars[i].name || '')));
    return {
        text, idxOk, namedTargets, targets: namedTargets.length ? namedTargets.slice() : idxOk.slice(),
        named, mentioned, byTag: Array.from(parsed.targetNames || []), broadcast: namedTargets.length === 0,
    };
}
function armGroupTurn(ctx, textOverride) {
    try {
        const lib = P();
        const s = store(ctx);
        if (s && s.enabled === false) return;
        if (!lib || !ctx || !ctx.groupId) return;
        restoreTurn();
        const g = (ctx.groups || []).find(x => String(x.id) === String(ctx.groupId));
        if (!g || !Array.isArray(g.members)) return;
        if (Number(g.activation_strategy ?? 0) !== 0) return; // 仅 NATURAL 策略需要接管（副屏发送另有 force_chid 兜底）
        const info = turnTargetInfo(ctx, textOverride);
        if (!info) return;
        const chars = ctx.characters || [];
        // 诊断：最近一次「谁接话」的判定，落到 settings.lastTurn
        try {
            if (s) {
                s.lastTurn = {
                    ts: Date.now(), text: info.text.slice(0, 80),
                    mentioned: info.mentioned.slice(0, 8),
                    byTag: info.byTag.slice(0, 8),
                    targets: info.namedTargets.map(i => String(chars[i].name || '')),
                    broadcast: info.broadcast,
                };
                void saveNow(ctx);
            }
        } catch (e) {}
        const backup = { group: g, allowSelf: g.allow_self_responses === true, chars: [] };
        for (const i of info.idxOk) backup.chars.push({ ch: chars[i], old: chars[i].talkativeness });
        turnBackup = backup;
        g.allow_self_responses = true; // 解除「上一位说话者被 ban」，点名对象刚说过也能接
        for (const i of info.idxOk) chars[i].talkativeness = info.targets.includes(i) ? 1 : 0;
        turnTimer = setTimeout(restoreTurn, 30000);
    } catch (e) { reportError('armGroupTurn', e); }
}

function syncPromptFor(actorName) {
    const ctx = ctxNow();
    if (!ctx || typeof ctx.setExtensionPrompt !== 'function') return '';
    const s = store(ctx);
    if (s && s.enabled === false) {
        ctx.setExtensionPrompt(PROMPT_KEY, '', IN_CHAT, 0, false, ROLE_SYSTEM);
        ctx.setExtensionPrompt(LORE_KEY, '', IN_CHAT, 2, false, ROLE_SYSTEM);
        ctx.setExtensionPrompt(PROTOCOL_KEY, '', IN_CHAT, 1, false, ROLE_SYSTEM);
        return '';
    }
    const state = getState(ctx);
    const speech = lastSpeech(ctx);
    // 群聊下只有 GROUP_MEMBER_DRAFTED 指定成员时才写视野；其余时刻清空，杜绝串味
    const text = (ctx.groupId && !actorName) ? '' : buildSnapshot(state, actorName, ctx, speech);
    const lore = getLore(ctx);
    const exActor = (state.actors || []).find(a => a && a.name && a.name !== actorName) || (state.actors || [])[0];
    const protocol = P() ? P().buildProtocol(getRules(ctx), getMapId(ctx), { exampleMove: exActor ? exActor.name : '我' }) : '';
    try {
        ctx.setExtensionPrompt(PROMPT_KEY, text, IN_CHAT, 0, false, ROLE_SYSTEM);
        ctx.setExtensionPrompt(PROTOCOL_KEY, protocol, IN_CHAT, 1, false, ROLE_SYSTEM);
        ctx.setExtensionPrompt(LORE_KEY, lore ? `[本房间世界观 / 剧本设定]\n${lore}` : '', IN_CHAT, 2, false, ROLE_SYSTEM);
    } catch (e) { console.error('[house-state] setExtensionPrompt failed', e); }
    return text;
}

// 设置面板只读预览：与本插件实际发出的三条注入完全一致
function injectedBundle(ctx) {
    const lore = getLore(ctx);
    const st = getState(ctx);
    const exActor = (st.actors || []).find(a => a && a.name) || null;
    const protocol = P() ? P().buildProtocol(getRules(ctx), getMapId(ctx), { exampleMove: exActor ? exActor.name : '我' }) : '';
    const snap = buildSnapshot(st, ctx && !ctx.groupId ? (ctx.name2 || null) : null, ctx, lastSpeech(ctx));
    return [
        `[LORE_KEY 世界观 · IN_CHAT depth=2]\n${lore || '（本房间尚未填写世界观）'}`,
        protocol ? `[PROTOCOL_KEY 发声协议 · IN_CHAT depth=1]\n${protocol}` : '',
        `[PROMPT_KEY 空间感知 · IN_CHAT depth=0]\n${snap}`,
    ].filter(Boolean).join('\n\n');
}

function refreshPreview() {
    const prev = document.getElementById('house-state-preview');
    if (prev) prev.value = injectedBundle(ctxNow());
}

function postToViews(payload) {
    try { if (houseFrame && houseFrame.contentWindow) houseFrame.contentWindow.postMessage(payload, location.origin); } catch (e) {}
    try { if (housePopup && !housePopup.closed) housePopup.postMessage(payload, location.origin); } catch (e) {}
    try { if (houseVrmPopup && !houseVrmPopup.closed) houseVrmPopup.postMessage(payload, location.origin); } catch (e) {}
}

// 记住上次聊的群聊：页面重载后酒馆会回到单聊/欢迎页，这里让插件能自动切回去
function rememberLastGroup(ctx) {
    if (!ctx) return;
    const gid = String(ctx.groupId || '');
    if (!gid) return;
    const s = store(ctx);
    if (s && String(s.lastGroupId || '') !== gid) { s.lastGroupId = gid; void saveNow(ctx); }
}

// 进群聊：酒馆 openGroupById 在保存中/生成中会静默 return false，这里重试并按真实 groupId 判定成败
async function openGroupRobust(rawGid) {
    const gid = String(rawGid || '');
    if (!gid) return false;
    const c0 = ctxNow();
    if (c0 && String(c0.groupId || '') === gid) return true;
    if (c0 && Array.isArray(c0.groups) && !c0.groups.some(g => String(g.id) === gid)) return false;
    let mod = null;
    try { mod = await import(GROUP_CHATS_URL); } catch (e) { reportError('openGroupRobust.import', e); return false; }
    for (let i = 0; i < 8; i++) {
        try { await mod.openGroupById(gid); } catch (e) { reportError('openGroupRobust.open', e); }
        const c = ctxNow();
        if (c && String(c.groupId || '') === gid) return true;
        await new Promise(r => setTimeout(r, 400));
    }
    return false;
}

// 选「上次聊的群」：问服务端要最新 date_last_chat（内存里的 groups 可能过期：只重载副屏时主窗没刷新）
// 优先 lastGroupId；但若别群比它更新（最近真聊过），以更新的为准，避免被误记的群钉死
async function pickRestoreGroupId(ctx, preferred) {
    let arr = null;
    try {
        const res = await fetch('/api/groups/all', {
            method: 'POST',
            headers: Object.assign({ 'Content-Type': 'application/json' }, ctx.getRequestHeaders ? ctx.getRequestHeaders() : {}),
            body: '{}',
        });
        if (res.ok) arr = await res.json();
    } catch (e) {}
    const list = Array.isArray(arr) ? arr : (Array.isArray(ctx.groups) ? ctx.groups : []);
    const withT = list.filter(g => g && g.id);
    let newest = null;
    for (const g of withT) {
        const t = Number(g.date_last_chat) || 0;
        if (t > 0 && (!newest || t > (Number(newest.date_last_chat) || 0))) newest = g;
    }
    const pref = preferred ? withT.find(g => String(g.id) === String(preferred)) : null;
    if (pref && newest && String(newest.id) !== String(pref.id)
        && Number(newest.date_last_chat) > Number(pref.date_last_chat || 0)) {
        return String(newest.id);
    }
    if (pref) return String(pref.id);
    if (newest) return String(newest.id);
    return String(preferred || '');
}

// 页面（重）载后默认加载上次聊的那个群聊；用户主动切到单聊后不会强行拉回。
// 注意：酒馆自己的 RA_autoloadchat()（RossAscends-mods.js）会在启动完成后异步选中 last active_character，
// 若它比我们晚完成，会把刚切好的群聊又顶回单聊 → 地图历史聊天记录空白。
// 所以在启动窗口内（默认 60s）持续看守：只要没有被用户操作过（pointerdown/keydown），
// 被顶回单聊就再切回目标群聊，直到稳定或用户接管。
let restoreTried = false, restoreAttempts = 0;
let restoreTargetId = '';
let restoreBusy = false, restoreRetries = 0;
let bootAt = Date.now();
let userActed = false;
try {
    // 只有用户真的点了角色/群聊列表、在输入框里操作，才算「用户接管」；
    // 点空白处、滚页面不会打断启动时的群聊恢复
    window.addEventListener('pointerdown', (ev) => {
        try {
            const el = ev.target;
            if (el && el.closest && el.closest('#rm_print_characters_block, #rm_group_blocks, #right-nav-panel, #send_form')) userActed = true;
        } catch (e) {}
    }, true);
    window.addEventListener('keydown', (ev) => {
        try {
            const el = ev.target;
            if (el && el.closest && el.closest('#send_textarea, #send_form')) userActed = true;
        } catch (e) {}
    }, true);
} catch (e) {}
async function ensureRestoredGroup(reason) {
    if (restoreBusy || !restoreTargetId || userActed) return;
    if (Date.now() - bootAt > 60000) return;
    const c = ctxNow();
    if (!c) return;
    if (String(c.groupId || '') === restoreTargetId) return;
    if (restoreRetries >= 6) return;
    restoreRetries++;
    restoreBusy = true;
    try {
        const ok = await openGroupRobust(restoreTargetId);
        if (ok) {
            const c2 = ctxNow();
            rememberLastGroup(c2);
            pushToViews(c2, getState(c2));
            void saveNow(c2);
            scheduleRecoverMove(4);
            try { const st = store(c2NowSafe()); if (st) { st.lastRestore = { ts: Date.now(), ok: true, gid: restoreTargetId, reason: String(reason || ''), retries: restoreRetries }; void saveNow(c2NowSafe()); } } catch (e) {}
        } else {
            try { const st = store(c2NowSafe()); if (st) { st.lastRestore = { ts: Date.now(), ok: false, gid: restoreTargetId, reason: String(reason || ''), retries: restoreRetries }; void saveNow(c2NowSafe()); } } catch (e) {}
        }
    } finally { restoreBusy = false; }
}
function c2NowSafe() { try { return ctxNow(); } catch (e) { return null; } }
async function restoreLastGroup() {
    if (restoreTried) return;
    const ctx = ctxNow();
    if (!ctx) return;
    const s = store(ctx);
    if (!s || s.enabled === false) { restoreTried = true; return; }
    if (ctx.groupId) { restoreTried = true; restoreTargetId = String(ctx.groupId); rememberLastGroup(ctx); return; }
    if (!Array.isArray(ctx.groups) || !ctx.groups.length) {
        // 酒馆群聊列表可能还没加载完，稍后重试（最多 30 次 × 600ms）
        if (++restoreAttempts <= 30) setTimeout(() => void restoreLastGroup(), 600);
        return;
    }
    restoreTried = true;
    const groupsNow = ctx.groups.filter(g => g && g.id);
    const gid = await pickRestoreGroupId(ctx, String(s.lastGroupId || ''));
    if (!gid) return;
    if (!groupsNow.some(g => String(g.id) === gid)) return;
    restoreTargetId = gid;
    bootAt = Date.now();
    await ensureRestoredGroup('restore');
    // 启动窗口内看守：酒馆自动选中上次角色卡 / 聊天加载完成把群聊顶掉时，拉回来
    let ticks = 0;
    const timer = setInterval(() => {
        ticks++;
        const c = ctxNow();
        if (userActed || ticks > 120 || Date.now() - bootAt > 60000) { clearInterval(timer); return; }
        if (c && String(c.groupId || '') === restoreTargetId) return;
        void ensureRestoredGroup('watch');
    }, 500);
    try { const st = store(ctx); if (st) { st.lastRestore = { ts: Date.now(), ok: false, gid, reason: 'restore-start', retries: 0 }; void saveNow(ctx); } } catch (e) {}
}

function chatTail(ctx, limit) {
    const n = limit || 40;
    if (!ctx || !Array.isArray(ctx.chat)) return [];
    return ctx.chat.slice(-n).filter(m => m && !m.is_system && m.mes).map(m => ({
        name: String(m.name || ''), mes: String(m.mes || ''), is_user: !!m.is_user,
    }));
}

function pushToViews(ctx, state) {
    if (ctx) { try { migrateLegacyVrm(ctx); } catch (e) {} }
    const lib = P();
    const st = state || getState(ctx);
    const mapId = getMapId(ctx);
    const mp = lib && lib.getMap ? lib.getMap(mapId) : null;
    postToViews({
        module: MODULE, type: 'init', state: st, version: VERSION,
        resBase: getResBase(ctx),
        roster: roster(ctx), cards: cards(ctx),
        mapId,
        rooms: mp ? mp.rooms : [], walls: mp ? mp.walls : [], roomRects: mp ? mp.roomRects : [],
        furniture: mp ? mp.furniture : [], mapName: mp ? mp.name : '', mapList: lib && lib.MAP_LIST ? lib.MAP_LIST : [],
        groups: groupList(ctx), activeGroupId: ctx && ctx.groupId ? String(ctx.groupId) : '',
        roomGroups: roomMap(ctx), lore: getLore(ctx),
        rules: getRules(ctx), cfg: getCfg(ctx),
        overview: buildOverview(st, ctx, lastSpeech(ctx)),
        messages: chatTail(ctx, 40),
    });
    pushChat();
}

function pushChat() {
    const ctx = ctxNow();
    if (!ctx || !Array.isArray(ctx.chat)) return;
    const tail = chatTail(ctx, 40);
    const st = getState(ctx);
    postToViews({ module: MODULE, type: 'chat:push', messages: tail, overview: buildOverview(st, ctx, lastSpeech(ctx)) });
}

function sendNotice(text) {
    postToViews({ module: MODULE, type: 'chat:notice', text: String(text || '') });
}

// 房间 = 酒馆群聊：创建 / 删除均走酒馆原生 API
async function createRoom(ctx, rawName, state) {
    const name = String(rawName || '').trim().slice(0, 60) || ('房间 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false }));
    const { openGroupById } = await import(GROUP_CHATS_URL);
    const dup = Array.isArray(ctx.groups) ? ctx.groups.find(g => g.name === name) : null;
    if (dup) { await openGroupById(String(dup.id)); return { id: String(dup.id), name, reused: true }; }
    const actors = (state && Array.isArray(state.actors)) ? state.actors : [];
    const avatars = [];
    for (const a of actors) {
        const ch = Array.isArray(ctx.characters) ? ctx.characters.find(c => c && c.name === a.name) : null;
        if (ch && ch.avatar && ch.avatar !== 'none' && !avatars.includes(ch.avatar)) avatars.push(ch.avatar);
    }
    const ts = new Date(), p2 = n => String(n).padStart(2, '0');
    // 文件名不能带 / 或 :（酒馆服务端会剔除，导致群聊 chats 名与磁盘文件对不上、date_last_chat 恒为 0）
    const chatName = name + ' · ' + ts.getFullYear() + p2(ts.getMonth() + 1) + p2(ts.getDate()) + ' ' + p2(ts.getHours()) + p2(ts.getMinutes()) + p2(ts.getSeconds());
    const body = {
        name, members: avatars, avatar_url: '', allow_self_responses: false,
        activation_strategy: 0, generation_mode: 0, disabled_members: [], fav: false,
        chat_id: chatName, chats: [chatName], auto_mode_delay: 5,
    };
    const res = await fetch('/api/groups/create', {
        method: 'POST', headers: ctx.getRequestHeaders(), body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error('创建酒馆群聊失败：HTTP ' + res.status);
    const data = await res.json();
    const gid = String(data.id);
    const rm = roomMap(ctx);
    rm[name] = gid;
    void saveNow(ctx);
    const { getCharacters } = await import(MAIN_URL);
    await getCharacters();
    await openGroupById(gid);
    saveState(ctxNow() || ctx, { clock: state.clock || '20:30', actors: actors.map(a => normActor(a, getMapId(ctxNow() || ctx))) });
    return { id: gid, name, reused: false };
}

async function deleteRoom(ctx, groupId) {
    const gid = String(groupId || (ctx && ctx.groupId) || '');
    if (!gid) throw new Error('没有可删除的房间');
    const res = await fetch('/api/groups/delete', {
        method: 'POST', headers: ctx.getRequestHeaders(), body: JSON.stringify({ id: gid }),
    });
    if (!res.ok) throw new Error('删除酒馆群聊失败：HTTP ' + res.status);
    const s = store(ctx);
    if (s) {
        for (const k of Object.keys(s.roomGroups)) if (String(s.roomGroups[k]) === gid) delete s.roomGroups[k];
        if (s.lore) { delete s.lore['group:' + gid]; delete s.lore[gid]; }
        if (s.chats) delete s.chats['group:' + gid];
        void saveNow(ctx);
    }
    const { getCharacters, selectCharacterById } = await import(MAIN_URL);
    await getCharacters();
    // 切回单聊会触发酒馆原生 resetSelectedGroup()
    await selectCharacterById(ctx.characterId ?? 0, { switchMenu: false });
    syncPromptFor(ctx.name2 || null);
    return { id: gid };
}

async function handleChatSend(data) {
    const ctx = ctxNow();
    if (!ctx) return;
    const text = String(data.text || '').trim();
    if (!text) return;
    const sender = String(data.sender || (ctx.name1 || '我')).slice(0, 40);
    const asPlayer = data.asPlayer !== false;
    try {
        if (data.groupId && String(ctx.groupId || '') !== String(data.groupId)) {
            const ok = await openGroupRobust(String(data.groupId));
            if (!ok) throw new Error('无法打开群聊 ' + data.groupId);
        }
        if (asPlayer) {
            const { sendMessageAsUser } = await import(MAIN_URL);
            await sendMessageAsUser(text, null, null, false, sender);
            pushChat();
            // 点名谁就强制谁先接话：不依赖 NATURAL 策略/事件顺序，避免「叫妈妈却是爸爸接话」
            let genOpts = undefined;
            try {
                const c2 = ctxNow() || ctx;
                armGroupTurn(c2, text);
                const info = turnTargetInfo(c2, text);
                if (info && info.namedTargets && info.namedTargets.length === 1) {
                    genOpts = { force_chid: info.namedTargets[0] };
                }
            } catch (e) { reportError('handleChatSend targets', e); }
            await ctx.generate('normal', genOpts);
        } else {
            const message = { name: sender, is_user: false, is_system: false, mes: text, send_date: Date.now() };
            ctx.chat.push(message);
            try { ctx.saveChat(); } catch (e) {}
            ctx.addOneMessage(message);
            pushChat();
        }
    } catch (e) {
        console.error('[house-state] chat send failed', e);
        sendNotice('发送失败：' + (e && e.message ? e.message : String(e)));
    }
}

function onIncomingState(data) {
    const ctx = ctxNow();
    if (!ctx || !data || !data.state || !Array.isArray(data.state.actors)) return;
    const mapId = getMapId(ctx);
    const prev = getState(ctx) || {};
    // 保留 mapRev 等状态字段：副屏只回传 clock/actors，丢掉 mapRev 会让 getState 误以为地图升级过、
    // 强制把所有角色重置回默认站位（走路/拖动一保存就弹回原位）。
    const clean = Object.assign({}, prev, {
        clock: String(data.state.clock || '').slice(0, 20),
        actors: data.state.actors.map(a => normActor(a, mapId)),
    });
    if (data.state.mapRev && typeof data.state.mapRev === 'object') {
        clean.mapRev = Object.assign({}, prev.mapRev || {}, data.state.mapRev);
    }
    if (data.silent) {
        // 3D 漫游中的高频位置回传：先更新内存状态并合批落盘，不回推 init（避免副屏反复重绘/重建模型）
        const s = store(ctx);
        if (s) { s.chats[chatKey(ctx)] = clean; queueSilentSave(); }
        syncPromptFor(ctx && !ctx.groupId ? (data.viewerName || null) : null);
        return;
    }
    saveState(ctx, clean);
    const text = syncPromptFor(ctx && !ctx.groupId ? (data.viewerName || null) : null);
    refreshPreview();
    pushToViews(ctx, clean);
}

function mountUi() {
    if (uiMounted) return;
    const host = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
    if (!host) return;
    uiMounted = true;
    const ctx = ctxNow();
    const s = store(ctx);
    const drawer = document.createElement('div');
    drawer.id = 'house-state-settings';
    drawer.className = 'inline-drawer house-state-root';
    drawer.innerHTML =
        '<div class="inline-drawer-toggle inline-drawer-header">' +
        '<b>房屋剧本 · 空间感知</b>' +
        '<div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>' +
        '</div>' +
        '<div class="inline-drawer-content house-state-body">' +
        '  <div class="house-state-bar">' +
        '    <label class="house-state-switch"><input type="checkbox" id="house-state-enabled"><span>注入到当前聊天上下文</span></label>' +
        '    <button type="button" class="menu_button" id="house-state-popup">打开房屋副屏</button>' +
        '    <button type="button" class="menu_button" id="house-state-vrm-popup" title="VRM 真人角色 3D 舞台：全景 / 跟随 / 第一人称，与 2D 副屏共用同一份场景存档">打开 3D 公寓 (VRM)</button>' +
        '    <button type="button" class="menu_button" id="house-state-resync">重新锚定</button>' +
        '    <span id="house-state-badge" class="house-state-badge"></span>' +
        '  </div>' +
        '  <div class="house-state-bar">' +
        '    <label>地图 <select id="house-state-map" class="text_pole" style="max-width:210px"></select></label>' +
        '    <span id="house-state-map-desc" class="house-state-hint" style="margin:0"></span>' +
        '  </div>' +
        '  <div class="house-state-bar">' +
        '    <label>手机目录（3D 资源包） <input type="text" id="house-state-res-dir" class="text_pole" style="width:300px;max-width:100%" placeholder="留空自动查找（如 /storage/emulated/0/house-state-3d）" title="house-state-3d 资源包在手机/电脑上的目录（里面要有 server.js、models、map）。手机/平板放共享存储时填绝对路径，例如 /storage/emulated/0/house-state-3d，Termux 需先 termux-setup-storage 授权" autocomplete="off" spellcheck="false"></label>' +
        '    <label>端口 <input type="number" id="house-state-res-port" class="text_pole" min="1024" max="65535" step="1" style="width:86px" placeholder="8752" title="3D 资源服务端口，默认 8752"></label>' +
        '    <button type="button" class="menu_button" id="house-state-res-plugin-save" title="保存手机目录和端口；酒馆加载了 house-state-3d-res 服务端插件时会用酒馆的 node 自动拉起资源服务">保存并启动</button>' +
        '    <button type="button" class="menu_button" id="house-state-res-plugin-restart" title="重启由酒馆拉起的 3D 资源服务（外部已有服务不动）">重启资源服务</button>' +
        '    <span id="house-state-res-plugin-status" class="house-state-hint" style="margin:0"></span>' +
        '  </div>' +
        '  <div class="house-state-bar">' +
        '    <label>手机地址（VRM 资源） <input type="text" id="house-state-res" class="text_pole" style="width:230px" placeholder="http://127.0.0.1:8752" title="手机 Termux 运行 start-termux.sh 后的地址：手机本机填 http://127.0.0.1:8752；电脑连手机填 http://手机局域网IP:8752" autocomplete="off" spellcheck="false"></label>' +
        '    <button type="button" class="menu_button" id="house-state-res-save">保存地址</button>' +
        '    <span id="house-state-res-status" class="house-state-hint" style="margin:0"></span>' +
        '  </div>' +
        '  <div class="house-state-hint">手机目录 = house-state-3d 资源包所在目录（里面要有 <code>server.js</code>、<code>models</code>、<code>map</code>）；和 Live2D/VRM 桌宠的「桌宠目录」一样，手机/平板放共享存储根目录时填绝对路径（如 <code>/storage/emulated/0/house-state-3d</code>，Termux 需先 <code>termux-setup-storage</code> 授权；留空自动查找同款位置）。酒馆加载了服务端插件时，点「保存并启动」由酒馆自动拉起资源服务（手机不需要再手动跑 <code>start-termux.sh</code>）；手机地址 = 该服务地址（默认 <code>http://127.0.0.1:8752</code>；电脑连手机时填电脑能访问到的 <code>http://手机IP:8752</code>，手机自身仍可用 127.0.0.1）。地图决定房间几何（墙/门洞/家具/视线与声音隔断）和副屏的 2D 平面图；切换后会把当前角色重新安置到新地图的合法站位。地图只在副屏窗口渲染一份（设置面板不再嵌入 iframe，避免重复绘制耗性能）。世界观、（）标签规则、房间与角色管理都在副屏里操作。VRM 3D 公寓与 2D 副屏共用同一份角色位置/朝向、世界观、规则和群聊存档，可同时打开。</div>' +
        '  <div id="house-state-error" class="house-state-error"></div>' +
        '  <details class="house-state-details" open><summary>查看本插件注入给模型的完整规则（世界观 + 发声协议 + 空间感知；酒馆预设/角色卡/世界书由酒馆原生另行组装）</summary>' +
        '    <textarea id="house-state-preview" class="text_pole house-state-preview" rows="16" readonly></textarea>' +
        '  </details>' +
        '</div>';
    host.appendChild(drawer);

    houseFrame = null; // 设置面板不再渲染地图，副屏是唯一视图
    const chk = drawer.querySelector('#house-state-enabled');
    chk.checked = !(s && s.enabled === false);
    chk.addEventListener('change', () => {
        const st = store(ctxNow());
        if (st) st.enabled = chk.checked;
        void saveNow(ctxNow());
        syncPromptFor(null);
        refreshPreview();
    });
    const mapSel = drawer.querySelector('#house-state-map');
    const mapDesc = drawer.querySelector('#house-state-map-desc');
    const fillMapUi = (lib) => {
        if (!mapSel) return;
        const list = (lib && lib.MAP_LIST) ? lib.MAP_LIST : [{ id: 'house', name: '农家小屋（默认）', desc: '' }];
        const cur = getMapId(ctxNow());
        mapSel.innerHTML = list.map(m => `<option value="${String(m.id).replace(/"/g, '&quot;')}">${String(m.name).replace(/</g, '&lt;')}</option>`).join('');
        mapSel.value = cur;
        const meta = list.find(m => m.id === cur) || list[0];
        if (mapDesc) mapDesc.textContent = meta && meta.desc ? meta.desc : '';
    };
    fillMapUi(P());
    if (!P()) { void phys().then((lib) => { fillMapUi(lib); try { syncPromptFor(null); refreshPreview(); const ctx2 = ctxNow(); pushToViews(ctx2, getState(ctx2)); } catch (e) {} }).catch(() => {}); }
    if (mapSel) mapSel.addEventListener('change', () => {
        const ctx2 = ctxNow();
        const s2 = store(ctx2);
        if (!s2) return;
        const lib = P();
        const nextId = lib && lib.getMap ? lib.getMap(mapSel.value).id : String(mapSel.value || 'house');
        if (s2.mapId === nextId) return;
        s2.mapId = nextId;
        const st = getState(ctx2);
        const moved = remapStateToMap(st, nextId);
        void saveNow(ctx2);
        syncPromptFor(null);
        refreshPreview();
        pushToViews(ctx2, st);
        fillMapUi(lib);
        const badgeEl = drawer.querySelector('#house-state-badge');
        if (badgeEl) badgeEl.textContent = `v${VERSION} · 地图 ${lib && lib.getMap ? lib.getMap(nextId).name : nextId} · 已锚定 ${(st.actors || []).length} 名角色` + (moved ? `（已重排 ${moved} 人位置）` : '');
    });
    drawer.querySelector('#house-state-resync').addEventListener('click', () => {
        syncPromptFor(null);
        refreshPreview();
        pushToViews(ctxNow(), getState(ctxNow()));
    });
    drawer.querySelector('#house-state-popup').addEventListener('click', () => {
        if (housePopup && !housePopup.closed) { housePopup.focus(); return; }
        housePopup = window.open(HOUSE_URL, 'house-state-popup', 'width=1200,height=900');
        try { housePopup.addEventListener('load', () => pushToViews(ctxNow(), getState(ctxNow()))); } catch (e) {}
    });
    const resInput = drawer.querySelector('#house-state-res');
    const resStatus = drawer.querySelector('#house-state-res-status');
    const resBaseLabel = (b) => '当前手机地址：' + b;
    if (resInput) resInput.value = getResBase(ctx);
    if (resStatus) resStatus.textContent = resBaseLabel(getResBase(ctx));
    const resSave = drawer.querySelector('#house-state-res-save');
    if (resSave) resSave.addEventListener('click', () => {
        const c2 = ctxNow();
        const s2 = store(c2);
        const raw = String((resInput && resInput.value) || '').trim().replace(/\/+$/, '');
        if (s2) s2.resBase = raw || DEFAULT_RES_BASE;
        const base = getResBase(c2);
        if (resInput) resInput.value = base;
        if (resStatus) resStatus.textContent = resBaseLabel(base);
        void saveNow(c2);
        try {
            if (houseVrmPopup && !houseVrmPopup.closed) houseVrmPopup.postMessage({ module: MODULE, type: 'res:changed', resBase: base }, location.origin);
        } catch (e) {}
    });
    // ---- 手机目录 / 端口 / 资源服务插件（和 Live2D/VRM 桌宠的「桌宠目录」同款） ----
    const resDirInput = drawer.querySelector('#house-state-res-dir');
    const resPortInput = drawer.querySelector('#house-state-res-port');
    const resPluginStatusEl = drawer.querySelector('#house-state-res-plugin-status');
    const resPluginSave = drawer.querySelector('#house-state-res-plugin-save');
    const resPluginRestart = drawer.querySelector('#house-state-res-plugin-restart');
    if (resDirInput) resDirInput.value = getResDir(ctx);
    if (resPortInput) resPortInput.value = String(getResPort(ctx));
    const applyResBaseToUi = (base) => {
        const c2 = ctxNow();
        const s2 = store(c2);
        if (s2 && base) s2.resBase = base;
        if (resInput && base) resInput.value = base;
        if (resStatus && base) resStatus.textContent = resBaseLabel(base);
        if (base) void saveNow(c2);
        try {
            if (base && houseVrmPopup && !houseVrmPopup.closed) houseVrmPopup.postMessage({ module: MODULE, type: 'res:changed', resBase: base }, location.origin);
        } catch (e) {}
    };
    const refreshResPluginStatus = async (syncInputs) => {
        let r = await resPluginReq('/status', 'GET');
        // 插件刚安装/刚重启时 state.json 可能还是空的：把扩展里已保存的手机目录同步给插件
        const localDir = getResDir(ctxNow());
        if (r && r.ok && localDir && !r.resDir) {
            const r2 = await resPluginReq('/config', 'POST', { enabled: true, resDir: localDir, port: getResPort(ctxNow()) });
            if (r2 && r2.ok) r = r2;
        }
        if (syncInputs && r && r.ok) {
            if (resDirInput) {
                if (!resDirInput.value && r.resDir) resDirInput.value = r.resDir;
                resDirInput.placeholder = r.resolvedResDir ? ('自动：' + r.resolvedResDir) : '留空自动查找（如 /storage/emulated/0/house-state-3d）';
            }
            if (resPortInput && !resPortInput.value) resPortInput.value = String(r.port || DEFAULT_RES_PORT);
        }
        if (resPluginStatusEl) resPluginStatusEl.textContent = resPluginStatusText(r);
        return r;
    };
    if (resPluginSave) resPluginSave.addEventListener('click', async () => {
        const c2 = ctxNow();
        const s2 = store(c2);
        const dir = String((resDirInput && resDirInput.value) || '').trim();
        const port = normResPort(resPortInput && resPortInput.value);
        if (resPortInput) resPortInput.value = String(port);
        if (s2) { s2.resDir = dir; s2.resPort = port; }
        void saveNow(c2);
        if (resPluginStatusEl) resPluginStatusEl.textContent = '正在保存并启动资源服务...';
        const r = await resPluginReq('/config', 'POST', { enabled: true, resDir: dir, port });
        if (r && r.ok) {
            if (resDirInput) {
                if (r.resDir !== undefined) resDirInput.value = r.resDir || '';
                resDirInput.placeholder = r.resolvedResDir ? ('自动：' + r.resolvedResDir) : '留空自动查找（如 /storage/emulated/0/house-state-3d）';
            }
            // 资源服务在本机/手机本机启动时，手机地址同步到该端口（用户单独填了局域网地址则仍可手动改回）
            if (r.base) applyResBaseToUi(r.base);
        }
        if (resPluginStatusEl) resPluginStatusEl.textContent = (r && r.ok) ? resPluginStatusText(r) : ('已保存手机目录；' + resPluginStatusText(r));
    });
    if (resPluginRestart) resPluginRestart.addEventListener('click', async () => {
        if (resPluginStatusEl) resPluginStatusEl.textContent = '正在重启资源服务...';
        const r = await resPluginReq('/restart', 'POST', {});
        if (r && r.ok && r.base) applyResBaseToUi(r.base);
        if (resPluginStatusEl) resPluginStatusEl.textContent = resPluginStatusText(r);
    });
    void refreshResPluginStatus(true);
    drawer.querySelector('#house-state-vrm-popup').addEventListener('click', () => {
        if (houseVrmPopup && !houseVrmPopup.closed) {
            try { houseVrmPopup.focus(); } catch (e) {}
            if (resStatus) resStatus.textContent = '3D 公寓窗口已打开，已切到前台';
            return;
        }
        const base = getResBase(ctxNow());
        const url = VRM_URL + '&res=' + encodeURIComponent(base) + '&t=' + Date.now();
        let w = null;
        try { w = window.open(url, 'house-state-vrm-popup', 'width=1320,height=940'); } catch (e) { reportError('打开 3D 公寓', e); }
        if (!w) {
            // 被弹窗拦截时给出可见反馈 + 可直接点的新标签链接，而不是静默无反应
            if (resStatus) {
                resStatus.textContent = '弹窗被浏览器拦截：';
                const a = document.createElement('a');
                a.href = url; a.target = '_blank'; a.rel = 'noopener';
                a.textContent = '点这里在新标签页打开 3D 公寓';
                a.style.cssText = 'color:#ffb27a;text-decoration:underline;margin-left:4px';
                resStatus.appendChild(a);
            }
            reportError('打开 3D 公寓', 'window.open 返回空（可能被浏览器弹窗拦截）');
            return;
        }
        houseVrmPopup = w;
        try { w.focus(); } catch (e) {}
        if (resStatus) resStatus.textContent = '已打开 3D 公寓窗口（手机地址：' + base + '）';
        try { w.addEventListener('load', () => pushToViews(ctxNow(), getState(ctxNow()))); } catch (e) {}
        // 某些浏览器弹窗 load 事件绑定不及时：2 秒后再补推一次初始状态
        setTimeout(() => {
            try { if (houseVrmPopup && !houseVrmPopup.closed) pushToViews(ctxNow(), getState(ctxNow())); } catch (e) {}
        }, 2000);
    });
    refreshPreview();
    const badge = drawer.querySelector('#house-state-badge');
    if (badge) badge.textContent = `v${VERSION} · 地图 ${P() && P().getMap ? P().getMap(getMapId(ctxNow())).name : getMapId(ctxNow())} · 已锚定 ${(getState(ctxNow()).actors || []).length} 名角色`;
}

// 前端异常自动上报到固定感知日志，避免"报错了但看不到具体信息"
let lastErrText = '', lastErrAt = 0;
function reportError(where, err) {
    const detail = describeErr(err);
    const msg = `[前端报错] ${where}: ${detail.slice(0, 600)}`;
    const now = Date.now();
    if (msg === lastErrText && now - lastErrAt < 5000) return;
    lastErrText = msg; lastErrAt = now;
    console.error('[house-state]', msg);
    try {
        const ctx = ctxNow();
        const s = store(ctx);
        if (s) {
            // 不依赖后端日志插件：错误直接随 settings.json 落盘，离线也能读到
            s.lastError = { ts: now, version: VERSION, where: String(where || ''), detail: detail.slice(0, 1500) };
            void saveNow(ctx).catch(() => {});
        }
        fetch(LOG_ENDPOINT, {
            method: 'POST',
            headers: Object.assign({ 'Content-Type': 'application/json' }, ctx && ctx.getRequestHeaders ? ctx.getRequestHeaders() : {}),
            body: JSON.stringify({ room: '前端错误', lines: [msg] }),
        }).catch(() => {});
    } catch (e) {}
    try {
        const box = document.getElementById('house-state-error');
        if (box) box.textContent = msg;
    } catch (e) {}
}
// 只接管本扩展自己的错误；其他扩展（如 qwen3-tts-stream 的 TTS 服务未启动）
// 的 rejection/error 不属于本插件，不再显示在房屋面板里，避免误判成"房子老报错"。
function isOwnErr(text) {
    return /house-state|\[house-state\]/i.test(String(text || ''));
}
window.addEventListener('error', (e) => {
    const src = (e.filename || '') + ' ' + (e.message || '');
    if (!isOwnErr(src)) return;
    reportError(e.message || 'window.error', e.error || e.message);
});
window.addEventListener('unhandledrejection', (e) => {
    const detail = describeErr(e.reason);
    if (!isOwnErr(detail)) return;
    reportError('unhandledrejection', e.reason);
});

// 自动同步：轮询磁盘 manifest 版本，一旦我改了插件文件，主窗与副屏自动重载，
// 不再需要用户 Ctrl+F5 / 重开副屏 / 改时钟握手。
let autoSyncBusy = false;
function startAutoSync() {
    setInterval(async () => {
        if (autoSyncBusy) return;
        autoSyncBusy = true;
        try {
            const r = await fetch(MANIFEST_URL + '?t=' + Date.now(), { cache: 'no-store', credentials: 'same-origin' });
            if (r.ok) {
                const j = await r.json();
                const diskVersion = String(j.version || '');
                if (diskVersion && diskVersion !== MANIFEST_VERSION) {
                    // 生成中不重载：避免打断流式请求、留下半截状态
                    let generating = false;
                    try {
                        const main = await import(MAIN_URL);
                        if (typeof main.isGenerating === 'function') generating = !!main.isGenerating();
                    } catch (e) {}
                    if (generating) return;
                    location.href = location.pathname + '?hs_v=' + encodeURIComponent(diskVersion) + location.hash;
                    return;
                }
            }
        } catch (e) {}
        finally { autoSyncBusy = false; }
    }, 4000);
}

function init() {
    mountUi();
    syncPromptFor(null);
    const ctx = ctxNow();
    pushToViews(ctx, getState(ctx));
    startAutoSync();
    void restoreLastGroup();
    scheduleRecoverMove(12);
}

window.addEventListener('message', async (event) => {
    if (event.origin !== location.origin) return;
    const d = event.data;
    if (!d || d.module !== MODULE) return;
    const fromFrame = houseFrame && event.source === houseFrame.contentWindow;
    const fromPopup = housePopup && event.source === housePopup;
    // 副屏可能被用户新开/刷新，WindowProxy 引用未必等于 housePopup；
    // 同源 + 本插件 module 标记已足以识别副屏消息。
    if (!fromFrame && !fromPopup && !d.type) return;
    const ctx = ctxNow();
    try {
        if (d.type === 'state') onIncomingState(d);
        else if (d.type === 'view:error') reportError('副屏', d.text || '');
        else if (d.type === 'ready') { pushToViews(ctx, getState(ctx)); scheduleRecoverMove(2); }
        else if (d.type === 'chat:send') void handleChatSend(d);
        else if (d.type === 'lore:save') {
            const s = store(ctx);
            const text = String(d.text || '').slice(0, 20000);
            let k = '';
            if (s) {
                k = loreKey(ctx);
                s.lore[k] = text;
                try { localStorage.setItem('house-state:lore:' + k, text); } catch (e) {}
                void saveNow(ctx);
            }
            syncPromptFor(ctx && !ctx.groupId ? (ctx.name2 || null) : null);
            refreshPreview();
            const saved = s ? getLore(ctx) : text;
            postToViews({ module: MODULE, type: 'lore:saved', text: saved, key: k, length: saved.length });
            // 保存后主动重新下发完整 init，确保所有副屏都拿到已落盘的世界观，
            // 不会被随后任意一次 init 的旧值/空值覆盖。
            pushToViews(ctx, getState(ctx));
        }
        else if (d.type === 'rules:save') {
            const s = store(ctx);
            if (s && Array.isArray(d.rules)) s.rules = d.rules.slice(0, 80);
            if (s && d.cfg && typeof d.cfg === 'object') {
                const nextCfg = Object.assign({}, getCfg(ctx), d.cfg);
                delete nextCfg.mapId;
                s.cfg = nextCfg;
            }
            void saveNow(ctx);
            syncPromptFor(null);
            refreshPreview();
            pushToViews(ctx, getState(ctx));
        }
        else if (d.type === 'group:open') {
            const gid = String(d.groupId || '');
            if (!gid) { setTimeout(() => pushToViews(ctxNow(), getState(ctxNow())), 0); }
            else {
                const ok = await openGroupRobust(gid);
                if (ok) { rememberLastGroup(ctxNow()); void saveNow(ctxNow()); }
                else {
                    let why = '';
                    try {
                        const main = await import(MAIN_URL);
                        why = '（保存中=' + !!main.isChatSaving + '，生成中=' + !!main.is_send_press + '）';
                    } catch (e) {}
                    sendNotice('进不去群聊：酒馆可能正在保存/生成' + why + '，稍等几秒再点一次（或刷新页面）');
                }
                setTimeout(() => pushToViews(ctxNow(), getState(ctxNow())), ok ? 200 : 0);
            }
        }
        else if (d.type === 'room:create') {
            const res = await createRoom(ctx, d.name, d.state);
            postToViews({ module: MODULE, type: 'room:created', room: res });
            pushToViews(ctxNow(), getState(ctxNow()));
        }
        else if (d.type === 'room:delete') {
            const res = await deleteRoom(ctx, d.groupId);
            postToViews({ module: MODULE, type: 'room:deleted', room: res });
            pushToViews(ctxNow(), getState(ctxNow()));
        }
    } catch (e) {
        console.error('[house-state] message handler failed', e);
        sendNotice('操作失败：' + (e && e.message ? e.message : String(e)));
    }
});

const c0 = ctxNow();
function boot() {
    let p = null;
    try { p = phys(); } catch (e) { reportError('phys', e); }
    Promise.resolve(p).catch(e => reportError('phys', e)).then(() => {
        try { init(); } catch (e) { reportError('init', e); }
    });
}
if (c0 && c0.eventSource) {
    const ET = c0.eventTypes;
    c0.eventSource.on(ET.APP_READY, () => setTimeout(boot, 50));
    c0.eventSource.on(ET.CHAT_CHANGED, () => setTimeout(() => {
        syncPromptFor(null);
        const ctx = ctxNow();
        pushToViews(ctx, getState(ctx));
        void saveNow(ctx);
        scheduleRecoverMove(12);
        // 启动时酒馆自动选中上次角色卡会把群聊顶掉 → 没被用户操作过就拉回目标群聊
        if (restoreTargetId && !userActed && String(ctx && ctx.groupId || '') !== restoreTargetId) {
            void ensureRestoredGroup('chat_changed');
        }
    }, 250));
    c0.eventSource.on(ET.GENERATION_AFTER_COMMANDS, () => {
        const ctx = ctxNow();
        if (!ctx) return;
        // 群聊下不注入通用快照：等 GROUP_MEMBER_DRAFTED 给每个成员单独注入
        if (!ctx.groupId) syncPromptFor(ctx.name2 || null);
        reportPerception(ctx, getState(ctx), lastSpeech(ctx));
    });
    // 群聊里每个成员单独调 API 之前：只注入该成员自己的感知，物理上杜绝全知
    if (ET.GROUP_MEMBER_DRAFTED) {
        c0.eventSource.on(ET.GROUP_MEMBER_DRAFTED, (chId) => {
            const ctx = ctxNow();
            rememberLastGroup(ctx);
            const ch = ctx && ctx.characters && ctx.characters[chId];
            draftedName = ch && ch.name ? String(ch.name) : '';
            flowMark('drafted', { draftName: draftedName });
            applyLastMoveIntent(ctx);
            syncPromptFor(ch ? ch.name : null);
            reportPerception(ctx, getState(ctx), lastSpeech(ctx));
        });
    }
    // 请求发出前最后一道闸：把当前成员听不到的群聊原文替换成他实际听到的样子
    if (ET.CHAT_COMPLETION_PROMPT_READY) {
        c0.eventSource.on(ET.CHAT_COMPLETION_PROMPT_READY, (data) => {
            if (!data || data.dryRun || !Array.isArray(data.chat)) return;
            diagPrompt('prompt_ready', data.chat);
            const ctx = ctxNow();
            if (!ctx || !ctx.groupId) return;
            try { maskChatHistory(data.chat, ctx, draftedName || String(ctx.name2 || '')); }
            catch (e) { reportError('maskChatHistory', e); }
        });
    }
    if (ET.GENERATE_AFTER_DATA) {
        c0.eventSource.on(ET.GENERATE_AFTER_DATA, (genData, dryRun) => {
            if (dryRun || !genData) return;
            diagPrompt('after_data', genData.prompt);
        });
    }
    if (ET.GENERATION_STARTED) c0.eventSource.on(ET.GENERATION_STARTED, (type, opts, dryRun) => {
        flowMark('gen_started', { genType: String(type || ''), genDry: !!dryRun });
        postToViews({ module: MODULE, type: 'chat:busy', busy: true });
    });
    if (ET.GROUP_WRAPPER_STARTED) c0.eventSource.on(ET.GROUP_WRAPPER_STARTED, () => flowMark('wrapper_started'));
    if (ET.MESSAGE_RECEIVED) c0.eventSource.on(ET.MESSAGE_RECEIVED, () => {
        const ctx = ctxNow();
        flowMark('received');
        rememberLastGroup(ctx);
        applyLastMoveIntent(ctx);
        syncPromptFor(null); pushChat();
        reportPerception(ctx, getState(ctx), lastSpeech(ctx));
    });
    if (ET.MESSAGE_SENT) c0.eventSource.on(ET.MESSAGE_SENT, () => {
        userActed = true;
        const ctx = ctxNow();
        flowMark('sent', { sentChatLen: ctx && Array.isArray(ctx.chat) ? ctx.chat.length : -1, sentGroup: String((ctx && ctx.groupId) || '') });
        // 1.5 秒后采样酒馆的生成/保存标志：卡在「生成中」时能看出是哪个标志没复位
        setTimeout(() => {
            void (async () => {
                try {
                    const m = await import(MAIN_URL);
                    flowMark('snap', {
                        sendPress: !!m.is_send_press,
                        chatting: !!m.isChatSaving,
                        generating: typeof m.isGenerating === 'function' ? !!m.isGenerating() : null,
                        snapAt: Date.now(),
                    });
                } catch (e) {}
            })();
        }, 1500);
        rememberLastGroup(ctx); armGroupTurn(ctx); syncPromptFor(null); pushChat();
        reportPerception(ctx, getState(ctx), lastSpeech(ctx));
    });
    if (ET.GROUP_WRAPPER_FINISHED) {
        c0.eventSource.on(ET.GROUP_WRAPPER_FINISHED, () => {
            flowMark('wrapper_finished');
            restoreTurn();
            postToViews({ module: MODULE, type: 'chat:busy', busy: false });
            pushChat();
        });
    }
    if (ET.USER_MESSAGE_RENDERED) c0.eventSource.on(ET.USER_MESSAGE_RENDERED, () => pushChat());
    if (ET.GROUP_MEMBER_DRAFTED) c0.eventSource.on(ET.GROUP_MEMBER_DRAFTED, () => pushChat());
    if (ET.GENERATION_ENDED) c0.eventSource.on(ET.GENERATION_ENDED, () => {
        const ctx = ctxNow();
        flowMark('gen_ended');
        applyLastMoveIntent(ctx);
        postToViews({ module: MODULE, type: 'chat:busy', busy: false });
        pushChat();
    });
    if (ET.GENERATION_STOPPED) c0.eventSource.on(ET.GENERATION_STOPPED, () => { flowMark('stopped'); postToViews({ module: MODULE, type: 'chat:busy', busy: false }); });
}
setTimeout(boot, 300);
