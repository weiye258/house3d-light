/*
 * 房屋剧本 · 3D —— VRM 3D 舞台
 * 依赖手机 Termux 资源服务（默认 http://127.0.0.1:8752）：
 *   /lib/vrm/three.module.min.js + three-vrm.st.js + three-vrm-animation.st.js + loaders/GLTFLoader.st.js
 *   /map/apartment/scene.glb
 *   /models/vrm/houjou_map.vrm（北条ロイ） / yinyuan_full.vrm（音缘） / idle_loop.vrma / actions/*.vrma
 */
const IS_COARSE = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
const APT3D_M = 78, APT3D_CX = 500.05, APT3D_CY = 309.6;
const MAP_ID = 'apartment3d';
// 模型目录：页面会从资源服务 /api/info 读取 models/vrm 下的全部 .vrm 并传进来；
// 这里是已知模型的显示名/排序兜底，未知文件会自动用文件名显示。
const VRM_META = {
  'houjou_map.vrm': { label: '北条ロイ', desc: '男 · 精简版', order: 1, sizeMB: 91.7 },
  'yinyuan_full.vrm': { label: '音缘', desc: '女', order: 2, sizeMB: 62.8 },
  'arisa_map.vrm': { label: 'Arisa', desc: '女 · 精简版', order: 3, sizeMB: 94.2 },
  'yaojiayin_full.vrm': { label: '姚佳音', desc: '女', order: 4, sizeMB: 66.2 },
  'yuna_full.vrm': { label: 'Yuna', desc: '女', order: 5, sizeMB: 21.3 },
  'aliechka_full.vrm': { label: 'Aliechka', desc: '女', order: 6, sizeMB: 26.4 },
  'houjou_full.vrm': { label: '北条ロイ（完整）', desc: '男 · 完整版', order: 7, sizeMB: 115.7 },
  'feibi_full.vrm': { label: '菲比', desc: '女', order: 8, sizeMB: 168.7 },
  'flower_full.vrm': { label: 'FlowerInTheNight', desc: '女', order: 9, sizeMB: 10.4 },
  'reeva_full.vrm': { label: 'Reeva', desc: '女', order: 10, sizeMB: 171.3 },
};
let VRM_MODELS = Object.assign({}, VRM_META);
function applyVrmCatalog(list) {
  if (!Array.isArray(list) || !list.length) return;
  const next = {};
  for (const m of list) {
    const id = m && (m.id || m.name); if (!id) continue;
    const meta = VRM_META[id] || {};
    const sizeMB = m.sizeMB != null ? Number(m.sizeMB) : (m.size ? Math.round(m.size / 1048576 * 10) / 10 : null);
    next[id] = {
      label: meta.label || id.replace(/\.vrm$/i, ''),
      desc: meta.desc || (sizeMB ? 'VRM · ' + sizeMB + 'MB' : 'VRM'),
      sizeMB,
    };
  }
  if (Object.keys(next).length) VRM_MODELS = next;
}
const MAX_VRM_SLOTS = 10; // 手机渲染上限保护；一个房间最多同时渲染 10 个 VRM
const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const normDeg = (a) => ((Number(a) || 0) % 360 + 360) % 360;
const angDiff = (t, c) => ((t - c + 540) % 360) - 180;

// 物理地图坐标（78px/m，中心 (500.05, 309.6)）→ 3D 场景坐标
function toWorld(px, py) { return { x: (Number(px) - APT3D_CX) / APT3D_M, z: (Number(py) - APT3D_CY) / APT3D_M }; }
function yawFromFacing(facing) {
  const f = (Number(facing) || 0) * Math.PI / 180;
  return Math.atan2(-Math.cos(f), -Math.sin(f));
}
function facingFromYaw(yaw) {
  return normDeg(Math.atan2(-Math.cos(yaw), -Math.sin(yaw)) * 180 / Math.PI);
}

// ============ 动作表（动作由动作/台词关键词触发，不需要模型输出标签；也可点界面按钮手动试） ============
const ACTIONS = {
  wave:    { label: '挥手', file: 'shapeweld/Wave.vrma', emo: 'happy', kw: /挥手|招手|挥了挥手|摆摆手|hello|wave|嗨|你好|再见|拜拜/i },
  wave2:   { label: '招双手', file: 'shapeweld/Wave_Both_Hands.vrma', emo: 'happy', kw: /双手挥|两只手挥|招手|看这边/i },
  nod:     { label: '点头', file: 'shapeweld/Nod_Yes.vrma', emo: 'happy', kw: /点(了点)?头|点头|点点头|nodd?|嗯嗯/i },
  shake:   { label: '摇头', file: 'shapeweld/Shake_No.vrma', emo: '', kw: /摇(了摇)?头|摇摇头|shake/i },
  bow:     { label: '鞠躬', file: 'shapeweld/Bow.vrma', emo: '', kw: /鞠躬|弯腰|欠身|行礼|bow/i },
  clap:    { label: '拍手', file: 'shapeweld/Clap.vrma', emo: 'happy', kw: /鼓(了)?掌|拍手|拍巴掌|clap/i },
  laugh:   { label: '笑', file: 'shapeweld/Laugh.vrma', emo: 'happy', kw: /笑出声|大笑|哈哈|噗嗤|笑了|笑起来|笑眯|微笑|laugh/i },
  happy:   { label: '开心', file: 'shapeweld/Happy.vrma', emo: 'happy', kw: /好耶|太棒了|高兴|开心|愉快|雀跃|happy/i },
  bashful: { label: '害羞', file: 'shapeweld/Bashful.vrma', emo: 'shy', kw: /害羞|脸红|羞涩|不好意思|blush|shy/i },
  surprised:{ label: '惊讶', file: 'Surprised.vrma', emo: 'surprised', kw: /惊讶|吃惊|震惊|愣住了|瞪大|吓一跳|目瞪口呆|surpris/i },
  angry:   { label: '生气', file: 'Angry.vrma', emo: 'angry', kw: /生气|愤怒|恼怒|气鼓鼓|angry|嗔怒/i },
  sad:     { label: '难过', file: 'Sad.vrma', emo: 'sad', kw: /难过|伤心|失落|沮丧|委屈|叹气|唉|sad|哭/i },
  think:   { label: '思考', file: 'Thinking.vrma', emo: 'relaxed', kw: /思考|想了想|思索|沉思|托腮|琢磨|thinking/i },
  sleepy:  { label: '困了', file: 'Sleepy.vrma', emo: 'relaxed', kw: /困了|好困|打哈欠|哈欠|犯困|想睡|sleepy|yawn/i },
  relax:   { label: '放松', file: 'Relax.vrma', emo: 'relaxed', kw: /伸懒腰|放松|舒展|伸个懒腰|relax/i },
  look:    { label: '张望', file: 'LookAround.vrma', emo: '', kw: /四下张望|张望|环顾|东张西望|左右看|look around/i },
  jump:    { label: '蹦跳', file: 'Jump.vrma', emo: 'happy', kw: /跳起来|跳了跳|一蹦|蹦了|雀跃|jump/i },
  goodbye: { label: '道别', file: 'Goodbye.vrma', emo: 'happy', kw: /再见|告辞|拜拜|我走了|goodbye|byebye/i },
  facepalm:{ label: '扶额', file: 'shapeweld/Facepalm.vrma', emo: 'sad', kw: /扶额|捂脸|无语|拍额头|facepalm/i },
  shrug:   { label: '耸肩', file: 'shapeweld/Shrug.vrma', emo: '', kw: /耸肩|摊手|无奈地摊|shrug/i },
  salute:  { label: '敬礼', file: 'shapeweld/Salute.vrma', emo: 'happy', kw: /敬礼|salute/i },
  dance:   { label: '跳舞', file: 'shapeweld/samba_dancing.vrma', emo: 'happy', kw: /跳舞|起舞|舞动|扭起来|dance/i },
  blush:   { label: '脸红', file: 'Blush.vrma', emo: 'shy', kw: /脸红|害羞|blush/i },
};
// 也给模型可能输出的括号动作标签做直接映射
const TAG_ACTIONS = { wave:'wave', hello:'wave', nod:'nod', yes:'nod', shake:'shake', no:'shake', bow:'bow', clap:'clap', happy:'happy', joy:'happy', smile:'laugh', laugh:'laugh', shy:'bashful', bashful:'bashful', blush:'blush', surprised:'surprised', surprise:'surprised', angry:'angry', sad:'sad', cry:'sad', think:'think', thinking:'think', sleepy:'sleepy', relax:'relax', look:'look', jump:'jump', goodbye:'goodbye', facepalm:'facepalm', shrug:'shrug', salute:'salute', dance:'dance' };
const CHIP_KEYS = ['wave','nod','shake','bow','laugh','happy','bashful','surprised','angry','sad','think','sleepy','jump','dance'];
const EMOTION_PRESETS = ['happy', 'angry', 'sad', 'relaxed', 'surprised'];

// ============ 双人动作（移植自桌宠 pair-actions 表，片段放在扩展自己的 vrm-pair/ 目录，手机不用改资源包） ============
let PAIR_DEFS = {};
let PAIR_BASE = '';
// 口语简称 → 双人动作 key（和桌宠 ACTION_ALIASES 保持一致）
const PAIR_ALIASES = {
  '女上位': 'pair_khs_f_n04', '骑乘': 'pair_khs_f_n04', '骑乘位': 'pair_khs_f_n04',
  '背面骑乘': 'pair_khs_f_n44', '背骑': 'pair_khs_f_n44', '反向骑乘': 'pair_khs_f_n44', '背对骑乘': 'pair_khs_f_n44',
  '侧卧': 'pair_khs_f_n06', '侧位': 'pair_khs_f_n06', '侧卧位': 'pair_khs_f_n06',
  '背后位': 'pair_khs_f_02', '后背位': 'pair_khs_f_02', '后入': 'pair_khs_f_02', '后入位': 'pair_khs_f_02',
  '抱膝': 'pair_khs_f_n39', '开腿': 'pair_khs_f_n00', '打桩': 'pair_khs_f_n29', '种付': 'pair_khs_f_n23',
};
async function loadPairDefs() {
  try {
    const base = new URL('./vrm-pair/', import.meta.url);
    PAIR_BASE = base.href;
    const r = await fetch(new URL('pair-actions.json', base).href + '?t=' + Date.now());
    if (r.ok) {
      const j = await r.json();
      if (j && typeof j === 'object') PAIR_DEFS = j;
    }
  } catch (e) { console.warn('[house-state-3d] 双人动作表加载失败', e); PAIR_DEFS = {}; }
}
function detectPairKey(text) {
  const s = String(text || '');
  if (!s) return '';
  let best = '', bestLen = 0;
  const hit = (key, w) => {
    if (!key || !PAIR_DEFS[key] || !w) return;
    if (w.length > bestLen) { best = key; bestLen = w.length; }
  };
  for (const [key, def] of Object.entries(PAIR_DEFS)) {
    if (!def) continue;
    const label = String(def.label || '').replace(/^双人[·・.\s]*/, '');
    const words = [label].concat(def.keywords || []).filter(Boolean);
    for (const w of words) {
      const ws = String(w);
      if (/^[a-zA-Z0-9_ ]+$/.test(ws)) {
        const esc = ws.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (new RegExp('(^|[^a-zA-Z])' + esc + '([^a-zA-Z]|$)', 'i').test(s)) hit(key, ws);
      } else if (s.includes(ws)) hit(key, ws);
    }
  }
  for (const [alias, key] of Object.entries(PAIR_ALIASES)) {
    if (PAIR_DEFS[key] && s.includes(alias)) hit(key, alias);
  }
  return best;
}
function detectStopPair(text) {
  return /(^|[^a-zA-Z])(结束|停下|停止|恢复原样|放开我|松手)([^a-zA-Z]|$)/.test(String(text || ''));
}

