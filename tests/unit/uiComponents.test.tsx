import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UNIFIED_SKILLS } from '@shared/catalog';
import type {
  AppBootstrapPayload,
  AppSettings,
  ChatSession,
  StealthStatus,
  TyperStatusPayload,
  WindowCluelyApi,
} from '@shared/types';
import { createFallbackBootstrap } from '@/lib/ipcClient';
import { AnswerDeck } from '@/windows/AnswerDeck';
import { CommandPill } from '@/windows/CommandPill';
import { OnboardingWizard } from '@/windows/OnboardingWizard';
import { SettingsModal } from '@/windows/SettingsModal';

function createMockCluelyApi(base: AppBootstrapPayload): WindowCluelyApi {
  const noopUnsub = () => () => {};
  return {
    bootstrap: vi.fn(async () => base),
    updateSettings: vi.fn(async () => base.stealth),
    resetSettings: vi.fn(async () => base),
    restartOnboarding: vi.fn(async () => undefined),
    clearAllData: vi.fn(async () => undefined),
    setApiKey: vi.fn(async ({ provider, apiKey }) => ({
      ...base.apiKeysConfigured,
      [provider]: apiKey.trim().length > 0,
    })),
    verifyApiKey: vi.fn(async () => 'Verified (3 models)'),
    listModels: vi.fn(async () => ['qwen2.5-coder:7b', 'llama3.2:latest']),
    testRoute: vi.fn(async () => ({ reply: 'OK', elapsedMs: 42 })),
    askPrompt: vi.fn(async () => undefined),
    snapAndSolve: vi.fn(async () => ({
      skippedUnchanged: false,
      usedOcrFastPath: false,
    })),
    solveDroppedFile: vi.fn(async () => undefined),
    readDroppedText: vi.fn(async () => ''),
    createChat: vi.fn(async () => ({
      sessions: base.chats,
      activeSessionId: base.activeChatId,
    })),
    selectChat: vi.fn(async (sessionId: string) => ({
      sessions: base.chats,
      activeSessionId: sessionId,
    })),
    deleteChat: vi.fn(async () => ({
      sessions: base.chats,
      activeSessionId: base.activeChatId,
    })),
    clearAllChats: vi.fn(async () => ({
      sessions: base.chats,
      activeSessionId: base.activeChatId,
    })),
    getProfile: vi.fn(async () => base.profile),
    saveProfile: vi.fn(async (p) => p),
    getTodayLimits: vi.fn(async () => base.limits),
    startVoice: vi.fn(async () => undefined),
    stopVoice: vi.fn(async () => undefined),
    sendVoiceAudio: vi.fn(async () => undefined),
    reportVoiceCaptureError: vi.fn(async () => undefined),
    startTyper: vi.fn(async () => undefined),
    tapTyper: vi.fn(async () => undefined),
    pauseTyper: vi.fn(async () => undefined),
    resumeTyper: vi.fn(async () => undefined),
    skipTyperCountdown: vi.fn(async () => undefined),
    cancelTyper: vi.fn(async () => undefined),
    setPillPopover: vi.fn(async () => undefined),
    setPillHeight: vi.fn(async () => undefined),
    getCustomSkill: vi.fn(async () => null),
    saveCustomSkill: vi.fn(async () => undefined),
    deleteCustomSkill: vi.fn(async () => undefined),
    openAnswer: vi.fn(async () => undefined),
    closeAnswer: vi.fn(async () => undefined),
    openSnipper: vi.fn(async () => undefined),
    closeSnipper: vi.fn(async () => undefined),
    toggleSettings: vi.fn(async () => undefined),
    toggleClickThrough: vi.fn(async () => true),
    toggleVisibility: vi.fn(async () => false),
    panicWipe: vi.fn(async () => undefined),
    setFocusUnlock: vi.fn(async () => undefined),
    beginDrag: vi.fn(async () => undefined),
    endDrag: vi.fn(async () => undefined),
    quit: vi.fn(async () => undefined),
    getLogs: vi.fn(async () => [
      {
        id: 1,
        timestampMs: Date.now(),
        level: 'INFO',
        source: 'main',
        message: 'Booted cleanly',
      },
    ]),
    clearLogs: vi.fn(async () => undefined),
    writeClipboardText: vi.fn(async () => undefined),
    onSettingsUpdated: vi.fn(noopUnsub),
    onStealthChanged: vi.fn(noopUnsub),
    onVisibilityChanged: vi.fn(noopUnsub),
    onKeysUpdated: vi.fn(noopUnsub),
    onChatsUpdated: vi.fn(noopUnsub),
    onOnboardingReset: vi.fn(noopUnsub),
    onAnswerInit: vi.fn(noopUnsub),
    onAnswerDelta: vi.fn(noopUnsub),
    onTranscriptLine: vi.fn(noopUnsub),
    onListeningChanged: vi.fn(noopUnsub),
    onAudioError: vi.fn(noopUnsub),
    onTyperState: vi.fn(noopUnsub),
    onShortcutAction: vi.fn(noopUnsub),
    onSettingsTabRequested: vi.fn(noopUnsub),
    onSnipperDisplay: vi.fn(noopUnsub),
  };
}

