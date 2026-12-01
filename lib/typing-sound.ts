// Quản lý âm thanh đọc tiếng Trung (Web Speech API) và âm báo gõ phím (Web Audio API)
// Dành riêng cho chức năng Luyện đánh máy tiếng Trung

export interface ChineseSentenceItem {
  index: number;
  startIndex: number;
  endIndex: number;
  text: string;
}

/**
 * 1. PHÂN TÁCH CÂU TIẾNG TRUNG CHÍNH XÁC
 * Hỗ trợ cả trường hợp đã có phân đoạn Gemini hoặc văn bản thuần chữ Hán
 */
export function extractChineseSentences(
  text: string,
  existingBlocks?: { startIndex: number; endIndex: number; segment: { chinese: string } }[]
): ChineseSentenceItem[] {
  // Nếu đã có phân đoạn từ Gemini, sử dụng trực tiếp các phân đoạn này
  if (existingBlocks && existingBlocks.length > 0) {
    return existingBlocks.map((b, idx) => ({
      index: idx,
      startIndex: b.startIndex,
      endIndex: b.endIndex,
      text: b.segment.chinese.trim() || text.slice(b.startIndex, b.endIndex).trim(),
    }));
  }

  if (!text || !text.trim()) return [];

  const sentences: ChineseSentenceItem[] = [];

  // Mẫu nhận diện kết thúc câu tiếng Trung:
  // 1. Dấu câu tiếng Trung: [。！？]+
  // 2. Dấu than/hỏi nửa góc: [!?]+
  // 3. Dấu chấm nửa góc . nhưng không phải số thập phân (3.14) hoặc tên miền (.com/.cn):
  //    (?<!\d)\.(?!\d)(?=\s|$|[\n\r]|["'”’」』）\)】\]])
  // Kèm theo các dấu ngoặc kép / ngoặc đơn đóng liền sau nếu có: [”"’'」』）\)】\]]*
  // Kèm theo khoảng trắng/xuống dòng hoặc kết thúc chuỗi.
  // Hoặc ngắt theo dòng xuống dòng (\n, \r): [\n\r]+
  const sentenceEndPattern =
    /(?:[。！？]+|[!?]+|(?<!\d)\.(?!\d)(?=\s|$|[\n\r]|["'”’」』）\)】\]]))[”"’'」』）\)】\]]*(?:\s*[\n\r]+|\s*|$)|[\n\r]+/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = sentenceEndPattern.exec(text)) !== null) {
    const endIndex = match.index + match[0].length;
    const rawChunk = text.slice(lastIndex, endIndex);
    const trimmed = rawChunk.trim();

    if (trimmed) {
      const offset = rawChunk.indexOf(trimmed);
      const start = lastIndex + offset;
      const end = start + trimmed.length;

      sentences.push({
        index: sentences.length,
        startIndex: start,
        endIndex: end,
        text: trimmed,
      });
    }

    lastIndex = endIndex;
  }

  // Đoạn còn lại ở cuối nếu văn bản không kết thúc bằng dấu câu
  if (lastIndex < text.length) {
    const rawTail = text.slice(lastIndex);
    const trimmedTail = rawTail.trim();
    if (trimmedTail) {
      const offset = rawTail.indexOf(trimmedTail);
      const start = lastIndex + offset;
      const end = start + trimmedTail.length;
      sentences.push({
        index: sentences.length,
        startIndex: start,
        endIndex: end,
        text: trimmedTail,
      });
    }
  }

  // Fallback nếu văn bản thuần không có dấu ngắt
  if (sentences.length === 0 && text.trim()) {
    sentences.push({
      index: 0,
      startIndex: 0,
      endIndex: text.length,
      text: text.trim(),
    });
  }

  return sentences;
}

/**
 * Tìm câu mà người dùng đang gõ dựa theo độ dài chuỗi đã gõ
 */
export function findCurrentSentenceIndex(
  sentences: ChineseSentenceItem[],
  typedLength: number
): number {
  if (!sentences || sentences.length === 0) return 0;
  if (typedLength <= 0) return 0;
  if (typedLength >= sentences[sentences.length - 1].endIndex) {
    return sentences.length - 1;
  }
  for (let i = 0; i < sentences.length; i++) {
    const nextStart =
      i + 1 < sentences.length ? sentences[i + 1].startIndex : Infinity;
    if (typedLength >= sentences[i].startIndex && typedLength < nextStart) {
      return i;
    }
  }
  return 0;
}

/**
 * 2. WEB AUDIO API - ÂM BÁO GÕ PHÍM NHẸ NHÀNG
 * Tự sinh âm thanh bằng Oscillator, không cần tải file âm thanh ngoài, không có độ trễ
 */
let sharedAudioCtx: AudioContext | null = null;

export function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    sharedAudioCtx = new AudioCtx();
  }
  if (sharedAudioCtx.state === 'suspended') {
    sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

export function playTypingSfx(
  type: 'correct' | 'error' | 'complete',
  volume: number = 0.05
) {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    if (type === 'correct') {
      // Âm gõ đúng: tiếng gõ thanh thoát nhẹ nhàng, cực ngắn 35ms (880Hz -> 1100Hz)
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, now);
      osc.frequency.exponentialRampToValueAtTime(1100, now + 0.03);
      gain.gain.setValueAtTime(volume * 0.7, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.035);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.04);
    } else if (type === 'error') {
      // Âm gõ sai: âm trầm ngắn, 45ms (220Hz -> 160Hz), không gây giật mình
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(220, now);
      osc.frequency.exponentialRampToValueAtTime(160, now + 0.04);
      gain.gain.setValueAtTime(volume * 0.8, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.045);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.05);
    } else if (type === 'complete') {
      // Âm hoàn thành: chuỗi nốt tươi sáng C5 - E5 - G5 - C6
      const notes = [523.25, 659.25, 783.99, 1046.5];
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        const start = now + idx * 0.08;
        osc.frequency.setValueAtTime(freq, start);
        gain.gain.setValueAtTime(0, start);
        gain.gain.linearRampToValueAtTime(volume * 1.0, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.35);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.36);
      });
    }
  } catch {
    // Không chặn luồng nếu trình duyệt chặn tự phát âm thanh
  }
}

