/*
 * MOMO 桌宠 · 系统健康监控
 *
 * 采集内容：
 *  - CPU：os.cpus() 时间差计算整体与各逻辑核心占用率、型号、线程数、主频
 *  - 内存：os.totalmem()/os.freemem() 计算全部物理内存占用
 *  - 磁盘：fs.statfsSync 系统盘占用（C:）
 *  - 温度：异步 PowerShell 查询 OpenHardwareMonitor / LibreHardwareMonitor / ACPI 热区；
 *          虚拟机或受限环境无传感器时优雅降级为「不可用」，且低频重试以节省资源
 *  - 健康评级：综合 CPU / 内存 / 温度 / 磁盘给出 良好 / 注意 / 需关注 与健康评分、问题列表
 *
 * 仅在任务台窗口打开时启动采样（1s 一次），窗口关闭即停止，避免常驻额外开销。
 */
'use strict';

const os = require('os');
const fs = require('fs');
const { execFile } = require('child_process');

const TEMP_SCRIPT = [
  "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
  "$ErrorActionPreference='SilentlyContinue'",
  '$sensors=@()',
  "$osName=$null",
  "try { $os=Get-CimInstance Win32_OperatingSystem -ErrorAction Stop; $osName=$os.Caption } catch {}",
  "foreach ($ns in @('root/LibreHardwareMonitor','root/OpenHardwareMonitor')) {",
  "  try { $list=Get-CimInstance -Namespace $ns -ClassName Sensor -ErrorAction Stop | Where-Object { $_.SensorType -eq 'Temperature' -and $_.Value -ne $null }; foreach ($s in $list) { $c=[math]::Round([double]$s.Value,1); if ($c -gt 0 -and $c -lt 130) { $sensors += [pscustomobject]@{ name=[string]$s.Identifier; c=$c; source=$ns.Split('/')[-1] } } } } catch {}",
  "}",
  'if ($sensors.Count -eq 0) {',
  "  try { $tz=Get-CimInstance -Namespace root/WMI -ClassName MSAcpi_ThermalZoneTemperature -ErrorAction Stop; foreach ($t in $tz) { $c=[math]::Round(($t.CurrentTemperature/10.0)-273.15,1); if ($c -gt 0 -and $c -lt 130) { $sensors += [pscustomobject]@{ name=[string]$t.InstanceName; c=$c; source='ACPI' } } } } catch {}",
  '}',
  "if ($sensors.Count -eq 0) { try { $tp=Get-CimInstance Win32_TemperatureProbe -ErrorAction Stop; foreach ($t in $tp) { if ($t.CurrentReading -ne $null) { $c=[math]::Round(([double]$t.CurrentReading/10.0)-273.15,1); if ($c -gt 0 -and $c -lt 130) { $sensors += [pscustomobject]@{ name=[string]$t.Name; c=$c; source='WMI' } } } } } catch {} }",
  "@{ os=$osName; sensors=@($sensors) } | ConvertTo-Json -Compress -Depth 4"
].join('; ');

const GIB = 1024 * 1024 * 1024;

function round1(n) { return Math.round(n * 10) / 10; }
function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }

class SystemMonitor {
  constructor(opts) {
    opts = opts || {};
    this.onUpdate = typeof opts.onUpdate === 'function' ? opts.onUpdate : null;
    this.getPetMemory = typeof opts.getPetMemory === 'function' ? opts.getPetMemory : null;
    this.intervalMs = opts.intervalMs || 3000;
    this.diskMount = process.platform === 'win32'
      ? (process.env.SystemDrive ? (process.env.SystemDrive.replace(/\\$/, '') + '\\') : 'C:\\')
      : '/';
    this.timer = null;
    this.firstTimer = null;
    this.prevCpu = null;
    this.state = null;
    this.temp = {
      status: 'unavailable', // idle | checking | ok | unavailable
      available: false,
      celsius: null,
      label: '',
      source: '',
      sensors: [],
      message: '温度传感器将在后台检测',
      // 首次温度探测延后 8 秒，避免应用启动瞬间额外拉起 PowerShell 造成卡顿
      nextCheckAt: Date.now() + 8000,
      checking: false
    };
    this.osName = '';
    this.started = false;
    const firstCpu = (os.cpus() || [])[0];
    this.cpuModel = firstCpu ? String(firstCpu.model || '').replace(/\s+/g, ' ').trim() : '';
    this.cpuSpeedMHz = firstCpu ? Number(firstCpu.speed) || 0 : 0;
  }

  start() {
    if (this.started) return;
    this.started = true;
    this.prevCpu = this.snapshotCpu();
    this.tick();
    this.firstTimer = setTimeout(() => { this.tick(); }, 250);
    this.timer = setInterval(() => { try { this.tick(); } catch (e) { /* keep alive */ } }, this.intervalMs);
    if (this.timer.unref) this.timer.unref();
    if (this.firstTimer.unref) this.firstTimer.unref();
  }

