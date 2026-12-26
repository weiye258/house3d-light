/* House Physics · 房间几何 + 视线/声音物理引擎 + （）标签规则 + 主动移动
 * 双兼容：浏览器 ESM 动态 import 后挂 globalThis.HousePhysics；Node require 直接可测。
 * v1.3：家具地标同源、门洞锥形可视、可见陈设、家具锚点、模型主动移动意图解析与随机合法落点
 */
(function (root) {
  'use strict';
  // ======================= 多地图 =======================
  // 每张地图 = 一套俯视 2D 平面几何（房间矩形 / 墙 / 门洞 / 家具），
  // 物理（视线/声音/寻路）与副屏 SVG 共用同一份数据；切地图只换数据不换引擎。
  const HOUSE_MAP = {
    id: 'house',
    name: '农家小屋（默认）',
    desc: '七间房的老式平面：客厅 / 卧室 / 厨房 / 阳台 / 厕所 / 浴室 / 走廊',
    rooms: ['客厅', '卧室', '厨房', '阳台', '厕所', '浴室', '走廊'],
    roomRects: [
      ['客厅', 30, 30, 500, 330], ['厨房', 500, 30, 760, 250], ['阳台', 760, 30, 970, 590],
      ['厕所', 500, 250, 630, 420], ['浴室', 630, 250, 760, 420],
      ['卧室', 30, 330, 500, 590], ['走廊', 500, 420, 760, 590],
    ],
    walls: [
      {x1:30,y1:30,x2:970,y2:30,kind:'solid'}, {x1:970,y1:30,x2:970,y2:590,kind:'solid'},
      {x1:970,y1:590,x2:30,y2:590,kind:'solid'}, {x1:30,y1:590,x2:30,y2:30,kind:'solid'},
      {x1:500,y1:30,x2:500,y2:140,kind:'solid'}, {x1:500,y1:140,x2:500,y2:210,kind:'door'},
      {x1:500,y1:210,x2:500,y2:250,kind:'solid'}, {x1:500,y1:250,x2:500,y2:330,kind:'frosted'},
      {x1:500,y1:330,x2:500,y2:460,kind:'solid'}, {x1:500,y1:460,x2:500,y2:530,kind:'door'},
      {x1:500,y1:530,x2:500,y2:590,kind:'solid'},
      {x1:760,y1:30,x2:760,y2:100,kind:'frosted'}, {x1:760,y1:100,x2:760,y2:190,kind:'door'},
      {x1:760,y1:190,x2:760,y2:250,kind:'frosted'}, {x1:760,y1:250,x2:760,y2:420,kind:'solid'},
      {x1:760,y1:420,x2:760,y2:590,kind:'solid'},
      {x1:500,y1:250,x2:560,y2:250,kind:'solid'}, {x1:560,y1:250,x2:615,y2:250,kind:'door'},
      {x1:615,y1:250,x2:760,y2:250,kind:'solid'},
      {x1:630,y1:250,x2:630,y2:290,kind:'solid'}, {x1:630,y1:290,x2:630,y2:340,kind:'door'},
      {x1:630,y1:340,x2:630,y2:420,kind:'solid'},
      {x1:30,y1:330,x2:200,y2:330,kind:'solid'}, {x1:200,y1:330,x2:270,y2:330,kind:'door'},
      {x1:270,y1:330,x2:500,y2:330,kind:'solid'},
      {x1:500,y1:420,x2:660,y2:420,kind:'solid'}, {x1:660,y1:420,x2:720,y2:420,kind:'door'},
      {x1:720,y1:420,x2:760,y2:420,kind:'solid'},
    ],
    furniture: [
      { name:'沙发',   room:'客厅', x1:90,  y1:80,  x2:240, y2:135 },
      { name:'茶几',   room:'客厅', x1:160, y1:190, x2:260, y2:235 },
      { name:'电视柜', room:'客厅', x1:60,  y1:260, x2:170, y2:295 },
      { name:'床',     room:'卧室', x1:80,  y1:390, x2:230, y2:510 },
      { name:'书桌',   room:'卧室', x1:320, y1:380, x2:440, y2:435 },
      { name:'料理台', room:'厨房', x1:540, y1:60,  x2:720, y2:102 },
      { name:'餐桌',   room:'厨房', x1:560, y1:160, x2:670, y2:220 },
      { name:'浴缸',   room:'浴室', x1:650, y1:290, x2:740, y2:400 },
      { name:'洗手台', room:'厕所', x1:510, y1:280, x2:580, y2:325 },
      { name:'洗衣机', room:'阳台', x1:790, y1:490, x2:870, y2:560 },
      { name:'阳台椅', room:'阳台', x1:830, y1:110, x2:910, y2:160 },
    ],
    floor: '#faf7f1',
    roomTint: null,
  };

  // 理想公寓 1LDK：从 D:\ai\理想公寓\manifest.json（NTR Master 原始 3D 场景，485 个子网格实例）提取
  // 世界坐标等比 78px/m 映射（未拉伸）：x_world→x，z_world→y；原始范围 x[-3.92,3.92] z[-5.11,5.10]
  // 布局：左上厕所/入户口玄关+走廊/右侧独立厨房/左中洗面所+浴室/左下卧室/右下客厅+阳台
  const APARTMENT_MAP = {
    id: 'apartment',
    name: '理想公寓 1LDK',
    rich: true,
    desc: '按 NTR Master 原始 3D 场景（7.84m×10.22m）等比提取的 2.5D 户型：玄关 / 走廊 / 厕所 / 洗面所 / 浴室 / 卧室 / 客厅 / 厨房 / 阳台',
    rooms: ['客厅', '厨房', '玄关', '走廊', '卧室', '浴室', '厕所', '洗面所', '阳台'],
    bounds: [194.3, -88.6, 805.8, 707.8],
    roomRects: [
      ['玄关', 353.4, -88.6, 509.4, 29.2],
      ['走廊', 353.4, 29.2, 509.4, 154.8],
      ['厕所', 237.9, -13.7, 353.4, 154.8],
      ['浴室', 237.9, 233.6, 438.4, 372.4],
      ['客厅', 492.2, 173.5, 803.4, 576],
      ['洗面所', 237.9, 154.8, 509.4, 233.6],
      ['洗面所', 438.4, 233.6, 509.4, 372.4],
      ['卧室', 237.9, 372.4, 492.2, 701.6],
      ['厨房', 509.4, -21.5, 803.4, 167.3],
      ['阳台', 537.5, 576, 803.4, 678.9],
    ],
    walls: [
      // 入户口外墙（顶边留入户门）
      { x1:353.4, y1:-88.6, x2:411.9, y2:-88.6, kind:'solid' },
      { x1:411.9, y1:-88.6, x2:484.4, y2:-88.6, kind:'door' },
      { x1:484.4, y1:-88.6, x2:509.4, y2:-88.6, kind:'solid' },
      // 厨房后墙（内侧）+ 右侧外墙
      { x1:509.4, y1:-21.5, x2:803.4, y2:-21.5, kind:'solid' },
      { x1:803.4, y1:-21.5, x2:803.4, y2:576, kind:'solid' },
      { x1:803.4, y1:576, x2:803.4, y2:678.9, kind:'low' },
      // 阳台栏板
      { x1:537.5, y1:678.9, x2:803.4, y2:678.9, kind:'low' },
      { x1:537.5, y1:576, x2:537.5, y2:678.9, kind:'low' },
      // 客厅→阳台：实墙 + 玻璃移门 + 大窗
      { x1:492.2, y1:576, x2:624, y2:576, kind:'solid' },
      { x1:624, y1:576, x2:710.6, y2:576, kind:'door' },
      { x1:710.6, y1:576, x2:793.3, y2:576, kind:'frosted' },
      { x1:793.3, y1:576, x2:803.4, y2:576, kind:'solid' },
      // 卧室左外墙 + 南侧窗墙
      { x1:237.9, y1:-88.6, x2:237.9, y2:372.4, kind:'solid' },
      { x1:237.9, y1:701.6, x2:298.8, y2:701.6, kind:'solid' },
      { x1:298.8, y1:701.6, x2:365.9, y2:701.6, kind:'frosted' },
      { x1:365.9, y1:701.6, x2:492.2, y2:701.6, kind:'solid' },
      // 卧室隔墙（向客厅的推拉门）
      { x1:492.2, y1:372.4, x2:492.2, y2:520.6, kind:'solid' },
      { x1:492.2, y1:520.6, x2:492.2, y2:600.9, kind:'door' },
      { x1:492.2, y1:600.9, x2:492.2, y2:701.6, kind:'solid' },
      // 卧室北墙 / 浴室南墙
      { x1:237.9, y1:372.4, x2:509.4, y2:372.4, kind:'solid' },
      // 厕所北墙 + 厕所/走廊→洗面所隔墙（滑门开口）
      { x1:237.9, y1:-13.7, x2:353.4, y2:-13.7, kind:'solid' },
      { x1:237.9, y1:154.8, x2:362.7, y2:154.8, kind:'solid' },
      { x1:362.7, y1:154.8, x2:441.5, y2:154.8, kind:'door' },
      { x1:441.5, y1:154.8, x2:509.4, y2:154.8, kind:'solid' },
      // 走廊 | 厕所隔墙（厕所门）
      { x1:353.4, y1:-88.6, x2:353.4, y2:29.2, kind:'solid' },
      { x1:353.4, y1:29.2, x2:353.4, y2:97.1, kind:'door' },
      { x1:353.4, y1:97.1, x2:353.4, y2:154.8, kind:'solid' },
      // 浴室北墙（玻璃门）+ 浴室右墙
      { x1:237.9, y1:233.6, x2:364.3, y2:233.6, kind:'solid' },
      { x1:364.3, y1:233.6, x2:432.1, y2:233.6, kind:'door' },
      { x1:432.1, y1:233.6, x2:438.4, y2:233.6, kind:'solid' },
      { x1:438.4, y1:233.6, x2:438.4, y2:372.4, kind:'solid' },
      // 厨房 | 客厅：原始 Wall 19 其实是开放式餐厨隔断（wood frame 19 是吧台开口）
      // 左段 x0.16..1.78 是敞开的通口；中段 x1.78..3.37 是 0.89m 半墙+吧台；右段 x3.37..3.89 是实墙柱
      { x1:512.5, y1:167.3, x2:638.9, y2:167.3, kind:'open' },
      { x1:638.9, y1:167.3, x2:762.9, y2:167.3, kind:'low' },
      { x1:762.9, y1:167.3, x2:803.4, y2:167.3, kind:'solid' },
      // 玄关/走廊 | 厨房/客厅隔墙（厨房门、客厅推拉门）
      { x1:509.4, y1:-88.6, x2:509.4, y2:-12.9, kind:'solid' },
      { x1:509.4, y1:-12.9, x2:509.4, y2:67.4, kind:'door' },
      { x1:509.4, y1:67.4, x2:509.4, y2:239.8, kind:'solid' },
      { x1:509.4, y1:239.8, x2:509.4, y2:356.8, kind:'door' },
      { x1:509.4, y1:356.8, x2:509.4, y2:372.4, kind:'solid' },
    ],
    blocks: [
      { x1:237.9, y1:-88.6, x2:353.4, y2:-13.7 },
      { x1:509.4, y1:-88.6, x2:803.4, y2:-21.5 },
      { x1:492.2, y1:576, x2:537.5, y2:701.6 },
    ],
    roomLabels: [
      { name:'玄关', x:437.6, y:-48.8 }, { name:'走廊', x:429.8, y:91.6 },
      { name:'厕所', x:297.2, y:111.1 }, { name:'洗面所', x:379.1, y:196.9 },
      { name:'浴室', x:389.3, y:298.3 }, { name:'卧室', x:410.3, y:407.5 },
      { name:'客厅', x:589.7, y:352.9 }, { name:'厨房', x:597.5, y:60.4 },
      { name:'阳台', x:671.6, y:629.8 },
    ],
    furniture: [
      { name:'床', room:'卧室', kind:'bed', x1:241.1, y1:377.1, x2:351, y2:608.7, h:13, hM:0.74 },
      { name:'衣柜', room:'卧室', kind:'wardrobe', x1:194.3, y1:374.7, x2:236.4, y2:701.6, h:36, hM:2.27, occludes:true },
      { name:'单人沙发', room:'卧室', kind:'sofa', x1:414.2, y1:628.2, x2:478.9, y2:694.5, h:12, hM:0.47 },
      { name:'矮柜', room:'卧室', kind:'shelf', x1:260.6, y1:682.1, x2:399.4, y2:700.8, h:11, hM:0.65 },
      { name:'马桶', room:'厕所', kind:'toilet', x1:291, y1:1.1, x2:333.9, y2:69, h:14, hM:0.88 },
      { name:'鞋柜', room:'玄关', kind:'shelf', x1:360.4, y1:-66, x2:395.5, y2:-2, h:32, hM:2.34, occludes:true },
      { name:'洗衣机', room:'洗面所', kind:'washer', x1:248.8, y1:168.8, x2:305.8, y2:225.8, h:17, hM:0.96 },
      { name:'洗面台', room:'洗面所', kind:'vanity', x1:444.6, y1:163.4, x2:500.8, y2:230.4, h:15, hM:0.97 },
      { name:'浴缸', room:'浴室', kind:'tub', x1:260.6, y1:234.3, x2:342.4, y2:365.4, h:11, hM:0.60 },
      { name:'料理台', room:'厨房', kind:'counter', x1:656.8, y1:106.4, x2:801.9, y2:160.2, h:16, hM:0.94 },
      { name:'冰箱', room:'厨房', kind:'fridge', x1:737.9, y1:-21.5, x2:799.5, y2:24.5, h:30, hM:1.75, occludes:true },
      { name:'吧台', room:'客厅', kind:'table', x1:634.2, y1:156.3, x2:761.3, y2:187.5, h:16, hM:0.97 },
      { name:'电脑桌', room:'客厅', kind:'desk', x1:745.7, y1:198.5, x2:799.5, y2:319.4, h:13, hM:0.70 },
      { name:'显示器', room:'客厅', kind:'screen', x1:788.6, y1:212.5, x2:798, y2:302.2, h:20, hM:1.34, label:false },
      { name:'电脑椅', room:'客厅', kind:'chair', x1:705.9, y1:242.1, x2:761.3, y2:286.6, h:18, hM:1.14 },
      { name:'沙发', room:'客厅', kind:'sofa', x1:720.8, y1:394.2, x2:797.2, y2:551.8, h:15, hM:0.89 },
      { name:'茶几', room:'客厅', kind:'table', x1:630.3, y1:424.7, x2:675.5, y2:516.7, h:8, hM:0.40 },
    ],
    floor: '#e7dfd0',
    layoutRev: 2,
    roomTint: {
      '客厅': '#ead9bd', '厨房': '#e2e5dd', '玄关': '#e5e0d6', '走廊': '#e7d6ba',
      '卧室': '#ecdcbf', '浴室': '#d6e5e8', '厕所': '#dbe6e8', '洗面所': '#dfe5e1', '阳台': '#d1cfc8',
    },
  };
  function withDoors(m) {
    m.doors = m.walls.filter(w => w.kind === 'door').map(w => ({
      x1:w.x1, y1:w.y1, x2:w.x2, y2:w.y2,
      x:(w.x1+w.x2)/2, y:(w.y1+w.y2)/2,
      vertical: Math.abs(w.x2-w.x1) < Math.abs(w.y2-w.y1),
    }));
    return m;
  }
  withDoors(HOUSE_MAP);
  withDoors(APARTMENT_MAP);
  // 理想公寓 3D（原版场景）：与 2.5D 公寓共用同一套房间/墙体/家具几何，供剧本选择 3D 场景地图
  const APARTMENT3D_MAP = Object.assign({}, APARTMENT_MAP, {
    id: 'apartment3d',
    geomId: 'apartment',
    name: '理想公寓 3D（原版场景）',
    desc: '与 2.5D 理想公寓共用同一套户型/房间/家具数据；在房屋剧本里用本地的原版 3D 场景（Three.js + scene.glb）显示与第一人称预览。',
    view3d: true,
  });
  const MAPS = { house: HOUSE_MAP, apartment: APARTMENT_MAP, apartment3d: APARTMENT3D_MAP };
  const MAP_LIST = Object.keys(MAPS).map(k => ({ id: MAPS[k].id, name: MAPS[k].name, desc: MAPS[k].desc, rooms: MAPS[k].rooms.slice(), view3d: !!MAPS[k].view3d }));
  const DEFAULT_MAP = 'house';
  function getMap(mapId) {
    const raw = String(mapId || DEFAULT_MAP);
    return MAPS[raw] || MAPS[DEFAULT_MAP];
  }
  function mapOf(cfg) {
    if (typeof cfg === 'string') return getMap(cfg);
    return getMap(cfg && cfg.mapId);
  }
  // 地图边界（不同地图可用自己的坐标系，不再假设都是 30..970 × 30..590）
  function mapBounds(mp) {
    if (mp && Array.isArray(mp.bounds) && mp.bounds.length === 4) return mp.bounds.map(Number);
    const rs = (mp && mp.roomRects) || ROOM_RECTS;
    if (Array.isArray(rs) && rs.length) {
      let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
      for (const r of rs) {
        x1 = Math.min(x1, r[1]); y1 = Math.min(y1, r[2]);
        x2 = Math.max(x2, r[3]); y2 = Math.max(y2, r[4]);
      }
      return [x1, y1, x2, y2];
    }
    return [30, 30, 970, 590];
  }

  // 兼容旧引用：模块级常量默认等于 house 地图
  const ROOMS = HOUSE_MAP.rooms;
  const ROOM_RECTS = HOUSE_MAP.roomRects;
  const WALLS = HOUSE_MAP.walls;
  const FURNITURE = HOUSE_MAP.furniture;
  const DOORS = HOUSE_MAP.doors;

  const DEFAULT_CFG = {
    distanceLoss: 0.11,
    clearThreshold: 44,
    muffledThreshold: 22,
    hearFloor: -16,       // 低于此信号强度才彻底听不见；介于 hearFloor 与 muffledThreshold 之间 = 断续残字
    sightRange: 340,
    fov: 68,              // 感知视锥半角（度）：用于视线/遮挡判定，与下方第一人称镜头视野分开
    fpvFov: 88,           // 第一人称预览镜头水平视野（度）：只影响画面宽窄，不改感知判定
    eyeHeight: 1.5,       // 视线高度（米）：从眼睛水平看出去，高于此值的墙/家具挡视线，低于的可越过
    doorPeerRange: 140,   // 靠近门洞多少 px 内可借门洞窥视
    doorDepth: 120,       // 门洞另一侧可见深度
    anchorRadius: 90,     // 家具锚点生效距离
    walkSpeed: 110,       // 我的小人行走速度（px/s；理想公寓约 78px = 1m）
    turnSpeed: 240,       // 我的小人转身速度（°/s；行走转向平滑过渡）
  };

  // 核心三档：大声 / 正常 / 小声；另有定向悄悄话、耳语、喊
  // （）里的每个词对应一条规则，设置面板可增删改，改完模型协议自动同步
  const DEFAULT_RULES = [
    { word:'大声', enabled:true, volume:90, radius:750, solid:24, frosted:14, door:0, targetOnly:false, note:'声音很大，隔墙或跨房间也能听见断续内容，近处可听清' },
    { word:'正常', enabled:true, volume:60, radius:360, solid:42, frosted:22, door:4, targetOnly:false, note:'默认音量，不写标签即按此处理；同屋与门洞旁听清，隔墙只剩断续残字' },
    { word:'小声', enabled:true, volume:58, radius:190, solid:70, frosted:46, door:16, targetOnly:false, note:'压低声音，贴近能听清，稍远或隔磨砂玻璃就只听见零星断字' },
    { word:'悄悄话', enabled:true, volume:54, radius:110, solid:99, frosted:99, door:45, targetOnly:true, note:'只对（角色名）点名对象低声说，其他人完全听不到内容' },
    { word:'耳语', enabled:true, volume:26, radius:70, solid:99, frosted:99, door:60, targetOnly:true, note:'贴耳轻声，仅点名对象可闻' },
    { word:'喊', enabled:true, volume:98, radius:950, solid:16, frosted:10, door:0, targetOnly:false, note:'远距离可闻，穿透力最强' },
  ];

  function segCross(a, b, c, d) {
    const den = (b.x-a.x)*(d.y-c.y) - (b.y-a.y)*(d.x-c.x);
    if (Math.abs(den) < 1e-9) return null;
    const t = ((c.x-a.x)*(d.y-c.y) - (c.y-a.y)*(d.x-c.x)) / den;
    const u = ((c.x-a.x)*(b.y-a.y) - (c.y-a.y)*(b.x-a.x)) / den;
    return (t >= 0 && t <= 1 && u >= 0 && u <= 1) ? t : null;
  }
  function roomAt(x, y, rects) {
    const rs = rects || ROOM_RECTS;
    let best = '', bestD = Infinity;
    for (const [name, x1, y1, x2, y2] of rs) {
      if (x >= x1 && x <= x2 && y >= y1 && y <= y2) return name;
      const dx = x < x1 ? x1 - x : (x > x2 ? x - x2 : 0);
      const dy = y < y2 ? (y < y1 ? y1 - y : 0) : y - y2;
      const d = Math.hypot(dx, dy);
      if (d < bestD) { bestD = d; best = name; }
    }
    return best || '客厅';
  }
  // 线段穿过轴对齐矩形（slab 法），返回进入参数 t∈[0,1]，不穿过返回 null
  function segRectHit(a, b, r, pad) {
    const p = pad || 0;
    const x1 = r.x1 - p, x2 = r.x2 + p, y1 = r.y1 - p, y2 = r.y2 + p;
    let t0 = 0, t1 = 1;
    const dx = b.x - a.x, dy = b.y - a.y;
    if (Math.abs(dx) < 1e-9) { if (a.x < x1 || a.x > x2) return null; }
    else {
      let ta = (x1 - a.x) / dx, tb = (x2 - a.x) / dx;
      if (ta > tb) { const s = ta; ta = tb; tb = s; }
      t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
      if (t0 > t1) return null;
    }
    if (Math.abs(dy) < 1e-9) { if (a.y < y1 || a.y > y2) return null; }
    else {
      let ta = (y1 - a.y) / dy, tb = (y2 - a.y) / dy;
      if (ta > tb) { const s = ta; ta = tb; tb = s; }
      t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
      if (t0 > t1) return null;
    }
    if (t1 < 0 || t0 > 1) return null;
    return Math.max(0, t0);
  }
  // 墙体高度（米）：实墙 2.4m、磨砂玻璃 2.2m、餐厨吧台矮墙 0.9m、门洞/开放通口为 0
  function wallHeightM(w) {
    if (w && w.hM != null) return Number(w.hM);
    if (!w) return 0;
    if (w.kind === 'solid') return 2.4;
    if (w.kind === 'frosted') return 2.2;
    if (w.kind === 'low') return 0.9;
    return 0;
  }
  function wallBlocksSight(w, eyeH) {
    if (!w || w.kind === 'door' || w.kind === 'open') return false;
    const h = eyeH == null ? DEFAULT_CFG.eyeHeight : Number(eyeH);
    return wallHeightM(w) >= h;
  }
  function furnHeightM(f) {
    if (f && f.hM != null) return Number(f.hM);
    return (f && f.occludes) ? 2.0 : 0;
  }
  // 视线遮挡物：真实高度 ≥ 眼高的家具（默认眼高 1.5m 时是衣柜 2.27m / 鞋柜 2.34m / 冰箱 1.75m）
  function sightOccluders(mp, eyeH) {
    const h = eyeH == null ? DEFAULT_CFG.eyeHeight : Number(eyeH);
    return ((mp && mp.furniture) || []).filter(f => furnHeightM(f) >= h);
  }
  function segBlockedByObject(a, b, furn) {
    for (const f of furn || []) {
      const r = { x1:f.x1 + 2, y1:f.y1 + 2, x2:f.x2 - 2, y2:f.y2 - 2 };
      if (r.x2 <= r.x1 || r.y2 <= r.y1) continue;
      const t = segRectHit(a, b, r, 0);
      if (t !== null && t > 0.015 && t < 0.985) return f.name || true;
    }
    return null;
  }
  function castRay(ox, oy, angle, maxDist, walls, furn, eyeH) {
    const ws = walls || WALLS;
    const dx = Math.cos(angle), dy = Math.sin(angle);
    const end = { x:ox + dx*maxDist, y:oy + dy*maxDist };
    let best = { d:maxDist, kind:'none' };
    for (const w of ws) {
      if (!wallBlocksSight(w, eyeH)) continue;
      const t = segCross({x:ox,y:oy}, end, {x:w.x1,y:w.y1}, {x:w.x2,y:w.y2});
      if (t !== null && t*maxDist < best.d) best = { d:t*maxDist, kind:w.kind };
    }
    for (const f of (furn || [])) {
      if (furnHeightM(f) < (eyeH == null ? DEFAULT_CFG.eyeHeight : Number(eyeH))) continue;
      const t = segRectHit({x:ox,y:oy}, end, f, 0);
      if (t !== null && t > 0.004 && t*maxDist < best.d) best = { d:t*maxDist, kind:'object' };
    }
    return best;
  }
  function angDiff(a, b) {
    return Math.abs(((a - b + Math.PI*3) % (Math.PI*2)) - Math.PI);
  }
  function segClearSolid(a, b, ws, eyeH) {
    for (const w of ws) {
      if (!wallBlocksSight(w, eyeH)) continue;
      if (segCross(a, b, {x:w.x1,y:w.y1}, {x:w.x2,y:w.y2}) !== null) return false;
    }
    return true;
  }
  // 门洞锥形补判：站近门洞且朝向对准，可瞥见另一侧靠门口的人，但看不穿房间深处
  function doorGlance(from, to, c, ws, mp) {
    const fa = (from.facing || 0) * Math.PI / 180;
    const furn = mp ? sightOccluders(mp, c.eyeHeight) : [];
    for (const w of ws) {
      if (w.kind !== 'door') continue;
      const D = { x:(w.x1+w.x2)/2, y:(w.y1+w.y2)/2 };
      if (Math.hypot(D.x-from.x, D.y-from.y) > c.doorPeerRange) continue;
      if (angDiff(Math.atan2(D.y-from.y, D.x-from.x), fa) > c.fov * Math.PI / 180) continue;
      if (!segClearSolid(from, D, ws, c.eyeHeight)) continue;
      if (furn.length && segBlockedByObject(from, D, furn)) continue;
      if (Math.hypot(to.x-D.x, to.y-D.y) > c.doorDepth) continue;
      if (!segClearSolid(D, to, ws, c.eyeHeight)) continue;
      if (furn.length && segBlockedByObject(D, to, furn)) continue;
      let frosted = false;
      for (const gw of ws) {
        if (gw.kind === 'frosted' && segCross(D, to, {x:gw.x1,y:gw.y1}, {x:gw.x2,y:gw.y2}) !== null) frosted = true;
      }
      return { level: frosted ? 'silhouette' : 'clear', via: 'door', door: D };
    }
    return null;
  }
  function sightDetail(from, to, cfg, walls) {
    const c = Object.assign({}, DEFAULT_CFG, cfg || {});
    const mp = mapOf(c);
    const ws = walls || mp.walls;
    const dist = Math.hypot(to.x-from.x, to.y-from.y);
    const base = { level:'none', dist:Math.round(dist), via:'range' };
    if (dist > c.sightRange) return base;
    const ang = Math.atan2(to.y-from.y, to.x-from.x);
    const fa = (from.facing || 0) * Math.PI / 180;
    if (angDiff(ang, fa) > c.fov * Math.PI / 180) { base.via = 'fov'; return base; }
    let frosted = false, solid = false;
    for (const w of ws) {
      if (!wallBlocksSight(w, c.eyeHeight)) continue;
      const t = segCross(from, to, {x:w.x1,y:w.y1}, {x:w.x2,y:w.y2});
      if (t === null) continue;
      if (w.kind === 'solid') solid = true;
      else frosted = true;
    }
    if (solid) {
      const glance = doorGlance(from, to, c, ws, mp);
      if (glance) { glance.dist = Math.round(dist); return glance; }
      base.via = 'solid';
      return base;
    }
    // 高于眼高的家具遮挡（默认眼高 1.5m：冰箱/衣柜/鞋柜挡；吧台、沙发、床、显示器等低于眼高不挡）
    const obj = segBlockedByObject(from, to, sightOccluders(mp, c.eyeHeight));
    if (obj) { base.via = 'object'; return base; }
    return { level: frosted ? 'silhouette' : 'clear', dist:Math.round(dist), via: frosted ? 'frosted' : 'direct' };
  }
  function sightLevel(from, to, cfg, walls) {
    return sightDetail(from, to, cfg, walls).level;
  }
  function nearestFurniture(actor, cfg) {
    const c = Object.assign({}, DEFAULT_CFG, cfg || {});
    const mp = mapOf(c);
    const rm = roomAt(actor.x, actor.y, mp.roomRects);
    let best = null, bd = c.anchorRadius;
    for (const f of mp.furniture) {
      if (f.room !== rm) continue;
      const d = Math.hypot((f.x1+f.x2)/2-actor.x, (f.y1+f.y2)/2-actor.y);
      if (d < bd) { bd = d; best = f.name; }
    }
    return best;
  }
  // 按当前位置与朝向列出实际可见陈设；隔玻璃不列具体物件
  function visibleFurniture(actor, cfg, walls) {
    const c = Object.assign({}, DEFAULT_CFG, cfg || {});
    const mp = mapOf(c);
    const ws = walls || mp.walls;
    const myRoom = roomAt(actor.x, actor.y, mp.roomRects);
    const fa = (actor.facing || 0) * Math.PI / 180;
    const parts = [];
    const furn = mp.furniture;
    const rects = mp.roomRects;
    const own = furn.filter(f => f.room === myRoom)
      .map(f => ({ name:f.name, d:Math.hypot((f.x1+f.x2)/2-actor.x, (f.y1+f.y2)/2-actor.y) }))
      .filter(f => f.d <= c.sightRange)
      .sort((a,b) => a.d-b.d).slice(0, 4).map(f => f.name);
    if (own.length) parts.push(`${myRoom}(${own.join('、')})`);

    const seen = new Set();
    for (const w of ws) {
      if (w.kind !== 'door') continue;
      const D = { x:(w.x1+w.x2)/2, y:(w.y1+w.y2)/2 };
      if (Math.hypot(D.x-actor.x, D.y-actor.y) > c.doorPeerRange) continue;
      if (angDiff(Math.atan2(D.y-actor.y, D.x-actor.x), fa) > c.fov * Math.PI / 180) continue;
      if (!segClearSolid(actor, D, ws)) continue;
      for (const [name, x1, y1, x2, y2] of rects) {
        if (name === myRoom || seen.has(name)) continue;
        if (D.x >= x1-18 && D.x <= x2+18 && D.y >= y1-18 && D.y <= y2+18) {
          seen.add(name);
          const near = furn.filter(f => f.room === name)
            .map(f => ({ name:f.name, d:Math.hypot((f.x1+f.x2)/2-D.x, (f.y1+f.y2)/2-D.y) }))
            .sort((a,b) => a.d-b.d).slice(0, 1).map(f => f.name);
          parts.push(`经门洞可见${name}(${near.length ? near.join('、') : '门口'})一角`);
        }
      }
    }
    return parts;
  }
  function visualFor(actor, actors, cfg, walls) {
    const c = Object.assign({}, DEFAULT_CFG, cfg || {});
    const mp = mapOf(c);
    const sight = (actors || []).filter(b => b.id !== actor.id).map(b => {
      const d = sightDetail(actor, b, c, walls || mp.walls);
      return {
        name: b.name, room: roomAt(b.x, b.y, mp.roomRects), level: d.level, via: d.via,
        anchor: d.level === 'clear' ? nearestFurniture(b, c) : null,
      };
    });
    return { sight, furniture: visibleFurniture(actor, c, walls || mp.walls) };
  }

  // 去掉正文里的 （）标签，不让标签或定向人名泄露到听见的内容里
  function stripTags(text) {
    return String(text || '').replace(/[（(][^（）()]{1,30}[）)]/g, '').trim();
  }

  // 从消息文本解析 （）标签 -> 生效的声学参数 + 定向目标
  function parseTags(text, rules, actorNames) {
    const rs = Array.isArray(rules) && rules.length ? rules : DEFAULT_RULES;
    const names = Array.isArray(actorNames) ? actorNames : [];
    const matched = [];
    const targetNames = [];
    const unknownTags = [];
    const re = /[（(]([^（）()]{1,30})[）)]/g;
    let m;
    while ((m = re.exec(String(text || ''))) !== null) {
      const tag = m[1].trim();
      if (!tag) continue;
      const rule = rs.find(r => r.enabled !== false && r.word === tag);
      if (rule) { matched.push(rule); continue; }
      if (names.includes(tag)) { targetNames.push(tag); continue; }
      unknownTags.push(tag);
    }
    // 兼容「普通说话」等旧别名
    const base = rs.find(r => r.word === '正常') || rs.find(r => r.word === '普通说话') || DEFAULT_RULES[1];
    const eff = {
        volume: Number(base.volume), radius: Number(base.radius), solid: Number(base.solid),
        frosted: Number(base.frosted), door: Number(base.door), targetOnly: false, label: base.word,
    };
    if (matched.length) {
      eff.volume = Math.min(...matched.map(r => Number(r.volume ?? 60)));
      eff.radius = Math.min(...matched.map(r => Number(r.radius ?? 360)));
      eff.solid = Math.max(...matched.map(r => Number(r.solid ?? 42)));
      eff.frosted = Math.max(...matched.map(r => Number(r.frosted ?? 22)));
      eff.door = Math.max(...matched.map(r => Number(r.door ?? 4)));
      eff.targetOnly = matched.some(r => !!r.targetOnly);
      eff.label = matched.map(r => r.word).join('+');
    }
    return { effective: eff, rulesApplied: matched.map(r => r.word), targetNames, unknownTags };
  }

  // 详细声学计算：信号强度 score、穿墙明细、保留字比例 keep、听感等级 level
  function hearDetail(from, to, event, cfg, walls) {
    const c = Object.assign({}, DEFAULT_CFG, cfg || {});
    const mp = mapOf(c);
    const ws = walls || mp.walls;
    const e = event || { volume:60, radius:360, solid:42, frosted:22, door:4, targetOnly:false };
    const dist = Math.hypot(to.x-from.x, to.y-from.y);
    const base = { dist: Math.round(dist), wallLoss: 0, barriers: [], score: 0, keep: 0, level: 'none' };
    const targeted = !!(e.targetOnly && Array.isArray(e.targetNames) && e.targetNames.length && e.targetNames.includes(to.name));
    // 定向规则（悄悄话/耳语）：非点名对象完全听不到；点名对象不受半径截断，完整听见内容
    if (e.targetOnly && !targeted) return base;
    if (targeted) {
        base.score = Math.round(e.volume);
        base.level = 'clear';
        base.keep = 1;
        return base;
    }
    if (dist > e.radius) return base;
    let loss = dist * c.distanceLoss;
    for (const w of ws) {
      const t = segCross(from, to, {x:w.x1,y:w.y1}, {x:w.x2,y:w.y2});
      if (t === null) continue;
      // 敞开的餐厨通口与 0.9m 吧台矮墙不衰减声音
      if (w.kind === 'open' || w.kind === 'low') continue;
      const add = w.kind === 'solid' ? e.solid : w.kind === 'frosted' ? e.frosted : e.door;
      loss += add;
      if (w.kind === 'solid' || w.kind === 'frosted') base.barriers.push(w.kind === 'solid' ? '实墙' : '磨砂玻璃');
    }
    const score = e.volume - loss;
    const floor = c.hearFloor !== undefined ? c.hearFloor : DEFAULT_CFG.hearFloor;
    base.wallLoss = Math.round(loss - dist * c.distanceLoss);
    base.score = Math.round(score);
    if (score >= c.clearThreshold) { base.level = 'clear'; base.keep = 1; }
    else if (score >= c.muffledThreshold) {
      base.level = 'muffled';
      base.keep = 0.35 + 0.4 * (score - c.muffledThreshold) / Math.max(1, c.clearThreshold - c.muffledThreshold);
    } else if (score >= floor) {
      base.level = 'fragment';
      base.keep = 0.1 + 0.32 * (score - floor) / Math.max(1, c.muffledThreshold - floor);
    }
    return base;
  }
  function hearLevel(from, to, event, cfg, walls) {
    return hearDetail(from, to, event, cfg, walls).level;
  }

  // 确定性伪随机：同一句话对同一个听者漏字结果稳定，不同听者各不相同
  function hash32(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  function rng32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const PUNCT = /[，。！？、；：,.!?;:\s…"'“”‘’（）()]/;
  function fragmentText(text, keep, seedText) {
    const clean = stripTags(text);
    if (!clean) return '';
    if (keep >= 0.999) return clean;
    const rnd = rng32(hash32(String(seedText || '') + '|' + clean));
    const k = Math.max(0.05, Math.min(1, Number(keep) || 0));
    let out = '', lost = 0;
    for (let i = 0; i < clean.length; i++) {
      const ch = clean[i];
      if (PUNCT.test(ch)) {
        if (lost >= 2 && out) out += '…';
        lost = 0;
        if (!/[，。！？.!?]$/.test(out)) out += ch;
        continue;
      }
      if (rnd() < k) {
        if (lost >= 2 && out) out += '…';
        lost = 0;
        out += ch;
      } else lost++;
    }
    if (lost >= 2 && out) out += '…';
    // 短句在 keep<1 时可能随机全保留，强制漏掉中间一字，避免「发闷漏字」却显示完整原句
    if (out.replace(/…/g, '') === clean && clean.length > 1) {
      const mid = Math.floor(clean.length / 2);
      out = clean.slice(0, mid) + '…' + clean.slice(mid + 1);
    }
    return out.trim() || '（几个模糊的音节）';
  }

  // 只算「某一个人」能看到/听到什么，避免全知
  function perceptionFor(actor, actors, event, cfg, walls) {
    const mp = mapOf(cfg);
    const sight = [], hear = [];
    const text = event && event.text ? event.text : '';
    for (const b of actors) {
      if (b.id === actor.id) continue;
      const rm = roomAt(b.x, b.y, mp.roomRects);
      sight.push({ name: b.name, room: rm, level: sightLevel(actor, b, cfg, walls || mp.walls) });
      const d = hearDetail(b, actor, event, cfg, walls || mp.walls);
      if (d.level !== 'none') {
        d.name = b.name;
        d.room = rm;
        d.heard = fragmentText(text, d.keep, b.name + '->' + actor.name);
      }
      hear.push({ name: b.name, room: rm, level: d.level, score: d.score, keep: d.keep, heard: d.heard || '' });
    }
    return { sight, hear };
  }

  // 移动意图：模型在台词末尾写【接近:角色名】或【去:房间名】，由主窗在消息落地后执行
  const MOVE_RE = /[【\[](?:移动|接近|走向|去)\s*[:：]\s*([^】\]]{1,30})[】\]]/g;
  function stripMoveTags(text) {
    const raw = String(text || '');
    const re = new RegExp(MOVE_RE.source, 'g');
    let intent = null, m;
    while ((m = re.exec(raw)) !== null) {
      const t = m[1].trim();
      if (t) intent = { kind: 'auto', target: t };
    }
    return { text: raw.replace(MOVE_RE, '').trim(), intent };
  }
  // 在目标所在房间内随机挑一个能看清目标的合法落点；不穿墙、不与他人重叠
  function planMove(mover, intent, actors, cfg, walls) {
    const c = Object.assign({}, DEFAULT_CFG, cfg || {});
    const mp = mapOf(c);
    const ws = walls || mp.walls;
    const RECTS = mp.roomRects;
    const list = (actors || []).filter(a => a && a.id !== mover.id);
    const targetName = String((intent && intent.target) || '').trim();
    if (!targetName) return { ok:false, reason:'未指定移动目标' };
    let targetActor = list.find(a => a.name === targetName || String(a.id) === targetName);
    if (!targetActor) {
      const low = targetName.toLowerCase();
      const part = list.filter(a => a && a.name && (a.name.toLowerCase().includes(low) || low.includes(a.name.toLowerCase())));
      if (part.length === 1) targetActor = part[0];
    }
    const rect = RECTS.find(r => r[0] === targetName);
    if (!targetActor && !rect) return { ok:false, reason:`房间里没有「${targetName}」` };
    const focus = targetActor ? { x:targetActor.x, y:targetActor.y }
      : { x:(rect[1]+rect[3])/2, y:(rect[2]+rect[4])/2 };
    const roomName = targetActor ? roomAt(targetActor.x, targetActor.y, RECTS) : rect[0];
    const r = RECTS.find(x => x[0] === roomName);
    if (!r) return { ok:false, reason:'目标房间无效' };
    const margin = 24, cands = [];
    for (let x = r[1]+margin; x <= r[3]-margin; x += 22) {
      for (let y = r[2]+margin; y <= r[4]-margin; y += 22) {
        const dd = Math.hypot(x-focus.x, y-focus.y);
        if (targetActor ? (dd < 44 || dd > 190) : (dd > 140)) continue;
        if (list.some(a => Math.hypot(a.x-x, a.y-y) < 34)) continue;
        const facing = Math.round((Math.atan2(focus.y-y, focus.x-x)*180/Math.PI + 360) % 360);
        const probe = { x, y, facing };
        if (targetActor && sightDetail(probe, targetActor, c, ws).level !== 'clear') continue;
        if (roomAt(x, y, RECTS) !== roomName) continue;
        cands.push({ x, y, room:roomName, facing, dFrom:Math.hypot(x-mover.x, y-mover.y) });
      }
    }
    if (!cands.length) return { ok:false, reason:`「${targetName}」附近没有可站立的位置` };
    const near = cands.filter(x => x.dFrom <= 520);
    const pool = near.length ? near : cands;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    return { ok:true, x:pick.x, y:pick.y, room:pick.room, facing:pick.facing, target: targetActor ? targetActor.name : targetName, targetActor:!!targetActor };
  }

  // ======================= 角色行走碰撞（供副屏 WASD/方向键操控） =======================
  function pointSegDist(px, py, x1, y1, x2, y2) {
    const vx = x2 - x1, vy = y2 - y1;
    const l2 = vx*vx + vy*vy;
    let t = l2 > 0 ? ((px - x1)*vx + (py - y1)*vy) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (x1 + vx*t), py - (y1 + vy*t));
  }
  // 某个位置能否站人：实墙/玻璃/矮墙/结构块/家具都挡路，门洞与开放通口可过
  function canStandAt(mapIdOrMap, x, y, opts) {
    const mp = (mapIdOrMap && mapIdOrMap.roomRects) ? mapIdOrMap : getMap(mapIdOrMap);
    const R = opts && opts.radius != null ? Number(opts.radius) : 7;
    const wallHalf = opts && opts.wallHalf != null ? Number(opts.wallHalf) : 4.2;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
    const bb = mapBounds(mp);
    if (x < bb[0] || x > bb[2] || y < bb[1] || y > bb[3]) return false;
    for (const w of mp.walls) {
      if (!w || w.kind === 'door' || w.kind === 'open') continue;
      if (pointSegDist(x, y, w.x1, w.y1, w.x2, w.y2) < R + wallHalf) return false;
    }
    for (const b of (mp.blocks || [])) {
      if (x > b.x1 - R && x < b.x2 + R && y > b.y1 - R && y < b.y2 + R) return false;
    }
    for (const f of (mp.furniture || [])) {
      if (x > f.x1 - R && x < f.x2 + R && y > f.y1 - R && y < f.y2 + R) return false;
    }
    return true;
  }
  // 一步移动：小步前进 + 贴墙滑动（斜着撞墙时只保留能走的那一轴）；返回新位置、朝向与是否真的移动
  function moveActorStep(mover, dx, dy, mapId, opts) {
    if (!mover) return { moved:false, x:0, y:0 };
    const mp = getMap(mapId || (opts && opts.mapId) || DEFAULT_MAP);
    let x = Number(mover.x) || 0, y = Number(mover.y) || 0;
    const sx = Number(dx) || 0, sy = Number(dy) || 0;
    const total = Math.hypot(sx, sy);
    if (!total) return { moved:false, x, y, room: roomAt(x, y, mp.roomRects), facing: mover.facing };
    const opt = Object.assign({ radius: 7, wallHalf: 4.2 }, opts || {});
    const steps = Math.max(1, Math.ceil(total / 4));
    const stepX = sx / steps, stepY = sy / steps;
    const x0 = x, y0 = y;
    for (let i = 0; i < steps; i++) {
      const nx = x + stepX, ny = y + stepY;
      if (canStandAt(mp, nx, ny, opt)) { x = nx; y = ny; continue; }
      if (Math.abs(stepX) > 1e-6 && canStandAt(mp, nx, y, opt)) { x = nx; continue; }
      if (Math.abs(stepY) > 1e-6 && canStandAt(mp, x, ny, opt)) { y = ny; continue; }
      break;
    }
    const mdx = x - x0, mdy = y - y0;
    const moved = Math.hypot(mdx, mdy) > 0.01;
    return {
      moved, x, y,
      room: roomAt(x, y, mp.roomRects),
      facing: moved ? Math.round(((Math.atan2(mdy, mdx) * 180 / Math.PI) + 360) % 360) : mover.facing,
    };
  }

  // 给某张地图的某个房间挑一个合法站位（避开家具、不越界）；换地图时用来安置旧角色和新加入的角色
  // 确定性：同一 (mapId, room, i) 永远得到同一个点
  function suggestSpot(mapId, roomName, i) {
    const mp = getMap(mapId);
    const rooms = mp.rooms;
    const idx = Math.abs(Number(i) || 0);
    const want = roomName && rooms.includes(roomName) ? roomName
      : (rooms.includes('客厅') ? '客厅' : rooms[idx % rooms.length]);
    const rect = mp.roomRects.find(r => r[0] === want) || mp.roomRects[0];
    const rm = rect[0];
    const x1 = rect[1] + 30, x2 = rect[3] - 30, y1 = rect[2] + 30, y2 = rect[4] - 30;
    const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2;
    const inFurniture = (x, y) => mp.furniture.some(f => f.room === rm && x >= f.x1 - 12 && x <= f.x2 + 12 && y >= f.y1 - 12 && y <= f.y2 + 12);
    const offs = [[0,0],[-52,-34],[52,-34],[-52,34],[52,34],[0,50],[88,0],[-88,0],[0,-54]];
    for (let k = 0; k < offs.length; k++) {
      const o = offs[(idx + k) % offs.length];
      const x = Math.round(Math.max(x1, Math.min(x2, cx + o[0])));
      const y = Math.round(Math.max(y1, Math.min(y2, cy + o[1])));
      if (!inFurniture(x, y) && roomAt(x, y, mp.roomRects) === rm) return { room: rm, x, y };
    }
    // 兜底：在房间内网格找第一个不在家具里的点
    for (let y = y1; y <= y2; y += 26) {
      for (let x = x1; x <= x2; x += 26) {
        if (!inFurniture(x, y)) return { room: rm, x: Math.round(x), y: Math.round(y) };
      }
    }
    return { room: rm, x: Math.round(cx), y: Math.round(cy) };
  }

  // 把角色适配到指定地图：房间已存在且坐标就在该房间内则不动；否则落到该房间（或客厅）的安全站位
  function remapActorToMap(actor, mapId, index, force) {
    const mp = getMap(mapId);
    const a = actor || {};
    const oldRoom = String(a.room || '');
    const rooms = mp.rooms;
    const fallback = rooms.includes('客厅') ? '客厅' : rooms[0];
    const target = rooms.includes(oldRoom) ? oldRoom : fallback;
    const x = Number(a.x), y = Number(a.y);
    const bb = mapBounds(mp);
    const posOk = Number.isFinite(x) && Number.isFinite(y) && roomAt(x, y, mp.roomRects) === target
      && x >= bb[0] - 6 && x <= bb[2] + 6 && y >= bb[1] - 6 && y <= bb[3] + 6;
    if (!force && posOk) return { room: target, x: Math.round(x), y: Math.round(y), moved: false };
    const spot = suggestSpot(mp.id, target, index || 0);
    return { room: spot.room, x: spot.x, y: spot.y, moved: true };
  }

  // 从当前规则表自动生成给模型的发声标签协议：设置里增删改词后，模型自动同步
  function buildProtocol(rules, mapId, opts) {
    const rs = (Array.isArray(rules) && rules.length ? rules : DEFAULT_RULES).filter(r => r.enabled !== false);
    const roomList = getMap(mapId).rooms.join('/');
    const exampleTarget = String((opts && opts.exampleMove) || '我');
    const lines = [
      '【发声标签协议 · 生成台词时必须遵守】',
      '用全角括号标签放在台词开头，控制音量与听话对象；标签不念出来、不解释其含义，不写标签即按（正常）处理。',
    ];
    for (const r of rs) {
      lines.push(`- （${r.word}）：${r.note || '按规则改变声音传播范围'}`);
    }
    lines.push('- （某角色名）：定向对这个人说；与（悄悄话）/（耳语）连用则仅此人能听见内容。');
    lines.push('- 隔墙、隔房间或远处的人只会听到断断续续的零星字，不要假设他们听清了你的话；你也无从得知谁没听见。');
    lines.push('');
    lines.push('【主动移动指令 · 每次发言都要先判断自己该不该挪地方，必须遵守】');
    lines.push(`- 有人叫你过去、叫你去某屋、或者你想走向/靠近某个人时：在台词末尾写【接近:对方的名字】，例如【接近:${exampleTarget}】。名字写在场角色列表里的名字（如 <我>、角色名），不要写酒馆用户名；只写“来了/过去”不会移动，系统只认这个指令。`);
    lines.push('- 只有明确叫你（叫你的名字或称呼）、或明确对你说“过来/去某处”才写【接近】；如果叫的是别人（别人的名字/称呼），不要过去，也不要替对方回应。');
    lines.push(`- 想进某个房间（${roomList}）：写【去:房间名】，例如【去:${getMap(mapId).rooms.find(r => r !== '客厅') || getMap(mapId).rooms[0]}】。`);
    lines.push('- 不想动就不写；每次发言最多一条，系统会替你找合法落点并真的挪过去，下一轮你的「你所在」和「视线」会更新。');
    lines.push('- 写完指令不代表已经到了：本轮不能描写走过去之后看到的画面，只能说到“我过去”，等下一轮视野。');
    return lines.join('\n');
  }

  const API = {
    ROOMS, ROOM_RECTS, WALLS, DOORS, FURNITURE, DEFAULT_CFG, DEFAULT_RULES,
    MAPS, MAP_LIST, DEFAULT_MAP, getMap, mapOf, mapBounds, suggestSpot, remapActorToMap,
    segCross, roomAt, castRay, sightLevel, sightDetail, nearestFurniture, visibleFurniture, visualFor,
    hearLevel, hearDetail, parseTags, stripTags, stripMoveTags, parseMoveIntent: stripMoveTags,
    planMove, fragmentText, perceptionFor, buildProtocol,
    pointSegDist, canStandAt, moveActorStep,
  };
  root.HousePhysics = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof globalThis !== 'undefined' ? globalThis : this);
