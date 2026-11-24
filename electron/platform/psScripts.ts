export function encodePowerShellCommand(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

export function buildWinRtOcrWorkerScript(): string {
  return String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName System.Runtime.WindowsRuntime
[void][Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
[void][Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType=WindowsRuntime]
[void][Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType=WindowsRuntime]
[void][Windows.Graphics.Imaging.BitmapPixelFormat, Windows.Foundation, ContentType=WindowsRuntime]
[void][Windows.Graphics.Imaging.BitmapAlphaMode, Windows.Foundation, ContentType=WindowsRuntime]
[void][Windows.Globalization.Language, Windows.Foundation, ContentType=WindowsRuntime]

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and
  $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*'
})[0]

function Await-WinRt($WinRtTask, $ResultType) {
  $netTask = $asTaskGeneric.MakeGenericMethod($ResultType).Invoke($null, @($WinRtTask))
  $netTask.GetAwaiter().GetResult()
}

$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $engine) {
  try {
    $lang = [Windows.Globalization.Language]::new('en-US')
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
  } catch {
    $engine = $null
  }
}

function Write-JsonLine($obj) {
  $json = $obj | ConvertTo-Json -Compress
  [Console]::Out.WriteLine($json)
  [Console]::Out.Flush()
}

Write-JsonLine @{ ready = $true; hasEngine = ($null -ne $engine) }