function detectActionKey(text) {
  const s = String(text || '');
  // 1) 方括号 [wave] / 【wave】 里的英文动作标签优先（模型有时会输出）
  const tagRe = /[\[【(（]\s*([a-zA-Z_]+)\s*[\]】)）]/g;
  let m;
  while ((m = tagRe.exec(s))) {
    const key = TAG_ACTIONS[String(m[1] || '').toLowerCase()];
    if (key) return key;
  }
  // 2) 中文/英文关键词：取最早出现的那个动作，避免“笑着点头”永远只触发排在前面的
  let best = null;
  for (const key of Object.keys(ACTIONS)) {
    const def = ACTIONS[key]; if (!def || !def.kw) continue;
    def.kw.lastIndex = 0;
    const mm = def.kw.exec(s);
    if (mm && (!best || mm.index < best.index)) best = { key, index: mm.index };
  }
  return best ? best.key : '';
}
function detectEmotion(text) {
  const s = String(text || '');
  if (/开心|高兴|笑|愉快|好耶|喜欢|棒/.test(s)) return 'happy';
  if (/生气|愤怒|讨厌|哼/.test(s)) return 'angry';
  if (/难过|伤心|失落|委屈|哭|唉/.test(s)) return 'sad';
  if (/害羞|脸红|羞涩|不好意思/.test(s)) return 'shy';
  if (/吃惊|惊讶|震惊|意外/.test(s)) return 'surprised';
  return '';
}

