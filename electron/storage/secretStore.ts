import fs from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { ensureDataDir, getSecretsPath, writeFileAtomicSync } from './paths';

const nodeRequire: NodeRequire =
  typeof require === 'function'
    ? require
    : createRequire(pathToFileURL(`${process.cwd()}/package.json`).href);

export interface SecretBackend {
  readonly mode: 'dpapi' | 'memory' | 'custom';
  isAvailable(): boolean;
  encrypt(plainText: string): string;
  decrypt(cipherText: string): string;
}

interface SecretsFilePayload {
  version: number;
  mode: string;
  entries: Record<string, string>;
}

const KNOWN_KEY_PROVIDERS = [
  'gemini',
  'groq',
  'openrouter',
  'openai',
  'anthropic',
  'ollama',
  'custom',
] as const;

let customBackend: SecretBackend | null = null;
const memoryFallbackStore = new Map<string, string>();

function normalizeProvider(provider: string): string {
  return provider.trim().toLowerCase();
}

function getElectronSafeStorage(): {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
} | null {
  try {
    const electronMod = nodeRequire('electron') as {
      safeStorage?: {
        isEncryptionAvailable?: () => boolean;
        encryptString?: (plainText: string) => Buffer;
        decryptString?: (encrypted: Buffer) => string;
      };
    };
    const ss = electronMod?.safeStorage;
    if (
      ss &&
      typeof ss.isEncryptionAvailable === 'function' &&
      typeof ss.encryptString === 'function' &&
      typeof ss.decryptString === 'function'
    ) {
      return ss as {
        isEncryptionAvailable(): boolean;
        encryptString(plainText: string): Buffer;
        decryptString(encrypted: Buffer): string;
      };
    }
  } catch {
    // Running outside Electron (e.g., Vitest unit tests)
  }
  return null;
}

export function createElectronSafeStorageBackend(): SecretBackend {
  return {
    mode: 'dpapi',
    isAvailable() {
      const ss = getElectronSafeStorage();
      return Boolean(ss && ss.isEncryptionAvailable());
    },
    encrypt(plainText: string): string {
      const ss = getElectronSafeStorage();
      if (!ss || !ss.isEncryptionAvailable()) {
        throw new Error('Electron safeStorage encryption is unavailable');
      }
      return ss.encryptString(plainText).toString('base64');
    },
    decrypt(cipherText: string): string {
      const ss = getElectronSafeStorage();
      if (!ss || !ss.isEncryptionAvailable()) {
        throw new Error('Electron safeStorage decryption is unavailable');
      }
      return ss.decryptString(Buffer.from(cipherText, 'base64'));
    },
  };
}

export function createMemorySecretBackend(): SecretBackend {
  return {
    mode: 'memory',
    isAvailable: () => true,
    encrypt: (plainText: string) => Buffer.from(plainText, 'utf8').toString('base64'),
    decrypt: (cipherText: string) => Buffer.from(cipherText, 'base64').toString('utf8'),
  };
}

export function setSecretBackendForTests(backend: SecretBackend | null): void {
  customBackend = backend;
  memoryFallbackStore.clear();
}

export function getSecretStorageMode(): 'dpapi' | 'memory' | 'custom' {
  const backend = resolveActiveBackend();
  return backend ? backend.mode : 'memory';
}

function resolveActiveBackend(): SecretBackend | null {
  if (customBackend) {
    return customBackend;
  }
  const electronBackend = createElectronSafeStorageBackend();
  if (electronBackend.isAvailable()) {
    return electronBackend;
  }
  return null;
}

