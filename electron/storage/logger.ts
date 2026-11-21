import type { LogEntry, LogFilterLevel, LogLevel } from '@shared/types';
import { redactSensitiveTokens } from './secretStore';

const MAX_LOG_ENTRIES = 500;

const logBuffer: LogEntry[] = [];
let nextLogId = 1;

export function logMessage(level: LogLevel, source: string, message: string): LogEntry {
  const safeMessage = redactSensitiveTokens(String(message));
  const safeSource = redactSensitiveTokens(String(source || 'app'));
  const entry: LogEntry = {
    id: nextLogId++,
    timestampMs: Date.now(),
    level,
    source: safeSource,
    message: safeMessage,
  };

  logBuffer.push(entry);
  if (logBuffer.length > MAX_LOG_ENTRIES) {
    logBuffer.splice(0, logBuffer.length - MAX_LOG_ENTRIES);
  }
  return entry;
}

export function logInfo(source: string, message: string): LogEntry {
  return logMessage('INFO', source, message);
}

export function logWarn(source: string, message: string): LogEntry {
  return logMessage('WARN', source, message);
}

export function logError(source: string, message: string): LogEntry {
  return logMessage('ERROR', source, message);
}

export function getLogs(filter: LogFilterLevel = 'ALL'): LogEntry[] {
  if (filter === 'ALL') {
    return [...logBuffer];
  }
  return logBuffer.filter((entry) => entry.level === filter);
}

export function clearLogs(): void {
  logBuffer.length = 0;
}
