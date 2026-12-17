import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  AudioLines,
  CheckCircle2,
  ChevronLeft,
  CircleStop,
  Clock3,
  ListChecks,
  Loader2,
  Mic,
  MicOff,
  Pause,
  Play,
  ShieldCheck,
  Sparkles,
  Users,
  Volume2,
} from 'lucide-react';
import type {
  AppSettings,
  AudioDevice,
  Recording,
  TodoItem,
  TranscriptSegment,
  WhisperSegment,
} from '../types';
import { desktop, isDesktop, onTranscribeProgress } from '../lib/ipc';
import { createSpeechRecognition, RecorderEngine } from '../lib/audio';
import { buildMindMap, generateSummary, generateTodos } from '../lib/nlp';
import { formatTime, uid, whisperLanguage } from '../lib/utils';

interface RecorderProps {
  settings: AppSettings;
  onFinish: (record: Recording) => void;
  onCancel: () => void;
  onUpdateSettings: (settings: AppSettings) => void;
  /** 有未保存的听记（启动/录音/暂停/收尾）时通知宿主阻止无确认离开。 */
  onActiveChange?: (active: boolean) => void;
  showToast: (message: string) => void;
  /** 跳转设置页（本地模型管理入口） */
  onOpenSettings?: () => void;
}

type Phase = 'idle' | 'starting' | 'recording' | 'paused' | 'finishing';

const SPEAKERS = ['说话人 1', '说话人 2', '说话人 3'];

/** 无麦克风权限时的演示语句池：保证工作台完整可体验 */
const DEMO_LINES = [
  '大家好，今天主要讨论下个版本的上线节奏和几个关键问题。',
  '目前实时转写的准确率已经达到预期，用户反馈也比较积极。',
  '我们需要在本周内完成系统声音录制的兼容性测试。',
  '会议纪要和待办全部自动生成，不需要大家再花时间整理。',
  '知识库检索要支持问一句找回说过的原话，并且返回时间戳。',
  '用户特别关心隐私问题，录音和转写必须留在本机处理。',
  '我建议说完一段就总结一段，这样不用等散会就能看到结论。',
  '下周三之前要把检索功能提测，麻烦大家确认一下排期。',
  '长会议的内存占用是个风险，需要每五分钟切片保存一次。',
  '这次灰度先开放百分之十的用户，观察两天再决定是否全量。',
  '待办要明确责任人和截止时间，避免会后没人跟进。',
  '思维导图可以帮我们快速梳理议题，后续考虑支持导出。',
  '自定义模型的接口地址和密钥放在设置里，用户自己配置。',
  '感谢大家，散会后纪要和待办会自动发到群里。',
];