function readSecretsFile(): SecretsFilePayload {
  const filePath = getSecretsPath();
  if (!fs.existsSync(filePath)) {
    return { version: 1, mode: 'dpapi', entries: {} };
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<SecretsFilePayload>;
    if (parsed && typeof parsed.entries === 'object' && parsed.entries !== null) {
      const cleanEntries: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed.entries)) {
        if (typeof v === 'string' && v.length > 0) {
          cleanEntries[normalizeProvider(k)] = v;
        }
      }
      return {
        version: typeof parsed.version === 'number' ? parsed.version : 1,
        mode: typeof parsed.mode === 'string' ? parsed.mode : 'dpapi',
        entries: cleanEntries,
      };
    }
  } catch (err) {
    console.warn(
      `[secretStore] Failed reading secrets file (starting clean): ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return { version: 1, mode: 'dpapi', entries: {} };
}

function writeSecretsFile(payload: SecretsFilePayload): void {
  ensureDataDir();
  const filePath = getSecretsPath();
  writeFileAtomicSync(filePath, JSON.stringify(payload, null, 2));
}

export function setApiKey(provider: string, apiKey: string): void {
  const keyName = normalizeProvider(provider);
  const trimmed = apiKey.trim();
  if (!trimmed) {
    deleteApiKey(keyName);
    return;
  }

  const backend = resolveActiveBackend();
  if (!backend) {
    // Headless environment without safeStorage and without an injected backend:
    // keep in memory only rather than writing unencrypted secrets to disk.
    memoryFallbackStore.set(keyName, trimmed);
    return;
  }

  const fileData = readSecretsFile();
  fileData.mode = backend.mode;
  fileData.entries[keyName] = backend.encrypt(trimmed);
  writeSecretsFile(fileData);
  memoryFallbackStore.delete(keyName);
}

export function getApiKey(provider: string): string | null {
  const keyName = normalizeProvider(provider);
  const memValue = memoryFallbackStore.get(keyName);
  if (memValue) {
    return memValue;
  }

  const backend = resolveActiveBackend();
  if (!backend) {
    return null;
  }

  const fileData = readSecretsFile();
  const cipher = fileData.entries[keyName];
  if (!cipher) {
    return null;
  }

  try {
    const plain = backend.decrypt(cipher).trim();
    return plain.length > 0 ? plain : null;
  } catch (err) {
    console.warn(
      `[secretStore] Failed decrypting API key for "${keyName}": ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }
}

export function deleteApiKey(provider: string): void {
  const keyName = normalizeProvider(provider);
  memoryFallbackStore.delete(keyName);

  const filePath = getSecretsPath();
  if (!fs.existsSync(filePath)) {
    return;
  }
  const fileData = readSecretsFile();
  if (keyName in fileData.entries) {
    delete fileData.entries[keyName];
    writeSecretsFile(fileData);
  }
}

export function getConfiguredKeysMap(): Record<string, boolean> {
  const result: Record<string, boolean> = {};
  for (const provider of KNOWN_KEY_PROVIDERS) {
    result[provider] = Boolean(getApiKey(provider));
  }
  const fileData = readSecretsFile();
  for (const key of Object.keys(fileData.entries)) {
    if (!(key in result)) {
      result[key] = Boolean(getApiKey(key));
    }
  }
  for (const key of memoryFallbackStore.keys()) {
    if (!(key in result)) {
      result[key] = true;
    }
  }
  return result;
}

export function clearAllKeys(): void {
  memoryFallbackStore.clear();
  const filePath = getSecretsPath();
  if (fs.existsSync(filePath)) {
    fs.rmSync(filePath, { force: true });
  }
}

export function redactSensitiveTokens(text: string): string {
  if (!text) return text;
  return text
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/\bbearer=[A-Za-z0-9._~+/-]+=*/gi, 'bearer=[REDACTED]')
    .replace(/\b(x-goog-api-key|x-api-key)\s*[:=]\s*[A-Za-z0-9._~+/-]+=*/gi, '$1: [REDACTED]')
    .replace(/\bAIza[0-9A-Za-z_-]+/g, '[REDACTED]')
    .replace(/\bsk-or-[A-Za-z0-9_-]+/g, '[REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]+/g, '[REDACTED]')
    .replace(/\bgsk_[A-Za-z0-9_-]+/g, '[REDACTED]');
}
