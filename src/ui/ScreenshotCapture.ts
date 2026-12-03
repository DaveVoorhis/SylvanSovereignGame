import type { Season } from '@core/Types';

export interface ScreenshotMeta {
  readonly day: number;
  readonly season: Season;
}

function pad2(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, '0');
}

/**
 * Builds a readable, chronologically sortable, collision-resistant PNG filename
 * encoding the realm's in-game day, season, and local capture timestamp.
 */
export function buildScreenshotFilename(meta: ScreenshotMeta, now: Date = new Date()): string {
  const safeDay = Math.max(1, Math.floor(Number.isFinite(meta.day) ? meta.day : 1));
  const safeSeason = meta.season.toLowerCase().replace(/[^a-z0-9-]/g, '') || 'realm';
  const datePart = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}`;
  const timePart = `${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
  return `sylvan-sovereign-day-${safeDay}-${safeSeason}-${datePart}-${timePart}.png`;
}

/**
 * Decodes a base64 `data:` URI into a binary `Blob` so large Retina/4K screenshots
 * can be downloaded reliably via `URL.createObjectURL` without hitting data-URI length limits.
 */
export function dataUrlToBlob(dataUrl: string): Blob | null {
  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl.trim());
  if (!match) return null;
  const [, mimeType, base64] = match;
  if (typeof atob !== 'function' || typeof Blob === 'undefined') return null;

  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mimeType });
  } catch {
    return null;
  }
}

/**
 * Triggers a browser file download for a captured canvas screenshot data URL.
 * Prefers an object URL backed by a binary Blob, falling back cleanly to the data URL.
 */
export function triggerScreenshotDownload(dataUrl: string, filename: string): boolean {
  if (!dataUrl || !dataUrl.startsWith('data:image/') || !filename.trim()) {
    return false;
  }
  if (typeof document === 'undefined' || !document.body) {
    return false;
  }

  let href = dataUrl;
  let objectUrl: string | null = null;
  const canUseObjectUrl =
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function' &&
    typeof URL.revokeObjectURL === 'function';

  if (canUseObjectUrl) {
    const blob = dataUrlToBlob(dataUrl);
    if (blob) {
      objectUrl = URL.createObjectURL(blob);
      href = objectUrl;
    }
  }

  try {
    const link = document.createElement('a');
    link.href = href;
    link.download = filename;
    link.rel = 'noopener';
    if (link.style) {
      link.style.display = 'none';
    }
    document.body.appendChild(link);
    link.click();
    link.remove();

    if (objectUrl) {
      const urlToRevoke = objectUrl;
      if (typeof setTimeout === 'function') {
        setTimeout(() => {
          URL.revokeObjectURL(urlToRevoke);
        }, 1000);
      } else {
        URL.revokeObjectURL(urlToRevoke);
      }
    }
    return true;
  } catch {
    if (objectUrl && canUseObjectUrl) {
      URL.revokeObjectURL(objectUrl);
    }
    return false;
  }
}