afterEach(() => {
  cleanup();
  delete window.cluely;
});

describe('CommandPill', () => {
  it('renders 14-skill dropdown, readiness alert when unconfigured, and invokes window.cluely APIs', async () => {
    const boot = createFallbackBootstrap();
    const mockApi = createMockCluelyApi(boot);
    window.cluely = mockApi;

    // 1. Missing Gemini key shows readiness alert banner and expands pill height so banner is never clipped
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { rerender } = render(
      <CommandPill
        settings={boot.settings}
        stealth={boot.stealth}
        listening={false}
        answerOpen={false}
        apiKeysConfigured={{}}
      />,
    );

    expect(screen.getByTestId('pill-status-banner')).toBeInTheDocument();
    expect(screen.getByTestId('pill-status-banner').textContent).toContain('Gemini');
    expect(screen.getByTestId('command-pill').querySelectorAll('[title]')).toHaveLength(0);
    expect(mockApi.setPillHeight).toHaveBeenCalledWith('banner');

    // 2. With Gemini key configured, readiness alert disappears and Snap/Snip/Voice/Settings/Panic invoke window.cluely
    rerender(
      <CommandPill
        settings={boot.settings}
        stealth={boot.stealth}
        listening={false}
        answerOpen={false}
        apiKeysConfigured={{ gemini: true }}
      />,
    );

    expect(screen.queryByTestId('pill-status-banner')).toBeNull();
    expect(screen.getByTestId('command-pill').querySelectorAll('[title]')).toHaveLength(0);
    expect(mockApi.setPillHeight).toHaveBeenCalledWith('collapsed');

    // Open 14-skill dropdown and verify all 14 skills render without React setState-in-render errors
    fireEvent.click(screen.getByTestId('pill-skill-dropdown'));
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(UNIFIED_SKILLS.length);
    expect(options).toHaveLength(14);

    // Select 'interview' skill
    fireEvent.click(screen.getByRole('option', { name: /Live Interview/i }));
    expect(mockApi.updateSettings).toHaveBeenCalledWith({ activeSkill: 'interview' });

    fireEvent.click(screen.getByTestId('pill-snap-btn'));
    expect(mockApi.snapAndSolve).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('pill-snip-btn'));
    expect(mockApi.openSnipper).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('pill-mic-btn'));
    expect(mockApi.startVoice).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('pill-settings-btn'));
    expect(mockApi.toggleSettings).toHaveBeenCalledWith({ open: true, tab: undefined });

    fireEvent.click(screen.getByTestId('pill-panic-btn'));
    expect(mockApi.panicWipe).toHaveBeenCalledTimes(1);
  });
});

