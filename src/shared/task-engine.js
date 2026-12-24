/*
 * MOMO 任务引擎（浏览器 / Electron 共用）
 * - 内置 3 个演示任务，按阶段推进并实时产出进度、日志与交付物占位
 * - 支持由外部任务来源（本地 HTTP Bridge / IPC）直接推送进度
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MomoTask = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const PHASE_ICONS = ['inbox', 'layers', 'sparkles', 'pen', 'check'];

  const PRESET_TASKS = [
    {
      id: 'feedback',
      title: '整理 Q4 用户反馈，提炼 5 条产品洞察',
      shortTitle: 'Q4 用户反馈洞察',
      category: '研究分析',
      totalMs: 48000,
      intro: '已经读完 36 条反馈，正在把零散的声音聚成清晰的问题。',
      outputs: ['用户反馈洞察摘要 · PDF', '5 条机会点与优先级', '下一步行动建议清单'],
      phases: [
        { label: '读取反馈', detail: '解析 36 条反馈，标记场景与情绪', end: 16 },
        { label: '聚类问题', detail: '按主题归类，找出高频问题', end: 40 },
        { label: '提炼洞察', detail: '提炼 5 条可执行的产品洞察', end: 66 },
        { label: '撰写建议', detail: '补齐证据、优先级与行动建议', end: 88 },
        { label: '检查交付', detail: '核对引用数据，整理成摘要', end: 100 }
      ]
    },
    {
      id: 'review',
      title: '准备周五项目复盘会材料',
      shortTitle: '项目复盘会材料',
      category: '汇报筹备',
      totalMs: 45000,
      intro: '正在把这一周的进展、卡点和高光时刻，收拢成一份好讲的复盘。',
      outputs: ['复盘会演示提纲 · 8 页', '本周关键数据一页纸', '风险与待决事项清单'],
      phases: [
        { label: '汇总进展', detail: '汇总 5 个项目的本周进展', end: 20 },
        { label: '梳理卡点', detail: '标记延期事项与待拍板问题', end: 45 },
        { label: '搭建提纲', detail: '按「目标—结果—复盘」搭结构', end: 72 },
        { label: '生成演示稿', detail: '写入关键数字，统一版式', end: 91 },
        { label: '检查交付', detail: '检查错漏，导出可分享的演示稿', end: 100 }
      ]
    },
    {
      id: 'pricing',
      title: '对比三款竞品的定价与功能',
      shortTitle: '竞品定价对比',
      category: '竞品调研',
      totalMs: 50000,
      intro: '正在收集三款竞品的公开定价页，逐项拆解套餐与功能边界。',
      outputs: ['竞品定价对比矩阵 · 表格', '功能差异与定位判断', '我们的定价机会点'],
      phases: [
        { label: '收集信息', detail: '收集三款竞品的公开套餐与价格', end: 18 },
        { label: '建立矩阵', detail: '按价格带与功能建立对比表', end: 44 },
        { label: '分析差异', detail: '找出功能空白与定价锚点', end: 72 },
        { label: '提炼建议', detail: '沉淀 3 条可验证的定价建议', end: 90 },
        { label: '交叉检查', detail: '复核价格口径与截图证据', end: 100 }
      ]
    }
  ];

  function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }
  function round1(n) { return Math.round(n * 10) / 10; }
  function formatDuration(ms) {
    const s = Math.max(0, Math.ceil(ms / 1000));
    if (s < 60) return s + ' 秒';
    return Math.floor(s / 60) + ' 分 ' + (s % 60) + ' 秒';
  }

  class TaskEngine {
    constructor() {
      this.tasks = PRESET_TASKS;
      this.onChange = null;
      this.onComplete = null;
      this.onPhase = null;
      this._customTasks = {};
      this._resetState();
    }

    /* 新建一个自定义任务：沿用五段式通用流程，交给桌宠按节奏演示推进 */
    startCustom(opts) {
      opts = opts || {};
      const rawTitle = String(opts.title || '').trim().slice(0, 80);
      const title = rawTitle || '一个临时的小任务';
      const id = 'custom-' + Date.now();
      this._customTasks[id] = {
        id: id,
        title: title,
        shortTitle: title.length > 11 ? title.slice(0, 11) + '…' : title,
        category: String(opts.category || '自定义任务').slice(0, 12),
        totalMs: 42000,
        intro: '已收到你的新任务，正在把它拆成清晰、可交付的几步。',
        outputs: ['任务结果摘要 · 文档', '关键过程记录', '下一步行动清单'],
        phases: [
          { label: '理解需求', detail: '确认目标、边界与交付标准', end: 18 },
          { label: '收集信息', detail: '搜集关键资料与线索', end: 44 },
          { label: '推进执行', detail: '分步推进，沉淀中间结果', end: 74 },
          { label: '整理成果', detail: '整理成清晰可读的交付物', end: 92 },
          { label: '检查交付', detail: '复核细节、口径与格式', end: 100 }
        ]
      };
      return this.startTask(id);
    }

    _resetState() {
      this._task = null;
      this._source = 'demo';
      this._status = 'idle';
      this._progress = 0;
      this._elapsedMs = 0;
      this._phaseIndex = 0;
      this._lastPhaseIndex = 0;
      this._logs = [];
      this._startedAt = 0;
      this._completedAt = 0;
      this._updatedAt = Date.now();
      this._extMeta = { phase: '', status: '', milestone: 0 };
    }

    getTask(id) {
      return PRESET_TASKS.find(function (t) { return t.id === id; }) || this._customTasks[id] || null;
    }

    _addLog(text, kind) {
      this._logs.push({ t: Date.now(), text: text, kind: kind || 'info' });
      if (this._logs.length > 40) this._logs = this._logs.slice(-40);
    }

    _phaseIndexFor(progress) {
      if (!this._task) return 0;
      const phases = this._task.phases;
      if (this._source === 'external') return 0;
      for (let i = 0; i < phases.length; i++) {
        if (progress < phases[i].end) return i;
      }
      return phases.length - 1;
    }

    startTask(id, opts) {
      opts = opts || {};
      const task = this.getTask(id) || PRESET_TASKS[0];
      this._resetState();
      this._task = task;
      this._source = 'demo';
      this._status = 'working';
      const from = clamp(Number(opts.fromProgress) || 0, 0, 100);
      this._progress = from;
      this._elapsedMs = task.totalMs * (from / 100);
      this._startedAt = Date.now() - this._elapsedMs;
      this._phaseIndex = this._phaseIndexFor(from);
      this._lastPhaseIndex = this._phaseIndex;
      this._addLog('开始任务：' + task.title, 'start');
      if (from > 0) {
        this._addLog('已同步当前进度 ' + Math.round(from) + '%，从「' + task.phases[this._phaseIndex].label + '」继续推进', 'sync');
      }
      this._emit();
      return this.getState();
    }

    restart() {
      if (!this._task) return null;
      if (this._source === 'external') {
        return this.startTask('feedback');
      }
      return this.startTask(this._task.id);
    }

    pause() {
      if (this._status !== 'working') return;
      this._status = 'paused';
      this._addLog('任务已暂停，MOMO 在旁边等你回来', 'pause');
      this._emit();
    }

    resume() {
      if (this._status !== 'paused') return;
      this._status = 'working';
      this._addLog('继续推进任务', 'resume');
      this._emit();
    }

    toggle() {
      if (this._status === 'working') this.pause();
      else if (this._status === 'paused') this.resume();
    }

    resetIdle() {
      this._resetState();
      this._emit();
    }

    tick(dtMs) {
      if (this._status !== 'working' || !this._task || this._source === 'external') return;
      const dt = clamp(Number(dtMs) || 0, 0, 1000);
      if (!dt) return;
      this._elapsedMs += dt;
      this._progress += (dt / this._task.totalMs) * 100;

      if (this._progress >= 100) {
        this._progress = 100;
        this._phaseIndex = this._task.phases.length - 1;
        this._status = 'done';
        this._completedAt = Date.now();
        this._addLog('全部步骤完成，交付物已经准备好啦', 'done');
        this._emit();
        const snap = this.getState();
        if (typeof this.onComplete === 'function') this.onComplete(snap);
        return;
      }

      const idx = this._phaseIndexFor(this._progress);
      while (idx > this._lastPhaseIndex) {
        this._lastPhaseIndex += 1;
        this._phaseIndex = this._lastPhaseIndex;
        const p = this._task.phases[this._phaseIndex];
        this._addLog('进入「' + p.label + '」· ' + p.detail, 'phase');
        if (typeof this.onPhase === 'function') this.onPhase(this._phaseIndex, this.getState());
      }
      this._phaseIndex = idx;
      this._emit();
    }

    applyExternal(payload) {
      if (!payload || payload.status === 'idle') {
        this.resetIdle();
        return this.getState();
      }
      const title = String(payload.title || '未命名任务').slice(0, 90);
      const progress = clamp(Number(payload.progress) || 0, 0, 100);
      const status = ['working', 'paused', 'done'].indexOf(payload.status) >= 0 ? payload.status : 'working';
      const phase = String(payload.phase || (status === 'done' ? '已完成' : status === 'paused' ? '已暂停' : '进行中')).slice(0, 48);
      const isNewTask = !this._task || this._source !== 'external' || this._task.title !== title;

      if (isNewTask) {
        const prevDone = this._status;
        this._resetState();
        this._task = {
          id: 'external',
          title: title,
          shortTitle: title.length > 12 ? title.slice(0, 12) + '…' : title,
          category: String(payload.category || '外部任务').slice(0, 12),
          totalMs: 0,
          intro: '进度由外部任务来源实时推送，MOMO 会在桌面上同步陪伴。',
          outputs: Array.isArray(payload.outputs) && payload.outputs.length
            ? payload.outputs.map(function (o) { return String(o).slice(0, 60); }).slice(0, 4)
            : ['由任务来源生成的交付物'],
          phases: [{ label: phase, detail: '由任务来源同步的实时进度', end: 100, icon: 'sparkles' }]
        };
        this._source = 'external';
        this._startedAt = Date.now();
        this._addLog('已连接外部任务：' + title, 'start');
        if (prevDone !== 'done') this._extMeta.status = '';
      }

      this._task.title = title;
      this._task.phases[0].label = phase;
      const prevPhase = this._extMeta.phase;
      const prevStatus = this._extMeta.status;
      const milestone = Math.floor(progress / 25) * 25;

      this._progress = progress;
      this._status = status;
      this._phaseIndex = 0;
      this._lastPhaseIndex = 0;
      this._completedAt = status === 'done' ? Date.now() : 0;
      this._elapsedMs = Number(payload.elapsedMs) > 0 ? Number(payload.elapsedMs) : Math.max(0, Date.now() - this._startedAt);

      const pct = Math.round(progress);
      if (status === 'done' && prevStatus !== 'done') {
        this._addLog('全部步骤完成 · 进度 100%', 'done');
      } else if (prevStatus && status === 'paused' && prevStatus !== 'paused') {
        this._addLog('任务已暂停 · 当前进度 ' + pct + '%', 'pause');
      } else if (prevStatus === 'paused' && status === 'working') {
        this._addLog('继续推进任务 · 当前进度 ' + pct + '%', 'resume');
      } else if (!isNewTask && phase !== prevPhase) {
        this._addLog('进入「' + phase + '」· 进度 ' + pct + '%', 'phase');
      } else if (!isNewTask && milestone > this._extMeta.milestone && milestone > 0 && milestone < 100) {
        this._addLog('进度更新至 ' + pct + '%', 'sync');
      }

      this._extMeta.phase = phase;
      this._extMeta.status = status;
      this._extMeta.milestone = milestone;
      this._emit();

      if (status === 'done' && prevStatus !== 'done' && typeof this.onComplete === 'function') {
        this.onComplete(this.getState());
      }
      return this.getState();
    }

    getState() {
      const task = this._task;
      const raw = this._progress;
      const progress = task ? Math.min(100, Math.round(raw)) : 0;
      const phases = task
        ? task.phases.map(function (p, i) {
            let state = 'pending';
            if (this._status === 'done' || raw >= p.end) state = 'done';
            else if (i === this._phaseIndex) state = this._status === 'paused' ? 'paused' : 'active';
            return { label: p.label, detail: p.detail, end: p.end, icon: PHASE_ICONS[i % PHASE_ICONS.length], state: state };
          }, this)
        : [];
      const current = task ? task.phases[this._phaseIndex] : null;
      const remainingMs = task && this._source !== 'external'
        ? Math.max(0, task.totalMs * (1 - raw / 100))
        : 0;

      return {
        taskId: task ? task.id : null,
        title: task ? task.title : '',
        shortTitle: task ? task.shortTitle : '',
        category: task ? task.category : '',
        intro: task ? task.intro : '',
        status: this._status,
        progress: progress,
        phaseIndex: this._phaseIndex,
        phaseLabel: current ? current.label : '',
        phaseDetail: current ? current.detail : '',
        phases: phases,
        outputs: task ? task.outputs.slice() : [],
        logs: this._logs.slice(-26),
        source: this._source,
        totalMs: task ? task.totalMs : 0,
        elapsedMs: this._elapsedMs || 0,
        remainingMs: remainingMs,
        remainingText: remainingMs > 0 ? formatDuration(remainingMs) : '',
        startedAt: this._startedAt,
        updatedAt: Date.now(),
        completedAt: this._completedAt
      };
    }

    _emit() {
      if (typeof this.onChange === 'function') this.onChange(this.getState());
    }
  }

  return {
    TaskEngine: TaskEngine,
    PRESET_TASKS: PRESET_TASKS,
    formatDuration: formatDuration
  };
});
