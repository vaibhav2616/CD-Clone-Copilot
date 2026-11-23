import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { CaptureRect, ImageQuality, NormalizedCaptureRect } from '@shared/types';

export interface CaptureResult {
  pngBuffer: Buffer;
  jpegBuffer: Buffer;
  jpegBase64: string;
  fingerprint: string;
  width: number;
  height: number;
  displayId: number;
}

export interface QualityPreset {
  maxDim: number;
  jpegQuality: number;
}

function getElectron(): typeof import('electron') {
  if (typeof require === 'function') {
    return require('electron') as typeof import('electron');
  }
  const req = createRequire(pathToFileURL(path.join(process.cwd(), 'package.json')).href);
  return req('electron') as typeof import('electron');
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

export function getQualityPreset(quality: ImageQuality): QualityPreset {
  switch (quality) {
    case 'low':
      return { maxDim: 1024, jpegQuality: 65 };
    case 'high':
      return { maxDim: 1600, jpegQuality: 88 };
    case 'medium':
    default:
      return { maxDim: 1280, jpegQuality: 80 };
  }
}

export function fitWithin(
  width: number,
  height: number,
  maxDim: number,
): { width: number; height: number } {
  const safeW = Math.max(1, Math.round(width));
  const safeH = Math.max(1, Math.round(height));
  const cap = Math.max(1, Math.round(maxDim));
  const longest = Math.max(safeW, safeH);
  if (longest <= cap) {
    return { width: safeW, height: safeH };
  }
  return {
    width: Math.max(1, Math.round((safeW * cap) / longest)),
    height: Math.max(1, Math.round((safeH * cap) / longest)),
  };
}

export function computeCropPixels(
  imageSize: { width: number; height: number },
  rect: Pick<NormalizedCaptureRect, 'nx' | 'ny' | 'nw' | 'nh'>,
): CaptureRect {
  const imgW = Math.max(1, Math.floor(imageSize.width));
  const imgH = Math.max(1, Math.floor(imageSize.height));

  const nx = clamp01(rect.nx);
  const ny = clamp01(rect.ny);
  const nw = Number.isFinite(rect.nw) ? Math.max(0, rect.nw) : 0;
  const nh = Number.isFinite(rect.nh) ? Math.max(0, rect.nh) : 0;

  const rightNorm = clamp01((Number.isFinite(rect.nx) ? rect.nx : 0) + nw);
  const bottomNorm = clamp01((Number.isFinite(rect.ny) ? rect.ny : 0) + nh);

  const rawX = Math.round(nx * imgW);
  const rawY = Math.round(ny * imgH);
  const x = Math.min(Math.max(0, rawX), imgW - 1);
  const y = Math.min(Math.max(0, rawY), imgH - 1);

  const rawRight = Math.round(rightNorm * imgW);
  const rawBottom = Math.round(bottomNorm * imgH);

  const width = Math.max(1, Math.min(imgW - x, rawRight - x));
  const height = Math.max(1, Math.min(imgH - y, rawBottom - y));

  return { x, y, width, height };
}

export function frameFingerprint(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export function getCursorDisplay(): Electron.Display {
  const { screen } = getElectron();
  const cursorPoint = screen.getCursorScreenPoint();
  return screen.getDisplayNearestPoint(cursorPoint);
}

export async function captureDisplayOrRect(options: {
  rect?: NormalizedCaptureRect;
  quality: ImageQuality;
}): Promise<CaptureResult> {
  const { desktopCapturer, screen } = getElectron();
  const { rect, quality } = options;

  let display: Electron.Display;
  if (rect && Number.isFinite(rect.displayId)) {
    const matched = screen.getAllDisplays().find((d) => d.id === rect.displayId);
    display = matched ?? getCursorDisplay();
  } else {
    display = getCursorDisplay();
  }

  const scaleFactor =
    Number.isFinite(display.scaleFactor) && display.scaleFactor > 0
      ? display.scaleFactor
      : 1;

  const thumbnailSize = {
    width: Math.max(1, Math.round(display.bounds.width * scaleFactor)),
    height: Math.max(1, Math.round(display.bounds.height * scaleFactor)),
  };

  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize,
  });

  if (sources.length === 0) {
    throw new Error('No screen sources returned by desktopCapturer');
  }

  const targetSource =
    sources.find((s) => s.display_id === String(display.id)) ?? sources[0];

  let image = targetSource.thumbnail;
  if (image.isEmpty()) {
    throw new Error('Captured screen thumbnail is empty');
  }

  if (rect) {
    const currentSize = image.getSize();
    const cropRect = computeCropPixels(currentSize, rect);
    image = image.crop(cropRect);
  }

  const finalSize = image.getSize();
  const pngBuffer = image.toPNG();
  const fingerprint = frameFingerprint(pngBuffer);

  const preset = getQualityPreset(quality);
  const targetDim = fitWithin(finalSize.width, finalSize.height, preset.maxDim);
  const resized =
    targetDim.width !== finalSize.width || targetDim.height !== finalSize.height
      ? image.resize({
          width: targetDim.width,
          height: targetDim.height,
          quality: 'good',
        })
      : image;

  const jpegBuffer = resized.toJPEG(preset.jpegQuality);
  const jpegBase64 = jpegBuffer.toString('base64');

  return {
    pngBuffer,
    jpegBuffer,
    jpegBase64,
    fingerprint,
    width: finalSize.width,
    height: finalSize.height,
    displayId: display.id,
  };
}