describe('AnswerDeck & CodeSidebar', () => {
  it('handles multi-chat < > switching, Ctrl+[/] entry nav, markdown + CodeSidebar actions, and follow-up focus unlock', () => {
    const boot = createFallbackBootstrap();
    const sessions: ChatSession[] = [
      {
        id: 'chat-1',
        title: 'Algorithms Session',
        createdAt: 1000,
        updatedAt: 2000,
        skillId: 'dsa',
        entries: [
          {
            id: 'e-1',
            prompt: 'First question',
            question: 'First question',
            source: 'snap',
            skillId: 'dsa',
            provider: 'gemini',
            model: 'gemini-2.5-flash',
            content: 'First answer prose.',
            answer: 'First answer prose.',
            streaming: false,
            createdAt: 1100,
          },
          {
            id: 'e-2',
            prompt: 'Two Sum',
            question: 'Two Sum',
            source: 'followup',
            skillId: 'dsa',
            provider: 'groq',
            model: 'openai/gpt-oss-120b',
            content: 'Use a hash map.\n\n```cpp\nvector<int> twoSum() { return {0, 1}; }\n```',
            answer: 'Use a hash map.\n\n```cpp\nvector<int> twoSum() { return {0, 1}; }\n```',
            streaming: false,
            createdAt: 1200,
          },
        ],
      },
      {
        id: 'chat-2',
        title: 'System Design',
        createdAt: 3000,
        updatedAt: 4000,
        skillId: 'system_design',
        entries: [],
      },
    ];

    boot.chats = sessions;
    boot.activeChatId = 'chat-1';
    const mockApi = createMockCluelyApi(boot);
    window.cluely = mockApi;

    const typerStatus: TyperStatusPayload = {
      state: 'idle',
      typedChars: 0,
      totalChars: 0,
      remainingSecs: null,
    };

    const { rerender } = render(
      <AnswerDeck
        settings={boot.settings}
        sessions={sessions}
        activeChatId="chat-1"
        apiKeysConfigured={{ gemini: true }}
        liveTranscript={null}
        listening={false}
        typerStatus={typerStatus}
      />,
    );

    // Multi-chat < > switching
    expect(screen.getByTestId('active-chat-title')).toHaveTextContent('Algorithms Session');
    fireEvent.click(screen.getByTestId('next-chat-btn'));
    expect(mockApi.selectChat).toHaveBeenCalledWith('chat-2');

    fireEvent.click(screen.getByTestId('new-chat-btn'));
    expect(mockApi.createChat).toHaveBeenCalledTimes(1);

    // Navigate from entry 1/2 to entry 2/2 and verify CodeSidebar extracts code block
    expect(screen.getByTestId('entry-nav-indicator')).toHaveTextContent('1/2');
    fireEvent.click(screen.getByTestId('next-entry-btn'));
    expect(screen.getByTestId('entry-nav-indicator')).toHaveTextContent('2/2');
    expect(screen.getByTestId('code-sidebar').textContent).toContain('vector<int> twoSum()');
    expect(screen.getByTestId('answer-deck').querySelectorAll('[title]')).toHaveLength(0);

    // CodeSidebar Copy / Auto-Type / Tap-to-Type buttons
    fireEvent.click(screen.getByTestId('sidebar-copy-btn'));
    expect(mockApi.writeClipboardText).toHaveBeenCalledWith(
      'vector<int> twoSum() { return {0, 1}; }',
    );

    fireEvent.click(screen.getByTestId('sidebar-autotype-btn'));
    expect(mockApi.startTyper).toHaveBeenCalledWith({
      text: 'vector<int> twoSum() { return {0, 1}; }',
    });

    fireEvent.click(screen.getByTestId('sidebar-taptype-btn'));
    expect(mockApi.tapTyper).toHaveBeenCalledWith({
      text: 'vector<int> twoSum() { return {0, 1}; }',
    });

    // Ctrl+[ (prev-response) steps back to entry 1/2
    rerender(
      <AnswerDeck
        settings={boot.settings}
        sessions={sessions}
        activeChatId="chat-1"
        apiKeysConfigured={{ gemini: true }}
        liveTranscript={null}
        listening={false}
        typerStatus={typerStatus}
        shortcutActionTick={{ action: 'prev-response', tick: 1 }}
      />,
    );
    expect(screen.getByTestId('entry-nav-indicator')).toHaveTextContent('1/2');

    // Follow-up input focus unlocks/relocks focus and sends prompt
    const input = screen.getByTestId('followup-input');
    fireEvent.focus(input);
    expect(mockApi.setFocusUnlock).toHaveBeenCalledWith({
      windowLabel: 'answer',
      unlocked: true,
    });
    fireEvent.change(input, { target: { value: 'What is the space complexity?' } });
    fireEvent.click(screen.getByTestId('followup-send-btn'));
    expect(mockApi.askPrompt).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: 'What is the space complexity?',
        source: 'followup',
      }),
    );
    fireEvent.blur(input);
    expect(mockApi.setFocusUnlock).toHaveBeenCalledWith({
      windowLabel: 'answer',
      unlocked: false,
    });
  });
});