export async function initVrmStage(opts) {
  const stage = $('vrm-stage');
  const host = $('vrm-canvas-host');
  const loadingEl = $('vrm-loading');
  const loadingText = $('vrm-loading-text');
  const statusEl = $('vrm-status');
  const hintEl = $('vrm-hint');
  const bubblesEl = $('vrm-bubbles');
  const padEl = $('vrm-pad');
  const toolbar = $('vrm-toolbar');

  let resBase = String(opts.getResBase() || 'http://127.0.0.1:8752').trim().replace(/\/+$/, '');
  let booted = false, bootFailed = false;
  try { if (opts.getVrmCatalog) applyVrmCatalog(opts.getVrmCatalog()); } catch (e) {}

  // ---------- 暴露给主页面（选择 VRM / 重新加载模型 / 资源地址变更） ----------
  function myActorSafe() { try { return opts.myActor(); } catch (e) { return null; } }
  function actorsNow() { try { const s = opts.getState(); return (s && Array.isArray(s.actors)) ? s.actors : []; } catch (e) { return []; } }
  function modelIds() { return Object.keys(VRM_MODELS); }
  function pickModel(prefs) { for (const id of prefs || []) if (VRM_MODELS[id]) return id; return ''; }
  const VRM_NAME_HINTS = [
    [/北条|ロイ|houjou/i, ['houjou_map.vrm', 'houjou_full.vrm']],
    [/音缘|音媛|yinyuan/i, ['yinyuan_full.vrm']],
    [/arisa|艾莉莎/i, ['arisa_map.vrm']],
    [/yaojiayin|姚佳音/i, ['yaojiayin_full.vrm']],
    [/yuna|尤娜/i, ['yuna_full.vrm']],
    [/feibi|菲比/i, ['feibi_full.vrm']],
    [/reeva|蕾娃/i, ['reeva_full.vrm']],
    [/aliechka/i, ['aliechka_full.vrm']],
    [/flower/i, ['flower_full.vrm']],
  ];
  function resolveModelFor(actor, st) {
    const first = pickModel(['houjou_map.vrm', 'houjou_full.vrm']) || modelIds()[0] || 'houjou_map.vrm';
    if (!actor) return first;
    if (actor.vrm && VRM_MODELS[actor.vrm]) return actor.vrm;
    const nm = String(actor.name || '');
    for (const [re, prefs] of VRM_NAME_HINTS) {
      if (re.test(nm)) { const id = pickModel(prefs); if (id) return id; }
    }
    const me = myActorSafe();
    if (me && actor.id === me.id) return first;
    const list = (st && Array.isArray(st.actors)) ? st.actors : actorsNow();
    // 兜底：优先给这个角色分一个前面角色还没用过的模型，避免一屋子人都长一样
    const used = new Set();
    for (const a of list) {
      if (a.id === actor.id) break;
      if (a.vrm && VRM_MODELS[a.vrm]) used.add(a.vrm);
    }
    const ids = modelIds();
    const free = ids.find(id => !used.has(id));
    if (free) return free;
    const idx = Math.max(0, list.findIndex(a => a.id === actor.id));
    return ids[idx % ids.length] || first;
  }
  // 房间里所有角色都渲染 VRM（最多同时 10 个），不再限制两人
  function desiredActors() {
    const list = actorsNow().filter(a => a && a.id);
    const me = myActorSafe();
    const out = [];
    if (me && list.some(a => a.id === me.id)) out.push(me);
    const others = list.filter(a => !me || a.id !== me.id);
    others.sort((a, b) => {
      const sa = /音缘|音媛|yinyuan/i.test(String(a.name || '')) ? 2 : 0;
      const sb = /音缘|音媛|yinyuan/i.test(String(b.name || '')) ? 2 : 0;
      return sb - sa;
    });
    for (const a of others) { if (out.length >= MAX_VRM_SLOTS) break; out.push(a); }
    if (!out.length) out.push(...list.slice(0, MAX_VRM_SLOTS));
    return out.map(a => ({ id: a.id, model: resolveModelFor(a), name: a.name || '' }));
  }
  function reloadWithRes(url) {
    const q = new URLSearchParams(location.search);
    q.set('res', url);
    location.href = location.pathname + '?' + q.toString();
  }
  let debugAction = { key: '', status: '', dur: 0, err: '', at: 0 };
  let api = {
    resolveModelFor,
    refreshModel(actorId) { if (booted) syncSlots(actorId); },
    setResBase(url) {
      const next = String(url || '').trim().replace(/\/+$/, '');
      if (!next || next === resBase) return;
      resBase = next;
      if (booted || bootFailed) reloadWithRes(next);
    },
    // 诊断用：页面里 window.__vrmStage.getDebug() 可查看相机/渲染调用数
    getDebug() {
      return {
        ready, mode, resBase, mapLoaded: !!mapRoot, mapChildren: mapRoot ? mapRoot.children.length : 0,
        shellNodes: shellNodes.length, slots: Array.from(slots.keys()), frames: debugFrames,
        camera: camera ? { x: +camera.position.x.toFixed(2), y: +camera.position.y.toFixed(2), z: +camera.position.z.toFixed(2), fov: camera.fov } : null,
        target: orbit.target ? { x: +orbit.target.x.toFixed(2), y: +orbit.target.y.toFixed(2), z: +orbit.target.z.toFixed(2) } : null,
        orbit: { theta: +orbit.theta.toFixed(2), phi: +orbit.phi.toFixed(2), r: +orbit.radius.toFixed(2) },
        render: renderer ? { calls: renderer.info.render.calls, tris: renderer.info.render.triangles } : null,
        error: lastModelError, frameWarned: !!api._frameWarned,
        bounds: mapBounds ? {
          c: [+mapBounds.center.x.toFixed(2), +mapBounds.center.y.toFixed(2), +mapBounds.center.z.toFixed(2)],
          s: [+mapBounds.size.x.toFixed(2), +mapBounds.size.y.toFixed(2), +mapBounds.size.z.toFixed(2)],
        } : null,
        slotsInfo: Array.from(slots.values()).map(s => ({
          id: s.actorId, vrm: s.model || null,
          x: +s.wrapper.position.x.toFixed(2), z: +s.wrapper.position.z.toFixed(2),
          y: +s.wrapper.position.y.toFixed(2), h: +(s.height || 0).toFixed(2), loaded: !!s.vrm,
        })),
        action: (() => {
          const s = slots.get(opts.getSelectedId()) || slots.get(myActorSafe() && myActorSafe().id) || Array.from(slots.values())[0];
          const a = s && s.currentAction;
          return Object.assign({}, debugAction, a ? { curTime: +Number(a.time || 0).toFixed(2), curDur: +Number(a.getClip && a.getClip().duration || 0).toFixed(2), running: !!(a.isRunning && a.isRunning()), idle: a === s.idleAction } : {});
        })(),
      };
    },
  };
  let debugFrames = 0;

  // ---------- UI 帮助函数 ----------
  function setLoading(show, text) {
    if (!loadingEl) return;
    loadingEl.classList.toggle('hide', !show);
    if (loadingText && text !== undefined) loadingText.innerHTML = text;
  }
  function showFatal(msg) {
    bootFailed = true;
    if (!loadingEl) return;
    loadingEl.classList.remove('hide');
    loadingEl.innerHTML = '<div style="max-width:420px;color:#ffd9c2;font-size:13px;line-height:1.7">⚠ ' + String(msg || '3D 加载失败').replace(/</g, '&lt;') + '</div>' +
      '<button type="button" class="retry-btn" onclick="location.reload()">重新加载</button>' +
      '<div style="font-size:11px;opacity:.72;max-width:420px">资源服务地址：' + resBase + '<br>确认手机 Termux 里已运行 <code>bash start-termux.sh</code>，并在酒馆扩展设置里点过「保存并连接」。</div>';
  }
  let statusText = '';
  function setStatus(text) { statusText = text || ''; if (statusEl) statusEl.textContent = statusText; }
  function updateHint() {
    if (!hintEl) return;
    if (mode === 'fps') hintEl.textContent = IS_COARSE ? '第一人称：拖动画面转头 · 左侧方向键行走' : '第一人称：拖动画面转头 · WASD / 方向键行走 · Shift 加速';
    else if (mode === 'follow') hintEl.textContent = IS_COARSE ? '跟随：拖动旋转 · 左侧方向键移动我 · 点角色切换跟随' : '跟随：拖动旋转 · 滚轮缩放 · WASD 移动我 · 点角色切换跟随';
    else hintEl.textContent = IS_COARSE ? '全景：拖动旋转 · 双指缩放 · 点地板让我走过去 · 点角色选中' : '全景：拖动旋转 · 滚轮缩放 · 点地板让我走过去 · 点角色选中';
  }
  function syncModeButtons() {
    if (!toolbar) return;
    toolbar.querySelectorAll('[data-vrm-mode]').forEach(b => b.classList.toggle('on', b.dataset.vrmMode === mode));
  }

  // ---------- 资源加载（动态 import，全部从 Termux 服务） ----------
  let THREE = null, GLTFLoaderCls = null, VRMLoaderPlugin = null, VRMUtils = null, VRMAnimationLoaderPlugin = null, createVRMAnimationClip = null;
  let vrmLoader = null, vrmaLoader = null, sceneLoader = null;
  let renderer = null, scene = null, camera = null;
  let mapBounds = null;
  let mapRoot = null;
  const shellNodes = [];
  const slots = new Map();       // actorId -> slot
  const loadingSlots = new Set();
  let slotChain = Promise.resolve();
  let lastModelError = '';
  let slotToken = 0;
  const vrmaCache = new Map();
  const clipCache = new Map();

  async function importLibs() {
    const base = resBase + '/lib/vrm/';
    const [threeMod, gltfMod, vrmMod, animMod] = await Promise.all([
      import(base + 'three.module.min.js'),
      import(base + 'loaders/GLTFLoader.st.js'),
      import(base + 'three-vrm.st.js'),
      import(base + 'three-vrm-animation.st.js'),
    ]);
    THREE = threeMod;
    GLTFLoaderCls = gltfMod.GLTFLoader;
    VRMLoaderPlugin = vrmMod.VRMLoaderPlugin;
    VRMUtils = vrmMod.VRMUtils;
    VRMAnimationLoaderPlugin = animMod.VRMAnimationLoaderPlugin;
    createVRMAnimationClip = animMod.createVRMAnimationClip;
    if (!GLTFLoaderCls || !VRMLoaderPlugin || !VRMAnimationLoaderPlugin || !createVRMAnimationClip) throw new Error('three-vrm 库文件不完整');
    sceneLoader = new GLTFLoaderCls();
    vrmLoader = new GLTFLoaderCls();
    vrmLoader.register((parser) => new VRMLoaderPlugin(parser));
    vrmaLoader = new GLTFLoaderCls();
    vrmaLoader.register((parser) => new VRMAnimationLoaderPlugin(parser));
  }
  function loadWithProgress(loader, url, onProgress) {
    return new Promise((resolve, reject) => {
      loader.load(url, resolve, (ev) => { try { onProgress && onProgress(ev); } catch (e) {} }, (err) => reject(err || new Error('加载失败：' + url)));
    });
  }
  function pctText(ev) {
    if (!ev || !ev.total) return '';
    return ' · ' + Math.round(Math.max(0, Math.min(1, ev.loaded / ev.total)) * 100) + '%';
  }

  // ---------- 场景 / 相机 / 灯光 ----------
  const orbit = { theta: 0.62, phi: 1.02, radius: 14.6, target: null };
  let mode = 'orbit';
  const view = { yaw: 0, pitch: 0 };
  let targetRing = null, selectionRing = null;
  const defaultOrbitRadius = () => {
    const aspect = camera ? camera.aspect : (host.clientWidth || 1) / Math.max(1, host.clientHeight || 1);
    if (mapBounds) {
      const { size } = mapBounds;
      const fov = 52 * Math.PI / 180;
      const half = 0.5 * Math.hypot(size.x, size.z);
      const fit = half / Math.tan(fov / 2) / Math.max(0.55, aspect);
      return Math.max(9.0, fit * 1.0);
    }
    if (aspect < 0.78) return 20.5;
    if (aspect < 1.05) return 17.6;
    return 14.6;
  };
  // 画质：按画布面积限制总像素预算（和 3D 简易版一致），预算内尽量接近设备原生清晰度
  const STAGE_PIXEL_BUDGET = IS_COARSE ? 2.0e6 : 3.6e6;
  function pickStagePixelRatio(w, h) {
    const dpr = window.devicePixelRatio || 1;
    const cap = Math.min(dpr, IS_COARSE ? 1.5 : 2);
    const budgetCap = Math.sqrt(STAGE_PIXEL_BUDGET / Math.max(1, w * h));
    return Math.max(0.6, Math.min(cap, budgetCap));
  }
  function initRenderer() {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
    renderer.setPixelRatio(pickStagePixelRatio(window.innerWidth, window.innerHeight));
    renderer.setClearColor(0x141922, 1);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    host.appendChild(renderer.domElement);
    renderer.domElement.setAttribute('aria-label', '理想公寓 VRM 3D 场景');
    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x141922);
    camera = new THREE.PerspectiveCamera(52, 1, 0.05, 90);
    camera.rotation.order = 'YXZ';
    orbit.target = new THREE.Vector3(0, 0.55, 0);
    // 灯光：室内暖光 + 半球环境光；手机开阴影太贵，角色脚下用 blob 阴影代替
    scene.add(new THREE.HemisphereLight(0xfff4e6, 0x3a4252, 1.55));
    const sun = new THREE.DirectionalLight(0xfff0dc, 2.0);
    sun.position.set(3.6, 6.5, 4.2);
    scene.add(sun);
    const fill = new THREE.DirectionalLight(0xbcd6ff, 0.55);
    fill.position.set(-4, 4.5, -3);
    scene.add(fill);
    const warm = new THREE.PointLight(0xffd9a0, 4.0, 7, 2);
    warm.position.set(0.2, 2.2, 0.4);
    scene.add(warm);
    // 选中环 / 点击地板目标环
    const ringMat = new THREE.MeshBasicMaterial({ color: 0xffb27a, transparent: true, opacity: 0.92, side: THREE.DoubleSide, depthWrite: false });
    selectionRing = new THREE.Mesh(new THREE.RingGeometry(0.26, 0.31, 36), ringMat);
    selectionRing.rotation.x = -Math.PI / 2; selectionRing.position.y = 0.02; selectionRing.visible = false;
    scene.add(selectionRing);
    targetRing = new THREE.Mesh(new THREE.RingGeometry(0.12, 0.17, 24), ringMat.clone());
    targetRing.material.opacity = 0.8;
    targetRing.rotation.x = -Math.PI / 2; targetRing.position.y = 0.03; targetRing.visible = false;
    scene.add(targetRing);
    resizeStage();
  }
  function resizeStage() {
    if (!renderer || !camera) return;
    const w = Math.max(1, host.clientWidth || stage.clientWidth || window.innerWidth);
    const h = Math.max(1, host.clientHeight || stage.clientHeight || window.innerHeight);
    renderer.setPixelRatio(pickStagePixelRatio(w, h));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  function applyOrbit(fov) {
    if (!camera || !orbit.target) return;
    if (camera.fov !== fov) { camera.fov = fov; camera.updateProjectionMatrix(); }
    const sp = Math.sin(orbit.phi), cp = Math.cos(orbit.phi), r = orbit.radius;
    camera.position.set(
      orbit.target.x + r * sp * Math.sin(orbit.theta),
      orbit.target.y + r * cp,
      orbit.target.z + r * sp * Math.cos(orbit.theta)
    );
    camera.lookAt(orbit.target);
  }
  function applyFpsCamera() {
    if (!camera) return;
    const me = myActorSafe();
    const cfg = opts.getCfg() || {};
    const eye = Number(cfg.eyeHeight) || 1.5;
    if (me) {
      const w = toWorld(me.x, me.y);
      camera.position.set(w.x, eye, w.z);
    }
    const hfov = clamp(Number(cfg.fpvFov) || 88, 50, 120);
    const vfov = 2 * Math.atan(Math.tan(hfov * Math.PI / 360) / Math.max(0.35, camera.aspect));
    camera.fov = clamp(vfov * 180 / Math.PI, 40, 105);
    camera.updateProjectionMatrix();
    camera.rotation.set(view.pitch, view.yaw, 0, 'YXZ');
  }

  // ---------- 加载公寓场景 ----------
  function setupMapMaterials(root) {
    const maxAniso = Math.min(6, renderer.capabilities.getMaxAnisotropy());
    const toHide = [];
    root.traverse((o) => {
      const ex = o.userData || {};
      const isShell = !!(ex.shell || /_shell$/i.test(o.name || ''));
      if (isShell) { toHide.push(o); return; }
      if (!o.isMesh) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (!m) continue;
        m.side = THREE.DoubleSide;
        if (typeof m.roughness === 'number') m.roughness = ex.transparent ? 0.18 : 0.84;
        if (typeof m.metalness === 'number') m.metalness = ex.transparent ? 0.08 : 0.02;
        if (ex.transparent || m.transparent) {
          m.transparent = true;
          m.opacity = ex.opacity ?? (m.opacity < 1 ? m.opacity : 0.42);
          m.depthWrite = false;
        }
        if (ex.emissive) { m.emissive = new THREE.Color(ex.emissive); m.emissiveIntensity = 0.35; }
        if (ex.cutout && !m.alphaTest) m.alphaTest = 0.45;
        if (m.map) { m.map.colorSpace = THREE.SRGBColorSpace; m.map.anisotropy = maxAniso; m.map.needsUpdate = true; }
        m.needsUpdate = true;
      }
    });
    for (const n of toHide) {
      if (shellNodes.includes(n)) continue;
      shellNodes.push(n);
      n.visible = (mode === 'fps');
    }
  }
  async function loadMap() {
    setLoading(true, '正在加载理想公寓场景（scene.glb）…');
    const gltf = await loadWithProgress(sceneLoader, resBase + '/map/apartment/scene.glb', (ev) => {
      if (loadingText) loadingText.textContent = '正在加载理想公寓场景（scene.glb）…' + pctText(ev);
    });
    mapRoot = gltf.scene;
    setupMapMaterials(mapRoot);
    scene.add(mapRoot);
    for (const s of shellNodes) s.visible = (mode === 'fps');
    // 只按可见部分（不含外壳 shell）算包围盒，用来把全景相机对准公寓中心
    mapRoot.updateMatrixWorld(true);
    const box = new THREE.Box3();
    const tmpBox = new THREE.Box3();
    const isShellNode = (o) => { let p = o; while (p) { if (shellNodes.includes(p)) return true; p = p.parent; } return false; };
    mapRoot.traverse((o) => {
      if (!o.isMesh || !o.geometry || isShellNode(o)) return;
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      tmpBox.copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld);
      box.union(tmpBox);
    });
    if (!box.isEmpty()) {
      const center = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      mapBounds = { center, size };
      orbit.target.set(center.x, Math.max(0.4, center.y * 0.35), center.z);
      orbit.radius = defaultOrbitRadius();
      if (api && api.getDebug) api._mapBounds = mapBounds;
    }
  }

  // ---------- VRM 清理 / 对齐（沿用桌宠适配器经验） ----------
  function downscaleVrmTexture(tex, maxSize) {
    if (!tex || !tex.image) return;
    const img = tex.image;
    const w = img.width || img.naturalWidth || 0;
    const h = img.height || img.naturalHeight || 0;
    if (!w || !h || (w <= maxSize && h <= maxSize)) return;
    const scale = Math.min(maxSize / w, maxSize / h);
    const nw = Math.max(1, Math.round(w * scale));
    const nh = Math.max(1, Math.round(h * scale));
    try {
      const c = document.createElement('canvas');
      c.width = nw; c.height = nh;
      const g = c.getContext('2d');
      if (!g) return;
      g.drawImage(img, 0, 0, nw, nh);
      tex.image = c;
      tex.needsUpdate = true;
    } catch (e) {}
  }
  function cleanVrmMaterials(root) {
    const helperMat = /silhouette|shadowcast/i;
    const genitalMat = /mnpb/i;
    const maxTex = IS_COARSE ? 1024 : 2048; // 4096→2048（手机 1024）：比之前 1024/512 清晰一档，显存仍可控
    const maxAniso = renderer && renderer.capabilities ? Math.min(4, renderer.capabilities.getMaxAnisotropy()) : 1;
    const seenTex = new Set();
    root.traverse((o) => {
      if (!o.isMesh || !o.material) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      const names = mats.map(m => (m && m.name) || '');
      if (names.some(n => helperMat.test(n))) { o.visible = false; return; }
      mats.forEach((m) => {
        if (!m || !genitalMat.test(m.name || '')) return;
        m.map = null;
        if (m.color) m.color.setHex(0xf1c6b1);
        m.needsUpdate = true;
      });
      // 服装/透明材质按 VRM 原始设定；只确保贴图色彩空间正确
      mats.forEach((m) => {
        if (!m) return;
        if (m.map && m.map.colorSpace !== THREE.SRGBColorSpace) { m.map.colorSpace = THREE.SRGBColorSpace; m.map.needsUpdate = true; }
        // 收集材质用到的所有贴图（含 MToon 的 shade/normal/rim/outline 贴图与 uniforms）
        const collect = (v) => {
          if (!v || !v.isTexture || seenTex.has(v)) return;
          seenTex.add(v);
          downscaleVrmTexture(v, maxTex);
          if (maxAniso > 1 && v.anisotropy !== maxAniso) { v.anisotropy = maxAniso; v.needsUpdate = true; }
        };
        try { for (const k in m) { if (k === 'uniforms') continue; collect(m[k]); } } catch (e) {}
        try { if (m.uniforms) for (const k in m.uniforms) collect(m.uniforms[k] && m.uniforms[k].value); } catch (e) {}
      });
    });
  }
  function setupEyeLayers(root) {
    const orderOf = (nm) => {
      const n = (nm || '').toLowerCase();
      if (n.includes('sirome')) return 18;
      if (n.includes('hitomi')) return 19;
      if (n.includes('eyeline') || n.includes('eyelash') || n.includes('mayuge') || n.includes('noseline')) return 20;
      if (n.includes('tang') || n.includes('tooth')) return 20;
      return null;
    };
    root.traverse((o) => {
      if (!o.isMesh || !o.material) return;
      const ro = orderOf(o.material.name);
      if (ro !== null) o.renderOrder = ro;
    });
  }
  function setupLookAt(vrm) {
    try {
      const ap = vrm && vrm.lookAt && vrm.lookAt.applier;
      if (!ap) return;
      for (const k of ['rangeMapHorizontalInner', 'rangeMapHorizontalOuter']) if (ap[k]) { ap[k].inputMaxValue = 45; ap[k].outputScale = 16; }
      for (const k of ['rangeMapVerticalDown', 'rangeMapVerticalUp']) if (ap[k]) { ap[k].inputMaxValue = 35; ap[k].outputScale = 12; }
    } catch (e) {}
  }
  function scanOutfits(root) {
    const map = new Map();
    root.traverse((o) => {
      const nm = o.name || '';
      if (/_Tongue(_\d+)?$/i.test(nm)) { o.visible = false; return; }
      const m = nm.match(/(?:^|[_\s])Outfit(\d*)(_\d+)?$/i);
      if (m) {
        const idx = m[1] ? parseInt(m[1], 10) : 0;
        if (!map.has(idx)) map.set(idx, []);
        map.get(idx).push(o);
      }
    });
    if (map.size <= 1) return;
    const keys = Array.from(map.keys()).sort((a, b) => a - b);
    const keep = keys[0];
    keys.forEach((k) => { if (k !== keep) map.get(k).forEach(n => { n.visible = false; }); });
  }
  function alignVrmToGround(vrmScene) {
    vrmScene.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(vrmScene);
    const size = new THREE.Vector3(); box.getSize(size);
    if (size.y && (size.y < 1.15 || size.y > 2.25)) {
      const s = 1.58 / size.y;
      vrmScene.scale.multiplyScalar(s);
      vrmScene.updateMatrixWorld(true);
    }
    const box2 = new THREE.Box3().setFromObject(vrmScene);
    if (box2.min.y < -0.03 || box2.min.y > 0.03) vrmScene.position.y -= box2.min.y;
    return size.y || 1.6;
  }

  // ---------- VRMA 动画工具 ----------
  function stripToBoneTracks(vrm, clip) {
    if (!clip) return null;
    const hm = vrm && vrm.humanoid;
    if (!hm) return clip;
    const allowed = new Set();
    let names = [];
    try { names = Object.keys(hm.rawHumanBones || {}); } catch (e) {}
    if (!names.length) names = ['hips','spine','chest','upperChest','neck','head','leftUpperArm','leftLowerArm','leftHand','rightUpperArm','rightLowerArm','rightHand','leftUpperLeg','leftLowerLeg','leftFoot','rightUpperLeg','rightLowerLeg','rightFoot'];
    for (const n of names) {
      let node = null;
      try { node = hm.getNormalizedBoneNode(n); } catch (e) {}
      if (node) { allowed.add(node.name + '.quaternion'); allowed.add(node.name + '.position'); }
    }
    clip.tracks = clip.tracks.filter(t => allowed.has(t.name));
    return clip;
  }
  // 待机底片补一条头部轻摆轨道：防止一次性动作结束后头骨被留在歪脖子姿势
  function ensureBaseHeadTrack(vrm, clip) {
    if (!clip || !vrm || !vrm.humanoid) return clip;
    let headNode = null;
    try { headNode = vrm.humanoid.getNormalizedBoneNode('head'); } catch (e) {}
    const trackName = headNode ? headNode.name + '.quaternion' : '';
    if (!trackName) return clip;
    if (clip.tracks.some(t => t.name === trackName)) return clip;
    const dur = Math.max(1, clip.duration || 4);
    const n = Math.max(12, Math.round(dur * 12));
    const D = Math.PI / 180;
    const times = [], vals = [];
    for (let i = 0; i <= n; i++) {
      const t = dur * i / n;
      const ph = (t / dur) * Math.PI * 2;
      const e = new THREE.Euler(Math.sin(ph + 1.4) * 1.2 * D, Math.sin(ph * 0.5) * 1.0 * D, Math.sin(ph * 0.5 + 0.4) * 0.8 * D, 'XYZ');
      const q = new THREE.Quaternion().setFromEuler(e);
      times.push(t); vals.push(q.x, q.y, q.z, q.w);
    }
    clip.tracks.push(new THREE.QuaternionKeyframeTrack(trackName, times, vals));
    try { clip.resetDuration(); } catch (e) {}
    return clip;
  }
  async function loadVrma(url) {
    if (vrmaCache.has(url)) return vrmaCache.get(url);
    const gltf = await vrmaLoader.loadAsync(url);
    const anims = gltf.userData && gltf.userData.vrmAnimations;
    const vrma = anims && anims[0];
    vrmaCache.set(url, vrma || null);
    return vrma || null;
  }

  // ---------- 角色槽位：从资源服务动态读取 VRM 目录，整屋角色按顺序加载（最多 MAX_VRM_SLOTS 个） ----------
  function makeBlobShadow() {
    const geo = new THREE.CircleGeometry(0.3, 20);
    const mat = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.28, depthWrite: false });
    const m = new THREE.Mesh(geo, mat);
    m.rotation.x = -Math.PI / 2; m.position.y = 0.015;
    return m;
  }
  function makeSlotShell(id, model) {
    const wrapper = new THREE.Group();
    wrapper.name = 'vrm-slot-' + id;
    const blob = makeBlobShadow();
    wrapper.add(blob);
    const bubbleEl = document.createElement('div');
    bubbleEl.className = 'vrm-bubble';
    bubbleEl.innerHTML = '<span class="vrm-bw"></span><span class="vrm-bt"></span>';
    bubblesEl.appendChild(bubbleEl);
    return {
      actorId: id, model, wrapper, blob, bubbleEl,
      vrm: null, mixer: null, idleAction: null, currentAction: null,
      actionSeq: 0, returnTimer: 0, actionLoading: false, locked: false,
      emoName: '', emoUntil: 0, emoVals: { happy: 0, angry: 0, sad: 0, relaxed: 0, surprised: 0 },
      nextBlinkAt: 0, blinkStart: 0, blinkVal: 0, height: 1.6,
      bubbleUntil: 0, bubbleText: '', bubbleWho: '',
    };
  }
  function disposeSlot(slot) {
    try { if (pairState && (pairState.female === slot || pairState.male === slot)) stopPairAction(true); } catch (e) {}
    try { clearTimeout(slot.returnTimer); } catch (e) {}
    try { if (slot.bubbleEl && slot.bubbleEl.parentNode) slot.bubbleEl.parentNode.removeChild(slot.bubbleEl); } catch (e) {}
    try { if (slot.mixer) slot.mixer.stopAllAction(); } catch (e) {}
    try { if (slot.wrapper && slot.wrapper.parentNode) slot.wrapper.parentNode.removeChild(slot.wrapper); } catch (e) {}
    try {
      if (slot.vrm) {
        if (VRMUtils && VRMUtils.deepDispose) VRMUtils.deepDispose(slot.vrm.scene);
        else slot.vrm.scene.traverse(o => { if (o.isMesh) { try { o.geometry && o.geometry.dispose(); } catch (e) {} } });
      }
    } catch (e) {}
  }
  function desiredSlotInfo(id) {
    return desiredActors().find(x => x.id === id) || null;
  }
  function syncSlots(focusActorId) {
    if (!scene) return slotChain;
    const desired = desiredActors();
    const wantedIds = new Set(desired.map(d => d.id));
    // 移除不在列表 / 换了模型的槽
    for (const [id, slot] of Array.from(slots.entries())) {
      const d = desired.find(x => x.id === id);
      if (!d || d.model !== slot.model) {
        disposeSlot(slot);
        slots.delete(id);
        for (const k of Array.from(clipCache.keys())) if (k.startsWith(id + '|')) clipCache.delete(k);
      }
    }
    // 排队加载新槽（一次只加载一个，手机峰值内存更稳）
    const toLoad = desired.filter(d => !slots.has(d.id) && !loadingSlots.has(d.id));
    for (const d of toLoad) {
      if (focusActorId && d.id !== focusActorId && toLoad.length > 1) {
        // 仍按顺序加载；把用户刚刚换模型的角色排到最前
        toLoad.sort((a, b) => (a.id === focusActorId ? -1 : 0) - (b.id === focusActorId ? -1 : 0));
      }
    }
    for (const d of toLoad) {
      loadingSlots.add(d.id);
      slotChain = slotChain.then(async () => {
        loadingSlots.delete(d.id);
        const cur = desiredSlotInfo(d.id);
        if (!cur || cur.model !== d.model) return; // 加载期间目标又变了
        try {
          await doLoadSlot(cur);
        } catch (e) {
          lastModelError = (VRM_MODELS[d.model] ? VRM_MODELS[d.model].label : d.model) + '：' + (e && e.message ? e.message : e);
          console.warn('[house-state-3d] 加载 VRM 失败', e);
          setStatus('⚠ ' + lastModelError);
          showBubbleErrorOnce(lastModelError);
        }
      }).catch((e) => { console.warn('[house-state-3d] slot chain error', e); });
    }
    // 运行中换模型 / 加人 / 减人后，等这一轮槽位加载完把加载遮罩关掉（之前只在 boot 结束时关）
    slotChain = slotChain.then(() => {
      if (ready && !loadingSlots.size) setLoading(false);
    });
    return slotChain;
  }
  let bubbleErrorShown = false;
  function showBubbleErrorOnce(msg) {
    if (bubbleErrorShown) return;
    bubbleErrorShown = true;
    const el = document.createElement('div');
    el.style.cssText = 'position:absolute;left:50%;top:48%;transform:translate(-50%,-50%);z-index:6;max-width:82%;padding:8px 12px;border-radius:10px;background:rgba(120,30,20,.88);color:#fff;font-size:12px;text-align:center;box-shadow:0 4px 18px rgba(0,0,0,.4)';
    el.textContent = '⚠ 角色加载失败：' + msg + '（点空白处/切换模型可重试）';
    stage.appendChild(el);
    setTimeout(() => { try { el.remove(); } catch (e) {} bubbleErrorShown = false; }, 7000);
  }
  async function doLoadSlot(info) {
    const actor = actorsNow().find(a => a.id === info.id);
    if (!actor) return;
    const slot = makeSlotShell(info.id, info.model);
    const label = VRM_MODELS[info.model] ? VRM_MODELS[info.model].label : info.model;
    const modelMeta = VRM_MODELS[info.model] || {};
    const estSize = modelMeta.sizeMB ? (Number(modelMeta.sizeMB).toFixed(1).replace(/\.0$/, '') + 'MB') : '';
    const loadingMsg = (pct) => `正在加载 ${label}（${estSize}）…` + (pct === '' ? '' : ' ' + pct + '%');
    setLoading(true, loadingMsg(''));
    const url = resBase + '/models/vrm/' + encodeURIComponent(info.model);
    const gltf = await loadWithProgress(vrmLoader, url, (ev) => {
      if (ev && ev.total) setLoading(true, loadingMsg(String(Math.round(ev.loaded / ev.total * 100))));
      else if (ev && ev.loaded) setLoading(true, loadingMsg('已读取 ' + Math.round(ev.loaded / 1048576) + 'MB'));
    });
    const vrm = gltf && gltf.userData && gltf.userData.vrm;
    if (!vrm) throw new Error('不是有效的 VRM 文件');
    try { VRMUtils.removeUnnecessaryVertices(gltf.scene); } catch (e) {}
    try { VRMUtils.combineSkeletons(gltf.scene); } catch (e) {}
    try {
      const isV0 = vrm.meta && String(vrm.meta.metaVersion) === '0';
      vrm.scene.rotation.y = isV0 ? Math.PI : 0; // 统一成“模型正面 = 本地 +Z”
    } catch (e) { vrm.scene.rotation.y = Math.PI; }
    cleanVrmMaterials(vrm.scene);
    setupEyeLayers(vrm.scene);
    setupLookAt(vrm);
    scanOutfits(vrm.scene);
    const h = alignVrmToGround(vrm.scene);
    slot.height = h || 1.6;
    slot.vrm = vrm;
    slot.mixer = new THREE.AnimationMixer(vrm.scene);
    slot.nextBlinkAt = performance.now() + 1500 + Math.random() * 3000;
    // 眼睛看镜头（旁观/跟随模式自然很多）
    try { if (vrm.lookAt) vrm.lookAt.target = camera; } catch (e) {}
    // 待机：idle_loop.vrma
    try {
      const idleVrma = await loadVrma(resBase + '/models/vrm/idle_loop.vrma');
      if (idleVrma) {
        let clip = createVRMAnimationClip(idleVrma, vrm);
        clip = stripToBoneTracks(vrm, clip);
        clip = ensureBaseHeadTrack(vrm, clip);
        if (clip && clip.tracks.length) {
          const act = slot.mixer.clipAction(clip);
          act.setLoop(THREE.LoopRepeat, Infinity);
          act.play();
          slot.idleAction = act;
          slot.currentAction = act;
        }
      }
    } catch (e) { console.warn('[house-state-3d] 待机动作加载失败，使用静态站姿', e); }
    slot.wrapper.add(vrm.scene);
    scene.add(slot.wrapper);
    // 加载期间目标可能已经变了
    const cur = desiredSlotInfo(info.id);
    if (!cur || cur.model !== info.model) { disposeSlot(slot); return; }
    slots.set(info.id, slot);
    const aNow = actorsNow().find(a => a.id === info.id);
    if (aNow) { const w = toWorld(aNow.x, aNow.y); slot.wrapper.position.set(w.x, 0, w.z); slot.wrapper.rotation.y = Math.PI / 2 - (Number(aNow.facing) || 0) * Math.PI / 180; }
    setStatus(`已加载 ${label} · ${slots.size}/${desiredActors().length} 角色`);
  }

  // ---------- 表情 / 动作 ----------
  function hasExpr(em, name) { try { return !!(em && em.getExpression && em.getExpression(name)); } catch (e) { return false; } }
  function setEmotion(slot, name, holdMs) {
    if (!slot) return;
    slot.emoName = name || '';
    slot.emoUntil = performance.now() + (holdMs || 2400);
  }
  function returnToIdle(slot) {
    const idle = slot.idleAction;
    if (!idle) return;
    try {
      if (slot.currentAction && slot.currentAction !== idle) { try { slot.currentAction.fadeOut(0.25); } catch (e) {} }
      idle.reset(); idle.setLoop(THREE.LoopRepeat, Infinity);
      idle.enabled = true; idle.setEffectiveTimeScale(1); idle.setEffectiveWeight(1);
      idle.fadeIn(0.25).play();
      slot.currentAction = idle;
    } catch (e) {}
  }
  async function triggerAction(actorId, key) {
    if (pairState) stopPairAction(true);
    const def = ACTIONS[key];
    const slot = slots.get(actorId);
    debugAction = { key: String(key || ''), status: 'requested', dur: 0, err: '', at: performance.now(), actorId: actorId || '' };
    if (!def || !slot || !slot.vrm) {
      debugAction.status = 'no-slot';
      setStatus('没有可播放动作的角色（' + (VRM_MODELS[slot && slot.model] ? VRM_MODELS[slot.model].label : '未渲染 VRM') + '）');
      return false;
    }
    if (def.emo) setEmotion(slot, def.emo, (def.file.includes('dance') ? 4200 : 2600));
    const seq = ++slot.actionSeq;
    try {
      const url = resBase + '/models/vrm/actions/' + def.file;
      const vrma = await loadVrma(url);
      if (!vrma) throw new Error('动作文件为空：' + def.file);
      if (slots.get(actorId) !== slot || slot.actionSeq !== seq) return false;
      const ck = actorId + '|' + key;
      let clip = clipCache.get(ck);
      if (!clip) {
        clip = createVRMAnimationClip(vrma, slot.vrm);
        clip = stripToBoneTracks(slot.vrm, clip);
        if (!clip || !clip.tracks.length) throw new Error('动作没有骨骼轨道：' + def.file);
        clipCache.set(ck, clip);
      }
      const act = slot.mixer.clipAction(clip);
      act.reset();
      act.enabled = true;
      act.setLoop(THREE.LoopOnce, 1);
      act.clampWhenFinished = true;
      act.setEffectiveTimeScale(1);
      act.setEffectiveWeight(1);
      if (slot.currentAction && slot.currentAction !== act) { try { slot.currentAction.fadeOut(0.15); } catch (e) {} }
      act.fadeIn(0.12).play();
      slot.currentAction = act;
      const dur = Math.max(0.6, clip.duration || 2.0);
      const hold = Math.min(7000, Math.max(500, dur * 1000 - 100));
      clearTimeout(slot.returnTimer);
      slot.returnTimer = setTimeout(() => {
        if (slot.actionSeq !== seq || slots.get(actorId) !== slot) return;
        returnToIdle(slot);
      }, hold);
      debugAction.status = 'played'; debugAction.dur = +Number(clip.duration || 0).toFixed(2);
      return true;
    } catch (e) {
      debugAction.status = 'error'; debugAction.err = String(e && e.message || e);
      console.warn('[house-state-3d] 动作播放失败', key, e);
      setStatus('⚠ 动作「' + def.label + '」加载失败：' + (e && e.message || e));
      return false;
    }
  }
  function manualAction(key) {
    let id = opts.getSelectedId();
    if (!id || !slots.has(id)) { const me = myActorSafe(); if (me && slots.has(me.id)) id = me.id; }
    if (!id || !slots.has(id)) { setStatus('当前选中的角色没有渲染 VRM（先给该角色绑定一个 VRM 模型）'); return; }
    if (PAIR_DEFS[key]) { void triggerPairAction(id, key); return; }
    void triggerAction(id, key);
  }

  // ---------- 双人动作：女方片段给女角色、男方片段给男角色，两人共用同一根坐标（和桌宠一致） ----------
  let pairState = null, pairSeq = 0;
  function slotLabel(slot) {
    const a = actorsNow().find(x => x.id === (slot && slot.actorId));
    return (a && a.name) || (slot && VRM_MODELS[slot.model] ? VRM_MODELS[slot.model].label : '') || '角色';
  }
  function isMaleSlot(slot) {
    if (!slot) return false;
    const meta = VRM_MODELS[slot.model] || {};
    return /^男/.test(String(meta.desc || '')) || /houjou/i.test(String(slot.model || ''));
  }
  function pickPairSlots(speakerSlot) {
    const all = Array.from(slots.values()).filter(s => s && s.vrm);
    if (all.length < 2) return null;
    const males = all.filter(isMaleSlot);
    const females = all.filter(s => !isMaleSlot(s));
    const selected = slots.get(opts.getSelectedId());
    let male = null, female = null;
    if (speakerSlot && speakerSlot.vrm) {
      if (isMaleSlot(speakerSlot)) male = speakerSlot;
      else female = speakerSlot;
    }
    if (!male) male = (selected && males.includes(selected) && selected !== female) ? selected : (males.find(s => s !== female) || all.find(s => s !== female));
    if (!female) female = (selected && females.includes(selected) && selected !== male) ? selected : (females.find(s => s !== male) || all.find(s => s !== male));
    if (!male || !female || male === female) return null;
    return { female, male };
  }
  function playPairClip(slot, key, role, vrma) {
    const ck = 'pair|' + role + '|' + key + '|' + slot.actorId + '|' + slot.model;
    let clip = clipCache.get(ck);
    if (!clip) {
      clip = createVRMAnimationClip(vrma, slot.vrm);
      clip = stripToBoneTracks(slot.vrm, clip);
      if (!clip || !clip.tracks.length) throw new Error('双人动作没有骨骼轨道：' + key);
      clipCache.set(ck, clip);
    }
    const act = slot.mixer.clipAction(clip);
    try { if (slot.currentAction && slot.currentAction !== act) slot.currentAction.fadeOut(0.18); } catch (e) {}
    act.reset();
    act.enabled = true;
    act.setLoop(THREE.LoopRepeat, Infinity);
    act.clampWhenFinished = false;
    act.setEffectiveTimeScale(1);
    act.setEffectiveWeight(1);
    act.fadeIn(0.15).play();
    slot.currentAction = act;
    clearTimeout(slot.returnTimer);
    return clip;
  }
  function stopPairAction(quiet) {
    const ps = pairState;
    if (!ps) return;
    pairState = null;
    for (const slot of [ps.female, ps.male]) {
      if (!slot) continue;
      slot.locked = false;
      try { clearTimeout(slot.returnTimer); } catch (e) {}
      try { if (slot.currentAction) slot.currentAction.fadeOut(0.2); } catch (e) {}
      returnToIdle(slot);
    }
    if (!quiet) setStatus('已结束双人动作');
  }
  async function triggerPairAction(actorId, key) {
    const def = PAIR_DEFS[key];
    debugAction = { key: String(key || ''), status: 'pair-requested', dur: 0, err: '', at: performance.now(), actorId: actorId || '', pair: true };
    if (!def || !def.file_f || !def.file_m) { debugAction.status = 'no-def'; return false; }
    const speakerSlot = actorId ? slots.get(actorId) : null;
    const pick = pickPairSlots(speakerSlot);
    if (!pick) {
      debugAction.status = 'no-pair-slots';
      setStatus('双人动作「' + def.label + '」需要房间里至少有 2 个已渲染的 VRM 角色');
      return false;
    }
    stopPairAction(true);
    const { female, male } = pick;
    const seq = ++pairSeq;
    female.actionSeq++; male.actionSeq++;
    // 两人站到中点、同一朝向：双人片段本身是同一坐标系里的一对动作
    const px = (female.wrapper.position.x + male.wrapper.position.x) / 2;
    const pz = (female.wrapper.position.z + male.wrapper.position.z) / 2;
    const yaw = female.wrapper.rotation.y;
    female.wrapper.position.set(px, 0, pz); male.wrapper.position.set(px, 0, pz);
    female.wrapper.rotation.y = yaw; male.wrapper.rotation.y = yaw;
    female.locked = true; male.locked = true;
    pairState = { key, label: def.label, female, male, seq, startedAt: performance.now() };
    setStatus('双人动作加载中：' + def.label + '…');
    try {
      const [vrmaF, vrmaM] = await Promise.all([
        loadVrma(PAIR_BASE + encodeURIComponent(def.file_f)),
        loadVrma(PAIR_BASE + encodeURIComponent(def.file_m)),
      ]);
      if (!pairState || pairState.seq !== seq) return false;
      if (!vrmaF || !vrmaM) throw new Error('双人动作文件为空：' + def.label);
      const clipF = playPairClip(female, key, 'f', vrmaF);
      const clipM = playPairClip(male, key, 'm', vrmaM);
      debugAction.status = 'pair'; debugAction.dur = +Number(Math.max(clipF.duration || 0, clipM.duration || 0)).toFixed(2);
      setStatus('双人动作：' + def.label + '（' + slotLabel(female) + ' + ' + slotLabel(male) + '）· 说「结束」停止');
      return true;
    } catch (e) {
      debugAction.status = 'pair-error'; debugAction.err = String(e && e.message || e);
      console.warn('[house-state-3d] 双人动作播放失败', key, e);
      setStatus('⚠ 双人动作「' + def.label + '」加载失败：' + (e && e.message || e));
      stopPairAction(true);
      return false;
    }
  }
  function manualPairAction(key) {
    let id = opts.getSelectedId();
    if (!id || !slots.has(id)) { const me = myActorSafe(); if (me && slots.has(me.id)) id = me.id; }
    void triggerPairAction(id, key);
  }
  function updateSlotAnimations(slot, dt, now, firstPerson) {
    const vrm = slot.vrm; if (!vrm) return;
    const em = vrm.expressionManager;
    // 情绪表情权重平滑
    const activeName = now < slot.emoUntil ? slot.emoName : '';
    const targets = { happy: 0, angry: 0, sad: 0, relaxed: 0, surprised: 0 };
    if (activeName === 'shy') { targets.happy = 0.42; targets.relaxed = 0.45; }
    else if (activeName && targets.hasOwnProperty(activeName)) targets[activeName] = 1;
    for (const name of EMOTION_PRESETS) {
      const cur = slot.emoVals[name] || 0;
      const next = cur + (targets[name] - cur) * Math.min(1, dt * 7);
      slot.emoVals[name] = next;
      if (hasExpr(em, name)) { try { em.setValue(name, next); } catch (e) {} }
    }
    if (hasExpr(em, 'blush')) { try { em.setValue('blush', clamp((slot.emoName === 'shy' && now < slot.emoUntil) ? 0.85 : 0, 0, 1)); } catch (e) {} }
    // 随机眨眼
    if (now >= slot.nextBlinkAt && !slot.blinkStart) slot.blinkStart = now;
    if (slot.blinkStart) {
      const t = (now - slot.blinkStart) / 150;
      if (t >= 1) { slot.blinkStart = 0; slot.blinkVal = 0; slot.nextBlinkAt = now + 1800 + Math.random() * 3600; }
      else slot.blinkVal = Math.sin(t * Math.PI);
    }
    if (hasExpr(em, 'blink')) { try { em.setValue('blink', slot.blinkVal); } catch (e) {} }
    // 视线：旁观/跟随看镜头；第一人称时自己的眼睛不追自己
    try {
      if (vrm.lookAt) vrm.lookAt.target = firstPerson ? null : camera;
    } catch (e) {}
    try { if (slot.mixer) slot.mixer.update(dt); } catch (e) {}
    try { vrm.update(dt); } catch (e) {}
  }

  // ---------- 消息 → 头顶气泡 + 动作触发 ----------
  let baselineSeen = false, lastMsgSig = '';
  function findActorForMessage(m) {
    const list = actorsNow();
    if (!m) return null;
    const byName = list.find(a => a.name === m.name);
    if (byName) return byName;
    if (m.is_user) return myActorSafe();
    const userName = (opts.userActorName && opts.userActorName()) || '';
    if (userName && m.name === userName) return myActorSafe();
    return null;
  }
  function cleanBubbleText(s) {
    return String(s || '')
      .replace(/【[^】]{0,24}】/g, ' ')
      .replace(/\[[^\]]{0,24}\]/g, ' ')
      .replace(/\r?\n+/g, ' ')
      .trim();
  }
  function showBubbleForMessage(m, trigger) {
    const actor = findActorForMessage(m);
    if (!actor) return;
    const slot = slots.get(actor.id);
    if (!slot) {
      // 说话的角色没渲染 VRM 时，双人姿势仍可让房间里另外两个 VRM 演
      if (trigger) {
        const t = m.mes || '';
        if (pairState && detectStopPair(t)) stopPairAction();
        else if (!pairState) { const pk = detectPairKey(t); if (pk) void triggerPairAction(actor.id, pk); }
      }
      return;
    }
    const text = cleanBubbleText(m.mes || '');
    if (!text) return;
    slot.bubbleWho = actor.name || m.name || '';
    slot.bubbleText = text.length > 130 ? text.slice(0, 128) + '…' : text;
    slot.bubbleUntil = performance.now() + Math.max(10000, Math.min(26000, 6000 + slot.bubbleText.length * 130));
    const bw = slot.bubbleEl.querySelector('.vrm-bw'), bt = slot.bubbleEl.querySelector('.vrm-bt');
    if (bw) bw.textContent = slot.bubbleWho;
    if (bt) bt.textContent = slot.bubbleText;
    if (!trigger) return;
    const rawText = m.mes || '';
    // 双人动作循环期间：只认「结束」和另一个双人姿势名，普通情绪词/单人动作不打断
    if (pairState) {
      if (detectStopPair(rawText)) { stopPairAction(); return; }
      const nextPair = detectPairKey(rawText);
      if (nextPair && nextPair !== pairState.key) { void triggerPairAction(actor.id, nextPair); return; }
      if (m.is_user) { setEmotion(slot, 'happy', 1200); return; }
      const emoLoop = detectEmotion(rawText);
      if (emoLoop) setEmotion(slot, emoLoop, 2400);
      return;
    }
    // 双人姿势优先：「正常位 / 后入 / 骑乘…」→ 两个 VRM 一起演
    const pairKey = detectPairKey(rawText);
    if (pairKey) { void triggerPairAction(actor.id, pairKey); return; }
    if (m.is_user) {
      // 用户自己发的消息也认动作关键词（如「挥手」「点头」），否则只做开心表情
      const uk = detectActionKey(rawText);
      if (uk) { void triggerAction(actor.id, uk); return; }
      setEmotion(slot, 'happy', 1500);
      return;
    }
    const key = detectActionKey(rawText);
    if (key) { void triggerAction(actor.id, key); return; }
    const emo = detectEmotion(rawText);
    if (emo) setEmotion(slot, emo, 2400);
  }
  function pollMessages() {
    let msgs = [];
    try { msgs = opts.getMessages() || []; } catch (e) { msgs = []; }
    const last = msgs.length ? msgs[msgs.length - 1] : null;
    const sig = last ? (String(last.name || '') + '\u0001' + String(last.mes || '')) : '';
    if (!baselineSeen) {
      if (!last) return; // 等首条历史/消息到达
      baselineSeen = true; lastMsgSig = sig;
      showBubbleForMessage(last, false);
      // 打开页面时只短暂显示最后一条历史，避免长气泡一直挡住 3D 画面
      const until = performance.now() + 4500;
      for (const s of slots.values()) if (s.bubbleUntil) s.bubbleUntil = Math.min(s.bubbleUntil, until);
      return;
    }
    if (sig === lastMsgSig) return;
    lastMsgSig = sig;
    if (last) showBubbleForMessage(last, true);
  }

  // ---------- 输入：键盘 / 屏幕方向键 / 拖动旋转 / 缩放 / 点击 ----------
  const keysDown = new Set();
  const padHeld = new Set();
  const MOVE_KEYS = new Set(['KeyW','KeyA','KeyS','KeyD','ArrowUp','ArrowDown','ArrowLeft','ArrowRight']);
  let walkTarget = null, stallCount = 0, movedSinceCommit = false, facingDirtySinceCommit = false, lastCommitAt = 0;
  function isTypingTarget(t) {
    if (!t) return false;
    const tag = String(t.tagName || '').toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!t.isContentEditable;
  }
  const drag = { pointers: new Map(), moved: 0, pinchDist: 0, lastTapAt: 0, lastTapX: 0, lastTapY: 0 };
  function onKeyDown(e) {
    if (isTypingTarget(e.target)) return;
    if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') keysDown.add('Shift');
    if (!MOVE_KEYS.has(e.code)) return;
    if (!e.metaKey && !e.ctrlKey && !e.altKey) {
      keysDown.add(e.code);
      e.preventDefault();
      walkTarget = null;
    }
  }
  function onKeyUp(e) {
    if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') keysDown.delete('Shift');
    keysDown.delete(e.code);
  }
  function clearInput() { keysDown.clear(); padHeld.clear(); }
  function rotateCamera(dx, dy) {
    if (mode === 'fps') {
      view.yaw -= dx * 0.0032;
      view.pitch = clamp(view.pitch - dy * 0.0028, -1.12, 1.12);
    } else {
      orbit.theta -= dx * 0.0052;
      orbit.phi = clamp(orbit.phi + dy * 0.0042, 0.32, mode === 'follow' ? 0.84 : 1.18);
    }
  }
  function zoomByScale(scale) {
    if (mode === 'fps') return;
    orbit.radius = clamp(orbit.radius * scale, 2.2, 30);
  }
  function pointerDistance() {
    const arr = Array.from(drag.pointers.values());
    if (arr.length < 2) return 0;
    return Math.hypot(arr[0].x - arr[1].x, arr[0].y - arr[1].y);
  }
  function rayFromScreen(clientX, clientY) {
    if (!renderer || !camera) return null;
    const rect = renderer.domElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, camera);
    return ray;
  }
  function handleTap(clientX, clientY) {
    if (mode === 'fps') {
      // 第一人称下点击：若点到别的角色（VRM 渲染出来的）就选中为当前视角角色？保留给用户点「跟随」看；这里先不做，避免误触
      return;
    }
    const ray = rayFromScreen(clientX, clientY); if (!ray) return;
    // 1) 先点角色（VRM）
    let hitId = null, best = Infinity;
    for (const slot of slots.values()) {
      try {
        const hits = ray.intersectObject(slot.wrapper, true);
        if (hits && hits.length && hits[0].distance < best) { best = hits[0].distance; hitId = slot.actorId; }
      } catch (e) {}
    }
    if (hitId) {
      opts.selectActor(hitId);
      opts.refreshUi();
      setStatus('已选中 ' + ((actorsNow().find(a => a.id === hitId) || {}).name || '角色'));
      return;
    }
    // 2) 点地板：让「我」走过去
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const pt = new THREE.Vector3();
    if (ray.ray.intersectPlane(plane, pt)) {
      let px = pt.x * APT3D_M + APT3D_CX;
      let py = pt.z * APT3D_M + APT3D_CY;
      try {
        const phys = opts.getPhysics();
        if (phys && phys.getMap && phys.mapBounds) {
          const bb = phys.mapBounds(phys.getMap(MAP_ID));
          if (bb && bb.length === 4) { px = clamp(px, bb[0] + 6, bb[2] - 6); py = clamp(py, bb[1] + 6, bb[3] - 6); }
        }
      } catch (e) {}
      walkTarget = { x: px, y: py };
      stallCount = 0;
    }
  }
  function bindDomOnce() {
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', clearInput);
    document.addEventListener('visibilitychange', () => { if (document.hidden) clearInput(); });

    // 工具栏
    if (toolbar) {
      toolbar.addEventListener('click', (e) => {
        const b = e.target.closest('[data-vrm-mode]');
        if (b) setMode(b.dataset.vrmMode);
      });
    }
    // 动作按钮
    const actionsBox = $('vrm-actions');
    if (actionsBox && !actionsBox.dataset.built) {
      actionsBox.dataset.built = '1';
      const pairChip = PAIR_DEFS['pair_khs_f_00'] ? `<button type="button" data-pair="pair_khs_f_00" title="${PAIR_DEFS['pair_khs_f_00'].label || '双人·正常位'}">双人·正常位</button>` : '';
      actionsBox.innerHTML = CHIP_KEYS.map(k => `<button type="button" data-act="${k}" title="${ACTIONS[k].label}">${ACTIONS[k].label}</button>`).join('') + pairChip;
      actionsBox.addEventListener('click', (e) => {
        const pb = e.target.closest('button[data-pair]');
        if (pb) { manualPairAction(pb.dataset.pair); return; }
        const b = e.target.closest('button[data-act]'); if (!b) return;
        manualAction(b.dataset.act);
      });
    }
    // 屏幕方向键
    if (padEl) {
      padEl.querySelectorAll('button[data-vrm-dir]').forEach((btn) => {
        const dir = btn.dataset.vrmDir;
        const press = (e) => {
          if (e.button != null && e.button !== 0 && e.pointerType === 'mouse') return;
          e.preventDefault();
          padHeld.add(dir);
          walkTarget = null;
          try { btn.setPointerCapture(e.pointerId); } catch (err) {}
        };
        const release = () => { padHeld.delete(dir); };
        btn.addEventListener('pointerdown', press);
        btn.addEventListener('pointerup', release);
        btn.addEventListener('pointercancel', release);
        btn.addEventListener('lostpointercapture', release);
      });
      // 防止长按弹出系统菜单 / 滚动
      padEl.addEventListener('contextmenu', (e) => e.preventDefault());
    }
    // 画布拖动 / 缩放 / 点击
    const canvas = renderer.domElement;
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
      drag.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (drag.pointers.size === 1) { drag.moved = 0; }
      else if (drag.pointers.size === 2) { drag.pinchDist = pointerDistance(); }
    });
    canvas.addEventListener('pointermove', (e) => {
      const p = drag.pointers.get(e.pointerId); if (!p) return;
      const dx = e.clientX - p.x, dy = e.clientY - p.y;
      p.x = e.clientX; p.y = e.clientY;
      if (drag.pointers.size === 1) {
        drag.moved += Math.hypot(dx, dy);
        if (drag.moved > 2) rotateCamera(dx, dy);
      } else if (drag.pointers.size === 2) {
        const d = pointerDistance();
        if (drag.pinchDist > 0 && d > 0) zoomByScale(drag.pinchDist / d);
        drag.pinchDist = d;
        drag.moved += 20;
      }
    });
    const endPointer = (e) => {
      if (!drag.pointers.has(e.pointerId)) return;
      const single = drag.pointers.size === 1;
      const moved = drag.moved;
      drag.pointers.delete(e.pointerId);
      if (drag.pointers.size < 2) drag.pinchDist = 0;
      if (single && moved < 7) {
        const now = performance.now();
        // 支持双击：在全景/跟随与第一人称之间快速切换？不，保留普通点击（点角色/点地板），避免误触
        handleTap(e.clientX, e.clientY);
      }
    };
    canvas.addEventListener('pointerup', endPointer);
    canvas.addEventListener('pointercancel', endPointer);
    canvas.addEventListener('wheel', (e) => { if (mode === 'fps') return; e.preventDefault(); zoomByScale(e.deltaY > 0 ? 1.08 : 0.93); }, { passive: false });
    // 尺寸变化
    try { new ResizeObserver(() => resizeStage()).observe(host); } catch (e) {}
    window.addEventListener('resize', resizeStage);
  }
  function toggleFullscreen() {
    const on = document.body.classList.toggle('scene-full');
    const b = $('vrm-fulltoggle');
    if (b) b.textContent = on ? '退出全屏' : '全屏场景';
    setTimeout(resizeStage, 60);
    setTimeout(resizeStage, 260);
  }
  function setMode(next) {
    if (!next || (next !== 'orbit' && next !== 'follow' && next !== 'fps')) return;
    if (next === mode && booted) return;
    const me = myActorSafe();
    if (next === 'fps') {
      if (!me) { setStatus('你的角色不在房间里，无法进入第一人称'); return; }
      opts.selectActor(me.id); opts.refreshUi();
      view.yaw = yawFromFacing(me.facing);
      view.pitch = 0;
    } else if (next === 'follow') {
      if (!opts.getSelectedId() && me) { opts.selectActor(me.id); opts.refreshUi(); }
      const target = actorsNow().find(a => a.id === opts.getSelectedId()) || me;
      if (target) orbit.theta = yawFromFacing(target.facing);
      orbit.phi = 0.68;
      orbit.radius = 3.6;
    } else if (next === 'orbit') {
      orbit.phi = 1.02;
      orbit.radius = defaultOrbitRadius();
    }
    mode = next;
    for (const s of shellNodes) s.visible = (mode === 'fps');
    walkTarget = null;
    syncModeButtons();
    updateHint();
    if (mode !== 'fps' && targetRing) targetRing.visible = false;
  }

  // ---------- 移动 / 相机 / 动画 主循环 ----------
  function movementInput() {
    let f = 0, r = 0;
    const has = (c) => keysDown.has(c);
    if (has('KeyW') || has('ArrowUp') || padHeld.has('up')) f += 1;
    if (has('KeyS') || has('ArrowDown') || padHeld.has('down')) f -= 1;
    if (has('KeyD') || has('ArrowRight') || padHeld.has('right')) r += 1;
    if (has('KeyA') || has('ArrowLeft') || padHeld.has('left')) r -= 1;
    const run = keysDown.has('Shift');
    return { f, r, run };
  }
  function updateMovement(dt, now) {
    const me = myActorSafe();
    if (!me) return;
    if (pairState) { if (targetRing) targetRing.visible = false; return; } // 双人动作播放中锁住移动，避免角色走散
    const phys = opts.getPhysics();
    if (!phys || !phys.moveActorStep) return;
    const cfg = opts.getCfg() || {};
    const { f, r, run } = movementInput();
    const speedPx = Math.max(20, Number(cfg.walkSpeed) || 110) * (run ? 1.8 : 1);
    const maxDelta = speedPx * dt;
    let moved = false;
    if (f || r) {
      walkTarget = null;
      const yaw = mode === 'fps' ? view.yaw : orbit.theta;
      let dx = f * (-Math.sin(yaw)) + r * Math.cos(yaw);
      let dz = f * (-Math.cos(yaw)) + r * (-Math.sin(yaw));
      const len = Math.hypot(dx, dz) || 1; dx /= len; dz /= len;
      const beforeX = me.x, beforeY = me.y;
      const res = phys.moveActorStep(me, dx * maxDelta, dz * maxDelta, MAP_ID, { radius: 7 });
      if (res && res.moved) {
        me.x = res.x; me.y = res.y; if (res.room) me.room = res.room;
        const dist = Math.hypot(me.x - beforeX, me.y - beforeY);
        if (dist > 0.05) {
          moved = true;
          me.facing = normDeg(Math.atan2(me.y - beforeY, me.x - beforeX) * 180 / Math.PI);
        }
      }
      if (!moved) {
        // 被墙/家具挡住：原地朝按键方向转身
        const targetF = normDeg(Math.atan2(dz, dx) * 180 / Math.PI);
        const dF = angDiff(targetF, me.facing);
        if (Math.abs(dF) > 0.5) { me.facing = normDeg(me.facing + dF * Math.min(1, dt * 14)); facingDirtySinceCommit = true; }
      }
    } else if (walkTarget) {
      const dx = walkTarget.x - me.x, dy = walkTarget.y - me.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 5) { walkTarget = null; targetRing.visible = false; }
      else {
        const step = Math.min(maxDelta, dist);
        const ux = dx / dist, uy = dy / dist;
        const beforeX = me.x, beforeY = me.y;
        const res = phys.moveActorStep(me, ux * step, uy * step, MAP_ID, { radius: 7 });
        if (res && res.moved) {
          me.x = res.x; me.y = res.y; if (res.room) me.room = res.room;
          const distMoved = Math.hypot(me.x - beforeX, me.y - beforeY);
          if (distMoved > 0.05) {
            moved = true;
            me.facing = normDeg(Math.atan2(me.y - beforeY, me.x - beforeX) * 180 / Math.PI);
            stallCount = 0;
          } else {
            stallCount++;
            if (stallCount > 24) { walkTarget = null; targetRing.visible = false; }
          }
        } else { stallCount++; if (stallCount > 24) { walkTarget = null; targetRing.visible = false; } }
      }
    }
    // 第一人称下即使站着，也让身体缓慢朝向视线方向（切换第三人称时不至于面朝别处）
    if (mode === 'fps' && !moved) {
      const targetF = facingFromYaw(view.yaw);
      const dF = angDiff(targetF, me.facing);
      if (Math.abs(dF) > 1.2) { me.facing = normDeg(me.facing + dF * Math.min(1, dt * 8)); facingDirtySinceCommit = true; }
    }
    if (walkTarget && targetRing) {
      const w = toWorld(walkTarget.x, walkTarget.y);
      targetRing.position.x = w.x; targetRing.position.z = w.z; targetRing.visible = mode !== 'fps';
    } else if (targetRing) targetRing.visible = false;
    if (moved) movedSinceCommit = true;
    const dirty = movedSinceCommit || facingDirtySinceCommit;
    const idleDone = !f && !r && !walkTarget;
    if (dirty && (now - lastCommitAt > 550 || idleDone)) {
      lastCommitAt = now; movedSinceCommit = false; facingDirtySinceCommit = false;
      try { opts.commit(true); } catch (e) {}
    }
  }
  function dampAngle(cur, target, lambda, dt) {
    let d = target - cur;
    d = ((d + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
    return cur + d * (1 - Math.exp(-lambda * dt));
  }
  function syncSlotTransforms(dt) {
    const actors = actorsNow();
    const meNow = myActorSafe();
    for (const slot of slots.values()) {
      const a = actors.find(x => x.id === slot.actorId);
      if (!a) continue;
      if (!slot.locked) {
        const w = toWorld(a.x, a.y);
        slot.wrapper.position.x = w.x;
        slot.wrapper.position.z = w.z;
        const targetRot = Math.PI / 2 - (Number(a.facing) || 0) * Math.PI / 180;
        slot.wrapper.rotation.y = dampAngle(slot.wrapper.rotation.y, targetRot, 14, dt);
      }
      // 第一人称：隐藏“自己”的 VRM，避免摄像机卡在头部模型里
      slot.wrapper.visible = !(mode === 'fps' && meNow && slot.actorId === meNow.id);
    }
    // 选中环
    const selId = opts.getSelectedId();
    const selSlot = selId ? slots.get(selId) : null;
    if (selectionRing) {
      const visible = !!(selSlot && mode !== 'fps');
      selectionRing.visible = visible;
      if (visible) {
        selectionRing.position.x = selSlot.wrapper.position.x;
        selectionRing.position.z = selSlot.wrapper.position.z;
      }
    }
  }
  function updateCamera(dt) {
    if (!camera) return;
    if (mode === 'fps') {
      applyFpsCamera();
      return;
    }
    if (mode === 'follow') {
      const actors = actorsNow();
      const target = actors.find(a => a.id === opts.getSelectedId()) || myActorSafe() || actors[0];
      let desired;
      if (target) { const w = toWorld(target.x, target.y); desired = new THREE.Vector3(w.x, 1.0, w.z); }
      else desired = new THREE.Vector3(0, 0.8, 0);
      if (orbit.target) orbit.target.lerp(desired, Math.min(1, dt * 10));
      else orbit.target = desired;
      applyOrbit(48);
    } else {
      const home = mapBounds
        ? new THREE.Vector3(mapBounds.center.x, Math.max(0.4, mapBounds.center.y * 0.35), mapBounds.center.z)
        : new THREE.Vector3(0, 0.55, 0);
      if (orbit.target) orbit.target.lerp(home, Math.min(1, dt * 6));
      else orbit.target = home;
      applyOrbit(52);
    }
  }
  let bubbleVec = null;
  function updateBubbles(now) {
    if (!camera) return;
    const w = host.clientWidth || 1, h = host.clientHeight || 1;
    const v = bubbleVec || (bubbleVec = new THREE.Vector3());
    const me = myActorSafe();
    for (const slot of slots.values()) {
      const el = slot.bubbleEl; if (!el) continue;
      const active = now < slot.bubbleUntil && !!slot.bubbleText && !(mode === 'fps' && me && slot.actorId === me.id);
      if (!active) { el.classList.remove('show'); continue; }
      let px = null, py = null;
      try {
        const head = slot.vrm && slot.vrm.humanoid && slot.vrm.humanoid.getRawBoneNode ? slot.vrm.humanoid.getRawBoneNode('head') : null;
        if (head) { head.getWorldPosition(v); v.y += 0.24; }
        else { v.set(slot.wrapper.position.x, (slot.height || 1.6) + 0.22, slot.wrapper.position.z); }
        v.project(camera);
        if (v.z > 1 || v.z < -1) { el.classList.remove('show'); continue; }
        px = (v.x * 0.5 + 0.5) * w;
        py = (-v.y * 0.5 + 0.5) * h;
      } catch (e) { el.classList.remove('show'); continue; }
      px = clamp(px, 70, Math.max(70, w - 70));
      py = clamp(py, 20, h - 12);
      el.style.left = px.toFixed(1) + 'px';
      el.style.top = py.toFixed(1) + 'px';
      el.classList.add('show');
    }
  }
  let lastStatusAt = 0;
  function updateStatusBar(now) {
    if (now - lastStatusAt < 500) return;
    lastStatusAt = now;
    const desired = desiredActors();
    const allLabels = desired.map(d => (slots.get(d.id) ? (VRM_MODELS[d.model] ? VRM_MODELS[d.model].label : d.model) : '加载中…'));
    const names = allLabels.length > 3 ? allLabels.slice(0, 3).join(' / ') + ' 等' + allLabels.length + '人' : allLabels.join(' / ');
    const modeLabel = mode === 'fps' ? '第一人称' : (mode === 'follow' ? '跟随' : '全景');
    let text = `已连接 · ${modeLabel} · ${names || '暂无角色'}`;
    if (pairState) text += ` · 双人：${pairState.label}（说「结束」停止）`;
    if (lastModelError && slots.size < desired.length) text = `⚠ ${lastModelError}`;
    if (statusEl.textContent !== text) statusEl.textContent = text;
    if (hintEl) hintEl.dataset.dbg = JSON.stringify(api.getDebug());
  }

  let lastTickAt = 0, lastDrawAt = 0;
  function tick(now) {
    if (!ready) return;
    // 页面/窗口不可见时不要空转；恢复时重新计时避免大 dt 跳帧
    if (document.hidden || !renderer || renderer.domElement.clientWidth === 0 || renderer.domElement.clientHeight === 0) {
      lastFrameT = 0;
      return;
    }
    lastTickAt = now;
    const dt = Math.min(0.05, Math.max(0.001, lastFrameT ? (now - lastFrameT) / 1000 : 0.016));
    lastFrameT = now;
    try {
      debugFrames++;
      updateMovement(dt, now);
      syncSlotTransforms(dt);
      pollMessages();
      updateCamera(dt);
      const firstPerson = mode === 'fps';
      for (const slot of slots.values()) updateSlotAnimations(slot, dt, now, firstPerson && myActorSafe() && slot.actorId === myActorSafe().id);
      updateBubbles(now);
      updateStatusBar(now);
      renderer.render(scene, camera);
    } catch (e) {
      // 单帧出错不拖死整个循环
      if (!api._frameWarned) { api._frameWarned = true; console.error('[house-state-3d] frame error', e); }
    }
  }
  function frame(now) {
    requestAnimationFrame(frame);
    if (document.hidden) return;
    // 触屏/手机 45fps（兼顾流畅和发热）；桌面 60fps
    if (IS_COARSE && now - lastDrawAt < 22) return;
    lastDrawAt = now;
    tick(now);
  }

  let ready = false, lastFrameT = 0, fallbackTimer = 0;

  // ---------- 启动 ----------
  async function boot() {
    booted = true;
    bootFailed = false;
    setLoading(true, '正在连接 3D 资源服务<br><span style="font-size:11px;opacity:.75">' + resBase + '</span>');
    try {
      updateHint();
      await importLibs();
      await loadPairDefs();
      initRenderer();
      orbit.radius = defaultOrbitRadius();
      bindDomOnce();
      for (const btn of toolbar ? toolbar.querySelectorAll('[data-vrm-mode]') : []) btn.disabled = false;
      await loadMap();
      syncModeButtons();
      // 初次加载：等两个 VRM 顺序加载完；一个失败不阻塞另一个
      syncSlots();
      await slotChain;
      const totalDesired = desiredActors().length;
      if (!slots.size && totalDesired > 0) throw new Error('VRM 角色没有加载成功' + (lastModelError ? '：' + lastModelError : '，请检查资源服务里的 models/vrm 文件'));
      const firstSel = opts.getSelectedId();
      if (firstSel && slots.has(firstSel) && mode !== 'orbit') orbit.target.set(slots.get(firstSel).wrapper.position.x || 0, 0.75, slots.get(firstSel).wrapper.position.z || 0);
      ready = true;
      setLoading(false);
      lastFrameT = 0;
      // 立即渲染首帧：部分手机内置浏览器/后台标签页的 rAF 会被挂起，
      // 另开一个低频定时器做兜底，rAF 正常时它什么都不做。
      tick(performance.now());
      requestAnimationFrame(frame);
      if (!fallbackTimer) fallbackTimer = setInterval(() => {
        const now = performance.now();
        if (ready && now - lastTickAt > 180) tick(now);
      }, 120);
      pollMessages();
    } catch (e) {
      console.error('[house-state-3d] boot failed', e);
      const msg = e && e.message ? e.message : String(e);
      showFatal('3D 加载失败：' + msg + '（若提示 Failed to fetch / CORS，请确认 Termux 资源服务已启动，地址填的是 ' + resBase + '）');
    }
  }

  // 工具栏模式按钮初始 disabled，等库加载完可点；避免用户过早操作
  if (toolbar) toolbar.querySelectorAll('[data-vrm-mode], #vrm-fulltoggle').forEach(b => { b.disabled = true; });
  // 全屏按钮其实不需要等 WebGL，提前放开，方便用户看加载过程
  const fb = $('vrm-fulltoggle'); if (fb) { fb.disabled = false; fb.addEventListener('click', toggleFullscreen); }
  updateHint();
  boot();
  return api;
}