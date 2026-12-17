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
  /** PCM 旁路采集的 16-bit 分块（源采样率，供 whisper 转成 16 kHz s16 WAV） */
  private pcmChunks: Int16Array[] = [];
  private pcmProcessor: ScriptProcessorNode | null = null;
  private pcmSink: GainNode | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private displaySourceNode: MediaStreamAudioSourceNode | null = null;
  private pcmEnabled = false;
  private sourceRate = 48000;
  /** 会话代次：start 中途被 stop/cleanup/新 start 打断时，旧会话不得再提交资源。 */
  private session = 0;
  private lastLevelAt = 0;

  /** 申请麦克风权限并开始录音与音量采样；includeSystemAudio 为 true 时尝试混入系统声音 */
  async start(onLevel: (level: number) => void, includeSystemAudio = false): Promise<RecorderStartResult> {
    this.levelCallback = onLevel;
    this.pcmChunks = [];
    this.pcmEnabled = false;
    const session = (this.session += 1);
    const failure: RecorderStartResult = { microphone: false, systemAudio: false, audioUrl: null };
    if (!navigator.mediaDevices?.getUserMedia) return failure;

    let stream: MediaStream | null = null;
    let display: MediaStream | null = null;
    let audioContext: AudioContext | null = null;
    let source: MediaStreamAudioSourceNode | null = null;
    let displaySource: MediaStreamAudioSourceNode | null = null;
    let destination: MediaStreamAudioDestinationNode | null = null;
    let analyser: AnalyserNode | null = null;
    let processor: ScriptProcessorNode | null = null;
    let sink: GainNode | null = null;
    let recorder: MediaRecorder | null = null;

    const abortLocal = async (): Promise<RecorderStartResult> => {
      stream?.getTracks().forEach((track) => track.stop());
      display?.getTracks().forEach((track) => track.stop());
      try {
        source?.disconnect();
        displaySource?.disconnect();
        processor?.disconnect();
        sink?.disconnect();
      } catch {
        // 忽略清理阶段的异常
      }
      if (audioContext && audioContext.state !== 'closed') {
        try {
          await audioContext.close();
        } catch {
          // 忽略关闭异常
        }
      }
      return failure;
    };

    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      if (session !== this.session) return abortLocal();

      // 音量可视化链路，同时准备麦克风与系统声音的混流
      const AudioContextClass = window.AudioContext ??
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      audioContext = new AudioContextClass();
      // getUserMedia 之后创建的 AudioContext 在部分浏览器可能仍是 suspended；不恢复时 PCM 旁路永远不会出数据。
      if (audioContext.state === 'suspended') {
        await audioContext.resume().catch(() => undefined);
      }
      if (session !== this.session) return abortLocal();

      source = audioContext.createMediaStreamSource(stream);
      this.sourceRate = audioContext.sampleRate || 48000;

      // PCM 旁路：ScriptProcessorNode 虽已 deprecated，但在 Chromium / WebKitGTK 均可用。
      // 经零增益节点接入 destination 只为驱动回调，不产生回放，也不改动 MediaRecorder 链路。
      try {
        const createdProcessor = audioContext.createScriptProcessor(4096, 1, 1);
        const createdSink = audioContext.createGain();
        createdSink.gain.value = 0;
        createdProcessor.onaudioprocess = (event) => {
          if (!this.pcmEnabled || session !== this.session) return;
          // 旁路直接降为 Int16（源采样率），内存约为 Float32 的一半；WAV 阶段再降采样到 16 kHz。
          const channel = event.inputBuffer.getChannelData(0);
          const pcm = new Int16Array(channel.length);
          for (let i = 0; i < channel.length; i += 1) {
            const sample = Math.max(-1, Math.min(1, channel[i]));
            pcm[i] = Math.round(sample < 0 ? sample * 32768 : sample * 32767);
          }
          this.pcmChunks.push(pcm);
        };
        source.connect(createdProcessor);
        createdProcessor.connect(createdSink);
        createdSink.connect(audioContext.destination);
        processor = createdProcessor;
        sink = createdSink;
      } catch (error) {
        console.warn('[ListenRecord] PCM 旁路采集不可用，将仅保留实时预览：', error);
      }

      let recordingStream: MediaStream = stream;
      let systemAudioCaptured = false;

      if (includeSystemAudio && navigator.mediaDevices.getDisplayMedia) {
        let capture: MediaStream | null = null;
        try {
          capture = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
        } catch (error) {
          console.warn('[ListenRecord] 系统声音捕获已取消或不可用，仅录制麦克风。', error);
        }
        if (capture) {
          if (session !== this.session) {
            capture.getTracks().forEach((track) => track.stop());
            return abortLocal();
          }
          const displayAudioTracks = capture.getAudioTracks();
          if (displayAudioTracks.length > 0) {
            // 只保留音频轨并立即停掉视频轨，避免屏幕共享指示常亮与额外的编码开销。
            capture.getVideoTracks().forEach((track) => track.stop());
            display = new MediaStream(displayAudioTracks);
            destination = audioContext.createMediaStreamDestination();
            source.connect(destination);
            displaySource = audioContext.createMediaStreamSource(display);
            displaySource.connect(destination);
            recordingStream = destination.stream;
            systemAudioCaptured = true;
          } else {
            capture.getTracks().forEach((track) => track.stop());
            console.warn('[ListenRecord] 共享屏幕未包含音频，仅录制麦克风。');
          }
        }
      }

      // 音量分析覆盖麦克风与系统声音；PCM 旁路同样混入系统声音（原实现只采到麦克风，
      // 浏览器端开启系统声音时终稿会漏掉系统声音）。
      analyser = audioContext.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      if (displaySource) {
        displaySource.connect(analyser);
        if (processor) displaySource.connect(processor);
      }

      // 回放用 MediaRecorder 是可选能力；Linux WebKitGTK 等环境可能不支持它，
      // 此时仍应保留麦克风权限、PCM 旁路与本地 whisper 转写，不能整套降级成演示模式。
      try {
        recorder = new MediaRecorder(recordingStream);
        recorder.ondataavailable = (event: BlobEvent) => {
          if (event.data.size > 0) this.chunks.push(event.data);
        };
      } catch (error) {
        console.warn('[ListenRecord] MediaRecorder 不可用，跳过回放录音，仅保留 PCM 转写与波形：', error);
        recorder = null;
      }

      // 所有异步步骤完成且会话仍有效，才一次性提交实例字段，避免旧 start 覆盖新会话。
      if (session !== this.session) return abortLocal();
      this.stream = stream;
      this.displayStream = display;
      this.audioContext = audioContext;
      this.sourceNode = source;
      this.displaySourceNode = displaySource;
      this.pcmProcessor = processor;
      this.pcmSink = sink;
      this.analyser = analyser;
      this.recorder = recorder;
      this.chunks = [];
      this.lastLevelAt = 0;
      this.pcmEnabled = true;
      this.sampleLevel();
      if (recorder) {
        try {
          recorder.start(250);
        } catch (error) {
          console.warn('[ListenRecord] MediaRecorder 启动失败，跳过回放录音：', error);
          recorder = null;
          this.recorder = null;
        }
      }
      return { microphone: true, systemAudio: systemAudioCaptured, audioUrl: null };
    } catch (error) {
      console.warn('[ListenRecord] 麦克风不可用，已切换到演示模式。', error);
      const currentSession = session === this.session;
      await abortLocal();
      if (currentSession) this.cleanup();
      return failure;
    }
  }

  /** RAF 循环读取 RMS 音量，归一化到 0~1（约 20 fps 刷新，降低整页重渲染开销） */
  private sampleLevel = (): void => {
    if (!this.analyser || !this.levelCallback) return;
    const now = performance.now();
    if (now - this.lastLevelAt >= 50) {
      this.lastLevelAt = now;
      const data = new Uint8Array(this.analyser.fftSize);
      this.analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i += 1) {
        const normalized = (data[i] - 128) / 128;
        sum += normalized * normalized;
      }
      const rms = Math.sqrt(sum / data.length);
      this.levelCallback(Math.min(1, rms * 4));
    }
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
    if (this.analyser) {
      this.lastLevelAt = 0;
      this.sampleLevel();
    }
  }

  /** 停止录音，释放媒体流，生成本地回放 URL */
  async stop(): Promise<string | null> {
    // 使仍在进行的 start 作废；它会在下一个 await 后自行回收局部资源。
    this.session += 1;
    this.pcmEnabled = false;
    window.cancelAnimationFrame(this.rafId);
    const recorder = this.recorder;
    if (recorder && recorder.state !== 'inactive') {
      await new Promise<void>((resolve) => {
        recorder.onstop = () => resolve();
        recorder.stop();
      });
      if (this.chunks.length > 0) {
        const blob = new Blob(this.chunks, { type: this.chunks[0].type || 'audio/webm' });
        this.releaseAudioUrl();
        this.audioUrl = URL.createObjectURL(blob);
      }
    }
    this.cleanup();
    return this.audioUrl;
  }

  /** 调用方不再需要回放时释放 Blob URL，避免每次录音的 Blob 被 URL 注册表长期持有。 */
  releaseAudioUrl(): void {
    if (this.audioUrl) {
      URL.revokeObjectURL(this.audioUrl);
      this.audioUrl = null;
    }
  }

  /**
   * 把本次采集的 PCM 旁路样本编码为 16 kHz / mono / s16le WAV。
   * 没有真实 PCM（演示模式 / ScriptProcessorNode 不可用）时返回 null。
   */
  getWavBytes(): Uint8Array | null {
    if (this.pcmChunks.length === 0) return null;
    const wav = this.pcmToWav(this.pcmChunks, this.sourceRate);
    // 编码后释放源 PCM，避免 IPC base64 编码期间同时驻留两份大缓冲。
    this.pcmChunks = [];
    return wav;
  }

  /**
   * 盒式降采样（区间均值，抗混叠优于直接抽点）+ s16 WAV 头。
   * 输入为源采样率的 Int16 分块；按全局索引跨块求均值，不额外复制整段 flat 数组。
   */
  pcmToWav(chunks: Int16Array[], srcRate: number): Uint8Array {
    const targetRate = 16000;
    let total = 0;
    for (const chunk of chunks) total += chunk.length;
    if (total === 0 || srcRate <= 0) return encodePcmWav(new Int16Array(0), targetRate);

    const ratio = srcRate / targetRate;
    const outputLength = Math.floor(total / ratio);
    const pcm = new Int16Array(outputLength);
    if (outputLength > 0) {
      if (Math.abs(ratio - 1) < 1e-9) {
        let cursor = 0;
        for (const chunk of chunks) {
          pcm.set(chunk, cursor);
          cursor += chunk.length;
        }
      } else {
        let chunkIndex = 0;
        let chunkOffset = 0;
        let cursor = 0;
        const next = (): number => {
          while (chunkIndex < chunks.length && chunkOffset >= chunks[chunkIndex].length) {
            chunkIndex += 1;
            chunkOffset = 0;
          }
          if (chunkIndex >= chunks.length) return 0;
          const value = chunks[chunkIndex][chunkOffset];
          chunkOffset += 1;
          return value;
        };
        for (let index = 0; index < outputLength; index += 1) {
          const start = Math.floor(index * ratio);
          const end = Math.min(Math.floor((index + 1) * ratio), total);
          while (cursor < start) {
            next();
            cursor += 1;
          }
          let sum = 0;
          let count = 0;
          for (let position = start; position < end; position += 1) {
            sum += next();
            cursor += 1;
            count += 1;
          }
          if (count > 0) {
            pcm[index] = Math.max(-32768, Math.min(32767, Math.round(sum / count)));
          }
        }
      }
    }
    return encodePcmWav(pcm, targetRate);
  }

  /** 释放所有资源（PCM 块保留，供 stop 后 getWavBytes 读取） */
  cleanup(): void {
    this.session += 1;
    this.pcmEnabled = false;
    window.cancelAnimationFrame(this.rafId);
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
    if (this.displaySourceNode) {
      this.displaySourceNode.disconnect();
      this.displaySourceNode = null;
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
    this.levelCallback = null;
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