describe('SettingsModal, HistoryTab & OnboardingWizard', () => {
  it('switches across all 7 tabs, configures Ollama, inspects History subtabs, and restarts onboarding', async () => {
    const boot = createFallbackBootstrap();
    boot.settings.onboardingCompleted = true;
    boot.chats = [
      {
        id: 'hist-1',
        title: 'Mock Interview',
        createdAt: 1000,
        updatedAt: 2000,
        skillId: 'interview',
        profileSnapshot: {
          targetRole: 'Backend Engineer',
          resumeSummary: '5y Go & PostgreSQL',
          jobDescription: 'Distributed systems',
          updatedAt: 1000,
        },
        entries: [
          {
            id: 'h-entry-1',
            prompt: 'Explain consensus',
            question: 'Explain consensus',
            source: 'snap',
            skillId: 'interview',
            provider: 'ollama',
            model: 'qwen2.5-coder:7b',
            content: 'Raft elects a leader.',
            answer: 'Raft elects a leader.',
            screenText: 'Extracted screen OCR text',
            context: { usedOcrFastPath: true, skillId: 'interview' },
            streaming: false,
            createdAt: 1500,
          },
        ],
      },
    ];
    boot.activeChatId = 'hist-1';

    const mockApi = createMockCluelyApi(boot);
    window.cluely = mockApi;

    let currentSettings: AppSettings = boot.settings;
    const onSettingsChange = vi.fn((next: AppSettings) => {
      currentSettings = next;
    });

    const { rerender } = render(
      <SettingsModal
        os="windows"
        version="1.0.0"
        settings={currentSettings}
        stealth={boot.stealth}
        apiKeysConfigured={{}}
        sessions={boot.chats}
        activeChatId={boot.activeChatId}
        profile={boot.profile}
        limits={boot.limits}
        onSettingsChange={onSettingsChange}
      />,
    );

    // Enable local Ollama in Models tab
    expect(screen.getByTestId('panel-models')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('provider-enable-ollama'));
    expect(mockApi.updateSettings).toHaveBeenCalled();

    // Visit Voice, Skills, Logs, About tabs
    fireEvent.click(screen.getByTestId('tab-voice'));
    expect(screen.getByTestId('panel-voice')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('tab-skills'));
    expect(screen.getByTestId('panel-skills')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('skill-btn-custom'));
    expect(onSettingsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ activeSkill: 'custom' }),
    );
    rerender(
      <SettingsModal
        os="windows"
        version="1.0.0"
        settings={currentSettings}
        stealth={boot.stealth}
        apiKeysConfigured={{}}
        sessions={boot.chats}
        activeChatId={boot.activeChatId}
        profile={boot.profile}
        limits={boot.limits}
        onSettingsChange={onSettingsChange}
      />,
    );
    const customTextarea = screen.getByTestId('custom-skill-textarea');
    fireEvent.change(customTextarea, {
      target: { value: 'Answer like a staff Rust systems engineer.' },
    });
    fireEvent.click(screen.getByTestId('save-custom-skill-btn'));
    await waitFor(() =>
      expect(mockApi.saveCustomSkill).toHaveBeenCalledWith({
        skillId: 'custom',
        markdown: 'Answer like a staff Rust systems engineer.',
      }),
    );

    fireEvent.click(screen.getByTestId('tab-logs'));
    await waitFor(() => expect(mockApi.getLogs).toHaveBeenCalled());
    expect(screen.getByTestId('panel-logs')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('tab-about'));
    expect(screen.getByText(/Zero Telemetry/i)).toBeInTheDocument();

    // History tab + Conversation / Screen / Context detail subtabs
    fireEvent.click(screen.getByTestId('tab-history'));
    expect(screen.getByTestId('panel-history')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Mock Interview'));
    expect(screen.getByTestId('history-session-detail')).toBeInTheDocument();
    expect(screen.getByText('Raft elects a leader.')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('history-subtab-screen'));
    expect(screen.getByText('Extracted screen OCR text')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('history-subtab-context'));
    expect(screen.getByText(/Backend Engineer/)).toBeInTheDocument();

    // Stealth tab -> toggle launch at login + Restart Onboarding
    fireEvent.click(screen.getByTestId('tab-stealth'));
    expect(screen.getByTestId('panel-stealth')).toBeInTheDocument();
    const launchLoginCheckbox = screen.getByTestId('toggle-launch-at-login') as HTMLInputElement;
    expect(launchLoginCheckbox.checked).toBe(false);
    fireEvent.click(launchLoginCheckbox);
    expect(mockApi.updateSettings).toHaveBeenCalledWith({ launchAtLogin: true });
    fireEvent.click(screen.getByTestId('restart-onboarding-btn'));
    expect(mockApi.restartOnboarding).toHaveBeenCalledTimes(1);

    // Rerender with OnboardingWizard: starts in Quick Setup, auto-saves typed key, clears on switch, and toggles Advanced 3-step mode
    const onComplete = vi.fn();
    rerender(
      <OnboardingWizard
        settings={boot.settings}
        stealth={boot.stealth as StealthStatus}
        apiKeysConfigured={{}}
        onComplete={onComplete}
      />,
    );

    expect(screen.getByTestId('onboarding-quick-mode')).toBeInTheDocument();
    const quickKeyInput = screen.getByTestId('onboarding-api-key-input') as HTMLInputElement;
    fireEvent.change(quickKeyInput, { target: { value: 'AIzaSyQuickSetupTest' } });
    // Switching provider clears unsaved key so it never saves to the wrong provider
    fireEvent.click(screen.getByTestId('onboarding-provider-groq'));
    expect((screen.getByTestId('onboarding-api-key-input') as HTMLInputElement).value).toBe('');
    fireEvent.change(screen.getByTestId('onboarding-api-key-input'), {
      target: { value: 'gsk_autoSavedOnComplete' },
    });
    // Clicking Save & Start auto-saves the pending typed key without clicking Save Key first
    fireEvent.click(screen.getByTestId('onboarding-quick-finish-btn'));
    await waitFor(() =>
      expect(mockApi.setApiKey).toHaveBeenCalledWith({
        provider: 'groq',
        apiKey: 'gsk_autoSavedOnComplete',
      }),
    );
    await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1));
    expect(onComplete.mock.calls[0][0].onboardingCompleted).toBe(true);

    // Advanced 3-step wizard still works for power users
    onComplete.mockClear();
    rerender(
      <OnboardingWizard
        settings={boot.settings}
        stealth={boot.stealth as StealthStatus}
        apiKeysConfigured={{}}
        resetTick={1}
        onComplete={onComplete}
      />,
    );
    fireEvent.click(screen.getByTestId('onboarding-mode-advanced-btn'));
    expect(screen.getByTestId('onboarding-step-1')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('onboarding-next-btn'));

    expect(screen.getByTestId('onboarding-step-2')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('onboarding-provider-ollama'));
    fireEvent.click(screen.getByTestId('onboarding-test-btn'));
    await waitFor(() =>
      expect(screen.getByTestId('onboarding-test-status')).toHaveTextContent('Route OK: "OK"'),
    );

    fireEvent.click(screen.getByTestId('onboarding-next-btn'));
    await waitFor(() => expect(screen.getByTestId('onboarding-step-3')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('onboarding-complete-btn'));

    await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1));
    expect(onComplete.mock.calls[0][0].onboardingCompleted).toBe(true);
  });
});
