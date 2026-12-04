/* 五个模块的视图渲染与交互 */

(function () {
  const $ = UI.$;
  const $$ = UI.$$;
  const esc = UI.esc;

  const state = {
    tab: 'home',
    archive: { month: 'all', sort: 'archive', visible: 60, folder: 'all', multi: false, picked: [] },
    records: { filter: 'all', visible: 80 },
    stats: { seriesId: null },
    events: { seriesId: null, seg: 'cycle', visible: 100 },
    search: { q: '', seriesId: null, ext: null, filterWords: [], activeFilters: [], limit: 60 },
    home: { day: '' },
    schedule: { docIds: [], keywords: [], week: 1, weekAnchor: '', weekAnchorNo: 1, courses: {}, useAuto: true, previewId: null, objUrl: null, seriesName: '课表', fieldKeywords: {}, activeKeywords: [], day: null, viewWeek: null, folds: { kw: false, week: false } },
    loaded: false,
    memoEditId: null,
    docs: [],
    series: [],
    folders: [],
    /* 文件夹折叠状态：v2.4.2 起改为「进入文件夹看子文件夹」，折叠逻辑退役 */
    folderFold: {},
    kwPinned: [],
    searchRowPanel: true,
    eventOverrides: {}
  };

  const KIND_LABEL = { doc: '文档', sheet: '表格', pdf: 'PDF', image: '图片', other: '文件' };

  /* 搜索结果一次最多画多少行：几百条命中时整表塞进 innerHTML 会卡死主线程，
     而用户实际只看最前面几十条。超出的给一个「还有 N 条」按钮点开。 */
  const SEARCH_PAGE = 60;

  /* 全局搜索栏清空按钮的显隐 */
  function syncGlobalClear() {
    const g = document.getElementById('globalSearch');
    const c = document.getElementById('globalSearchClear');
    if (g && c) c.hidden = !g.value;
  }

  /* 学期教学周规范：2026-11-30（周一）那一周 = 第 13 周。
     换学期时在课表页「周次」按钮里改基准日期和那一周的周数。 */
  const TERM_WEEK_ANCHOR = '2026-11-30';
  const TERM_WEEK_NO = 13;

  /* 绝对锚点：基准周一固定不动，当前周 = 基准周数 + 相差周数。
     同一周内重复计算不会叠加；跨到周一自动加一；时钟回拨不倒扣。 */
  async function rollWeekIfNeeded(sc) {
    const anchor = String(sc.weekAnchor || '');
    const baseNo = Number(sc.weekAnchorNo) || 0;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(anchor) || baseNo < 1 || baseNo > 60) {
      const monday = DB.toISO(mondayOf(DB.todayISO()));
      sc.weekAnchor = monday;
      sc.weekAnchorNo = sc.week || 1;
      return false;
    }
    const monday = DB.toISO(mondayOf(DB.todayISO()));
    const diff = Math.round((Date.parse(monday + 'T00:00:00') - Date.parse(anchor + 'T00:00:00')) / 604800000);
    const next = (diff >= 0 && diff < 260)
      ? Math.max(1, Math.min(60, baseNo + diff))
      : (sc.week || 1);
    if (next === sc.week) return false;
    sc.week = next;
    sc.viewWeek = null;
    return true;
  }

  async function checkWeekRollover() {
    const changed = await rollWeekIfNeeded(state.schedule);
    if (!changed) return false;
    await DB.setSettings({
      scheduleWeek: state.schedule.week,
      scheduleWeekAnchor: state.schedule.weekAnchor,
      scheduleWeekAnchorNo: state.schedule.weekAnchorNo
    });
    if (state.tab === 'schedule') await render('schedule');
    return true;
  }

  async function loadAll() {
    state.docs = await DB.allDocuments();
    clearScheduleCache();
    state.series = await DB.listSeries();
    try { state.folders = await DB.listFolders(); } catch (e) { state.folders = []; }
    try { state.kwPinned = (await DB.getSetting('kwPinned', [])) || []; } catch (e) { state.kwPinned = []; }
    try { state.search.filterWords = (await DB.getSetting('searchFilterWords', [])) || []; } catch (e) { state.search.filterWords = []; }
    try { state.searchRowPanel = (await DB.getSetting('searchRowPanel', true)) !== false; } catch (e) { state.searchRowPanel = true; }
    try { state.eventOverrides = (await DB.getSetting('eventOverrides', {})) || {}; } catch (e) { state.eventOverrides = {}; }
    Events.setOverrides(state.eventOverrides);
    try {
      const sc = state.schedule;
      sc.docIds = (await DB.getSetting('scheduleDocIds', [])) || [];
      sc.keywords = (await DB.getSetting('scheduleKeywords', null)) || SCHEDULE_DEFAULT_KW.slice();
      sc.week = (await DB.getSetting('scheduleWeek', 1)) || 1;
      /* 教学周用绝对锚点：基准周一固定，按相差周数算出当前周。
         全新安装套学期规范 2026-11-30 = 第 13 周；
         老数据已有锚点但没存基准周数，用「原锚点 + 原周数」作基准，不覆盖用户设置。 */
      sc.weekAnchor = String((await DB.getSetting('scheduleWeekAnchor', '')) || '');
      const savedNo = Number(await DB.getSetting('scheduleWeekAnchorNo', 0)) || 0;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(sc.weekAnchor)) {
        sc.weekAnchor = TERM_WEEK_ANCHOR;
        sc.weekAnchorNo = TERM_WEEK_NO;
      } else if (savedNo < 1 || savedNo > 60) {
        sc.weekAnchorNo = sc.week;
      } else {
        sc.weekAnchorNo = savedNo;
      }
      if (await rollWeekIfNeeded(sc)) {
        await DB.setSettings({
          scheduleWeek: sc.week,
          scheduleWeekAnchor: sc.weekAnchor,
          scheduleWeekAnchorNo: sc.weekAnchorNo
        });
      }
      sc.courses = (await DB.getSetting('scheduleCourses', {})) || {};
      sc.useAuto = (await DB.getSetting('scheduleUseAuto', true)) !== false;
      sc.previewId = (await DB.getSetting('schedulePreviewId', null)) || null;
      sc.seriesName = (await DB.getSetting('scheduleSeriesName', '课表')) || '课表';
      sc.fieldKeywords = Object.assign(defaultFieldKeywords(), (await DB.getSetting('scheduleFieldKeywords', {})) || {});
      /* v2.31：两个折叠状态合到一个对象；旧的两条设置仍读一次，升级不丢状态 */
      const folds = (await DB.getSetting('scheduleFolds', null)) || {};
      sc.folds = {
        kw: folds.kw === true || (folds.kw == null && (await DB.getSetting('scheduleKwOpen', false)) === true),
        week: folds.week === true || (folds.week == null && (await DB.getSetting('scheduleWeekOpen', false)) === true)
      };
      const savedMulti = await DB.getSetting('scheduleActiveKeywords', null);
      if (Array.isArray(savedMulti)) {
        sc.activeKeywords = savedMulti.filter(function (k) { return !!String(k || '').trim(); });
      } else {
        const legacy = String((await DB.getSetting('scheduleActiveKeyword', '')) || '').trim();
        sc.activeKeywords = legacy ? [legacy] : [sc.keywords[0] || ''].filter(Boolean);
      }
      /* 只保留当前课表系列里的文件；没有勾过就默认取最新一份 */
      const allowed = scheduleSeriesDocs();
      const kept = (sc.docIds || []).filter(function (id) {
        return allowed.some(function (d) { return d.id === id; });
      });
      sc.docIds = kept.length ? kept : (allowed.length ? [allowed[0].id] : []);
      if (sc.docIds.indexOf(sc.previewId) < 0) sc.previewId = sc.docIds[0] || null;
    } catch (e) { /* 课表设置损坏时用默认值 */ }
    state.loaded = true;
    DB.takeDirty();
  }

  async function saveSchedule() {
    const sc = state.schedule;
    /* 一次事务写完，避免十次 indexDB 往返 */
    await DB.setSettings({
      scheduleDocIds: sc.docIds,
      scheduleKeywords: sc.keywords,
      scheduleWeek: sc.week,
      scheduleWeekAnchor: sc.weekAnchor || DB.toISO(mondayOf(DB.todayISO())),
      scheduleWeekAnchorNo: sc.weekAnchorNo || TERM_WEEK_NO,
      scheduleCourses: sc.courses,
      scheduleUseAuto: sc.useAuto,
      schedulePreviewId: sc.previewId,
      scheduleSeriesName: sc.seriesName,
      scheduleFieldKeywords: sc.fieldKeywords || defaultFieldKeywords(),
      scheduleFolds: { kw: !!sc.folds.kw, week: !!sc.folds.week },
      scheduleActiveKeywords: sc.activeKeywords || [],
      scheduleActiveKeyword: (sc.activeKeywords || [])[0] || ''
    });
  }

  async function saveEventOverrides() {
    Events.setOverrides(state.eventOverrides);
    await DB.setSetting('eventOverrides', state.eventOverrides || {});
  }

  function folderById(id) {
    for (let i = 0; i < state.folders.length; i++) {
      if (state.folders[i].id === id) return state.folders[i];
    }
    return null;
  }

  function folderName(id) {
    const f = folderById(id);
    return f ? f.name : '';
  }

  /* ---------- 文件夹层级（子文件夹） ---------- */

  function folderKids(pid) {
    return state.folders.filter(function (f) { return (f.parentId || null) === (pid || null); });
  }

  /* 树序平铺：[{ f, depth }]，按创建时间排序，子级紧跟父级 */
  function orderedFolders() {
    const out = [];
    function walk(pid, depth) {
      folderKids(pid).forEach(function (f) {
        out.push({ f: f, depth: depth });
        walk(f.id, depth + 1);
      });
    }
    walk(null, 0);
    /* 新建的文件夹若因 parent 丢失而没被走到，补在末尾防止「消失」 */
    state.folders.forEach(function (f) {
      const hit = out.filter(function (o) { return o.f.id === f.id; })[0];
      if (!hit) out.push({ f: f, depth: 0 });
    });
    return out;
  }

  /* 完整路径名，如 「期末材料 / 试卷」；top 只取名字 */
  function folderPath(id, sep) {
    const parts = [];
    let cur = folderById(id);
    let guard = 0;
    while (cur && guard++ < 10) { parts.unshift(cur.name); cur = cur.parentId ? folderById(cur.parentId) : null; }
    return parts.join(sep || ' / ');
  }

  /* 路径链：从顶层到该文件夹的 id 数组，面包屑跳转用 */
  function folderChainIds(id) {
    const ids = [];
    let cur = folderById(id);
    let guard = 0;
    while (cur && guard++ < 10) { ids.unshift(cur.id); cur = cur.parentId ? folderById(cur.parentId) : null; }
    return ids;
  }

  /* 递归计数：文件夹内的文件 + 所有子文件夹里的文件（Windows 式含子级） */
  function folderDeepCount(fid) {
    let n = state.docs.filter(function (d) { return String(d.folderId) === String(fid); }).length;
    folderKids(fid).forEach(function (k) { n += folderDeepCount(k.id); });
    return n;
  }

  function isDescendantFolder(id, maybeAncestor) {
    let cur = folderById(id);
    let guard = 0;
    while (cur && cur.parentId && guard++ < 10) {
      if (cur.parentId === maybeAncestor) return true;
      cur = folderById(cur.parentId);
    }
    return false;
  }

  /* ---------- 标题自动归档：文件名里含文件夹名就自动放入 ---------- */
  function matchFolderByName(title) {
    const t = String(title || '').toLowerCase();
    if (!t) return null;
    let best = null;
    let bestLen = 0;
    state.folders.forEach(function (f) {
      const n = String(f.name || '').toLowerCase().trim();
      /* 名字太短（单字）容易误配，至少两个字才参与自动匹配 */
      if (n.length < 2 || n.length <= bestLen) return;
      if (t.indexOf(n) >= 0) { best = f; bestLen = n.length; }
    });
    return best ? best.id : null;
  }

  /* ---------- 子文件夹悬浮面板（已退役，v2.4.2 改为进入文件夹内显示） ---------- */

  function seriesById(id) {
    for (let i = 0; i < state.series.length; i++) {
      if (state.series[i].id === id) return state.series[i];
    }
    return null;
  }

  function seriesName(id) {
    const s = seriesById(id);
    return s ? s.name : '';
  }

  function monthsOf(docs, sortKey) {
    const set = {};
    docs.forEach(function (d) {
      const m = (sortKey === 'fileDate' ? (d.fileDate || d.archiveDate || '') : (d.archiveDate || '')).slice(0, 7);
      if (m) set[m] = true;
    });
    return Object.keys(set).sort().reverse();
  }

  function isAbnormal(d) {
    if (!d.fileDate) return true;
    if (d.archiveDate && d.fileDate > d.archiveDate) return true;
    return false;
  }

  function typeBadge(kind) {
    return '<span class="badge muted">' + (KIND_LABEL[kind] || '文件') + '</span>';
  }

  /* 文件名里读到的序号：只有显式写出来的（第3次 / (2) / -04）才展示 */
  function seqBadgeHtml(d) {
    if (d.seq == null || !d.seqTag) return '';
    return '<span class="badge muted">' + esc(d.seqTag) + '</span>';
  }

  /* 图片的文字识别状态（识别中 / 已识别 N 字 / 无文字 / 失败） */
  function ocrBadgeHtml(d) {    const st = d.ocrStatus || 'none';
    if (st === 'done') {
      const n = d.ocrChars || (d.ocrText || '').length;
      return '<span class="badge ocr">文字 ' + n + ' 字</span>';
    }
    if (st === 'pending') return '<span class="badge muted ocr-pending">识别中</span>';
    if (st === 'failed') return '<span class="badge muted">未识别</span>';
    if (st === 'empty') return '<span class="badge muted">无文字</span>';
    return '';
  }

  /* 归档一份图片后，按开关自动排进文字识别队列 */
  async function queueOcrFor(id, name) {
    if (!id || !window.OCRJob) return;
    if (Parser.kindOf(name || '') !== 'image') return;
    const st = await OCRJob.loadSettings();
    if (!st.enabled) return;
    OCRJob.enqueue(id);
  }

  function emptyBlock(title, desc) {
    return '<div class="empty">' +
      '<div class="glyph">' + UI.icon('folder') + '</div>' +
      '<h3>' + esc(title) + '</h3>' +
      '<p>' + esc(desc) + '</p>' +
      '</div>';
  }

  /* ---------- 主页 ---------- */

  function weekDateLabel() {
    const d = new Date();
    const wd = ['日', '一', '二', '三', '四', '五', '六'][d.getDay()];
    return (d.getMonth() + 1) + '月' + d.getDate() + '日 · 周' + wd;
  }

  function sectionLink(tab) {
    return '<button class="section-link" data-nav="' + tab + '" type="button">全部' + UI.icon('chev') + '</button>';
  }

  /* v2.39 首页抽屉：跟设置页同一套 .set-fold 样式，状态单独存 homeFolds，
     默认展开（不改变原来的浏览习惯），收起过就记住。 */
  function homeFoldSection(key, title, countText, bodyHtml, open) {
    return '<div class="set-fold' + (open ? ' open' : '') + '">' +
      '<button class="section-title set-fold-head" data-home-fold="' + key + '" type="button" aria-expanded="' +
      (open ? 'true' : 'false') + '" aria-controls="homeBody-' + key + '">' +
      '<span>' + esc(title) + '</span>' +
      '<span class="title-side">' +
      (countText ? '<span class="count">' + esc(countText) + '</span>' : '') +
      '<i class="sf-chev" aria-hidden="true">' + UI.icon('chev') + '</i>' +
      '</span></button>' +
      '<div class="set-fold-body' + (open ? ' open' : '') + '" id="homeBody-' + key + '">' + bodyHtml + '</div>' +
      '</div>';
  }

  /* ---------- 待办标签：时间 / 地点 / 事件 ---------- */

  /* 常见地点后缀：命中即认为这句话里带了地点 */
  const PLACE_WORDS = ['会议室', '阶梯教室', '教室', '办公室', '报告厅', '录播室', '多功能厅', '活动室',
    '机房', '实验室', '图书馆', '体育馆', '操场', '礼堂', '食堂', '大厅', '腾讯会议', '钉钉会议', '线上'];

  /* 事件类型：从标题里做一次轻量归纳，让「事件」标签有内容可看 */
  const KIND_RULES = [
    ['教研', ['教研', '备课', '磨课', '公开课', '说课', '课题']],
    ['听课', ['听课', '评课', '观摩']],
    ['会议', ['会议', '开会', '例会', '研讨', '座谈', '组会']],
    ['培训', ['培训', '讲座', '进修', '学习']],
    ['考试', ['考试', '测验', '监考', '月考', '期中', '期末']],
    ['作业', ['作业', '批改']],
    ['活动', ['活动', '运动会', '班会', '家访', '比赛', '演出', '值日', '值班']],
    ['材料', ['材料', '申报', '报告', '总结', '表格', '填报', '汇总']]
  ];

  function pad2(n) { n = parseInt(n, 10) || 0; return (n < 10 ? '0' : '') + n; }

  function to24(h, ap) {
    let n = parseInt(h, 10);
    if (ap === '下午' || ap === '傍晚' || ap === '晚上') { if (n < 12) n += 12; }
    else if (ap === '中午') { if (n < 11) n += 12; }
    return Math.max(0, Math.min(23, n));
  }

  function eventKindOf(text) {
    const s = String(text || '');
    for (let i = 0; i < KIND_RULES.length; i++) {
      const words = KIND_RULES[i][1];
      for (let j = 0; j < words.length; j++) {
        if (s.indexOf(words[j]) >= 0) return KIND_RULES[i][0];
      }
    }
    return '待办';
  }

  /* 从一句话里拆出「时间 / 地点」，剩下的作为事件标题；拆不出来就原样保留 */
  function parseTodoMeta(text) {
    let rest = String(text || '').trim();
    const origin = rest;
    let time = '';

    /* 14:30 / 下午3点 / 上午9点半 / 晚上8点20 */
    const clock = rest.match(/(凌晨|早上|上午|中午|下午|傍晚|晚上)?\s*(\d{1,2})\s*[:：]\s*(\d{2})/);
    if (clock && clock.index !== undefined) {
      time = pad2(to24(clock[2], clock[1])) + ':' + pad2(clock[3]);
      rest = (rest.slice(0, clock.index) + ' ' + rest.slice(clock.index + clock[0].length)).replace(/\s+/g, ' ').trim();
    } else {
      const point = rest.match(/(凌晨|早上|上午|中午|下午|傍晚|晚上)?\s*(\d{1,2})\s*[点时](半|\d{1,2}分?)?/);
      if (point && point.index !== undefined && !/第$/.test(rest.slice(0, point.index))) {
        const m = point[3] === '半' ? '30' : (point[3] ? pad2(parseInt(point[3], 10)) : '00');
        time = pad2(to24(point[2], point[1])) + ':' + m;
        rest = (rest.slice(0, point.index) + ' ' + rest.slice(point.index + point[0].length)).replace(/\s+/g, ' ').trim();
      }
    }

    /* 地点：命中常见地点后缀，向前最多取 6 个字（遇到标点截断），再去掉「在 / 到 / 于」 */
    let place = '';
    let hitStart = -1;
    let hitEnd = -1;
    for (let i = 0; i < PLACE_WORDS.length; i++) {
      const w = PLACE_WORDS[i];
      const idx = rest.indexOf(w);
      if (idx < 0) continue;
      let start = idx;
      while (start > 0 && idx - start < 6 && !/[，,。；;、！!？?\s]/.test(rest[start - 1])) start--;
      let piece = rest.slice(start, idx + w.length).replace(/^(在|到|去|于|地点[:：]?)/, '');
      if (piece.length > w.length + 6) piece = piece.slice(-(w.length + 6));
      place = piece;
      hitStart = start;
      hitEnd = idx + w.length;
      break;
    }
    if (place) {
      rest = (rest.slice(0, hitStart) + ' ' + rest.slice(hitEnd)).replace(/\s+/g, ' ').trim();
    }

    /* 清理标题两端的标点；拆得太干净就退回原文 */
    let title = rest.replace(/^[\s、，,。；;：:\-—·]+|[\s、，,。；;：:\-—·]+$/g, '');
    /* 开头残留的孤立日期词（「明天 期中质量分析会」）独立成段就去掉 */
    const segs = title.split(/\s+/);
    if (segs.length > 1 && /^(今天|明天|后天|大后天|凌晨|早上|上午|中午|下午|傍晚|晚上)$/.test(segs[0])) {
      title = segs.slice(1).join(' ');
    }
    if (title.length < 2) {
      return { title: origin, time: time, place: '' };
    }
    return { title: title, time: time, place: place };
  }

  /* 卡片右上角的状态药丸 */
  function todoStateHtml(dateISO, todayStr) {
    if (!dateISO) return '';
    if (dateISO < todayStr) return '<span class="todo-state late">逾期 ' + Math.max(1, daysDiff(dateISO, todayStr)) + ' 天</span>';
    if (dateISO === todayStr) return '<span class="todo-state now">今天</span>';
    const diff = daysDiff(todayStr, dateISO);
    if (diff === 1) return '<span class="todo-state soon">明天</span>';
    if (diff <= 3) return '<span class="todo-state">' + diff + ' 天后</span>';
    return '';
  }

  /* 三个标签：时间 / 地点 / 事件 */
  function todoTagsHtml(item, todayStr, dateCls) {
    const dateLabel = item.date ? UI.fmtDate(item.date) : '未定';
    const timePart = item.time ? '<b class="tag-hm">' + esc(item.time) + '</b>' : '';
    const place = item.place
      ? '<span class="todo-tag tt-place" title="地点">' + UI.icon('pin') + '<em>' + esc(item.place) + '</em></span>'
      : '<span class="todo-tag tt-place muted" title="地点">' + UI.icon('pin') + '<em>地点待定</em></span>';
    return '<span class="todo-tag tt-time" title="时间">' + UI.icon('clock') +
      '<em class="' + (dateCls || 'memo-t-date') + '">' + esc(dateLabel) + '</em>' + timePart + '</span>' +
      place +
      '<span class="todo-tag tt-kind" title="事件">' + UI.icon('flag') + '<em>' + esc(item.kind || '待办') + '</em></span>';
  }

  /* 统一排序：日期早→晚；同一天按具体时间早→晚，没有时间的排在后面 */
  function compareTodoItems(a, b) {
    const ad = a.date || '9999-99-99';
    const bd = b.date || '9999-99-99';
    if (ad !== bd) return ad < bd ? -1 : 1;
    if (a.time !== b.time) {
      if (!a.time) return 1;
      if (!b.time) return -1;
      return a.time < b.time ? -1 : 1;
    }
    if (a.type !== b.type) return a.type === 'event' ? -1 : 1;
    return 0;
  }

  function fullDayLabel(iso) {
    if (!iso) return '';
    const d = new Date(iso + 'T00:00:00');
    const wd = ['日', '一', '二', '三', '四', '五', '六'][d.getDay()];
    return (d.getMonth() + 1) + '月' + d.getDate() + '日 · 周' + wd;
  }

  /* ---------- 主页周历（周一 → 周日） ---------- */

  function weekCalendarHtml(events, memos, todayStr, selected) {
    const t = new Date(todayStr + 'T00:00:00');
    const monday = new Date(t.getFullYear(), t.getMonth(), t.getDate());
    monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7);

    /* 每日事项：周期事件截止 + 未完成备忘录 */
    const byDay = {};
    function put(iso, item) {
      const key = iso && iso.length >= 10 ? iso.slice(0, 10) : '';
      if (!key || key < mondayISO || key > sundayISO) return;
      (byDay[key] = byDay[key] || []).push(item);
    }
    const pad = function (n) { return String(n).padStart(2, '0'); };
    const days = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
      const iso = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
      days.push({ iso: iso, num: d.getDate(), isToday: iso === todayStr });
    }
    const mondayISO = days[0].iso;
    const sundayISO = days[6].iso;

    events.filter(function (e) { return e.status !== 'done'; }).forEach(function (e) {
      put(e.endISO, { kind: 'cycle', label: e.seriesName, time: '', overdue: e.status === 'overdue' });
    });
    (memos || []).forEach(function (m) {
      if (m.done) return;
      put(m.date, { kind: 'memo', label: m.text || '备忘', time: m.time || '', overdue: m.date < todayStr });
    });

    const dayNames = ['一', '二', '三', '四', '五', '六', '日'];
    const cells = days.map(function (d, i) {
      const list = (byDay[d.iso] || []).slice().sort(function (a, b) {
        if (a.time === b.time) return 0;
        if (!a.time) return 1;
        if (!b.time) return -1;
        return a.time < b.time ? -1 : 1;
      });
      const items = list.slice(0, 2);
      const more = list.length - items.length;
      const dots = items.map(function (it) {
        return '<span class="cal-item' + (it.overdue ? ' over' : '') + '" title="' + esc(it.label) + '">' +
          '<i></i><em>' + (it.time ? esc(it.time) + ' ' : '') + esc(it.label) + '</em></span>';
      }).join('');
      const cls = 'cal-cell' + (d.isToday ? ' today' : '') + (d.iso === selected ? ' on' : '');
      return '<button class="' + cls + '" data-cal-day="' + d.iso + '" type="button" aria-label="' + d.iso + '">' +
        (list.length ? '<span class="cal-count">' + list.length + '</span>' : '') +
        '<span class="cal-name">' + dayNames[i] + '</span>' +
        '<span class="cal-num">' + d.num + '</span>' +
        '<span class="cal-items">' + dots +
        (more > 0 ? '<span class="cal-more">+' + more + '</span>' : '') +
        (items.length ? '' : '<span class="cal-empty"></span>') + '</span>' +
        '</button>';
    }).join('');

    const weekLabel = parseInt(mondayISO.slice(5, 7), 10) + '月' + parseInt(mondayISO.slice(8), 10) + '日 - ' +
      parseInt(sundayISO.slice(5, 7), 10) + '月' + parseInt(sundayISO.slice(8), 10) + '日';

    return '<div class="cal-card neu">' +
      '<div class="cal-head"><span class="cal-title">本周</span>' +
      '<span class="cal-range">' + weekLabel + '</span></div>' +
      '<div class="cal-grid">' + cells + '</div>' +
      '<p class="cal-tip">点某一天，看当天的待办事项</p>' +
      '</div>';
  }

  /* ---------- 备忘录（快速待办） ---------- */

  async function addMemoFromInput(section) {
    const input = section.querySelector('#memoInput');
    const dateInput = section.querySelector('#memoDate');
    const timeInput = section.querySelector('#memoTime');
    const placeInput = section.querySelector('#memoPlace');
    const text = input ? input.value.trim() : '';
    if (!text) { UI.toast('先写点内容再添加'); if (input) input.focus(); return; }
    const date = dateInput && dateInput.value ? dateInput.value : DB.todayISO();

    /* 一句话里带的「下午3点」「三楼会议室」自动拆成标签；手填的优先 */
    const meta = parseTodoMeta(text);
    const time = (timeInput && timeInput.value) || meta.time || '';
    const place = (placeInput && placeInput.value.trim()) || meta.place || '';

    await DB.addMemo({ text: meta.title, date: date, time: time, place: place });
    UI.toast(time || place ? '已加入待办，时间和地点已整理' : '已加入待办事项', 'ok');
    await render('home');
    const newInput = document.getElementById('memoInput');
    if (newInput) newInput.focus();
  }

  function nextDayISO(iso) {
    if (!iso || iso.length < 10) return DB.todayISO();
    const d = new Date(parseInt(iso.slice(0, 4), 10), parseInt(iso.slice(5, 7), 10) - 1, parseInt(iso.slice(8, 10), 10));
    d.setDate(d.getDate() + 1);
    const p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }

  /* 备忘录待办卡片：完成 / 推迟 / 修改 / 删除，支持行内编辑 */
  function memoTodoHtml(m, todayStr, idx) {
    const animStyle = ' style="animation-delay:' + Math.min(idx * 60, 360) + 'ms"';

    /* 行内编辑模式 */
    if (state.memoEditId === m.id) {
      return '<div class="memo-todo todo-card neu editing"' + animStyle + '>' +
        '<div class="memo-edit-form">' +
        '<input class="input" id="memoEditInput" type="text" maxlength="60" value="' + esc(m.text) + '" autocomplete="off">' +
        '<div class="memo-edit-row">' +
        '<input class="input memo-date" id="memoEditDate" type="date" value="' + esc(m.date || todayStr) + '" aria-label="日期">' +
        '<input class="input memo-time" id="memoEditTime" type="time" value="' + esc(m.time || '') + '" aria-label="时间">' +
        '</div>' +
        '<input class="input" id="memoEditPlace" type="text" maxlength="24" value="' + esc(m.place || '') +
        '" placeholder="地点，如 三楼会议室" aria-label="地点" autocomplete="off">' +
        '<div class="memo-edit-row">' +
        '<button class="btn primary" data-memo-save="' + m.id + '" type="button">保存</button>' +
        '<button class="btn" data-memo-cancel type="button">取消</button>' +
        '</div>' +
        '</div>' +
        '</div>';
    }

    const overdue = !m.done && m.date && m.date < todayStr;
    const tags = todoTagsHtml({
      date: m.date, time: m.time || '', place: m.place || '', kind: eventKindOf(m.text)
    }, todayStr);

    return '<div class="memo-todo todo-card neu todo-anim' + (m.done ? ' done' : '') + (overdue ? ' overdue' : '') + '"' + animStyle + '>' +
      '<div class="todo-row">' +
      '<button class="memo-check' + (m.done ? ' on' : '') + '" data-memo-toggle="' + m.id + '" type="button" aria-label="完成">' + UI.icon('check') + '</button>' +
      '<div class="todo-body">' +
      '<p class="memo-t-text todo-title">' + esc(m.text) + '</p>' +
      '<div class="todo-tags">' + tags + '</div>' +
      '</div>' +
      (m.done ? '<span class="todo-state ok">已完成</span>' : todoStateHtml(m.date, todayStr)) +
      '</div>' +
      '<div class="todo-foot">' +
      '<span class="memo-actions">' +
      (m.done ? '' : '<button class="memo-act" data-memo-postpone="' + m.id + '" type="button" title="推迟一天">' + UI.icon('chev') + '推迟一天</button>' +
        '<button class="memo-act" data-memo-edit="' + m.id + '" type="button" title="修改内容">' + UI.icon('edit') + '修改</button>') +
      '<button class="memo-act del" data-memo-del="' + m.id + '" type="button" aria-label="删除">' + UI.icon('close') + '</button>' +
      '</span>' +
      '</div>' +
      '</div>';
  }

  /* 快速添加行（放在待办列表上方）：一句话 + 日期 / 时间 / 地点 */
  function memoQuickAddHtml(todayStr, dayFilter) {
    const dateVal = dayFilter || todayStr;
    return '<div class="memo-add neu">' +
      '<div class="memo-add-line">' +
      '<input class="input" id="memoInput" type="text" maxlength="60" placeholder="记一条待办，回车快速加入" autocomplete="off">' +
      '<button class="btn primary memo-add-btn" data-memo-add type="button" aria-label="添加">' + UI.icon('plus') + '</button>' +
      '</div>' +
      '<div class="memo-add-meta">' +
      '<label class="mini-field"><span>日期</span><input class="input memo-date" id="memoDate" type="date" value="' + dateVal + '"></label>' +
      '<label class="mini-field"><span>时间</span><input class="input memo-time" id="memoTime" type="time"></label>' +
      '<label class="mini-field grow"><span>地点</span><input class="input" id="memoPlace" type="text" maxlength="24" placeholder="如 三楼会议室" autocomplete="off"></label>' +
      '</div>' +
      '<p class="memo-add-hint">只写一句话也行：带「下午3点」「三楼会议室」会自动整理成标签</p>' +
      '</div>';
  }

  /* 首页「今日课表」：直接读课表页那套提取结果，只取今天这一天的课。
     换掉原来的「内容关键词关联」——那张表看一次就够，课表是每天要看的。 */
  function todayScheduleCard(todayStr) {
    const docs = scheduleSelectedDocs();
    const dayIdx = weekdayIndex(todayStr);
    const sc = state.schedule;
    const week = (sc.week == null || sc.week === '') ? 1 : sc.week;
    const link = '<button class="section-link" data-nav="schedule" type="button">查看课表' + UI.icon('chev') + '</button>';

    if (!docs.length) {
      return '<div class="section-title"><span>今日课表</span><span class="title-side">' + link + '</span></div>' +
        '<div class="today-card neu today-empty">' +
        '<div class="te-title">还没有课表文件</div>' +
        '<div class="te-desc">在「课表」页点「选择文件」加入本学期的课表，这里每天显示当天要上的课。</div>' +
        '</div>';
    }

    const picked = coursesFor(dayIdx, week, docs);
    const courses = picked.courses.filter(function (c) { return c && (c.name || c.period); });
    const countText = courses.length ? '第 ' + week + ' 周 · ' + courses.length + ' 节' : '第 ' + week + ' 周';

    let body;
    if (!courses.length) {
      body = '<div class="today-card neu today-empty">' +
        '<div class="te-title">' + SCHEDULE_DAYS[dayIdx] + '没有课</div>' +
        '<div class="te-desc">' + (picked.kwMode
          ? '关键词「' + esc(picked.activeKws.join(' + ')) + '」在第 ' + week + ' 周 ' + SCHEDULE_DAYS[dayIdx] + '没有命中。'
          : '第 ' + week + ' 周这一天的排课是空的。') +
        '点「查看课表」可以切周次或日期核对。</div>' +
        '</div>';
    } else {
      body = '<div class="today-card neu">' + courses.map(function (c) {
        const period = /^\d/.test(String(c.period)) ? '第 ' + c.period + ' 节' : String(c.period || '');
        const meta = [c.room, c.teacher].filter(Boolean).join(' · ');
        return '<button class="today-row" data-nav="schedule" type="button">' +
          '<span class="tc-period">' + esc(period) + '</span>' +
          '<span class="tc-main"><span class="tc-name">' + esc(String(c.name || '未命名课程')) + '</span>' +
          (meta ? '<span class="tc-meta">' + esc(meta) + '</span>' : '') +
          '</span></button>';
      }).join('') + '</div>';
    }

    return '<div class="section-title"><span>今日课表</span><span class="title-side">' +
      '<span class="count">' + esc(countText) + '</span>' + link +
      '</span></div>' + body;
  }

  async function homeHtml(todayStr) {
    const totalBytes = state.docs.reduce(function (s, d) { return s + (d.size || 0); }, 0);
    const memos = await DB.listMemos();
    let homeFolds = {};
    try { homeFolds = (await DB.getSetting('homeFolds', {})) || {}; } catch (e) { homeFolds = {}; }

    /* 待做事项：周期事件 + 备忘录，统一按「事件时间」排序 */
    const events = Events.compute(state.docs, state.series, todayStr);
    const pendingAll = events.filter(function (e) { return e.status !== 'done'; });
    const hasPeriodic = periodicSeries().length > 0;
    const alertCount = events.filter(function (e) { return e.status === 'overdue' || e.remind; }).length;
    const openMemosList = memos.filter(function (m) { return !m.done; });
    const openMemos = openMemosList.length;
    const doneMemos = memos.filter(function (m) { return m.done; });
    const doneEvents = events.filter(function (e) { return e.status === 'done'; });
    const doneCount = doneMemos.length + doneEvents.length;

    const dayFilter = state.home.day || '';

    const evItems = pendingAll.map(function (e) {
      return { type: 'event', date: e.endISO || '', time: '', ev: e };
    });
    const memoItems = openMemosList.map(function (m) {
      return { type: 'memo', date: m.date || '', time: m.time || '', memo: m };
    });
    const todoItems = evItems.concat(memoItems).sort(compareTodoItems);

    const shownItems = dayFilter
      ? todoItems.filter(function (it) { return it.date === dayFilter; })
      : todoItems.slice(0, 10);
    const hiddenCount = dayFilter ? 0 : todoItems.length - shownItems.length;

    /* 按合并后的顺序重新编号，让入场动画错开 */
    shownItems.forEach(function (it, i) {
      it.html = it.type === 'memo' ? memoTodoHtml(it.memo, todayStr, i) : evCardHtml(it.ev, todayStr, i);
    });

    const filterHtml = dayFilter
      ? '<div class="day-filter">' +
        '<span class="df-label">' + UI.icon('calendar') + '只看 <b>' + esc(fullDayLabel(dayFilter)) + '</b> · ' + shownItems.length + ' 个</span>' +
        '<button class="df-clear" data-cal-clear type="button">查看全部</button>' +
        '</div>'
      : '';

    let todoHtml;
    if (!shownItems.length) {
      todoHtml = dayFilter
        ? emptyBlock('这一天没有待办', '上面的快速添加已经把日期选到这一天，补一条就行')
        : emptyBlock('没有待办事项', hasPeriodic ? '所有周期都已归档文档，继续保持' : '记一条备忘，或在设置里给系列开启周期事件') +
          (hasPeriodic ? '' : '<div style="text-align:center;margin-top:-20px"><button class="btn primary" data-ev-new-series type="button">' + UI.icon('plus') + '新建系列模板</button></div>');
    } else {
      todoHtml = '<div class="doc-list">' + shownItems.map(function (it) { return it.html; }).join('') + '</div>' +
        (hiddenCount > 0
          ? '<div class="todo-more"><button class="btn" data-nav="events" type="button">还有 ' + hiddenCount + ' 个待办，全部查看</button></div>'
          : '');
    }

    /* 周历：周一 → 周日 + 每日待办；点日期筛选当天待办 */
    const calHtml = weekCalendarHtml(events, memos, todayStr, dayFilter);

    /* 近一周项目：归档日期在最近 7 天内，按系列分组 */
    const start = new Date();
    start.setDate(start.getDate() - 6);
    const weekStartISO = DB.toISO(start);
    const weekDocs = state.docs.filter(function (d) {
      return d.archiveDate && d.archiveDate >= weekStartISO && d.archiveDate <= todayStr;
    });
    const groups = {};
    weekDocs.forEach(function (d) {
      const k = d.seriesId || 0;
      (groups[k] = groups[k] || []).push(d);
    });
    const groupKeys = Object.keys(groups).sort(function (a, b) {
      const la = groups[a].reduce(function (m, d) { return d.archiveDate > m ? d.archiveDate : m; }, '');
      const lb = groups[b].reduce(function (m, d) { return d.archiveDate > m ? d.archiveDate : m; }, '');
      return la < lb ? 1 : -1;
    });

    const shownGroups = weekExpanded ? groupKeys : groupKeys.slice(0, 5);
    const weekHtml = groupKeys.length
      ? '<div class="rows">' + shownGroups.map(function (k) {
          const list = groups[k];
          const latest = list.reduce(function (m, d) { return d.archiveDate > m.archiveDate ? d : m; }, list[0]);
          if (k === '0' || k === 0) {
            return '<button class="row-item neu press" data-nav="archive" type="button">' +
              '<span class="r-name">未分类</span>' +
              '<span class="r-series"><span class="badge muted">' + list.length + ' 份</span></span>' +
              '<span class="r-dates"><span>最新 ' + esc(latest.name) + '</span><span>' + esc(UI.fmtDate(latest.archiveDate)) + '</span></span>' +
              '</button>';
          }
          return '<button class="row-item neu press" data-nav-stats="' + k + '" type="button">' +
            '<span class="r-name">' + esc(seriesName(parseInt(k, 10)) || '系列') + '</span>' +
            '<span class="r-series"><span class="badge">' + list.length + ' 份</span></span>' +
            '<span class="r-dates"><span>最新 ' + esc(latest.name) + '</span><span>' + esc(UI.fmtDate(latest.archiveDate)) + '</span></span>' +
            '</button>';
        }).join('') + '</div>'
      : emptyBlock('近一周没有新归档', '点右下角加号添加文件，这里会按系列分组展示');

    /* 最近添加的文件：按入库时间新→旧 */
    const recent = state.docs.slice().sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); }).slice(0, 6);
    const recentHtml = recent.length
      ? '<div class="doc-list">' + recent.map(function (d) {
          const kind = Parser.kindOf(d.name);
          const sn = seriesName(d.seriesId);
          return '<button class="doc-card neu press" data-open="' + d.id + '" type="button">' +
            '<span class="icon-box ' + kind + '">' + UI.icon(UI.kindIcon(kind)) + '</span>' +
            '<span class="meter">' +
            '<span class="doc-name">' + esc(d.name) + '</span>' +
            '<span class="doc-meta"><span>' + esc(UI.fmtDate(d.archiveDate)) + '</span>' +
            (sn ? '<span class="dot"></span><span>' + esc(sn) + '</span>' : '') + '</span>' +
            '</span>' +
            '<span class="doc-side">' + (sn ? '<span class="badge">' + esc(sn) + '</span>' : typeBadge(kind)) + seqBadgeHtml(d) + ocrBadgeHtml(d) + '</span>' +
            '</button>';
        }).join('') + '</div>'
      : emptyBlock('还没有文件', '点右下角的加号，选取文件或拍照归档');

    const head = state.docs.length
      ? '<div class="topbar slim"><div>' +
        '<p class="meta">' + esc(weekDateLabel()) + ' · 共 ' + state.docs.length + ' 份 · 已用 ' + UI.fmtSize(totalBytes) + '</p>' +
        '</div></div>'
      : '';

    return head +
      (state.docs.length ? '' : '<div class="topbar"><div>' +
        '<p class="meta">' + esc(weekDateLabel()) + '</p>' +
        '<h1 class="hand">欢迎使用工作文件</h1>' +
        '<p class="sub">数据保存在这台设备的浏览器里，不上传、不联网</p>' +
        '</div></div>') +
      '<div class="section-title todo-anchor" id="todoAnchor"><span>待做事项</span><span class="title-side">' +
      '<span class="count">' + (dayFilter ? shownItems.length + ' / ' + todoItems.length : (hasPeriodic ? pendingAll.length : 0) + openMemos) + ' 个</span>' +
      '<button class="section-link" data-todo-done type="button" title="查看待办与周期事件的完成记录">完成记录' + UI.icon('chev') + '</button>' +
      '</span></div>' +
      filterHtml +
      memoQuickAddHtml(todayStr, dayFilter) +
      todoHtml +
      (removedEventCount()
        ? '<div class="ev-restore"><span>已删除 ' + removedEventCount() + ' 期事件</span>' +
          '<button class="section-link" data-ev-restore type="button">恢复全部' + UI.icon('chev') + '</button></div>'
        : '') +
      todayScheduleCard(todayStr) +
      '<div class="section-title"><span>本周日程</span><span class="count">点日期看当天</span></div>' +
      calHtml +
      '<span id="weekAnchor"></span>' +
      homeFoldSection('week', '近一周项目', weekDocs.length + ' 份',
        weekHtml +
        (groupKeys.length > 5
          ? '<div class="fold-more"><button class="section-link" data-week-toggle type="button">' +
            (weekExpanded ? '收起' : '展开全部 ' + groupKeys.length + ' 个项目') + UI.icon('chev') + '</button></div>'
          : ''),
        homeFolds.week !== false) +
      homeFoldSection('recent', '最近添加的文件', recent.length + ' 份',
        recentHtml + '<div class="fold-more">' + sectionLink('archive') + '</div>',
        homeFolds.recent !== false) +
      (state.docs.length ? '' : '<div class="import-cta"><button class="btn primary block" data-import-open type="button">' +
        UI.icon('upload') + '从手机导入文件或备份</button>' +
        '<p class="inline-hint" style="text-align:center;margin-top:8px">换手机？电脑端导出备份 zip 后传到手机，点这里导入即可</p></div>');
  }

  /* 待做事项完成记录：已完成备忘 + 已完成周期事件，全部来自本地真实记录 */
  async function openTodoDone() {
    const memos = await DB.listMemos();
    const doneMemos = memos.filter(function (m) { return m.done; })
      .sort(function (a, b) {
        return (b.date || '').localeCompare(a.date || '') || ((b.updatedAt || 0) - (a.updatedAt || 0));
      });
    const doneEvents = Events.compute(state.docs, state.series, DB.todayISO())
      .filter(function (e) { return e.status === 'done'; })
      .sort(function (a, b) { return a.endISO < b.endISO ? 1 : -1; });

    const memoHtml = doneMemos.length
      ? doneMemos.map(function (m) {
          const meta = [UI.fmtDate(m.date), m.time, m.place].filter(Boolean).join(' · ');
          return '<div class="row-item neu">' +
            '<span class="r-name">' + esc(m.text || '备忘') + '</span>' +
            '<span class="r-series"><span class="badge muted">待办</span></span>' +
            '<span class="r-dates"><span>' + esc(meta) + '</span><span>已完成</span></span>' +
            '</div>';
        }).join('')
      : emptyBlock('还没有完成的待办', '勾选待办左侧的完成按钮后，记录会出现在这里');

    const eventHtml = doneEvents.length
      ? doneEvents.map(function (ev) {
          const extra = ev.docs.length > 1 ? ' 等 ' + ev.docs.length + ' 份' : '';
          return '<button class="row-item neu press" data-done-open="' + ev.topDoc.id + '" type="button">' +
            '<span class="r-name">' + esc(ev.seriesName) + '</span>' +
            '<span class="r-series"><span class="badge">' + esc(ev.label) + '</span></span>' +
            '<span class="r-dates"><span>' + esc(ev.topDoc.name) + extra + '</span><span>已完成 · ' + esc(UI.fmtDate(ev.endISO)) + '</span></span>' +
            '</button>';
        }).join('')
      : emptyBlock('还没有完成的周期', '归档对应周期的文档后，完成记录会出现在这里');

    const html = '<div class="done-records">' +
      '<div class="section-title"><span>已完成待办</span><span class="count">' + doneMemos.length + ' 条</span></div>' +
      '<div class="rows">' + memoHtml + '</div>' +
      '<div class="section-title"><span>已完成周期</span><span class="count">' + doneEvents.length + ' 个</span></div>' +
      '<div class="rows">' + eventHtml + '</div>' +
      '</div>';

    UI.openDrawer('完成记录', html, function (body) {
      body.addEventListener('click', async function (e) {
        const b = e.target.closest('[data-done-open]');
        if (!b) return;
        const doc = await DB.getDocument(parseInt(b.getAttribute('data-done-open'), 10));
        if (!doc) { UI.toast('原文件已删除，无法查看'); return; }
        UI.closeDrawer();
        Viewer.open(doc);
      });
    });
  }

  /* ---------- 归档 ---------- */

  function archiveHtml() {
    const sortKey = state.archive.sort === 'fileDate' ? 'fileDate' : 'archiveDate';
    const sortDate = function (d) {
      return sortKey === 'fileDate' ? (d.fileDate || d.archiveDate || '') : (d.archiveDate || '');
    };
    const monthKey = function (d) { return sortDate(d).slice(0, 7); };

    const months = monthsOf(state.docs, sortKey);
    const month = state.archive.month;
    const fkey = state.archive.folder || 'all';
    const unclassified = state.docs.filter(function (d) { return !d.folderId; }).length;

    let docs = state.docs.slice();
    if (fkey === 'none') docs = docs.filter(function (d) { return !d.folderId; });
    else if (fkey !== 'all') docs = docs.filter(function (d) { return String(d.folderId) === String(parseInt(fkey, 10)); });
    if (month !== 'all') docs = docs.filter(function (d) { return monthKey(d) === month; });

    docs.sort(function (a, b) { return DB.compareDocs(a, b, sortKey); });

    const totalBytes = state.docs.reduce(function (s, d) { return s + (d.size || 0); }, 0);
    const shown = docs.slice(0, state.archive.visible);

    let listHtml = '';
    let lastMonth = '';
    shown.forEach(function (d) {
      const m = monthKey(d);
      if (m !== lastMonth) {
        const groupCount = docs.filter(function (x) { return monthKey(x) === m; }).length;
        listHtml += '<div class="section-title"><span>' + esc(UI.monthLabel(m)) + '</span><span class="count">' + groupCount + ' 份</span></div>';
        lastMonth = m;
      }
      const kind = Parser.kindOf(d.name);
      const sn = seriesName(d.seriesId);
      const fn = d.folderId ? folderPath(d.folderId) : '';
      const picked = state.archive.multi && state.archive.picked.indexOf(d.id) >= 0;
      listHtml += '<button class="doc-card neu press' + (picked ? ' picked' : '') + '" data-open="' + d.id + '" type="button">' +
        (state.archive.multi
          ? '<span class="pick-box' + (picked ? ' on' : '') + '">' + UI.icon('check') + '</span>'
          : '') +
        '<span class="icon-box ' + kind + '">' + UI.icon(UI.kindIcon(kind)) + '</span>' +
        '<span class="meter">' +
        '<span class="doc-name">' + esc(d.name) + '</span>' +
        '<span class="doc-meta">' +
        '<span>文件 ' + esc(UI.fmtDate(d.fileDate)) + '</span>' +
        '<span class="dot"></span>' +
        '<span>归档 ' + esc(UI.fmtDate(d.archiveDate)) + '</span>' +
        (fn ? '<span class="dot"></span><span class="doc-folder">' + UI.icon('folder') + esc(fn) + '</span>' : '') +
        (d.extractStatus === 'failed' || d.extractStatus === 'skipped' ? '<span class="dot"></span><span>未提取</span>' : '') +
        '</span>' +
        '</span>' +
        '<span class="doc-side">' + (sn ? '<span class="badge">' + esc(sn) + '</span>' : typeBadge(kind)) + seqBadgeHtml(d) + ocrBadgeHtml(d) + '</span>' +
        '</button>';
    });

    if (docs.length > shown.length) {
      listHtml += '<div style="padding:16px 0 4px;text-align:center"><button class="btn" data-more-archive type="button">加载更多（余 ' + (docs.length - shown.length) + ' 份）</button></div>';
    }

    const monthChips = ['all'].concat(months.slice(0, 8)).map(function (m) {
      return '<button class="chip' + (m === month ? ' on' : '') + '" data-month="' + m + '" type="button">' + esc(m === 'all' ? '全部' : UI.monthLabel(m)) + '</button>';
    }).join('');

    /* 文件夹栏：全部 / 未归类 / 主文件夹（仅顶层，子文件夹进文件夹里看） / 自动归档 / ＋新建 */
    const folderChips = (function () {
      if (!state.docs.length && !state.folders.length) return '';
      const docCount = function (fid) {
      return folderDeepCount(fid);
    };
    const items =
        '<button class="fchip' + (fkey === 'all' ? ' on' : '') + '" data-folder="all" type="button">' +
        UI.icon('archive') + '全部<b>' + state.docs.length + '</b></button>' +
        '<button class="fchip' + (fkey === 'none' ? ' on' : '') + '" data-folder="none" type="button">' +
        UI.icon('inbox') + '未归类<b>' + unclassified + '</b></button>' +
        folderKids(null).map(function (f) {
          return '<button class="fchip' + (String(fkey) === String(f.id) ? ' on' : '') + '" data-folder="' + f.id + '" type="button">' +
            UI.icon('folder') + esc(f.name) + '<b>' + docCount(f.id) + '</b></button>';
        }).join('') +
        (unclassified ? '<button class="fchip auto" data-auto-archive type="button" title="按文件名自动归入名称关联的文件夹">' +
          UI.icon('spark') + '自动归档</button>' : '') +
        '<button class="fchip new" data-folder-new type="button">' + UI.icon('plus') + '新建文件夹</button>';
      return '<div class="folder-bar"><div class="folder-scroll">' + items + '</div></div>';
    })();

    const curFolder = fkey !== 'all' && fkey !== 'none' ? folderById(parseInt(fkey, 10)) : null;
    /* 面包屑路径：每一段都是可点击的蓝色链接，直接跳到对应文件夹 */
    const folderCrumb = curFolder
      ? folderChainIds(curFolder.id).map(function (fid, i, arr) {
          return '<button class="ft-crumb' + (i === arr.length - 1 ? ' cur' : '') + '" data-folder="' + fid + '" type="button">' +
            esc(folderById(fid).name) + '</button>';
        }).join('<span class="ft-sep">/</span>')
      : '';
    const folderTools = curFolder
      ? '<div class="folder-tools"><span class="ft-name">' + UI.icon('folder') +
        '<span class="ft-crumb-wrap">' + folderCrumb + '</span>' +
        '<b>' + folderDeepCount(curFolder.id) + ' 份</b></span>' +
        '<span class="ft-acts">' +
        (curFolder.parentId
          ? '<button class="ft-btn" data-folder-back="' + curFolder.parentId + '" type="button">‹ 返回上一级</button>'
          : '<button class="ft-btn" data-folder-back="all" type="button">‹ 返回全部</button>') +
        '<button class="ft-btn" data-folder-sub="' + curFolder.id + '" type="button">新建子文件夹</button>' +
        '<button class="ft-btn" data-folder-move="' + curFolder.id + '" type="button">移动</button>' +
        '<button class="ft-btn" data-folder-rename="' + curFolder.id + '" type="button">重命名</button>' +
        '<button class="ft-btn danger" data-folder-del="' + curFolder.id + '" type="button">删除</button>' +
        '</span></div>'
      : '';

    /* 子文件夹色块：显示在上级文件夹内部（Windows 式），用比主文件夹更浅的色块 */
    const subFoldersHtml = curFolder ? (function () {
      const kids = folderKids(curFolder.id);
      if (!kids.length) return '';
      return '<div class="section-title"><span>子文件夹</span><span class="count">' + kids.length + ' 个</span></div>' +
        '<div class="subfolder-grid">' +
        kids.map(function (f) {
          const deep = folderKids(f.id).length;
          const n = folderDeepCount(f.id);
          return '<button class="fsub' + (String(fkey) === String(f.id) ? ' on' : '') + '" data-folder="' + f.id + '" type="button">' +
            '<span class="fsub-ico">' + UI.icon('folder') + '</span>' +
            '<span class="fsub-name">' + esc(f.name) + '</span>' +
            '<span class="fsub-meta"><b>' + n + '</b> 份' + (deep ? ' · 含子文件夹' : '') + '</span>' +
            (deep ? '<span class="fsub-chev">' + UI.icon('chev') + '</span>' : '') +
            '</button>';
        }).join('') +
        '</div>';
    })() : '';

    return '<div class="topbar">' +
      '<div>' +
      '<p class="meta">共 ' + state.docs.length + ' 份 · 已用 ' + UI.fmtSize(totalBytes) + '</p>' +
      '<p class="sub">' + (state.archive.multi
        ? '多选模式：点文件勾选，一次归入同一个文件夹'
        : (state.archive.sort === 'fileDate' ? '按文件名日期新→旧' : '按归档时间新→旧')) + '</p>' +
      '</div>' +
      '<div class="topbar-actions">' +
      '<button class="icon-btn neu press toggle' + (state.archive.multi ? ' on' : '') + '" data-multi type="button" aria-label="多选文件" title="多选文件">' +
      UI.icon('menu') + '</button>' +
      '<button class="icon-btn neu press" data-import-open type="button" aria-label="导入文件" title="导入文件">' + UI.icon('upload') + '</button>' +
      '<button class="icon-btn neu press toggle' + (state.archive.sort === 'fileDate' ? ' on' : '') + '" data-sort type="button" aria-label="切换排序">' + UI.icon('sort') + '</button>' +
      '</div>' +
      '</div>' +
      folderChips +
      folderTools +
      subFoldersHtml +
      (state.docs.length ? '<div class="chip-scroll"><div class="chips" data-chips><span class="chip-bg"></span>' + monthChips + '</div></div>' : '') +
      '<div class="doc-list' + (state.archive.multi ? ' picking' : '') + '" style="margin-top:14px">' +
      (docs.length ? listHtml : emptyBlock(
        state.docs.length ? '这个文件夹还是空的' : '这里还没有文件',
        state.docs.length ? '归档时在「归档到文件夹」里选它，或点文件详情改归属' : '点右下角的加号，选取文件或拍照归档')) + '</div>' +
      (state.archive.multi
        ? '<div class="multi-bar neu"><span class="mb-count">已选 ' + state.archive.picked.length + ' 份</span>' +
          '<span class="mb-acts">' +
          '<button class="ft-btn" data-pick-all type="button">' + (state.archive.picked.length === docs.length && docs.length ? '全不选' : '全选') + '</button>' +
          '<button class="ft-btn primary" data-multi-move type="button"' + (state.archive.picked.length ? '' : ' disabled') + '>移动到文件夹</button>' +
          '<button class="ft-btn" data-multi-exit type="button">退出多选</button>' +
          '</span></div>'
        : '');
  }

  /* ---------- 记录 ---------- */

  function recordsHtml() {
    let docs = state.docs.slice();
    if (state.records.filter === 'abnormal') docs = docs.filter(isAbnormal);
    docs.sort(function (a, b) { return DB.compareDocs(a, b, 'archiveDate'); });
    const shown = docs.slice(0, state.records.visible);

    let rows = shown.map(function (d) {
      const abnormal = isAbnormal(d);
      const late = d.fileDate && d.archiveDate && d.fileDate > d.archiveDate;
      return '<button class="row-item neu press" data-edit="' + d.id + '" type="button">' +
        '<span class="r-name">' + esc(d.name) + '</span>' +
        '<span class="r-series">' + (seriesName(d.seriesId) ? '<span class="badge">' + esc(seriesName(d.seriesId)) + '</span>' : '') + '</span>' +
        '<span class="r-dates">' +
        '<span>归档 <b>' + esc(d.archiveDate || '—') + '</b></span>' +
        '<span>文件 <b>' + esc(d.fileDate || '未识别') + '</b></span>' +
        (late ? '<span class="tag-warn">文件日期晚于归档</span>' : '') +
        (!d.fileDate ? '<span class="tag-warn">待补录</span>' : '') +
        '</span>' +
        '</button>';
    }).join('');

    if (docs.length > shown.length) {
      rows += '<div style="padding:8px 0;text-align:center"><button class="btn" data-more-records type="button">加载更多（余 ' + (docs.length - shown.length) + ' 份）</button></div>';
    }

    const abnormalCount = state.docs.filter(isAbnormal).length;

    return '<div class="topbar"><div>' +
      '<p class="meta">归档日期与文件名日期对照</p>' +
      '<p class="sub">' + (abnormalCount ? abnormalCount + ' 份待核对' : '日期均可追溯') + '</p>' +
      '</div></div>' +
      '<div class="chip-scroll"><div class="chips" data-chips><span class="chip-bg"></span>' +
      '<button class="chip' + (state.records.filter === 'all' ? ' on' : '') + '" data-record-filter="all" type="button">全部</button>' +
      '<button class="chip' + (state.records.filter === 'abnormal' ? ' on' : '') + '" data-record-filter="abnormal" type="button">待核对 ' + abnormalCount + '</button>' +
      '</div></div>' +
      '<div class="rows" style="margin-top:14px">' + (docs.length ? rows : emptyBlock(
        state.records.filter === 'abnormal' ? '没有待核对的记录' : '这里还没有文件',
        state.records.filter === 'abnormal' ? '所有文件的归档日期与文件名日期都正常' : '归档文件后，双日期会在这里对照显示'
      )) + '</div>';
  }

  /* ---------- 课表 ---------- */

  const SCHEDULE_DAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
  const SCHEDULE_DAYS_CN = ['星期一', '星期二', '星期三', '星期四', '星期五', '星期六', '星期日'];
  const SCHEDULE_DEFAULT_KW = [
    '第1节', '第2节', '第3节', '第4节', '第5节', '第6节', '第7节', '第8节',
    '周一', '周二', '周三', '周四', '周五', '周六', '周日',
    '教室', '教学楼', '实验楼', '实训室', '会议室', '报告厅', '操场', '图书馆', '体育馆', '活动室'
  ];
  const CN_NUM = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10 };
  /* 编辑课程抽屉里五个模块对应的字段；值空表示按表头自动识别 */
  const SCHEDULE_FIELDS = [
    { key: 'period', label: '节次' },
    { key: 'name', label: '课程名称' },
    { key: 'room', label: '上课地点' },
    { key: 'className', label: '上课班级' },
    { key: 'teacher', label: '授课教师' }
  ];

  function defaultFieldKeywords() {
    const m = {};
    SCHEDULE_FIELDS.forEach(function (f) { m[f.key] = ''; });
    return m;
  }

  function escapeReg(s) {
    return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function weekdayIndex(iso) {
    const d = new Date(iso + 'T00:00:00');
    return (d.getDay() + 6) % 7;
  }

  /* 一周从周一开始：周条与日期换算都基于它 */
  function mondayOf(iso) {
    const d = new Date(iso + 'T00:00:00');
    d.setDate(d.getDate() - weekdayIndex(iso));
    return d;
  }
  function dateOffset(base, n) {
    const d = new Date(base.getTime());
    d.setDate(d.getDate() + n);
    return d;
  }
  function mdOf(d) {
    return (d.getMonth() + 1) + '月' + d.getDate() + '日';
  }

  function numFromCn(s) {
    if (!s) return '';
    if (/^\d+$/.test(s)) return parseInt(s, 10);
    if (s === '十') return 10;
    if (s.indexOf('十') >= 0) {
      const p = s.split('十');
      return (p[0] ? (CN_NUM[p[0]] || 1) : 1) * 10 + (p[1] ? (CN_NUM[p[1]] || 0) : 0);
    }
    return CN_NUM[s] || s;
  }

  function scheduleDocById(id) {
    for (let i = 0; i < state.docs.length; i++) {
      if (state.docs[i].id === id) return state.docs[i];
    }
    return null;
  }

  /* 课表来源只认当前系列（默认「课表」，名字可改） */
  function scheduleSeriesDocs() {
    const name = String(state.schedule.seriesName || '课表').trim();
    return state.docs.filter(function (d) { return seriesName(d.seriesId) === name; })
      .sort(function (a, b) { return String(b.archiveDate || '').localeCompare(String(a.archiveDate || '')); });
  }

  /* 当前正在看的周次：手动点过周次条就用那周，否则跟随教学周 */
  function currentScheduleWeek() {
    const sc = state.schedule;
    return sc.viewWeek || sc.week || 1;
  }

  /* 文件名含「第N周课表」的自动归到那一周；只在当前课表系列里找。
     全角数字先转半角，兼容「第13周课表信息 (50).xls」这类名字。 */
  function weekNamedDocs(week) {
    const n = parseInt(week, 10);
    if (!n || n < 1) return [];
    const re = new RegExp('第\\s*0?' + n + '\\s*周.{0,4}课表');
    return scheduleSeriesDocs().filter(function (d) {
      const name = String(d.name || '').replace(/[０-９]/g, function (c) {
        return String.fromCharCode(c.charCodeAt(0) - 65296);
      });
      return re.test(name);
    });
  }

  function scheduleSelectedDocs() {
    /* 命名命中当前周次的文件优先，没命中才用「选择文件」里勾的 */
    const auto = weekNamedDocs(currentScheduleWeek());
    if (auto.length) return auto;
    const allowed = scheduleSeriesDocs();
    const ids = {};
    allowed.forEach(function (d) { ids[d.id] = true; });
    return (state.schedule.docIds || []).map(scheduleDocById).filter(function (d) {
      return d && ids[d.id];
    });
  }

  function scheduleTextOf(d) {
    return [d.fullText, d.ocrText, d.note].filter(Boolean).join('\n');
  }

  /* 同一份课表在一次渲染里会被读好几次（提取、关键词行、周次范围），
     解析结果按「文件 id + 文本长度」缓存，避免反复切行、找表头 */
  const parsedCache = new Map();
  let kwRowsMemo = null;
  let maxWeekMemo = null;
  function scheduleParsed(d) {
    const text = scheduleTextOf(d);
    if (!text) return { lines: [], header: null, head: null };
    const key = d.id + '|' + text.length;
    const hit = parsedCache.get(key);
    if (hit) return hit;
    const lines = text.split(/\r?\n/);
    const header = scheduleHeaderMap(lines);
    const parsed = { lines: lines, header: header, head: header ? splitScheduleCells(lines[header.row]) : null };
    if (parsedCache.size >= 6) parsedCache.clear();
    parsedCache.set(key, parsed);
    return parsed;
  }
  function clearScheduleCache() {
    parsedCache.clear();
    kwRowsMemo = null;
    maxWeekMemo = null;
  }

  /* 周次区间：认「11-14」「第1-16周」「1-16周(单)」「单周/双周」。
     loose=true 表示值来自「周次」列，可以不带「周」字；否则必须是周次语义，
     免得把「第5-6节」当成教学周。 */
  function parseWeekRange(text, loose) {
    const t = String(text == null ? '' : text).replace(/\s/g, '');
    if (!t || t.length > 40) return null;
    const hasWeek = t.indexOf('周') >= 0;
    if (!loose && (!hasWeek || /节/.test(t))) return null;
    const single = /单周|单\)|（单）/.test(t);
    const double = /双周|双\)|（双）/.test(t);
    const parity = single ? 1 : (double ? 2 : 0);
    const span = t.match(/(\d{1,2})\s*[-~—至]\s*(\d{1,2})/);
    if (span) {
      const a = parseInt(span[1], 10);
      const b = parseInt(span[2], 10);
      if (a > 0 && b >= a && b <= 30) return { from: a, to: b, parity: parity };
    }
    /* 「1,3,5周」这种列举式：取首尾当区间 */
    if (/^[\d,，、]+周?$/.test(t)) {
      const nums = t.replace(/周$/, '').split(/[,，、]/)
        .map(function (x) { return parseInt(x, 10); })
        .filter(function (n) { return n > 0 && n <= 30; });
      if (nums.length) return { from: Math.min.apply(null, nums), to: Math.max.apply(null, nums), parity: parity };
    }
    const one = t.match(/第?(\d{1,2})周/);
    if (one) {
      const n = parseInt(one[1], 10);
      if (n > 0 && n <= 30) return { from: n, to: n, parity: parity };
    }
    return parity ? { from: 1, to: 30, parity: parity } : null;
  }
  function weekRangeOf(c) {
    const fields = c.fields || [];
    for (let i = 0; i < fields.length; i++) {
      if (!/周次|周数|起止周|上课周|单双周/.test(String(fields[i].label || ''))) continue;
      const r = parseWeekRange(fields[i].value, true);
      if (r) return r;
    }
    return parseWeekRange(c.dayText, false);
  }
  function courseInWeek(c, week) {
    if (!week) return true;
    if (c.weekSpan === undefined) c.weekSpan = weekRangeOf(c);
    const r = c.weekSpan;
    if (!r) return true;
    if (week < r.from || week > r.to) return false;
    if (r.parity === 1 && week % 2 === 0) return false;
    if (r.parity === 2 && week % 2 !== 0) return false;
    return true;
  }
  /* 课表里出现过的最大教学周，用来生成周次按键（没有就沿用当前周） */
  function scheduleMaxWeek(docs) {
    const key = docs.map(function (d) { return d.id; }).join(',');
    if (maxWeekMemo && maxWeekMemo.key === key) return maxWeekMemo.value;
    let max = 0;
    docs.forEach(function (d) {
      const p = scheduleParsed(d);
      const col = p.head ? headerColumn(p.head, ['上课周次', '周次', '起止周', '周数', '单双周']) : -1;
      p.lines.forEach(function (ln, idx) {
        if (p.header && idx === p.header.row) return;
        const s = String(ln || '').trim();
        if (!s || s.length > 2000) return;
        let src = s;
        if (col >= 0) {
          const cells = splitScheduleCells(s);
          src = cells[col] || '';
        }
        const r = parseWeekRange(src, col >= 0);
        if (r && r.to > max) max = r.to;
      });
    });
    maxWeekMemo = { key: key, value: Math.max(max, 1) };
    return maxWeekMemo.value;
  }
  function scheduleKeywordRowsCached(words) {
    const key = (state.schedule.docIds || []).join(',') + '#' + words.join('|');
    if (kwRowsMemo && kwRowsMemo.key === key) return kwRowsMemo.value;
    kwRowsMemo = { key: key, value: scheduleKeywordRows(words) };
    return kwRowsMemo.value;
  }

  /* 工号、学号、电话、邮箱等不进课表，避免把隐私信息显示或保存下来 */
  function isSchedulePrivateToken(t) {
    const s = String(t || '').trim();
    return /^[A-Za-z]\d{6,}$/.test(s) || /^\d{6,}$/.test(s) ||
      /^1\d{10}$/.test(s) || s.indexOf('@') >= 0;
  }
  /* 隐私栏目：表头本身点名了身份信息，整列既不进课件卡片也不进行面板 */
  function isSchedulePrivateHeader(label) {
    const t = String(label || '').replace(/\s/g, '');
    if (!t) return false;
    return /(?:教工号|工号|学号|身份证|出生日期|生日|性别|学历|学位|职称|婚姻|政治面貌|民族|籍贯|住址|家庭住址|电话|手机|邮箱|银行卡|账号|密码)/.test(t);
  }

  function formatPeriods(s) {
    const raw = String(s || '').trim();
    if (!raw) return '';
    if (/^\d+$/.test(raw)) {
      return raw.length === 1 ? raw : raw.charAt(0) + '-' + raw.charAt(raw.length - 1);
    }
    if (/^[一二三四五六七八九十]+$/.test(raw)) {
      const nums = raw.split('').map(numFromCn).map(Number);
      return nums.length === 1 ? String(nums[0]) : String(nums[0]) + '-' + String(nums[nums.length - 1]);
    }
    return String(numFromCn(raw));
  }

  /* 表格文件导出成 CSV（逗号分隔）。找到表头行后按列名取单元格，比按位置猜稳。 */
  function splitScheduleCells(line) {
    const s = String(line || '').trim();
    if (!s) return [];
    if (s.indexOf('\t') >= 0) return s.split(/\t+/).map(function (x) { return x.trim(); });
    if (s.indexOf(',') >= 0) return s.split(',').map(function (x) {
      return String(x).replace(/^["'\s]+|["'\s]+$/g, '').trim();
    });
    return s.split(/\s+/).map(function (x) { return x.trim(); });
  }

  function headerColumn(cells, words) {
    for (let i = 0; i < cells.length; i++) {
      const t = String(cells[i] || '').replace(/\s/g, '');
      for (let j = 0; j < words.length; j++) {
        if (t === words[j] || (words[j].length >= 4 && t.indexOf(words[j]) >= 0)) return i;
      }
    }
    return -1;
  }

  /* 用户手选的关键词 → 表格列号：先精确、再包含、最后短表头反向包含 */
  function columnByChoice(cells, choice) {
    const c = String(choice || '').replace(/\s/g, '');
    if (!c) return -1;
    let best = -1;
    let bestScore = 0;
    for (let i = 0; i < cells.length; i++) {
      const t = String(cells[i] || '').replace(/\s/g, '');
      if (!t) continue;
      let score = 0;
      if (t === c) score = 100;
      else if (t.indexOf(c) >= 0) score = 80 - Math.min(20, t.length - c.length);
      else if (c.indexOf(t) >= 0 && t.length >= 2) score = 60 - Math.min(20, c.length - t.length);
      if (score > bestScore) { bestScore = score; best = i; }
    }
    return best;
  }

  /* 返回 { row, period, name, room, className, teacher }：各栏目所在的列号。
     只有整行像表头（含独立的「授课教师」单元格、且没有星期/节次数据）才认。 */
  function scheduleHeaderMap(lines) {
    const weekRe = /周[一二三四五六日天]|星期[一二三四五六日天]/;
    const periodRe = /第\s*[一二三四五六七八九十\d]+\s*节|\d+\s*节/;
    for (let i = 0; i < lines.length && i < 20; i++) {
      const cells = splitScheduleCells(lines[i]);
      if (cells.length < 2) continue;
      const row = cells.join(' ');
      if (weekRe.test(row) || periodRe.test(row)) continue;
      const map = {
        row: i,
        teacher: headerColumn(cells, ['授课教师', '任课教师', '教师', '老师']),
        name: headerColumn(cells, ['课程名称', '开课课程', '课程', '课名', '科目']),
        room: headerColumn(cells, ['上课地点', '教室', '地点', '教学楼']),
        className: headerColumn(cells, ['上课班级', '班级', '教学班']),
        period: headerColumn(cells, ['节次', '课时'])
      };
      let known = 0;
      ['teacher', 'name', 'room', 'className', 'period'].forEach(function (k) {
        if (map[k] >= 0) known++;
      });
      if (known < 2) continue;
      return map;
    }
    return null;
  }

  /* 一行表格 + 同一张表的纵向表头 → 带分类标签的字段列表。
     标签直接取表头文字；用户手选的字段关键词覆盖其对应列的值。 */
  const SCHEDULE_LABELS = {
    period: '节次', name: '课程名称', room: '上课地点', className: '上课班级', teacher: '授课教师'
  };
  function headerKeyOf(label) {
    const t = String(label || '').replace(/\s/g, '');
    if (!t) return '';
    /* 「开课时间」里含有「课时」两字，不能误判成节次列 */
    if (/节次/.test(t) || (/课时/.test(t) && !/时间/.test(t))) return 'period';
    if (isNameHeader(t)) return 'name';
    if (/上课地点|教室|地点|教学楼|实训室|实验室/.test(t)) return 'room';
    if (/上课班级|班级|教学班/.test(t)) return 'className';
    if (/授课教师|任课教师|教师|老师/.test(t)) return 'teacher';
    if (/开课时间|上课时间|时间段|节次时间/.test(t)) return 'time';
    if (/^星期|星期$/.test(t)) return 'day';
    return '';
  }
  function isNameHeader(t) {
    return /课程名称|开课课程|课程名|课名|科目/.test(t) || t === '课程';
  }
  function cleanDisplayCell(v) {
    return String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  }
  /* 关键词标注：把用户选的关键词绑到具体表格列。
     先按表头名匹配（如「教室」→上课教室），再按数据行里的单元格值匹配
     （如教师姓名→授课教师、课程名→开课课程）。隐私列直接跳过。 */
  function keywordColumnMap(headCells, rows, keywords) {
    const hit = {};
    if (!headCells || !headCells.length) return hit;
    const marked = {};
    (rows || []).forEach(function (cells) {
      cells.forEach(function (cell, i) {
        if (i >= headCells.length) return;
        const v = cleanDisplayCell(cell);
        if (v && !isSchedulePrivateToken(v)) marked[v] = true;
      });
    });
    (keywords || []).forEach(function (kw) {
      const w = String(kw || '').trim();
      if (!w || isSchedulePrivateToken(w)) return;
      let col = -1;
      for (let i = 0; i < headCells.length; i++) {
        const h = cleanDisplayCell(headCells[i]);
        if (isSchedulePrivateHeader(h)) continue;
        if (h === w || (w.length >= 2 && h.indexOf(w) >= 0)) { col = i; break; }
      }
      if (col < 0 && marked[w]) {
        for (let i = 0; i < headCells.length; i++) {
          const h = cleanDisplayCell(headCells[i]);
          if (isSchedulePrivateHeader(h)) continue;
          const cellsWith = (rows || []).some(function (cells) {
            return cleanDisplayCell(cells[i]) === w;
          });
          if (cellsWith) { col = i; break; }
        }
      }
      if (col >= 0) hit[w] = col;
    });
    return hit;
  }

  function classifiedRowFields(rawCells, headCells, picked, kwMap) {
    const out = [];
    const markedCols = {};
    Object.keys(kwMap || {}).forEach(function (w) { markedCols[kwMap[w]] = true; });
    if (!headCells || !headCells.length) {
      SCHEDULE_FIELDS.forEach(function (f) {
        const v = cleanDisplayCell(picked && picked[f.key]);
        if (v) out.push({ label: SCHEDULE_LABELS[f.key], value: v, key: f.key, marked: false });
      });
      return out;
    }
    for (let i = 0; i < headCells.length; i++) {
      let label = cleanDisplayCell(headCells[i]);
      if (isSchedulePrivateHeader(label)) continue;
      let value = cleanDisplayCell(rawCells[i]);
      if (isSchedulePrivateToken(label)) label = '';
      if (isSchedulePrivateToken(value)) value = '';
      const key = headerKeyOf(label);
      if (key && picked && picked[key]) value = picked[key];
      if (!value) continue;
      if (!label) label = (key && SCHEDULE_LABELS[key]) || ('第' + (i + 1) + '列');
      out.push({ label: label, value: value, key: key, marked: !!markedCols[i] });
    }
    SCHEDULE_FIELDS.forEach(function (f) {
      const v = cleanDisplayCell(picked && picked[f.key]);
      if (!v) return;
      if (!out.some(function (x) { return x.key === f.key; })) {
        out.push({ label: SCHEDULE_LABELS[f.key], value: v, key: f.key, marked: false });
      }
    });
    return out;
  }
  function fallbackFields(c) {
    return SCHEDULE_FIELDS.map(function (f) {
      return { label: SCHEDULE_LABELS[f.key], value: cleanDisplayCell(c[f.key]), key: f.key };
    }).filter(function (f) {
      return f.value && f.value !== '—' && f.value !== '未标注教室' && f.value !== '未命名课程';
    });
  }

  /* 编辑抽屉五个下拉的选项：表头列名 + 现有关键词 + 常用叫法，隐私值不进下拉 */
  function scheduleFieldCandidates(fieldMap) {
    const seen = {};
    const out = [];
    function push(raw) {
      const w = String(raw || '').replace(/^\s+|\s+$/g, '');
      if (!w || w.length > 12 || isSchedulePrivateToken(w) || isSchedulePrivateHeader(w) || seen[w]) return;
      seen[w] = true;
      out.push(w);
    }
    SCHEDULE_FIELDS.forEach(function (f) { push(f.label); });
    ['节次', '课时', '课程名称', '开课课程', '课程', '课名', '科目', '上课地点', '教室', '地点',
      '上课班级', '班级', '教学班', '授课教师', '任课教师', '教师', '老师'].forEach(push);
    (state.schedule.keywords || []).forEach(push);
    scheduleSelectedDocs().forEach(function (d) {
      const lines = scheduleTextOf(d).split(/\r?\n/);
      const header = scheduleHeaderMap(lines);
      if (header) {
        splitScheduleCells(lines[header.row]).forEach(push);
        return;
      }
      lines.slice(0, 20).forEach(function (line) {
        const cells = splitScheduleCells(line);
        if (cells.length < 2 || cells.length > 12) return;
        if (!cells.every(function (c) { return String(c).length <= 12; })) return;
        if (cells.some(function (c) { return /节次|课时|课程|课名|科目|教室|地点|班级|教师|老师|开课/.test(c); })) {
          cells.forEach(push);
        }
      });
    });
    Object.keys(fieldMap || {}).forEach(function (k) { push(fieldMap[k]); });
    return out.slice(0, 36);
  }

  /* cleanCell 复用隐私过滤，单元格里出现工号/学号这类值直接当空。
     fieldMap 为编辑抽屉里手选的「字段 → 关键词」，空值沿用自动识别。 */
  /* opts.allDays: 选中关键词后要看整张表里该关键词的全部课程，不再只取当天 */
  function extractCourses(docs, keywords, dayIdx, fieldMap, opts) {
    const allDays = !!(opts && opts.allDays);
    const limit = (opts && opts.limit) || 12;
    const out = [];
    const dayA = SCHEDULE_DAYS[dayIdx];
    const dayB = SCHEDULE_DAYS_CN[dayIdx];
    const kws = (keywords && keywords.length) ? keywords : SCHEDULE_DEFAULT_KW;
    const periodRe = /第\s*([一二三四五六七八九十\d]+)\s*节/;
    const compactPeriodRe = /(?:周[一二三四五六日天]|星期[一二三四五六日天])\s*([0-9一二三四五六七八九十]{1,4})\s*节/;
    const roomRe = /([\u4e00-\u9fa5A-Za-z0-9]{1,10}(?:教室|教学楼|实验楼|实训室|会议室|报告厅|操场|图书馆|体育馆|活动室|楼|馆|厅|室)\d{0,4}[\u4e00-\u9fa5A-Za-z0-9]{0,6})/;
    const roomWordRe = /(?:教室|教学楼|实验楼|实训室|会议室|报告厅|操场|图书馆|体育馆|活动室|楼|馆|厅|室)/;
    const classRe = /[\u4e00-\u9fa5A-Za-z0-9]{1,10}班\d{0,3}/;
    const anyDayRe = /周[一二三四五六日天]|星期[一二三四五六日天]/;
    const teacherLabelRe = /^(?:授课教师|任课教师|教师|老师)\s*[:：]?\s*(.*)$/;
    const cleanCell = function (x) {
      return String(x || '').replace(periodRe, '').replace(compactPeriodRe, '')
        .replace(anyDayRe, '').trim();
    };

    docs.forEach(function (d) {
      const parsed = scheduleParsed(d);
      const lines = parsed.lines;
      if (!lines.length) return;
      const header = parsed.header;
      const headCells = parsed.head;
      /* 先用整张表的数据行建立「关键词 → 列号」，值型关键词也能定位到列 */
      const allRows = lines.map(function (ln, idx) {
        return (header && idx === header.row) ? null : splitScheduleCells(ln);
      }).filter(function (r) { return r && r.length; });
      const kwMap = keywordColumnMap(headCells, allRows, kws);
      lines.forEach(function (line, lineIdx) {
        if (header && lineIdx === header.row) return;
        const s = line.trim();
        /* 原表列多时一行可能超过 300 字，不能用旧上限把整行丢掉 */
        if (!s || s.length > 2000) return;
        const dayHit = s.indexOf(dayA) >= 0 || s.indexOf(dayB) >= 0;
        /* 只取当天时，带别的星期字样的行直接跳过；关键词视图则保留所有日期 */
        if (!allDays && !dayHit && anyDayRe.test(s)) return;

        const rawCells = splitScheduleCells(s);
        /* 手选关键词优先：表头有这一列就取该列；否则认行内「关键词 值」 */
        function fieldCell(key) {
          const choice = fieldMap && String(fieldMap[key] || '').trim();
          if (!choice || choice === 'auto') return '';
          function safe(v) {
            const t = cleanCell(v);
            return (t && !isSchedulePrivateToken(t)) ? t : '';
          }
          if (headCells) {
            const col = columnByChoice(headCells, choice);
            if (col >= 0) {
              const v = safe(rawCells[col]);
              if (v) return v;
            }
          }
          const labelRe = new RegExp('^' + escapeReg(choice) + '\\s*[:：]?\\s*(.*)$');
          for (let i = 0; i < rawCells.length; i++) {
            const cell = cleanCell(rawCells[i]);
            const m = cell.match(labelRe);
            if (!m) continue;
            const v = m[1] ? safe(m[1]) : safe(rawCells[i + 1]);
            if (v) return v;
          }
          return '';
        }
        const picked = {
          period: fieldCell('period'),
          name: fieldCell('name'),
          room: fieldCell('room'),
          className: fieldCell('className'),
          teacher: fieldCell('teacher')
        };

        const pm = s.match(periodRe);
        const cm = pm ? null : s.match(compactPeriodRe);
        const period = formatPeriods(pm ? pm[1] : (cm ? cm[1] : picked.period));
        /* 关键词既可以是行内词，也可以是表头列名：选中列名时该列有值即算命中 */
        const kwColumnHit = headCells ? kws.some(function (k) {
          if (!k) return false;
          const col = columnByChoice(headCells, k);
          if (col < 0) return false;
          const v = cleanCell(rawCells[col]);
          return !!(v && !isSchedulePrivateToken(v));
        }) : false;
        const hit = period || picked.name || picked.room || picked.className || picked.teacher || kwColumnHit ||
          kws.some(function (k) { return k && s.indexOf(k) >= 0; });
        if (!hit) return;

        let cells = rawCells.slice();
        /* 有表头就按列取栏目，取不到的列留空由后面的正则兜底 */
        let headerTeacher = '';
        let headerName = '';
        let headerRoom = '';
        let headerClass = '';
        let headerPeriod = '';
        if (header) {
          headerTeacher = header.teacher >= 0 ? cleanCell(cells[header.teacher]) : '';
          headerName = header.name >= 0 ? cleanCell(cells[header.name]) : '';
          headerRoom = header.room >= 0 ? cleanCell(cells[header.room]) : '';
          headerClass = header.className >= 0 ? cleanCell(cells[header.className]) : '';
          headerPeriod = header.period >= 0 ? cleanCell(cells[header.period]) : '';
        }

        cells = cells.map(cleanCell)
          .filter(function (x) { return x && !isSchedulePrivateToken(x); })
          .filter(Boolean);

        let room = picked.room || (headerRoom && !isSchedulePrivateToken(headerRoom) ? headerRoom : '');
        let roomIdx = -1;
        cells.forEach(function (c, i) {
          if (!roomWordRe.test(c)) return;
          if (!room || (/\d/.test(c) && !/\d/.test(room))) { room = c; roomIdx = i; }
        });
        if (roomIdx >= 0) cells.splice(roomIdx, 1);
        if (!room) {
          const rm = s.match(roomRe);
          if (rm) room = rm[1];
        }

        let className = picked.className || (headerClass && !isSchedulePrivateToken(headerClass) ? headerClass : '');
        if (!className) {
          for (let i = 0; i < cells.length; i++) {
            const m = cells[i].match(classRe);
            if (m) { className = m[0]; cells.splice(i, 1); break; }
          }
        }

        /* 教师：手选/表头列优先；没有表头时认行内「授课教师：姓名」 */
        let teacher = picked.teacher || (headerTeacher && !isSchedulePrivateToken(headerTeacher) ? headerTeacher : '');
        if (!teacher) {
          for (let i = 0; i < cells.length; i++) {
            const m = cells[i].match(teacherLabelRe);
            if (!m) continue;
            teacher = m[1] || cells[i + 1] || '';
            cells.splice(i, m[1] ? 1 : 2);
            if (isSchedulePrivateToken(teacher) || /^(?:授课教师|任课教师|教师|老师)$/.test(teacher)) teacher = '';
            break;
          }
        }

        let name = picked.name || (headerName && !isSchedulePrivateToken(headerName) ? headerName : '');
        if (!name && headerTeacher && teacher) {
          cells = cells.filter(function (c) { return c !== teacher; });
        }
        if (!name) {
          cells.forEach(function (c) {
            if (!/[\u4e00-\u9fa5]/.test(c)) return;
            const v = c.replace(/^[在:：\s\-—·、,，]+|[在:：\s\-—·、,，]+$/g, '').trim();
            if (v.length > name.length) name = v;
          });
        }
        if (!name && !room && !className) return;
        const rowFields = classifiedRowFields(rawCells, headCells, picked, kwMap);
        /* 逐关键词记录这一行是否命中：表头型关键词看该列是否有值，
           值型关键词看该列值是否包含它；没有表头时退回行内文字匹配。 */
        const hits = kws.filter(function (k) {
          const w = String(k || '').trim();
          if (!w || isSchedulePrivateToken(w)) return false;
          const col = kwMap[w];
          if (col != null) {
            const v = cleanDisplayCell(rawCells[col]);
            if (!v || isSchedulePrivateToken(v)) return false;
            const byHeader = headCells && columnByChoice(headCells, w) >= 0;
            return byHeader ? true : v.indexOf(w) >= 0;
          }
          return s.indexOf(w) >= 0;
        });
        out.push({
          period: period || formatPeriods(headerPeriod) || '—',
          name: name || '未命名课程',
          room: room || '未标注教室',
          className: className,
          teacher: teacher,
          fields: rowFields,
          hits: hits,
          docId: d.id
        });
      });
    });
    return out.slice(0, limit);
  }

  function scheduleFilePreviewHtml(docs, previewId, seriesNameText) {
    if (!docs.length) {
      return emptyBlock('「' + esc(seriesNameText || '课表') + '」系列里还没有文件',
        '点「原文件放大」右侧的「选择文件」，加入课表文件');
    }
    /* 自动匹配换了文件后，旧 previewId 可能不在当前列表里，不能拿它预览 */
    const d = docs.filter(function (x) { return x.id === previewId; })[0] || docs[0];
    const kind = Parser.kindOf(d.name);
    /* 图片、PDF 才有得看：其余格式（xls、docx…）只留一行说明，模块按文字高度收起，
       不再撑出一个 260px 的空框等人点 */
    const canInline = kind === 'image' || kind === 'pdf';
    return '<div class="sched-file neu' + (canInline ? '' : ' plain') + '">' +
      '<div class="sf-head"><span class="icon-box ' + kind + '">' + UI.icon(UI.kindIcon(kind)) + '</span>' +
      '<span class="sf-name">' + esc(d.name) + '</span>' +
      '<button class="btn" data-sched-zoom="' + d.id + '" type="button">' + UI.icon('search') + '放大查看</button></div>' +
      '<div class="sf-stage' + (canInline ? '' : ' compact') + '" id="schedStage" data-doc="' + d.id + '">' +
      (canInline ? '<div class="sf-empty">载入中…</div>' : '<div class="sf-empty">这种格式不能内嵌预览，点「放大查看」用系统应用打开</div>') +
      '</div></div>' +
      '<div class="sched-docbar">' + docs.map(function (x) {
        return '<button class="sdoc' + (x.id === d.id ? ' on' : '') + '" data-sched-pick="' + x.id + '" type="button">' +
          esc(x.name) + '</button>';
      }).join('') + '</div>';
  }

  /* 当前选中的关键词集合：被删掉的一律剔除，全不选表示不筛选 */
  function currentScheduleKeywords() {
    const list = (state.schedule.keywords || []).filter(function (k) { return !!String(k || '').trim(); });
    return (state.schedule.activeKeywords || []).filter(function (k) { return list.indexOf(k) >= 0; });
  }
  function currentScheduleKeyword() {
    return currentScheduleKeywords()[0] || '';
  }
  /* 当前查看的那一天：没手动点过就是今天 */
  function scheduleDayIndex(todayStr) {
    const i = state.schedule.day;
    return (i == null || i < 0 || i > 6) ? weekdayIndex(todayStr) : i;
  }

  /* 手动编辑或历史数据没有 hits 时，在分类字段和显示值里兜底匹配 */
  function courseTextMatchesKeyword(c, w) {
    const fields = (c.fields && c.fields.length) ? c.fields : fallbackFields(c);
    const inFields = fields.some(function (f) {
      return String(f.label || '').indexOf(w) >= 0 || String(f.value || '').indexOf(w) >= 0;
    });
    if (inFields) return true;
    return [c.name, c.room, c.className, c.teacher, c.period]
      .some(function (v) { return String(v || '').indexOf(w) >= 0; });
  }

  /* 多选取交集：每个选中的关键词都要命中这一节课 */
  function courseMatchesKeywords(c, kws) {
    const list = (kws || []).filter(function (k) { return !!String(k || '').trim(); });
    if (!list.length) return true;
    if (c.hits && c.hits.length) {
      return list.every(function (k) { return c.hits.indexOf(k) >= 0; });
    }
    return list.every(function (k) { return courseTextMatchesKeyword(c, k); });
  }

  /* 某一天、某一周的课程：自动提取 + 关键词命中行 + 手动覆盖 + 周次过滤。
     课表页和首页「今日课表」都走这一份，两边不会各算一套。 */
  function coursesFor(dayIdx, week, docs) {
    const sc = state.schedule;
    const activeKws = currentScheduleKeywords();
    const kwMode = activeKws.length > 0;

    /* 选中关键词时直接展示原表里命中这些关键词的横向行，
       数据和「查看原表」面板同源，避免两边各算一份对不上。
       表头识别不出来时退回按当天提取的结果，只做关键词筛选。 */
    const view = kwMode ? keywordRowsView(scheduleKeywordRowsCached(activeKws), dayIdx, activeKws) : null;
    /* 这一天手动改过课程时以手改为准，不再用原表行覆盖 */
    const manual = !sc.useAuto && !!(((sc.courses || {})[dayIdx]) || []).length;
    const rowMode = !!(view && view.cols.length && !manual);
    let courses;
    if (rowMode) {
      courses = view.courses;
    } else {
      const auto = extractCourses(docs, sc.keywords, dayIdx, sc.fieldKeywords);
      const base = sc.useAuto ? auto : (((sc.courses || {})[dayIdx]) || auto);
      courses = kwMode ? base.filter(function (c) { return courseMatchesKeywords(c, activeKws); }) : base;
    }
    /* 按选中周次过滤；一条都对不上时宁可全列出来，也不给空白页 */
    const inWeek = courses.filter(function (c) { return courseInWeek(c, week); });
    const weekEmpty = courses.length > 0 && inWeek.length === 0;
    if (inWeek.length) courses = inWeek;
    /* 关键词命中行里混着整周各天的课：只留选中这一天的，
       其余日期的课回到各自日期（点上方周条切换），不在当天列表里堆着 */
    const otherDayCount = rowMode
      ? courses.filter(function (c) { return !c.today; }).length : 0;
    if (rowMode) courses = courses.filter(function (c) { return c.today; });

    return { courses: courses, rowMode: rowMode, weekEmpty: weekEmpty, otherDayCount: otherDayCount, kwMode: kwMode, activeKws: activeKws };
  }

  /* 课表页：周条选日期、周次按键选周，课程按「选中日 + 选中周」过滤 */
  function scheduleHtml(todayStr) {
    const sc = state.schedule;
    const curWeek = (sc.week == null || sc.week === '') ? 1 : sc.week;
    const week = currentScheduleWeek();
    const docs = scheduleSelectedDocs();
    const autoDocs = weekNamedDocs(week);
    const todayIdx = weekdayIndex(todayStr);
    const dayIdx = sc.day == null ? todayIdx : sc.day;
    const isToday = dayIdx === todayIdx;
    const sameAsToday = isToday && week === curWeek;
    const monday = mondayOf(todayStr);
    const dayDate = dateOffset(monday, dayIdx);

    const picked = coursesFor(dayIdx, week, docs);
    const courses = picked.courses;
    const rowMode = picked.rowMode;
    const weekEmpty = picked.weekEmpty;
    const otherDayCount = picked.otherDayCount;
    const kwMode = picked.kwMode;
    const activeKws = picked.activeKws;

    const courseHtml = courses.length
      ? (rowMode
        ? courses.map(function (c, i) { return kwCourseCardHtml(c, i, sameAsToday); }).join('')
        : courses.map(function (c, i) {
          const allFields = (c.fields && c.fields.length ? c.fields : fallbackFields(c))
            .filter(function (f) {
              const label = String(f.label || '');
              if (f.key === 'period' || label === '课程名称') return false;
              if (/节次|课时|开课时间|星期|周次/.test(label)) return false;
              if (isSchedulePrivateHeader(label) || isSchedulePrivateToken(f.value)) return false;
              return true;
            });
          /* 关键词标注的栏目排前面，并把关键词词本身带上，方便和上方 chip 对照 */
          const fields = allFields.slice().sort(function (a, b) {
            return (b.marked ? 1 : 0) - (a.marked ? 1 : 0);
          });
          const fieldHtml = fields.length
            ? '<span class="sc-fields">' + fields.map(function (f) {
                return '<span class="sc-field' + (f.marked ? ' marked' : '') + '">' +
                  '<em>' + esc(String(f.label)) + '</em>' +
                  '<span>' + esc(String(f.value)) + '</span></span>';
              }).join('') + '</span>'
            : '';
          return '<div class="sched-course neu">' +
            '<span class="sc-period">' + (/^\d/.test(String(c.period)) ? '第 ' + esc(String(c.period)) + ' 节' : esc(String(c.period))) + '</span>' +
            '<span class="sc-main"><b>' + esc(String(c.name)) + '</b>' +
            fieldHtml + '</span>' +
            '<span class="sc-no">' + (i + 1) + '</span>' +
            '</div>';
        }).join(''))
      : emptyBlock(kwMode
        ? (otherDayCount ? SCHEDULE_DAYS[dayIdx] + '没有这门课' : '没有找到对应的课程行')
        : SCHEDULE_DAYS[dayIdx] + '没有课', docs.length
        ? (kwMode
          ? (otherDayCount
            ? '关键词「' + esc(activeKws.join(' + ')) + '」在' + SCHEDULE_DAYS[dayIdx] +
              '没有命中，其他日期还有 ' + otherDayCount + ' 节，点上方日期条切过去看'
            : '关键词「' + esc(activeKws.join(' + ')) + '」在原表里没有命中任何行，点「查看原表」核对表头写法')
          : '点「编辑课程」手动填写，或检查关键词设置')
        : '先点「原文件放大」右侧的「选择文件」加入课表');

    const dayWord = sameAsToday ? '今日' : '当天';
    const countText = rowMode
      ? (courses.length ? dayWord + ' ' + courses.length + ' 节' : dayWord + '无课')
      : courses.length + ' 节 · ' + (kwMode ? '关键词「' + activeKws.join(' + ') + '」' : (sc.useAuto ? '自动提取' : '手动编辑'));

    /* 周条：本周 7 天的日期与星期，今天默认放大高亮 */
    let daysHtml = '';
    for (let i = 0; i < 7; i++) {
      const d = dateOffset(monday, i);
      daysHtml += '<button class="sw-day' + (i === dayIdx ? ' sel' : '') + (i === todayIdx ? ' today' : '') +
        '" data-sched-day="' + i + '" type="button" aria-pressed="' + (i === dayIdx ? 'true' : 'false') +
        '" aria-label="' + SCHEDULE_DAYS[i] + ' ' + mdOf(d) + (i === todayIdx ? ' 今天' : '') + '">' +
        '<em>' + SCHEDULE_DAYS[i].slice(1) + '</em><b>' + d.getDate() + '</b></button>';
    }
    const maxWeek = Math.min(30, Math.max(scheduleMaxWeek(docs), curWeek, week));
    let weekChips = '<button class="wk-chip cur" data-sched-week-pick="' + curWeek +
      '" type="button" title="当前教学周">本周</button>';
    for (let w = 1; w <= maxWeek; w++) {
      weekChips += '<button class="wk-chip' + (w === week ? ' on' : '') + '" data-sched-week-pick="' + w +
        '" type="button" aria-pressed="' + (w === week ? 'true' : 'false') + '">' + w + '</button>';
    }

    /* 两个折叠面板并排：周次在左、关键词在右，点开谁谁在下方铺一整行。
       收起时只留「第 N 周」「当前词」，顶栏腾出来，课表主体上移。 */
    const kwOpen = !!(sc.folds && sc.folds.kw);
    const wkOpen = !!(sc.folds && sc.folds.week);
    const kwCurText = activeKws.length ? activeKws.join(' + ')
      : ((sc.keywords || []).length ? '未选取' : '未设置');
    const foldsHtml = '<div class="sched-folds' + (kwOpen ? ' kw-open' : '') + (wkOpen ? ' wk-open' : '') + '">' +
      '<div class="wk-fold' + (wkOpen ? ' open' : '') + '">' +
      '<button class="wk-fold-head" data-sched-week-fold type="button" aria-expanded="' + (wkOpen ? 'true' : 'false') +
      '" aria-controls="schedWeekLine" title="展开/收起周次">' +
      '<span class="kf-title">周次</span>' +
      '<span class="kf-cur">第 ' + esc(String(week)) + ' 周</span>' +
      '<i class="kf-chev">' + UI.icon('chev') + '</i></button>' +
      '</div>' +
      '<div class="kw-fold' + (kwOpen ? ' open' : '') + '">' +
      '<button class="kw-fold-head" data-sched-kw-fold type="button" aria-expanded="' + (kwOpen ? 'true' : 'false') +
      '" aria-controls="schedKwLine" title="展开/收起关键词">' +
      '<span class="kf-title">关键词</span>' +
      '<span class="kf-cur">' + esc(kwCurText) + '</span>' +
      '<i class="kf-chev">' + UI.icon('chev') + '</i></button>' +
      '</div>' +
      '<div class="wk-strip week-strip" id="schedWeekLine" role="group" aria-label="按周次查看课程">' +
      '<div class="ws-scroll">' + weekChips + '</div></div>' +
      '<div class="sched-kwline" id="schedKwLine">' +
      (sc.keywords || []).slice(0, 14).map(function (k, i) {
        const on = activeKws.indexOf(k) >= 0;
        return '<button class="kw-chip' + (on ? ' on' : '') + '" data-sched-kw-pick="' +
          esc(String(k)) + '" data-kw-index="' + i + '" type="button" aria-pressed="' +
          (on ? 'true' : 'false') + '" title="点击选中/取消，横向拖动可排序">' + esc(String(k)) + '</button>';
      }).join('') +
      '<button class="kw-chip add" data-sched-kw type="button">＋ 编辑关键词</button>' +
      '</div></div>';

    return '<div class="topbar"><div>' +
      '<p class="meta">课表 · ' + esc(todayStr) + '</p>' +
      '</div></div>' +
      '<div class="sched-hero neu">' +
      '<div class="sh-top"><div class="sh-main">' +
      '<b class="sh-day">' + SCHEDULE_DAYS[dayIdx] + '</b>' +
      '<span class="sh-date">' + mdOf(dayDate) + '</span>' +
      (isToday ? '<i class="sh-today">今天</i>' : '') +
      '</div>' +
      '<button class="sh-week' + (week === curWeek ? '' : ' off') + '" data-sched-week type="button" title="编辑当前教学周" aria-label="编辑当前教学周">第 ' +
      esc(String(curWeek)) + ' 周<i class="sh-week-ico" aria-hidden="true">' + UI.icon('edit') + '</i></button>' +
      '</div>' +
      '<div class="sw-days">' + daysHtml + '</div>' +
      '<p class="sw-range">' + mdOf(monday) + ' - ' + mdOf(dateOffset(monday, 6)) + '</p>' +
      '</div>' +
      foldsHtml +
      '<div class="section-title"><span>' + esc(sameAsToday ? '今日课程' : SCHEDULE_DAYS[dayIdx] + ' · 第 ' + week + ' 周') + '</span><span class="title-side">' +
      '<span class="count">' + esc(countText) + '</span>' +
      (kwMode ? '<button class="section-link" data-sched-kw-rows type="button" title="查看选中关键词对应的原始表格行">查看原表' + UI.icon('chev') + '</button>' : '') +
      '</span></div>' +
      (weekEmpty ? '<p class="sched-weekhint">这一天的课周次对不上第 ' + week +
        ' 周，先按全部列出；点上方「周次」改成实际教学周即可对上</p>' : '') +
      '<div class="sched-list' + (rowMode ? ' kwc-list' : '') + '">' + courseHtml + '</div>' +
      '<div class="sched-actions">' +
      '<button class="btn" data-sched-edit type="button">' + UI.icon('edit') + '编辑课程</button>' +
      '<button class="btn' + (sc.useAuto ? '' : ' primary') + '" data-sched-mode type="button">' + (sc.useAuto ? '切换到手动编辑' : '直接使用提取结果') + '</button>' +
      '</div>' +
      '<div class="section-title"><span>原文件放大</span><span class="title-side"><span class="count">' + esc(sc.seriesName) + ' 系列 · ' + docs.length + ' 份' +
      (autoDocs.length ? ' · 第 ' + week + ' 周自动匹配' : ' · 未匹配第 ' + week + ' 周，用已选文件') + '</span>' +
      '<button class="section-link" data-sched-docs type="button" title="改系列名或勾选课表文件">选择文件' + UI.icon('chev') + '</button>' +
      '</span></div>' +
      scheduleFilePreviewHtml(docs, sc.previewId, sc.seriesName);
  }

  async function mountSchedulePreview(section) {
    const stage = section.querySelector('#schedStage');
    if (!stage) return;
    const id = parseInt(stage.getAttribute('data-doc'), 10);
    const d = await DB.getDocument(id);
    if (!d || !d.blob) { stage.innerHTML = '<div class="sf-empty">这份文件没有可预览的内容</div>'; return; }
    const kind = Parser.kindOf(d.name);
    if (kind === 'image') {
      if (state.schedule.objUrl) URL.revokeObjectURL(state.schedule.objUrl);
      const url = URL.createObjectURL(d.blob);
      state.schedule.objUrl = url;
      stage.innerHTML = '<img class="sf-img" src="' + url + '" alt="' + esc(d.name) + '">';
      return;
    }
    if (kind === 'pdf' && window.pdfjsLib) {
      try {
        const buf = await d.blob.arrayBuffer();
        const pdf = await window.pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise;
        const page = await pdf.getPage(1);
        const base = page.getViewport({ scale: 1 });
        const scale = Math.min(2, Math.max(0.8, (stage.clientWidth - 24) / base.width));
        const vp = page.getViewport({ scale: scale });
        const canvas = document.createElement('canvas');
        canvas.className = 'sf-canvas';
        canvas.width = Math.floor(vp.width);
        canvas.height = Math.floor(vp.height);
        stage.innerHTML = '';
        stage.appendChild(canvas);
        await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
      } catch (e) {
        stage.innerHTML = '<div class="sf-empty">这份 PDF 暂时无法内嵌，点「放大查看」打开</div>';
      }
      return;
    }
    stage.innerHTML = '<div class="sf-empty">这种格式不能内嵌预览，点「放大查看」用系统应用打开</div>';
  }

  async function openScheduleDocPicker() {
    function listHtml(name) {
      const allowed = state.docs.filter(function (d) { return seriesName(d.seriesId) === name; })
        .sort(function (a, b) { return String(b.archiveDate || '').localeCompare(String(a.archiveDate || '')); });
      if (!allowed.length) {
        return emptyBlock('「' + esc(name) + '」系列里还没有文件', '改系列名，或先在归档里建一个同名系列');
      }
      const picked = (state.schedule.docIds || []).map(String);
      const autoIds = {};
      weekNamedDocs(currentScheduleWeek()).forEach(function (d) { autoIds[d.id] = true; });
      return allowed.map(function (d) {
        const kind = Parser.kindOf(d.name);
        return '<label class="pick-row neu"><input type="checkbox" value="' + d.id + '"' + (picked.indexOf(String(d.id)) >= 0 ? ' checked' : '') + '>' +
          '<span class="icon-box ' + kind + '">' + UI.icon(UI.kindIcon(kind)) + '</span>' +
          '<span class="pr-main"><b>' + esc(d.name) + '</b><small>' + esc(d.archiveDate || '') + ' · ' + esc(UI.fmtSize(d.size || 0)) +
          (autoIds[d.id] ? ' · 第 ' + currentScheduleWeek() + ' 周自动匹配' : '') + '</small></span></label>';
      }).join('');
    }

    UI.openDrawer('选择课表文件',
      '<p class="drawer-hint">只显示当前系列里的文件。文件名含「第 N 周课表」的会按周次自动启用；没匹配到时才用下面勾选的文件。隐私字段不参与提取。</p>' +
      '<div class="sched-series-row"><input class="input" id="schedSeriesInput" value="' + esc(state.schedule.seriesName || '课表') + '" aria-label="课表系列名">' +
      '<button class="btn" data-sched-series-apply type="button">应用</button></div>' +
      '<div id="schedPickList">' + listHtml(state.schedule.seriesName || '课表') + '</div>' +
      '<div class="drawer-foot"><button class="btn" data-sched-pick-clear type="button">清空选择</button>' +
      '<button class="btn primary" data-sched-pick-save type="button">保存</button></div>',
      function (body) {
        const input = body.querySelector('#schedSeriesInput');
        const listWrap = body.querySelector('#schedPickList');
        const current = function () { return (input.value || '').trim() || '课表'; };
        body.onclick = async function (e) {
          if (e.target.closest('[data-sched-series-apply]')) {
            listWrap.innerHTML = listHtml(current());
            return;
          }
          if (e.target.closest('[data-sched-pick-clear]')) {
            UI.$$('input[type="checkbox"]', listWrap).forEach(function (c) { c.checked = false; });
            return;
          }
          if (e.target.closest('[data-sched-pick-save]')) {
            const ids = UI.$$('input[type="checkbox"]:checked', listWrap).map(function (c) { return parseInt(c.value, 10); });
            state.schedule.seriesName = current();
            state.schedule.docIds = ids;
            state.schedule.courses = {};
            if (ids.indexOf(state.schedule.previewId) < 0) state.schedule.previewId = ids[0] || null;
            await saveSchedule();
            UI.closeDrawer();
            await render('schedule');
            UI.toast('课表文件已更新', 'ok');
          }
        };
      });
  }

  /* 点课表关键词：把课表文件里含这个词的表格行按表头对齐，放大到屏幕中央。
     关键词正好是表头列名（如「授课教师」）时，列出该列所有数据行。 */
  /* 选中关键词 → 原表横向行。和「查看原表」面板共用同一套取数逻辑，
     保证卡片里看到的行就是表格里的那一行，不再各算一份。 */
  function scheduleKeywordRows(words) {
    const list = (Array.isArray(words) ? words : [words])
      .map(function (w) { return String(w || '').trim(); })
      .filter(function (w) { return w && !isSchedulePrivateToken(w); });
    const out = { head: [], rows: [], colOf: {} };
    const docs = scheduleSelectedDocs();
    if (!list.length || !docs.length) return out;
    docs.forEach(function (d) {
      const parsed = scheduleParsed(d);
      const lines = parsed.lines;
      const header = parsed.header;
      if (header && !out.head.length) out.head = parsed.head.slice();
      const dataRows = [];
      lines.forEach(function (line, idx) {
        if (header && idx === header.row) return;
        const s = String(line || '').trim();
        if (!s || s.length > 2000) return;
        const cells = splitScheduleCells(s);
        if (!cells.some(function (c) { return String(c || '').trim(); })) return;
        dataRows.push(cells);
      });
      const colOf = {};
      const headerWord = {};
      list.forEach(function (w) {
        let col = -1;
        let byHeader = false;
        out.head.forEach(function (h, i) {
          if (col >= 0) return;
          const t = cleanDisplayCell(h);
          if (!t || isSchedulePrivateHeader(t)) return;
          if (t === w || (w.length >= 2 && t.indexOf(w) >= 0)) { col = i; byHeader = true; }
        });
        if (col < 0) {
          out.head.forEach(function (h, i) {
            if (col >= 0) return;
            const t = cleanDisplayCell(h);
            if (!t || isSchedulePrivateHeader(t)) return;
            if (dataRows.some(function (c) { return cleanDisplayCell(c[i]) === w; })) col = i;
          });
        }
        colOf[w] = col;
        headerWord[w] = byHeader;
        if (col >= 0 && out.colOf[w] == null) out.colOf[w] = col;
      });
      dataRows.forEach(function (cells) {
        const ok = list.every(function (w) {
          const col = colOf[w];
          if (col >= 0) {
            const v = cleanDisplayCell(cells[col]);
            if (!v || isSchedulePrivateToken(v)) return false;
            /* 表头型关键词：该列有值即算命中；值型关键词：该列要包含这个词 */
            return headerWord[w] ? true : v.indexOf(w) >= 0;
          }
          return cells.some(function (c) { return String(c || '').indexOf(w) >= 0; });
        });
        if (ok) out.rows.push(cells);
      });
    });
    return out;
  }

  /* 把原表行转成卡片数据：每列「表头：值」原样保留，隐私列整列剔除 */
  function keywordRowsView(kwRows, dayIdx, activeKws) {
    const cols = [];
    (kwRows.head || []).forEach(function (h, i) {
      const label = cleanDisplayCell(h);
      if (!label) return;
      if (isSchedulePrivateHeader(label) || isSchedulePrivateToken(label)) return;
      cols.push({ i: i, label: label, key: headerKeyOf(label) });
    });
    const markedCols = {};
    (activeKws || []).forEach(function (w) {
      const col = kwRows.colOf[w];
      if (col != null) markedCols[col] = true;
    });
    /* 「周四 56节」「第5-6节」「5-6」都要能还原成节次 */
    function periodFromText(v) {
      const t = String(v || '');
      const m = t.match(/([0-9]{1,2})\s*[-~—至]\s*([0-9]{1,2})\s*节/);
      if (m) return m[1] + '-' + m[2];
      const one = t.match(/(?:周[一二三四五六日天]|星期[一二三四五六日天]|第\s*)?([0-9]{1,2})\s*节/);
      return one ? formatPeriods(one[1]) : '';
    }
    /* 教室列可能有好几个：优先「上课地点」，其次教室，最后才用教学楼 */
    function roomPriority(label) {
      const t = String(label || '').replace(/\s/g, '');
      if (/^上课地点$/.test(t)) return 3;
      if (/上课教室|教室$|^教室/.test(t)) return 2;
      if (/地点|实验|实训/.test(t)) return 2;
      if (/教学楼|^楼$/.test(t)) return 1;
      return 1;
    }
    const courses = (kwRows.rows || []).map(function (cells, rowIdx) {
      const joined = cells.join(' ');
      const days = [];
      SCHEDULE_DAYS.forEach(function (d, i) {
        if (joined.indexOf(d) >= 0 || joined.indexOf(SCHEDULE_DAYS_CN[i]) >= 0) days.push(i);
      });
      const fields = [];
      let period = '';
      let name = '';
      let room = '';
      let roomPri = -1;
      let className = '';
      let teacher = '';
      let dayText = '';
      cols.forEach(function (c) {
        const v = cleanDisplayCell(cells[c.i]);
        if (!v || isSchedulePrivateToken(v)) return;
        if (c.key === 'period' && !period) period = formatPeriods(v);
        if (c.key === 'name' && !name) name = v;
        if (c.key === 'room') {
          const pri = roomPriority(c.label);
          if (pri > roomPri) { room = v; roomPri = pri; }
        }
        if (c.key === 'className' && !className) className = v;
        if (c.key === 'teacher' && !teacher) teacher = v;
        if (!dayText && (c.key === 'time' || c.key === 'day' || /星期|开课时间|上课时间|时间段/.test(c.label))) dayText = v;
        fields.push({ label: c.label, value: v, key: c.key || '', marked: !!markedCols[c.i] });
      });
      if (!period) period = periodFromText(dayText);
      if (!period) {
        cols.forEach(function (c) {
          if (period) return;
          if (c.key === 'time' || c.key === 'period' || /时间|节次/.test(c.label)) {
            period = periodFromText(cells[c.i]);
          }
        });
      }
      if (!name) {
        fields.forEach(function (f) {
          if (!/[\u4e00-\u9fa5]/.test(f.value)) return;
          if (f.value.length > name.length) name = f.value;
        });
      }
      return {
        period: period || '—',
        name: name || '未命名课程',
        room: room,
        className: className,
        teacher: teacher,
        /* 节次和课程名已经在卡片标题上，正文里不再重复 */
        fields: fields.filter(function (f) { return f.key !== 'period' && f.key !== 'name'; }),
        today: days.indexOf(dayIdx) >= 0,
        dayText: dayText,
        order: rowIdx
      };
    });
    /* 今日的排前面，其余保持原表顺序 */
    courses.sort(function (a, b) {
      if (a.today !== b.today) return a.today ? -1 : 1;
      return a.order - b.order;
    });
    return { head: kwRows.head, rows: kwRows.rows, colOf: kwRows.colOf, cols: cols, courses: courses };
  }

  function kwCourseCardHtml(c, i, sameAsToday) {
    const period = /^\d/.test(String(c.period)) ? '第 ' + c.period + ' 节' : c.period;
    const grid = c.fields.length
      ? '<dl class="kwc-grid">' + c.fields.map(function (f) {
          return '<div class="kwc-item' + (f.marked ? ' marked' : '') + '">' +
            '<dt>' + esc(String(f.label)) + '</dt>' +
            '<dd>' + esc(String(f.value)) + '</dd></div>';
        }).join('') + '</dl>'
      : '';
    return '<div class="sched-course kwc neu">' +
      '<div class="kwc-head">' +
      '<span class="sc-period">' + esc(String(period)) + '</span>' +
      '<b>' + esc(String(c.name)) + '</b>' +
      (c.today ? '<span class="kwc-today">' + (sameAsToday ? '今日' : '当天') + '</span>' : '') +
      '<span class="kwc-no">' + (i + 1) + '</span>' +
      '</div>' + grid +
      '</div>';
  }

  async function openScheduleKeywordRows(word) {
    const words = (Array.isArray(word) ? word : [word])
      .map(function (w) { return String(w || '').trim(); }).filter(Boolean);
    if (!words.length) return;
    const docs = scheduleSelectedDocs();
    if (!docs.length) { UI.toast('先点「原文件放大」右侧的「选择文件」加入课表'); return; }
    const collected = scheduleKeywordRowsCached(words);
    let head = collected.head;
    const rows = collected.rows;
    if (!rows.length) { UI.toast('课表里没有找到「' + words.join(' + ') + '」对应的表格行'); return; }
    /* 隐私栏目整列剔除：表头与对应单元格一起去掉，索引仍对齐 */
    const keep = [];
    head.forEach(function (h, i) {
      if (String(h || '').trim() && !isSchedulePrivateHeader(h) && !isSchedulePrivateToken(h)) keep.push(i);
    });
    const safeHead = keep.map(function (i) { return head[i]; });
    const safeRows = rows.map(function (r) { return keep.map(function (i) { return r[i] || ''; }); });
    const classes = safeHead;
    const summary = classes.length
      ? '<div class="rp-classify"><span class="rp-cls-title">表头分类</span>' +
        classes.map(function (h) {
          return '<em>' + esc(String(h).trim()) + '</em>';
        }).join('') + '</div>'
      : '';
    UI.openRowPanel('关键词「' + words.join(' + ') + '」· ' + rows.length + ' 行',
      summary + UI.rowTableHtml({ head: safeHead, rows: safeRows, query: words[0] }),
      '课表栏目 · 横向行按表头分类');
  }

  async function openScheduleKeywordEditor() {
    const words = (state.schedule.keywords && state.schedule.keywords.length)
      ? state.schedule.keywords.slice() : SCHEDULE_DEFAULT_KW.slice();
    const candidates = (Keywords.collect(scheduleSelectedDocs(), 24) || [])
      .filter(function (c) { return !isSchedulePrivateToken(c.word); });
    UI.openDrawer('提取关键词',
      '<p class="drawer-hint">一行一个。命中行会抓成课程；想提取教师时加一行「授课教师」，工号、电话、邮箱会自动忽略。</p>' +
      '<textarea class="input" id="schedKwText" style="min-height:140px">' + esc(words.join('\n')) + '</textarea>' +
      (candidates.length
        ? '<div class="section-title"><span>从课表文件里挑</span></div><div class="kw-pick">' +
          candidates.map(function (c) {
            return '<button class="chip" data-sched-kw-add="' + esc(c.word) + '" type="button">' + esc(c.word) + ' ' + c.count + '</button>';
          }).join('') + '</div>'
        : '') +
      '<div class="drawer-foot"><button class="btn" data-sched-kw-reset type="button">恢复默认</button>' +
      '<button class="btn primary" data-sched-kw-save type="button">保存</button></div>',
      function (body) {
        const ta = body.querySelector('#schedKwText');
        body.onclick = function (e) {
          const add = e.target.closest('[data-sched-kw-add]');
          if (add) {
            const w = add.getAttribute('data-sched-kw-add');
            if (ta.value.split('\n').indexOf(w) < 0) ta.value = ta.value.replace(/\s*$/, '') + '\n' + w;
            return;
          }
          if (e.target.closest('[data-sched-kw-reset]')) { ta.value = SCHEDULE_DEFAULT_KW.join('\n'); return; }
          if (e.target.closest('[data-sched-kw-save]')) {
            const sc = state.schedule;
            sc.keywords = ta.value.split('\n').map(function (x) { return x.trim(); }).filter(Boolean);
            sc.activeKeywords = (sc.activeKeywords || []).filter(function (k) { return sc.keywords.indexOf(k) >= 0; });
            if (!sc.activeKeywords.length && sc.keywords.length) sc.activeKeywords = [sc.keywords[0]];
            saveSchedule().then(function () {
              UI.closeDrawer();
              render('schedule');
              UI.toast('关键词已保存', 'ok');
            });
          }
        };
      });
  }

  async function openScheduleWeekEditor() {
    const sc = state.schedule;
    const anchorVal = /^\d{4}-\d{2}-\d{2}$/.test(sc.weekAnchor || '')
      ? sc.weekAnchor : DB.toISO(mondayOf(DB.todayISO()));
    UI.openDrawer('第几周',
      '<p class="drawer-hint">指定某一天所在那一周是第几周。保存后按自然周自动顺延，每周一加一。' +
      '例：选 11月30日填 13，这一周就是第 13 周，12月7日起变第 14 周。</p>' +
      '<label class="mini-field"><span>基准日期（所在周）</span>' +
      '<input class="input" id="schedWeekDate" type="date" value="' + esc(anchorVal) + '"></label>' +
      '<label class="mini-field"><span>这一周是第几周</span>' +
      '<input class="input" id="schedWeekInput" type="number" min="1" max="60" value="' + esc(String(sc.weekAnchorNo || sc.week || 1)) + '"></label>' +
      '<p class="drawer-hint">当前显示：第 ' + esc(String(sc.week || 1)) + ' 周。改基准会重设周次。</p>' +
      '<div class="drawer-foot"><button class="btn primary" data-sched-week-save type="button">保存</button></div>',
      function (body) {
        body.onclick = function (e) {
          if (!e.target.closest('[data-sched-week-save]')) return;
          const dateVal = body.querySelector('#schedWeekDate').value;
          const v = parseInt(body.querySelector('#schedWeekInput').value, 10);
          if (!/^\d{4}-\d{2}-\d{2}$/.test(dateVal) || !(v > 0 && v <= 60)) {
            UI.toast('日期和周次都要填对', 'err');
            return;
          }
          sc.weekAnchor = DB.toISO(mondayOf(dateVal));
          sc.weekAnchorNo = v;
          const monday = DB.toISO(mondayOf(DB.todayISO()));
          const diff = Math.round((Date.parse(monday + 'T00:00:00') - Date.parse(sc.weekAnchor + 'T00:00:00')) / 604800000);
          sc.week = (diff >= 0 && diff < 260) ? Math.max(1, Math.min(60, v + diff)) : v;
          sc.viewWeek = null;
          saveSchedule().then(function () { UI.closeDrawer(); render('schedule'); });
        };
      });
  }

  async function openScheduleCourseEdit(dayIdx) {
    const sc = state.schedule;
    const docs = scheduleSelectedDocs();
    const currentMap = Object.assign(defaultFieldKeywords(), sc.fieldKeywords || {});
    const candidates = scheduleFieldCandidates(currentMap);
    function extractRows() {
      return extractCourses(docs, sc.keywords, dayIdx, currentMap);
    }
    const saved = (sc.courses || {})[dayIdx];
    const list = (saved && saved.length ? saved : extractRows()).map(function (c) {
      return {
        period: c.period, name: c.name, room: c.room,
        className: c.className || '', teacher: c.teacher || '',
        fields: (c.fields && c.fields.length ? c.fields : fallbackFields(c))
      };
    });

    function rowHtml(c) {
      const fdata = esc(JSON.stringify(c.fields || []));
      return '<div class="sc-edit-card" data-sc-fields="' + fdata + '">' +
        '<div class="sc-edit-row">' +
        '<input class="input sc-ed-p" value="' + esc(String(c.period)) + '" aria-label="第几节" placeholder="节次">' +
        '<input class="input sc-ed-n" value="' + esc(String(c.name)) + '" aria-label="课程" placeholder="课程">' +
        '<input class="input sc-ed-r" value="' + esc(String(c.room)) + '" aria-label="教室" placeholder="教室">' +
        '<button class="icon-btn sm" data-sc-del type="button" aria-label="删除">' + UI.icon('trash') + '</button>' +
        '</div>' +
        '<div class="sc-edit-extra">' +
        '<input class="input sc-ed-c" value="' + esc(String(c.className || '')) + '" aria-label="班级" placeholder="班级（可选）">' +
        '<input class="input sc-ed-t" value="' + esc(String(c.teacher || '')) + '" aria-label="授课教师" placeholder="授课教师（可选）">' +
        '</div></div>';
    }

    /* 红笔标注的五个模块：每个输入框上方单独选一个关键词/表头列 */
    function fieldSelectHtml(f) {
      const val = currentMap[f.key] || '';
      return '<label class="sc-fm-item"><span>' + esc(f.label) + '</span>' +
        '<select class="input" data-sc-field="' + f.key + '" aria-label="' + esc(f.label) + '关键词">' +
        '<option value=""' + (val ? '' : ' selected') + '>自动识别</option>' +
        candidates.map(function (w) {
          return '<option value="' + esc(w) + '"' + (val === w ? ' selected' : '') + '>' + esc(w) + '</option>';
        }).join('') + '</select></label>';
    }
    const fieldMapHtml = '<div class="sc-fieldmap">' +
      '<div class="sc-fm-title">字段对应关键词 <small>选好会按该列/词重新填入下面五行</small></div>' +
      '<div class="sc-fm-grid">' + SCHEDULE_FIELDS.map(fieldSelectHtml).join('') + '</div></div>';

    UI.openDrawer(SCHEDULE_DAYS[dayIdx] + ' · 编辑课程',
      '<p class="drawer-hint">五个模块分别选关键词：节次 / 课程名称 / 上课地点 / 上课班级 / 授课教师。切换后按对应列重新填入，手动改过的内容会被覆盖；工号、电话等隐私字段不会提取。</p>' +
      fieldMapHtml +
      '<div id="scEditRows">' + list.map(rowHtml).join('') + '</div>' +
      '<button class="btn block" data-sc-add type="button">' + UI.icon('plus') + '加一节课</button>' +
      '<div class="drawer-foot"><button class="btn" data-sc-from-auto type="button">重新提取</button>' +
      '<button class="btn primary" data-sc-save type="button">保存</button></div>',
      function (body) {
        const wrap = body.querySelector('#scEditRows');
        body.onchange = function (e) {
          const sel = e.target.closest('[data-sc-field]');
          if (!sel) return;
          const key = sel.getAttribute('data-sc-field');
          currentMap[key] = sel.value;
          sc.fieldKeywords = Object.assign({}, currentMap);
          saveSchedule();
          wrap.innerHTML = extractRows().map(rowHtml).join('');
          UI.toast('已按「' + (sel.value || '自动识别') + '」重新填入', 'ok');
        };
        body.onclick = function (e) {
          if (e.target.closest('[data-sc-del]')) { const r = e.target.closest('.sc-edit-card'); if (r) r.remove(); return; }
          if (e.target.closest('[data-sc-add]')) { wrap.insertAdjacentHTML('beforeend', rowHtml({ period: '', name: '', room: '' })); return; }
          if (e.target.closest('[data-sc-from-auto]')) { wrap.innerHTML = extractRows().map(rowHtml).join(''); return; }
          if (e.target.closest('[data-sc-save]')) {
            const rows = UI.$$('.sc-edit-card', wrap).map(function (r, i) {
              const values = {
                period: r.querySelector('.sc-ed-p').value.trim() || '—',
                name: r.querySelector('.sc-ed-n').value.trim() || '未命名课程',
                room: r.querySelector('.sc-ed-r').value.trim() || '未标注教室',
                className: (r.querySelector('.sc-ed-c') || {}).value ? r.querySelector('.sc-ed-c').value.trim() : '',
                teacher: (r.querySelector('.sc-ed-t') || {}).value ? r.querySelector('.sc-ed-t').value.trim() : ''
              };
              let baseFields = [];
              try { baseFields = JSON.parse(r.getAttribute('data-sc-fields') || '[]'); } catch (e) { baseFields = []; }
              if (!baseFields.length) baseFields = fallbackFields(values);
              values.fields = baseFields.map(function (f) {
                return {
                  label: f.label, key: f.key,
                  value: f.key && values[f.key] != null ? values[f.key] : f.value
                };
              });
              return values;
            });
            sc.courses = sc.courses || {};
            sc.courses[dayIdx] = rows;
            sc.useAuto = false;
            sc.fieldKeywords = Object.assign({}, currentMap);
            saveSchedule().then(function () { UI.closeDrawer(); render('schedule'); UI.toast('今日课程已保存', 'ok'); });
          }
        };
      });
  }

  /* ---------- 统计 ---------- */

  function statsHtml() {
    if (!state.series.length) {
      return '<div class="topbar"><div>' +
        '<p class="meta">按文档系列生成对照表</p>' +
        '<p class="sub">先建一个系列模板</p>' +
        '</div></div>' +
        emptyBlock('还没有系列模板', '系列模板定义一组字段，同系列的文档会自动排成一张表') +
        '<div style="text-align:center;margin-top:-20px"><button class="btn primary" data-new-series type="button">' + UI.icon('plus') + '新建系列模板</button></div>';
    }

    if (!state.stats.seriesId) {
      const counts = {};
      state.docs.forEach(function (d) {
        if (d.seriesId) counts[d.seriesId] = (counts[d.seriesId] || 0) + 1;
      });
      const cards = state.series.map(function (s) {
        const n = counts[s.id] || 0;
        const cycleBadge = s.cycle === 'week' || s.cycle === 'month'
          ? '<span class="badge">' + (s.cycle === 'week' ? '每周' : '每月') + (s.included === false ? ' · 停用' : '') + '</span>' : '';
        const fieldChips = (s.fields || []).slice(0, 4).map(function (f) {
          return '<span class="badge muted">' + esc(f.label) + '</span>';
        }).join('');
        return '<button class="series-card neu press" data-series-open="' + s.id + '" type="button">' +
          '<span class="icon-box">' + UI.icon('template') + '</span>' +
          '<span class="meter">' +
          '<span class="s-name">' + esc(s.name) + '</span>' +
          '<span class="s-meta">' + n + ' 份 · ' + (s.fields || []).length + ' 个字段</span>' +
          '<span class="s-fields">' + fieldChips + cycleBadge + '</span>' +
          '</span>' +
          '<span class="chev">' + UI.icon('chev') + '</span>' +
          '</button>';
      }).join('');

      return '<div class="topbar"><div>' +
        '<p class="meta">按文档系列生成对照表</p>' +
        '<p class="sub">' + state.series.length + ' 个系列</p>' +
        '</div><button class="icon-btn neu press" data-new-series type="button" aria-label="新建模板">' + UI.icon('plus') + '</button></div>' +
        '<div class="doc-list" style="margin-top:6px">' + cards + '</div>';
    }

    const s = seriesById(state.stats.seriesId);
    if (!s) { state.stats.seriesId = null; return statsHtml(); }

    const docs = state.docs.filter(function (d) { return d.seriesId === s.id; })
      .sort(function (a, b) { return DB.compareDocs(a, b, 'fileDate'); });

    const fields = s.fields || [];
    const head = '<tr><th>文件名</th><th>文件日期</th>' + fields.map(function (f) { return '<th>' + esc(f.label) + '</th>'; }).join('') + '</tr>';
    const body = docs.map(function (d) {
      const cells = fields.map(function (f) {
        const v = d.fields && d.fields[f.key] != null ? d.fields[f.key] : '';
        return '<td class="' + (f.type === 'number' ? 'num' : '') + '">' + esc(v || '—') + '</td>';
      }).join('');
      return '<tr data-open="' + d.id + '"><td class="name cell-strong">' + esc(d.name) + '</td><td class="num">' + esc(d.fileDate || '—') + '</td>' + cells + '</tr>';
    }).join('');

    return '<div class="topbar"><div>' +
      '<button class="btn ghost" data-series-back type="button" style="height:auto;padding:0;margin-bottom:6px">' + UI.icon('chev') + '全部系列</button>' +
      '<p class="sub">「' + esc(s.name) + '」 · ' + docs.length + ' 份 · ' + fields.length + ' 个字段 · 按文件日期新→旧</p>' +
      '</div><button class="icon-btn neu press" data-export-csv type="button" aria-label="导出 CSV">' + UI.icon('download') + '</button></div>' +
      (docs.length
        ? '<div class="inline-hint" style="margin:0 2px 8px">表格可左右滑动查看全部列</div>' +
          '<div class="table-wrap"><table class="grid"><thead>' + head + '</thead><tbody>' + body + '</tbody></table></div>'
        : emptyBlock('这个系列还没有文档', '添加文件时选择「' + s.name + '」，表格会自动生成'));
  }

  /* ---------- 查询 ---------- */

  let searchResults = [];
  let weekExpanded = false;

  /* 暂时屏蔽：只影响搜索结果，不删文件。存在本机 localStorage，按源隔离。 */
  const HIDDEN_KEY = 'dsearch.hiddenDocs';
  function hiddenIds() {
    try {
      const v = JSON.parse(localStorage.getItem(HIDDEN_KEY) || '[]');
      return Array.isArray(v) ? v.map(Number).filter(function (n) { return n > 0; }) : [];
    } catch (e) { return []; }
  }
  function saveHiddenIds(ids) {
    try { localStorage.setItem(HIDDEN_KEY, JSON.stringify(ids)); } catch (e) { UI.toast('本机存储不可用，屏蔽只在本次打开有效', 'warn'); }
  }
  function toggleHidden(id) {
    const ids = hiddenIds();
    const i = ids.indexOf(Number(id));
    if (i >= 0) ids.splice(i, 1);
    else ids.push(Number(id));
    saveHiddenIds(ids);
    return i < 0;
  }

  /* 结果摘录：转义后高亮关键词 */
  function markSnippet(snippet, q) {
    const safe = esc(snippet || '');
    if (!q) return safe;
    const re = new RegExp('(' + q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'gi');
    return safe.replace(re, '<mark class="kw-hit">$1</mark>');
  }

  /* v2.9.2 自定义筛选词：在「当前搜索结果」之上再筛一层，可多选取交集。
     词签右上角的小 × 用于取消该条筛选。 */
  function activeFilters() {
    return (state.search.activeFilters || []).filter(function (w) { return w; });
  }

  /* 一条结果的全部可筛文本：文件名 + 正文 + 字段值 + 系列名 */
  function resultHaystack(r) {
    const d = r.doc || {};
    const fields = d.fields ? Object.keys(d.fields).map(function (k) { return String(d.fields[k] == null ? '' : d.fields[k]); }).join(' ') : '';
    return [d.name || '', d.fullText || '', fields, seriesName(d.seriesId) || ''].join(' ').toLowerCase();
  }

  /* 按激活的筛选词收窄结果集，全部满足才保留 */
  function visibleResults() {
    const hidden = hiddenIds();
    const base = hidden.length
      ? searchResults.filter(function (r) { return hidden.indexOf(Number(r.doc && r.doc.id)) < 0; })
      : searchResults;
    const fs = activeFilters();
    if (!fs.length) return base;
    const words = fs.map(function (w) { return w.toLowerCase(); });
    return base.filter(function (r) {
      const hay = resultHaystack(r);
      for (let i = 0; i < words.length; i++) {
        if (hay.indexOf(words[i]) < 0) return false;
      }
      return true;
    });
  }

  function filterBarHtml() {
    const active = activeFilters();
    return '<div class="qf-bar">' +
      (state.search.filterWords || []).map(function (w) {
        const on = active.indexOf(w) >= 0;
        return '<button class="chip qf-word' + (on ? ' on' : '') + '" data-q-filter-word="' + esc(w) + '" type="button" ' +
          'title="' + (on ? '取消这个筛选条件' : '在当前结果里再按「' + esc(w) + '」收窄') + '" aria-pressed="' + (on ? 'true' : 'false') + '">' +
          esc(w) +
          (on ? '<span class="qf-x" data-q-filter-off="' + esc(w) + '" role="button" aria-label="取消筛选 ' + esc(w) + '">×</span>' : '') +
          '</button>';
      }).join('') +
      '<button class="btn sm ghost qf-manage" data-q-filter-manage type="button" title="管理自定义筛选词">＋ 筛选词</button>' +
      (hiddenIds().length
        ? '<button class="btn sm ghost qf-manage" data-q-hidden-manage type="button" title="查看并恢复被屏蔽的文件">已屏蔽 ' + hiddenIds().length + ' 份</button>'
        : '') +
      '</div>';
  }

  function searchResultsHtml() {
    const q = state.search.q.trim();
    const fs = activeFilters();
    const list = visibleResults();
    let countText = '自定义筛选词';
    if (q) {
      const hidden = hiddenIds().filter(function (id) {
        return searchResults.some(function (r) { return Number(r.doc && r.doc.id) === id; });
      }).length;
      if (!searchResults.length) countText = '无匹配';
      else if (fs.length && list.length !== searchResults.length) countText = '筛选后 ' + list.length + ' 条 · 共 ' + searchResults.length + ' 条';
      else countText = list.length + ' 条 · 点击直达文件';
      if (hidden) countText += ' · 已屏蔽 ' + hidden + ' 份';
    }
    const title = '<div class="section-title"><span>匹配结果</span><span class="count">' + countText + '</span></div>';
    if (!q) {
      return title + filterBarHtml() +
        emptyBlock('输入关键词开始查找', '在上方搜索框输入即可，文件名、字段值、文档正文、图片中的文字都会参与匹配');
    }
    if (!searchResults.length) {
      return title + filterBarHtml() +
        emptyBlock('没有找到匹配的文件', '换个关键词，或放宽系列与类型筛选');
    }
    if (!list.length) {
      return title + filterBarHtml() +
        emptyBlock('筛选后没有剩余结果', '点筛选词右上角的 × 取消条件，或再换一个词试试');
    }
    /* v2.41：一次最多画 SEARCH_PAGE 行。命中几百条时把整张表塞进 innerHTML
       会卡住主线程好几百毫秒，而用户其实只看前几十条。 */
    const shown = list.slice(0, state.search.limit || SEARCH_PAGE);
    const rows = shown.map(function (r) {
      const d = r.doc;
      const sn = seriesName(d.seriesId);
      const hitLabel = r.hit === 'text' ? '<span class="badge">全文</span>'
        : (r.hit === 'ocr' ? '<span class="badge ocr">图片文字</span>'
          : (r.hit === 'fields' ? '<span class="badge muted">字段</span>' : ''));
      return '<tr class="search-row" data-view-open="' + d.id + '" title="点击直接打开文件并定位到关键词">' +
        '<td class="name cell-strong">' + esc(d.name) + hitLabel +
        '<button class="row-hide" data-hide-doc="' + d.id + '" type="button" title="暂时屏蔽：搜索时不再显示这份文件，文件本身保留">屏蔽</button>' +
        '</td>' +
        '<td class="num">' + esc(d.fileDate || '—') + '</td>' +
        '<td>' + esc(sn || '—') + '</td>' +
        '<td class="name" style="max-width:260px">' + markSnippet(r.snippet || (r.hit === 'name' ? '文件名命中' : '—'), q) + '</td>' +
        '</tr>';
    }).join('');
    const more = list.length > shown.length
      ? '<div class="fold-more"><button class="btn sm ghost" data-search-more type="button">还有 ' +
        (list.length - shown.length) + ' 条，点这里一次看全</button></div>'
      : '';
    return title + filterBarHtml() +
      '<div class="inline-hint" style="margin:0 2px 8px">点任意一行，直接打开文件并定位到关键词位置' +
      (fs.length ? '；当前筛选：' + esc(fs.join(' + ')) : '') + '</div>' +
      '<div class="table-wrap"><table class="grid"><thead><tr><th>文件名</th><th>文件日期</th><th>系列</th><th>命中内容</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      more;
  }

  /* 选中系列后，在筛选条下面直接列出该系列的文件，不用先输关键词 */
  function seriesDocPanelHtml() {
    const sid = state.search.seriesId;
    if (!sid) return '';
    let sname = '系列';
    for (let i = 0; i < state.series.length; i++) {
      if (state.series[i].id === sid) { sname = state.series[i].name || sname; break; }
    }
    const docs = state.docs.filter(function (d) { return d.seriesId === sid; })
      .sort(function (a, b) { return String(b.archiveDate || '').localeCompare(String(a.archiveDate || '')); });
    const shown = docs.slice(0, 12);
    const rows = shown.length
      ? '<div class="doc-list">' + shown.map(function (d) {
          const kind = Parser.kindOf(d.name);
          return '<button class="doc-card neu press" data-view-open="' + d.id + '" type="button">' +
            '<span class="icon-box ' + kind + '">' + UI.icon(UI.kindIcon(kind)) + '</span>' +
            '<span class="meter"><span class="doc-name">' + esc(d.name) + '</span>' +
            '<span class="doc-meta"><span>' + esc(UI.fmtDate(d.archiveDate)) + '</span></span></span>' +
            '<span class="doc-side">' + typeBadge(kind) + '</span></button>';
        }).join('') + '</div>'
      : emptyBlock('这个系列还没有文件', '归档一份这个系列的文件后，会自动出现在这里');
    return '<div class="section-title"><span>' + esc(sname) + ' 的文件</span><span class="title-side">' +
      '<span class="count">' + docs.length + ' 份</span>' +
      '<button class="section-link" data-nav="archive" type="button">全部归档' + UI.icon('chev') + '</button>' +
      '</span></div>' + rows +
      (docs.length > shown.length ? '<p class="inline-hint" style="text-align:center">只显示最近 12 份，点「全部归档」看完整列表</p>' : '');
  }

  function searchHtml() {
    const q = state.search.q.trim();
    const seriesChips = '<button class="chip' + (!state.search.seriesId ? ' on' : '') + '" data-q-series="" type="button">全部系列</button>' +
      state.series.map(function (s) {
        return '<button class="chip' + (state.search.seriesId === s.id ? ' on' : '') + '" data-q-series="' + s.id + '" type="button">' + esc(s.name) + '</button>';
      }).join('');

    const typeChips = [['', '全部类型'], ['doc', '文档'], ['sheet', '表格'], ['pdf', 'PDF'], ['image', '图片']].map(function (t) {
      return '<button class="chip' + ((state.search.ext || '') === t[0] ? ' on' : '') + '" data-q-type="' + t[0] + '" type="button">' + t[1] + '</button>';
    }).join('');

    return '<div class="topbar"><div>' +
      '<p class="meta">' + (q ? '正在检索「' + esc(q) + '」· 关键词检索文件名、字段、正文与图片文字' : '输入关键词，检索文件名、字段、正文与图片文字') + '</p>' +
      '</div></div>' +
      '<div class="page-search"><div class="search-shell">' +
      '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M15 15l5 5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>' +
      '<input id="pageSearch" type="search" placeholder="搜索文件名、正文内容…" autocomplete="off" aria-label="信息查询搜索" value="' + esc(state.search.q || '') + '">' +
      '</div></div>' +
      '<div class="chip-scroll" style="margin-top:12px"><div class="chips" data-chips><span class="chip-bg"></span>' + seriesChips + '</div></div>' +
      '<div class="chip-scroll" style="margin-top:8px"><div class="chips" data-chips><span class="chip-bg"></span>' + typeChips + '</div></div>' +
      seriesDocPanelHtml() +
      '<div id="searchResults" style="margin-top:6px">' + searchResultsHtml() + '</div>' +
      '<div class="kw-block" id="kwSlot"><div class="kw-skeleton" aria-hidden="true"></div></div>';
  }

  /* 内容关键词关联表：从主页搬来查询页，主页那块位置让给当日课表。
     这块是整页里最重的计算（全部文档跑一遍中文 2~4 字滑窗 + 词频统计），
     而它只跟文档集有关、跟搜索词无关 —— v2.41 起按文档指纹缓存，
     打字时不再跟着每敲一个字重算一遍。 */
  let kwCacheKey = '';
  let kwCacheHtml = '';

  function docsFingerprint() {
    const docs = state.docs || [];
    let sum = docs.length;
    for (let i = 0; i < docs.length; i++) {
      const d = docs[i];
      sum += (d.updatedAt || 0) % 100000 + (d.fullText ? d.fullText.length : 0);
    }
    return sum + ':' + docs.length + ':' + (state.kwPinned || []).join(',');
  }

  function kwCardHtml() {
    const key = docsFingerprint();
    if (key === kwCacheKey) return kwCacheHtml;
    try {
      const kw = Keywords.build(state.docs, { title: '内容关键词关联', pinned: state.kwPinned || [] });
      kwCacheHtml = kw && kw.html ? '<div class="kw-block">' + kw.html + '</div>' : '';
    } catch (e) { kwCacheHtml = ''; }
    kwCacheKey = key;
    return kwCacheHtml;
  }

  /* 关键词关联表：先占位、后填充。
     这块是整页最重的计算（180 份文档实测 380ms），同步算会把切页卡住，
     而它只跟文档集有关、跟搜索词无关。v2.41 起先渲染一块占位，
     浏览器空闲时算完再替换进去 —— 切页立刻响应，表格随后出现。 */
  function mountKwCard(section) {
    const slot = section && section.querySelector('#kwSlot');
    if (!slot) return;
    const run = function () {
      if (!slot.isConnected) return;
      const html = kwCardHtml();
      if (html) slot.outerHTML = html;
      else slot.remove();
    };
    if (window.requestIdleCallback) window.requestIdleCallback(run, { timeout: 800 });
    else setTimeout(run, 60);
  }

  /* 信息查询页自带的输入框：顶栏搜索栏不在这页出现了，输入逻辑保持一致。
     v2.41 两条关键改动：
       1. 输入法组字期间（拼音还没上屏）一律不检索，否则一次中文输入会连打
          三次全库搜索，主线程被占满，候选字直接卡在拼音状态；
       2. 检索完只换「匹配结果」这一块，不再重建整页 —— 输入框不会被替换掉，
          也就不会失焦、不会打断输入法、不会重跑关键词关联表。 */
  function bindPageSearch(section) {
    const input = section.querySelector('#pageSearch');
    if (!input) return;
    let timer = null;
    let composing = false;

    async function fire() {
      clearTimeout(timer);
      if (input.value === state.search.q) return;
      await setSearchQuery(input.value);
      /* 结果区重绘不会动输入框本身，正常情况下焦点一直在，这里只兜底 */
      if (document.activeElement !== input) {
        try { input.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
      }
    }
    function schedule(delay) {
      clearTimeout(timer);
      timer = setTimeout(fire, delay == null ? 200 : delay);
    }

    input.addEventListener('compositionstart', function () { composing = true; });
    input.addEventListener('compositionend', function () {
      composing = false;
      schedule(60);
    });
    input.addEventListener('input', function (e) {
      /* isComposing 在老浏览器上可能缺，两个信号都要认 */
      if (composing || (e && e.isComposing)) return;
      schedule();
    });
    input.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' || composing) return;
      e.preventDefault();
      fire();
    });
  }

  /* 外部（全局搜索栏 / 关键词关联表）设置关键词。
     v2.41：已经在查询页时只刷结果区，不整页重建。 */
  async function setSearchQuery(q) {
    const next = q || '';
    /* 换了搜索词就清掉上一轮叠加的筛选，避免旧条件把新结果筛空 */
    if (next.trim() !== state.search.q.trim()) {
      state.search.activeFilters = [];
      state.search.limit = SEARCH_PAGE;
    }
    state.search.q = next;
    if (state.tab !== 'search') {
      await window.App.switchTab('search', true);
    } else {
      await refreshSearchOnly();
    }
  }

  /* 只重跑检索 + 换结果区 + 更新顶部那句提示，页面骨架一个节点都不动 */
  async function refreshSearchOnly() {
    updateSearchMeta();
    await runSearch();
    refreshSearchResults();
  }

  function updateSearchMeta() {
    const meta = document.querySelector('#view-search .topbar .meta');
    if (!meta) return;
    const q = state.search.q.trim();
    meta.innerHTML = q
      ? '正在检索「' + esc(q) + '」· 关键词检索文件名、字段、正文与图片文字'
      : '输入关键词，检索文件名、字段、正文与图片文字';
  }

  /* 只刷新「匹配结果」这一块：筛选词开关不用重跑数据库查询，也不打乱滚动位置 */
  function refreshSearchResults() {
    const box = document.getElementById('searchResults');
    if (box) box.innerHTML = searchResultsHtml();
  }

  async function runSearch() {
    const q = state.search.q.trim();
    if (!q) {
      searchResults = [];
      state.search.activeFilters = [];
      return;
    }
    searchResults = await DB.searchDocuments({
      q: q,
      seriesId: state.search.seriesId || null,
      ext: state.search.ext || null
    });
  }

  /* 暂时屏蔽的文件：只影响搜索结果，随时恢复 */
  function openHiddenDocs() {
    function rowsHtml() {
      const ids = hiddenIds();
      if (!ids.length) return '<p class="kw-tip muted">还没有屏蔽任何文件。在搜索结果行右侧点「屏蔽」即可。</p>';
      const nameOf = function (id) {
        for (let i = 0; i < state.docs.length; i++) {
          if (state.docs[i].id === id) return state.docs[i].name;
        }
        return '（这份文件已删除）';
      };
      return '<div class="qf-list">' + ids.map(function (id) {
        return '<div class="qf-row"><span class="qf-tag" title="' + esc(nameOf(id)) + '">' + esc(nameOf(id)) + '</span>' +
          '<button class="qf-sym" data-hidden-restore="' + id + '" type="button" title="恢复搜索显示">恢复</button></div>';
      }).join('') + '</div>';
    }

    const html = '<div class="form">' +
      '<div class="field"><label>已屏蔽的文件<span class="hint">只在搜索结果里隐藏，文件本身没有删除，也不会影响别人</span></label>' +
      '<div id="hiddenList">' + rowsHtml() + '</div></div>' +
      '<div class="form-actions"><button class="btn primary" data-hidden-close type="button">完成</button></div></div>';

    UI.openDrawer('暂时屏蔽的文件', html, function (body) {
      const list = body.querySelector('#hiddenList');
      body.addEventListener('click', function (e) {
        const restore = e.target.closest('[data-hidden-restore]');
        if (restore) {
          toggleHidden(parseInt(restore.getAttribute('data-hidden-restore'), 10));
          if (list) list.innerHTML = rowsHtml();
          refreshSearchResults();
          UI.toast('已恢复显示', 'ok');
          return;
        }
        if (e.target.closest('[data-hidden-close]')) UI.closeDrawer();
      });
    });
  }

  /* v2.7.0 自定义筛选词：增「＋」/ 改「✎」/ 删「×」，只写 settings，不新增 IndexedDB 表 */
  function openSearchFilterWords() {
    let words = (state.search.filterWords || []).slice();
    let editing = '';

    function listHtml() {
      if (!words.length) return '<p class="kw-tip muted">还没有筛选词，在下方输入一个即可。</p>';
      return '<div class="qf-list">' + words.map(function (w) {
        return '<div class="qf-row"><span class="qf-tag">' + esc(w) + '</span>' +
          '<button class="qf-sym" data-qf-edit="' + esc(w) + '" type="button" title="修改">✎</button>' +
          '<button class="qf-sym danger" data-qf-del="' + esc(w) + '" type="button" title="删除">×</button></div>';
      }).join('') + '</div>';
    }

    const html = '<div class="form">' +
      '<div class="field"><label>自定义筛选词<span class="hint">点词签即在当前结果里再筛一层，可多选，最多 12 个</span></label>' +
      '<div id="qfList">' + listHtml() + '</div></div>' +
      '<div class="field"><label for="qfNew" id="qfLabel">添加筛选词</label>' +
      '<div class="kw-add-row">' +
      '<input class="input" id="qfNew" maxlength="12" placeholder="输入关键词" autocomplete="off">' +
      '<button class="btn primary" data-qf-add type="button">＋</button>' +
      '</div></div>' +
      '<div class="form-actions">' +
      '<button class="btn" data-qf-cancel type="button">取消</button>' +
      '<button class="btn primary" data-qf-save type="button">保存</button></div></div>';

    UI.openDrawer('自定义筛选词', html, function (body) {
      const input = body.querySelector('#qfNew');
      const addBtn = body.querySelector('[data-qf-add]');
      const list = body.querySelector('#qfList');
      const label = body.querySelector('#qfLabel');

      function repaint() {
        if (list) list.innerHTML = listHtml();
        if (addBtn) addBtn.textContent = editing ? '改' : '＋';
        if (label) label.textContent = editing ? '修改「' + editing + '」' : '添加筛选词';
      }
      function commit() {
        const w = String(input ? input.value : '').trim().slice(0, 12);
        if (!w) return;
        if (editing) {
          const i = words.indexOf(editing);
          if (i >= 0) words[i] = w;
          editing = '';
        } else {
          if (words.indexOf(w) >= 0) { UI.toast('这个词已经有了'); return; }
          if (words.length >= 12) { UI.toast('最多 12 个筛选词'); return; }
          words.push(w);
        }
        if (input) { input.value = ''; input.focus(); }
        repaint();
      }

      body.addEventListener('click', async function (e) {
        const edit = e.target.closest('[data-qf-edit]');
        if (edit) {
          editing = edit.getAttribute('data-qf-edit');
          if (input) { input.value = editing; input.focus(); }
          repaint();
          return;
        }
        const del = e.target.closest('[data-qf-del]');
        if (del) {
          const w = del.getAttribute('data-qf-del');
          words = words.filter(function (x) { return x !== w; });
          if (editing === w) { editing = ''; if (input) input.value = ''; }
          repaint();
          return;
        }
        if (e.target.closest('[data-qf-add]')) { commit(); return; }
        if (e.target.closest('[data-qf-cancel]')) { UI.closeDrawer(); return; }
        if (e.target.closest('[data-qf-save]')) {
          commit();
          await DB.setSetting('searchFilterWords', words);
          state.search.filterWords = words.slice();
          UI.closeDrawer();
          await render('search');
          UI.toast(words.length ? '已保存 ' + words.length + ' 个筛选词' : '已清空筛选词', 'ok');
          return;
        }
      });
      body.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && input && e.target === input) { e.preventDefault(); commit(); }
      });
    });
  }

  /* ---------- 事件 ---------- */

  function daysDiff(aISO, bISO) {
    return Math.round((new Date(bISO) - new Date(aISO)) / 86400000);
  }

  function dayLabel(iso) {
    const today = DB.todayISO();
    if (iso === today) return '今天';
    const y = new Date();
    y.setDate(y.getDate() - 1);
    if (iso === DB.toISO(y)) return '昨天';
    const parts = iso.split('-');
    return parseInt(parts[0], 10) + '年' + parseInt(parts[1], 10) + '月' + parseInt(parts[2], 10) + '日';
  }

  function viewLogRows(logs) {
    let html = '';
    let lastDay = '';
    logs.forEach(function (log) {
      const d = new Date(log.viewedAt);
      const day = DB.toISO(d);
      if (day !== lastDay) {
        const n = logs.filter(function (x) { return DB.toISO(new Date(x.viewedAt)) === day; }).length;
        html += '<div class="section-title"><span>' + esc(dayLabel(day)) + '</span><span class="count">' + n + ' 次</span></div>';
        lastDay = day;
      }
      const hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
      const kind = Parser.kindOf(log.name || '');
      html += '<button class="row-item neu press" data-view-doc="' + log.docId + '" type="button">' +
        '<span class="r-name">' + esc(log.name) + '</span>' +
        '<span class="r-series"><span class="badge muted">' + hm + '</span></span>' +
        '<span class="r-dates">' +
        '<span>再次点击可直接查看</span>' +
        '<span class="vl-kind">' + UI.icon(UI.kindIcon(kind)) + esc((log.ext || '').toUpperCase()) + '</span>' +
        '</span>' +
        '</button>';
    });
    return html;
  }

  function segChipsHtml() {
    return '<div class="chip-scroll" style="margin-top:4px"><div class="chips" data-chips><span class="chip-bg"></span>' +
      '<button class="chip' + (state.events.seg !== 'views' ? ' on' : '') + '" data-ev-seg="cycle" type="button">周期事件</button>' +
      '<button class="chip' + (state.events.seg === 'views' ? ' on' : '') + '" data-ev-seg="views" type="button">查看记录</button>' +
      '</div></div>';
  }

  function periodicSeries() {
    return state.series.filter(function (s) {
      return s.cycle && s.cycle !== 'none' && s.included !== false;
    });
  }

  async function eventsHtml() {
    if (state.events.seg === 'views') {
      const logs = await DB.listViewLogs(state.events.visible);
      const total = await DB.countViewLogs();
      return '<div class="topbar"><div>' +
        '<p class="meta">每次打开文件自动记录，按日期排列</p>' +
        '<p class="sub">' + (total ? '共 ' + total + ' 条 · 新→旧' : '还没有记录') + '</p>' +
        '</div></div>' +
        segChipsHtml() +
        '<div class="rows" style="margin-top:6px">' + (logs.length ? viewLogRows(logs) : emptyBlock('还没有查看记录', '在文件详情里点「查看文件」后，这里会按日期列出每次查看')) + '</div>' +
        (total > logs.length ? '<div style="padding:8px 0;text-align:center"><button class="btn" data-more-viewlogs type="button">加载更早的记录</button></div>' : '');
    }
    return await cycleEventsHtml(DB.todayISO());
  }

  function evTag(ev, todayStr) {
    if (ev.status === 'done') return '<span class="ev-tag ok">已完成</span>';
    if (ev.status === 'overdue') {
      return '<span class="ev-tag over">逾期 ' + Math.max(1, daysDiff(ev.endISO, todayStr)) + ' 天</span>';
    }
    if (ev.dueIn === 0) return '<span class="ev-tag warn">今日截止</span>';
    if (ev.remind) return '<span class="ev-tag warn">剩 ' + ev.dueIn + ' 天</span>';
    return '<span class="ev-tag">剩 ' + ev.dueIn + ' 天</span>';
  }

  function evEditBtnHtml(ev) {
    return '<button class="memo-act ev-edit" data-ev-edit="' + esc(ev.overrideId) +
      '" type="button" title="修改这一期">' + UI.icon('edit') + '修改</button>';
  }

  function evDelBtnHtml(ev) {
    return '<button class="memo-act ev-del" data-ev-del="' + esc(ev.overrideId) +
      '" type="button" title="删除这一期事件">' + UI.icon('close') + '删除</button>';
  }

  /* 删除只针对这一期提醒：写入 removed 覆盖，不动系列模板和文件 */
  async function deleteEventPeriod(overrideId) {
    const ev = Events.compute(state.docs, state.series, DB.todayISO()).find(function (x) {
      return x.overrideId === overrideId;
    });
    if (!ev) { UI.toast('这一期事件已经不存在'); return; }
    const ok = await UI.confirm({
      title: '删除这一期事件？',
      message: esc(ev.seriesName) + ' · ' + esc(ev.label) + '<br>只移除这一期提醒，不会删除任何文件；系列模板和其他周期不受影响，需要时可在事件页恢复。',
      okText: '删除',
      danger: true
    });
    if (!ok) return;
    const next = Object.assign({}, state.eventOverrides);
    next[overrideId] = Object.assign({}, next[overrideId] || {}, { removed: true });
    state.eventOverrides = next;
    await saveEventOverrides();
    UI.toast('已删除这一期事件', 'ok');
    await render(state.tab);
  }

  function removedEventCount() {
    const all = state.eventOverrides || {};
    return Object.keys(all).filter(function (k) { return all[k] && all[k].removed; }).length;
  }

  async function restoreRemovedEvents() {
    const next = Object.assign({}, state.eventOverrides);
    let n = 0;
    Object.keys(next).forEach(function (k) {
      if (!next[k] || !next[k].removed) return;
      const copy = Object.assign({}, next[k]);
      delete copy.removed;
      if (Object.keys(copy).length) next[k] = copy;
      else delete next[k];
      n++;
    });
    if (!n) { UI.toast('没有已删除的事件'); return; }
    state.eventOverrides = next;
    await saveEventOverrides();
    UI.toast('已恢复 ' + n + ' 期事件', 'ok');
    await render(state.tab);
  }

  function evCardHtml(ev, todayStr, idx) {
    const tag = evTag(ev, todayStr);
    const animStyle = idx != null ? ' style="animation-delay:' + Math.min(idx * 70, 420) + 'ms" data-anim="todo"' : '';
    const editBtn = evEditBtnHtml(ev);
    if (ev.status === 'done') {
      const extra = ev.docs.length > 1 ? ' 等 ' + ev.docs.length + ' 份' : '';
      const openAttr = ev.topDoc ? ' data-open="' + ev.topDoc.id + '" role="button" tabindex="0"' : '';
      const meta = ev.topDoc ? esc(ev.topDoc.name) + extra : esc(ev.label);
      return '<div class="ev-card todo-card neu' + (ev.topDoc ? ' press' : '') + ' todo-anim' + '"' + openAttr + animStyle + '>' +
        '<div class="todo-row">' +
        '<span class="icon-box done todo-ico">' + UI.icon('check') + '</span>' +
        '<div class="todo-body">' +
        '<p class="ev-name todo-title">' + esc(ev.seriesName) + '</p>' +
        '<div class="todo-tags">' +
        '<span class="todo-tag tt-kind">' + UI.icon('flag') + '<em>' + esc(ev.label) + '</em></span>' +
        '<span class="todo-tag tt-time">' + UI.icon('clock') + '<em class="ev-period">' + meta + '</em></span>' +
        '</div>' +
        (ev.hint ? '<span class="ev-hint">' + esc(ev.hint) + '</span>' : '') +
        '</div>' +
        '<span class="ev-side">' + tag + editBtn + evDelBtnHtml(ev) + '</span>' +
        '</div>' +
        '</div>';
    }
    const cls = ev.status === 'overdue' ? ' over' : (ev.remind || ev.dueIn <= 1 ? ' warn' : '');
    const hint = ev.hint || (ev.status === 'overdue'
      ? '补归档一份「' + ev.seriesName + '」文档即可完成'
      : '归档一份「' + ev.seriesName + '」文档后自动完成');
    const alertCls = (ev.status === 'overdue' || ev.remind) ? ' todo-alert' : '';
    return '<div class="ev-card todo-card neu todo-anim' + alertCls + '"' + animStyle + '>' +
      '<div class="todo-row">' +
      '<span class="icon-box' + cls + ' todo-ico">' + UI.icon('clock') + '</span>' +
      '<div class="todo-body">' +
      '<p class="ev-name todo-title">' + esc(ev.seriesName) + '</p>' +
      '<div class="todo-tags">' +
      '<span class="todo-tag tt-time" title="时间">' + UI.icon('clock') + '<em class="ev-period">截止 ' + esc(UI.fmtDate(ev.endISO)) + '</em></span>' +
      '<span class="todo-tag tt-kind" title="事件">' + UI.icon('flag') + '<em>' + esc(ev.label) + '</em></span>' +
      '</div>' +
      '<span class="ev-hint">' + esc(hint) + '</span>' +
      '</div>' +
      '<span class="ev-side">' + tag + editBtn + evDelBtnHtml(ev) + '</span>' +
      '</div>' +
      '</div>';
  }

  /* 自动推导的周期事件按「这一期」单独修改：标题、日期区间、提醒、说明。
     修改只覆盖显示与判定，不改动系列模板和原文件。 */
  async function openEventEditor(overrideId) {
    const todayStr = DB.todayISO();
    const ev = Events.compute(state.docs, state.series, todayStr).find(function (x) {
      return x.overrideId === overrideId;
    });
    if (!ev) { UI.toast('这一期事件已经不存在'); return; }
    const o = state.eventOverrides[overrideId] || {};
    const defaultHint = ev.status === 'overdue'
      ? '补归档一份「' + ev.seriesName + '」文档即可完成'
      : '归档一份「' + ev.seriesName + '」文档后自动完成';
    const hint = o.hint || defaultHint;
    const remindOpts = [0, 1, 3, 7].map(function (n) {
      return '<option value="' + n + '"' + (ev.remindDays === n ? ' selected' : '') + '>' +
        (n ? '截止前 ' + n + ' 天提醒' : '不提醒') + '</option>';
    }).join('');

    UI.openDrawer('修改这一期',
      '<p class="drawer-hint">只改这一期，不影响系列模板和其他周期；日期区间会重新判断这一期是否已归档。</p>' +
      '<div class="form">' +
      '<div class="field"><label for="evEditTitle">事件名称</label>' +
      '<input class="input" id="evEditTitle" maxlength="60" value="' + esc(ev.seriesName) + '"></div>' +
      '<div class="input-row">' +
      '<label class="mini-field"><span>开始日期</span><input class="input" id="evEditStart" type="date" value="' + esc(ev.startISO) + '"></label>' +
      '<label class="mini-field"><span>截止日期</span><input class="input" id="evEditEnd" type="date" value="' + esc(ev.endISO) + '"></label>' +
      '</div>' +
      '<div class="field"><label for="evEditRemind">提醒</label><select class="input" id="evEditRemind">' + remindOpts + '</select></div>' +
      '<div class="field"><label for="evEditHint">卡片说明</label>' +
      '<textarea class="input" id="evEditHint" style="min-height:76px">' + esc(hint) + '</textarea></div>' +
      '<div class="form-actions">' +
      '<button class="btn danger" data-ev-reset type="button">恢复自动</button>' +
      '<button class="btn primary" data-ev-save type="button">保存修改</button>' +
      '</div></div>',
      function (body) {
        body.onclick = async function (e) {
          if (e.target.closest('[data-ev-reset]')) {
            const next = Object.assign({}, state.eventOverrides);
            delete next[overrideId];
            state.eventOverrides = next;
            await saveEventOverrides();
            UI.closeDrawer();
            UI.toast('已恢复自动识别', 'ok');
            await render(state.tab);
            return;
          }
          if (!e.target.closest('[data-ev-save]')) return;
          const title = (body.querySelector('#evEditTitle').value || '').trim();
          const start = (body.querySelector('#evEditStart').value || '').trim();
          const end = (body.querySelector('#evEditEnd').value || '').trim();
          const remindDays = parseInt((body.querySelector('#evEditRemind') || {}).value || '0', 10) || 0;
          const hintVal = (body.querySelector('#evEditHint').value || '').trim();
          if (!start || !end || start > end) { UI.toast('开始日期不能晚于截止日期'); return; }
          const next = Object.assign({}, state.eventOverrides);
          next[overrideId] = {
            title: title || ev.seriesName,
            startISO: start,
            endISO: end,
            remindDays: remindDays,
            hint: hintVal
          };
          state.eventOverrides = next;
          await saveEventOverrides();
          UI.closeDrawer();
          UI.toast('这一期已修改', 'ok');
          await render(state.tab);
        };
      });
  }

  async function cycleEventsHtml(todayStr) {
    const periodic = periodicSeries();

    const all = Events.compute(state.docs, state.series, todayStr);
    const filtered = state.events.seriesId
      ? all.filter(function (e) { return e.seriesId === state.events.seriesId; })
      : all;
    const pendingList = filtered.filter(function (e) { return e.status !== 'done'; });
    const doneList = filtered.filter(function (e) { return e.status === 'done'; });
    const alertCount = all.filter(function (e) { return e.status === 'overdue' || e.remind; }).length;
    const memos = await DB.listMemos();
    const openMemos = memos.filter(function (m) { return !m.done; });
    const doneMemos = memos.filter(function (m) { return m.done; });
    const todoItems = pendingList.map(function (e) {
      return { type: 'event', date: e.endISO || '', time: '', ev: e };
    }).concat(openMemos.map(function (m) {
      return { type: 'memo', date: m.date || '', time: m.time || '', memo: m };
    })).sort(compareTodoItems);
    todoItems.forEach(function (it, i) {
      it.html = it.type === 'memo' ? memoTodoHtml(it.memo, todayStr, i) : evCardHtml(it.ev, todayStr, i);
    });
    const doneItems = doneList.map(function (e) {
      return { type: 'event', ev: e };
    }).concat(doneMemos.map(function (m) {
      return { type: 'memo', memo: m };
    }));
    const doneHtml = doneItems.map(function (it) {
      return it.type === 'memo' ? memoTodoHtml(it.memo, todayStr) : evCardHtml(it.ev, todayStr);
    }).join('');

    const chips = '<button class="chip' + (!state.events.seriesId ? ' on' : '') + '" data-ev-series="" type="button">全部系列</button>' +
      periodic.map(function (s) {
        return '<button class="chip' + (state.events.seriesId === s.id ? ' on' : '') + '" data-ev-series="' + s.id + '" type="button">' + esc(s.name) + '</button>';
      }).join('');

    const summary = '<div class="ev-summary neu">' +
      '<div class="ev-sum"><div class="n">' + todoItems.length + '</div><div class="t">待完成</div></div>' +
      '<div class="ev-sum' + (alertCount ? ' alert' : '') + '"><div class="n">' + alertCount + '</div><div class="t">需留意</div></div>' +
      '<div class="ev-sum"><div class="n">' + doneItems.length + '</div><div class="t">已完成</div></div>' +
      '</div>';

    const pendingHtml = todoItems.length
      ? todoItems.map(function (it) { return it.html; }).join('')
      : emptyBlock(periodic.length ? '没有待办与备忘' : '还没有周期事件',
        periodic.length ? '周期事件会在归档对应文档后自动完成；备忘录可在首页快速添加'
          : '在设置里编辑系列模板，开启「每周一份」或「每月一份」后，每个周期会自动生成一条事件');

    const removedCount = removedEventCount();
    const restoreHtml = removedCount
      ? '<div class="ev-restore"><span>已删除 ' + removedCount + ' 期事件</span>' +
        '<button class="section-link" data-ev-restore type="button">恢复全部' + UI.icon('chev') + '</button></div>'
      : '';

    return '<div class="topbar"><div>' +
      '<p class="meta">周期事件与备忘录，按时间排在一起</p>' +
      '<p class="sub">' + periodic.length + ' 个周期系列 · 待完成 ' + todoItems.length + ' · 已完成 ' + doneItems.length + '</p>' +
      '</div></div>' +
      segChipsHtml() +
      summary + restoreHtml +
      '<div class="chip-scroll" style="margin-top:14px"><div class="chips" data-chips><span class="chip-bg"></span>' + chips + '</div></div>' +
      '<div class="section-title"><span>待办与备忘</span><span class="count">' + todoItems.length + ' 个</span></div>' +
      '<div class="doc-list">' + pendingHtml + '</div>' +
      (doneItems.length
        ? '<details class="done-fold"><summary>已完成 ' + doneItems.length + ' 项 · 事件与备忘录' + UI.icon('chev') + '</summary>' +
          '<div class="doc-list">' + doneHtml + '</div></details>'
        : '') +
      (periodic.length
        ? ''
        : '<div style="text-align:center;margin-top:18px"><button class="btn primary" data-ev-new-series type="button">' +
          UI.icon('plus') + '新建系列模板</button></div>');
  }

  /* ---------- 设置 ---------- */

  /* v2.39 城市名 → 坐标（open-meteo 的公开 geocoding，不需要 key） */
  async function geocodeCity(q) {
    try {
      const res = await fetch('https://geocoding-api.open-meteo.com/v1/search?name=' +
        encodeURIComponent(q) + '&count=1&language=zh&format=json', { cache: 'no-store' });
      if (!res.ok) return null;
      const d = await res.json();
      return (d && d.results && d.results[0]) ? d.results[0] : null;
    } catch (e) {
      return null;
    }
  }

  /* 设置页的抽屉：标题行就是分区标题（蓝色小竖条 + 手写体），点一下展开内容。
     状态记在 settings.settingsFolds 里，下次进来还是上次的样子。 */
  function setFoldSection(key, title, countText, bodyHtml, open) {
    return '<div class="set-fold' + (open ? ' open' : '') + '">' +
      '<button class="section-title set-fold-head" data-set-fold="' + key + '" type="button" aria-expanded="' +
      (open ? 'true' : 'false') + '" aria-controls="setBody-' + key + '">' +
      '<span>' + esc(title) + '</span>' +
      '<span class="title-side">' +
      (countText ? '<span class="count">' + esc(countText) + '</span>' : '') +
      '<i class="sf-chev" aria-hidden="true">' + UI.icon('chev') + '</i>' +
      '</span></button>' +
      '<div class="set-fold-body' + (open ? ' open' : '') + '" id="setBody-' + key + '">' + bodyHtml + '</div>' +
      '</div>';
  }

  async function settingsHtml() {
    const info = await DB.storageInfo();
    const pct = Math.min(100, Math.round(info.ratio * 100));
    const warn = info.ratio >= 0.8;
    let ocr = { total: 0, done: 0, empty: 0, failed: 0, pending: 0, none: 0, chars: 0 };
    let os = { enabled: true, cnOnly: false };
    if (window.OCRJob) {
      try {
        os = await OCRJob.loadSettings();
        ocr = await OCRJob.stats();
      } catch (e) { /* 统计失败不影响设置页 */ }
    }
    let hapticsOn = true;
    let weatherBg = true;
    let weatherCity = null;
    /* 抽屉开合状态：默认全收起，只露出标题行，页面短一大截 */
    let folds = {};
    try {
      hapticsOn = (await DB.getSetting('haptics', true)) !== false;
      weatherBg = (await DB.getSetting('weatherBg', true)) !== false;
      weatherCity = (await DB.getSetting('weatherCity', null)) || null;
      folds = (await DB.getSetting('settingsFolds', {})) || {};
    } catch (e) { /* 读不到按默认开 */ }
    /* v2.39 天气城市：手动指定优先，否则显示本次自动定位到的城市（走代理会定位到境外） */
    const autoPlace = document.documentElement.getAttribute('data-weather-place') || '';
    const cityDesc = weatherCity
      ? '当前：' + weatherCity.name + ' · 点击修改'
      : (autoPlace ? '自动定位：' + autoPlace + '（估计值）· 点击手动指定' : '自动按网络定位 · 点击手动指定');

    const typeRows = [
      ['文档', info.byType.doc, '#6C8BF5'],
      ['表格', info.byType.sheet, '#3F9E72'],
      ['PDF', info.byType.pdf, '#D2705F'],
      ['图片', info.byType.image, '#B08350'],
      ['其他', info.byType.other, '#A6AFC2']
    ].filter(function (t) { return t[1] > 0; });

    const legend = typeRows.map(function (t) {
      return '<span><i style="background:' + t[2] + '"></i>' + t[0] + ' ' + UI.fmtSize(t[1]) + '</span>';
    }).join('');

    return '<div class="topbar"><div>' +
      '<p class="meta">容量、模板与数据管理</p>' +
      '</div></div>' +

      '<div class="capacity neu">' +
      '<div class="cap-head"><div><span class="cap-num">' + UI.fmtSize(info.usage) + '</span><span class="cap-unit"> 已用</span></div>' +
      '<span class="cap-unit">' + (info.quota ? '配额 ' + UI.fmtSize(info.quota) : '配额未知') + '</span></div>' +
      '<div class="bar' + (warn ? ' warn' : '') + '"><i style="width:' + pct + '%"></i></div>' +
      '<div class="cap-legend">' + (legend || '<span>暂无文件占用</span>') + '</div>' +
      (warn ? '<div class="inline-hint warn" style="margin-top:10px">容量接近上限，建议导出备份后清理较早的文件</div>' : '') +
      '</div>' +

      setFoldSection('docs', '文档管理', info.count + ' 份', '<div class="setting-group">' +
      '<button class="setting-item neu press" data-bulk-manage type="button">' +
      '<span class="icon-box">' + UI.icon('trash') + '</span>' +
      '<span class="s-main"><span class="s-title">批量管理</span><span class="s-desc">勾选后删除，支持全选</span></span>' +
      '<span class="chev">' + UI.icon('chev') + '</span>' +
      '</button>' +
      '<button class="setting-item neu press" data-rowpanel-toggle type="button">' +
      '<span class="icon-box">' + UI.icon('sheet') + '</span>' +
      '<span class="s-main"><span class="s-title">命中行自动放大</span>' +
      '<span class="s-desc">搜索命中表格时，把整行横向信息同步提取到屏幕中央，便于逐项查看；不影响原文件高亮</span></span>' +
      '<span class="switch' + (state.searchRowPanel ? ' on' : '') + '"><i></i></span>' +
      '</button>' +
      '<button class="setting-item neu press" data-clear-all type="button">' +
      '<span class="icon-box other">' + UI.icon('database') + '</span>' +
      '<span class="s-main"><span class="s-title">清空全部数据</span><span class="s-desc">删除所有文件与记录，操作不可撤销</span></span>' +
      '<span class="chev">' + UI.icon('chev') + '</span>' +
      '</button>' +
      '</div>', folds.docs === true) +

      setFoldSection('appearance', '外观与效果', '', '<div class="setting-group">' +
      '<button class="setting-item neu press" data-haptics-toggle type="button">' +
      '<span class="icon-box">' + UI.icon('spark') + '</span>' +
      '<span class="s-main"><span class="s-title">按键触感反馈</span>' +
      '<span class="s-desc">手机上按下按键时给一次极短的轻振，水晶键的「按进去」更有实感；电脑端无效果</span></span>' +
      '<span class="switch' + (hapticsOn ? ' on' : '') + '"><i></i></span>' +
      '</button>' +
      '<button class="setting-item neu press" data-weather-toggle type="button">' +
      '<span class="icon-box">' + UI.icon('eye') + '</span>' +
      '<span class="s-main"><span class="s-title">背景跟随当日天气</span>' +
      '<span class="s-desc">按当天天气换背景形态：晴天白云、阴天灰白玻璃云、雨天淡蓝雨丝、雪天玻璃雪花；' +
      '每天联网查一次天气，只用于背景，不显示也不保存天气数据</span></span>' +
      '<span class="switch' + (weatherBg ? ' on' : '') + '"><i></i></span>' +
      '</button>' +
      '<button class="setting-item neu press" data-weather-city type="button">' +
      '<span class="icon-box">' + UI.icon('pin') + '</span>' +
      '<span class="s-main"><span class="s-title">天气城市</span>' +
      '<span class="s-desc">' + esc(cityDesc) + '；开着代理时网络定位会落到境外，背景天气就不准了，填自己的城市最稳妥</span></span>' +
      '<span class="chev">' + UI.icon('chev') + '</span>' +
      '</button>' +
      '</div>', folds.appearance === true) +

      setFoldSection('series', '系列模板', state.series.length + ' 个', '<div class="setting-group">' +
      state.series.map(function (s) {
        const cycleInfo = s.cycle === 'week' ? ' · 每周一份' : (s.cycle === 'month' ? ' · 每月一份' : '');
        const offInfo = (s.cycle && s.included === false) ? ' · 不参与事件统计' : '';
        return '<button class="setting-item neu press" data-edit-series="' + s.id + '" type="button">' +
          '<span class="icon-box">' + UI.icon('template') + '</span>' +
          '<span class="s-main"><span class="s-title">' + esc(s.name) + '</span><span class="s-desc">' + (s.fields || []).length + ' 个字段：' + (s.fields || []).map(function (f) { return esc(f.label); }).join('、') + cycleInfo + offInfo + '</span></span>' +
          '<span class="chev">' + UI.icon('chev') + '</span>' +
          '</button>';
      }).join('') +
      '<button class="setting-item neu press" data-new-series type="button">' +
      '<span class="icon-box">' + UI.icon('plus') + '</span>' +
      '<span class="s-main"><span class="s-title">新建系列模板</span><span class="s-desc">定义字段，统计表按字段生成</span></span>' +
      '<span class="chev">' + UI.icon('chev') + '</span>' +
      '</button>' +
      '</div>', folds.series === true) +

      setFoldSection('backup', '备份与恢复', '', '<div class="setting-group">' +
      '<button class="setting-item neu press" data-export-backup type="button">' +
      '<span class="icon-box">' + UI.icon('download') + '</span>' +
      '<span class="s-main"><span class="s-title">导出备份</span><span class="s-desc">记录与文件本体打包成一个 zip</span></span>' +
      '<span class="chev">' + UI.icon('chev') + '</span>' +
      '</button>' +
      '<button class="setting-item neu press" data-import-backup type="button">' +
      '<span class="icon-box">' + UI.icon('upload') + '</span>' +
      '<span class="s-main"><span class="s-title">恢复备份</span><span class="s-desc">选择 zip 文件导入，可合并或覆盖</span></span>' +
      '<span class="chev">' + UI.icon('chev') + '</span>' +
      '</button>' +
      '</div>', folds.backup === true) +

      setFoldSection('sync', '局域网同步', '', '<div class="setting-group">' +
      '<button class="setting-item neu press" data-sync-open type="button">' +
      '<span class="icon-box">' + UI.icon('database') + '</span>' +
      '<span class="s-main"><span class="s-title">与另一台设备直连</span><span class="s-desc">同一 WiFi 下扫码配对，电脑资料与待办实时同步到手机，不经过服务器；手机端也可从左上角菜单「扫码连接电脑」直接进入</span></span>' +
      '<span class="chev">' + UI.icon('chev') + '</span>' +
      '</button>' +
      '<button class="setting-item neu press" data-import-open type="button">' +
      '<span class="icon-box">' + UI.icon('file') + '</span>' +
      '<span class="s-main"><span class="s-title">从手机导入文件</span><span class="s-desc">选取本机文件归档，或导入电脑导出的备份 zip</span></span>' +
      '<span class="chev">' + UI.icon('chev') + '</span>' +
      '</button>' +
      '</div>', folds.sync === true) +

      setFoldSection('ocr', '图片文字识别',
      (ocr.total ? '已识别 ' + ocr.done + ' / ' + ocr.total + ' 张' : '暂无图片'), '<div class="setting-group">' +
      '<button class="setting-item neu press" data-ocr-toggle type="button">' +
      '<span class="icon-box">' + UI.icon('search') + '</span>' +
      '<span class="s-main"><span class="s-title">归档后自动识别图片文字</span>' +
      '<span class="s-desc">识别结果参与全文检索和关键词关联；识别在本机运行，图片不出设备</span></span>' +
      '<span class="switch' + (os.enabled ? ' on' : '') + '"><i></i></span>' +
      '</button>' +
      '<button class="setting-item neu press" data-ocr-lang type="button">' +
      '<span class="icon-box">' + UI.icon('template') + '</span>' +
      '<span class="s-main"><span class="s-title">识别语言</span>' +
      '<span class="s-desc">' + (os.cnOnly ? '仅中文 · 模型约 1.7MB，识别更快' : '中文 + 英文 · 模型约 3.7MB，中英混排更准') + '</span></span>' +
      '<span class="chev">' + UI.icon('chev') + '</span>' +
      '</button>' +
      '<button class="setting-item neu press" data-ocr-run type="button">' +
      '<span class="icon-box">' + UI.icon('spark') + '</span>' +
      '<span class="s-main"><span class="s-title">' + (ocr.done ? '重新识别全部图片' : '识别全部图片') + '</span>' +
      '<span class="s-desc">' + (OCRJob && OCRJob.pending() ? '队列中还有 ' + OCRJob.pending() + ' 张待处理' : (ocr.done ? '按当前语言重新识别，覆盖已识别的文字' : '把已归档的图片逐张识别，可随时停止')) + '</span></span>' +
      '<span class="chev">' + UI.icon('chev') + '</span>' +
      '</button>' +
      (ocr.chars
        ? '<button class="setting-item neu press" data-ocr-clear type="button">' +
        '<span class="icon-box other">' + UI.icon('trash') + '</span>' +
        '<span class="s-main"><span class="s-title">清除识别文字</span>' +
        '<span class="s-desc">删除全部识别文本（共 ' + ocr.chars + ' 字），图片本身保留</span></span>' +
        '<span class="chev">' + UI.icon('chev') + '</span>' +
        '</button>'
        : '') +
      '</div>' +
      '<div class="notice info" style="margin-top:10px">识别引擎与语言模型随应用一起放在本机，' +
      '第一次识别时加载（合计约 6~8MB，之后离线可用，建议在 WiFi 下做第一次）。' +
      '<strong>图片与识别结果都不会上传</strong>，也不经过任何服务器。</div>' +
      '<div class="notice info" style="margin-top:10px">印刷体、截图、表格里的文字识别效果较好；手写体、艺术字、模糊或倾斜的照片准确率有限，' +
      '可以在查看器里对照原图核对识别结果。</div>', folds.ocr === true) +

      setFoldSection('security', '数据安全', '',
      '<div class="notice">数据保存在这台设备的浏览器里，正常关闭、重开都不会丢。' +
      '<strong>清除浏览器数据、卸载浏览器、无痕模式、更换设备会导致数据丢失</strong>，备份文件是唯一兜底，建议定期导出。</div>' +
      '<div class="notice info" style="margin-top:10px">图片中的文字由本机识别后存进这条记录，保存在本机数据库里；' +
      '可以把识别文字单独清除，也可以随文件一起删除。识别过程不联网，不会把照片传给任何第三方。</div>', folds.security === true) +

      '<div class="section-title"><span>关于</span></div>' +
      '<div class="notice info">工作文件 · 本地档案版 v' + esc(window.APP_VERSION || '2.42.0') + ' · 数据不上传，无账号，无云端。' +
      '<br>可添加到手机主屏幕，像应用一样全屏使用。</div>';
  }

  /* ---------- 抽屉表单 ---------- */

  function fieldRowHtml(f, value) {
    const type = f.type === 'number' ? 'number' : (f.type === 'date' ? 'date' : 'text');
    const val = value == null ? '' : value;
    return '<div class="field"><label for="fld-' + f.key + '">' + esc(f.label) + '</label>' +
      '<input class="input" id="fld-' + f.key + '" data-field="' + f.key + '" type="' + type + '" value="' + esc(val) + '" placeholder="' + (type === 'number' ? '填数字' : '选填') + '"></div>';
  }

  function formHtml(doc, mode) {
    const isEdit = mode === 'edit';
    const kind = Parser.kindOf(doc.name || '');
    const seriesOptions = '<option value="">不归入系列</option>' + state.series.map(function (s) {
      return '<option value="' + s.id + '"' + (doc.seriesId === s.id ? ' selected' : '') + '>' + esc(s.name) + '</option>';
    }).join('') + '<option value="__new__">＋ 新建系列…</option>';

    const folderOptions = '<option value="">不放入文件夹</option>' + orderedFolders().map(function (o) {
      const pad = o.depth > 0 ? '└ '.repeat(1) : '';
      const prefix = o.depth > 0 ? '　'.repeat(Math.min(o.depth, 3) - 1) + pad : '';
      return '<option value="' + o.f.id + '"' + (doc.folderId === o.f.id ? ' selected' : '') + '>' +
        prefix + esc(o.f.name) + '</option>';
    }).join('') + '<option value="__newfolder__">＋ 新建文件夹…</option>';

    const s = doc.seriesId ? seriesById(doc.seriesId) : null;
    const dynamicFields = s ? (s.fields || []).map(function (f) {
      return fieldRowHtml(f, doc.fields ? doc.fields[f.key] : '');
    }).join('') : '';
    let parseHint = doc.extractStatus === 'done'
      ? ' · 已提取 ' + (doc.fullText || '').length + ' 字'
      : (doc.extractStatus === 'failed' ? ' · 正文未提取'
        : (doc.extractStatus === 'skipped'
          ? (kind === 'image' ? ' · 图片无文字层' : ' · 暂不提取正文') : ''));
    if (kind === 'image') {
      const st = doc.ocrStatus || 'none';
      if (st === 'done') parseHint = ' · 已识别文字 ' + (doc.ocrChars || (doc.ocrText || '').length) + ' 字';
      else if (st === 'pending') parseHint = ' · 文字识别中';
      else if (st === 'failed') parseHint = ' · 文字识别失败';
      else if (st === 'empty') parseHint = ' · 未识别到文字';
      else parseHint = ' · 文字待识别';
    }
    if (doc.seq != null) parseHint += ' · 序号 ' + doc.seq;
    if (doc.fileModified) parseHint += ' · 文件时间 ' + UI.fmtDate(DB.toISO(new Date(doc.fileModified)), true);

    return '<div class="form">' +
      '<div class="setting-item neu" style="cursor:default">' +
      '<span class="icon-box ' + kind + '">' + UI.icon(UI.kindIcon(kind)) + '</span>' +
      '<span class="s-main"><span class="s-title">' + esc(doc.name) + '</span>' +
      '<span class="s-desc">' + UI.fmtSize(doc.size) + (doc.ext ? ' · ' + doc.ext.toUpperCase() : '') + parseHint +
      '</span></span></div>' +

      '<div class="field"><label for="docName">文件名称</label>' +
      '<input class="input" id="docName" value="' + esc(doc.name) + '"></div>' +

      '<div class="input-row">' +
      '<div class="field"><label for="fileDate">文件名日期</label>' +
      '<input class="input" id="fileDate" type="date" value="' + esc(doc.fileDate || '') + '">' +
      '<span class="hint">' + (doc.fileDate ? (doc.dateSource === 'name' ? '从文件名识别' : '手动填写') : '未识别，可手动补录') + '</span></div>' +
      '<div class="field"><label for="archiveDate">归档日期</label>' +
      '<input class="input" id="archiveDate" type="date" value="' + esc(doc.archiveDate || DB.todayISO()) + '"></div>' +
      '</div>' +

      '<div class="field"><label for="docFolder">归档到文件夹<span class="hint">用于整理，与统计无关</span></label>' +
      '<select class="input" id="docFolder">' + folderOptions + '</select>' +
      '<div class="series-new" id="folderNew" hidden>' +
      '<div class="series-new-row">' +
      '<input class="input" id="newFolderName" placeholder="文件夹名称，如 2026 秋季学期">' +
      '<button class="btn primary" data-create-folder type="button">新建</button>' +
      '</div>' +
      '<span class="hint">文件夹只负责摆放；要让同批文件出一张统计表，请用上面的「所属系列」</span>' +
      '</div></div>' +

      '<div class="field"><label for="docSeries">所属系列<span class="hint">可直接新建</span></label>' +
      '<select class="input" id="docSeries">' + seriesOptions + '</select>' +
      '<div class="series-new" id="seriesNew" hidden>' +
      '<div class="series-new-row">' +
      '<input class="input" id="newSeriesName" placeholder="新系列名称，如 数学教研">' +
      '<button class="btn primary" data-create-series type="button">新建</button>' +
      '</div>' +
      '<span class="hint">先在设置里新建模板可以定义字段；这里建好的系列，字段可稍后在「个人设置 → 新建系列模板」补充</span>' +
      '</div>' +
      '<span class="hint">' + (state.series.length ? '同系列文档会进入一张统计表' : '还没有模板，可在设置里新建') + '</span></div>' +

      '<div id="fieldZone">' + (dynamicFields ? '<div class="form">' + dynamicFields + '</div>' : '') + '</div>' +

      '<div class="field"><label for="docNote">备注</label>' +
      '<textarea class="input" id="docNote" placeholder="选填">' + esc(doc.note || '') + '</textarea></div>' +

      '<div class="form-actions">' +
      '<button class="btn" data-cancel type="button">取消</button>' +
      '<button class="btn primary" data-save="' + mode + '" type="button">' + (isEdit ? '保存修改' : '归档保存') + '</button>' +
      '</div>' +
      (isEdit ? '<div class="form-actions">' +
        '<button class="btn" data-open-file type="button">' + UI.icon('eye') + '查看文件</button>' +
        '<button class="btn" data-replace type="button">' + UI.icon('upload') + '替换文件</button>' +
        '<button class="btn danger" data-delete type="button">' + UI.icon('trash') + '删除</button>' +
        '</div>' : '') +
      '</div>';
  }

  function collectForm(root, base) {
    const nameEl = root.querySelector('#docName');
    const fileEl = root.querySelector('#fileDate');
    const archEl = root.querySelector('#archiveDate');
    const seriesEl = root.querySelector('#docSeries');
    const folderEl = root.querySelector('#docFolder');
    const noteEl = root.querySelector('#docNote');
    const fields = {};
    UI.$$('[data-field]', root).forEach(function (el) {
      const key = el.getAttribute('data-field');
      if (el.value !== '') fields[key] = el.value;
    });
    return Object.assign({}, base, {
      name: nameEl ? nameEl.value.trim() : base.name,
      fileDate: fileEl ? fileEl.value : base.fileDate,
      archiveDate: archEl ? archEl.value : base.archiveDate,
      seriesId: seriesEl && seriesEl.value ? parseInt(seriesEl.value, 10) : null,
      folderId: folderEl && folderEl.value && folderEl.value.indexOf('__') !== 0
        ? parseInt(folderEl.value, 10) : null,
      note: noteEl ? noteEl.value.trim() : '',
      fields: fields,
      dateSource: base.dateSource === 'name' && fileEl && fileEl.value === base.fileDate ? 'name' : 'manual'
    });
  }

  /* 归档抽屉里就地新建系列：建好后自动选中，并渲染该系列的字段 */
  async function createSeriesInline(body) {
    const nameEl = body.querySelector('#newSeriesName');
    const name = nameEl ? nameEl.value.trim() : '';
    if (!name) { UI.toast('先填写新系列的名称'); if (nameEl) nameEl.focus(); return null; }
    const dup = state.series.filter(function (s) { return s.name === name; })[0];
    if (dup) {
      UI.toast('已有同名系列，已直接选中');
      state.series = await DB.listSeries();
      return dup.id;
    }
    const id = await DB.addSeries({ name: name, fields: [] });
    state.series = await DB.listSeries();
    UI.toast('已新建系列「' + name + '」', 'ok');
    return id;
  }

  /* ---------- 自定义关键词关联 ---------- */

  function openKwCustom() {
    let picked = (state.kwPinned || []).slice();
    const cands = Keywords.collect(state.docs, 60);

    function chipsHtml() {
      if (!picked.length) {
        return '<p class="kw-tip muted">还没有关联词。从下方候选里点选，或直接输入一个词。</p>';
      }
      return '<div class="kw-chips">' + picked.map(function (w) {
        return '<button class="kw-chip on" data-kw-remove="' + esc(w) + '" type="button">' + esc(w) + UI.icon('close') + '</button>';
      }).join('') + '</div>';
    }

    function candHtml() {
      if (!cands.length) return '<p class="kw-tip muted">文档正文还太少，先直接输入关键词即可。</p>';
      return '<div class="kw-cands">' + cands.map(function (c) {
        const on = picked.indexOf(c.word) >= 0;
        return '<button class="kw-cand' + (on ? ' on' : '') + '" data-kw-toggle="' + esc(c.word) + '" type="button">' +
          esc(c.word) + '<b>' + c.count + '</b></button>';
      }).join('') + '</div>';
    }

    const html =
      '<div class="form">' +
      '<div class="field"><label>已关联的关键词<span class="hint">显示在「信息查询」页关键词关联表最上方</span></label>' +
      '<div id="kwPicked">' + chipsHtml() + '</div></div>' +

      '<div class="field"><label for="kwNew">手动添加</label>' +
      '<div class="kw-add-row">' +
      '<input class="input" id="kwNew" maxlength="12" placeholder="如：教研、成绩分析" autocomplete="off">' +
      '<button class="btn primary" data-kw-add type="button">添加</button>' +
      '</div><span class="hint">最多 12 个；即使只出现在 1 份文件里也会照常显示</span></div>' +

      '<div class="section-title"><span>从文档里挑</span><span class="count">按出现份数</span></div>' +
      '<div id="kwCands">' + candHtml() + '</div>' +

      '<div class="form-actions">' +
      '<button class="btn" data-kw-cancel type="button">取消</button>' +
      '<button class="btn primary" data-kw-save type="button">保存关联</button>' +
      '</div></div>';

    UI.openDrawer('自定义关键词关联', html, function (body) {
      function repaint() {
        const p = body.querySelector('#kwPicked');
        const c = body.querySelector('#kwCands');
        if (p) p.innerHTML = chipsHtml();
        if (c) c.innerHTML = candHtml();
      }

      function addWord(w) {
        const word = String(w || '').trim().slice(0, 12);
        if (!word) return;
        if (picked.indexOf(word) >= 0) { UI.toast('这个词已经在列表里'); return; }
        if (picked.length >= 12) { UI.toast('最多关联 12 个词'); return; }
        picked.push(word);
        repaint();
      }

      body.addEventListener('click', async function (e) {
        const toggle = e.target.closest('[data-kw-toggle]');
        if (toggle) { addWord(toggle.getAttribute('data-kw-toggle')); return; }

        const rm = e.target.closest('[data-kw-remove]');
        if (rm) {
          const w = rm.getAttribute('data-kw-remove');
          picked = picked.filter(function (x) { return x !== w; });
          repaint();
          return;
        }

        if (e.target.closest('[data-kw-add]')) {
          const input = body.querySelector('#kwNew');
          addWord(input ? input.value : '');
          if (input) { input.value = ''; input.focus(); }
          return;
        }

        if (e.target.closest('[data-kw-cancel]')) { UI.closeDrawer(); return; }

        if (e.target.closest('[data-kw-save]')) {
          await DB.setSetting('kwPinned', picked);
          state.kwPinned = picked.slice();
          UI.closeDrawer();
          await render('home');
          UI.toast(picked.length ? '已关联 ' + picked.length + ' 个关键词' : '已清空自定义关联', 'ok');
        }
      });

      body.addEventListener('keydown', function (e) {
        if (e.key !== 'Enter') return;
        if (!e.target.closest('#kwNew')) return;
        e.preventDefault();
        const input = e.target;
        addWord(input.value);
        input.value = '';
      });
    });
  }

  /* ---------- 文件夹：新建 / 重命名 / 删除 ---------- */

  async function createFolder(rawName) {
    const name = String(rawName || '').trim();
    if (!name) { UI.toast('先填写文件夹名称'); return null; }
    const dup = state.folders.filter(function (f) { return f.name === name; })[0];
    if (dup) {
      UI.toast('已有同名文件夹，已直接选中');
      return dup.id;
    }
    const id = await DB.addFolder(name);
    state.folders = await DB.listFolders();
    return id;
  }

  function fillFolderOptions(folderEl, selectedId) {
    if (!folderEl) return;
    const items = orderedFolders().map(function (o) {
      const prefix = o.depth > 0 ? '　'.repeat(Math.min(o.depth, 3) - 1) + '└ ' : '';
      return '<option value="' + o.f.id + '"' + (selectedId === o.f.id ? ' selected' : '') + '>' +
        prefix + esc(o.f.name) + '</option>';
    }).join('');
    folderEl.innerHTML = '<option value="">不放入文件夹</option>' + items + '<option value="__newfolder__">＋ 新建文件夹…</option>';
    folderEl.value = selectedId ? String(selectedId) : '';
  }

  /* 抽屉式编辑器：新建（folder 为空，可指定上级）或重命名 */
  function openFolderEditor(folder, parentId) {
    const isEdit = !!folder;
    const parentName = !isEdit && parentId ? folderPath(parentId) : '';
    const html =
      '<div class="form">' +
      '<div class="field"><label for="folderName">文件夹名称</label>' +
      '<input class="input" id="folderName" maxlength="30" placeholder="如：2026 秋季学期 / 职称材料 / 班级照片" value="' + esc(isEdit ? folder.name : '') + '">' +
      '<span class="hint">' + (parentName
        ? '将建在「' + esc(parentName) + '」里面，成为它的子文件夹；'
        : '文件夹只用于整理摆放，不影响统计表；') + '删除文件夹不会删除里面的文件</span></div>' +
      '<div class="form-actions">' +
      '<button class="btn" data-cancel type="button">取消</button>' +
      '<button class="btn primary" data-folder-save type="button">' + (isEdit ? '保存名称' : '创建文件夹') + '</button>' +
      '</div></div>';

    UI.openDrawer(isEdit ? '重命名文件夹' : (parentName ? '新建子文件夹' : '新建文件夹'), html, function (body) {
      const input = body.querySelector('#folderName');
      if (input) setTimeout(function () { input.focus(); }, 60);

      async function save() {
        const name = input ? input.value.trim() : '';
        if (!name) { UI.toast('先填写文件夹名称'); if (input) input.focus(); return; }
        const dup = state.folders.filter(function (f) {
          return f.name === name && (!isEdit || f.id !== folder.id);
        })[0];
        if (dup) { UI.toast('已有同名文件夹'); return; }
        if (isEdit) {
          await DB.updateFolder(folder.id, { name: name });
          UI.toast('已重命名', 'ok');
        } else {
          const id = await DB.addFolder(name, parentId || null);
          /* 在文件夹里新建子文件夹：留在当前文件夹，立刻能看到新色块；顶层新建才跳进去 */
          state.archive.folder = String(parentId || id);
          UI.toast('已新建文件夹「' + name + '」', 'ok');
        }
        await loadAll();
        UI.closeDrawer();
        await render('archive');
      }

      body.addEventListener('click', async function (e) {
        if (e.target.closest('[data-cancel]')) { UI.closeDrawer(); return; }
        if (e.target.closest('[data-folder-save]')) await save();
      });
      body.addEventListener('keydown', async function (e) {
        if (e.key === 'Enter' && e.target.id === 'folderName') { e.preventDefault(); await save(); }
      });
    });
  }

  /* 移动文件夹：选一个新上级（不能选自己或自己的子文件夹），选「顶层」回到第一级 */
  function openFolderMover(folder) {
    const candidates = state.folders.filter(function (f) {
      return f.id !== folder.id && !isDescendantFolder(f.id, folder.id);
    });
    const curParent = folder.parentId ? folderPath(folder.parentId) : '顶层';

    function listHtml() {
      const rows =
        '<button class="mv-row' + (!folder.parentId ? ' on' : '') + '" data-mv-to="" type="button">' +
        UI.icon('archive') + '<span class="mv-name">顶层（第一级）</span>' +
        (!folder.parentId ? '<span class="mv-cur">当前位置</span>' : '') + '</button>' +
        candidates.map(function (f) {
          const isCur = folder.parentId === f.id;
          return '<button class="mv-row' + (isCur ? ' on' : '') + '" data-mv-to="' + f.id + '" type="button">' +
            UI.icon('folder') + '<span class="mv-name">' + esc(folderPath(f.id)) + '</span>' +
            (isCur ? '<span class="mv-cur">当前位置</span>' : '') + '</button>';
        }).join('');
      return rows || '<p class="kw-tip muted">还没有其他文件夹可以选</p>';
    }

    const html =
      '<div class="form">' +
      '<div class="field"><label>移动「' + esc(folder.name) + '」到<span class="hint">它里面的文件和子文件夹会跟着一起移动</span></label>' +
      '<div class="mv-list" id="mvList">' + listHtml() + '</div></div>' +
      '<div class="form-actions"><button class="btn" data-cancel type="button">取消</button></div>' +
      '</div>';

    UI.openDrawer('移动文件夹', html, function (body) {
      body.addEventListener('click', async function (e) {
        if (e.target.closest('[data-cancel]')) { UI.closeDrawer(); return; }
        const row = e.target.closest('[data-mv-to]');
        if (!row) return;
        const to = row.getAttribute('data-mv-to');
        const target = to === '' ? null : parseInt(to, 10);
        if ((folder.parentId || null) === target) { UI.toast('它已经在这个位置了'); return; }
        try {
          await DB.moveFolder(folder.id, target);
          UI.toast(target ? '已移动到「' + folderPath(target) + '」' : '已移动到顶层', 'ok');
          await loadAll();
          UI.closeDrawer();
          await render('archive');
        } catch (err) {
          UI.toast(err.message || '移动失败', 'err');
        }
      });
    });
  }

  async function removeFolder(id) {
    const f = folderById(id);
    if (!f) return;
    const n = folderDeepCount(id);
    const kids = folderKids(id).length;
    const ok = await UI.confirm({
      title: '删除文件夹「' + f.name + '」',
      message: (n ? '里面共 ' + n + ' 份文件（含子文件夹）会退回「未归类」，文件本身不会被删除。' : '文件夹为空，删除后不可恢复。') +
        (kids ? '它的 ' + kids + ' 个子文件夹会上移一级。' : ''),
      okText: '删除文件夹',
      cancelText: '再想想',
      danger: true
    });
    if (!ok) return;
    await DB.deleteFolder(id);
    state.archive.folder = 'all';
    await loadAll();
    await render('archive');
    UI.toast('已删除文件夹', 'ok');
  }

  function fillSeriesOptions(seriesEl, selectedId) {    if (!seriesEl) return;
    const head = '<option value="">不归入系列</option>';
    const items = state.series.map(function (s) {
      return '<option value="' + s.id + '"' + (selectedId === s.id ? ' selected' : '') + '>' + esc(s.name) + '</option>';
    }).join('');
    seriesEl.innerHTML = head + items + '<option value="__new__">＋ 新建系列…</option>';
    seriesEl.value = selectedId ? String(selectedId) : '';
  }

  function paintFieldZone(body, seriesId) {
    const zone = body.querySelector('#fieldZone');
    if (!zone) return;
    const s = seriesId ? seriesById(seriesId) : null;
    const current = {};
    UI.$$('[data-field]', body).forEach(function (el) { current[el.getAttribute('data-field')] = el.value; });
    zone.innerHTML = s && (s.fields || []).length
      ? '<div class="form">' + (s.fields || []).map(function (f) {
        return fieldRowHtml(f, current[f.key] || '');
      }).join('') + '</div>'
      : '';
  }

  async function openDocForm(doc, mode) {
    UI.openDrawer(mode === 'edit' ? '文件详情' : '归档新文件', formHtml(doc, mode), function (body) {
      const seriesEl = body.querySelector('#docSeries');
      const newBox = body.querySelector('#seriesNew');
      if (seriesEl) {
        seriesEl.addEventListener('change', function () {
          if (seriesEl.value === '__new__') {
            if (newBox) newBox.hidden = false;
            const input = body.querySelector('#newSeriesName');
            if (input) setTimeout(function () { input.focus(); }, 40);
            return;
          }
          if (newBox) newBox.hidden = true;
          paintFieldZone(body, parseInt(seriesEl.value, 10) || null);
        });
      }

      /* 新系列名称里按回车＝点「新建」 */
      body.addEventListener('keydown', async function (e) {
        if (e.key !== 'Enter') return;
        if (e.target.closest('#newFolderName')) {
          e.preventDefault();
          const fid = await createFolder(e.target.value);
          if (!fid) return;
          fillFolderOptions(body.querySelector('#docFolder'), fid);
          const fbox = body.querySelector('#folderNew');
          if (fbox) fbox.hidden = true;
          return;
        }
        if (!e.target.closest('#newSeriesName')) return;
        e.preventDefault();
        const id = await createSeriesInline(body);
        if (!id) return;
        fillSeriesOptions(seriesEl, id);
        if (newBox) newBox.hidden = true;
        paintFieldZone(body, id);
      });

      /* 归档到文件夹：下拉里选「＋ 新建文件夹…」就地展开输入框 */
      const folderEl = body.querySelector('#docFolder');
      const fNewBox = body.querySelector('#folderNew');
      if (folderEl) {
        folderEl.addEventListener('change', function () {
          if (folderEl.value === '__newfolder__') {
            if (fNewBox) fNewBox.hidden = false;
            const fi = body.querySelector('#newFolderName');
            if (fi) setTimeout(function () { fi.focus(); }, 40);
            return;
          }
          if (fNewBox) fNewBox.hidden = true;
        });
      }

      body.addEventListener('click', async function (e) {
        if (e.target.closest('[data-cancel]')) { UI.closeDrawer(); return; }

        if (e.target.closest('[data-create-series]')) {
          const id = await createSeriesInline(body);
          if (!id) return;
          fillSeriesOptions(seriesEl, id);
          if (newBox) newBox.hidden = true;
          paintFieldZone(body, id);
          return;
        }

        if (e.target.closest('[data-create-folder]')) {
          const fid = await createFolder(body.querySelector('#newFolderName') ? body.querySelector('#newFolderName').value : '');
          if (!fid) return;
          fillFolderOptions(body.querySelector('#docFolder'), fid);
          const fbox = body.querySelector('#folderNew');
          if (fbox) fbox.hidden = true;
          return;
        }

        const saveBtn = e.target.closest('[data-save]');
        if (saveBtn) {
          if (seriesEl && seriesEl.value === '__new__') {
            const id = await createSeriesInline(body);
            if (!id) return;
            fillSeriesOptions(seriesEl, id);
            if (newBox) newBox.hidden = true;
            paintFieldZone(body, id);
          }
          if (folderEl && folderEl.value === '__newfolder__') {
            const fnameEl = body.querySelector('#newFolderName');
            const fid = await createFolder(fnameEl ? fnameEl.value : '');
            if (!fid) return;
            fillFolderOptions(folderEl, fid);
            const fbox = body.querySelector('#folderNew');
            if (fbox) fbox.hidden = true;
          }
          const data = collectForm(body, doc);
          if (!data.name) { UI.toast('文件名不能为空'); return; }
          if (!data.archiveDate) { UI.toast('归档日期不能为空'); return; }
          /* 新归档且没选文件夹：标题里含文件夹名就自动放入 */
          if (mode !== 'edit' && !data.folderId) data.folderId = matchFolderByName(data.name);
          saveBtn.disabled = true;
          try {
            const beforeEvents = Events.compute(state.docs, state.series, DB.todayISO());
            let newId = null;
            if (mode === 'edit') {
              await DB.updateDocument(doc.id, data);
              UI.toast('已保存', 'ok');
            } else {
              newId = await DB.addDocument(data);
              UI.toast('已归档', 'ok');
            }
            await loadAll();
            const newly = Events.newlyDone(
              beforeEvents,
              Events.compute(state.docs, state.series, DB.todayISO())
            );
            UI.closeDrawer();
            await window.App.refresh();
            if (newId) queueOcrFor(newId, data.name);
            if (newly.length) {
              UI.celebrate('「' + newly[0].seriesName + '」已完成', newly[0].label + ' · 本周期归档齐了');
            }
          } catch (err) {
            saveBtn.disabled = false;
            UI.toast(err && err.name === 'QuotaError' ? err.message : ('保存失败：' + (err && err.message ? err.message : '未知错误')), 'err');
          }
          return;
        }

        if (e.target.closest('[data-open-file]')) {
          Viewer.open(doc);
          return;
        }

        if (e.target.closest('[data-replace]')) {
          const input = document.createElement('input');
          input.type = 'file';
          input.style.display = 'none';
          document.body.appendChild(input);
          input.onchange = async function () {
            const file = input.files && input.files[0];
            input.remove();
            if (!file) return;
            try {
              await DB.assertSpace(file.size);
              const parsed = await Parser.extractText(file);
              const seqInfo = Parser.seqInfo(file.name);
              await DB.updateDocument(doc.id, {
                name: file.name,
                ext: Parser.extOf(file.name),
                mime: file.type || '',
                size: file.size,
                blob: file,
                seq: seqInfo.seq,
                seqTag: seqInfo.tag,
                fileModified: file.lastModified || 0,
                fullText: parsed.text,
                extractStatus: parsed.status,
                ocrText: '',
                ocrStatus: 'none',
                ocrChars: 0
              });
              UI.toast('文件已替换', 'ok');
              UI.closeDrawer();
              await window.App.refresh();
              queueOcrFor(doc.id, file.name);
            } catch (err) {
              UI.toast(err && err.name === 'QuotaError' ? err.message : '替换失败', 'err');
            }
          };
          input.click();
          return;
        }

        if (e.target.closest('[data-delete]')) {
          const ok = await UI.confirm({
            title: '删除这份文件？',
            message: '「' + esc(doc.name) + '」的文件本体和记录会一起删除，无法恢复。',
            okText: '删除',
            danger: true
          });
          if (!ok) return;
          await DB.deleteDocument(doc.id);
          UI.closeDrawer();
          UI.toast('已删除', 'ok');
          await window.App.refresh();
        }
      });
    });
  }

  function newDocTemplate(file, parsedDate, parsed) {
    const info = Parser.seqInfo(file.name);
    return {
      name: file.name,
      ext: Parser.extOf(file.name),
      mime: file.type || '',
      size: file.size,
      blob: file,
      archiveDate: DB.todayISO(),
      fileDate: parsedDate ? parsedDate.date : '',
      dateSource: parsedDate ? 'name' : 'manual',
      fullText: parsed ? parsed.text : '',
      extractStatus: parsed ? parsed.status : 'pending',
      seq: info.seq,
      seqTag: info.tag,
      fileModified: file.lastModified || 0,
      seriesId: null,
      /* 标题里含文件夹名时自动归档，如「期末材料清单.xlsx」自动进「期末材料」 */
      folderId: matchFolderByName(file.name),
      fields: {},
      note: ''
    };
  }

  /* ---------- 压缩包：导入时自动解包（zip 本体不入库） ---------- */

  const ZIP_MAX_ENTRY = 40 * 1024 * 1024;   /* 单个成员上限 */
  const ZIP_MAX_TOTAL = 300 * 1024 * 1024;  /* 解压后总量上限 */
  const ZIP_MAX_FILES = 200;                /* 最多展开多少个文件 */
  const ZIP_SKIP_EXT = ['exe', 'dll', 'msi', 'bat', 'cmd', 'sh', 'app', 'apk', 'dmg', 'iso', 'scr', 'jar'];

  function isJunkEntry(path) {
    return /(^|\/)__MACOSX\//i.test(path) || /(^|\/)\._/.test(path) ||
      /(^|\/)\.DS_Store$/i.test(path) || /(^|\/)Thumbs\.db$/i.test(path) ||
      /~\$/.test(path) || /(^|\/)\.git\//i.test(path);
  }

  function entryBaseName(path) {
    const parts = String(path).split('/');
    return parts[parts.length - 1] || String(path);
  }

  function mimeOfName(name) {
    const map = {
      docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      pdf: 'application/pdf',
      txt: 'text/plain', md: 'text/markdown', log: 'text/plain', csv: 'text/csv',
      doc: 'application/msword', xls: 'application/vnd.ms-excel',
      jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
      webp: 'image/webp', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff'
    };
    return map[Parser.extOf(name)] || 'application/octet-stream';
  }

  /* 把列表里的 .zip 展开成内部文件，其余文件原样保留 */
  async function expandArchives(list) {
    const out = [];
    const notes = [];
    for (let i = 0; i < list.length; i++) {
      const file = list[i];
      if (Parser.extOf(file.name) !== 'zip') { out.push(file); continue; }
      if (!window.JSZip) { notes.push(file.name + '：缺少解压组件，已跳过'); continue; }
      UI.progress(true, 15, '正在解压「' + file.name + '」');
      try {
        const zip = await window.JSZip.loadAsync(await file.arrayBuffer());
        /* 应用自己的备份包有 data.json + manifest.json，不能当普通压缩包摊开 */
        if (zip.file('data.json') && zip.file('manifest.json')) {
          notes.push(file.name + ' 是本应用的备份包，请到「设置 → 备份与恢复」里导入');
          continue;
        }
        const names = Object.keys(zip.files).filter(function (p) {
          return !zip.files[p].dir && !isJunkEntry(p);
        });
        let picked = 0;
        let skipped = 0;
        let bytes = 0;
        const used = {};
        for (let j = 0; j < names.length; j++) {
          const path = names[j];
          if (picked >= ZIP_MAX_FILES || ZIP_SKIP_EXT.indexOf(Parser.extOf(path)) >= 0) { skipped++; continue; }
          let blob;
          try { blob = await zip.files[path].async('blob'); } catch (e) { skipped++; continue; }
          if (!blob || !blob.size || blob.size > ZIP_MAX_ENTRY || bytes + blob.size > ZIP_MAX_TOTAL) {
            skipped++;
            continue;
          }
          bytes += blob.size;
          /* 不同目录下可能有同名文件，重名时补序号，避免互相覆盖 */
          let name = entryBaseName(path);
          if (used[name]) {
            used[name] += 1;
            const dot = name.lastIndexOf('.');
            name = (dot > 0 ? name.slice(0, dot) : name) + ' (' + used[name] + ')' + (dot > 0 ? name.slice(dot) : '');
          } else {
            used[name] = 1;
          }
          out.push(new File([blob], name, { type: mimeOfName(name) }));
          picked++;
          if (j % 8 === 0) UI.progress(true, 15 + Math.round(j / names.length * 75), '正在解压 ' + picked + ' 个文件…');
        }
        if (picked) {
          notes.push(file.name + ' 解出 ' + picked + ' 个文件' + (skipped ? '（跳过 ' + skipped + ' 个：空文件、超体积或可执行文件）' : ''));
        } else {
          notes.push(file.name + ' 内没有可归档的文件');
        }
      } catch (e) {
        notes.push(file.name + ' 无法解压（' + ((e && e.message) || '文件可能已加密或损坏') + '）');
      }
    }
    UI.progress(false);
    return { files: out, notes: notes };
  }

  async function handleFiles(files) {
    let list = Array.prototype.slice.call(files || []);
    if (!list.length) return;

    /* 压缩包在导入阶段就摊开，不把 zip 本体存进库 */
    const hasZip = list.some(function (f) { return Parser.extOf(f.name) === 'zip'; });
    if (hasZip) {
      const res = await expandArchives(list);
      if (res.notes.length) UI.toast(res.notes.join('；'), res.files.length ? 'ok' : 'err');
      list = res.files;
      if (!list.length) return;
    }

    if (list.length === 1) {
      const file = list[0];
      UI.progress(true, 12, '正在读取「' + file.name + '」');
      const parsedDate = Parser.parseDateFromName(file.name);
      const parsed = await Parser.extractText(file);
      UI.progress(false);
      await openDocForm(newDocTemplate(file, parsedDate, parsed), 'add');
      return;
    }

    /* 多文件上传：先选一个目标文件夹（可交给按名称自动匹配），一次归入同一目录 */
    openBatchArchive(list);
  }

  /* 批量上传确认页：列出所选文件 + 统一选目标文件夹 + 确认归档 */
  function openBatchArchive(list) {
    function fileRows() {
      return list.map(function (f, i) {
        return '<div class="ba-row"><span class="ba-idx">' + (i + 1) + '</span>' +
          '<span class="ba-name">' + esc(f.name) + '</span>' +
          '<span class="ba-size">' + UI.fmtSize(f.size) + '</span></div>';
      }).join('');
    }

    const html =
      '<div class="form">' +
      '<div class="field"><label>已选择 ' + list.length + ' 份文件</label>' +
      '<div class="ba-list">' + fileRows() + '</div>' +
      '<span class="hint">这些文件会归入下面同一个文件夹</span></div>' +

      '<div class="field"><label for="baFolder">归入文件夹</label>' +
      '<select class="input" id="baFolder">' +
      '<option value="auto">按文件名自动匹配（推荐）</option>' +
      '<option value="">不放入文件夹</option>' +
      orderedFolders().map(function (o) {
        const prefix = o.depth > 0 ? '　'.repeat(Math.min(o.depth, 3) - 1) + '└ ' : '';
        return '<option value="' + o.f.id + '">' + prefix + esc(folderPath(o.f.id)) + '</option>';
      }).join('') +
      '</select>' +
      '<span class="hint">自动匹配：文件名里含文件夹名称的文字（如「期末材料清单」→「期末材料」）就归入该文件夹</span>' +
      '</div>' +

      '<div class="form-actions">' +
      '<button class="btn" data-ba-cancel type="button">取消</button>' +
      '<button class="btn primary" data-ba-ok type="button">归档 ' + list.length + ' 份</button>' +
      '</div></div>';

    UI.openDrawer('批量归档', html, function (body) {
      body.addEventListener('click', async function (e) {
        if (e.target.closest('[data-ba-cancel]')) { UI.closeDrawer(); return; }
        if (!e.target.closest('[data-ba-ok]')) return;

        const sel = body.querySelector('#baFolder');
        const mode = sel ? sel.value : 'auto';
        const fixed = mode !== 'auto' && mode !== '' ? parseInt(mode, 10) : null;
        const useAuto = mode === 'auto';
        const okBtn = e.target.closest('[data-ba-ok]');
        okBtn.disabled = true;

        let okN = 0;
        let failN = 0;
        let autoN = 0;
        const newIds = [];
        const beforeEvents = Events.compute(state.docs, state.series, DB.todayISO());
        for (let i = 0; i < list.length; i++) {
          const file = list[i];
          UI.progress(true, Math.round(i / list.length * 100), '正在归档 ' + (i + 1) + '/' + list.length + '：' + file.name);
          try {
            const parsedDate = Parser.parseDateFromName(file.name);
            const parsed = await Parser.extractText(file);
            const tpl = newDocTemplate(file, parsedDate, parsed);
            tpl.folderId = useAuto ? (matchFolderByName(file.name) || null) : fixed;
            if (useAuto && tpl.folderId) autoN++;
            const id = await DB.addDocument(tpl);
            newIds.push(id);
            okN++;
          } catch (err) {
            failN++;
            console.warn('[归档失败]', file.name, err);
          }
        }
        UI.progress(false);
        UI.closeDrawer();
        if (newIds.length && window.OCRJob) {
          OCRJob.loadSettings().then(function (st) {
            if (st.enabled) OCRJob.enqueueMany(newIds);
          });
        }
        await window.App.refresh();
        const newly = Events.newlyDone(
          beforeEvents,
          Events.compute(state.docs, state.series, DB.todayISO())
        );
        if (newly.length) {
          UI.celebrate('「' + newly[0].seriesName + '」已完成', newly[0].label + ' · 新归档 ' + okN + ' 份');
        }
        const intoSame = !useAuto && fixed ? '，统一归入「' + folderPath(fixed) + '」' : '';
        UI.toast('已归档 ' + okN + ' 份' + (failN ? '，' + failN + ' 份失败' : '') +
          (useAuto ? '，' + autoN + ' 份按名称自动归入文件夹' : '') + intoSame, failN ? 'err' : 'ok');
      });
    });
  }

  /* 多选移动：把勾选的文件一次性移入同一个文件夹（fid 为 null 表示移回未归类） */
  async function movePickedTo(fid) {
    const ids = state.archive.picked.slice();
    for (let i = 0; i < ids.length; i++) {
      await DB.updateDocument(ids[i], { folderId: fid });
    }
    state.archive.multi = false;
    state.archive.picked = [];
    await loadAll();
    await render('archive');
    UI.toast('已把 ' + ids.length + ' 份文件移到「' + (fid ? folderPath(fid) : '未归类') + '」', 'ok');
  }

  /* 选文件夹抽屉：多选移动用，含「移回未归类」与层级缩进 */
  function openPickFolderDrawer(onPick) {
    const html =
      '<div class="form">' +
      '<div class="field"><label>移动到<span class="hint">勾选的文件会一起移过去</span></label>' +
      '<div class="mv-list" id="mvList">' +
      '<button class="mv-row" data-pick-to="" type="button">' + UI.icon('inbox') +
      '<span class="mv-name">未归类（移出文件夹）</span></button>' +
      orderedFolders().map(function (o) {
        const prefix = o.depth > 0 ? '　'.repeat(Math.min(o.depth, 3) - 1) + '└ ' : '';
        return '<button class="mv-row" data-pick-to="' + o.f.id + '" type="button">' + UI.icon('folder') +
          '<span class="mv-name">' + prefix + esc(folderPath(o.f.id)) + '</span></button>';
      }).join('') +
      '</div></div>' +
      '<div class="form-actions"><button class="btn" data-cancel type="button">取消</button></div>' +
      '</div>';

    UI.openDrawer('移动到文件夹', html, function (body) {
      body.addEventListener('click', async function (e) {
        if (e.target.closest('[data-cancel]')) { UI.closeDrawer(); return; }
        const row = e.target.closest('[data-pick-to]');
        if (!row) return;
        const to = row.getAttribute('data-pick-to');
        UI.closeDrawer();
        onPick(to === '' ? null : parseInt(to, 10));
      });
    });
  }

  /* 系列模板表单 */
  function seriesFormHtml(s) {
    const fields = (s.fields && s.fields.length ? s.fields : [{ label: '', type: 'text' }]).slice();
    function row(f, i) {
      return '<div class="input-row" data-field-row style="margin-bottom:10px">' +
        '<input class="input" data-f-label value="' + esc(f.label) + '" placeholder="字段名，如 班级" style="flex:2">' +
        '<select class="input" data-f-type style="flex:1">' +
        '<option value="text"' + (f.type === 'text' ? ' selected' : '') + '>文本</option>' +
        '<option value="number"' + (f.type === 'number' ? ' selected' : '') + '>数字</option>' +
        '<option value="date"' + (f.type === 'date' ? ' selected' : '') + '>日期</option>' +
        '</select>' +
        '<button class="icon-btn sm neu press" data-remove-row type="button" aria-label="删除字段" style="flex:0 0 auto">' + UI.icon('close') + '</button>' +
        '</div>';
    }
    return '<div class="form">' +
      '<div class="field"><label for="seriesName">系列名称</label>' +
      '<input class="input" id="seriesName" value="' + esc(s.name || '') + '" placeholder="如 月度总结、成绩表"></div>' +
      '<div class="field"><label>字段<span class="hint">统计表的列</span></label>' +
      '<div id="fieldRows">' + fields.map(row).join('') + '</div>' +
      '<button class="btn" data-add-row type="button" style="margin-top:2px">' + UI.icon('plus') + '添加字段</button>' +
      '</div>' +
      '<div class="field"><label for="seriesCycle">周期事件<span class="hint">按周期检查该系列是否已归档</span></label>' +
      '<select class="input" id="seriesCycle">' +
      '<option value=""' + (!s.cycle ? ' selected' : '') + '>不做周期检查</option>' +
      '<option value="week"' + (s.cycle === 'week' ? ' selected' : '') + '>每周一份</option>' +
      '<option value="month"' + (s.cycle === 'month' ? ' selected' : '') + '>每月一份</option>' +
      '</select></div>' +
      '<div id="cycleOpts" style="display:' + (s.cycle ? 'block' : 'none') + '">' +
      '<div class="field"><label for="seriesRemind">完成提醒</label>' +
      '<select class="input" id="seriesRemind">' +
      '<option value="0"' + (!(s.remindDays > 0) ? ' selected' : '') + '>不提醒</option>' +
      '<option value="1"' + (s.remindDays === 1 ? ' selected' : '') + '>截止前 1 天提醒</option>' +
      '<option value="3"' + (s.remindDays === 3 ? ' selected' : '') + '>截止前 3 天提醒</option>' +
      '</select></div>' +
      '<label class="check-row" for="seriesIncluded"><input type="checkbox" id="seriesIncluded"' + (s.included !== false ? ' checked' : '') + '>参与事件统计</label>' +
      '</div>' +
      '<div class="form-actions">' +
      (s.id ? '<button class="btn danger" data-del-series type="button">删除</button>' : '<button class="btn" data-cancel type="button">取消</button>') +
      '<button class="btn primary" data-save-series type="button">保存</button>' +
      '</div>' +
      (s.id ? '<button class="btn" data-cancel type="button">取消</button>' : '') +
      '</div>';
  }

  async function openSeriesForm(series) {
    const s = series || { name: '', fields: [] };
    UI.openDrawer(s.id ? '编辑系列模板' : '新建系列模板', seriesFormHtml(s), function (body) {
      const cycleSel = body.querySelector('#seriesCycle');
      if (cycleSel) {
        cycleSel.addEventListener('change', function () {
          const opts = body.querySelector('#cycleOpts');
          if (opts) opts.style.display = cycleSel.value ? 'block' : 'none';
        });
      }
      body.addEventListener('click', async function (e) {
        if (e.target.closest('[data-cancel]')) { UI.closeDrawer(); return; }

        if (e.target.closest('[data-add-row]')) {
          const rows = body.querySelector('#fieldRows');
          const div = document.createElement('div');
          div.className = 'input-row';
          div.setAttribute('data-field-row', '');
          div.style.marginBottom = '10px';
          div.innerHTML =
            '<input class="input" data-f-label placeholder="字段名，如 班级" style="flex:2">' +
            '<select class="input" data-f-type style="flex:1"><option value="text">文本</option><option value="number">数字</option><option value="date">日期</option></select>' +
            '<button class="icon-btn sm neu press" data-remove-row type="button" aria-label="删除字段" style="flex:0 0 auto">' + UI.icon('close') + '</button>';
          rows.appendChild(div);
          div.querySelector('[data-f-label]').focus();
          return;
        }

        if (e.target.closest('[data-remove-row]')) {
          const rowEl = e.target.closest('[data-field-row]');
          const rows = body.querySelectorAll('[data-field-row]');
          if (rows.length <= 1) { UI.toast('至少保留一个字段'); return; }
          rowEl.remove();
          return;
        }

        if (e.target.closest('[data-del-series]')) {
          const used = await DB.seriesUsage(s.id);
          const ok = await UI.confirm({
            title: '删除这个系列模板？',
            message: used ? '该系列下有 ' + used + ' 份文档，删除模板后这些文档会脱离系列，记录与文件本体保留。' : '模板删除后无法恢复。',
            okText: '删除',
            danger: true
          });
          if (!ok) return;
          await DB.deleteSeries(s.id);
          if (state.stats.seriesId === s.id) state.stats.seriesId = null;
          UI.closeDrawer();
          UI.toast('模板已删除', 'ok');
          await window.App.refresh();
          return;
        }

        if (e.target.closest('[data-save-series]')) {
          const nameEl = body.querySelector('#seriesName');
          const name = nameEl.value.trim();
          if (!name) { UI.toast('系列名称不能为空'); return; }
          /* 按字段名匹配复用旧 key：模板增删字段后，已有文档的字段值不会错位或丢失 */
          const oldByLabel = {};
          (s.fields || []).forEach(function (f) { if (f.key && f.label && !(f.label in oldByLabel)) oldByLabel[f.label] = f; });
          const usedKeys = {};
          const rows = UI.$$('[data-field-row]', body);
          const fields = [];
          for (let i = 0; i < rows.length; i++) {
            const label = rows[i].querySelector('[data-f-label]').value.trim();
            const type = rows[i].querySelector('[data-f-type]').value;
            if (!label) continue;
            const old = oldByLabel[label];
            const key = old && !usedKeys[old.key] ? old.key
              : ('f' + Date.now().toString(36) + i + Math.random().toString(36).slice(2, 4));
            usedKeys[key] = true;
            fields.push({ key: key, label: label, type: type });
          }
          if (!fields.length) { UI.toast('至少填写一个字段名'); return; }
          const cycleSel = body.querySelector('#seriesCycle');
          const cycle = cycleSel ? cycleSel.value : '';
          const patch = { name: name, fields: fields };
          if (cycle) {
            patch.cycle = cycle;
            patch.remindDays = parseInt((body.querySelector('#seriesRemind') || {}).value || '0', 10) || 0;
            const inc = body.querySelector('#seriesIncluded');
            patch.included = inc ? !!inc.checked : true;
          } else {
            patch.cycle = null;
            patch.remindDays = 0;
            patch.included = true;
          }
          if (s.id) await DB.updateSeries(s.id, patch);
          else await DB.addSeries(patch);
          UI.closeDrawer();
          UI.toast('模板已保存', 'ok');
          await window.App.refresh();
        }
      });
    });
  }

  /* ---------- 批量管理 ---------- */

  async function openBulkManage() {
    const docs = state.docs.slice().sort(function (a, b) { return DB.compareDocs(a, b, 'archiveDate'); });
    const rows = docs.map(function (d) {
      return '<label class="row-item neu press" style="display:flex;align-items:center;gap:12px;cursor:pointer">' +
        '<input type="checkbox" data-pick="' + d.id + '" style="width:18px;height:18px;accent-color:#6C8BF5;flex:0 0 auto">' +
        '<span class="meter" style="flex:1;min-width:0">' +
        '<span class="r-name" style="display:block">' + esc(d.name) + '</span>' +
        '<span class="r-dates" style="display:flex;gap:12px;font-size:11px;color:#8A93A8;margin-top:2px"><span>归档 ' + esc(d.archiveDate || '—') + '</span><span>' + UI.fmtSize(d.size) + '</span></span>' +
        '</span>' +
        '</label>';
    }).join('');

    UI.openDrawer('批量管理', '<div class="form">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px">' +
      '<label style="display:flex;align-items:center;gap:8px;font-size:12px;color:#8A93A8"><input type="checkbox" id="pickAll" style="width:18px;height:18px;accent-color:#6C8BF5">全选</label>' +
      '<span class="inline-hint" id="pickCount">未选择</span>' +
      '</div>' +
      '<div class="rows" style="max-height:56vh;overflow:auto">' + (rows || emptyBlock('暂无文件', '归档后在这里批量整理')) + '</div>' +
      '<button class="btn danger solid block" data-bulk-delete type="button">删除选中文件</button>' +
      '</div>', function (body) {
      const all = body.querySelector('#pickAll');
      const countEl = body.querySelector('#pickCount');
      function updateCount() {
        const n = body.querySelectorAll('[data-pick]:checked').length;
        countEl.textContent = n ? '已选 ' + n + ' 份' : '未选择';
      }
      if (all) {
        all.addEventListener('change', function () {
          UI.$$('[data-pick]', body).forEach(function (cb) { cb.checked = all.checked; });
          updateCount();
        });
      }
      body.addEventListener('change', function (e) {
        if (e.target.matches('[data-pick]')) updateCount();
      });
      body.addEventListener('click', async function (e) {
        if (!e.target.closest('[data-bulk-delete]')) return;
        const ids = UI.$$('[data-pick]:checked', body).map(function (cb) { return parseInt(cb.getAttribute('data-pick'), 10); });
        if (!ids.length) { UI.toast('先勾选要删除的文件'); return; }
        const ok = await UI.confirm({
          title: '删除选中的 ' + ids.length + ' 份文件？',
          message: '文件本体与记录会一起删除，无法恢复。',
          okText: '删除',
          danger: true
        });
        if (!ok) return;
        await DB.deleteMany(ids);
        UI.closeDrawer();
        UI.toast('已删除 ' + ids.length + ' 份', 'ok');
        await window.App.refresh();
      });
    });
  }

  /* ---------- 备份交互 ---------- */

  async function doExport() {
    try {
      UI.progress(true, 1, '正在整理数据');
      const res = await Backup.exportBackup(function (p, t) { UI.progress(true, p, t); });
      UI.progress(false);
      UI.openDrawer('备份已完成', UI.resultHtml(true, '备份已导出', res.count + ' 份文件 · ' + UI.fmtSize(res.size) + '\n文件已下载：' + res.name), function (body) {
        body.innerHTML += '<div class="form" style="margin-top:-6px"><button class="btn primary block" data-close-drawer type="button">知道了</button></div>';
      });
    } catch (err) {
      UI.progress(false);
      UI.toast('导出失败：' + (err && err.message ? err.message : '未知错误'), 'err');
    }
  }

  /* ---------- 导入通道（手机端） ---------- */

  async function storageInfo() {
    try {
      if (navigator.storage && navigator.storage.estimate) {
        const est = await navigator.storage.estimate();
        const quota = est.quota || 0;
        const usage = est.usage || 0;
        return { quota: quota, usage: usage, free: Math.max(0, quota - usage) };
      }
    } catch (e) { /* 忽略 */ }
    return null;
  }

  function triggerPicker(id) {
    const el = document.getElementById(id);
    if (!el) return;
    el.value = '';
    try { el.click(); } catch (e) { UI.toast('无法打开文件选择器，请用浏览器打开再试'); }
  }

  function openImportSheet() {
    const html = '<div class="form import-sheet">' +
      '<button class="import-opt neu press" data-import-file type="button">' +
      '<span class="icon-box doc">' + UI.icon('file') + '</span>' +
      '<span class="io-main"><span class="io-title">从手机选择文件</span><span class="io-desc">文档、表格、PDF、图片，可多选</span></span>' +
      '<span class="io-chev">' + UI.icon('chev') + '</span>' +
      '</button>' +
      '<button class="import-opt neu press" data-import-camera type="button">' +
      '<span class="icon-box other">' + UI.icon('camera') + '</span>' +
      '<span class="io-main"><span class="io-title">拍照归档</span><span class="io-desc">直接调用相机拍摄纸质材料</span></span>' +
      '<span class="io-chev">' + UI.icon('chev') + '</span>' +
      '</button>' +
      '<button class="import-opt neu press" data-import-backup type="button">' +
      '<span class="icon-box sheet">' + UI.icon('download') + '</span>' +
      '<span class="io-main"><span class="io-title">导入备份包</span><span class="io-desc">从电脑导出的 zip，含全部文件与记录</span></span>' +
      '<span class="io-chev">' + UI.icon('chev') + '</span>' +
      '</button>' +
      '<div class="notice info">' +
      '<strong>把电脑资料搬到手机：</strong>电脑端「设置 → 导出备份」生成 zip → 用微信「文件传输助手」发到手机 → ' +
      'iPhone 在微信里打开 zip，点右上角「…」选「存储到文件」；安卓在「文件管理 → 微信/Download」里找 → ' +
      '回到这里点「导入备份包」选择该 zip。' +
      '</div>' +
      '<div class="inline-hint" id="importStorage">正在读取本机存储空间…</div>' +
      '</div>';

    UI.openDrawer('导入文件', html, function (body) {
      body.addEventListener('click', function (e) {
        if (e.target.closest('[data-import-file]')) {
          UI.closeDrawer();
          triggerPicker('filePicker');
          return;
        }
        if (e.target.closest('[data-import-camera]')) {
          UI.closeDrawer();
          triggerPicker('cameraPicker');
          return;
        }
        if (e.target.closest('[data-import-backup]')) {
          UI.closeDrawer();
          triggerPicker('backupPicker');
        }
      });
      storageInfo().then(function (info) {
        const box = body.querySelector('#importStorage');
        if (!box) return;
        if (!info || !info.quota) {
          box.textContent = '本机存储空间：浏览器未提供，导入时若空间不足会提示';
          return;
        }
        const warn = info.free < 200 * 1024 * 1024;
        box.className = 'inline-hint' + (warn ? ' warn' : '');
        box.textContent = '已用 ' + UI.fmtSize(info.usage) + ' · 可用约 ' + UI.fmtSize(info.free) +
          (warn ? '（空间偏紧，建议先导入小批次或清理旧文件）' : '');
      });
    });
  }

  function doImport(file) {
    const sizeLabel = UI.fmtSize(file.size);
    UI.openDrawer('恢复备份', '<div class="form">' +
      '<div class="notice info">将从「' + esc(file.name) + '」（' + sizeLabel + '）导入记录与文件本体。<span id="importZipSummary">正在读取备份内容…</span>' +
      '选择合并时，同一条记录以备份为准；选择覆盖时，先清空当前全部数据。</div>' +
      '<div class="inline-hint warn" id="importSpaceWarn" hidden></div>' +
      '<button class="btn primary block" data-import-mode="merge" type="button">合并导入（推荐）</button>' +
      '<button class="btn danger block" data-import-mode="replace" type="button">覆盖导入（清空现有数据）</button>' +
      '<button class="btn block" data-cancel type="button">取消</button>' +
      '</div>', function (body) {
      /* 异步读取 zip 摘要与剩余空间，给手机端一个明确的预期 */
      (async function () {
        try {
          if (window.JSZip) {
            const zip = await JSZip.loadAsync(file);
            const mf = zip.file('manifest.json');
            if (mf) {
              const m = JSON.parse(await mf.async('string'));
              const sum = document.getElementById('importZipSummary');
              if (sum) sum.textContent = ' 内含 ' + (m.documentCount || 0) + ' 份文件记录、' + (m.fileCount || 0) + ' 个文件本体。';
            }
          }
        } catch (e) { /* 摘要失败不阻塞导入 */ }
        const info = await storageInfo();
        const warnBox = document.getElementById('importSpaceWarn');
        if (info && info.quota && file.size && info.free < file.size * 2.5) {
          if (warnBox) {
            warnBox.hidden = false;
            warnBox.textContent = '本机可用空间约 ' + UI.fmtSize(info.free) + '，可能不足以解压这份备份（约需 ' +
              UI.fmtSize(Math.round(file.size * 2.5)) + '）。建议清理旧文件或分批导入。';
          }
        }
      })();

      body.addEventListener('click', async function (e) {
        const cancel = e.target.closest('[data-cancel]');
        if (cancel) { UI.closeDrawer(); return; }
        const btn = e.target.closest('[data-import-mode]');
        if (!btn) return;
        const mode = btn.getAttribute('data-import-mode');
        if (mode === 'replace') {
          const ok = await UI.confirm({
            title: '确定覆盖导入？',
            message: '当前设备上的全部文件与记录会被清空，然后写入备份内容。',
            okText: '覆盖导入',
            danger: true
          });
          if (!ok) return;
        }
        try {
          UI.progress(true, 2, '正在读取备份');
          const payload = await Backup.readBackup(file, function (p, t) { UI.progress(true, p, t); });
          UI.progress(true, 88, '正在写入本机');
          const res = await Backup.applyBackup(payload, mode);
          UI.progress(false);
          UI.closeDrawer();
          await window.App.refresh();
          UI.openDrawer('恢复完成', UI.resultHtml(true, '数据已恢复', res.documents + ' 份文件 · ' + res.series + ' 个模板'), function (b) {
            b.innerHTML += '<div class="form" style="margin-top:-6px"><button class="btn primary block" data-close-drawer type="button">知道了</button></div>';
          });
        } catch (err) {
          UI.progress(false);
          UI.openDrawer('恢复失败', UI.resultHtml(false, '没有导入', (err && err.message) || '备份文件无法读取，原有数据保持不变'), function (b) {
            b.innerHTML += '<div class="form" style="margin-top:-6px"><button class="btn primary block" data-close-drawer type="button">返回</button></div>';
          });
        }
      });
    });
  }

  /* ---------- 渲染与绑定 ---------- */

  function positionChipBg(wrap) {
    if (!wrap) return;
    const bg = wrap.querySelector('.chip-bg');
    const on = wrap.querySelector('.chip.on');
    if (!bg || !on) { if (bg) bg.style.width = '0px'; return; }
    bg.style.left = on.offsetLeft + 'px';
    bg.style.width = on.offsetWidth + 'px';
  }

  /* 课表关键词拖动排序：鼠标与触屏共用指针事件，纵向仍可正常滚动 */
  let lastKwDragEnd = 0;
  function bindScheduleKeywordDrag(section) {
    const line = section.querySelector('.sched-kwline');
    if (!line) return;
    let drag = null;
    line.addEventListener('pointerdown', function (e) {
      const chip = e.target.closest('.kw-chip[data-sched-kw-pick]');
      if (!chip || (e.pointerType === 'mouse' && e.button !== 0)) return;
      drag = { chip: chip, id: e.pointerId, x: e.clientX, y: e.clientY, active: false };
    });
    line.addEventListener('pointermove', function (e) {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (!drag.active) {
        if (Math.abs(dx) < 10 || Math.abs(dx) <= Math.abs(dy)) return;
        drag.active = true;
        drag.chip.classList.add('dragging');
        line.classList.add('dragging');
      }
      if (e.cancelable) e.preventDefault();
      const under = document.elementFromPoint(e.clientX, e.clientY);
      const other = under && under.closest('.kw-chip[data-sched-kw-pick]');
      if (other && other !== drag.chip && line.contains(other)) {
        const r = other.getBoundingClientRect();
        line.insertBefore(drag.chip, e.clientX < r.left + r.width / 2 ? other : other.nextSibling);
      }
    });
    function finish(e) {
      if (!drag || (e && e.pointerId !== drag.id)) return;
      const d = drag;
      drag = null;
      if (!d.active) return;
      lastKwDragEnd = Date.now();
      d.chip.classList.remove('dragging');
      line.classList.remove('dragging');
      const shown = Array.from(line.querySelectorAll('.kw-chip[data-sched-kw-pick]'))
        .map(function (x) { return x.getAttribute('data-sched-kw-pick'); });
      const sc = state.schedule;
      const next = shown.concat((sc.keywords || []).slice(shown.length));
      const changed = next.some(function (w, i) { return w !== sc.keywords[i]; });
      if (!changed) { render('schedule'); return; }
      sc.keywords = next;
      saveSchedule().then(function () { render('schedule'); UI.toast('关键词顺序已保存', 'ok'); });
    }
    line.addEventListener('pointerup', finish);
    line.addEventListener('pointercancel', finish);
  }

  function bindChips(section) {
    UI.$$('[data-chips]', section).forEach(positionChipBg);
    requestAnimationFrame(function () { UI.$$('[data-chips]', section).forEach(positionChipBg); });
  }

  async function render(tab) {
    state.tab = tab || state.tab;
    const section = document.getElementById('view-' + state.tab);
    if (!section) return;

    /* 重绘前先放掉上一张预览图的 objectURL，避免旧图一直占内存 */
    if (state.schedule.objUrl) {
      URL.revokeObjectURL(state.schedule.objUrl);
      state.schedule.objUrl = null;
    }

    if (state.tab === 'home') section.innerHTML = await homeHtml(DB.todayISO());
    else if (state.tab === 'schedule') section.innerHTML = scheduleHtml(DB.todayISO());
    else if (state.tab === 'archive') section.innerHTML = archiveHtml();
    else if (state.tab === 'records') section.innerHTML = recordsHtml();
    else if (state.tab === 'stats') section.innerHTML = statsHtml();
    else if (state.tab === 'events') section.innerHTML = await eventsHtml();
    else if (state.tab === 'search') {
      await runSearch();
      section.innerHTML = searchHtml();
    } else if (state.tab === 'settings') section.innerHTML = await settingsHtml();

    bindChips(section);
    bind(section);
    if (state.tab === 'schedule') {
      centerWeekStrip(section);
      mountSchedulePreview(section);
    } else if (state.tab === 'search') {
      bindPageSearch(section);
      mountKwCard(section);
    }
  }

  /* 周次条默认滚到选中那一周，手机上不用自己找 */
  function centerWeekStrip(section) {
    const scroll = section.querySelector('.ws-scroll');
    const on = scroll && scroll.querySelector('.wk-chip.on');
    if (!scroll || !on) return;
    scroll.scrollLeft = on.offsetLeft - scroll.clientWidth / 2 + on.offsetWidth / 2;
  }

  /* 只换课表内容：点日期、切周次、点关键词都走这里。
     已经渲染好的文件预览（图片 objectURL / PDF canvas）原样搬过去，
     不重跑一次 PDF 渲染，切换手感更轻。 */
  async function renderScheduleOnly() {
    const section = document.getElementById('view-schedule');
    if (!section) return;
    const stage = section.querySelector('#schedStage');
    let keepDoc = null;
    let keepKids = null;
    if (stage && !stage.querySelector('.sf-empty')) {
      keepDoc = stage.getAttribute('data-doc');
      keepKids = Array.prototype.slice.call(stage.childNodes);
    }
    section.innerHTML = scheduleHtml(DB.todayISO());
    bindChips(section);
    bind(section);
    centerWeekStrip(section);
    const next = keepDoc ? section.querySelector('#schedStage[data-doc="' + keepDoc + '"]') : null;
    if (next && keepKids && keepKids.length) {
      next.innerHTML = '';
      keepKids.forEach(function (n) { next.appendChild(n); });
    } else {
      mountSchedulePreview(section);
    }
  }

  function bind(section) {
    const tab = state.tab;
    if (tab === 'schedule') bindScheduleKeywordDrag(section);

    section.onclick = async function (e) {
      const navBtn = e.target.closest('[data-nav]');
      if (navBtn) {
        window.App.switchTab(navBtn.getAttribute('data-nav'), true);
        return;
      }

      /* 课表栏目 */
      if (e.target.closest('[data-sched-docs]')) { await openScheduleDocPicker(); return; }
      if (e.target.closest('[data-sched-kw-rows]')) {
        await openScheduleKeywordRows(currentScheduleKeywords());
        return;
      }
      const schedKwPick = e.target.closest('[data-sched-kw-pick]');
      if (schedKwPick) {
        if (Date.now() - lastKwDragEnd < 300) return;
        const sc = state.schedule;
        const w = schedKwPick.getAttribute('data-sched-kw-pick') || '';
        const cur = currentScheduleKeywords();
        const at = cur.indexOf(w);
        if (at >= 0) cur.splice(at, 1);
        else cur.push(w);
        sc.activeKeywords = cur;
        await saveSchedule();
        await renderScheduleOnly();
        return;
      }
      /* 关键词行折叠：只切类名不重绘，拖动排序的监听还能继续用 */
      const kwFoldBtn = e.target.closest('[data-sched-kw-fold]');
      if (kwFoldBtn) {
        const fold = kwFoldBtn.closest('.kw-fold');
        const wrap = kwFoldBtn.closest('.sched-folds');
        if (fold) {
          const open = !fold.classList.contains('open');
          fold.classList.toggle('open', open);
          if (wrap) wrap.classList.toggle('kw-open', open);
          kwFoldBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
          state.schedule.folds.kw = open;
          try { await DB.setSetting('scheduleFolds', state.schedule.folds); } catch (err) { /* 记不住就只影响下次进来 */ }
        }
        return;
      }
      /* 周次折叠：和关键词折叠并排，展开后铺满一行，顺手把选中周滚到中间 */
      const wkFoldBtn = e.target.closest('[data-sched-week-fold]');
      if (wkFoldBtn) {
        const fold = wkFoldBtn.closest('.wk-fold');
        const wrap = wkFoldBtn.closest('.sched-folds');
        if (fold) {
          const open = !fold.classList.contains('open');
          fold.classList.toggle('open', open);
          if (wrap) wrap.classList.toggle('wk-open', open);
          wkFoldBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
          state.schedule.folds.week = open;
          try { await DB.setSetting('scheduleFolds', state.schedule.folds); } catch (err) { /* 同上 */ }
          if (open) {
            const view = document.getElementById('view-schedule');
            requestAnimationFrame(function () { if (view) centerWeekStrip(view); });
          }
        }
        return;
      }
      if (e.target.closest('[data-sched-kw]')) { await openScheduleKeywordEditor(); return; }
      const dayBtn = e.target.closest('[data-sched-day]');
      if (dayBtn) {
        const i = parseInt(dayBtn.getAttribute('data-sched-day'), 10);
        /* 点回今天就清掉手选，避免记住一个过期日期 */
        state.schedule.day = i === weekdayIndex(DB.todayISO()) ? null : i;
        await renderScheduleOnly();
        return;
      }
      const weekBtn = e.target.closest('[data-sched-week-pick]');
      if (weekBtn) {
        state.schedule.viewWeek = parseInt(weekBtn.getAttribute('data-sched-week-pick'), 10) || null;
        await renderScheduleOnly();
        return;
      }
      if (e.target.closest('[data-sched-week]')) { await openScheduleWeekEditor(); return; }
      if (e.target.closest('[data-sched-edit]')) { await openScheduleCourseEdit(scheduleDayIndex(DB.todayISO())); return; }
      if (e.target.closest('[data-sched-mode]')) {
        const sc = state.schedule;
        const idx = scheduleDayIndex(DB.todayISO());
        if (sc.useAuto) {
          sc.courses = sc.courses || {};
          sc.courses[idx] = extractCourses(scheduleSelectedDocs(), sc.keywords, idx, sc.fieldKeywords);
        }
        sc.useAuto = !sc.useAuto;
        await saveSchedule();
        await render('schedule');
        return;
      }
      const zoomBtn = e.target.closest('[data-sched-zoom]');
      if (zoomBtn) {
        const doc = await DB.getDocument(parseInt(zoomBtn.getAttribute('data-sched-zoom'), 10));
        if (doc && doc.blob) Viewer.open(doc);
        else UI.toast('这份文件没有可预览的内容');
        return;
      }
      const schedPick = e.target.closest('[data-sched-pick]');
      if (schedPick) {
        state.schedule.previewId = parseInt(schedPick.getAttribute('data-sched-pick'), 10);
        await saveSchedule();
        await render('schedule');
        return;
      }

      /* 搜索结果 / 关键词关联表：点击直接打开文件并定位关键词 */
      const kwDocBtn = e.target.closest('[data-kw-doc]');
      if (kwDocBtn) {
        const id = parseInt(kwDocBtn.getAttribute('data-kw-doc'), 10);
        const word = kwDocBtn.getAttribute('data-kw') || '';
        const doc = await DB.getDocument(id);
        if (!doc) { UI.toast('这份文件已被删除'); return; }
        if (!doc.blob) { UI.toast('这份记录没有文件本体'); return; }
        Viewer.open(doc, { query: word });
        return;
      }

      if (e.target.closest('[data-kw-custom]')) {
        openKwCustom();
        return;
      }

      const kwSearchBtn = e.target.closest('[data-kw-search]');
      if (kwSearchBtn) {
        await setSearchQuery(kwSearchBtn.getAttribute('data-kw-search'));
        return;
      }

      const hideBtn = e.target.closest('[data-hide-doc]');
      if (hideBtn) {
        const id = parseInt(hideBtn.getAttribute('data-hide-doc'), 10);
        if (toggleHidden(id)) UI.toast('已屏蔽，搜索结果里不再显示；文件还在，可在「已屏蔽」里恢复', 'ok');
        else UI.toast('已恢复显示', 'ok');
        refreshSearchResults();
        return;
      }

      /* 结果超过一屏上限时点「还有 N 条」：一次性放到全量 */
      if (e.target.closest('[data-search-more]')) {
        state.search.limit = Infinity;
        refreshSearchResults();
        return;
      }

      const viewOpenBtn = e.target.closest('[data-view-open]');
      if (viewOpenBtn) {
        const id = parseInt(viewOpenBtn.getAttribute('data-view-open'), 10);
        const doc = await DB.getDocument(id);
        if (!doc) { UI.toast('这份文件已被删除'); return; }
        if (!doc.blob) { UI.toast('这份记录没有文件本体，无法查看'); return; }
        Viewer.open(doc, { query: state.search.q.trim() });
        return;
      }

      const navStats = e.target.closest('[data-nav-stats]');
      if (navStats) {
        state.stats.seriesId = parseInt(navStats.getAttribute('data-nav-stats'), 10);
        window.App.switchTab('stats', true);
        return;
      }

      const folderBtn = e.target.closest('[data-folder]');
      if (folderBtn) {
        state.archive.folder = folderBtn.getAttribute('data-folder');
        state.archive.visible = 60;
        await render('archive');
        return;
      }

      /* 返回上一级（Windows 式层级导航） */
      const folderBack = e.target.closest('[data-folder-back]');
      if (folderBack) {
        state.archive.folder = folderBack.getAttribute('data-folder-back');
        state.archive.visible = 60;
        await render('archive');
        return;
      }

      /* 自主归档：按文件名与文件夹名称的关联，把未归类文件自动放进对应文件夹 */
      if (e.target.closest('[data-auto-archive]')) {
        const cands = state.docs.filter(function (d) { return !d.folderId; });
        let ok = 0;
        for (let i = 0; i < cands.length; i++) {
          const fid = matchFolderByName(cands[i].name);
          if (fid) { await DB.updateDocument(cands[i].id, { folderId: fid }); ok++; }
        }
        await loadAll();
        await render('archive');
        UI.toast(ok
          ? '已自动归档 ' + ok + ' 份' + (cands.length - ok ? '，' + (cands.length - ok) + ' 份未匹配到文件夹' : '')
          : '没有文件能按名称匹配到文件夹', ok ? 'ok' : '');
        return;
      }

      /* 多选模式开关 */
      if (e.target.closest('[data-multi]')) {
        state.archive.multi = !state.archive.multi;
        state.archive.picked = [];
        await render('archive');
        return;
      }
      if (e.target.closest('[data-multi-exit]')) {
        state.archive.multi = false;
        state.archive.picked = [];
        await render('archive');
        return;
      }
      if (e.target.closest('[data-pick-all]')) {
        const cards = Array.prototype.map.call(
          document.querySelectorAll('#view-archive .doc-list .doc-card'),
          function (c) { return parseInt(c.getAttribute('data-open'), 10); }
        );
        const allIn = cards.length && cards.every(function (id) { return state.archive.picked.indexOf(id) >= 0; });
        state.archive.picked = allIn ? [] : cards;
        await render('archive');
        return;
      }
      if (e.target.closest('[data-multi-move]')) {
        if (!state.archive.picked.length) { UI.toast('先勾选要移动的文件'); return; }
        openPickFolderDrawer(function (fid) { movePickedTo(fid); });
        return;
      }

      if (e.target.closest('[data-folder-new]')) {
        openFolderEditor(null);
        return;
      }

      const folderSub = e.target.closest('[data-folder-sub]');
      if (folderSub) {
        openFolderEditor(null, parseInt(folderSub.getAttribute('data-folder-sub'), 10));
        return;
      }

      const folderMove = e.target.closest('[data-folder-move]');
      if (folderMove) {
        const mf = folderById(parseInt(folderMove.getAttribute('data-folder-move'), 10));
        if (mf) openFolderMover(mf);
        return;
      }

      const folderRename = e.target.closest('[data-folder-rename]');
      if (folderRename) {
        const f = folderById(parseInt(folderRename.getAttribute('data-folder-rename'), 10));
        if (f) openFolderEditor(f);
        return;
      }

      const folderDel = e.target.closest('[data-folder-del]');
      if (folderDel) {
        await removeFolder(parseInt(folderDel.getAttribute('data-folder-del'), 10));
        return;
      }

      const monthBtn = e.target.closest('[data-month]');
      if (monthBtn) {
        state.archive.month = monthBtn.getAttribute('data-month');
        state.archive.visible = 60;
        await render('archive');
        return;
      }

      if (e.target.closest('[data-sort]')) {
        state.archive.sort = state.archive.sort === 'fileDate' ? 'archive' : 'fileDate';
        state.archive.month = 'all';
        state.archive.visible = 60;
        await render('archive');
        UI.toast(state.archive.sort === 'fileDate' ? '已按文件名日期排序' : '已按归档时间排序');
        return;
      }

      if (e.target.closest('[data-more-archive]')) {
        state.archive.visible += 60;
        await render('archive');
        return;
      }

      const recFilter = e.target.closest('[data-record-filter]');
      if (recFilter) {
        state.records.filter = recFilter.getAttribute('data-record-filter');
        state.records.visible = 80;
        await render('records');
        return;
      }

      if (e.target.closest('[data-more-records]')) {
        state.records.visible += 80;
        await render('records');
        return;
      }

      /* 备忘录：快速添加 / 完成 / 删除 */
      if (e.target.closest('[data-import-open]')) { openImportSheet(); return; }
      if (e.target.closest('[data-sync-open]')) {
        if (window.SyncUI) window.SyncUI.open();
        else UI.toast('同步组件未加载');
        return;
      }
      if (e.target.closest('[data-memo-add]')) { await addMemoFromInput(section); return; }
      const memoToggle = e.target.closest('[data-memo-toggle]');
      if (memoToggle) {
        const id = parseInt(memoToggle.getAttribute('data-memo-toggle'), 10);
        const memo = await DB.db.memos.get(id);
        if (memo) {
          /* 勾选瞬间先播弹性动画，再更新数据刷新列表 */
          memoToggle.classList.add('pop');
          await new Promise(function (r) { setTimeout(r, 260); });
          await DB.updateMemo(id, { done: !memo.done });
          UI.toast(!memo.done ? '已完成，真棒' : '已恢复为待办', 'ok');
        }
        await render('home');
        return;
      }
      const memoDel = e.target.closest('[data-memo-del]');
      if (memoDel) {
        await DB.deleteMemo(parseInt(memoDel.getAttribute('data-memo-del'), 10));
        UI.toast('待办已删除');
        await render('home');
        return;
      }
      const memoPostpone = e.target.closest('[data-memo-postpone]');
      if (memoPostpone) {
        const id = parseInt(memoPostpone.getAttribute('data-memo-postpone'), 10);
        const memo = await DB.db.memos.get(id);
        if (memo) {
          const nd = nextDayISO(memo.date);
          await DB.updateMemo(id, { date: nd });
          UI.toast('已推迟到 ' + UI.fmtDate(nd), 'ok');
        }
        await render('home');
        return;
      }
      const memoEdit = e.target.closest('[data-memo-edit]');
      if (memoEdit) {
        state.memoEditId = parseInt(memoEdit.getAttribute('data-memo-edit'), 10);
        await render('home');
        const inp = document.getElementById('memoEditInput');
        if (inp) { inp.focus(); inp.select(); }
        return;
      }
      const memoSave = e.target.closest('[data-memo-save]');
      if (memoSave) {
        const id = parseInt(memoSave.getAttribute('data-memo-save'), 10);
        const inp = document.getElementById('memoEditInput');
        const dateInp = document.getElementById('memoEditDate');
        const timeInp = document.getElementById('memoEditTime');
        const placeInp = document.getElementById('memoEditPlace');
        const text = inp ? inp.value.trim() : '';
        if (!text) { UI.toast('内容不能为空'); if (inp) inp.focus(); return; }
        await DB.updateMemo(id, {
          text: text,
          date: dateInp && dateInp.value ? dateInp.value : DB.todayISO(),
          time: timeInp ? timeInp.value : '',
          place: placeInp ? placeInp.value.trim() : ''
        });
        state.memoEditId = null;
        UI.toast('已保存修改', 'ok');
        await render('home');
        return;
      }
      if (e.target.closest('[data-memo-cancel]')) {
        state.memoEditId = null;
        await render('home');
        return;
      }

      /* 周历：点某一天 → 只看当天的待办 */
      const calDay = e.target.closest('[data-cal-day]');
      if (calDay) {
        const iso = calDay.getAttribute('data-cal-day');
        state.home.day = state.home.day === iso ? '' : iso;
        await render('home');
        const anchor = document.getElementById('todoAnchor');
        if (anchor && anchor.scrollIntoView) anchor.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
      if (e.target.closest('[data-cal-clear]')) {
        state.home.day = '';
        await render('home');
        const anchor = document.getElementById('todoAnchor');
        if (anchor && anchor.scrollIntoView) anchor.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }

      if (e.target.closest('[data-todo-done]')) {
        await openTodoDone();
        return;
      }

      if (e.target.closest('[data-week-toggle]')) {
        weekExpanded = !weekExpanded;
        await render('home');
        const anchor = document.getElementById('weekAnchor');
        if (anchor && anchor.scrollIntoView) anchor.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }

      if (e.target.closest('[data-q-hidden-manage]')) {
        openHiddenDocs();
        return;
      }

      const evEdit = e.target.closest('[data-ev-edit]');
      if (evEdit) { await openEventEditor(evEdit.getAttribute('data-ev-edit')); return; }

      const evDel = e.target.closest('[data-ev-del]');
      if (evDel) { await deleteEventPeriod(evDel.getAttribute('data-ev-del')); return; }

      if (e.target.closest('[data-ev-restore]')) { await restoreRemovedEvents(); return; }

      const openBtn = e.target.closest('[data-open]');
      if (openBtn) {
        const id = parseInt(openBtn.getAttribute('data-open'), 10);
        /* 多选模式下点文件＝勾选/取消勾选，不打开详情 */
        if (state.archive.multi && state.tab === 'archive') {
          const ix = state.archive.picked.indexOf(id);
          if (ix >= 0) state.archive.picked.splice(ix, 1);
          else state.archive.picked.push(id);
          await render('archive');
          return;
        }
        const doc = await DB.getDocument(id);
        if (doc) openDocForm(doc, 'edit');
        return;
      }

      const editBtn = e.target.closest('[data-edit]');
      if (editBtn) {
        const id = parseInt(editBtn.getAttribute('data-edit'), 10);
        const doc = await DB.getDocument(id);
        if (doc) openDocForm(doc, 'edit');
        return;
      }

      const sOpen = e.target.closest('[data-series-open]');
      if (sOpen) {
        state.stats.seriesId = parseInt(sOpen.getAttribute('data-series-open'), 10);
        await render('stats');
        return;
      }

      if (e.target.closest('[data-series-back]')) {
        state.stats.seriesId = null;
        await render('stats');
        return;
      }

      if (e.target.closest('[data-new-series]')) { openSeriesForm(null); return; }

      const evSeg = e.target.closest('[data-ev-seg]');
      if (evSeg) {
        state.events.seg = evSeg.getAttribute('data-ev-seg');
        await render('events');
        return;
      }

      const viewDocBtn = e.target.closest('[data-view-doc]');
      if (viewDocBtn) {
        const id = parseInt(viewDocBtn.getAttribute('data-view-doc'), 10);
        const doc = await DB.getDocument(id);
        if (!doc) { UI.toast('原文件已删除，无法查看'); return; }
        Viewer.open(doc);
        return;
      }

      if (e.target.closest('[data-more-viewlogs]')) {
        state.events.visible += 100;
        await render('events');
        return;
      }

      const evSeries = e.target.closest('[data-ev-series]');
      if (evSeries) {
        const v = evSeries.getAttribute('data-ev-series');
        state.events.seriesId = v ? parseInt(v, 10) : null;
        await render('events');
        return;
      }

      if (e.target.closest('[data-ev-new-series]')) { openSeriesForm(null); return; }

      const editSeries = e.target.closest('[data-edit-series]');
      if (editSeries) {
        const s = seriesById(parseInt(editSeries.getAttribute('data-edit-series'), 10));
        if (s) openSeriesForm(s);
        return;
      }

      if (e.target.closest('[data-export-csv]')) {
        const s = seriesById(state.stats.seriesId);
        if (!s) return;
        const docs = state.docs.filter(function (d) { return d.seriesId === s.id; })
          .sort(function (a, b) { return DB.compareDocs(a, b, 'fileDate'); });
        const fields = s.fields || [];
        /* CSV 列与统计表保持一致：文件名、文件日期、模板字段 */
        const headers = ['文件名', '文件日期'].concat(fields.map(function (f) { return f.label; }));
        const rows = docs.map(function (d) {
          return [d.name, d.fileDate || ''].concat(fields.map(function (f) {
            return d.fields && d.fields[f.key] != null ? d.fields[f.key] : '';
          }));
        });
        Backup.exportCsv(headers, rows, s.name + '-统计表.csv');
        UI.toast('已导出 CSV', 'ok');
        return;
      }

      /* v2.9.2 自定义筛选词：点词在当前结果里再筛一层，点词签右上角 × 取消该条 */
      const qfOff = e.target.closest('[data-q-filter-off]');
      if (qfOff) {
        const w = qfOff.getAttribute('data-q-filter-off') || '';
        state.search.activeFilters = activeFilters().filter(function (x) { return x !== w; });
        refreshSearchResults();
        return;
      }
      const qfWord = e.target.closest('[data-q-filter-word]');
      if (qfWord) {
        const w = qfWord.getAttribute('data-q-filter-word') || '';
        const list = activeFilters();
        const idx = list.indexOf(w);
        if (idx >= 0) list.splice(idx, 1);
        else list.push(w);
        state.search.activeFilters = list;
        refreshSearchResults();
        return;
      }
      if (e.target.closest('[data-q-filter-manage]')) { openSearchFilterWords(); return; }

      const qSeries = e.target.closest('[data-q-series]');
      if (qSeries) {
        const v = qSeries.getAttribute('data-q-series');
        state.search.seriesId = v ? parseInt(v, 10) : null;
        await render('search');
        return;
      }

      const qType = e.target.closest('[data-q-type]');
      if (qType) {
        state.search.ext = qType.getAttribute('data-q-type') || null;
        await render('search');
        return;
      }

      if (e.target.closest('[data-search-clear]')) {
        state.search.q = '';
        state.search.activeFilters = [];
        const g = document.getElementById('globalSearch');
        if (g) { g.value = ''; syncGlobalClear(); }
        await render('search');
        return;
      }

      if (e.target.closest('[data-bulk-manage]')) { openBulkManage(); return; }

      if (e.target.closest('[data-clear-all]')) {
        const ok = await UI.confirm({
          title: '清空全部数据？',
          message: '所有文件本体、记录、模板都会删除，无法恢复。建议先导出备份。',
          okText: '清空',
          danger: true
        });
        if (!ok) return;
        await DB.clearDocuments();
        state.stats.seriesId = null;
        UI.toast('已清空文件与记录', 'ok');
        await window.App.refresh();
        return;
      }

      if (e.target.closest('[data-export-backup]')) { doExport(); return; }

      /* 首页抽屉：只切类名，不重绘，滚动位置不跳 */
      const homeFoldBtn = e.target.closest('[data-home-fold]');
      if (homeFoldBtn) {
        const key = homeFoldBtn.getAttribute('data-home-fold');
        const body = document.getElementById('homeBody-' + key);
        const box = homeFoldBtn.closest('.set-fold');
        const open = homeFoldBtn.getAttribute('aria-expanded') !== 'true';
        homeFoldBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (body) body.classList.toggle('open', open);
        if (box) box.classList.toggle('open', open);
        try {
          const map = (await DB.getSetting('homeFolds', {})) || {};
          map[key] = open;
          await DB.setSetting('homeFolds', map);
        } catch (err) { /* 记不住就只影响下次进来 */ }
        return;
      }

      /* 设置页抽屉：只切类名，不重绘，滚动位置不跳 */
      const setFoldBtn = e.target.closest('[data-set-fold]');
      if (setFoldBtn) {
        const key = setFoldBtn.getAttribute('data-set-fold');
        const body = document.getElementById('setBody-' + key);
        const box = setFoldBtn.closest('.set-fold');
        const open = setFoldBtn.getAttribute('aria-expanded') !== 'true';
        setFoldBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (body) body.classList.toggle('open', open);
        if (box) box.classList.toggle('open', open);
        try {
          const map = (await DB.getSetting('settingsFolds', {})) || {};
          map[key] = open;
          await DB.setSetting('settingsFolds', map);
        } catch (err) { /* 记不住就只影响下次进来 */ }
        return;
      }

      if (e.target.closest('[data-haptics-toggle]')) {
        const on = (await DB.getSetting('haptics', true)) === false;
        await DB.setSetting('haptics', on);
        if (window.App && App.setHaptics) App.setHaptics(on);
        UI.toast(on ? '已开启按键触感反馈' : '已关闭按键触感反馈', 'ok');
        await render('settings');
        return;
      }

      if (e.target.closest('[data-weather-toggle]')) {
        const on = (await DB.getSetting('weatherBg', true)) === false;
        await DB.setSetting('weatherBg', on);
        if (window.App && App.setWeatherBg) await App.setWeatherBg(on);
        UI.toast(on ? '背景已按当天天气显示' : '背景已固定为晴天样式', 'ok');
        await render('settings');
        return;
      }

      if (e.target.closest('[data-weather-city]')) {
        const saved = (await DB.getSetting('weatherCity', null)) || null;
        const name = await UI.input({
          title: '天气城市',
          message: '填城市名，例如「成都」「杭州」；留空则恢复自动定位。',
          value: saved ? saved.name : '',
          placeholder: '留空 = 自动定位',
          okText: '保存'
        });
        if (name === null) return;
        if (!name) {
          await DB.setSetting('weatherCity', null);
          UI.toast('已恢复自动定位', 'ok');
          if (window.Weather && Weather.forceRefresh) await Weather.forceRefresh();
          await render('settings');
          return;
        }
        UI.toast('正在查这个城市…', 'ok');
        const hit = await geocodeCity(name);
        if (!hit) { UI.toast('没找到这个城市，换个写法试试', 'err'); return; }
        await DB.setSetting('weatherCity', { name: hit.name, lat: hit.latitude, lon: hit.longitude });
        UI.toast('天气城市已设为 ' + hit.name, 'ok');
        if (window.Weather && Weather.forceRefresh) await Weather.forceRefresh();
        await render('settings');
        return;
      }

      if (e.target.closest('[data-rowpanel-toggle]')) {
        state.searchRowPanel = !state.searchRowPanel;
        await DB.setSetting('searchRowPanel', state.searchRowPanel);
        UI.toast(state.searchRowPanel ? '已开启命中行自动放大' : '已关闭命中行自动放大', 'ok');
        await render('settings');
        return;
      }

      if (window.OCRJob) {
        if (e.target.closest('[data-ocr-toggle]')) {
          const st = await OCRJob.setSettings({ enabled: !OCRJob.getSettings().enabled });
          UI.toast(st.enabled ? '已开启归档后自动识别' : '已关闭自动识别，仍可手动识别', 'ok');
          await render('settings');
          return;
        }
        if (e.target.closest('[data-ocr-lang]')) {
          const st = await OCRJob.setSettings({ cnOnly: !OCRJob.getSettings().cnOnly });
          UI.toast(st.cnOnly ? '已切换为仅中文' : '已切换为中文 + 英文', 'ok');
          await render('settings');
          return;
        }
        if (e.target.closest('[data-ocr-run]')) {
          if (!window.OCR || !OCR.isSupported()) { UI.toast('当前浏览器不支持本机文字识别', 'err'); return; }
          const n = await OCRJob.reindexAll();
          UI.toast(n ? '已排入 ' + n + ' 张，正在逐张识别，可继续用其他页面' : '没有可识别的图片', n ? 'ok' : '');
          await render('settings');
          return;
        }
        if (e.target.closest('[data-ocr-clear]')) {
          const ok = await UI.confirm({
            title: '清除全部识别文字？',
            message: '所有图片的识别文本都会删除，图片本身保留。清除后这些图片将不再被关键词检索到。',
            okText: '清除',
            danger: true
          });
          if (!ok) return;
          const n = await OCRJob.clearAll();
          UI.toast('已清除 ' + n + ' 份识别文字', 'ok');
          await render('settings');
          return;
        }
      }

      if (e.target.closest('[data-import-backup]')) {
        const picker = document.getElementById('backupPicker');
        picker.value = '';
        picker.click();
        return;
      }
    };

    if (tab === 'search') {
      /* 输入框在全局搜索栏（index.html），由 App 负责绑定；这里同步一次回显 */
      const g = document.getElementById('globalSearch');
      if (g) {
        g.value = state.search.q;
        syncGlobalClear();
      }
    }

    if (tab === 'home') {
      /* 备忘录输入框：回车快速加入待办 */
      const memoInput = section.querySelector('#memoInput');
      if (memoInput) {
        memoInput.addEventListener('keydown', function (e) {
          if (e.key === 'Enter') { e.preventDefault(); addMemoFromInput(section); }
        });
      }
      /* 行内编辑：回车保存 / Esc 取消 */
      const editInput = section.querySelector('#memoEditInput');
      if (editInput) {
        editInput.addEventListener('keydown', function (e) {
          if (e.key === 'Enter') {
            e.preventDefault();
            const saveBtn = section.querySelector('[data-memo-save]');
            if (saveBtn) saveBtn.click();
          } else if (e.key === 'Escape') {
            state.memoEditId = null;
            render('home');
          }
        });
      }
    }
  }

  async function refresh() {
    state.loaded = false;
    await loadAll();
    await render(state.tab);
  }

  async function go(tab) {
    state.tab = tab;
    /* 首次进入或库里有改动时才重读；单纯切标签只换视图 */
    if (!state.loaded || DB.takeDirty()) await loadAll();
    await render(tab);
  }

  window.Views = {
    state: state,
    refresh: refresh,
    go: go,
    setSearchQuery: setSearchQuery,
    checkWeekRollover: checkWeekRollover,
    syncGlobalClear: function () { syncGlobalClear(); },
    handleFiles: handleFiles,
    openSeriesForm: openSeriesForm,
    openDocForm: openDocForm,
    openImportSheet: openImportSheet,
    doExport: doExport,
    doImport: doImport
  };
})();