/**
 * 3. QUẢN LÝ GIỌNG ĐỌC TIẾNG TRUNG (WEB SPEECH API)
 */
export function getChineseVoices(): SpeechSynthesisVoice[] {
  if (typeof window === 'undefined' || !window.speechSynthesis) return [];
  const voices = window.speechSynthesis.getVoices();
  const chineseVoices = voices.filter((v) => {
    const lang = (v.lang || '').toLowerCase().replace(/_/g, '-');
    return lang.startsWith('zh') || lang.includes('chinese');
  });

  // Ưu tiên zh-CN, sau đó zh-TW, zh-HK, zh
  return chineseVoices.sort((a, b) => {
    const aLang = (a.lang || '').toLowerCase().replace(/_/g, '-');
    const bLang = (b.lang || '').toLowerCase().replace(/_/g, '-');
    const aScore = aLang === 'zh-cn' ? 3 : aLang.startsWith('zh-cn') ? 2 : aLang.startsWith('zh') ? 1 : 0;
    const bScore = bLang === 'zh-cn' ? 3 : bLang.startsWith('zh-cn') ? 2 : bLang.startsWith('zh') ? 1 : 0;
    return bScore - aScore;
  });
}

/**
 * Kiểm tra xem thiết bị có hỗ trợ giọng đọc tiếng Trung hay không
 */
export function hasChineseVoiceAvailable(): boolean {
  if (typeof window === 'undefined' || !window.speechSynthesis) return false;
  const chinese = getChineseVoices();
  return chinese.length > 0;
}

/**
 * 4. PHÁT ÂM KÝ TỰ / TỪ TIẾNG TRUNG KHI GÕ (REAL-TIME TTS TYPING FEEDBACK)
 * Tự động hủy âm thanh gõ trước đó để âm thanh phát ngay lập tức không bị trễ hay chồng chéo
 */
import { ttsEngine, retainUtterance, releaseUtterance, isSentenceTTSActive } from '@/lib/tts/tts-engine';

