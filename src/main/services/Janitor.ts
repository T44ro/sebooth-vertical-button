import fs from 'fs';
import path from 'path';
import { app } from 'electron';
import { uploadQueue } from './UploadQueue';
import { printQueueService } from './PrintQueueService';

export class JanitorService {
  private readonly maxAgeDays = 3;

  public runCleanup() {
    console.log('[Janitor] Starting automated SSD cleanup routine...');
    const documentsPath = app.getPath('documents');
    
    // We target Sebooth's heavy media folders
    const sessionsDir = path.join(documentsPath, 'Sebooth', 'Sessions');
    const offlineCacheDir = path.join(documentsPath, 'Sebooth', 'OfflineCache');
    const boothSessionsDir = path.join(documentsPath, 'Sebooth', 'BoothSessions');

    // Photos still waiting for upload or printing stay, however old (a booth can be offline for days)
    const inUse = [...uploadQueue.getPendingQueue(), ...printQueueService.getQueue()]
      .filter(q => q.filePath)
      .map(q => path.resolve(q.filePath));

    this.sweepDirectory(sessionsDir, inUse);
    this.sweepDirectory(offlineCacheDir, inUse);
    this.sweepDirectory(boothSessionsDir, inUse);
  }

  private sweepDirectory(dirPath: string, inUse: string[]) {
    if (!fs.existsSync(dirPath)) return;

    try {
      const now = Date.now();
      const maxAgeMs = this.maxAgeDays * 24 * 60 * 60 * 1000;
      
      const items = fs.readdirSync(dirPath);
      for (const item of items) {
        const fullPath = path.join(dirPath, item);
        try {
          if (now - fs.statSync(fullPath).birthtimeMs <= maxAgeMs) continue;
          if (inUse.some(p => p === fullPath || p.startsWith(fullPath + path.sep))) {
            console.log(`[Janitor] Kept old item, still queued: ${item}`);
            continue;
          }
          fs.rmSync(fullPath, { recursive: true, force: true });
          console.log(`[Janitor] Swept old item: ${item}`);
        } catch (e) {
          console.error(`[Janitor] Could not sweep ${item}:`, e); // one locked file must not stop the rest
        }
      }
    } catch (e) {
      console.error(`[Janitor] Error sweeping directory ${dirPath}:`, e);
    }
  }
}

export const janitor = new JanitorService();