/** 核心听记工作台：录音控制、实时转写、波形、分段小结与说话人标记 */
export default function Recorder({
  settings,
  onFinish,
  onCancel,
  onUpdateSettings,
  onActiveChange,
  showToast,
  onOpenSettings,
}: RecorderProps) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [elapsed, setElapsed] = useState(0);
  const [segments, setSegments] = useState<TranscriptSegment[]>([]);
  const [summary, setSummary] = useState<string[]>([]);
  const [todos, setTodos] = useState<TodoItem[]>([]);
  const [level, setLevel] = useState(0);
  const [speaker, setSpeaker] = useState(SPEAKERS[0]);
  const [interim, setInterim] = useState('');
  /** 录音是否真正捕获到了系统声音（运行时状态）；用户偏好保存在 settings.desktop.audioSource。 */
  const [systemAudioActive, setSystemAudioActive] = useState(false);
  const [audioDevices, setAudioDevices] = useState<AudioDevice[]>([]);
  const [audioNotice, setAudioNotice] = useState('');
  const [nativeCapture, setNativeCapture] = useState(false);
  /** 当前文本来源标记，让用户看清是本地终稿还是浏览器预览 */
  const [sourceLabel, setSourceLabel] = useState('等待开始');
  const [whisperBusy, setWhisperBusy] = useState(false);
  /** 长音频分段进度（<60 s 不分片，不会有事件） */
  const [transcribeProgress, setTranscribeProgress] = useState<{ chunk: number; total: number; percent: number } | null>(null);
  /** F16：渲染用状态，避免直接读 ref 导致文案过期 */
  const [micReady, setMicReady] = useState(false);

  const engineRef = useRef<RecorderEngine | null>(null);
  const nativeCaptureRef = useRef(false);
  const recognitionRef = useRef<SpeechRecognition | null>(null);
  const phaseRef = useRef<Phase>('idle');
  const elapsedRef = useRef(0);
  const segmentsRef = useRef<TranscriptSegment[]>([]);
  const speakerRef = useRef(SPEAKERS[0]);
  const tickRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const demoIntervalRef = useRef<number | null>(null);
  const levelTimerRef = useRef<number | null>(null);
  const demoIndexRef = useRef(0);
  /** F2：用「文本+秒数」而非结果下标判重，Web Speech 结果数组会被裁剪复用 */
  const handledResultsRef = useRef<Set<string>>(new Set());
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);
  /** 是否拿到真实麦克风：与「是否显示演示预览」解耦，决定要不要调用本地转写 */
  const micReadyRef = useRef(false);
  /** F1：Web Speech 自动重启定时器句柄 */
  const restartTimerRef = useRef<number | null>(null);
  /** L2：致命识别错误后抑制 onend 重启链，避免演示语句与真实预览混写 */
  const recognitionFailedRef = useRef(false);
  /** 开始流程的会话代次：取消/离开后让仍在 await 的旧启动流程自行回收，不污染下一次录音。 */
  const sessionRef = useRef(0);
  const systemAudioEnabled = settings.desktop?.audioSource === 'system+mic';

  /** 切换阶段时同步 ref，供异步回调读取最新状态 */
  const setPhaseSafe = (next: Phase) => {
    phaseRef.current = next;
    setPhase(next);
    onActiveChange?.(next !== 'idle');
  };

  /** 桌面端探测系统声音监听源；无源时明确降级，不虚构全平台能力 */
  useEffect(() => {
    if (!isDesktop()) return;
    void desktop.listAudioDevices(showToast).then((devices) => {
      setAudioDevices(devices ?? []);
      const monitors = (devices ?? []).filter((device) => device.isMonitor);
      if (monitors.length === 0) {
        setAudioNotice('未检测到 PulseAudio/PipeWire 系统声音监听源，系统声音采集不可用，仅支持麦克风。');
      } else {
        setAudioNotice(`已检测到 ${monitors.length} 个系统声音监听源，可开启「同时录制系统声音」。`);
      }
    });
  }, [showToast]);

  /** 订阅长音频分段进度；组件卸载时正确取消监听 */
  useEffect(() => {
    if (!isDesktop()) return;
    let alive = true;
    let unlisten: (() => void) | undefined;
    void onTranscribeProgress((progress) => {
      if (alive) setTranscribeProgress(progress);
    }).then((callback) => {
      if (alive) unlisten = callback;
      else callback();
    });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  /** 停止所有定时器 */
  const clearTimers = () => {
    if (timerRef.current !== null) window.clearInterval(timerRef.current);
    if (demoIntervalRef.current !== null) window.clearInterval(demoIntervalRef.current);
    if (levelTimerRef.current !== null) window.clearInterval(levelTimerRef.current);
    if (restartTimerRef.current !== null) window.clearTimeout(restartTimerRef.current);
    timerRef.current = null;
    demoIntervalRef.current = null;
    levelTimerRef.current = null;
    restartTimerRef.current = null;
  };

  /** 追加一句转写，同时刷新 ref */
  const addSegment = (text: string, from: string, offset: number) => {
    const clean = text.trim();
    if (!clean) return;
    const segment: TranscriptSegment = {
      id: uid('seg'),
      speaker: from,
      text: clean,
      offset,
      time: formatTime(offset),
    };
    segmentsRef.current = [...segmentsRef.current, segment];
    setSegments(segmentsRef.current);
  };

  /** 启动每秒计时器，并按节奏刷新小结与待办 */
  const startTimer = () => {
    if (timerRef.current !== null) return;
    timerRef.current = window.setInterval(() => {
      elapsedRef.current += 1;
      setElapsed(elapsedRef.current);
      tickRef.current += 1;
      if (tickRef.current % 6 === 0 && segmentsRef.current.length >= 2) {
        setSummary(generateSummary(segmentsRef.current));
      }
      if (tickRef.current % 9 === 0 && segmentsRef.current.length >= 2) {
        setTodos(generateTodos(segmentsRef.current));
      }
    }, 1000);
  };

  /** 启动演示模式的句子流与模拟波形 */
  const startDemoMode = () => {
    // 只有确实没有麦克风时才允许注入演示句子；真实麦克风 + Web Speech 不可用时绝不能伪造转写。
    if (micReadyRef.current) return;
    showToast('未检测到麦克风权限，已切换到演示模式，所有功能仍可体验');
    if (levelTimerRef.current === null) {
      levelTimerRef.current = window.setInterval(() => {
        if (phaseRef.current === 'recording') setLevel(0.15 + Math.random() * 0.65);
        else setLevel(0);
      }, 180);
    }
    if (demoIntervalRef.current === null) {
      demoIntervalRef.current = window.setInterval(() => {
        if (phaseRef.current !== 'recording') return;
        const line = DEMO_LINES[demoIndexRef.current % DEMO_LINES.length];
        demoIndexRef.current += 1;
        addSegment(line, speakerRef.current, elapsedRef.current);
        if (demoIndexRef.current % 2 === 0) {
          const index = SPEAKERS.indexOf(speakerRef.current);
          speakerRef.current = SPEAKERS[(index + 1) % SPEAKERS.length];
          setSpeaker(speakerRef.current);
        }
      }, 3400);
    }
  };

  /** 开始听记 */
  const handleStart = async () => {
    if (phaseRef.current !== 'idle') return;
    const session = (sessionRef.current += 1);
    setPhaseSafe('starting');
    elapsedRef.current = 0;
    segmentsRef.current = [];
    handledResultsRef.current = new Set();
    demoIndexRef.current = 0;
    tickRef.current = 0;
    recognitionFailedRef.current = false;
    setElapsed(0);
    setSegments([]);
    setSummary([]);
    setTodos([]);
    setInterim('');
    setSystemAudioActive(false);
    setSourceLabel('正在连接麦克风…');
    micReadyRef.current = false;
    setMicReady(false);

    const wantsSystemAudio = systemAudioEnabled;
    let nativeStarted = false;
    const engine = new RecorderEngine();
    engineRef.current = engine;

    // 桌面端：优先使用原生 monitor 源采集系统声音；失败一律明确降级为仅麦克风
    if (isDesktop() && wantsSystemAudio) {
      const monitor = audioDevices.find((device) => device.isMonitor) ?? null;
      if (!monitor) {
        showToast('系统声音不可用（未检测到监听源），已降级为仅麦克风');
      } else {
        const started = await desktop.startSystemAudioCapture(monitor.id, showToast);
        if (session !== sessionRef.current) {
          // 等待期间用户已取消/离开：把刚启动的子进程回收掉。
          if (started) void desktop.stopSystemAudioCapture();
          return;
        }
        if (!started) {
          showToast('系统声音采集启动失败，已降级为仅麦克风');
        } else {
          nativeStarted = true;
          nativeCaptureRef.current = true;
          setNativeCapture(true);
          showToast(`系统声音已开始采集：${monitor.name}`);
        }
      }
    }

    // 浏览器端继续走 getDisplayMedia 混流；桌面端系统声音由 Rust 单独写入 WAV，结束后再合并转写结果。
    const result = await engine.start((value) => setLevel(value), isDesktop() ? false : wantsSystemAudio);
    if (session !== sessionRef.current) {
      // 启动过程中被取消：阻止麦克风/采集进程泄漏，也不再进入录音状态。
      engine.cleanup();
      if (nativeStarted) {
        nativeCaptureRef.current = false;
        setNativeCapture(false);
        void desktop.stopSystemAudioCapture();
      }
      return;
    }
    micReadyRef.current = result.microphone;
    setMicReady(result.microphone);
    setSystemAudioActive(result.systemAudio);

    if (!result.microphone) {
      // 无麦克风：演示模式，不启动 Web Speech，避免演示句与真实预览混写。
      if (nativeStarted) {
        nativeCaptureRef.current = false;
        setNativeCapture(false);
        void desktop.stopSystemAudioCapture();
      }
      startDemoMode();
      setSourceLabel('演示预览（结束后本地转写）');
      setPhaseSafe('recording');
      startTimer();
      return;
    }

    const previewEnabled = settings.transcription?.realtimePreview ?? true;
    if (previewEnabled) {
      setSourceLabel('浏览器预览（可能联网）');
      const recognition = createSpeechRecognition();
      const markPreviewUnavailable = (label: string) => {
        if (session !== sessionRef.current) return;
        recognitionFailedRef.current = true;
        recognitionRef.current = null;
        setInterim('');
        setSourceLabel(label);
      };
      if (recognition) {
        recognition.continuous = true;
        recognition.interimResults = true;
        recognition.lang = settings.language;
        recognition.maxAlternatives = 1;
        recognition.onresult = (event) => {
          let interimText = '';
          for (let i = 0; i < event.results.length; i += 1) {
            const resultItem = event.results[i];
            const text = resultItem[0]?.transcript ?? '';
            if (resultItem.isFinal) {
              // F2：下标判重不可靠；F3：真实录音不随机切换说话人（那是虚构的说话人分离）。
              const key = `${text}|${Math.round(elapsedRef.current)}`;
              if (handledResultsRef.current.has(key)) continue;
              handledResultsRef.current.add(key);
              addSegment(text, speakerRef.current, elapsedRef.current);
            } else {
              interimText += text;
            }
          }
          setInterim(interimText);
        };
        recognition.onerror = (event) => {
          if (event.error === 'no-speech' || event.error === 'aborted') return;
          // L2：致命错误后清掉重启链并释放引用；有真实麦克风时绝不注入演示句冒充预览。
          if (restartTimerRef.current !== null) {
            window.clearTimeout(restartTimerRef.current);
            restartTimerRef.current = null;
          }
          markPreviewUnavailable('实时预览不可用（可能联网服务受限）· 结束后使用本地转写终稿');
        };
        recognition.onend = () => {
          setInterim('');
          if (
            phaseRef.current === 'recording'
            && session === sessionRef.current
            && !recognitionFailedRef.current
          ) {
            if (restartTimerRef.current !== null) window.clearTimeout(restartTimerRef.current);
            restartTimerRef.current = window.setTimeout(() => {
              restartTimerRef.current = null;
              if (phaseRef.current !== 'recording' || session !== sessionRef.current) return;
              try {
                recognition.start();
              } catch {
                markPreviewUnavailable('实时预览不可用 · 结束后使用本地转写终稿');
              }
            }, 400);
          }
        };
        recognitionRef.current = recognition;
        try {
          recognition.start();
        } catch {
          markPreviewUnavailable('实时预览不可用 · 结束后使用本地转写终稿');
        }
      } else {
        markPreviewUnavailable('实时预览不可用 · 结束后使用本地转写终稿');
      }
    } else {
      setSourceLabel('等待本地转写终稿');
    }
    setPhaseSafe('recording');
    startTimer();
  };

  /** 暂停 */
  const handlePause = () => {
    if (phaseRef.current !== 'recording') return;
    setPhaseSafe('paused');
    setLevel(0);
    engineRef.current?.pause();
    try {
      recognitionRef.current?.stop();
    } catch {
      // 识别可能已经结束
    }
    // 原生系统声音采集是独立子进程，必须一起暂停，否则暂停期间仍会写入导致与计时/麦克风错位。
    if (nativeCaptureRef.current) void desktop.pauseSystemAudioCapture(showToast);
    clearTimers();
  };

  /** 继续 */
  const handleResume = () => {
    if (phaseRef.current !== 'paused') return;
    setPhaseSafe('recording');
    engineRef.current?.resume();
    startTimer();
    if (!micReadyRef.current) startDemoMode();
    if (nativeCaptureRef.current) void desktop.resumeSystemAudioCapture(showToast);
    try {
      recognitionRef.current?.start();
    } catch {
      // 识别实例仍在运行时忽略重复 start
    }
  };

  /** 结束并生成记录 */
  const handleStop = async () => {
    if (phaseRef.current !== 'recording' && phaseRef.current !== 'paused') return;
    const session = sessionRef.current;
    setPhaseSafe('finishing');
    clearTimers();
    setLevel(0);
    try {
      recognitionRef.current?.stop();
    } catch {
      // 识别可能已经结束
    }
    const engine = engineRef.current;
    await engine?.stop();
    // 本次录音没有回放入口，立即释放 Blob URL，避免 URL 注册表长期持有每场录音的音频。
    engine?.releaseAudioUrl();

    let systemWavPath: string | null = null;
    if (nativeCaptureRef.current) {
      systemWavPath = await desktop.stopSystemAudioCapture(showToast);
      nativeCaptureRef.current = false;
      setNativeCapture(false);
      if (systemWavPath) showToast('系统声音采集完成，正在并入本地转写…');
    }

    // 本地 whisper 终稿：有真实 PCM 且模型就绪时整段转写，覆盖浏览器/演示预览。
    // 演示模式或无真实音频时绝不调用本地模型，避免「假离线转写」误导。
    let finalSegments = segmentsRef.current;
    let finalSource = sourceLabel;
    const wavBytes = engine?.getWavBytes() ?? null;
    const whisperLang = whisperLanguage(settings.language);
    const simplified = settings.transcription?.outputSimplified ?? true;

    if (isDesktop() && micReadyRef.current && wavBytes && wavBytes.length > 44) {
      const status = await desktop.whisperStatus();
      if (status?.state === 'ready' || status?.state === 'busy') {
        setWhisperBusy(true);
        setTranscribeProgress(null);
        showToast(systemWavPath
          ? '本地转写中（麦克风 + 系统声音），完成后覆盖为终稿…'
          : status.state === 'busy'
            ? '上一轮本地转写仍在进行，本次已排队，请稍候…'
            : '本地转写中（约 5–30 秒），完成后覆盖为终稿…');
        const microphoneResult = await desktop.whisperTranscribeWav(
          wavBytes,
          whisperLang,
          showToast,
          false, // R5：默认不落盘原始 WAV，避免长期运行磁盘无限增长
          simplified,
        );
        // 桌面端系统声音由 Rust 单独录成 WAV；此前只落盘不转写，导致系统声音永远进不了纪要。
        const systemResult = systemWavPath
          ? await desktop.whisperTranscribeFile(systemWavPath, whisperLang, showToast, simplified, true)
          : null;
        if (systemWavPath && !systemResult) {
          showToast(`系统声音转写失败，已保留 WAV：${systemWavPath}`);
        }
        setWhisperBusy(false);
        setTranscribeProgress(null);
        const toSegments = (segments: WhisperSegment[] | undefined, speaker: string): TranscriptSegment[] =>
          (segments ?? [])
            .map((segment) => ({
              id: uid('seg'),
              speaker,
              text: segment.text.trim(),
              offset: segment.startMs / 1000,
              time: formatTime(segment.startMs / 1000),
            }))
            .filter((segment) => segment.text.length > 0);
        const microphoneSegments = toSegments(microphoneResult?.segments, speakerRef.current);
        const systemSegments = toSegments(systemResult?.segments, '系统声音');
        if (microphoneSegments.length > 0 || systemSegments.length > 0) {
          finalSegments = [...microphoneSegments, ...systemSegments].sort((a, b) => a.offset - b.offset);
          const modelName = microphoneResult?.model ?? systemResult?.model ?? 'whisper';
          finalSource = `本地模型（${modelName}${systemSegments.length > 0 ? ' + 系统声音' : ''}）`;
          segmentsRef.current = finalSegments;
          setSegments(finalSegments);
          showToast(
            `本地转写完成：${finalSegments.length} 段 · ${modelName}`
            + `${systemSegments.length > 0 ? '（含系统声音）' : ''}`
            + `${microphoneResult?.segmented ? ` · ${microphoneResult.chunkCount} 块` : ''}`,
          );
        } else {
          showToast('本地转写未执行成功：已保留现有转写文本，可到设置页检查模型状态');
        }
      } else {
        showToast(systemWavPath
          ? `本地转写未执行：模型未加载。系统声音 WAV 已保存在 ${systemWavPath}，可在设置页加载模型后手动试转写。`
          : '本地转写未执行：模型未加载，已保留现有转写文本。可在设置页下载并加载模型。');
      }
    } else if (isDesktop() && micReadyRef.current && !wavBytes) {
      showToast('未获取到麦克风 PCM，本地转写未执行：已保留现有转写文本');
    }

    // 收尾期间若用户确认离开/组件已卸载，不再把异步结果写回应用状态。
    if (session !== sessionRef.current) return;
    setSourceLabel(finalSource);
    const finalSummary = finalSegments.length > 0 ? generateSummary(finalSegments) : ['本次听记未捕获到有效语音内容。'];
    const finalTodos = generateTodos(finalSegments);
    const firstLine = finalSegments[0]?.text ?? '未命名听记';
    const title = finalSegments.length > 0
      ? `${firstLine.slice(0, 16)}${firstLine.length > 16 ? '…' : ''}`
      : `听记 · ${new Date().toLocaleDateString('zh-CN')}`;

    const record: Recording = {
      id: uid('record'),
      title,
      createdAt: new Date().toISOString(),
      duration: elapsedRef.current,
      source: micReadyRef.current ? 'live' : 'demo',
      segments: finalSegments,
      summary: finalSummary,
      todos: finalTodos,
      mindmap: buildMindMap(title, finalSegments, finalSummary, finalTodos),
      tags: ['本机听记', finalSource],
    };
    onActiveChange?.(false);
    onFinish(record);
  };

  /** 放弃本次听记并回到工作台 */
  const handleCancel = async () => {
    // 收尾阶段已经在转写/生成纪要，不允许中途取消导致异步 onFinish 在卸载后仍写入记录。
    if (phaseRef.current === 'finishing') return;
    if (phaseRef.current === 'recording' || phaseRef.current === 'paused') {
      if (!window.confirm('放弃本次听记？当前内容不会被保存。')) return;
    }
    sessionRef.current += 1;
    setPhaseSafe('idle');
    clearTimers();
    if (nativeCaptureRef.current) {
      nativeCaptureRef.current = false;
      setNativeCapture(false);
      void desktop.stopSystemAudioCapture(showToast);
    }
    try {
      recognitionRef.current?.abort();
    } catch {
      // 忽略
    }
    recognitionRef.current = null;
    // F4：先等 stop() 完成再卸载组件，否则 cleanup() 会清空 chunks 导致回放丢失。
    const engine = engineRef.current;
    engineRef.current = null;
    await engine?.stop();
    engine?.releaseAudioUrl();
    onActiveChange?.(false);
    onCancel();
  };

  /** 组件卸载时释放所有资源 */
  useEffect(() => {
    return () => {
      sessionRef.current += 1;
      clearTimers();
      try {
        recognitionRef.current?.abort();
      } catch {
        // 忽略
      }
      engineRef.current?.releaseAudioUrl();
      engineRef.current?.cleanup();
      if (nativeCaptureRef.current) {
        void desktop.stopSystemAudioCapture();
        nativeCaptureRef.current = false;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 有未保存录音时阻止应用内无确认跳转与浏览器直接关闭。 */
  useEffect(() => {
    if (phase === 'idle') return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [phase]);

  useEffect(() => () => onActiveChange?.(false), [onActiveChange]);

  /** 转写列表自动滚动到底部 */
  useEffect(() => {
    const container = transcriptEndRef.current?.parentElement;
    if (container) container.scrollTop = container.scrollHeight;
  }, [segments, interim]);

  const isRecording = phase === 'recording';
  const bars = Array.from({ length: 56 }, (_, index) => {
    const wobble = 0.45 + 0.55 * Math.abs(Math.sin(index * 0.65 + level * 8));
    const height = isRecording ? Math.min(1, 0.12 + level * wobble * 1.5) : 0.08 + wobble * 0.08;
    return Math.max(0.06, height);
  });

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
      <div className="space-y-6">
        {/* 录音控制卡片 */}
        <section className="card overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-6 py-4 dark:border-slate-800">
            <div className="flex items-center gap-3">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-rose-50 text-rose-500 dark:bg-rose-900/20">
                <AudioLines size={19} />
              </span>
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">实时听记</h2>
                <p className="mt-0.5 text-xs text-slate-400">实时预览 · 结束后本地模型转写终稿</p>
              </div>
            </div>
            <span className={`chip ${isRecording ? '!bg-rose-50 !text-rose-600 dark:!bg-rose-900/20' : ''}`}>
              <span className={`h-1.5 w-1.5 rounded-full ${isRecording ? 'animate-pulse bg-rose-500' : 'bg-slate-400'}`} />
              {phase === 'recording'
                ? '正在听记'
                : phase === 'paused'
                  ? '已暂停'
                  : phase === 'starting'
                    ? '正在连接…'
                    : phase === 'finishing'
                      ? (whisperBusy ? '本地转写中…' : '正在生成…')
                      : '准备就绪'}
            </span>
          </div>

          <div className="px-6 py-7">
            {/* 波形与计时 */}
            <div className="flex flex-col items-center">
              <div className="flex h-28 w-full items-center justify-center gap-[3px] overflow-hidden">
                {bars.map((height, index) => (
                  <div
                    key={index}
                    className={`w-1.5 rounded-full transition-[height] duration-150 ease-out ${
                      isRecording
                        ? 'bg-gradient-to-t from-brand-500 to-cyan-400'
                        : 'bg-slate-200 dark:bg-slate-700'
                    }`}
                    style={{ height: `${Math.round(height * 100)}%` }}
                  />
                ))}
              </div>
              <div className="mt-3 font-mono text-4xl font-semibold tabular-nums tracking-wider text-slate-900 dark:text-white">
                {formatTime(elapsed)}
              </div>
              <p className="mt-1 text-xs text-slate-400">
                {phase === 'idle'
                  ? '点击开始，首次使用会请求麦克风权限'
                  : phase === 'starting'
                    ? '正在连接麦克风…'
                    : !micReady
                      ? '演示模式 · 无麦克风也能体验完整流程'
                      : nativeCapture
                        ? '麦克风 + 系统声音（原生采集）已连接 · 结束后合并转写'
                        : systemAudioActive
                          ? '麦克风 + 系统声音已连接 · 转写在本机完成'
                          : '麦克风已连接 · 结束由本地模型转写终稿'}
              </p>
            </div>

            {/* 控制按钮 */}
            <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
              <button
                onClick={handleCancel}
                disabled={phase === 'finishing'}
                className="btn-outline !px-3.5 disabled:opacity-50"
              >
                <ChevronLeft size={16} /> 返回
              </button>
              {phase === 'idle' && (
                <button onClick={handleStart} className="btn-primary !px-6 !py-3 !text-base">
                  <Mic size={18} /> 开始听记
                </button>
              )}
              {isRecording && (
                <>
                  <button onClick={handlePause} className="btn-outline !px-5">
                    <Pause size={17} /> 暂停
                  </button>
                  <button
                    onClick={handleStop}
                    className="btn animate-recording-pulse !bg-rose-600 !px-6 !py-3 !text-base !text-white hover:!bg-rose-700"
                  >
                    <CircleStop size={18} /> 结束并生成纪要
                  </button>
                </>
              )}
              {phase === 'starting' && (
                <span className="flex items-center gap-2 text-sm text-slate-500">
                  <Loader2 size={17} className="animate-spin" /> 正在连接麦克风…
                </span>
              )}
              {phase === 'paused' && (
                <>
                  <button onClick={handleResume} className="btn-primary !px-5">
                    <Play size={17} /> 继续
                  </button>
                  <button onClick={handleStop} className="btn !bg-rose-600 !px-5 !text-white hover:!bg-rose-700">
                    <CircleStop size={17} /> 结束并生成纪要
                  </button>
                </>
              )}
              {phase === 'finishing' && (
                <span className="flex items-center gap-2 text-sm text-slate-500">
                  <Loader2 size={17} className="animate-spin" />
                  {whisperBusy
                    ? transcribeProgress
                      ? `本地转写中 · 第 ${transcribeProgress.chunk}/${transcribeProgress.total} 段`
                      : '本地转写中（约 5–30 秒）…'
                    : '正在生成纪要与待办…'}
                </span>
              )}
            </div>

            {/* 系统声音开关：桌面端走原生 monitor 源，浏览器端走 getDisplayMedia */}
            <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
              <button
                onClick={() => {
                  const next = !systemAudioEnabled;
                  onUpdateSettings({
                    ...settings,
                    desktop: {
                      ...settings.desktop!,
                      audioSource: next ? 'system+mic' : 'microphone',
                    },
                  });
                  if (next && isDesktop() && !audioDevices.some((device) => device.isMonitor)) {
                    showToast('当前无系统声音监听源，开始听记时会自动降级为仅麦克风');
                  }
                }}
                disabled={phase !== 'idle'}
                className={`flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${
                  systemAudioEnabled
                    ? 'border-brand-400 bg-brand-50 text-brand-600 dark:border-brand-700 dark:bg-brand-900/30 dark:text-brand-300'
                    : 'border-slate-200 text-slate-500 hover:border-brand-300 dark:border-slate-700 dark:text-slate-400'
                }`}
              >
                <Volume2 size={14} /> 同时录制系统声音：{systemAudioEnabled ? '已开启' : '未开启'}
              </button>
              <span className="text-[11px] text-slate-400">
                {isDesktop()
                  ? '桌面端使用系统监听源单独录制 WAV，结束后与麦克风一起转写；无监听源时自动降级'
                  : '浏览器端会询问共享屏幕音频权限，取消则自动降级为仅麦克风'}
              </span>
            </div>
            {isDesktop() && audioNotice && (
              <p className="mx-auto mt-2 max-w-xl rounded-lg bg-amber-50 px-3 py-2 text-center text-[11px] leading-relaxed text-amber-700 dark:bg-amber-900/20 dark:text-amber-300">
                {audioNotice}
              </p>
            )}

            {/* 说话人选择 */}
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2 border-t border-slate-100 pt-5 dark:border-slate-800">
              <span className="mr-1 flex items-center gap-1.5 text-xs text-slate-400">
                <Users size={14} /> 当前说话人
              </span>
              {SPEAKERS.map((item) => (
                <button
                  key={item}
                  onClick={() => {
                    speakerRef.current = item;
                    setSpeaker(item);
                  }}
                  className={`rounded-full px-3 py-1.5 text-xs font-medium transition ${
                    speaker === item
                      ? 'bg-brand-600 text-white shadow-md shadow-brand-500/20'
                      : 'bg-slate-100 text-slate-500 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-400'
                  }`}
                >
                  {item}
                </button>
              ))}
              <span className="ml-1 text-[11px] text-slate-400">（可手动修正标记）</span>
            </div>
          </div>
        </section>

        {/* 实时转写 */}
        <section className="card flex h-[420px] flex-col overflow-hidden">
          <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4 dark:border-slate-800">
            <div className="flex items-center gap-2">
              <MicOff size={16} className="text-brand-500" />
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">转写文本</h2>
              <span className="chip">{segments.length} 句</span>
              <span className="chip !bg-brand-50 !text-brand-600 dark:!bg-brand-900/30 dark:!text-brand-300">{sourceLabel}</span>
            </div>
            <span className="hidden text-xs text-slate-400 sm:block">whisper 片段非说话人分离，说话人需手动修正</span>
          </div>
          <div className="flex-1 space-y-1 overflow-y-auto px-4 py-4 sm:px-6">
            {segments.length === 0 && !interim && (
              <div className="flex h-full flex-col items-center justify-center text-center text-slate-400">
                <Mic size={30} className="mb-3 opacity-40" />
                <p className="text-sm">点击「开始听记」，说的话会实时出现在这里</p>
                <p className="mt-1 text-xs">没有麦克风？演示模式也会自动写入示例语句</p>
              </div>
            )}
            {segments.map((segment) => (
              <motion.div
                key={segment.id}
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                className="group flex gap-3 rounded-xl px-2 py-2.5 transition hover:bg-slate-50 dark:hover:bg-slate-800/50"
              >
                <span className="mt-0.5 shrink-0 font-mono text-[11px] text-slate-400">{segment.time}</span>
                <span className="shrink-0 rounded-md bg-brand-50 px-2 py-0.5 text-[11px] font-medium text-brand-600 dark:bg-brand-900/30 dark:text-brand-300">
                  {segment.speaker}
                </span>
                <p className="text-sm leading-relaxed text-slate-700 dark:text-slate-200">{segment.text}</p>
              </motion.div>
            ))}
            {interim && (
              <div className="flex gap-3 rounded-xl bg-brand-50/60 px-2 py-2.5 dark:bg-brand-900/20">
                <span className="shrink-0 font-mono text-[11px] text-brand-400">{formatTime(elapsed)}</span>
                <p className="text-sm italic text-slate-400">{interim}…</p>
              </div>
            )}
            <div ref={transcriptEndRef} />
          </div>
        </section>
      </div>

      {/* 右侧：实时小结与待办 */}
      <aside className="space-y-6">
        <section className="card p-5">
          <div className="flex items-center gap-2">
            <Sparkles size={17} className="text-indigo-500" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">AI 分段小结</h2>
          </div>
          <p className="mt-1 text-xs text-slate-400">说完一段，总结一段 · 本机规则生成</p>
          <div className="mt-4 space-y-3">
            {summary.length === 0 && (
              <p className="rounded-xl bg-slate-50 px-3 py-4 text-xs leading-relaxed text-slate-400 dark:bg-slate-800/50">
                开始听记后，每约 6 秒自动提炼一段要点，这里会实时追加。
              </p>
            )}
            {summary.map((point, index) => (
              <motion.div
                key={`${index}-${point.slice(0, 8)}`}
                initial={{ opacity: 0, x: 8 }}
                animate={{ opacity: 1, x: 0 }}
                className="flex gap-2 rounded-xl bg-indigo-50/70 p-3 text-xs leading-relaxed text-slate-700 dark:bg-indigo-900/20 dark:text-slate-300"
              >
                <span className="font-semibold text-indigo-500">{String(index + 1).padStart(2, '0')}</span>
                <span>{point}</span>
              </motion.div>
            ))}
          </div>
        </section>

        <section className="card p-5">
          <div className="flex items-center gap-2">
            <ListChecks size={17} className="text-emerald-500" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">待办预览</h2>
            <span className="chip ml-auto">{todos.length} 项</span>
          </div>
          <div className="mt-4 space-y-2">
            {todos.length === 0 && (
              <p className="rounded-xl bg-slate-50 px-3 py-4 text-xs text-slate-400 dark:bg-slate-800/50">
                识别到「需要、负责、下周」等行动语句后自动生成待办。
              </p>
            )}
            {todos.map((todo) => (
              <div key={todo.id} className="flex items-start gap-2 text-xs text-slate-600 dark:text-slate-300">
                <CheckCircle2 size={14} className="mt-0.5 shrink-0 text-emerald-500" />
                <span className="leading-relaxed">{todo.text}</span>
              </div>
            ))}
          </div>
        </section>

        <section className="rounded-2xl border border-emerald-200/70 bg-emerald-50/60 p-4 dark:border-emerald-900/40 dark:bg-emerald-900/10">
          <div className="flex items-center gap-2 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
            <ShieldCheck size={15} /> 隐私承诺
          </div>
          <p className="mt-2 text-[11px] leading-relaxed text-emerald-700/70 dark:text-emerald-300/70">
            录音结束后由本机 whisper 模型整段转写出终稿，模型加载后无需联网；自定义模型配置本期仅用于手动「测试连接」，不会把纪要发送到外部。没有统计 SDK。
          </p>
          <p className="mt-2 text-[11px] leading-relaxed text-amber-700/70 dark:text-amber-300/70">
            能力边界：实时预览由 Web Speech 提供，Chrome 下可能联网上传音频（设置页可关闭）；预览不可用时不会伪造文字，仍按真实录音在结束后尝试本地转写；无麦克风时进入演示模式，演示模式不调用本地模型。
          </p>
          <button
            onClick={() => {
              if (onOpenSettings) onOpenSettings();
              else showToast('请在设置页管理本地离线模型');
            }}
            className="mt-2 text-[11px] font-medium text-brand-600 underline underline-offset-2 dark:text-brand-300"
          >
            本地离线模型（下载 / 加载 / 卸载）→
          </button>
        </section>

        <div className="flex items-center gap-2 px-1 text-[11px] text-slate-400">
          <Clock3 size={13} /> 结束后自动生成纪要与待办并存入历史
        </div>
      </aside>
    </div>
  );
}
