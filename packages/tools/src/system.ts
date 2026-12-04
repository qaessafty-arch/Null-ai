import os from "node:os";
import { statfs } from "node:fs/promises";
import type { SystemStats } from "@null/shared";
import { nowIso } from "@null/shared";

/** Samples real OS counters. CPU usage needs two samples; until then it is null, never invented. */
export class SystemMonitor {
  private prev: { idle: number; total: number } | undefined;
  private lastUsage: number | null = null;

  private cpuTimes() {
    let idle = 0;
    let total = 0;
    for (const c of os.cpus()) {
      const t = c.times;
      idle += t.idle;
      total += t.user + t.nice + t.sys + t.idle + t.irq;
    }
    return { idle, total };
  }

  sampleCpu(): number | null {
    const cur = this.cpuTimes();
    if (this.prev) {
      const dTotal = cur.total - this.prev.total;
      const dIdle = cur.idle - this.prev.idle;
      if (dTotal > 0) this.lastUsage = Math.max(0, Math.min(100, Math.round((1 - dIdle / dTotal) * 1000) / 10));
    }
    this.prev = cur;
    return this.lastUsage;
  }

  async stats(storagePaths: string[] = defaultStoragePaths()): Promise<SystemStats> {
    const cpus = os.cpus();
    const total = os.totalmem();
    const free = os.freemem();
    const storage: SystemStats["storage"] = [];
    for (const p of storagePaths) {
      try {
        const s = await statfs(p);
        storage.push({ path: p, totalBytes: s.blocks * s.bsize, freeBytes: s.bavail * s.bsize });
      } catch {
        /* path not present: report nothing rather than a guess */
      }
    }
    return {
      hostname: os.hostname(),
      platform: process.platform,
      release: os.release(),
      arch: process.arch,
      uptimeSec: Math.round(os.uptime()),
      cpu: { model: cpus[0]?.model.trim() ?? "unknown", cores: cpus.length, usagePercent: this.sampleCpu(), loadAvg: os.loadavg() },
      memory: { totalBytes: total, freeBytes: free, usedBytes: total - free },
      storage,
      sampledAt: nowIso(),
    };
  }
}

export function defaultStoragePaths(): string[] {
  if (process.platform === "win32") return [process.env.SystemDrive ? `${process.env.SystemDrive}\\` : "C:\\"];
  return ["/"];
}