while ($null -ne ($line = [Console]::In.ReadLine())) {
  $trimmed = $line.Trim()
  if (-not $trimmed) { continue }
  if ($trimmed -eq 'quit') { break }

  $req = $null
  try {
    $req = $trimmed | ConvertFrom-Json
  } catch {
    Write-JsonLine @{ id = ''; ok = $false; text = ''; elapsedMs = 0; error = 'Invalid JSON request' }
    continue
  }

  if ($req.cmd -eq 'quit') { break }

  $reqId = if ($null -ne $req.id) { [string]$req.id } else { '' }
  $sw = [System.Diagnostics.Stopwatch]::StartNew()

  if ($null -eq $engine) {
    $sw.Stop()
    Write-JsonLine @{ id = $reqId; ok = $false; text = ''; elapsedMs = [int]$sw.ElapsedMilliseconds; error = 'WinRT OcrEngine unavailable' }
    continue
  }

  $stream = $null
  $ras = $null
  $softBmp = $null
  try {
    if ($req.pngBase64) {
      $bytes = [Convert]::FromBase64String([string]$req.pngBase64)
      $stream = New-Object System.IO.MemoryStream(,$bytes)
    } elseif ($req.pngPath) {
      $stream = [System.IO.File]::OpenRead([string]$req.pngPath)
    } else {
      throw 'Missing pngBase64 or pngPath'
    }

    $ras = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($stream)
    $decoder = Await-WinRt ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($ras)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $softBmp = Await-WinRt ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    if ($softBmp.BitmapPixelFormat -ne [Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8) {
      $converted = [Windows.Graphics.Imaging.SoftwareBitmap]::Convert(
        $softBmp,
        [Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8,
        [Windows.Graphics.Imaging.BitmapAlphaMode]::Premultiplied
      )
      $softBmp.Dispose()
      $softBmp = $converted
    }

    $ocrResult = Await-WinRt ($engine.RecognizeAsync($softBmp)) ([Windows.Media.Ocr.OcrResult])
    $lines = New-Object System.Collections.Generic.List[string]
    foreach ($ocrLine in $ocrResult.Lines) {
      $lt = $ocrLine.Text
      if ($null -ne $lt) {
        $ltTrimmed = $lt.Trim()
        if ($ltTrimmed.Length -gt 0) {
          $lines.Add($ltTrimmed)
        }
      }
    }
    $sw.Stop()
    Write-JsonLine @{
      id = $reqId
      ok = $true
      text = ($lines -join ([string][char]10))
      elapsedMs = [int]$sw.ElapsedMilliseconds
    }
  } catch {
    $sw.Stop()
    Write-JsonLine @{
      id = $reqId
      ok = $false
      text = ''
      elapsedMs = [int]$sw.ElapsedMilliseconds
      error = $_.Exception.Message
    }
  } finally {
    if ($null -ne $softBmp) { try { $softBmp.Dispose() } catch {} }
    if ($null -ne $ras) { try { $ras.Dispose() } catch {} }
    if ($null -ne $stream) { try { $stream.Dispose() } catch {} }
  }
}
`.trim();
}

export function buildTyperWorkerScript(): string {
  return String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$csharp = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;

public static class NativeTyper {
  private const uint INPUT_KEYBOARD = 1;
  private const uint KEYEVENTF_EXTENDEDKEY = 0x0001;
  private const uint KEYEVENTF_KEYUP = 0x0002;
  private const uint KEYEVENTF_UNICODE = 0x0004;

  private const int WH_KEYBOARD_LL = 13;
  private const uint WM_QUIT = 0x0012;
  private const uint WM_KEYDOWN = 0x0100;
  private const uint WM_KEYUP = 0x0101;
  private const uint WM_SYSKEYDOWN = 0x0104;
  private const uint WM_SYSKEYUP = 0x0105;
  private const uint LLKHF_INJECTED = 0x00000010;

  private const ushort VK_BACK = 0x08;
  private const ushort VK_TAB = 0x09;
  private const ushort VK_RETURN = 0x0D;
  private const ushort VK_SHIFT = 0x10;
  private const ushort VK_CONTROL = 0x11;
  private const ushort VK_MENU = 0x12;
  private const ushort VK_ESCAPE = 0x1B;
  private const ushort VK_SPACE = 0x20;
  private const ushort VK_HOME = 0x24;
  private const ushort VK_LWIN = 0x5B;
  private const ushort VK_RWIN = 0x5C;
  private const ushort VK_LSHIFT = 0xA0;
  private const ushort VK_RSHIFT = 0xA1;

  [StructLayout(LayoutKind.Sequential)]
  private struct MOUSEINPUT {
    public int dx;
    public int dy;
    public uint mouseData;
    public uint dwFlags;
    public uint time;
    public IntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct KEYBDINPUT {
    public ushort wVk;
    public ushort wScan;
    public uint dwFlags;
    public uint time;
    public IntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct HARDWAREINPUT {
    public uint uMsg;
    public ushort wParamL;
    public ushort wParamH;
  }

  [StructLayout(LayoutKind.Explicit)]
  private struct INPUTUNION {
    [FieldOffset(0)] public MOUSEINPUT mi;
    [FieldOffset(0)] public KEYBDINPUT ki;
    [FieldOffset(0)] public HARDWAREINPUT hi;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct INPUT {
    public uint type;
    public INPUTUNION U;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct KBDLLHOOKSTRUCT {
    public uint vkCode;
    public uint scanCode;
    public uint flags;
    public uint time;
    public IntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct POINT { public int X; public int Y; }

  [StructLayout(LayoutKind.Sequential)]
  private struct MSG {
    public IntPtr hwnd;
    public uint message;
    public IntPtr wParam;
    public IntPtr lParam;
    public uint time;
    public POINT pt;
  }

  private delegate IntPtr HookProc(int nCode, IntPtr wParam, IntPtr lParam);

  [DllImport("user32.dll", SetLastError = true)]
  private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

  [DllImport("user32.dll")]
  private static extern short GetAsyncKeyState(int vKey);

  [DllImport("user32.dll")]
  private static extern short VkKeyScanW(char ch);

  [DllImport("user32.dll")]
  private static extern IntPtr GetForegroundWindow();

  [DllImport("user32.dll", SetLastError = true)]
  private static extern IntPtr SetWindowsHookExW(int idHook, HookProc lpfn, IntPtr hMod, uint dwThreadId);

  [DllImport("user32.dll", SetLastError = true)]
  private static extern bool UnhookWindowsHookEx(IntPtr hhk);

  [DllImport("user32.dll")]
  private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);

  [DllImport("user32.dll")]
  private static extern bool GetMessageW(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);

  [DllImport("user32.dll")]
  private static extern bool TranslateMessage(ref MSG lpMsg);

  [DllImport("user32.dll")]
  private static extern IntPtr DispatchMessageW(ref MSG lpMsg);

  [DllImport("user32.dll")]
  private static extern bool PostThreadMessageW(uint idThread, uint Msg, IntPtr wParam, IntPtr lParam);

  [DllImport("kernel32.dll")]
  private static extern uint GetCurrentThreadId();

  private static INPUT MakeKey(ushort vk, ushort scan, uint flags) {
    INPUT inp = new INPUT();
    inp.type = INPUT_KEYBOARD;
    inp.U.ki.wVk = vk;
    inp.U.ki.wScan = scan;
    inp.U.ki.dwFlags = flags;
    inp.U.ki.time = 0;
    inp.U.ki.dwExtraInfo = IntPtr.Zero;
    return inp;
  }

  private static bool SendInputs(INPUT[] inputs) {
    uint sent = SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
    return sent == (uint)inputs.Length;
  }

  private static bool SendVk(ushort vk, bool extended) {
    uint baseFlags = extended ? KEYEVENTF_EXTENDEDKEY : 0u;
    return SendInputs(new INPUT[] {
      MakeKey(vk, 0, baseFlags),
      MakeKey(vk, 0, baseFlags | KEYEVENTF_KEYUP)
    });
  }

  private static bool SendShiftHome() {
    return SendInputs(new INPUT[] {
      MakeKey(VK_LSHIFT, 0, 0),
      MakeKey(VK_HOME, 0, KEYEVENTF_EXTENDEDKEY),
      MakeKey(VK_HOME, 0, KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP),
      MakeKey(VK_LSHIFT, 0, KEYEVENTF_KEYUP)
    });
  }

  private static bool SendUnicodeUnit(ushort unit) {
    return SendInputs(new INPUT[] {
      MakeKey(0, unit, KEYEVENTF_UNICODE),
      MakeKey(0, unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP)
    });
  }

  private static void ReleasePhysicalShift() {
    var rel = new List<INPUT>(2);
    if ((GetAsyncKeyState(VK_LSHIFT) & 0x8000) != 0) rel.Add(MakeKey(VK_LSHIFT, 0, KEYEVENTF_KEYUP));
    if ((GetAsyncKeyState(VK_RSHIFT) & 0x8000) != 0) rel.Add(MakeKey(VK_RSHIFT, 0, KEYEVENTF_KEYUP));
    if (rel.Count > 0) SendInput((uint)rel.Count, rel.ToArray(), Marshal.SizeOf(typeof(INPUT)));
  }

  public static bool IsModifierChordHeld() {
    return (GetAsyncKeyState(VK_CONTROL) & 0x8000) != 0
        || (GetAsyncKeyState(VK_MENU) & 0x8000) != 0
        || (GetAsyncKeyState(VK_LWIN) & 0x8000) != 0
        || (GetAsyncKeyState(VK_RWIN) & 0x8000) != 0;
  }

  public static bool IsAnyModifierHeld() {
    return IsModifierChordHeld() || (GetAsyncKeyState(VK_SHIFT) & 0x8000) != 0;
  }

  public static bool IsEscPressed() {
    return (GetAsyncKeyState(VK_ESCAPE) & 0x8000) != 0;
  }

  public static long GetForegroundHwnd() {
    return GetForegroundWindow().ToInt64();
  }

  private static char ClosingBracket(char open) {
    switch (open) {
      case '(': return ')';
      case '[': return ']';
      case '{': return '}';
      default: return open;
    }
  }

  private static bool SendChar(char ch) {
    if (ch == '\t') {
      ReleasePhysicalShift();
      return SendVk(VK_TAB, false);
    }
    if (ch == '(' || ch == ')' || ch == '[' || ch == ']' || ch == '{' || ch == '}' || ch == '"' || ch == '\'') {
      if ((GetAsyncKeyState(VK_SHIFT) & 0x8000) == 0) {
        short mapped = VkKeyScanW(ch);
        if (mapped != -1) {
          ushort vk = (ushort)(mapped & 0xff);
          int shiftState = (mapped >> 8) & 0xff;
          if ((shiftState & 0x06) == 0 && vk != 0) {
            if ((shiftState & 0x01) != 0) {
              return SendInputs(new INPUT[] {
                MakeKey(VK_LSHIFT, 0, 0),
                MakeKey(vk, 0, 0),
                MakeKey(vk, 0, KEYEVENTF_KEYUP),
                MakeKey(VK_LSHIFT, 0, KEYEVENTF_KEYUP)
              });
            }
            return SendVk(vk, false);
          }
        }
      }
    }
    return SendUnicodeUnit((ushort)ch);
  }

  public static bool ExecuteStep(string kind, string data, bool trimAutoIndent) {
    if (kind == "tab") {
      ReleasePhysicalShift();
      return SendVk(VK_TAB, false);
    }
    if (kind == "char") {
      if (string.IsNullOrEmpty(data)) return true;
      if (data.Length == 1) return SendChar(data[0]);
      foreach (char c in data) {
        if (!SendUnicodeUnit((ushort)c)) return false;
      }
      return true;
    }
    if (kind == "block_open") {
      if (string.IsNullOrEmpty(data)) return true;
      char open = data[0];
      char close = ClosingBracket(open);
      if (!SendChar(open)) return false;
      if (!SendChar(close)) return false;
      ReleasePhysicalShift();
      return SendVk(VK_BACK, false);
    }
    if (kind == "newline") {
      ReleasePhysicalShift();
      if (!SendVk(VK_RETURN, false)) return false;
      if (trimAutoIndent && !IsModifierChordHeld()) {
        Thread.Sleep(12);
        if (!SendShiftHome()) return false;
        Thread.Sleep(5);
        if (!SendVk(VK_SPACE, false)) return false;
        Thread.Sleep(4);
        if (!SendVk(VK_BACK, false)) return false;
        Thread.Sleep(5);
      }
      if (!string.IsNullOrEmpty(data)) {
        foreach (char c in data) {
          if (c == '\t') {
            ReleasePhysicalShift();
            if (!SendVk(VK_TAB, false)) return false;
          } else {
            if (!SendUnicodeUnit((ushort)c)) return false;
          }
        }
      }
      return true;
    }
    return false;
  }

  // --- Tap-to-Type global WH_KEYBOARD_LL hook ---
  private static readonly object TapLock = new object();
  private static volatile bool TapActive = false;
  private static volatile bool TapCancelled = false;
  private static uint TapHookTid = 0;
  private static readonly ulong[] SwallowedVks = new ulong[4];
  private static AutoResetEvent TapSignal = new AutoResetEvent(false);
  private static HookProc HookDelegate;
  private static Thread HookThread;
  private static Thread WorkerThread;

  private static void MarkSwallowed(uint vk, bool on) {
    if (vk >= 256) return;
    int idx = (int)(vk / 64);
    ulong bit = 1UL << (int)(vk % 64);
    lock (SwallowedVks) {
      if (on) SwallowedVks[idx] |= bit;
      else SwallowedVks[idx] &= ~bit;
    }
  }

  private static bool TakeSwallowed(uint vk) {
    if (vk >= 256) return false;
    int idx = (int)(vk / 64);
    ulong bit = 1UL << (int)(vk % 64);
    lock (SwallowedVks) {
      bool was = (SwallowedVks[idx] & bit) != 0;
      SwallowedVks[idx] &= ~bit;
      return was;
    }
  }

  private static bool IsTapPrintableVk(uint vk) {
    return vk == 0x20
        || (vk >= 0x30 && vk <= 0x39)
        || (vk >= 0x41 && vk <= 0x5A)
        || (vk >= 0x60 && vk <= 0x6F)
        || (vk >= 0xBA && vk <= 0xDF);
  }

  private static IntPtr LowLevelKeyboardProc(int nCode, IntPtr wParam, IntPtr lParam) {
    if (nCode >= 0 && TapActive) {
      KBDLLHOOKSTRUCT info = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(KBDLLHOOKSTRUCT));
      bool injected = (info.flags & LLKHF_INJECTED) != 0;
      if (!injected) {
        uint msg = (uint)wParam.ToInt64();
        uint vk = info.vkCode;
        if (msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN) {
          if (vk == VK_ESCAPE) {
            TapCancelled = true;
            TapActive = false;
            TapSignal.Set();
            uint tid = TapHookTid;
            if (tid != 0) PostThreadMessageW(tid, WM_QUIT, IntPtr.Zero, IntPtr.Zero);
          } else if (!IsModifierChordHeld() && IsTapPrintableVk(vk)) {
            MarkSwallowed(vk, true);
            TapSignal.Set();
            return (IntPtr)1;
          }
        } else if ((msg == WM_KEYUP || msg == WM_SYSKEYUP) && TakeSwallowed(vk)) {
          return (IntPtr)1;
        }
      }
    }
    return CallNextHookEx(IntPtr.Zero, nCode, wParam, lParam);
  }

  public static void StopTap() {
    TapCancelled = true;
    TapActive = false;
    uint tid = TapHookTid;
    if (tid != 0) PostThreadMessageW(tid, WM_QUIT, IntPtr.Zero, IntPtr.Zero);
    try { TapSignal.Set(); } catch {}
    Thread wt = WorkerThread;
    if (wt != null && wt.IsAlive && Thread.CurrentThread != wt) {
      wt.Join(1000);
    }
    Thread ht = HookThread;
    if (ht != null && ht.IsAlive && Thread.CurrentThread != ht) {
      ht.Join(1000);
    }
  }

  public static void StartTap(string[] kinds, string[] datas, bool trimAutoIndent, Action<string, int, int, bool, string> onEvent) {
    lock (TapLock) {
      StopTap();
      TapCancelled = false;
      TapActive = false;
      lock (SwallowedVks) { Array.Clear(SwallowedVks, 0, SwallowedVks.Length); }
      TapSignal.Reset();

      var ready = new ManualResetEventSlim(false);
      string hookError = null;
      HookDelegate = new HookProc(LowLevelKeyboardProc);

      HookThread = new Thread(() => {
        TapHookTid = GetCurrentThreadId();
        IntPtr hhk = SetWindowsHookExW(WH_KEYBOARD_LL, HookDelegate, IntPtr.Zero, 0);
        if (hhk == IntPtr.Zero) {
          hookError = "Failed installing WH_KEYBOARD_LL hook (err=" + Marshal.GetLastWin32Error() + ")";
          ready.Set();
          return;
        }
        TapActive = true;
        ready.Set();
        try {
          MSG msg;
          while (GetMessageW(out msg, IntPtr.Zero, 0, 0)) {
            TranslateMessage(ref msg);
            DispatchMessageW(ref msg);
          }
        } finally {
          TapActive = false;
          TapHookTid = 0;
          UnhookWindowsHookEx(hhk);
        }
      });
      HookThread.IsBackground = true;
      HookThread.Start();
      ready.Wait(3000);

      if (hookError != null) {
        onEvent("cancelled", 0, kinds.Length, false, hookError);
        return;
      }

      WorkerThread = new Thread(() => {
        int total = kinds.Length;
        int cursor = 0;
        onEvent("tap", 0, total, false, "");
        try {
          while (cursor < total) {
            if (TapCancelled || !TapActive) {
              onEvent("cancelled", cursor, total, false, "Tap-to-Type stopped");
              return;
            }
            if (TapSignal.WaitOne(80)) {
              if (TapCancelled || !TapActive) {
                onEvent("cancelled", cursor, total, false, "Tap-to-Type stopped");
                return;
              }
              while (IsModifierChordHeld() && !TapCancelled && TapActive) {
                Thread.Sleep(10);
              }
              if (TapCancelled || !TapActive) {
                onEvent("cancelled", cursor, total, false, "Tap-to-Type stopped");
                return;
              }
              if (!ExecuteStep(kinds[cursor], datas[cursor], trimAutoIndent)) {
                onEvent("cancelled", cursor, total, true, "SendInput blocked (UIPI)");
                return;
              }
              cursor++;
              onEvent(cursor < total ? "tap" : "done", cursor, total, false, "");
            }
          }
        } finally {
          TapActive = false;
          uint tid = TapHookTid;
          if (tid != 0) PostThreadMessageW(tid, WM_QUIT, IntPtr.Zero, IntPtr.Zero);
        }
      });
      WorkerThread.IsBackground = true;
      WorkerThread.Start();
    }
  }
}
'@

Add-Type -TypeDefinition $csharp -Language CSharp

$stdoutLock = New-Object System.Object
function Write-JsonLine($obj) {
  $json = $obj | ConvertTo-Json -Compress
  [System.Threading.Monitor]::Enter($stdoutLock)
  try {
    [Console]::Out.WriteLine($json)
    [Console]::Out.Flush()
  } finally {
    [System.Threading.Monitor]::Exit($stdoutLock)
  }
}

$tapCallback = [System.Action[string, int, int, bool, string]]{
  param($state, $typed, $total, $uipi, $err)
  Write-JsonLine @{
    event = 'tap'
    state = $state
    typedChars = $typed
    totalChars = $total
    usedClipboardFallback = $uipi
    error = $err
  }
}

Write-JsonLine @{ ready = $true; fgHwnd = [NativeTyper]::GetForegroundHwnd() }

try {
  while ($null -ne ($line = [Console]::In.ReadLine())) {
    $trimmed = $line.Trim()
    if (-not $trimmed) { continue }
    if ($trimmed -eq 'quit') { break }

    $req = $null
    try {
      $req = $trimmed | ConvertFrom-Json
    } catch {
      Write-JsonLine @{ id = ''; ok = $false; error = 'Invalid JSON' }
      continue
    }

    $cmd = [string]$req.cmd
    $reqId = if ($null -ne $req.id) { [string]$req.id } else { '' }

    if ($cmd -eq 'quit') {
      [NativeTyper]::StopTap()
      break
    } elseif ($cmd -eq 'ping') {
      Write-JsonLine @{ id = $reqId; ok = $true }
    } elseif ($cmd -eq 'state') {
      Write-JsonLine @{
        id = $reqId
        ok = $true
        modifierHeld = [NativeTyper]::IsAnyModifierHeld()
        escPressed = [NativeTyper]::IsEscPressed()
        fgHwnd = [NativeTyper]::GetForegroundHwnd()
      }
    } elseif ($cmd -eq 'step') {
      $expectedHwnd = if ($null -ne $req.expectedHwnd) { [long]$req.expectedHwnd } else { 0L }
      $currentHwnd = [NativeTyper]::GetForegroundHwnd()
      if ($expectedHwnd -ne 0L -and $currentHwnd -ne $expectedHwnd) {
        Write-JsonLine @{ id = $reqId; ok = $false; focusLost = $true; error = 'Foreground window changed' }
        continue
      }
      if ([NativeTyper]::IsEscPressed()) {
        Write-JsonLine @{ id = $reqId; ok = $false; escPressed = $true; error = 'Escape pressed' }
        continue
      }
      $kind = [string]$req.kind
      $data = if ($null -ne $req.data) { [string]$req.data } else { '' }
      $trimIndent = if ($null -ne $req.trimAutoIndent) { [bool]$req.trimAutoIndent } else { $true }
      $ok = [NativeTyper]::ExecuteStep($kind, $data, $trimIndent)
      if ($ok) {
        Write-JsonLine @{ id = $reqId; ok = $true }
      } else {
        Write-JsonLine @{ id = $reqId; ok = $false; uipiBlocked = $true; error = 'SendInput failed (UIPI or blocked target)' }
      }
    } elseif ($cmd -eq 'start_tap') {
      $steps = @($req.steps)
      $kinds = New-Object string[] $steps.Count
      $datas = New-Object string[] $steps.Count
      for ($i = 0; $i -lt $steps.Count; $i++) {
        $kinds[$i] = [string]$steps[$i].kind
        $datas[$i] = if ($null -ne $steps[$i].data) { [string]$steps[$i].data } else { '' }
      }
      $trimIndent = if ($null -ne $req.trimAutoIndent) { [bool]$req.trimAutoIndent } else { $true }
      [NativeTyper]::StartTap($kinds, $datas, $trimIndent, $tapCallback)
      Write-JsonLine @{ id = $reqId; ok = $true }
    } elseif ($cmd -eq 'stop_tap') {
      [NativeTyper]::StopTap()
      Write-JsonLine @{ id = $reqId; ok = $true }
    } else {
      Write-JsonLine @{ id = $reqId; ok = $false; error = ('Unknown cmd: ' + $cmd) }
    }
  }
} finally {
  [NativeTyper]::StopTap()
}
`.trim();
}
