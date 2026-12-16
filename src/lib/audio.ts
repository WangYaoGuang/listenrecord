/**
 * 录音引擎：MediaRecorder 采集音频 + AnalyserNode 实时音量分析。
 * 所有音频数据只保留在内存中的 Blob URL，页面关闭即释放。
 */

/** 录音源模式：桌面端系统声音由 Rust 原生采集，浏览器端走 getDisplayMedia 混流 */
export type AudioCaptureMode = 'microphone' | 'system+mic';

export interface RecorderStartResult {
  /** 是否成功拿到麦克风权限 */
  microphone: boolean;
  /** 本次是否真的混入了系统声音（用于诚实展示能力边界） */
  systemAudio: boolean;
  /** 录音 Blob 的本地 URL，可用于回放（仅本次会话） */
  audioUrl: string | null;
}

export class RecorderEngine {
  private stream: MediaStream | null = null;
  private displayStream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private audioContext: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private chunks: Blob[] = [];
  private rafId = 0;
  private levelCallback: ((level: number) => void) | null = null;
  private audioUrl: string | null = null;
  /** PCM 旁路采集的 Float32 分块（供 whisper 转成 16 kHz s16 WAV） */
  private pcmChunks: Float32Array[] = [];
  private pcmProcessor: ScriptProcessorNode | null = null;
  private pcmSink: GainNode | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private pcmEnabled = false;
  private sourceRate = 48000;

