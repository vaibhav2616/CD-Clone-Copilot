import fs from 'node:fs';
import type { CandidateProfile } from '@shared/types';
import { ensureDataDir, getProfilePath, writeFileAtomicSync } from '../storage/paths';

export function createDefaultProfile(): CandidateProfile {
  return {
    targetRole: '',
    resumeSummary: '',
    jobDescription: '',
    updatedAt: 0,
  };
}

export function normalizeProfile(raw: Partial<CandidateProfile> | null | undefined): CandidateProfile {
  if (!raw || typeof raw !== 'object') {
    return createDefaultProfile();
  }
  return {
    targetRole: typeof raw.targetRole === 'string' ? raw.targetRole : '',
    resumeSummary: typeof raw.resumeSummary === 'string' ? raw.resumeSummary : '',
    jobDescription: typeof raw.jobDescription === 'string' ? raw.jobDescription : '',
    updatedAt: typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
  };
}

export function loadProfile(): CandidateProfile {
  const filePath = getProfilePath();
  if (!fs.existsSync(filePath)) {
    return createDefaultProfile();
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<CandidateProfile>;
    return normalizeProfile(parsed);
  } catch {
    return createDefaultProfile();
  }
}

export function saveProfile(profile: Partial<CandidateProfile>): CandidateProfile {
  ensureDataDir();
  const normalized: CandidateProfile = {
    ...normalizeProfile(profile),
    updatedAt: Date.now(),
  };
  writeFileAtomicSync(getProfilePath(), JSON.stringify(normalized, null, 2));
  return normalized;
}

export function clearProfile(): CandidateProfile {
  const filePath = getProfilePath();
  if (fs.existsSync(filePath)) {
    fs.rmSync(filePath, { force: true });
  }
  return createDefaultProfile();
}

export function profileToPromptContext(profile: CandidateProfile | null | undefined): string {
  if (!profile) return '';
  const parts: string[] = [];
  if (profile.targetRole.trim()) {
    parts.push(`Target Role: ${profile.targetRole.trim()}`);
  }
  if (profile.resumeSummary.trim()) {
    parts.push(`Resume Highlights:\n${profile.resumeSummary.trim()}`);
  }
  if (profile.jobDescription.trim()) {
    parts.push(`Job Description:\n${profile.jobDescription.trim()}`);
  }
  return parts.join('\n\n');
}
