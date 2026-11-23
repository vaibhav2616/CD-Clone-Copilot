import fs from 'node:fs/promises';
import path from 'node:path';

export const MAX_DROPPED_TEXT_BYTES = 512 * 1024; // 512 KB
export const MAX_DROPPED_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB

export type DroppedFileKind = 'image' | 'text';

const IMAGE_MIME_MAP: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.gif': 'image/gif',
};

const TEXT_EXTENSIONS = new Set<string>([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.cpp',
  '.cc',
  '.cxx',
  '.c',
  '.h',
  '.hpp',
  '.hh',
  '.java',
  '.go',
  '.rs',
  '.sql',
  '.md',
  '.markdown',
  '.txt',
  '.json',
  '.yaml',
  '.yml',
  '.html',
  '.htm',
  '.css',
  '.scss',
  '.less',
  '.xml',
  '.svg',
  '.sh',
  '.bash',
  '.zsh',
  '.ps1',
  '.bat',
  '.cmd',
  '.rb',
  '.php',
  '.kt',
  '.kts',
  '.swift',
  '.cs',
  '.r',
  '.toml',
  '.ini',
  '.cfg',
  '.conf',
  '.csv',
  '.log',
  '.prisma',
  '.graphql',
  '.gql',
  '.vue',
  '.svelte',
]);

export type DroppedFileClassification =
  | {
      ok: true;
      kind: DroppedFileKind;
      ext: string;
      mimeType: string;
      fileName: string;
      sizeBytes: number;
    }
  | {
      ok: false;
      code: 'empty_or_invalid' | 'unsupported_extension' | 'too_large';
      reason: string;
      ext: string;
      fileName: string;
      sizeBytes: number;
    };

export type PreparedDroppedFile =
  | {
      kind: 'image';
      filePath: string;
      fileName: string;
      ext: string;
      mimeType: string;
      sizeBytes: number;
      buffer: Buffer;
      base64: string;
    }
  | {
      kind: 'text';
      filePath: string;
      fileName: string;
      ext: string;
      mimeType: string;
      sizeBytes: number;
      text: string;
    };

export function classifyDroppedFile(
  filePath: string,
  sizeBytes: number,
): DroppedFileClassification {
  const safePath = String(filePath ?? '').trim();
  const fileName = path.basename(safePath);
  const ext = path.extname(fileName).toLowerCase();

  if (!safePath || !fileName) {
    return {
      ok: false,
      code: 'empty_or_invalid',
      reason: 'File path is empty.',
      ext,
      fileName,
      sizeBytes: 0,
    };
  }

  if (!Number.isFinite(sizeBytes) || sizeBytes < 0) {
    return {
      ok: false,
      code: 'empty_or_invalid',
      reason: 'File size is invalid.',
      ext,
      fileName,
      sizeBytes: 0,
    };
  }

  if (sizeBytes === 0) {
    return {
      ok: false,
      code: 'empty_or_invalid',
      reason: `"${fileName}" is empty (0 bytes).`,
      ext,
      fileName,
      sizeBytes,
    };
  }

  const imageMime = IMAGE_MIME_MAP[ext];
  if (imageMime) {
    if (sizeBytes > MAX_DROPPED_IMAGE_BYTES) {
      return {
        ok: false,
        code: 'too_large',
        reason: `Image "${fileName}" exceeds the 15 MB limit (${Math.round(sizeBytes / (1024 * 1024))} MB).`,
        ext,
        fileName,
        sizeBytes,
      };
    }
    return {
      ok: true,
      kind: 'image',
      ext,
      mimeType: imageMime,
      fileName,
      sizeBytes,
    };
  }

  if (fileName.toLowerCase() === '.env' || fileName.toLowerCase().startsWith('.env.')) {
    return {
      ok: false,
      code: 'unsupported_extension',
      reason: `Blocked "${fileName}" to avoid accidentally sending environment secrets to AI providers.`,
      ext,
      fileName,
      sizeBytes,
    };
  }

  if (TEXT_EXTENSIONS.has(ext)) {
    if (sizeBytes > MAX_DROPPED_TEXT_BYTES) {
      return {
        ok: false,
        code: 'too_large',
        reason: `Text/code file "${fileName}" exceeds the 512 KB limit (${Math.round(sizeBytes / 1024)} KB).`,
        ext,
        fileName,
        sizeBytes,
      };
    }
    return {
      ok: true,
      kind: 'text',
      ext,
      mimeType: 'text/plain',
      fileName,
      sizeBytes,
    };
  }

  return {
    ok: false,
    code: 'unsupported_extension',
    reason: `Unsupported file type "${ext || '(none)'}" for "${fileName}".`,
    ext,
    fileName,
    sizeBytes,
  };
}

export async function prepareDroppedFile(filePath: string): Promise<PreparedDroppedFile> {
  const resolved = path.resolve(String(filePath ?? '').trim());
  const stat = await fs.stat(resolved);
  if (!stat.isFile()) {
    throw new Error(`Dropped path "${path.basename(resolved)}" is not a regular file.`);
  }

  const classification = classifyDroppedFile(resolved, stat.size);
  if (!classification.ok) {
    throw new Error(classification.reason);
  }

  if (classification.kind === 'image') {
    const buffer = await fs.readFile(resolved);
    return {
      kind: 'image',
      filePath: resolved,
      fileName: classification.fileName,
      ext: classification.ext,
      mimeType: classification.mimeType,
      sizeBytes: buffer.length,
      buffer,
      base64: buffer.toString('base64'),
    };
  }

  const raw = await fs.readFile(resolved);
  if (raw.includes(0)) {
    throw new Error(`"${classification.fileName}" appears to contain binary data.`);
  }
  const text = raw.toString('utf8');
  return {
    kind: 'text',
    filePath: resolved,
    fileName: classification.fileName,
    ext: classification.ext,
    mimeType: classification.mimeType,
    sizeBytes: raw.length,
    text,
  };
}