let typingUtteranceId = 0;

/**
 * Lọc chuỗi chữ Hán vừa gõ để phát âm ngay lập tức.
 * Trả về chuỗi rỗng nếu chỉ là dấu câu, khoảng trắng hoặc chữ Latinh
 * để tránh gọi speechSynthesis.cancel() làm ngắt chữ Hán vừa mới gõ trước đó.
 */
export function extractSpeakableChinese(rawText: string): string {
  if (!rawText || typeof rawText !== 'string') return '';
  if (!/[\u4e00-\u9fa5\u3400-\u4dbf]/.test(rawText)) return '';
  const trimmed = rawText
    .replace(/^[。，、！？；：“”‘’（）《》【】.,!?;:"'()\[\]\s]+/, '')
    .replace(/[。，、！？；：“”‘’（）《》【】.,!?;:"'()\[\]\s]+$/, '')
    .trim();
  return /[\u4e00-\u9fa5\u3400-\u4dbf]/.test(trimmed) ? trimmed : '';
}

/**
 * Phát âm phần chữ Hán vừa mới gõ thêm khi người dùng xác nhận IME hoặc gõ phím.
 * Trả về id phát âm (hoặc 0 nếu bị bỏ qua do xóa ký tự / chỉ gõ dấu câu / đang đọc cả câu).
 */
export function speakNewlyCommittedChinese(
  prevText: string,
  nextText: string,
  options?: {
    speakOnType?: boolean;
    voiceURI?: string;
    rate?: number;
    isSentencePlaying?: boolean;
  }
): number {
  if (options?.speakOnType === false || options?.isSentencePlaying) return 0;
  const prevChars = Array.from(prevText || '');
  const nextChars = Array.from(nextText || '');
  if (nextChars.length <= prevChars.length) return 0;
  const delta = nextChars.slice(prevChars.length).join('');
  return speakChineseCharacter(delta, options?.voiceURI, options?.rate);
}

export function speakChineseCharacter(
  text: string,
  voiceURI?: string,
  rate?: number
): number {
  if (typeof window === 'undefined' || !window.speechSynthesis) return 0;
  const speakableText = extractSpeakableChinese(text);
  if (!speakableText) return 0;

  // Nếu đang trong phiên đọc câu/đoạn văn (TTS Sentence/Paragraph Mode),
  // TUYỆT ĐỐI KHÔNG cancel hoặc phát đè lên làm ngắt quãng câu đang đọc!
  if (isSentenceTTSActive() || (window.speechSynthesis.speaking && ttsEngine.getState().status === 'playing')) {
    return 0;
  }

  try {
    const currentId = ++typingUtteranceId;
    const hadActiveSpeech = Boolean(window.speechSynthesis.speaking || window.speechSynthesis.pending);
    if (hadActiveSpeech) {
      window.speechSynthesis.cancel();
    }

    const effectiveRate = typeof rate === 'number' && !isNaN(rate) ? rate : ttsEngine.getRate();
    const utterance = new SpeechSynthesisUtterance(speakableText);
    utterance.lang = 'zh-CN';
    utterance.rate = Math.max(0.5, Math.min(2.0, effectiveRate));

    const voices = getChineseVoices();
    const voice = voices.find((v) => v.voiceURI === voiceURI) || voices[0];
    if (voice) utterance.voice = voice;

    retainUtterance(utterance);

    utterance.onend = () => {
      releaseUtterance(utterance);
    };

    utterance.onerror = () => {
      releaseUtterance(utterance);
    };

    const dispatchSpeak = () => {
      if (currentId !== typingUtteranceId) {
        releaseUtterance(utterance);
        return;
      }
      if (window.speechSynthesis.paused) {
        try {
          window.speechSynthesis.resume();
        } catch {}
      }
      window.speechSynthesis.speak(utterance);
    };

    if (hadActiveSpeech) {
      // Độ trễ vi mô khi vừa gọi cancel() cho IPC audio engine trên Chromium
      setTimeout(dispatchSpeak, 20);
    } else {
      dispatchSpeak();
    }

    return currentId;
  } catch {
    return 0;
  }
}