  stop() {
    this.started = false;
    if (this.timer) clearInterval(this.timer);
    if (this.firstTimer) clearTimeout(this.firstTimer);
    this.timer = null;
    this.firstTimer = null;
    this.prevCpu = null;
  }

  // 任务台打开时 1s 采样；仅后台健康告警时降为 3s，避免额外开销
  setIntervalMs(ms) {
    const next = Math.max(500, Math.min(60000, Number(ms) || 1000));
    if (next === this.intervalMs) return;
    this.intervalMs = next;
    if (this.started && this.timer) {
      clearInterval(this.timer);
      this.timer = setInterval(() => { try { this.tick(); } catch (e) { /* keep alive */ } }, this.intervalMs);
      if (this.timer.unref) this.timer.unref();
    }
  }

  snapshotCpu() {
    const cpus = os.cpus() || [];
    return cpus.map((c) => {
      const t = c.times || {};
      const idle = Number(t.idle) || 0;
      const total = idle + (Number(t.user) || 0) + (Number(t.nice) || 0) + (Number(t.sys) || 0) + (Number(t.irq) || 0);
      return { idle: idle, total: total };
    });
  }

  computeCpu() {
    const cur = this.snapshotCpu();
    const prev = this.prevCpu;
    this.prevCpu = cur;
    const cores = cur.length;
    const perCore = [];
    let sumIdle = 0;
    let sumTotal = 0;
    for (let i = 0; i < cores; i++) {
      const p = prev && prev[i];
      const c = cur[i];
      if (!p || !c) { perCore.push(0); continue; }
      const dt = c.total - p.total;
      const di = c.idle - p.idle;
      const pct = dt > 0 ? clamp(100 * (1 - di / dt), 0, 100) : 0;
      perCore.push(Math.round(pct * 10) / 10);
      sumIdle += di;
      sumTotal += dt;
    }
    let overall = 0;
    if (sumTotal > 0) {
      overall = clamp(100 * (1 - sumIdle / sumTotal), 0, 100);
    } else if (perCore.length) {
      overall = perCore.reduce((a, b) => a + b, 0) / perCore.length;
    }
    return {
      pct: Math.round(overall * 10) / 10,
      perCore: perCore,
      cores: cores,
      model: this.cpuModel,
      speedMHz: this.cpuSpeedMHz
    };
  }

  readMemory() {
    const total = os.totalmem();
    const free = os.freemem();
    const used = Math.max(0, total - free);
    return {
      totalBytes: total,
      usedBytes: used,
      freeBytes: free,
      totalGB: round1(total / GIB),
      usedGB: round1(used / GIB),
      freeGB: round1(free / GIB),
      pct: total > 0 ? Math.round((used / total) * 1000) / 10 : 0
    };
  }

  readDisk() {
    const mount = this.diskMount;
    try {
      const st = fs.statfsSync(mount);
      const total = Number(st.blocks) * Number(st.bsize);
      const free = Number(st.bavail) * Number(st.bsize);
      const used = Math.max(0, total - free);
      return {
        available: true,
        mount: mount.replace(/\\$/, ''),
        totalBytes: total,
        usedBytes: used,
        freeBytes: free,
        totalGB: round1(total / GIB),
        usedGB: round1(used / GIB),
        freeGB: round1(free / GIB),
        pct: total > 0 ? Math.round((used / total) * 1000) / 10 : 0
      };
    } catch (e) {
      return { available: false, mount: mount.replace(/\\$/, ''), pct: 0, totalGB: 0, usedGB: 0, freeGB: 0, message: '磁盘信息不可用' };
    }
  }