  /** 申请麦克风权限并开始录音与音量采样；includeSystemAudio 为 true 时尝试混入系统声音 */
  async start(onLevel: (level: number) => void, includeSystemAudio = false): Promise<RecorderStartResult> {
    this.levelCallback = onLevel;
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        return { microphone: false, systemAudio: false, audioUrl: null };
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      this.stream = stream;

      // 音量可视化链路，同时准备麦克风与系统声音的混流
      const AudioContextClass = window.AudioContext ??
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.audioContext = new AudioContextClass();
      const source = this.audioContext.createMediaStreamSource(stream);
      this.sourceNode = source;
      this.sourceRate = this.audioContext.sampleRate || 48000;
      this.pcmChunks = [];
      this.pcmEnabled = true;

      // PCM 旁路：ScriptProcessorNode 虽已 deprecated，但在 Chromium / WebKitGTK 均可用。
      // 经零增益节点接入 destination 只为驱动回调，不产生回放，也不改动 MediaRecorder 链路。
      try {
        const processor = this.audioContext.createScriptProcessor(4096, 1, 1);
        const sink = this.audioContext.createGain();
        sink.gain.value = 0;
        processor.onaudioprocess = (event) => {
          if (!this.pcmEnabled) return;
          const channel = event.inputBuffer.getChannelData(0);
          this.pcmChunks.push(new Float32Array(channel));
        };
        source.connect(processor);
        processor.connect(sink);
        sink.connect(this.audioContext.destination);
        this.pcmProcessor = processor;
        this.pcmSink = sink;
      } catch (error) {
        console.warn('[ListenRecord] PCM 旁路采集不可用，将仅保留实时预览：', error);
      }

      let recordingStream: MediaStream = stream;
      let systemAudioCaptured = false;

      if (includeSystemAudio && navigator.mediaDevices.getDisplayMedia) {
        try {
          const display = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
          this.displayStream = display;
          const displayAudioTracks = display.getAudioTracks();
          if (displayAudioTracks.length > 0) {
            const destination = this.audioContext.createMediaStreamDestination();
            source.connect(destination);
            const displaySource = this.audioContext.createMediaStreamSource(new MediaStream(displayAudioTracks));
            displaySource.connect(destination);
            recordingStream = destination.stream;
            systemAudioCaptured = true;
          } else {
            display.getTracks().forEach((track) => track.stop());
            this.displayStream = null;
            console.warn('[ListenRecord] 共享屏幕未包含音频，仅录制麦克风。');
          }
        } catch (error) {
          console.warn('[ListenRecord] 系统声音捕获已取消或不可用，仅录制麦克风。', error);
        }
      }

      this.analyser = this.audioContext.createAnalyser();
      this.analyser.fftSize = 512;
      source.connect(this.analyser);
      this.sampleLevel();

      // 录音链路
      this.chunks = [];
      this.recorder = new MediaRecorder(recordingStream);
      this.recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data.size > 0) this.chunks.push(event.data);
      };
      this.recorder.start(250);
      return { microphone: true, systemAudio: systemAudioCaptured, audioUrl: null };
    } catch (error) {
      console.warn('[ListenRecord] 麦克风不可用，已切换到演示模式。', error);
      this.cleanup();
      return { microphone: false, systemAudio: false, audioUrl: null };
    }
  }

  /** RAF 循环读取 RMS 音量，归一化到 0~1 */
  private sampleLevel = (): void => {
    if (!this.analyser || !this.levelCallback) return;
    const data = new Uint8Array(this.analyser.fftSize);
    this.analyser.getByteTimeDomainData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i += 1) {
      const normalized = (data[i] - 128) / 128;
      sum += normalized * normalized;
    }
    const rms = Math.sqrt(sum / data.length);
    this.levelCallback(Math.min(1, rms * 4));
    this.rafId = window.requestAnimationFrame(this.sampleLevel);
  };

  /** 暂停录音与音量采样 */
  pause(): void {
    this.pcmEnabled = false;
    if (this.recorder?.state === 'recording') this.recorder.pause();
    window.cancelAnimationFrame(this.rafId);
  }

  /** 恢复录音与音量采样 */
  resume(): void {
    this.pcmEnabled = true;
    if (this.recorder?.state === 'paused') this.recorder.resume();
    if (this.analyser) this.sampleLevel();
  }

  /** 停止录音，释放媒体流，生成本地回放 URL */
  async stop(): Promise<string | null> {
    this.pcmEnabled = false;
    window.cancelAnimationFrame(this.rafId);
    if (this.recorder && this.recorder.state !== 'inactive') {
      await new Promise<void>((resolve) => {
        if (!this.recorder) {
          resolve();
          return;
        }
        this.recorder.onstop = () => resolve();
        this.recorder.stop();
      });
      if (this.chunks.length > 0) {
        const blob = new Blob(this.chunks, { type: this.chunks[0].type || 'audio/webm' });
        if (this.audioUrl) URL.revokeObjectURL(this.audioUrl);
        this.audioUrl = URL.createObjectURL(blob);
      }
    }
    this.cleanup();
    return this.audioUrl;
  }

  /**
   * 把本次采集的 PCM 旁路样本编码为 16 kHz / mono / s16le WAV。
   * 没有真实 PCM（演示模式 / ScriptProcessorNode 不可用）时返回 null。
   */
  getWavBytes(): Uint8Array | null {
    if (this.pcmChunks.length === 0) return null;
    return this.pcmToWav(this.pcmChunks, this.sourceRate);
  }

  /**
   * 盒式降采样（区间均值，抗混叠优于直接抽点）+ f32→s16 量化 + 44 字节 WAV 头。
   */
  pcmToWav(chunks: Float32Array[], srcRate: number): Uint8Array {
    const targetRate = 16000;
    const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    if (total === 0 || srcRate <= 0) return encodePcmWav(new Int16Array(0), targetRate);

    const flat = new Float32Array(total);
    let cursor = 0;
    for (const chunk of chunks) {
      flat.set(chunk, cursor);
      cursor += chunk.length;
    }

    const ratio = srcRate / targetRate;
    const outputLength = Math.floor(total / ratio);
    const pcm = new Int16Array(outputLength);
    for (let index = 0; index < outputLength; index += 1) {
      const start = Math.floor(index * ratio);
      const end = Math.min(Math.floor((index + 1) * ratio), total);
      let sum = 0;
      for (let cursorIndex = start; cursorIndex < end; cursorIndex += 1) {
        sum += flat[cursorIndex];
      }
      const average = end > start ? sum / (end - start) : 0;
      pcm[index] = Math.max(-32768, Math.min(32767, Math.round(average * 32767)));
    }
    return encodePcmWav(pcm, targetRate);
  }

  /** 释放所有资源（PCM 块保留，供 stop 后 getWavBytes 读取） */
  cleanup(): void {
    if (this.stream) {
      this.stream.getTracks().forEach((track) => track.stop());
      this.stream = null;
    }
    if (this.displayStream) {
      this.displayStream.getTracks().forEach((track) => track.stop());
      this.displayStream = null;
    }
    if (this.audioContext) {
      void this.audioContext.close().catch(() => undefined);
      this.audioContext = null;
    }
    if (this.sourceNode) {
      this.sourceNode.disconnect();
      this.sourceNode = null;
    }
    if (this.pcmProcessor) {
      this.pcmProcessor.onaudioprocess = null;
      this.pcmProcessor.disconnect();
      this.pcmProcessor = null;
    }
    if (this.pcmSink) {
      this.pcmSink.disconnect();
      this.pcmSink = null;
    }
    this.analyser = null;
    this.recorder = null;
    this.chunks = [];
    window.cancelAnimationFrame(this.rafId);
  }
}

/** 把 s16le 单声道样本封装为 44 字节标准 PCM WAV 字节流。 */
function encodePcmWav(samples: Int16Array, sampleRate: number): Uint8Array {
  const dataBytes = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);
  const writeAscii = (offset: number, value: string): void => {
    for (let index = 0; index < value.length; index += 1) {
      view.setUint8(offset + index, value.charCodeAt(index));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);        // fmt chunk 长度
  view.setUint16(20, 1, true);         // PCM
  view.setUint16(22, 1, true);         // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true);         // block align
  view.setUint16(34, 16, true);        // bits per sample
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (const sample of samples) {
    view.setInt16(offset, sample, true);
    offset += 2;
  }
  return new Uint8Array(buffer);
}

/**
 * 创建语音识别实例（兼容 Chrome 的 webkit 前缀），不支持时返回 null。
 */
export function createSpeechRecognition(): SpeechRecognition | null {
  const Constructor = window.SpeechRecognition ?? window.webkitSpeechRecognition;
  if (!Constructor) return null;
  try {
    return new Constructor();
  } catch {
    return null;
  }
}