  maybeCheckTemperature(now) {
    if (this.temp.checking) return;
    // 温度采集依赖 Windows PowerShell/WMI；其他平台保持「不可用」并低频退避
    if (process.platform !== 'win32') {
      this.temp.status = 'unavailable';
      this.temp.available = false;
      this.temp.celsius = null;
      this.temp.message = '当前平台暂不支持温度采集';
      this.temp.nextCheckAt = now + 30 * 60 * 1000;
      return;
    }
    if (now < (this.temp.nextCheckAt || 0)) return;
    this.temp.checking = true;
    if (this.temp.status === 'idle') this.temp.status = 'checking';
    const finish = (ok, err) => {
      this.temp.checking = false;
      // 温度探测需要启动 PowerShell 查询 WMI 命名空间，属于高开销操作：
      // 有传感器时 30 秒一次已足够支撑告警；无传感器时退避 5 分钟，避免每分钟空跑。
      this.temp.nextCheckAt = Date.now() + (this.temp.available ? 30000 : 300000);
      if (!ok) {
        this.temp.status = 'unavailable';
        this.temp.available = false;
        this.temp.celsius = null;
        return;
      }
      if (err) {
        this.temp.status = 'unavailable';
        this.temp.available = false;
        this.temp.celsius = null;
        return;
      }
    };
    try {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', TEMP_SCRIPT], {
        timeout: 6000,
        windowsHide: true,
        maxBuffer: 64 * 1024
      }, (err, stdout) => {
        finish(true, err);
        if (err) return;
        const text = String(stdout || '').trim();
        if (!text) return;
        let data;
        try { data = JSON.parse(text); } catch (e) { return; }
        if (data && data.os) this.osName = String(data.os);
        let sensors = data && data.sensors ? data.sensors : [];
        if (!Array.isArray(sensors)) sensors = [sensors];
        sensors = sensors.filter((s) => s && isFinite(Number(s.c)) && Number(s.c) > 0 && Number(s.c) < 130).map((s) => ({
          name: String(s.name || '温度传感器'),
          c: round1(Number(s.c)),
          source: String(s.source || '')
        }));
        if (!sensors.length) {
          this.temp.status = 'unavailable';
          this.temp.available = false;
          this.temp.celsius = null;
          this.temp.label = '';
          this.temp.sensors = [];
          this.temp.message = '当前环境无温度传感器';
          this.temp.nextCheckAt = Date.now() + 300000;
        } else {
          // 优先 CPU / 核心 / 封装传感器
          const cpuSensor = sensors.find((s) => /cpu|core|package|tctl|tdie|k10temp|zenpower/i.test(s.name)) || sensors[0];
          this.temp.status = 'ok';
          this.temp.available = true;
          this.temp.celsius = cpuSensor.c;
          this.temp.label = cpuSensor.name;
          this.temp.source = cpuSensor.source;
          this.temp.sensors = sensors.slice(0, 8);
          this.temp.nextCheckAt = Date.now() + 30000;
        }
        // 温度结果更新后推一次最新状态
        if (this.state) {
          this.state.temperature = this.temperatureState();
          this.state.health = this.evaluateHealth(this.state);
          this.emit();
        }
      });
    } catch (e) {
      this.temp.checking = false;
      this.temp.status = 'unavailable';
      this.temp.available = false;
      this.temp.nextCheckAt = now + 300000;
    }
  }

  temperatureState() {
    return {
      status: this.temp.status,
      available: this.temp.available,
      celsius: this.temp.celsius,
      label: this.temp.label,
      source: this.temp.source,
      sensors: this.temp.sensors,
      message: this.temp.message || ''
    };
  }

  evaluateHealth(s) {
    let score = 100;
    let critical = false;
    const issues = [];
    const cpu = s.cpu.pct;
    if (cpu >= 85) { score -= 32; critical = true; issues.push('CPU 占用过高'); }
    else if (cpu >= 70) { score -= 16; issues.push('CPU 占用偏高'); }
    const mem = s.memory.pct;
    if (mem >= 92) { score -= 32; critical = true; issues.push('内存即将耗尽'); }
    else if (mem >= 80) { score -= 16; issues.push('内存占用偏高'); }
    if (s.temperature && s.temperature.available) {
      const temp = s.temperature.celsius;
      if (temp >= 88) { score -= 34; critical = true; issues.push('温度过高'); }
      else if (temp >= 78) { score -= 16; issues.push('温度偏高'); }
    }
    if (s.disk && s.disk.available) {
      if (s.disk.pct >= 92) { score -= 24; critical = true; issues.push('磁盘空间不足'); }
      else if (s.disk.pct >= 85) { score -= 12; issues.push('磁盘空间偏紧'); }
    }
    score = clamp(Math.round(score), 0, 100);
    let status = 'good';
    let label = '良好';
    if (critical) { status = 'bad'; label = '需关注'; }
    else if (issues.length) { status = 'warn'; label = '注意'; }
    return { status: status, label: label, score: score, issues: issues };
  }

  tick() {
    const now = Date.now();
    const cpu = this.computeCpu();
    const memory = this.readMemory();
    const disk = this.readDisk();
    this.maybeCheckTemperature(now);
    const state = {
      ts: now,
      hostname: os.hostname(),
      osName: this.osName || (os.type() + ' ' + os.release()),
      platform: process.platform,
      arch: process.arch,
      uptimeSec: Math.round(os.uptime()),
      cpu: cpu,
      memory: memory,
      temperature: this.temperatureState(),
      disk: disk,
      pet: null
    };
    state.health = this.evaluateHealth(state);
    this.state = state;
    this.emit();
    return state;
  }

  emit() {
    if (!this.onUpdate || !this.state) return;
    const state = Object.assign({}, this.state);
    if (this.getPetMemory) {
      try { state.pet = this.getPetMemory(); } catch (e) { state.pet = null; }
    }
    if (this.onUpdate) this.onUpdate(state);
  }

  getState() {
    if (!this.state) return null;
    const state = Object.assign({}, this.state);
    if (this.getPetMemory) {
      try { state.pet = this.getPetMemory(); } catch (e) { state.pet = null; }
    }
    return state;
  }
}

module.exports = { SystemMonitor };
