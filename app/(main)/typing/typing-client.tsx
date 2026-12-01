'use client'

import React, { Fragment, useState, useEffect, useRef, useMemo, useCallback } from 'react'
import Image from 'next/image'
import Link from 'next/link'
import {
  TypingMode,
  TypingExercise,
  getExercisesByMode,
  paragraphExercises,
  getHskLessonNumbers,
  VIETNAMESE_PROVERB_CATEGORIES,
} from '@/data/typing-lessons'
import CustomParagraphMode from './components/custom-paragraph-mode'
import TranslateTypingMode from './components/translate-typing-mode'
import TypingAudioControls from './components/typing-audio-controls'
import TypingTargetViewer from './components/target-text-viewer'
import { AudioButton } from '@/components/ui/audio-button'
import {
  ttsEngine,
  retainUtterance,
  releaseUtterance,
  setSentenceTTSActive,
  hasChinese,
  sanitizeChineseText,
} from '@/lib/tts/tts-engine'
import {
  ChineseSentenceItem,
  extractChineseSentences,
  playTypingSfx,
  getChineseVoices,
  speakChineseCharacter,
  getAudioContext,
} from '@/lib/typing-sound'
import {
  buildUnifiedTypingSentences,
  findSentenceIndexByCp,
  type TypingDisplayMode,
  type UnifiedTypingSentence,
} from '@/lib/typing-sentence-model'
import {
  ChineseWordToken,
  segmentAndAlignChinese,
} from '@/lib/tts/chinese-word-segmenter'
import {
  sanitizeTargetText,
  buildIndexedChars,
  evaluateTypingStateless,
  isTypingCharMatch,
} from '@/lib/typing-text-utils'
import {
  TypingSession,
  TypingStats,
  TypingPreferences,
  getTypingHistory,
  saveTypingSession,
  getTypingStats,
  getTypingPreferences,
  saveTypingPreferences,
  clearTypingHistory,
  getLocalTypingProgress,
  saveLocalTypingProgress,
  resetLocalTypingProgress,
  recordLocalTypingMistake,
  getLocalTypingMistakes,
  getLatestLocalTypingProgress,
  getAllLocalTypingDataForSync,
  clearSyncedLocalData,
  saveLocalTypingDraft,
  getLocalTypingDraft,
  clearLocalTypingDraft,
} from '@/lib/typing-storage'
import {
  getTypingProgressAction,
  getLatestTypingProgressAction,
  saveTypingProgressAction,
  recordTypingMistakeAction,
  resetTypingProgressAction,
  syncLocalTypingDataAction,
  getTypingMistakesAction,
  getHskTypingExercisesAction,
  getSystemLessonsForTypingAction,
  getTypingExercisesFromDBAction,
  getVocabularyTypingExerciseAction,
  TypingProgressDTO,
  type TranslateBootstrapData,
} from './actions'
import { useSearchParams } from 'next/navigation'
import { useAuthModal } from '@/components/auth/auth-modal-context'
import TypingResumeBanner from './components/typing-resume-banner'
import TypingResumeCard from './components/typing-resume-card'
import TypingMistakesReview from './components/typing-mistakes-review'
import { evaluateTranslationInput } from '@/lib/translation-typing-eval'
import { toast } from 'sonner'
import {
  Keyboard,
  RotateCcw,
  CheckCircle2,
  XCircle,
  AlertCircle,
  ArrowRight,
  ArrowLeft,
  Clock,
  Zap,
  Target,
  Award,
  Eye,
  EyeOff,
  History,
  BookOpen,
  X,
  Volume2,
  VolumeX,
  GraduationCap,
  Layers,
  FileText,
  AlignLeft,
  Flame,
  Headphones,
  PenTool,
  Loader2,
  HelpCircle,
} from 'lucide-react'

export interface TypingClientProps {
  initialTranslateData?: TranslateBootstrapData
}

export default function TypingClient({ initialTranslateData }: TypingClientProps) {
  const { user, isLoggedIn } = useAuthModal()

  const searchParams = useSearchParams()
  const urlMode = searchParams.get('mode') as TypingMode | null
  const urlPractice = searchParams.get('practice')
  const urlTab = searchParams.get('tab')
  const urlHskLevel = searchParams.get('hskLevel')
  const urlLessonId = searchParams.get('lessonId')
  const urlSentenceId = searchParams.get('sentenceId')
  const urlPracticeType = searchParams.get('practiceType')
  const urlWord = searchParams.get('word') || searchParams.get('q')
  const urlVocabId = searchParams.get('vocabId')
  const urlPinyin = searchParams.get('pinyin')
  const urlMeaning = searchParams.get('meaning')
  const urlExHanzi = searchParams.get('exHanzi')
  const urlExPinyin = searchParams.get('exPinyin')
  const urlExVi = searchParams.get('exVi')

  // Chế độ & Tab điều hướng (Tự động phục hồi từ URL khi F5 hoặc chia sẻ link)
  const [activeTab, setActiveTab] = useState<'practice' | 'mistakes'>(() => {
    return urlTab === 'mistakes' ? 'mistakes' : 'practice'
  })
  const [mistakeCount, setMistakeCount] = useState<number>(0)
  const [translateMistakeCount, setTranslateMistakeCount] = useState<number>(0)
  const [savedProgress, setSavedProgress] = useState<TypingProgressDTO | null>(null)
  const [latestVisualProgress, setLatestVisualProgress] = useState<TypingProgressDTO | null>(null)
  const [showResumeBanner, setShowResumeBanner] = useState<boolean>(false)
  const [showImeGuide, setShowImeGuide] = useState<boolean>(false)

  // Cập nhật URL mượt mà không reload trang (giữ đúng ngữ cảnh học tập)
  const updateUrlParams = useCallback((params: { practice?: string; tab?: string }) => {
    if (typeof window === 'undefined') return
    const url = new URL(window.location.href)
    if (params.practice) url.searchParams.set('practice', params.practice)
    if (params.tab !== undefined) {
      if (params.tab === 'mistakes') {
        url.searchParams.set('tab', 'mistakes')
      } else {
        url.searchParams.delete('tab')
      }
    }
    window.history.replaceState({}, '', url.toString())
  }, [])

  const [resumeSentenceId, setResumeSentenceId] = useState<string | undefined>(() => urlSentenceId || undefined)
  const [resumeSentenceIndex, setResumeSentenceIndex] = useState<number | undefined>(undefined)

  const [practiceMode, setPracticeMode] = useState<'visual' | 'translate'>(() => {
    if (urlPractice === 'translate' || urlMode === ('translate' as any)) return 'translate'
    return 'visual'
  })

  // Tự động tải tiến độ học gần nhất cho RIÊNG chế độ Nghe & Gõ (visual)
  useEffect(() => {
    let isCancelled = false
    const loadLatestVisualProgress = async () => {
      try {
        let p: TypingProgressDTO | null = null
        if (isLoggedIn) {
          const res = await getLatestTypingProgressAction('visual')
          if (res.success && res.progress) {
            p = res.progress
          }
        }
        if (!p) {
          p = getLatestLocalTypingProgress('visual') as TypingProgressDTO | null
        }

        if (
          !isCancelled &&
          p &&
          p.status !== 'completed' &&
          (p.completedSentences > 0 || p.currentSentenceIndex > 0)
        ) {
          setLatestVisualProgress(p)
        }
      } catch (err) {
        console.error('Lỗi tải tiến độ học gần nhất cho Nghe & Gõ:', err)
      }
    }

    loadLatestVisualProgress()
    return () => {
      isCancelled = true
    }
  }, [isLoggedIn])

  const [mode, setMode] = useState<TypingMode>(() => {
    if (urlMode === 'vocabulary' || urlWord || urlVocabId) {
      return 'vocabulary'
    }
    if (urlMode && ['sentence', 'paragraph', 'hsk'].includes(urlMode)) {
      return urlMode
    }
    if (urlLessonId) return 'hsk'
    return 'sentence'
  })
  const [paragraphType, setParagraphType] = useState<'preset' | 'custom'>('preset')
  const [levelFilter, setLevelFilter] = useState<string>('all')
  const [categoryFilter, setCategoryFilter] = useState<string>('all')
  const [hskLevel, setHskLevel] = useState<number>(() => {
    if (urlHskLevel) {
      const parsed = parseInt(urlHskLevel, 10)
      if (parsed >= 1 && parsed <= 6) return parsed
    }
    return 1
  })
  const [selectedLessonId, setSelectedLessonId] = useState<string>(() => urlLessonId || '')
  const [hskLesson, setHskLesson] = useState<number>(0)
  const [hskTarget, setHskTarget] = useState<'word' | 'example'>('example')
  const [onlyUnlearnedFilter, setOnlyUnlearnedFilter] = useState<boolean>(false)
  const [systemLessons, setSystemLessons] = useState<
    { id: string; lessonNumber: number; title: string; subtitle: string; hskLevel: number }[]
  >([])
  const [loadingLessons, setLoadingLessons] = useState<boolean>(false)
  const [loadingExercises, setLoadingExercises] = useState<boolean>(false)

  // Đồng bộ searchParams từ URL nếu có thay đổi điều hướng
  useEffect(() => {
    if (urlTab === 'mistakes') {
      setActiveTab('mistakes')
    } else if (urlTab === 'practice') {
      setActiveTab('practice')
    }
    if (urlPractice === 'translate' || urlMode === ('translate' as any)) {
      setPracticeMode('translate')
    } else if (urlPractice === 'visual') {
      setPracticeMode('visual')
    }
    if (urlMode === 'vocabulary' || urlWord || urlVocabId) {
      setMode('vocabulary')
    } else if (urlMode && ['sentence', 'paragraph', 'hsk'].includes(urlMode)) {
      setMode(urlMode)
    }
    if (urlHskLevel) {
      const parsed = parseInt(urlHskLevel, 10)
      if (parsed >= 1 && parsed <= 6) setHskLevel(parsed)
    }
    if (urlLessonId !== null && urlLessonId !== undefined) {
      setSelectedLessonId(urlLessonId)
    }
    // Tương thích ngược: Nếu URL cũ có ?practiceType=dictation, tự động kích hoạt ẩn chữ Hán
    if (urlPracticeType === 'dictation') {
      setPreferences((prev) => ({ ...prev, hideHanzi: true }))
    }
  }, [urlTab, urlPractice, urlMode, urlHskLevel, urlLessonId, urlPracticeType, urlWord, urlVocabId])

  // Danh sách các bài học có trong cấp HSK hiện tại (fallback tĩnh)
  const availableLessons = useMemo(() => {
    return getHskLessonNumbers(hskLevel)
  }, [hskLevel])

  // Tải danh sách bài học thực tế từ database cho cấp độ HSK đang chọn
  useEffect(() => {
    if (mode !== 'hsk') return
    let isCancelled = false
    setLoadingLessons(true)

    getSystemLessonsForTypingAction(hskLevel)
      .then((res) => {
        if (isCancelled) return
        setLoadingLessons(false)
        if (res.success && res.data) {
          setSystemLessons(res.data)
        }
      })
      .catch((err) => {
        if (!isCancelled) setLoadingLessons(false)
        console.error('Failed to load system lessons for typing:', err)
      })

    return () => {
      isCancelled = true
    }
  }, [mode, hskLevel])

  // Đồng bộ số lượng câu sai cần ôn tập cho badge theo từng chế độ riêng biệt
  useEffect(() => {
    let isCancelled = false
    const currentPracticeType = practiceMode === 'translate' ? 'translate' : 'listen'
    const applyCount = (cnt: number) => {
      if (practiceMode === 'translate') {
        setTranslateMistakeCount(cnt)
      } else {
        setMistakeCount(cnt)
      }
    }
    if (isLoggedIn) {
      getTypingMistakesAction({ practiceType: currentPracticeType })
        .then((res) => {
          if (!isCancelled && res.success && res.mistakes) {
            applyCount(res.mistakes.length)
          }
        })
        .catch(() => {})
    } else {
      const localList = getLocalTypingMistakes({ practiceType: currentPracticeType })
      applyCount(localList.length)
    }
    return () => {
      isCancelled = true
    }
  }, [isLoggedIn, activeTab, practiceMode])

  // Dữ liệu bài tập HSK tải trực tiếp từ database (vocabulary_examples + vocabularies)
  const [hskDynamicExercises, setHskDynamicExercises] = useState<TypingExercise[]>([])

  useEffect(() => {
    if (mode !== 'hsk') return
    let isCancelled = false
    setLoadingExercises(true)

    getTypingExercisesFromDBAction({
      hskLevel,
      lessonId: selectedLessonId || undefined,
      onlyUnlearned: onlyUnlearnedFilter,
      limit: 100,
    })
      .then((res) => {
        if (isCancelled) return
        setLoadingExercises(false)
        if (res.success && res.data && res.data.length > 0) {
          setHskDynamicExercises(res.data as unknown as TypingExercise[])
        } else {
          // Fallback legacy action nếu DB chưa có câu ví dụ
          getHskTypingExercisesAction(hskLevel, hskLesson, hskTarget).then((legacyRes) => {
            if (isCancelled) return
            if (legacyRes.success && legacyRes.data) {
              setHskDynamicExercises(legacyRes.data as TypingExercise[])
            }
          })
        }
      })
      .catch((err) => {
        if (!isCancelled) setLoadingExercises(false)
        console.error('Failed to load HSK exercises from DB:', err)
      })

    return () => {
      isCancelled = true
    }
  }, [mode, hskLevel, selectedLessonId, onlyUnlearnedFilter, hskLesson, hskTarget])

  // Xây dựng bài tập luyện gõ tức thì từ URL parameters (Zero latency)
  const initialVocabExercises = useMemo<TypingExercise[]>(() => {
    if (!urlWord) return []
    const list: TypingExercise[] = [
      {
        id: urlVocabId ? `vocab-${urlVocabId}-word` : `vocab-${encodeURIComponent(urlWord)}-word`,
        hanzi: urlWord,
        pinyin: urlPinyin || '',
        meaning: urlMeaning || 'Từ vựng tiếng Trung',
        mode: 'vocabulary',
        category: 'Từ vựng',
        level: 'Từ vựng',
        titleZh: urlWord,
        titleVi: urlMeaning || 'Từ vựng tiếng Trung',
        exampleHanzi: urlExHanzi || undefined,
        examplePinyin: urlExPinyin || undefined,
        exampleVi: urlExVi || undefined,
      },
    ]
    if (urlExHanzi) {
      list.push({
        id: urlVocabId ? `vocab-${urlVocabId}-example` : `vocab-${encodeURIComponent(urlWord)}-example`,
        hanzi: urlExHanzi,
        pinyin: urlExPinyin || '',
        meaning: urlExVi || `Ví dụ cho từ "${urlWord}"`,
        mode: 'vocabulary',
        category: `Ví dụ • ${urlWord}`,
        level: 'Từ vựng',
        titleZh: `${urlWord}${urlPinyin ? ` [${urlPinyin}]` : ''}`,
        titleVi: urlMeaning || '',
        exampleHanzi: urlWord,
        examplePinyin: urlPinyin || undefined,
        exampleVi: urlMeaning || undefined,
      })
    }
    return list
  }, [urlWord, urlVocabId, urlPinyin, urlMeaning, urlExHanzi, urlExPinyin, urlExVi])

  const [vocabularyExercises, setVocabularyExercises] = useState<TypingExercise[]>(initialVocabExercises)

  // Tải bổ sung bài tập & các ví dụ đầy đủ từ cơ sở dữ liệu nếu có
  useEffect(() => {
    if (mode !== 'vocabulary' || (!urlWord && !urlVocabId)) return
    let isCancelled = false

    if (initialVocabExercises.length > 0) {
      setVocabularyExercises(initialVocabExercises)
    }

    getVocabularyTypingExerciseAction({
      vocabId: urlVocabId || undefined,
      word: urlWord || undefined,
    })
      .then((res) => {
        if (isCancelled) return
        if (res.success && res.data && res.data.length > 0) {
          setVocabularyExercises(res.data as TypingExercise[])
        }
      })
      .catch((err) => {
        console.error('Failed to load vocabulary exercises:', err)
      })

    return () => {
      isCancelled = true
    }
  }, [mode, urlWord, urlVocabId, initialVocabExercises])

  // Danh sách bài tập hiện tại & Chỉ số bài đang làm
  const exercises = useMemo<TypingExercise[]>(() => {
    if (mode === 'vocabulary' || urlWord || urlVocabId) {
      if (vocabularyExercises.length > 0) return vocabularyExercises
      if (initialVocabExercises.length > 0) return initialVocabExercises
      if (urlWord) {
        return [
          {
            id: urlVocabId ? `vocab-${urlVocabId}-word` : `vocab-${encodeURIComponent(urlWord)}-word`,
            hanzi: urlWord,
            pinyin: urlPinyin || '',
            meaning: urlMeaning || 'Từ vựng tiếng Trung',
            mode: 'vocabulary',
            category: 'Từ vựng',
            level: 'Từ vựng',
            titleZh: urlWord,
            titleVi: urlMeaning || 'Từ vựng tiếng Trung',
            exampleHanzi: urlExHanzi || undefined,
            examplePinyin: urlExPinyin || undefined,
            exampleVi: urlExVi || undefined,
          },
        ]
      }
      return getExercisesByMode('sentence', { level: levelFilter, category: categoryFilter })
    }
    if (mode === 'hsk') {
      if (hskDynamicExercises.length > 0) return hskDynamicExercises
      return getExercisesByMode('hsk', { hskLevel })
    }
    return getExercisesByMode(mode, {
      level: levelFilter,
      category: categoryFilter,
    })
  }, [mode, urlWord, urlVocabId, vocabularyExercises, initialVocabExercises, urlPinyin, urlMeaning, urlExHanzi, urlExPinyin, urlExVi, levelFilter, categoryFilter, hskDynamicExercises, hskLevel])

  const [currentIndex, setCurrentIndex] = useState(0)
  const [exerciseEpoch, setExerciseEpoch] = useState(0)
  const currentExercise = exercises[currentIndex] || exercises[0]

  // Tự động khôi phục vị trí câu bài tập khi danh sách bài tập đã nạp xong (bỏ qua khi đang luyện từ vựng cụ thể)
  useEffect(() => {
    if (urlWord || urlVocabId || mode === 'vocabulary') return
    if (!resumeSentenceId && resumeSentenceIndex === undefined) return
    if (exercises.length === 0) return

    if (resumeSentenceId) {
      const foundIdx = exercises.findIndex((ex) => ex.id === resumeSentenceId)
      if (foundIdx !== -1) {
        setCurrentIndex(foundIdx)
        setResumeSentenceId(undefined)
        return
      }
    }
    if (typeof resumeSentenceIndex === 'number' && resumeSentenceIndex >= 0 && resumeSentenceIndex < exercises.length) {
      setCurrentIndex(resumeSentenceIndex)
      setResumeSentenceIndex(undefined)
    }
  }, [exercises, resumeSentenceId, resumeSentenceIndex])

  // Trạng thái nhập liệu & IME (Tách biệt inputValue thô trên ô gõ và committedInput đã xác nhận)
  const [inputValue, setInputValue] = useState('')
  const [committedInput, setCommittedInput] = useState('')
  const [isComposing, setIsComposing] = useState(false)
  const [compositionText, setCompositionText] = useState('')
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null)
  const activeCharRef = useRef<HTMLSpanElement | null>(null)

  // State Machine cho phím Enter & kiểm tra câu (typing -> checking -> correct/incorrect -> transitioning)
  type PracticeStatus = 'typing' | 'checking' | 'correct' | 'incorrect' | 'transitioning'
  const [practiceStatus, setPracticeStatus] = useState<PracticeStatus>('typing')
  const practiceStatusRef = useRef<PracticeStatus>('typing')
  const updatePracticeStatus = useCallback((s: PracticeStatus) => {
    practiceStatusRef.current = s
    setPracticeStatus(s)
  }, [])

  // Cờ chặn phím Enter xác nhận ứng viên IME không kích hoạt kiểm tra
  const justEndedCompositionRef = useRef<boolean>(false)
  const justEndedCompositionTimerRef = useRef<NodeJS.Timeout | null>(null)

  // Dọn dẹp timer khi component unmount
  useEffect(() => {
    return () => {
      if (justEndedCompositionTimerRef.current) {
        clearTimeout(justEndedCompositionTimerRef.current)
      }
    }
  }, [])

  // Thời gian & Trạng thái luyện tập
  const [isStarted, setIsStarted] = useState(false)
  const [isCompleted, setIsCompleted] = useState(false)
  const [elapsedSeconds, setElapsedSeconds] = useState(0)
  const timerRef = useRef<NodeJS.Timeout | null>(null)

  // Tùy chọn hiển thị
  const [preferences, setPreferences] = useState<TypingPreferences>({
    showPinyin: true,
    showMeaning: true,
    hideHanzi: false,
    normalizePunctuation: true,
    soundEffects: true,
    autoSpeakNext: true,
    speakOnType: true,
  })

  // Thống kê & Lịch sử
  const [stats, setStats] = useState<TypingStats | null>(null)
  const [showHistoryModal, setShowHistoryModal] = useState(false)
  const [historyList, setHistoryList] = useState<TypingSession[]>([])

  // TTS State cho chức năng Luyện đánh máy
  const [speechStatus, setSpeechStatus] = useState<'idle' | 'playing' | 'paused'>('idle')
  const speechStatusRef = useRef<'idle' | 'playing' | 'paused'>('idle')
  const [speakingSentenceIndex, setSpeakingSentenceIndex] = useState<number | null>(null)
  const [speechHighlightRange, setSpeechHighlightRange] = useState<{ startCp: number; endCp: number } | null>(null)
  const [audioSentenceIndex, setAudioSentenceIndex] = useState<number>(0)
  const [isAudioFinished, setIsAudioFinished] = useState<boolean>(false)
  const audioSentenceIndexRef = useRef<number>(0)
  useEffect(() => {
    audioSentenceIndexRef.current = audioSentenceIndex
  }, [audioSentenceIndex])
  const utteranceIdRef = useRef<number>(0)
  const activeUtteranceRef = useRef<SpeechSynthesisUtterance | null>(null)
  const keepAliveIntervalRef = useRef<NodeJS.Timeout | null>(null)
  const boundaryFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pausedUtf16OffsetRef = useRef<number>(0)
  const resumeModeRef = useRef<'all' | 'sentence'>('all')
  const lastCommittedTextRef = useRef<string>('')
  const lastCommittedCpLenRef = useRef<number>(0)
  const isComposingRef = useRef<boolean>(false)
  const [readingMode, setReadingMode] = useState<'all' | 'sentence' | null>(null)
  const readingModeRef = useRef<'all' | 'sentence' | null>(null)
  const [speechRate, setSpeechRate] = useState<number>(1.0)
  const speechRateRef = useRef<number>(1.0)
  const [selectedVoiceURI, setSelectedVoiceURI] = useState<string>('')
  const selectedVoiceURIRef = useRef<string>('')
  const [availableVoices, setAvailableVoices] = useState<SpeechSynthesisVoice[]>([])
  const activeCardRef = useRef<HTMLDivElement | null>(null)
  const [displayMode, setDisplayMode] = useState<TypingDisplayMode>('sentence_cards')
  const [hasVoiceWarning, setHasVoiceWarning] = useState<boolean>(false)
  const autoSpeakNextRef = useRef<boolean>(true)
  const lastAutoSpokenExerciseIdRef = useRef<string | null>(null)

  // Cơ chế KeepAlive cho trình duyệt Chromium (ngăn ngắt âm thanh sau 15 giây)
  const clearKeepAlive = useCallback(() => {
    if (keepAliveIntervalRef.current) {
      clearInterval(keepAliveIntervalRef.current)
      keepAliveIntervalRef.current = null
    }
  }, [])

  const startKeepAlive = useCallback(() => {
    clearKeepAlive()
    if (typeof window === 'undefined' || !window.speechSynthesis) return
    keepAliveIntervalRef.current = setInterval(() => {
      if (window.speechSynthesis.speaking) {
        window.speechSynthesis.pause()
        window.speechSynthesis.resume()
      } else {
        clearKeepAlive()
      }
    }, 10000)
  }, [clearKeepAlive])

  // Tải cài đặt & thống kê từ localStorage
  useEffect(() => {
    const p = getTypingPreferences()
    setPreferences(p)
    const activeRate = p.speechRate || ttsEngine.getRate()
    setSpeechRate(activeRate)
    speechRateRef.current = activeRate
    if (p.preferredVoiceURI) {
      setSelectedVoiceURI(p.preferredVoiceURI)
      selectedVoiceURIRef.current = p.preferredVoiceURI
      ttsEngine.setVoiceURI(p.preferredVoiceURI)
    }
    if (p.autoSpeakNext !== undefined) {
      autoSpeakNextRef.current = p.autoSpeakNext
    }
    setStats(getTypingStats())
    setHistoryList(getTypingHistory())
  }, [])

  // Khởi tạo danh sách giọng đọc tiếng Trung an toàn
  useEffect(() => {
    if (typeof window === 'undefined' || !window.speechSynthesis) return
    const updateVoices = () => {
      const v = getChineseVoices()
      setAvailableVoices(v)
      setHasVoiceWarning(v.length === 0)
      if (v.length > 0 && !selectedVoiceURIRef.current) {
        setSelectedVoiceURI(v[0].voiceURI)
        selectedVoiceURIRef.current = v[0].voiceURI
        ttsEngine.setVoiceURI(v[0].voiceURI)
      }
    }
    updateVoices()
    try {
      window.speechSynthesis.addEventListener('voiceschanged', updateVoices)
    } catch {
      if (window.speechSynthesis.onvoiceschanged !== undefined) {
        window.speechSynthesis.onvoiceschanged = updateVoices
      }
    }
    return () => {
      if (typeof window !== 'undefined' && window.speechSynthesis) {
        try {
          window.speechSynthesis.removeEventListener('voiceschanged', updateVoices)
        } catch {}
      }
    }
  }, [])

  // Chuẩn hóa văn bản mục tiêu trước khi lưu/render/TTS & lập bản đồ ký tự Unicode (Array.from)
  const cleanedTargetText = useMemo(
    () => sanitizeTargetText(currentExercise?.hanzi || ''),
    [currentExercise?.hanzi]
  )
  const indexedTarget = useMemo(() => buildIndexedChars(cleanedTargetText), [cleanedTargetText])

  const cleanedTargetTextRef = useRef<string>(cleanedTargetText)
  const indexedTargetRef = useRef(indexedTarget)
  useEffect(() => {
    cleanedTargetTextRef.current = cleanedTargetText
    indexedTargetRef.current = indexedTarget
  }, [cleanedTargetText, indexedTarget])

  // Mô hình câu & từ thống nhất trên cleanedTargetText (phục vụ cả 2 chế độ hiển thị, Diffing và TTS)
  const unifiedData = useMemo(
    () =>
      buildUnifiedTypingSentences(cleanedTargetText, {
        presetPinyin: currentExercise?.pinyin,
        overallMeaning: currentExercise?.meaning,
      }),
    [cleanedTargetText, currentExercise?.pinyin, currentExercise?.meaning]
  )
  const unifiedSentences = unifiedData.sentences

  const chineseSentences: ChineseSentenceItem[] = useMemo(
    () =>
      unifiedSentences.map((s) => ({
        index: s.index,
        startIndex: s.startIndex,
        endIndex: s.endIndex,
        text: s.chinese,
      })),
    [unifiedSentences]
  )

  // Phân đoạn từ tiếng Trung & đồng bộ Pinyin trên chuỗi đã chuẩn hóa
  const exerciseWordTokens = useMemo(() => {
    if (!cleanedTargetText) return []
    return segmentAndAlignChinese(cleanedTargetText, currentExercise?.pinyin || '')
  }, [cleanedTargetText, currentExercise?.pinyin])

  // Refs đồng bộ thời gian thực để triệt tiêu 100% lỗi stale closure
  const unifiedSentencesRef = useRef<UnifiedTypingSentence[]>([])
  useEffect(() => {
    unifiedSentencesRef.current = unifiedSentences
  }, [unifiedSentences])

  const chineseSentencesRef = useRef<ChineseSentenceItem[]>([])
  useEffect(() => {
    chineseSentencesRef.current = chineseSentences
  }, [chineseSentences])

  const exerciseWordTokensRef = useRef<ChineseWordToken[]>([])
  useEffect(() => {
    exerciseWordTokensRef.current = exerciseWordTokens
  }, [exerciseWordTokens])

  const currentCardEpochRef = useRef<number>(0)
  const autoSpeakTimerRef = useRef<NodeJS.Timeout | null>(null)

  const clearAutoSpeakTimer = useCallback(() => {
    if (autoSpeakTimerRef.current) {
      clearTimeout(autoSpeakTimerRef.current)
      autoSpeakTimerRef.current = null
    }
  }, [])

  const committedCpLen = useMemo(() => Array.from(committedInput).length, [committedInput])

  // Chỉ số câu đang gõ dựa theo committedInput (không nhảy khi đang compose IME)
  const currentTypingSentenceIndex = useMemo(() => {
    return findSentenceIndexByCp(unifiedSentences, committedCpLen)
  }, [unifiedSentences, committedCpLen])

  // Reset câu audio khi đổi bài hoặc đổi câu tập
  useEffect(() => {
    setAudioSentenceIndex(0)
    setIsAudioFinished(false)
    pausedUtf16OffsetRef.current = 0
  }, [currentExercise?.id, currentIndex])

  // Đồng bộ audioSentenceIndex theo tiến trình gõ phím khi âm thanh đang nghỉ
  useEffect(() => {
    if (speechStatus === 'idle') {
      setAudioSentenceIndex(currentTypingSentenceIndex)
      setIsAudioFinished(false)
    }
  }, [currentTypingSentenceIndex, speechStatus])

  // Hủy hàng đợi phần cứng Web Speech API và timer
  const cancelSpeechHardware = useCallback(() => {
    clearAutoSpeakTimer()
    clearKeepAlive()
    if (boundaryFallbackTimerRef.current) {
      clearTimeout(boundaryFallbackTimerRef.current)
      boundaryFallbackTimerRef.current = null
    }
    setSentenceTTSActive(false)
    utteranceIdRef.current++

    if (activeUtteranceRef.current) {
      releaseUtterance(activeUtteranceRef.current)
      activeUtteranceRef.current = null
    }

    if (typeof window !== 'undefined' && window.speechSynthesis) {
      try {
        window.speechSynthesis.cancel()
      } catch {}
    }
    ttsEngine.stop()
  }, [clearAutoSpeakTimer, clearKeepAlive])

  // Dừng phát âm thanh ngay lập tức và giải phóng toàn bộ tài nguyên
  const stopSpeech = useCallback(() => {
    currentCardEpochRef.current++
    cancelSpeechHardware()
    pausedUtf16OffsetRef.current = 0
    speechStatusRef.current = 'idle'
    setSpeechStatus('idle')
    setSpeakingSentenceIndex(null)
    setSpeechHighlightRange(null)
    setReadingMode(null)
    readingModeRef.current = null
  }, [cancelSpeechHardware])

  // Dọn dẹp âm thanh khi unmount, đổi trang hoặc rời trình duyệt
  useEffect(() => {
    const handleStopAll = () => {
      stopSpeech()
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('app:stop-all-audio', handleStopAll)
      window.addEventListener('beforeunload', handleStopAll)
      window.addEventListener('pagehide', handleStopAll)
    }
    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('app:stop-all-audio', handleStopAll)
        window.removeEventListener('beforeunload', handleStopAll)
        window.removeEventListener('pagehide', handleStopAll)
      }
      stopSpeech()
    }
  }, [stopSpeech])

  // Phát âm sử dụng chuỗi cleanedTargetText đồng bộ 1-1 charIndex/charLength & sentence fallback
  const startSpeechUtterance = useCallback(
    (options: {
      mode: 'all' | 'sentence'
      startUtf16Offset?: number
      targetSentenceIdx?: number
      customTargetText?: string
      customSentences?: ChineseSentenceItem[]
      expectedEpoch?: number
      isAutoSpeak?: boolean
      onSpeechStarted?: () => void
    }) => {
      if (typeof window === 'undefined' || !window.speechSynthesis) return

      if (options.expectedEpoch !== undefined && options.expectedEpoch !== currentCardEpochRef.current) {
        return
      }

      const fullText = options.customTargetText ?? cleanedTargetTextRef.current
      const list = options.customSentences ?? chineseSentencesRef.current
      if (!fullText || !list || list.length === 0) {
        stopSpeech()
        return
      }

      const mode = options.mode
      let startUtf16Offset = Math.max(0, options.startUtf16Offset ?? 0)
      let textToSpeak = fullText
      let activeSentenceIdx = 0

      if (mode === 'sentence') {
        const idx = options.targetSentenceIdx ?? 0
        const item = list[idx]
        if (!item) {
          stopSpeech()
          return
        }
        activeSentenceIdx = idx
        startUtf16Offset = item.startIndex
        textToSpeak = fullText.slice(item.startIndex, item.endIndex)
      } else {
        if (startUtf16Offset >= fullText.length) startUtf16Offset = 0
        textToSpeak = startUtf16Offset === 0 ? fullText : fullText.slice(startUtf16Offset)
        const foundIdx = list.findIndex((s) => startUtf16Offset >= s.startIndex && startUtf16Offset < s.endIndex)
        activeSentenceIdx = foundIdx !== -1 ? foundIdx : 0
      }

      if (!textToSpeak.trim()) {
        stopSpeech()
        return
      }

      const thisEpoch = options.expectedEpoch ?? currentCardEpochRef.current
      const hadHardwareSpeech = Boolean(window.speechSynthesis.speaking || window.speechSynthesis.pending)
      // Hủy mọi âm thanh cũ bằng speechSynthesis.cancel() trước khi phát mới
      cancelSpeechHardware()
      setSentenceTTSActive(true)

      const currentUtteranceId = utteranceIdRef.current
      const targetIndexMap = options.customTargetText ? buildIndexedChars(options.customTargetText) : indexedTargetRef.current

      pausedUtf16OffsetRef.current = startUtf16Offset
      readingModeRef.current = mode
      resumeModeRef.current = mode
      speechStatusRef.current = 'playing'
      setReadingMode(mode)
      setAudioSentenceIndex(activeSentenceIdx)
      setSpeakingSentenceIndex(activeSentenceIdx)
      setSpeechStatus('playing')

      const initSentence = list[activeSentenceIdx]
      if (initSentence) {
        setSpeechHighlightRange(
          targetIndexMap.utf16RangeToCpRange(
            initSentence.startIndex,
            Math.max(1, initSentence.endIndex - initSentence.startIndex)
          )
        )
      } else {
        setSpeechHighlightRange(null)
      }

      const dispatchUtterance = () => {
        if (currentUtteranceId !== utteranceIdRef.current) return
        if (thisEpoch !== currentCardEpochRef.current) return

        try {
          const utterance = new SpeechSynthesisUtterance(textToSpeak)
          utterance.lang = 'zh-CN'
          utterance.rate = Math.max(0.5, Math.min(2.0, speechRateRef.current || 1.0))

          const voices = getChineseVoices()
          const voice =
            voices.find((v) => v.voiceURI === selectedVoiceURIRef.current) || voices[0]
          if (voice) utterance.voice = voice

          activeUtteranceRef.current = utterance
          retainUtterance(utterance)

          let boundaryCount = 0

          utterance.onstart = () => {
            if (currentUtteranceId !== utteranceIdRef.current) return
            if (thisEpoch !== currentCardEpochRef.current) return
            options.onSpeechStarted?.()
            speechStatusRef.current = 'playing'
            setSpeechStatus('playing')
            startKeepAlive()

            boundaryFallbackTimerRef.current = setTimeout(() => {
              if (currentUtteranceId !== utteranceIdRef.current) return
              if (thisEpoch !== currentCardEpochRef.current) return
              if (boundaryCount <= 1 && textToSpeak.length > 2) {
                const s = list[activeSentenceIdx]
                if (s) {
                  setSpeechHighlightRange(
                    targetIndexMap.utf16RangeToCpRange(
                      s.startIndex,
                      Math.max(1, s.endIndex - s.startIndex)
                    )
                  )
                }
              }
            }, 650)
          }

          utterance.onboundary = (event) => {
            if (currentUtteranceId !== utteranceIdRef.current) return
            if (thisEpoch !== currentCardEpochRef.current) return

            boundaryCount++
            const localCharIndex = typeof event.charIndex === 'number' && event.charIndex >= 0 ? event.charIndex : 0
            const charLength =
              typeof event.charLength === 'number' && event.charLength > 0 ? event.charLength : 1
            const globalUtf16Start = startUtf16Offset + localCharIndex
            pausedUtf16OffsetRef.current = globalUtf16Start

            const matchedSent =
              list.find((s) => globalUtf16Start >= s.startIndex && globalUtf16Start < s.endIndex) ||
              list.find((s) => globalUtf16Start < s.endIndex) ||
              list[activeSentenceIdx]

            if (matchedSent) {
              setSpeakingSentenceIndex((prev) => (prev === matchedSent.index ? prev : matchedSent.index))
              setAudioSentenceIndex((prev) => (prev === matchedSent.index ? prev : matchedSent.index))
            }

            if (event.name === 'sentence' && matchedSent) {
              setSpeechHighlightRange(
                targetIndexMap.utf16RangeToCpRange(
                  matchedSent.startIndex,
                  Math.max(1, matchedSent.endIndex - matchedSent.startIndex)
                )
              )
              return
            }

            setSpeechHighlightRange(
              targetIndexMap.utf16RangeToCpRange(globalUtf16Start, charLength)
            )
          }

          utterance.onend = () => {
            if (boundaryFallbackTimerRef.current) {
              clearTimeout(boundaryFallbackTimerRef.current)
              boundaryFallbackTimerRef.current = null
            }
            releaseUtterance(utterance)
            if (activeUtteranceRef.current === utterance) {
              activeUtteranceRef.current = null
            }
            clearKeepAlive()

            if (currentUtteranceId !== utteranceIdRef.current) return
            if (thisEpoch !== currentCardEpochRef.current) return

            setSpeechHighlightRange(null)

            if (readingModeRef.current === 'sentence' && list.length > 0) {
              if (activeSentenceIdx + 1 < list.length) {
                setAudioSentenceIndex(activeSentenceIdx + 1)
                if (autoSpeakNextRef.current) {
                  pausedUtf16OffsetRef.current = list[activeSentenceIdx + 1].startIndex
                  startSpeechUtterance({
                    mode: 'sentence',
                    targetSentenceIdx: activeSentenceIdx + 1,
                    customTargetText: fullText,
                    customSentences: list,
                    expectedEpoch: thisEpoch,
                  })
                  return
                }
              } else {
                setAudioSentenceIndex(activeSentenceIdx)
                setIsAudioFinished(true)
              }
            } else if (readingModeRef.current === 'all') {
              if (list.length > 0) {
                setAudioSentenceIndex(list.length - 1)
              }
              setIsAudioFinished(true)
            }

            pausedUtf16OffsetRef.current = 0
            setSpeakingSentenceIndex(null)
            setReadingMode(null)
            readingModeRef.current = null
            speechStatusRef.current = 'idle'
            setSpeechStatus('idle')
            setSentenceTTSActive(false)
          }

          utterance.onerror = (e) => {
            if (boundaryFallbackTimerRef.current) {
              clearTimeout(boundaryFallbackTimerRef.current)
              boundaryFallbackTimerRef.current = null
            }
            releaseUtterance(utterance)
            if (activeUtteranceRef.current === utterance) {
              activeUtteranceRef.current = null
            }
            clearKeepAlive()

            if (currentUtteranceId !== utteranceIdRef.current) return
            if (thisEpoch !== currentCardEpochRef.current) return

            if (e.error !== 'interrupted' && e.error !== 'canceled') {
              console.warn('SpeechSynthesis error:', e.error)
            }
            if (options.isAutoSpeak) {
              lastAutoSpokenExerciseIdRef.current = null
            }
            // Luôn dọn trạng thái khi utterance hiện hành dừng bất ngờ để tránh kẹt cờ sentenceTTSActive
            stopSpeech()
          }

          if (window.speechSynthesis.paused) {
            try {
              window.speechSynthesis.resume()
            } catch {}
          }

          window.speechSynthesis.speak(utterance)
        } catch (err) {
          console.error('Lỗi khi kích hoạt startSpeechUtterance:', err)
          if (options.isAutoSpeak) {
            lastAutoSpokenExerciseIdRef.current = null
          }
          stopSpeech()
        }
      }

      if (hadHardwareSpeech) {
        // Độ trễ vi mô (25ms) sau cancel() để triệt tiêu Race Condition trong audio driver
        setTimeout(dispatchUtterance, 25)
      } else {
        // Gọi trực tiếp khi hàng đợi trống để bảo toàn user gesture trên iOS / Mobile browser
        dispatchUtterance()
      }
    },
    [cancelSpeechHardware, stopSpeech, clearKeepAlive, startKeepAlive]
  )

  // Mở khóa âm thanh nếu trình duyệt yêu cầu tương tác đầu tiên của người dùng (Autoplay Policy)
  useEffect(() => {
    if (typeof window === 'undefined') return
    const unlockSpeech = () => {
      if (window.speechSynthesis && window.speechSynthesis.paused) {
        window.speechSynthesis.resume()
      }
      getAudioContext()
    }

    window.addEventListener('pointerdown', unlockSpeech, { once: true })
    window.addEventListener('keydown', unlockSpeech, { once: true })
    return () => {
      window.removeEventListener('pointerdown', unlockSpeech)
      window.removeEventListener('keydown', unlockSpeech)
    }
  }, [])

  // Tự động phát âm thanh khi hiển thị câu/đoạn tiếng Trung mới
  useEffect(() => {
    if (!preferences.autoSpeakNext || !currentExercise?.id || !cleanedTargetText) {
      return
    }

    if (lastAutoSpokenExerciseIdRef.current === currentExercise.id) {
      return
    }

    const spokenExerciseId = currentExercise.id

    stopSpeech()
    const thisEpoch = ++currentCardEpochRef.current
    clearAutoSpeakTimer()

    const targetSentences = extractChineseSentences(cleanedTargetText)
    const targetTokens = segmentAndAlignChinese(cleanedTargetText, currentExercise.pinyin || '')

    chineseSentencesRef.current = targetSentences
    exerciseWordTokensRef.current = targetTokens

    autoSpeakTimerRef.current = setTimeout(() => {
      if (thisEpoch !== currentCardEpochRef.current) return
      startSpeechUtterance({
        mode: 'all',
        startUtf16Offset: 0,
        customTargetText: cleanedTargetText,
        customSentences: targetSentences,
        expectedEpoch: thisEpoch,
        isAutoSpeak: true,
        onSpeechStarted: () => {
          lastAutoSpokenExerciseIdRef.current = spokenExerciseId
        },
      })
    }, 120)

    return () => {
      clearAutoSpeakTimer()
    }
  }, [
    currentExercise?.id,
    cleanedTargetText,
    currentExercise?.pinyin,
    exerciseEpoch,
    preferences.autoSpeakNext,
    clearAutoSpeakTimer,
    stopSpeech,
    startSpeechUtterance,
  ])

  const handlePlayAll = useCallback(() => {
    clearAutoSpeakTimer()
    if (!cleanedTargetTextRef.current) return
    if (availableVoices.length === 0 && typeof window !== 'undefined' && window.speechSynthesis) {
      const v = getChineseVoices()
      if (v.length === 0) {
        toast.warning(
          'Thiết bị chưa tìm thấy giọng đọc tiếng Trung (zh-CN). Vui lòng thêm giọng tiếng Trung trong cài đặt thiết bị.'
        )
      }
    }
    const thisEpoch = ++currentCardEpochRef.current
    setIsAudioFinished(false)
    setAudioSentenceIndex(0)
    pausedUtf16OffsetRef.current = 0
    startSpeechUtterance({
      mode: 'all',
      startUtf16Offset: 0,
      expectedEpoch: thisEpoch,
    })
  }, [availableVoices, startSpeechUtterance, clearAutoSpeakTimer])

  const handlePlaySentenceAtIndex = useCallback(
    (sentenceIdx: number) => {
      clearAutoSpeakTimer()
      const list = chineseSentencesRef.current
      if (list.length === 0) return

      const clampedIdx = Math.min(Math.max(0, sentenceIdx), list.length - 1)
      const thisEpoch = ++currentCardEpochRef.current
      setIsAudioFinished(false)
      setAudioSentenceIndex(clampedIdx)
      startSpeechUtterance({
        mode: 'sentence',
        targetSentenceIdx: clampedIdx,
        expectedEpoch: thisEpoch,
      })
    },
    [startSpeechUtterance, clearAutoSpeakTimer]
  )

  const handlePlayCurrentSentence = useCallback(() => {
    clearAutoSpeakTimer()
    const list = chineseSentencesRef.current
    if (list.length === 0) return

    const thisEpoch = ++currentCardEpochRef.current
    setIsAudioFinished(false)
    const targetIdx = Math.min(Math.max(0, audioSentenceIndexRef.current), list.length - 1)
    startSpeechUtterance({
      mode: 'sentence',
      targetSentenceIdx: targetIdx,
      expectedEpoch: thisEpoch,
    })
  }, [startSpeechUtterance, clearAutoSpeakTimer])

  const handlePrevSentenceAudio = useCallback(() => {
    const list = chineseSentencesRef.current
    if (list.length <= 1) return
    const prevIdx = Math.max(0, audioSentenceIndex - 1)
    setAudioSentenceIndex(prevIdx)
    setIsAudioFinished(false)

    if (speechStatus === 'playing' && readingMode === 'sentence') {
      const thisEpoch = ++currentCardEpochRef.current
      startSpeechUtterance({ mode: 'sentence', targetSentenceIdx: prevIdx, expectedEpoch: thisEpoch })
    }
  }, [audioSentenceIndex, speechStatus, readingMode, startSpeechUtterance])

  const handleNextSentenceAudio = useCallback(() => {
    const list = chineseSentencesRef.current
    if (list.length <= 1) return
    const nextIdx = Math.min(list.length - 1, audioSentenceIndex + 1)
    setAudioSentenceIndex(nextIdx)
    setIsAudioFinished(false)

    if (speechStatus === 'playing' && readingMode === 'sentence') {
      const thisEpoch = ++currentCardEpochRef.current
      startSpeechUtterance({ mode: 'sentence', targetSentenceIdx: nextIdx, expectedEpoch: thisEpoch })
    }
  }, [audioSentenceIndex, speechStatus, readingMode, startSpeechUtterance])

  // Tạm dừng: Gọi cancel() để tránh chồng chéo / treo audio engine
  const handlePauseSpeech = useCallback(() => {
    resumeModeRef.current = readingModeRef.current || 'all'
    cancelSpeechHardware()
    speechStatusRef.current = 'paused'
    setSpeechStatus('paused')
    setSpeechHighlightRange(null)
  }, [cancelSpeechHardware])

  const handleResumeSpeech = useCallback(() => {
    const thisEpoch = ++currentCardEpochRef.current
    const modeToResume = resumeModeRef.current || 'all'
    if (modeToResume === 'all') {
      startSpeechUtterance({
        mode: 'all',
        startUtf16Offset: pausedUtf16OffsetRef.current,
        expectedEpoch: thisEpoch,
      })
    } else {
      startSpeechUtterance({
        mode: 'sentence',
        targetSentenceIdx: speakingSentenceIndex ?? audioSentenceIndexRef.current,
        expectedEpoch: thisEpoch,
      })
    }
  }, [speakingSentenceIndex, startSpeechUtterance])

  const handleRateChange = (rate: number) => {
    setSpeechRate(rate)
    speechRateRef.current = rate
    ttsEngine.setRate(rate as any)
    const updated = { ...preferences, speechRate: rate }
    setPreferences(updated)
    saveTypingPreferences(updated)

    if (speechStatus === 'playing') {
      startSpeechUtterance({
        mode: readingModeRef.current || 'all',
        startUtf16Offset: pausedUtf16OffsetRef.current,
        targetSentenceIdx: speakingSentenceIndex ?? audioSentenceIndexRef.current,
        expectedEpoch: currentCardEpochRef.current,
      })
    }
  }

  const handleVoiceChange = (uri: string) => {
    setSelectedVoiceURI(uri)
    selectedVoiceURIRef.current = uri
    ttsEngine.setVoiceURI(uri)
    const updated = { ...preferences, preferredVoiceURI: uri }
    setPreferences(updated)
    saveTypingPreferences(updated)

    if (speechStatus === 'playing') {
      startSpeechUtterance({
        mode: readingModeRef.current || 'all',
        startUtf16Offset: pausedUtf16OffsetRef.current,
        targetSentenceIdx: speakingSentenceIndex ?? audioSentenceIndexRef.current,
        expectedEpoch: currentCardEpochRef.current,
      })
    }
  }

  const handleToggleTypingSound = () => {
    const nextVal = !preferences.soundEffects
    const updated = { ...preferences, soundEffects: nextVal, typingSoundEnabled: nextVal }
    setPreferences(updated)
    saveTypingPreferences(updated)
  }

  const handleToggleSpeakOnType = () => {
    const nextVal = !(preferences.speakOnType !== false)
    updatePref('speakOnType', nextVal)
  }

  const handleToggleAutoSpeakNext = () => {
    const nextVal = !preferences.autoSpeakNext
    autoSpeakNextRef.current = nextVal
    const updated = { ...preferences, autoSpeakNext: nextVal }
    setPreferences(updated)
    saveTypingPreferences(updated)
    if (nextVal) {
      lastAutoSpokenExerciseIdRef.current = null
    } else {
      stopSpeech()
    }
  }

  // Đổi chế độ hiển thị văn bản mẫu (Từng câu vs Cả đoạn dài) mà vẫn bảo toàn 100% nội dung đang gõ & audio đang phát
  const handleSwitchDisplayMode = useCallback(
    (nextMode: TypingDisplayMode) => {
      if (nextMode === displayMode) return
      cancelSpeechHardware()
      setDisplayMode(nextMode)
      if (speechStatusRef.current === 'playing') {
        startSpeechUtterance({
          mode: readingModeRef.current || 'all',
          startUtf16Offset: pausedUtf16OffsetRef.current,
          targetSentenceIdx: audioSentenceIndexRef.current,
          expectedEpoch: currentCardEpochRef.current,
        })
      }
    },
    [displayMode, cancelSpeechHardware, startSpeechUtterance]
  )

  // Reset khi đổi chế độ hoặc đổi bài
  const resetExercise = useCallback(() => {
    stopSpeech()
    lastCommittedTextRef.current = ''
    lastCommittedCpLenRef.current = 0
    isComposingRef.current = false
    setInputValue('')
    setCommittedInput('')
    updatePracticeStatus('typing')
    justEndedCompositionRef.current = false
    setIsComposing(false)
    setCompositionText('')
    setIsStarted(false)
    setIsCompleted(false)
    setElapsedSeconds(0)
    setAudioSentenceIndex(0)
    setIsAudioFinished(false)
    if (timerRef.current) clearInterval(timerRef.current)
    // Chỉ tự động focus bàn phím trên desktop/tablet để tránh giật bàn phím ảo trên mobile
    if (typeof window !== 'undefined' && window.innerWidth >= 768) {
      setTimeout(() => inputRef.current?.focus(), 50)
    }
  }, [stopSpeech, updatePracticeStatus])

  // Tự động nạp câu đầu tiên khi nhận từ vựng mục tiêu từ URL hoặc khi danh sách bài tập thay đổi
  useEffect(() => {
    if (urlWord || urlVocabId) {
      setCurrentIndex(0)
      resetExercise()
    }
  }, [urlWord, urlVocabId, resetExercise])

  useEffect(() => {
    if (currentIndex >= exercises.length && exercises.length > 0) {
      setCurrentIndex(0)
      resetExercise()
    }
  }, [exercises.length, currentIndex, resetExercise])

  // Xử lý khi nhấn nút "Tiếp tục học →" từ Thẻ Tiếp tục học của Nghe & Gõ
  const handleResumeVisualLatest = useCallback((p: TypingProgressDTO) => {
    if (['sentence', 'paragraph', 'hsk', 'vocabulary'].includes(p.mode as any)) {
      setMode(p.mode as any)
    }
    if (p.hskLevel) setHskLevel(p.hskLevel)
    if (p.lessonId) setSelectedLessonId(p.lessonId)
    if (typeof p.currentSentenceIndex === 'number') {
      setCurrentIndex(p.currentSentenceIndex)
      setResumeSentenceIndex(p.currentSentenceIndex)
    }
    if (p.currentQuestionId) {
      setResumeSentenceId(p.currentQuestionId)
    } else if (p.exerciseId) {
      setResumeSentenceId(p.exerciseId)
    }
    setLatestVisualProgress(null)
    setShowResumeBanner(false)
    toast.success('Đang khôi phục vị trí học tiếp...', { duration: 2500 })
    setTimeout(() => inputRef.current?.focus(), 100)
  }, [])

  // Xử lý khi muốn bắt đầu lại bài học gần nhất từ đầu cho Nghe & Gõ
  const handleRestartVisualLatest = useCallback(async (p: TypingProgressDTO) => {
    if (isLoggedIn) {
      await resetTypingProgressAction(p.mode, p.exerciseId)
    }
    resetLocalTypingProgress(p.mode, p.exerciseId)
    setLatestVisualProgress(null)
    setShowResumeBanner(false)
    setCurrentIndex(0)
    resetExercise()
    toast.info('Đã đặt lại tiến độ bài học về câu đầu tiên.')
    setTimeout(() => inputRef.current?.focus(), 100)
  }, [isLoggedIn, resetExercise])

  // Chuyển bài khi đổi bộ lọc
  useEffect(() => {
    lastAutoSpokenExerciseIdRef.current = null
    setExerciseEpoch((prev) => prev + 1)
    if (!resumeSentenceId && resumeSentenceIndex === undefined) {
      setCurrentIndex(0)
    }
    resetExercise()
  }, [mode, levelFilter, categoryFilter, hskLevel, selectedLessonId, onlyUnlearnedFilter, resetExercise, resumeSentenceId, resumeSentenceIndex])

  // Làm mới số lượng câu sai cần ôn (chỉ đếm câu sai thuộc chế độ Nghe & Gõ: practiceType = 'listen')
  const refreshMistakeCount = useCallback(async () => {
    if (isLoggedIn) {
      try {
        const res = await getTypingMistakesAction({ practiceType: 'listen' })
        if (res.success && res.mistakes) {
          setMistakeCount(res.mistakes.filter((m) => m.reviewStatus !== 'mastered').length)
          return
        }
      } catch {}
    }
    if (typeof getLocalTypingMistakes === 'function') {
      try {
        const localList = getLocalTypingMistakes({ practiceType: 'listen' })
        setMistakeCount(localList.filter((m) => m.reviewStatus !== 'mastered').length)
      } catch {}
    }
  }, [isLoggedIn])

  useEffect(() => {
    refreshMistakeCount()
  }, [refreshMistakeCount])

  // Tự động đồng bộ an toàn dữ liệu từ localStorage lên cloud khi đăng nhập
  useEffect(() => {
    if (isLoggedIn && typeof getAllLocalTypingDataForSync === 'function') {
      try {
        const localData = getAllLocalTypingDataForSync()
        if (localData?.progressList?.length > 0 || localData?.mistakeList?.length > 0) {
          syncLocalTypingDataAction(localData).then((res) => {
            if (res.success && typeof clearSyncedLocalData === 'function') {
              clearSyncedLocalData()
              refreshMistakeCount()
            }
          })
        }
      } catch {}
    }
  }, [isLoggedIn, refreshMistakeCount])

  // Tải tiến độ đã lưu khi mở bài học
  useEffect(() => {
    if (!currentExercise?.id) return
    let isCancelled = false
    setShowResumeBanner(false)
    setSavedProgress(null)

    const fetchProgress = async () => {
      if (isLoggedIn) {
        try {
          const res = await getTypingProgressAction(mode, currentExercise.id)
          if (!isCancelled && res.success && res.progress) {
            if (
              res.progress.status === 'in_progress' &&
              (res.progress.completedSentences > 0 || res.progress.currentSentenceIndex > 0)
            ) {
              setSavedProgress(res.progress)
              setShowResumeBanner(true)
              return
            }
          }
        } catch {}
      }

      // Fallback local
      if (typeof getLocalTypingProgress === 'function') {
        try {
          const localP = getLocalTypingProgress(mode, currentExercise.id)
          if (
            !isCancelled &&
            localP &&
            localP.status === 'in_progress' &&
            (localP.completedSentences > 0 || localP.currentSentenceIndex > 0)
          ) {
            setSavedProgress(localP as any)
            setShowResumeBanner(true)
          }
        } catch {}
      }
    }

    fetchProgress()
    return () => {
      isCancelled = true
    }
  }, [currentExercise?.id, mode, isLoggedIn])

  // Xử lý tiếp tục bài học dở dang
  const handleResumeProgress = useCallback(() => {
    if (!savedProgress || !currentExercise) return
    setShowResumeBanner(false)

    const targetSentenceIndex = Math.min(
      savedProgress.currentSentenceIndex,
      Math.max(0, chineseSentences.length - 1)
    )
    const targetSentence = chineseSentences[targetSentenceIndex]

    // Khôi phục bản nháp ký tự nếu có
    const draft = getLocalTypingDraft(mode, currentExercise.id)
    if (
      draft &&
      draft.draftText &&
      draft.draftText.length > (targetSentence ? targetSentence.startIndex : 0)
    ) {
      setInputValue(draft.draftText)
      setCommittedInput(draft.draftText)
      lastCommittedTextRef.current = draft.draftText
      lastCommittedCpLenRef.current = Array.from(draft.draftText).length
    } else if (targetSentence && targetSentence.startIndex > 0) {
      const restoredText = cleanedTargetText.slice(0, targetSentence.startIndex)
      setInputValue(restoredText)
      setCommittedInput(restoredText)
      lastCommittedTextRef.current = restoredText
      lastCommittedCpLenRef.current = Array.from(restoredText).length
    }

    setIsStarted(true)
    setIsCompleted(false)
    toast.success(`Tiếp tục bài học từ câu ${targetSentenceIndex + 1}`)
    setTimeout(() => inputRef.current?.focus(), 100)
  }, [savedProgress, currentExercise, cleanedTargetText, chineseSentences, mode])

  // Xử lý bắt đầu lại bài học từ đầu (không xóa câu sai)
  const handleRestartProgress = useCallback(async () => {
    if (!currentExercise) return
    setShowResumeBanner(false)
    setSavedProgress(null)
    clearLocalTypingDraft(mode, currentExercise.id)
    if (typeof resetLocalTypingProgress === 'function') {
      resetLocalTypingProgress(mode, currentExercise.id)
    }
    if (isLoggedIn) {
      await resetTypingProgressAction(mode, currentExercise.id)
    }
    resetExercise()
    toast.info('Đã bắt đầu lại từ câu 1. Lịch sử câu sai vẫn được bảo lưu an toàn.')
  }, [currentExercise, mode, isLoggedIn, resetExercise])

  // Tự động lưu bản nháp chuỗi ký tự đã xác nhận với debounce 300ms
  const draftDebounceTimerRef = useRef<NodeJS.Timeout | null>(null)
  useEffect(() => {
    if (!currentExercise?.id || isCompleted) return
    if (!committedInput || committedInput.length === 0) return

    if (draftDebounceTimerRef.current) {
      clearTimeout(draftDebounceTimerRef.current)
    }

    draftDebounceTimerRef.current = setTimeout(() => {
      saveLocalTypingDraft(mode, currentExercise.id, currentTypingSentenceIndex, committedInput)
    }, 300)

    return () => {
      if (draftDebounceTimerRef.current) {
        clearTimeout(draftDebounceTimerRef.current)
      }
    }
  }, [committedInput, currentExercise?.id, mode, currentTypingSentenceIndex, isCompleted])

  // Quản lý đồng hồ tính giờ
  useEffect(() => {
    if (isStarted && !isCompleted) {
      timerRef.current = setInterval(() => {
        setElapsedSeconds((prev) => prev + 1)
      }, 1000)
    } else {
      if (timerRef.current) clearInterval(timerRef.current)
    }
    return () => {
      if (timerRef.current) clearInterval(timerRef.current)
    }
  }, [isStarted, isCompleted])

  // Thuật toán so sánh từng ký tự phi trạng thái (Stateless Diffing) trên Unicode code points (Array.from)
  // Chỉ dùng committedInput -> tuyệt đối không nhảy màu/số liệu khi đang gõ Pinyin IME
  const evaluation = useMemo(
    () =>
      evaluateTypingStateless(cleanedTargetText, committedInput, {
        elapsedSeconds,
        strictMode: true,
        normalizePunctuation: preferences.normalizePunctuation,
        isCompleted,
      }),
    [cleanedTargetText, committedInput, elapsedSeconds, preferences.normalizePunctuation, isCompleted]
  )

  // Auto-scroll mượt mà vào ký tự active hoặc thẻ câu active khi chuyển chế độ hiển thị
  useEffect(() => {
    if (!isStarted || isCompleted || practiceMode !== 'visual') return
    const targetEl = activeCharRef.current ?? activeCardRef.current
    targetEl?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [isStarted, isCompleted, practiceMode, evaluation.activeCharIndex, preferences.hideHanzi, displayMode])

  // Hoàn thành bài tập
  const handleFinish = useCallback(() => {
    if (isCompleted || !currentExercise) return
    setIsCompleted(true)
    if (timerRef.current) clearInterval(timerRef.current)
    stopSpeech()

    if (preferences.soundEffects) {
      playTypingSfx('complete')
    }

    // Lưu vào lịch sử luyện tập
    const session: TypingSession = {
      id: Date.now().toString(),
      exerciseId: currentExercise.id,
      date: new Date().toISOString(),
      mode,
      level: currentExercise.level || `HSK ${currentExercise.hskLevel || 1}`,
      timeSeconds: Math.max(elapsedSeconds, 1),
      targetChars: evaluation.totalTargetChars,
      correctChars: evaluation.correctCount,
      errorChars: evaluation.errorCount,
      accuracy: evaluation.accuracy,
      cpm: evaluation.cpm,
    }

    saveTypingSession(session)
    setStats(getTypingStats())
    setHistoryList(getTypingHistory())

    // Ghi nhận câu sai nếu bài có lỗi hoặc chưa gõ đủ ký tự
    if (evaluation.errorCount > 0 || evaluation.committedCharCount < evaluation.totalTargetChars) {
      const mistakeDetails = evaluation.errors.map((e) => ({
        index: e.index,
        expected: e.expected,
        actual: e.actual,
      }))
      const mistakePayload = {
        mode,
        practiceType: 'listen' as const,
        exerciseId: currentExercise.id,
        sentenceIndex: currentTypingSentenceIndex,
        sentenceZh: cleanedTargetText || currentExercise.hanzi,
        pinyin: currentExercise.pinyin,
        meaningVi: currentExercise.meaning,
        lastInputZh: committedInput,
        mistakeDetails,
      }
      if (typeof recordLocalTypingMistake === 'function') {
        recordLocalTypingMistake(mistakePayload)
      }
      if (isLoggedIn) {
        recordTypingMistakeAction(mistakePayload)
      }
      setMistakeCount((prev) => prev + 1)
    }

    // Cập nhật tiến độ hoàn thành bài học
    const finishProgress: TypingProgressDTO = {
      mode,
      exerciseId: currentExercise.id,
      currentSentenceIndex: Math.max(0, chineseSentences.length - 1),
      completedSentences: Math.max(1, chineseSentences.length),
      totalSentences: Math.max(1, chineseSentences.length),
      correctSentences: evaluation.errorCount === 0 ? Math.max(1, chineseSentences.length) : 0,
      errorSentences: evaluation.errorCount > 0 ? 1 : 0,
      lastTypedLength: evaluation.committedCharCount,
      timeSpentSeconds: Math.max(elapsedSeconds, 1),
      status: 'completed',
      hskLevel: mode === 'hsk' ? hskLevel : undefined,
      lessonId: mode === 'hsk' ? (selectedLessonId || undefined) : undefined,
      lessonTitle:
        mode === 'hsk'
          ? selectedLessonId
            ? 'Bài học'
            : `HSK ${hskLevel}`
          : mode === 'sentence'
          ? 'Câu mẫu'
          : mode === 'vocabulary'
          ? `Từ vựng: ${cleanedTargetText || currentExercise.hanzi}`
          : (currentExercise as any).title || 'Đoạn văn',
      currentQuestionId: currentExercise.id,
      currentQuestionText: cleanedTargetText || currentExercise.hanzi,
      practiceMode: 'visual',
    }
    if (typeof saveLocalTypingProgress === 'function') {
      saveLocalTypingProgress(finishProgress as any)
    }
    if (isLoggedIn) {
      saveTypingProgressAction(finishProgress)
    }
    if (currentExercise?.id) {
      clearLocalTypingDraft(mode, currentExercise.id)
    }
  }, [
    isCompleted,
    currentExercise,
    cleanedTargetText,
    stopSpeech,
    preferences.soundEffects,
    mode,
    hskLevel,
    selectedLessonId,
    elapsedSeconds,
    evaluation,
    committedInput,
    currentTypingSentenceIndex,
    chineseSentences,
    isLoggedIn,
  ])

  // Xử lý chuỗi ký tự đã được xác nhận chính thức (từ onCompositionEnd hoặc non-IME onChange)
  const handleCommittedText = useCallback(
    (newVal: string) => {
      if (newVal === lastCommittedTextRef.current) return

      const prevCpLen = lastCommittedCpLenRef.current
      const nextCpChars = Array.from(newVal)
      const nextCpLen = nextCpChars.length

      if (!isStarted && nextCpLen > 0) {
        setIsStarted(true)
      }

      lastCommittedTextRef.current = newVal
      lastCommittedCpLenRef.current = nextCpLen
      setCommittedInput(newVal)

      // 1. Trường hợp người dùng xóa ký tự (Backspace): evaluation stateless tự cập nhật lại màu & đếm số
      if (nextCpLen <= prevCpLen) {
        if (practiceStatusRef.current === 'correct') {
          updatePracticeStatus('typing')
          setIsCompleted(false)
        }
        return
      }

      if (!currentExercise) return

      // 2. Trường hợp có ký tự mới được xác nhận [prevCpLen .. nextCpLen)
      const targetCpChars = indexedTargetRef.current.chars
      let allCorrect = true
      for (let i = prevCpLen; i < nextCpLen; i++) {
        const targetChar = targetCpChars[i]
        if (!targetChar || !isTypingCharMatch(nextCpChars[i], targetChar, preferences.normalizePunctuation)) {
          allCorrect = false
          break
        }
      }

      // Phát âm báo gõ phím nhẹ nhàng
      if (preferences.soundEffects) {
        playTypingSfx(allCorrect ? 'correct' : 'error')
      }

      // Xác định câu vừa hoàn thành theo chỉ số code-point thống nhất `endCp`
      const completedSentence =
        unifiedSentencesRef.current.length > 1
          ? unifiedSentencesRef.current.find(
              (s) => prevCpLen < s.endCp && nextCpLen >= s.endCp
            )
          : undefined

      const shouldAutoSpeakNext = Boolean(
        autoSpeakNextRef.current &&
          completedSentence &&
          completedSentence.index + 1 < unifiedSentencesRef.current.length
      )

      // Phát âm (TTS) chữ Hán vừa được gõ/chọn ngay lập tức (tránh xung đột khi chuẩn bị đọc câu tiếp theo)
      const newlyTypedText = nextCpChars.slice(prevCpLen).join('')
      const isSentenceTTSCurrentlySpeaking = speechStatusRef.current === 'playing'

      if (
        !isSentenceTTSCurrentlySpeaking &&
        !shouldAutoSpeakNext &&
        preferences.speakOnType !== false &&
        newlyTypedText.trim()
      ) {
        speakChineseCharacter(newlyTypedText, selectedVoiceURIRef.current, speechRateRef.current)
      }

      // Tự đọc câu tiếp theo khi gõ xong câu hiện tại nếu bật autoSpeakNext
      if (shouldAutoSpeakNext && completedSentence) {
        startSpeechUtterance({
          mode: 'sentence',
          targetSentenceIdx: completedSentence.index + 1,
          expectedEpoch: currentCardEpochRef.current,
        })
      }

      // Đánh giá và lưu vết câu vừa hoàn thành trong bài nhiều câu (Đoạn văn)
      if (completedSentence) {
        const curSentence = completedSentence
        const targetSentenceChars = Array.from(curSentence.chinese)
        const userSentenceChars = nextCpChars.slice(
          curSentence.startCp,
          Math.min(nextCpLen, curSentence.endCp)
        )

        const sentenceErrors: { index: number; expected: string; actual: string }[] = []
        for (let i = 0; i < targetSentenceChars.length; i++) {
          const tChar = targetSentenceChars[i]
          const uChar = userSentenceChars[i]
          if (!uChar || !isTypingCharMatch(uChar, tChar, preferences.normalizePunctuation)) {
            sentenceErrors.push({
              index: i + 1,
              expected: tChar,
              actual: uChar || '(thiếu)',
            })
          }
        }

        const isSentenceValid = sentenceErrors.length === 0 && userSentenceChars.length >= targetSentenceChars.length

        if (!isSentenceValid) {
          const mistakePayload = {
            mode,
            practiceType: 'listen' as const,
            exerciseId: currentExercise.id,
            sentenceIndex: curSentence.index,
            sentenceZh: curSentence.chinese,
            pinyin: curSentence.pinyin || currentExercise.pinyin,
            meaningVi: curSentence.meaning_vi || currentExercise.meaning,
            lastInputZh: userSentenceChars.join(''),
            mistakeDetails: sentenceErrors,
          }
          if (typeof recordLocalTypingMistake === 'function') {
            recordLocalTypingMistake(mistakePayload)
          }
          if (isLoggedIn) {
            recordTypingMistakeAction(mistakePayload)
          }
          setMistakeCount((prev) => prev + 1)
        }

        // Lưu tiến độ câu đang học
        const isLastSentence = curSentence.index + 1 >= unifiedSentencesRef.current.length
        const progressPayload: TypingProgressDTO = {
          mode,
          exerciseId: currentExercise.id,
          currentSentenceIndex: isLastSentence ? curSentence.index : curSentence.index + 1,
          completedSentences: curSentence.index + 1,
          totalSentences: unifiedSentencesRef.current.length,
          correctSentences: 0,
          errorSentences: 0,
          lastTypedLength: nextCpLen,
          timeSpentSeconds: elapsedSeconds,
          status: isLastSentence ? 'completed' : 'in_progress',
          hskLevel: mode === 'hsk' ? hskLevel : undefined,
          lessonId: mode === 'hsk' ? (selectedLessonId || undefined) : undefined,
          lessonTitle:
            mode === 'hsk'
              ? selectedLessonId
                ? 'Bài học'
                : `HSK ${hskLevel}`
              : mode === 'sentence'
              ? 'Câu mẫu'
              : mode === 'vocabulary'
              ? `Từ vựng: ${cleanedTargetText || currentExercise.hanzi}`
              : (currentExercise as any).title || 'Đoạn văn',
          currentQuestionId: currentExercise.id,
          currentQuestionText: curSentence ? curSentence.chinese : (cleanedTargetText || currentExercise.hanzi),
          practiceMode: 'visual',
        }
        if (typeof saveLocalTypingProgress === 'function') {
          saveLocalTypingProgress(progressPayload as any)
        }
        if (isLoggedIn) {
          saveTypingProgressAction(progressPayload)
        }
      }

      // Nếu trước đó đang 'correct' mà người dùng sửa ký tự -> hủy correct, về typing
      if (practiceStatusRef.current === 'correct') {
        updatePracticeStatus('typing')
        setIsCompleted(false)
      }
    },
    [
      isStarted,
      currentExercise,
      cleanedTargetText,
      preferences.normalizePunctuation,
      preferences.soundEffects,
      preferences.speakOnType,
      startSpeechUtterance,
      mode,
      hskLevel,
      selectedLessonId,
      isLoggedIn,
      elapsedSeconds,
      updatePracticeStatus,
    ]
  )

  // Xử lý khi người dùng nhập liệu vào ô (Luôn cập nhật inputValue, nhưng CHỈ chấm điểm khi không đang compose IME)
  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const val = e.target.value
    const nativeIsComposing = Boolean((e.nativeEvent as InputEvent | undefined)?.isComposing)
    setInputValue(val)

    if (isComposingRef.current || nativeIsComposing) {
      return
    }
    handleCommittedText(val)
  }

  // Sự kiện IME Composition
  const handleCompositionStart = () => {
    isComposingRef.current = true
    setIsComposing(true)
    justEndedCompositionRef.current = false
    if (justEndedCompositionTimerRef.current) {
      clearTimeout(justEndedCompositionTimerRef.current)
      justEndedCompositionTimerRef.current = null
    }
    if (!isStarted) setIsStarted(true)
  }

  const handleCompositionUpdate = (e: React.CompositionEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setCompositionText(e.data || '')
  }

  const handleCompositionEnd = (e: React.CompositionEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    isComposingRef.current = false
    setIsComposing(false)
    setCompositionText('')

    // Lấy giá trị chữ Hán chính thức đã xuất hiện trên DOM và kích hoạt diffing
    const val = (e.currentTarget || (e.target as HTMLInputElement | HTMLTextAreaElement)).value
    setInputValue(val)
    handleCommittedText(val)

    // Đặt cờ vừa kết thúc composition trong 120ms để chặn phím Enter xác nhận ứng viên IME
    justEndedCompositionRef.current = true
    if (justEndedCompositionTimerRef.current) {
      clearTimeout(justEndedCompositionTimerRef.current)
    }
    justEndedCompositionTimerRef.current = setTimeout(() => {
      justEndedCompositionRef.current = false
    }, 120)
  }

  // Khi người dùng click/focus vào ô gõ lần đầu, nếu câu chưa kịp đọc do trình duyệt chặn autoplay
  const handleInputFocus = useCallback(() => {
    if (typeof window === 'undefined') return
    if (window.speechSynthesis && window.speechSynthesis.paused) {
      window.speechSynthesis.resume()
    }
    if (
      preferences.autoSpeakNext &&
      cleanedTargetText &&
      speechStatusRef.current === 'idle' &&
      committedInput.length === 0 &&
      !isStarted &&
      currentExercise?.id &&
      lastAutoSpokenExerciseIdRef.current !== currentExercise.id
    ) {
      const targetExId = currentExercise.id
      clearAutoSpeakTimer()
      startSpeechUtterance({
        mode: 'all',
        startUtf16Offset: 0,
        customTargetText: cleanedTargetText,
        customSentences: chineseSentencesRef.current,
        expectedEpoch: currentCardEpochRef.current,
        isAutoSpeak: true,
        onSpeechStarted: () => {
          lastAutoSpokenExerciseIdRef.current = targetExId
        },
      })
    }
  }, [preferences.autoSpeakNext, cleanedTargetText, currentExercise?.id, committedInput.length, isStarted, clearAutoSpeakTimer, startSpeechUtterance])

  // Chuyển thẻ/bài tập và đồng bộ phát âm chuẩn xác nội dung thẻ đích mới nhất (không đọc thẻ cũ)
  const navigateToExercise = useCallback(
    (targetIdx: number) => {
      // 1. Tăng epoch định danh phiên thẻ để hủy lập tức các tác vụ hoặc utterance cũ
      currentCardEpochRef.current++
      clearAutoSpeakTimer()
      stopSpeech()

      // 2. Reset ID đã đọc và tăng epoch để kích hoạt phát âm tự động câu mới
      lastAutoSpokenExerciseIdRef.current = null
      setExerciseEpoch((prev) => prev + 1)

      // 3. Chuyển chỉ số bài tập & reset bài
      setCurrentIndex(targetIdx)
      resetExercise()
    },
    [clearAutoSpeakTimer, stopSpeech, resetExercise]
  )

  // 1. Kiểm tra đáp án cho chế độ Nghe & Gõ
  const handleCheckVisualAnswer = useCallback(() => {
    if (!currentExercise || isComposingRef.current) return
    const currentStatus = practiceStatusRef.current
    if (currentStatus !== 'typing' && currentStatus !== 'incorrect') return

    const val = committedInput.trim()
    if (!val) return

    updatePracticeStatus('checking')
    stopSpeech()

    const targetSample = cleanedTargetText || currentExercise.hanzi
    const targetLen = Array.from(targetSample).length
    const evalResult = evaluateTranslationInput(val, targetSample)
    const isMatch = evalResult.isExactMatch

    if (isMatch) {
      updatePracticeStatus('correct')
      setIsCompleted(true)
      if (timerRef.current) clearInterval(timerRef.current)

      if (preferences.soundEffects) {
        playTypingSfx('complete')
      }

      // Lưu kết quả bài tập
      const session: TypingSession = {
        id: Date.now().toString(),
        exerciseId: currentExercise.id,
        date: new Date().toISOString(),
        mode,
        level: currentExercise.level || `HSK ${currentExercise.hskLevel || 1}`,
        timeSeconds: Math.max(elapsedSeconds, 1),
        targetChars: targetLen,
        correctChars: targetLen,
        errorChars: 0,
        accuracy: 100,
        cpm: Math.round(targetLen / (Math.max(elapsedSeconds, 1) / 60)),
      }
      saveTypingSession(session)
      setStats(getTypingStats())
      setHistoryList(getTypingHistory())
    } else {
      updatePracticeStatus('incorrect')
      setIsCompleted(false)

      if (preferences.soundEffects) {
        playTypingSfx('error')
      }

      // Ghi nhận câu sai
      const mistakeDetails = evalResult.diffTokens
        .filter((t) => t.type !== 'match')
        .map((t) => ({
          index: t.index + 1,
          expected: t.expectedChar || '(thiếu)',
          actual: t.userInputChar || '(khác)',
        }))

      const mistakePayload = {
        mode,
        practiceType: 'listen' as const,
        exerciseId: currentExercise.id,
        sentenceIndex: currentIndex,
        sentenceZh: targetSample,
        pinyin: currentExercise.pinyin,
        meaningVi: currentExercise.meaning,
        lastInputZh: val,
        mistakeDetails,
      }

      if (typeof recordLocalTypingMistake === 'function') {
        recordLocalTypingMistake(mistakePayload)
      }
      if (isLoggedIn) {
        recordTypingMistakeAction(mistakePayload).catch(() => {})
      }
      setMistakeCount((prev) => prev + 1)
    }

    setTimeout(() => {
      inputRef.current?.focus()
    }, 50)
  }, [
    currentExercise,
    cleanedTargetText,
    committedInput,
    mode,
    currentIndex,
    elapsedSeconds,
    preferences.soundEffects,
    isLoggedIn,
    stopSpeech,
    updatePracticeStatus,
  ])

  // 2. Chuyển sang câu tiếp theo cho Nghe & Gõ (Enter lần 2 hoặc Bỏ qua câu)
  const handleNextVisualSentence = useCallback(
    (options?: { isSkipManual?: boolean }) => {
      if (practiceStatusRef.current === 'transitioning') return
      if (exercises.length === 0) return

      const currentStatus = practiceStatusRef.current
      const isCurrentlyCorrect = currentStatus === 'correct'
      const isSkipManual = options?.isSkipManual || !isCurrentlyCorrect

      updatePracticeStatus('transitioning')
      stopSpeech()

      if (currentExercise) {
        clearLocalTypingDraft(mode, currentExercise.id)

        const nextIdx = currentIndex + 1 < exercises.length ? currentIndex + 1 : currentIndex
        const nextEx = exercises[nextIdx]
        const isLast = currentIndex >= exercises.length - 1

        const progressPayload: TypingProgressDTO = {
          mode,
          exerciseId: currentExercise.id,
          currentSentenceIndex: nextIdx,
          completedSentences: isSkipManual ? currentIndex : currentIndex + 1,
          totalSentences: exercises.length,
          correctSentences: isSkipManual ? 0 : currentIndex + 1,
          errorSentences: isSkipManual ? 1 : 0,
          lastTypedLength: Array.from(committedInput).length,
          timeSpentSeconds: Math.max(elapsedSeconds, 1),
          status: isLast ? 'completed' : 'in_progress',
          hskLevel: mode === 'hsk' ? hskLevel : undefined,
          lessonId: mode === 'hsk' ? (selectedLessonId || undefined) : undefined,
          lessonTitle:
            mode === 'hsk'
              ? selectedLessonId
                ? 'Bài học'
                : `HSK ${hskLevel}`
              : mode === 'sentence'
              ? 'Câu mẫu'
              : mode === 'vocabulary'
              ? `Từ vựng: ${cleanedTargetText || currentExercise.hanzi}`
              : (currentExercise as any).title || 'Đoạn văn',
          currentQuestionId: nextEx?.id || currentExercise.id,
          currentQuestionText: nextEx?.hanzi || currentExercise.hanzi,
          practiceMode: 'visual',
        }

        if (typeof saveLocalTypingProgress === 'function') {
          saveLocalTypingProgress(progressPayload as any)
        }
        if (isLoggedIn) {
          saveTypingProgressAction(progressPayload).catch(() => {})
        }
      }

      if (currentIndex >= exercises.length - 1) {
        toast.success('Bạn đã hoàn thành bài học này!', {
          description: isCurrentlyCorrect ? 'Chúc mừng bạn đã hoàn thành câu cuối cùng!' : 'Đã kết thúc bài luyện tập.',
          duration: 3500,
        })
        updatePracticeStatus(isCurrentlyCorrect ? 'correct' : 'typing')
        return
      }

      navigateToExercise(currentIndex + 1)
      resetExercise()
      updatePracticeStatus('typing')
      setTimeout(() => {
        inputRef.current?.focus()
      }, 100)
    },
    [
      currentIndex,
      exercises,
      currentExercise,
      cleanedTargetText,
      mode,
      committedInput,
      elapsedSeconds,
      hskLevel,
      selectedLessonId,
      isLoggedIn,
      navigateToExercise,
      resetExercise,
      stopSpeech,
      updatePracticeStatus,
    ]
  )

  // 3. Xử lý phím Enter trên ô nhập liệu (Input KeyDown)
  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    // Chặn lặp phím
    if (e.repeat) {
      if (e.key === 'Enter') e.preventDefault()
      return
    }

    // Chặn triệt để khi IME đang chọn chữ hoặc vừa kết thúc composition
    if (
      isComposing ||
      isComposingRef.current ||
      e.nativeEvent?.isComposing ||
      e.keyCode === 229 ||
      e.key === 'Process' ||
      justEndedCompositionRef.current
    ) {
      if (justEndedCompositionRef.current && e.key === 'Enter') {
        justEndedCompositionRef.current = false
        if (justEndedCompositionTimerRef.current) {
          clearTimeout(justEndedCompositionTimerRef.current)
          justEndedCompositionTimerRef.current = null
        }
      }
      return
    }

    if (e.key === 'Enter') {
      e.preventDefault()
      const currentStatus = practiceStatusRef.current

      // A. Nếu đang typing HOẶC incorrect: kiểm tra đáp án nếu có nội dung
      if (currentStatus === 'typing' || currentStatus === 'incorrect') {
        const textToCheck = committedInput.trim()
        if (textToCheck.length > 0) {
          handleCheckVisualAnswer()
        }
        return
      }

      // B. Nếu đã correct: Chuyển sang câu tiếp theo (Enter lần 2)
      if (currentStatus === 'correct') {
        handleNextVisualSentence()
        return
      }

      // C. Nếu đang transitioning hoặc checking: bỏ qua tránh race condition
      if (currentStatus === 'transitioning' || currentStatus === 'checking') {
        return
      }
    }
  }

  // Chuyển sang câu kế tiếp (nút bấm điều hướng chung)
  const handleNext = useCallback(() => {
    handleNextVisualSentence()
  }, [handleNextVisualSentence])

  // Quay lại câu trước
  const handlePrev = useCallback(() => {
    if (exercises.length === 0) return
    if (currentIndex <= 0) return
    navigateToExercise(currentIndex - 1)
  }, [currentIndex, exercises.length, navigateToExercise])

  // Phím tắt bàn phím tiện lợi (Sử dụng ref để listener chỉ gắn 1 lần duy nhất, loại bỏ hoàn toàn listener churn)
  const keyActionsRef = useRef({
    practiceMode,
    showHistoryModal,
    isCompleted,
    isComposing,
    practiceStatus,
    handleNextVisualSentence,
    resetExercise,
    handlePlayCurrentSentence,
  })
  useEffect(() => {
    keyActionsRef.current = {
      practiceMode,
      showHistoryModal,
      isCompleted,
      isComposing,
      practiceStatus,
      handleNextVisualSentence,
      resetExercise,
      handlePlayCurrentSentence,
    }
  })

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const actions = keyActionsRef.current
      // Chỉ hoạt động trong chế độ Nghe & Gõ (visual), không can thiệp vào chế độ Dịch (translate)
      if (actions.practiceMode !== 'visual') return
      if (actions.showHistoryModal) return

      // Bỏ qua hoàn toàn nếu người dùng đang nhập IME tiếng Trung hoặc giữ phím lặp lại
      if (e.isComposing || e.keyCode === 229 || actions.isComposing) return
      if (e.repeat) return

      // Enter khi đã correct -> sang câu kế tiếp (chỉ khi input không được focus để tránh double trigger)
      if (e.key === 'Enter') {
        if (document.activeElement === inputRef.current) return
        if (actions.practiceStatus === 'correct') {
          e.preventDefault()
          actions.handleNextVisualSentence()
        }
      }
      // Alt + R -> Làm lại bài
      if (e.altKey && (e.key === 'r' || e.key === 'R')) {
        e.preventDefault()
        lastAutoSpokenExerciseIdRef.current = null
        setExerciseEpoch((prev) => prev + 1)
        actions.resetExercise()
      }
      // Alt + S -> Phát lại âm thanh câu hiện tại (tránh dùng Ctrl + Space vì trùng phím tắt chuyển IME trên Windows)
      if (e.altKey && (e.key === 's' || e.key === 'S')) {
        e.preventDefault()
        actions.handlePlayCurrentSentence()
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  // Cập nhật cài đặt
  const updatePref = (key: keyof TypingPreferences, val: boolean) => {
    const updated = { ...preferences, [key]: val }
    setPreferences(updated)
    saveTypingPreferences(updated)
  }

  // Định dạng thời gian mm:ss
  const formatTime = (secs: number) => {
    const m = Math.floor(secs / 60)
    const s = secs % 60
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`
  }

  // Lưu trạng thái đã xem hướng dẫn IME vào localStorage
  const closeImeGuide = useCallback(() => {
    setShowImeGuide(false)
    try {
      window.localStorage.setItem('typing_ime_guide_seen', '1')
    } catch {}
  }, [])

  const activeModeMistakeCount = practiceMode === 'translate' ? translateMistakeCount : mistakeCount

  return (
    <div className="w-full space-y-4">
      <h1 className="sr-only">Luyện gõ tiếng Trung</h1>

      {/* 1. THANH TOP BAR MỎNG 1 DÒNG (Thẳng trục 100% với Navbar, viền nhẹ shadow-sm) */}
      <div className="bg-white dark:bg-[#182238]/90 border border-stone-300 dark:border-white/15 rounded-2xl px-3 py-2 sm:px-4 shadow-sm flex flex-col xl:flex-row xl:items-center justify-between gap-2.5">
        {/* Bên trái: Segmented Control chính + Divider + Tab loại bài (Câu mẫu | Đoạn văn | Theo HSK) */}
        <div className="flex items-center gap-2 sm:gap-3 flex-wrap min-w-0">
          <div
            role="tablist"
            aria-label="Chế độ luyện gõ chính"
            className="grid grid-cols-2 sm:inline-flex items-center gap-1 p-1 bg-[#FAF7F2] dark:bg-[#202B45] border border-stone-200 dark:border-white/10 rounded-xl w-full sm:w-auto"
          >
            <button
              type="button"
              role="tab"
              aria-selected={practiceMode === 'visual'}
              onClick={() => {
                stopSpeech()
                setPracticeMode('visual')
                setActiveTab('practice')
                updateUrlParams({ practice: 'visual', tab: 'practice' })
              }}
              className={`flex items-center justify-center gap-1.5 px-3 sm:px-3.5 py-1.5 rounded-lg text-xs font-serif font-bold transition-colors cursor-pointer touch-manipulation min-h-[34px] ${
                practiceMode === 'visual'
                  ? 'bg-[#B8322D] text-white shadow-xs'
                  : 'text-stone-700 dark:text-slate-300 hover:text-stone-900 hover:bg-white/80 dark:hover:bg-white/5'
              }`}
            >
              <Headphones className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">Nghe &amp; Gõ</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={practiceMode === 'translate'}
              onClick={() => {
                stopSpeech()
                setPracticeMode('translate')
                setActiveTab('practice')
                updateUrlParams({ practice: 'translate', tab: 'practice' })
              }}
              className={`flex items-center justify-center gap-1.5 px-3 sm:px-3.5 py-1.5 rounded-lg text-xs font-serif font-bold transition-colors cursor-pointer touch-manipulation min-h-[34px] ${
                practiceMode === 'translate'
                  ? 'bg-[#B8322D] text-white shadow-xs'
                  : 'text-stone-700 dark:text-slate-300 hover:text-stone-900 hover:bg-white/80 dark:hover:bg-white/5'
              }`}
            >
              <PenTool className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">Dịch Việt → Gõ Hán</span>
            </button>
          </div>

          <span className="hidden sm:block h-5 w-px bg-stone-200 dark:bg-white/15 shrink-0" aria-hidden="true" />

          {/* Tab loại bài gõ nhanh (Câu mẫu | Đoạn văn | Theo HSK) */}
          <div className="flex items-center gap-1 flex-wrap">
            {(
              [
                { id: 'sentence' as const, label: 'Câu mẫu', Icon: FileText },
                { id: 'paragraph' as const, label: 'Đoạn văn', Icon: AlignLeft },
                { id: 'hsk' as const, label: 'Theo HSK', Icon: GraduationCap },
              ] as const
            ).map(({ id, label, Icon }) => {
              const isSelected = practiceMode === 'visual' && activeTab === 'practice' && mode === id
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    stopSpeech()
                    setPracticeMode('visual')
                    setActiveTab('practice')
                    setMode(id)
                    updateUrlParams({ practice: 'visual', tab: 'practice' })
                  }}
                  className={`inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-xl text-xs font-serif transition-colors cursor-pointer min-h-[34px] touch-manipulation border ${
                    isSelected
                      ? 'bg-[#1C1917] text-white border-[#1C1917] font-bold dark:bg-[#0D9488] dark:border-[#0D9488]'
                      : 'bg-transparent border-transparent text-stone-600 dark:text-slate-300 hover:bg-stone-100 dark:hover:bg-white/10 hover:text-stone-900 font-medium'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span>{label}</span>
                </button>
              )
            })}

            {practiceMode === 'visual' && mode === 'vocabulary' && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl text-xs font-serif font-bold bg-[#B8322D]/10 text-[#B8322D] border border-[#B8322D]/25">
                <Keyboard className="w-3.5 h-3.5" />
                <span>Từ vựng</span>
              </span>
            )}
          </div>
        </div>

        {/* Bên phải: Nút Hướng dẫn IME, Lịch sử, Ôn câu sai */}
        <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap justify-between sm:justify-end shrink-0">
          <button
            type="button"
            onClick={() => setShowImeGuide(true)}
            className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-xl bg-[#FAF7F2] dark:bg-[#202B45] border border-stone-300 dark:border-white/15 hover:border-stone-500 text-xs font-serif font-semibold text-stone-800 dark:text-slate-200 transition-colors cursor-pointer min-h-[34px] touch-manipulation"
            title="Xem hướng dẫn bật và gõ chữ Hán bằng Pinyin IME"
          >
            <HelpCircle className="w-3.5 h-3.5 text-[#0D9488] shrink-0" />
            <span>Hướng dẫn IME</span>
          </button>

          <button
            type="button"
            onClick={() => setShowHistoryModal(true)}
            className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-xl bg-[#FAF7F2] dark:bg-[#202B45] border border-stone-300 dark:border-white/15 hover:border-stone-500 text-xs font-serif font-semibold text-stone-800 dark:text-slate-200 transition-colors cursor-pointer min-h-[34px] touch-manipulation"
            title="Xem lịch sử và thống kê tốc độ gõ"
          >
            <History className="w-3.5 h-3.5 text-[#B8322D] shrink-0" />
            <span>Lịch sử</span>
          </button>

          <button
            type="button"
            onClick={() => {
              stopSpeech()
              const nextTab = activeTab === 'mistakes' ? 'practice' : 'mistakes'
              setActiveTab(nextTab)
              updateUrlParams({ practice: practiceMode, tab: nextTab })
            }}
            className={`inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-xl border text-xs font-serif font-bold transition-colors cursor-pointer min-h-[34px] touch-manipulation ${
              activeTab === 'mistakes'
                ? 'bg-[#B8322D] text-white border-[#B8322D]'
                : 'bg-[#FFF9F3] dark:bg-[#202B45] border-[#B8322D]/30 hover:border-[#B8322D] text-[#B8322D] dark:text-red-300'
            }`}
            title="Mở danh sách câu sai để ôn tập theo thuật toán SM-2"
          >
            <Flame className={`w-3.5 h-3.5 shrink-0 ${activeTab === 'mistakes' ? 'text-white' : 'text-[#B8322D]'}`} />
            <span>Ôn câu sai</span>
            {activeModeMistakeCount > 0 && (
              <span
                className={`px-1.5 py-0.2 rounded-full text-[10px] font-sans font-bold tabular-nums ${
                  activeTab === 'mistakes'
                    ? 'bg-white text-[#B8322D]'
                    : 'bg-[#B8322D] text-white'
                }`}
              >
                {activeModeMistakeCount}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Màn hình chính theo chế độ: Tích hợp hoàn toàn Ôn câu sai vào từng chế độ riêng biệt */}
      {practiceMode === 'translate' ? (
        <TranslateTypingMode
          initialHskLevel={hskLevel}
          initialLessonId={selectedLessonId}
          initialSentenceIndex={resumeSentenceIndex}
          initialSentenceId={resumeSentenceId}
          initialViewMode={urlTab === 'mistakes' ? 'mistakes' : 'practice'}
          externalViewMode={activeTab === 'mistakes' ? 'mistakes' : 'practice'}
          initialBootstrap={initialTranslateData}
          onViewModeChange={(vm) => {
            const nextTab = vm === 'mistakes' ? 'mistakes' : 'practice'
            setActiveTab(nextTab)
            updateUrlParams({ practice: 'translate', tab: nextTab })
          }}
          onReviewCountChange={setTranslateMistakeCount}
          onBackToNormalMode={() => {
            setPracticeMode('visual')
            setActiveTab('practice')
            updateUrlParams({ practice: 'visual', tab: 'practice' })
          }}
        />
      ) : activeTab === 'mistakes' ? (
        <TypingMistakesReview
          isLoggedIn={isLoggedIn}
          practiceType="listen"
          initialHskLevel={hskLevel}
          initialLessonId={selectedLessonId}
          onBackToPractice={() => {
            setActiveTab('practice')
            updateUrlParams({ practice: 'visual', tab: 'practice' })
          }}
        />
      ) : (
        <>
          {/* Khi ở chế độ Đoạn văn tự tạo: Hiện bộ chuyển nguồn & trình soạn thảo rộng thoải mái */}
          {mode === 'paragraph' && paragraphType === 'custom' ? (
            <div className="space-y-4">
              <div className="flex items-center gap-2 p-1.5 bg-white dark:bg-[#182238] border border-stone-300 dark:border-white/15 rounded-2xl shadow-sm">
                <button
                  onClick={() => {
                    setParagraphType('preset')
                    resetExercise()
                  }}
                  className="flex-1 py-2 px-3 rounded-xl text-xs md:text-sm font-serif transition-colors flex items-center justify-center gap-2 text-stone-600 hover:text-stone-900 hover:bg-stone-100 cursor-pointer"
                >
                  <BookOpen className="w-4 h-4" />
                  <span>Luyện với văn bản có sẵn ({paragraphExercises.length} bài)</span>
                </button>
                <button
                  onClick={() => {
                    setParagraphType('custom')
                    resetExercise()
                  }}
                  className="flex-1 py-2 px-3 rounded-xl text-xs md:text-sm font-serif transition-colors flex items-center justify-center gap-2 bg-[#B8322D] text-white font-bold shadow-xs cursor-pointer"
                >
                  <FileText className="w-4 h-4" />
                  <span>Tự tạo bài luyện từ văn bản cá nhân</span>
                </button>
              </div>
              <CustomParagraphMode
                onSessionComplete={() => {
                  setStats(getTypingStats())
                  setHistoryList(getTypingHistory())
                }}
              />
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* CỘT TRÁI (8/12): KHU VỰC HỌC BÀI CHÍNH (Study Card nổi bật ngang tầm mắt) */}
              <div className="lg:col-span-8 min-w-0 space-y-3.5">
                {/* Banner Từ vựng đang luyện */}
                {mode === 'vocabulary' && (
                  <div className="bg-[#FFF9F3] dark:bg-[#182238] border border-stone-300 dark:border-white/15 rounded-2xl p-3.5 shadow-sm flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-11 h-11 rounded-xl bg-[#B8322D]/10 text-[#B8322D] flex items-center justify-center font-bold text-xl font-hanzi shrink-0 border border-[#B8322D]/20">
                        {urlWord?.slice(0, 2) || currentExercise?.hanzi?.slice(0, 2) || '词'}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-[#B8322D] text-white tracking-wider">
                            ĐANG LUYỆN GÕ TỪ VỰNG
                          </span>
                          <span className="text-xs text-muted font-sans font-medium">
                            Mục {currentIndex + 1} / {exercises.length}
                          </span>
                        </div>
                        <h3 className="font-serif font-bold text-sm sm:text-base text-stone-900 dark:text-white mt-0.5 flex items-center gap-2 flex-wrap">
                          <span>
                            {currentIndex === 0 ? 'Từ mục tiêu: ' : 'Câu ví dụ: '}
                            <span className="font-hanzi text-[#B8322D] font-bold text-lg">{currentExercise?.hanzi}</span>
                          </span>
                          {currentExercise?.pinyin && (
                            <span className="font-sans font-normal text-xs text-muted">[{currentExercise.pinyin}]</span>
                          )}
                          {currentExercise?.hanzi && hasChinese(currentExercise.hanzi) && (
                            <AudioButton
                              text={currentExercise.hanzi}
                              id={`typing-vocab-banner-${currentExercise.id || currentIndex}`}
                              size="xs"
                              variant="subtle"
                              tooltip="Nghe phát âm"
                              onBeforePlay={stopSpeech}
                            />
                          )}
                        </h3>
                      </div>
                    </div>

                    <Link
                      href="/vocabulary"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-serif font-bold bg-white dark:bg-[#202B45] border border-stone-300 text-stone-800 dark:text-white hover:text-[#B8322D] hover:border-[#B8322D] transition-colors cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      <span>Kho từ vựng</span>
                    </Link>
                  </div>
                )}

                {/* Slim Resume Banner */}
                {latestVisualProgress && !urlWord && !urlVocabId && mode !== 'vocabulary' && (
                  <TypingResumeCard
                    progress={latestVisualProgress}
                    onResume={handleResumeVisualLatest}
                    onRestart={handleRestartVisualLatest}
                    onDismiss={() => setLatestVisualProgress(null)}
                  />
                )}

                {showResumeBanner && savedProgress && !latestVisualProgress && !urlWord && !urlVocabId && mode !== 'vocabulary' && (
                  <TypingResumeBanner
                    currentSentenceIndex={savedProgress.currentSentenceIndex}
                    totalSentences={savedProgress.totalSentences}
                    completedSentences={savedProgress.completedSentences}
                    correctSentences={savedProgress.correctSentences}
                    onResume={handleResumeProgress}
                    onRestart={handleRestartProgress}
                    onDismiss={() => setShowResumeBanner(false)}
                  />
                )}

                {/* Bộ chuyển Đoạn văn có sẵn / Tự tạo (chỉ ở mode paragraph) */}
                {mode === 'paragraph' && (
                  <div className="flex items-center gap-1.5 p-1 bg-white dark:bg-[#182238] border border-stone-300 dark:border-white/15 rounded-2xl shadow-sm">
                    <button
                      onClick={() => {
                        setParagraphType('preset')
                        resetExercise()
                      }}
                      className="flex-1 py-1.5 px-3 rounded-xl text-xs font-serif transition-colors flex items-center justify-center gap-1.5 bg-[#1C1917] text-white font-bold shadow-xs cursor-pointer"
                    >
                      <BookOpen className="w-3.5 h-3.5" />
                      <span>Văn bản có sẵn ({paragraphExercises.length} bài)</span>
                    </button>
                    <button
                      onClick={() => {
                        setParagraphType('custom')
                        resetExercise()
                      }}
                      className="flex-1 py-1.5 px-3 rounded-xl text-xs font-serif transition-colors flex items-center justify-center gap-1.5 text-stone-600 hover:text-stone-900 hover:bg-stone-100 cursor-pointer"
                    >
                      <FileText className="w-3.5 h-3.5" />
                      <span>Tự tạo văn bản cá nhân</span>
                    </button>
                  </div>
                )}

                {/* STUDY CARD CHÍNH (Viền stone-900 đậm 2px + bóng đổ cứng đồng bộ với Navbar) */}
                {currentExercise ? (
                  <div className="bg-[#FAF7F2] dark:bg-[#182238] border-2 border-stone-900 dark:border-[#384869] rounded-2xl p-4 sm:p-6 shadow-[0_4px_0_#1c1917] dark:shadow-[0_4px_0_#0D1322] space-y-4 min-w-0 overflow-hidden">
                    {/* Hàng đầu Study Card: Cấp độ, Nghe mẫu & các nút Pinyin / Nghĩa / Ẩn chữ Hán */}
                    <div className="flex items-center justify-between gap-2.5 text-xs text-muted font-serif flex-wrap pb-3 border-b border-stone-200/80 dark:border-white/10">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="px-2.5 py-0.5 rounded-full bg-white dark:bg-[#202B45] border border-stone-300 dark:border-white/15 font-semibold text-stone-800 dark:text-slate-200">
                          {currentExercise.level || `HSK ${currentExercise.hskLevel || 1}`}
                        </span>
                        <AudioButton
                          text={cleanedTargetText}
                          id={`typing-ex-${currentExercise.id || currentIndex}`}
                          size="sm"
                          variant="subtle"
                          showLabel
                          label="Nghe đọc mẫu"
                          tooltip="Nghe phát âm chuẩn Mandarin"
                          onBeforePlay={stopSpeech}
                        />
                        <span className="text-[11px] font-sans text-stone-500">
                          {evaluation.totalTargetChars} ký tự
                        </span>
                        {isStarted && !isCompleted && (
                          <span className="inline-flex items-center gap-1 text-[#B8322D] font-semibold">
                            <span className="w-1.5 h-1.5 rounded-full bg-[#B8322D] animate-pulse" />
                            Đang gõ
                          </span>
                        )}
                      </div>

                      {/* Nhóm nút Pinyin / Nghĩa / Ẩn chữ Hán đặt ngay trên Study Card */}
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <button
                          type="button"
                          onClick={() => updatePref('showPinyin', !preferences.showPinyin)}
                          className={`px-2.5 py-1 rounded-lg text-xs font-serif transition-colors border cursor-pointer ${
                            preferences.showPinyin
                              ? 'bg-[#B8322D]/10 border-[#B8322D]/30 text-[#B8322D] font-bold'
                              : 'bg-white dark:bg-[#202B45] border-stone-300 dark:border-white/15 text-stone-600 hover:text-stone-900'
                          }`}
                          title="Bật / Tắt hiển thị Pinyin"
                        >
                          Pinyin
                        </button>

                        <button
                          type="button"
                          onClick={() => updatePref('showMeaning', !preferences.showMeaning)}
                          className={`px-2.5 py-1 rounded-lg text-xs font-serif transition-colors border cursor-pointer ${
                            preferences.showMeaning
                              ? 'bg-[#B8322D]/10 border-[#B8322D]/30 text-[#B8322D] font-bold'
                              : 'bg-white dark:bg-[#202B45] border-stone-300 dark:border-white/15 text-stone-600 hover:text-stone-900'
                          }`}
                          title="Bật / Tắt hiển thị Nghĩa tiếng Việt"
                        >
                          Nghĩa
                        </button>

                        <button
                          type="button"
                          onClick={() => updatePref('hideHanzi', !preferences.hideHanzi)}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-serif transition-colors border cursor-pointer select-none ${
                            preferences.hideHanzi
                              ? 'bg-stone-900 text-white border-stone-900 font-bold'
                              : 'bg-white dark:bg-[#202B45] border-stone-300 dark:border-white/15 text-stone-600 hover:text-stone-900'
                          }`}
                          title={preferences.hideHanzi ? 'Hiện lại chữ Hán mẫu' : 'Ẩn chữ Hán mẫu (Nghe & Gõ)'}
                        >
                          {preferences.hideHanzi ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                          <span>{preferences.hideHanzi ? 'Đang ẩn chữ' : 'Ẩn chữ Hán'}</span>
                        </button>
                      </div>
                    </div>

            {/* Tiêu đề bài tập: Ca dao tục ngữ Việt Nam trong chế độ câu mẫu */}
            {mode === 'sentence' ? (
              <div className="bg-amber-500/5 dark:bg-amber-500/10 border border-amber-500/25 rounded-xl p-3.5 sm:p-4 md:p-5 space-y-2.5 -mt-1 shadow-2xs">
                <div className="flex items-center justify-between gap-2 flex-wrap text-xs">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="px-2.5 py-0.5 rounded-full text-[11px] font-sans font-bold bg-app-accent text-white shadow-2xs">
                      {currentExercise.sourceType || 'Tục ngữ'}
                    </span>
                    <span className="px-2.5 py-0.5 rounded-md text-[11px] font-serif bg-card border border-border text-title font-semibold">
                      {currentExercise.category || 'Ca dao, tục ngữ'}
                    </span>
                    {currentExercise.translationType && (
                      <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-page border border-border text-muted">
                        {currentExercise.translationType === 'Tương đương'
                          ? 'Thành ngữ tương đương'
                          : 'Bản chuyển ngữ'}
                      </span>
                    )}
                  </div>
                  <span className="text-xs font-serif font-semibold text-app-accent">
                    Câu {currentIndex + 1} / {exercises.length}
                  </span>
                </div>

                {/* Câu ca dao, tục ngữ nguyên bản tiếng Việt */}
                <div className="pt-1">
                  <p className="text-xs text-muted font-sans mb-1">Câu ca dao / tục ngữ gốc:</p>
                  <p className="text-lg sm:text-xl font-serif font-bold text-title leading-relaxed">
                    &ldquo;{currentExercise.vietnamese || currentExercise.meaning}&rdquo;
                  </p>
                </div>

                {/* Ý nghĩa và chú thích văn hóa nếu có */}
                {currentExercise.meaning && (
                  <p className="text-sm font-sans text-body leading-relaxed pt-2 border-t border-border/60">
                    <span className="font-semibold text-title">Ý nghĩa:</span> {currentExercise.meaning}
                    {currentExercise.culturalNote && (
                      <span className="text-muted block sm:inline sm:ml-1.5 mt-0.5 sm:mt-0">
                        • <em>{currentExercise.culturalNote}</em>
                      </span>
                    )}
                  </p>
                )}
              </div>
            ) : mode === 'vocabulary' ? (
              <div className="bg-amber-500/5 dark:bg-amber-500/10 border border-[#B8322D]/25 rounded-xl p-3.5 sm:p-4 space-y-2 -mt-1 shadow-2xs">
                <div className="flex items-center justify-between gap-2 flex-wrap text-xs">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="px-2.5 py-0.5 rounded-full text-[11px] font-sans font-bold bg-[#B8322D] text-white shadow-2xs">
                      {currentIndex === 0 ? 'Từ vựng mục tiêu' : 'Câu ví dụ ứng dụng'}
                    </span>
                    <span className="px-2.5 py-0.5 rounded-md text-[11px] font-serif bg-card border border-border text-title font-semibold">
                      {currentExercise.category || 'Từ vựng'}
                    </span>
                  </div>
                  <span className="text-xs font-serif font-semibold text-[#B8322D]">
                    Mục {currentIndex + 1} / {exercises.length}
                  </span>
                </div>
                <div className="pt-0.5">
                  <p className="text-base sm:text-lg font-serif font-bold text-title">
                    {currentExercise.titleVi || currentExercise.meaning}
                  </p>
                </div>
              </div>
            ) : (currentExercise.titleZh || currentExercise.titleVi) ? (
              <div className="border-b border-border/70 pb-3.5 -mt-1">
                {currentExercise.titleZh && (
                  <h2 className="text-base md:text-lg font-serif font-bold text-title flex items-center gap-2 flex-wrap">
                    <BookOpen className="w-4 h-4 text-app-accent flex-shrink-0" />
                    <span>{currentExercise.titleZh}</span>
                    {hasChinese(currentExercise.titleZh) &&
                      sanitizeChineseText(currentExercise.titleZh) !== sanitizeChineseText(cleanedTargetText) && (
                        <AudioButton
                          text={currentExercise.titleZh}
                          id={`typing-title-${currentExercise.id || currentIndex}`}
                          size="xs"
                          variant="subtle"
                          tooltip="Nghe phát âm tiêu đề / từ trọng tâm"
                          onBeforePlay={stopSpeech}
                        />
                      )}
                  </h2>
                )}
                {currentExercise.titleVi && (
                  <p className="text-xs md:text-sm text-muted font-serif mt-1">
                    {currentExercise.titleVi}
                  </p>
                )}
              </div>
            ) : null}

            {/* Khung văn bản mẫu mục tiêu (2 chế độ hiển thị cho bài đoạn văn / nhiều câu, hoặc khung gọn cho 1 câu) */}
            {(() => {
              const dictationNode =
                preferences.hideHanzi && !isCompleted ? (
                  /* Khi bật Ẩn chữ Hán: Người học nghe phát âm và gõ chữ Hán (ẩn chữ mẫu, hiện ký tự đã gõ và con trỏ) */
                  <div
                    className={`font-serif tracking-normal leading-relaxed select-none ${
                      mode === 'paragraph' ? 'text-xl md:text-2xl max-h-72 overflow-y-auto no-scrollbar pr-1' : 'text-2xl md:text-4xl'
                    }`}
                    style={{ fontFamily: 'var(--font-chinese), sans-serif' }}
                  >
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-baseline gap-1 py-1">
                        {evaluation.targetChars.map((char, idx) => {
                          const typedChar = evaluation.inputChars[idx]
                          const status = evaluation.charStates[idx] ?? 'pending'
                          const isCorrect = status === 'correct'

                          if (char === '\n') {
                            return (
                              <Fragment key={idx}>
                                <span
                                  ref={status === 'active' ? activeCharRef : undefined}
                                  className={`inline-flex items-center px-1 rounded text-xs font-mono ${
                                    status === 'correct'
                                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 font-bold'
                                      : status === 'incorrect'
                                      ? 'bg-red-500/20 text-red-600 dark:text-red-400 underline font-bold'
                                      : status === 'active'
                                      ? 'border-b-2 border-app-accent bg-accent-soft/40 text-app-accent font-bold animate-pulse'
                                      : 'text-muted/30'
                                  }`}
                                >
                                  ↵
                                </span>
                                <span className="basis-full h-0" aria-hidden="true" />
                              </Fragment>
                            )
                          }

                          if (status === 'correct' || status === 'incorrect') {
                            return (
                              <span
                                key={idx}
                                className={`inline-block px-1 rounded transition-colors ${
                                  isCorrect
                                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 font-bold'
                                    : 'bg-red-500/20 text-red-600 dark:text-red-400 underline font-bold'
                                }`}
                              >
                                {isCorrect ? char : typedChar}
                              </span>
                            )
                          } else if (status === 'active') {
                            return (
                              <span
                                key={idx}
                                ref={activeCharRef}
                                className="inline-block px-1 border-b-2 border-app-accent bg-accent-soft/40 text-app-accent font-bold animate-pulse"
                              >
                                _
                              </span>
                            )
                          } else {
                            return (
                              <span
                                key={idx}
                                className="inline-block px-1 text-muted/30 select-none"
                              >
                                ●
                              </span>
                            )
                          }
                        })}
                      </div>
                      <div className="flex items-center gap-2 text-xs text-muted font-serif pt-1 select-none flex-wrap">
                        <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400 font-medium">
                          <Headphones className="w-3.5 h-3.5" />
                          Chữ Hán đang ẩn — Lắng nghe phát âm và gõ
                        </span>
                        <span>•</span>
                        <span>
                          Phím tắt nghe lại:{' '}
                          <kbd className="px-1.5 py-0.5 rounded bg-card border border-border text-[11px] font-mono">
                            Alt + S
                          </kbd>
                        </span>
                      </div>
                    </div>
                  </div>
                ) : null

              if (mode === 'paragraph' || unifiedSentences.length > 1) {
                return (
                  <TypingTargetViewer
                    displayMode={displayMode}
                    onSwitchDisplayMode={handleSwitchDisplayMode}
                    showModeSwitcher={true}
                    hideSample={preferences.hideHanzi}
                    hideSampleFallback={dictationNode}
                    showPinyin={preferences.showPinyin}
                    showMeaning={preferences.showMeaning}
                    evaluation={evaluation}
                    indexedTarget={indexedTarget}
                    sentences={unifiedSentences}
                    speakingSentenceIndex={speakingSentenceIndex}
                    speechHighlightRange={speechHighlightRange}
                    isCompleted={isCompleted}
                    activeCharRef={activeCharRef}
                    activeCardRef={activeCardRef}
                    fontSizeClass="text-xl md:text-2xl"
                    fallbackOverallMeaning={currentExercise.meaning}
                    onPlaySentence={handlePlaySentenceAtIndex}
                    onStopSentence={stopSpeech}
                  />
                )
              }

              return (
                <div className="space-y-3 bg-page/70 border border-border/70 rounded-xl p-3.5 sm:p-4 md:p-6">
                  {/* Pinyin hỗ trợ kèm đồng bộ highlight từng từ khi phát âm */}
                  {preferences.showPinyin && (
                    <div className="flex items-center justify-between gap-2">
                      {exerciseWordTokens.length > 0 && exerciseWordTokens.some((w) => w.pinyin) ? (
                        <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 select-none leading-relaxed text-sm md:text-base font-sans">
                          {exerciseWordTokens.map((w, wIdx) => {
                            const activeSentence =
                              speakingSentenceIndex !== null && chineseSentences[speakingSentenceIndex]
                                ? chineseSentences[speakingSentenceIndex]
                                : null

                            const isTokenInSpeakingSentence = activeSentence
                              ? w.startIndex < activeSentence.endIndex && w.endIndex > activeSentence.startIndex
                              : false

                            const wStartCp = indexedTarget.utf16ToCp(w.startIndex)
                            const wEndCp = indexedTarget.utf16ToCp(w.endIndex)
                            const isWordActive =
                              speechHighlightRange !== null &&
                              w.isWord &&
                              wStartCp < speechHighlightRange.endCp &&
                              wEndCp > speechHighlightRange.startCp
                            const isWordPast =
                              speechHighlightRange !== null &&
                              w.isWord &&
                              isTokenInSpeakingSentence &&
                              wEndCp <= speechHighlightRange.startCp
                            const isSentenceFallback =
                              isTokenInSpeakingSentence && speechHighlightRange === null && w.isWord

                            if (!w.pinyin) return null

                            return (
                              <span
                                key={wIdx}
                                className={`transition-colors duration-150 rounded px-1 ${
                                  isWordActive
                                    ? 'text-amber-950 dark:text-amber-100 font-bold bg-amber-200/80 dark:bg-amber-900/60 ring-1 ring-amber-400/80 shadow-2xs'
                                    : isSentenceFallback
                                    ? 'text-amber-900 dark:text-amber-200 font-semibold bg-amber-100/70 dark:bg-amber-950/40 ring-1 ring-amber-300/50 dark:ring-amber-800/40'
                                    : isWordPast
                                    ? 'text-muted/60'
                                    : 'text-muted font-medium'
                                }`}
                              >
                                {w.pinyin}
                              </span>
                            )
                          })}
                        </div>
                      ) : (
                        <p className="text-sm md:text-base text-muted font-sans tracking-wide select-none">
                          {currentExercise.pinyin}
                        </p>
                      )}
                      <AudioButton
                        text={cleanedTargetText}
                        id={`typing-inline-${currentExercise.id || currentIndex}`}
                        size="xs"
                        variant="ghost"
                        tooltip="Nghe phát âm tiếng Trung"
                        onBeforePlay={stopSpeech}
                      />
                    </div>
                  )}

                  {/* Dòng chữ Hán mục tiêu (Array.from) với tô màu stateless & highlight âm thanh theo charIndex/charLength */}
                  {dictationNode ? (
                    dictationNode
                  ) : (
                    <div
                      className="font-serif tracking-normal leading-relaxed select-none text-2xl md:text-4xl"
                      style={{ fontFamily: 'var(--font-chinese), sans-serif' }}
                    >
                      {exerciseWordTokens.length > 0 ? (
                        <div className="flex flex-wrap items-baseline gap-y-1">
                          {exerciseWordTokens.map((w, wIdx) => {
                            const activeSentence =
                              speakingSentenceIndex !== null && chineseSentences[speakingSentenceIndex]
                                ? chineseSentences[speakingSentenceIndex]
                                : null

                            const isTokenInSpeakingSentence = activeSentence
                              ? w.startIndex < activeSentence.endIndex && w.endIndex > activeSentence.startIndex
                              : false

                            const wStartCp = indexedTarget.utf16ToCp(w.startIndex)
                            const wEndCp = indexedTarget.utf16ToCp(w.endIndex)
                            const isWordActive =
                              speechHighlightRange !== null &&
                              w.isWord &&
                              wStartCp < speechHighlightRange.endCp &&
                              wEndCp > speechHighlightRange.startCp
                            const isWordPast =
                              speechHighlightRange !== null &&
                              w.isWord &&
                              isTokenInSpeakingSentence &&
                              wEndCp <= speechHighlightRange.startCp
                            const isSentenceFallback =
                              isTokenInSpeakingSentence && speechHighlightRange === null && w.isWord

                            return (
                              <span
                                key={wIdx}
                                className={`inline-flex flex-wrap items-baseline transition-all duration-150 rounded px-0.5 py-0.25 ${
                                  isWordActive
                                    ? 'bg-amber-100/80 dark:bg-amber-950/60 ring-1 ring-amber-400/80 text-amber-950 dark:text-amber-100 font-bold shadow-xs'
                                    : isSentenceFallback
                                    ? 'bg-amber-50 dark:bg-amber-950/30 ring-1 ring-amber-300/40 text-title font-medium'
                                    : isWordPast
                                    ? 'opacity-85'
                                    : ''
                                }`}
                              >
                                {indexedTarget.items.slice(wStartCp, wEndCp).map(({ char, cpIdx }) => {
                                  const status = evaluation.charStates[cpIdx] ?? 'pending'
                                  const isCharSpoken =
                                    speechHighlightRange !== null &&
                                    cpIdx >= speechHighlightRange.startCp &&
                                    cpIdx < speechHighlightRange.endCp

                                  let statusClasses = 'text-title/80'

                                  if (status === 'correct') {
                                    statusClasses = isCharSpoken
                                      ? 'bg-emerald-500/25 text-emerald-800 dark:text-emerald-300 font-bold rounded px-0.5 ring-1 ring-amber-400'
                                      : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 rounded px-0.5'
                                  } else if (status === 'incorrect') {
                                    statusClasses = 'bg-red-500/20 text-red-600 dark:text-red-400 rounded px-0.5 underline decoration-red-500 font-bold'
                                  } else if (status === 'active') {
                                    statusClasses = 'border-b-2 border-app-accent bg-accent-soft/40 text-title font-bold animate-pulse'
                                  } else if (isCharSpoken || isWordActive) {
                                    statusClasses = 'bg-amber-200/80 dark:bg-amber-900/60 text-amber-950 dark:text-amber-100 font-bold rounded px-0.5'
                                  } else if (isSentenceFallback) {
                                    statusClasses = 'text-title font-semibold'
                                  } else if (isTokenInSpeakingSentence) {
                                    statusClasses = 'text-title/85'
                                  }

                                  if (char === '\n') {
                                    return (
                                      <Fragment key={cpIdx}>
                                        <span
                                          ref={status === 'active' ? activeCharRef : undefined}
                                          className={`inline-flex items-center px-1 mx-0.5 rounded text-xs font-mono ${statusClasses}`}
                                          title="Xuống dòng (Enter)"
                                        >
                                          ↵
                                        </span>
                                        <span className="basis-full h-0" aria-hidden="true" />
                                      </Fragment>
                                    )
                                  }

                                  return (
                                    <span
                                      key={cpIdx}
                                      ref={status === 'active' ? activeCharRef : undefined}
                                      className={`inline-block transition-colors ${statusClasses}`}
                                    >
                                      {char}
                                    </span>
                                  )
                                })}
                              </span>
                            )
                          })}
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-baseline gap-y-1">
                          {evaluation.targetChars.map((char, cpIdx) => {
                            const status = evaluation.charStates[cpIdx] ?? 'pending'
                            const isCharSpoken =
                              speechHighlightRange !== null &&
                              cpIdx >= speechHighlightRange.startCp &&
                              cpIdx < speechHighlightRange.endCp

                            let statusClasses = 'text-title/80'

                            if (status === 'correct') {
                              statusClasses = isCharSpoken
                                ? 'bg-emerald-500/25 text-emerald-800 dark:text-emerald-300 font-bold rounded px-0.5 ring-1 ring-amber-400'
                                : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 rounded px-0.5'
                            } else if (status === 'incorrect') {
                              statusClasses = 'bg-red-500/20 text-red-600 dark:text-red-400 rounded px-0.5 underline decoration-red-500 font-bold'
                            } else if (status === 'active') {
                              statusClasses = 'border-b-2 border-app-accent bg-accent-soft/40 text-title font-bold animate-pulse'
                            } else if (isCharSpoken) {
                              statusClasses = 'bg-amber-200/80 text-amber-950 dark:bg-amber-900/60 dark:text-amber-100 font-bold rounded px-0.5 ring-1 ring-amber-400/80'
                            }

                            if (char === '\n') {
                              return (
                                <Fragment key={cpIdx}>
                                  <span
                                    ref={status === 'active' ? activeCharRef : undefined}
                                    className={`inline-flex items-center px-1 mx-0.5 rounded text-xs font-mono ${statusClasses}`}
                                    title="Xuống dòng (Enter)"
                                  >
                                    ↵
                                  </span>
                                  <span className="basis-full h-0" aria-hidden="true" />
                                </Fragment>
                              )
                            }

                            return (
                              <span
                                key={cpIdx}
                                ref={status === 'active' ? activeCharRef : undefined}
                                className={`inline-block transition-colors ${statusClasses}`}
                              >
                                {char}
                              </span>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Nghĩa tiếng Việt hỗ trợ */}
                  {preferences.showMeaning && (
                    <p className="text-xs md:text-sm text-body/90 font-serif italic pt-1 border-t border-border/50">
                      Ý nghĩa: {currentExercise.meaning}
                    </p>
                  )}
                </div>
              )
            })()}

          {/* Ô nhập liệu IME tiếng Trung */}
          <div className="space-y-2">
            <div className="relative">
              {mode === 'paragraph' ? (
                <textarea
                  ref={inputRef as React.RefObject<HTMLTextAreaElement>}
                  value={inputValue}
                  onChange={handleInputChange}
                  onFocus={handleInputFocus}
                  onKeyDown={handleInputKeyDown}
                  onCompositionStart={handleCompositionStart}
                  onCompositionUpdate={handleCompositionUpdate}
                  onCompositionEnd={handleCompositionEnd}
                  disabled={practiceStatus === 'checking' || practiceStatus === 'transitioning'}
                  rows={3}
                  placeholder={
                    practiceStatus === 'correct'
                      ? 'Chính xác! Nhấn Enter lần nữa để chuyển sang câu tiếp theo.'
                      : practiceStatus === 'incorrect'
                      ? 'Chưa chính xác. Chỉnh sửa câu rồi nhấn Enter để kiểm tra lại...'
                      : 'Bật bộ gõ tiếng Trung (Pinyin), gõ pinyin rồi chọn chữ Hán tương ứng...'
                  }
                  className={`w-full p-3.5 sm:p-4 bg-white dark:bg-[#1F2C47] border-[1.5px] rounded-2xl text-lg sm:text-xl md:text-2xl font-hanzi text-title placeholder:text-muted placeholder:text-xs sm:placeholder:text-sm placeholder:font-sans focus:outline-none transition-all shadow-xs resize-none ${
                    practiceStatus === 'correct'
                      ? 'border-emerald-500 bg-emerald-50/30 ring-4 ring-emerald-500/15'
                      : practiceStatus === 'incorrect'
                      ? 'border-amber-500/80 bg-amber-50/25 ring-4 ring-amber-500/15'
                      : 'border-stone-300 dark:border-white/15 focus:border-[#0D9488] focus:ring-4 focus:ring-[#0D9488]/15'
                  }`}
                  style={{ fontFamily: 'var(--font-chinese), sans-serif' }}
                />
              ) : (
                <input
                  ref={inputRef as React.RefObject<HTMLInputElement>}
                  type="text"
                  value={inputValue}
                  onChange={handleInputChange}
                  onFocus={handleInputFocus}
                  onKeyDown={handleInputKeyDown}
                  onCompositionStart={handleCompositionStart}
                  onCompositionUpdate={handleCompositionUpdate}
                  onCompositionEnd={handleCompositionEnd}
                  disabled={practiceStatus === 'checking' || practiceStatus === 'transitioning'}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck="false"
                  placeholder={
                    practiceStatus === 'correct'
                      ? 'Chính xác! Nhấn Enter để sang câu tiếp theo.'
                      : practiceStatus === 'incorrect'
                      ? 'Chưa đúng. Sửa lại rồi nhấn Enter...'
                      : 'Gõ pinyin rồi chọn đúng chữ Hán...'
                  }
                  className={`w-full px-3.5 sm:px-4 py-3 sm:py-3.5 min-h-[48px] sm:min-h-[52px] bg-white dark:bg-[#1F2C47] border-[1.5px] rounded-2xl text-lg sm:text-xl md:text-2xl font-hanzi text-title placeholder:text-muted placeholder:text-xs sm:placeholder:text-sm placeholder:font-sans focus:outline-none transition-all shadow-xs ${
                    practiceStatus === 'correct'
                      ? 'border-emerald-500 bg-emerald-50/30 ring-4 ring-emerald-500/15'
                      : practiceStatus === 'incorrect'
                      ? 'border-amber-500/80 bg-amber-50/25 ring-4 ring-amber-500/15'
                      : 'border-stone-300 dark:border-white/15 focus:border-[#0D9488] focus:ring-4 focus:ring-[#0D9488]/15'
                  }`}
                  style={{ fontFamily: 'var(--font-chinese), sans-serif' }}
                />
              )}

              {/* Chỉ báo trạng thái IME Composition đang xử lý */}
              {isComposing && (
                <div className="absolute right-2 sm:right-3 top-2.5 sm:top-3 px-2 py-0.5 sm:py-1 bg-amber-500/15 border border-amber-400/30 text-amber-700 dark:text-amber-400 rounded-md text-[11px] sm:text-xs font-sans flex items-center gap-1.5 animate-pulse max-w-[140px] sm:max-w-none">
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0" />
                  <span className="truncate">IME ({compositionText || 'pinyin'})...</span>
                </div>
              )}
            </div>

            {/* THÔNG BÁO TRẠNG THÁI THEO CHUẨN ENTER UX (Ngay dưới ô nhập liệu) */}
            {practiceStatus === 'correct' && (
              <div className="p-3 sm:p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-800 dark:text-emerald-200 text-xs sm:text-sm font-serif flex items-center justify-between gap-2.5 animate-in fade-in duration-200">
                <div className="flex items-center gap-2 min-w-0">
                  <CheckCircle2 className="w-4 h-4 sm:w-5 sm:h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <span className="text-xs sm:text-sm leading-snug">
                    <strong>Chính xác!</strong> Nhấn <kbd className="font-mono font-bold bg-white/90 dark:bg-emerald-950 px-1 py-0.5 rounded border border-emerald-400/40 text-emerald-900 dark:text-emerald-100 shadow-2xs text-[11px]">Enter</kbd> lần nữa để tiếp tục.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => handleNextVisualSentence()}
                  className="inline-flex items-center gap-1 px-2.5 sm:px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold rounded-lg text-xs shadow-2xs transition-all active:scale-95 cursor-pointer shrink-0 min-h-[36px]"
                  title="Chuyển sang câu tiếp theo"
                >
                  <span>Tiếp tục</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {practiceStatus === 'incorrect' && (
              <div className="p-3 sm:p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-900 dark:text-amber-200 text-xs sm:text-sm font-serif flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 animate-in fade-in duration-200">
                <div className="flex items-start sm:items-center gap-2">
                  <AlertCircle className="w-4 h-4 sm:w-5 sm:h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5 sm:mt-0" />
                  <span className="text-xs sm:text-sm leading-snug">
                    Chưa chính xác. Hãy sửa lại rồi nhấn Enter, hoặc chọn <strong>Bỏ qua câu này</strong>.
                  </span>
                </div>
                <div className="flex items-center gap-2 self-stretch sm:self-auto justify-end shrink-0 pt-1 sm:pt-0">
                  <button
                    type="button"
                    onClick={handleCheckVisualAnswer}
                    disabled={committedInput.trim().length === 0}
                    className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1 px-3 py-1.5 bg-[#B8322D] hover:bg-[#982923] text-white rounded-lg text-xs font-serif font-semibold transition-all shadow-2xs active:scale-95 cursor-pointer min-h-[36px]"
                    title="Kiểm tra lại đáp án (hoặc nhấn Enter)"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Kiểm tra lại</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleNextVisualSentence({ isSkipManual: true })}
                    className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1 px-3 py-1.5 bg-white/80 dark:bg-card border border-amber-400/50 hover:bg-white text-amber-900 dark:text-amber-300 rounded-lg text-xs font-serif font-medium transition-all shadow-2xs active:scale-95 cursor-pointer min-h-[36px]"
                    title="Bỏ qua câu này và chuyển sang câu tiếp theo (không tính đúng)"
                  >
                    <span>Bỏ qua →</span>
                  </button>
                </div>
              </div>
            )}

            {/* Bộ đếm ký tự & Phím tắt */}
            <div className="flex items-center justify-between text-xs text-muted font-serif px-1 pt-1.5">
              <span>
                Đã gõ: <strong className="text-title font-sans font-semibold">{evaluation.committedCharCount}</strong> / {evaluation.totalTargetChars} ký tự
              </span>
              <span className="hidden sm:inline text-muted/80">
                Phím tắt: <kbd className="px-1.5 py-0.5 rounded bg-page border border-border font-mono text-[11px]">Enter</kbd> {practiceStatus === 'correct' ? 'sang câu tiếp' : 'để kiểm tra'} • <kbd className="px-1.5 py-0.5 rounded bg-page border border-border font-mono text-[11px]">Alt + R</kbd> làm lại
              </span>
            </div>
          </div>

          {/* 6. BẢNG TỔNG KẾT SAU KHI HOÀN THÀNH BÀI */}
          {isCompleted && (
            <div className="p-5 md:p-6 bg-page border-2 border-app-accent/30 rounded-3xl space-y-4 animate-in fade-in duration-300 shadow-[0_4px_0_#182238]/10">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-border pb-4">
                <div className="flex items-center gap-3.5">
                  <div className="relative w-16 h-16 rounded-2xl overflow-hidden border-2 border-[#182238]/20 shadow-2xs shrink-0 bg-white">
                    <Image
                      src="/images/panda/panda-celebration.webp"
                      alt="Tiểu Bút ăn mừng chiến thắng"
                      fill
                      sizes="64px"
                      className="object-cover"
                    />
                  </div>
                  <div>
                    <h3 className="text-lg font-serif font-bold text-title">
                      {evaluation.accuracy === 100
                        ? 'Xuất sắc! Gõ chính xác tuyệt đối! 🎉'
                        : evaluation.accuracy >= 90
                        ? 'Rất tốt! Tốc độ và phản xạ ổn định! 🌟'
                        : evaluation.accuracy >= 70
                        ? 'Khá tốt! Hãy tiếp tục luyện tập!'
                        : 'Hoàn thành bài! Hãy chú ý các lỗi sai bên dưới.'}
                    </h3>
                    <p className="text-xs text-muted font-sans mt-0.5">
                      Thời gian: {elapsedSeconds}s • Tốc độ: {evaluation.cpm} CPM • Độ chính xác: {evaluation.accuracy}%
                    </p>
                  </div>
                </div>

                <div className="hidden sm:flex items-center gap-2">
                  <button
                    onClick={resetExercise}
                    className="flex items-center gap-1.5 px-3.5 sm:px-4 py-2 bg-[#FFF9F3] border border-[#E9DDD1] hover:border-[#DDD0C2] hover:bg-[#F6EDE3] rounded-xl text-xs md:text-sm font-serif text-[#243047] transition-all active:scale-[0.98] touch-manipulation min-h-[44px] shadow-2xs cursor-pointer"
                  >
                    <RotateCcw className="w-4 h-4" />
                    <span>Làm lại</span>
                  </button>
                  <button
                    onClick={() => handleNextVisualSentence()}
                    disabled={currentIndex >= exercises.length - 1}
                    className="flex items-center gap-1.5 px-4 py-2 bg-[#B8322D] hover:bg-[#982923] disabled:opacity-45 disabled:cursor-not-allowed text-white rounded-xl text-xs md:text-sm font-serif font-medium transition-all shadow-2xs active:scale-[0.98] touch-manipulation min-h-[44px] cursor-pointer"
                  >
                    <span>{currentIndex >= exercises.length - 1 ? 'Đã hết câu' : 'Câu tiếp theo'}</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Chi tiết vị trí sai nếu có */}
              {evaluation.errors.length > 0 ? (
                <div className="space-y-2">
                  <p className="text-xs font-serif font-semibold text-red-600 dark:text-red-400 flex items-center gap-1.5">
                    <XCircle className="w-4 h-4" />
                    <span>Các vị trí cần rút kinh nghiệm ({evaluation.errors.length} lỗi):</span>
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2 text-xs font-serif">
                    {evaluation.errors.slice(0, 6).map((err, i) => (
                      <div key={i} className="p-2 rounded-lg bg-card border border-border/80 flex items-center justify-between">
                        <span className="text-muted">Ký tự {err.index}:</span>
                        <div className="flex items-center gap-1.5">
                          <span className="text-red-500 font-bold line-through">{err.actual}</span>
                          <span className="text-muted">→</span>
                          <span className="text-emerald-600 font-bold">{err.expected}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="flex items-center gap-2 text-emerald-600 dark:text-emerald-400 text-xs font-serif">
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Bạn đã chọn chính xác toàn bộ chữ Hán từ bộ gõ Pinyin!</span>
                </div>
              )}
            </div>
          )}

          {/* Các nút hành động điều hướng */}
          {/* Mobile Grid 2x2 (Hàng 1: Câu trước, Làm lại. Hàng 2: Kiểm tra, Bỏ qua câu này / Tiếp theo) */}
          <div className="grid grid-cols-2 gap-2 sm:hidden pt-3.5 pb-2 w-full">
            {/* Hàng 1 - Cột 1: Câu trước */}
            <button
              type="button"
              onClick={handlePrev}
              disabled={currentIndex === 0}
              className="w-full flex items-center justify-center gap-1.5 px-2.5 py-2.5 bg-[#FFF9F3] dark:bg-[#1F2C47] border border-[#E9DDD1] dark:border-white/10 rounded-xl text-xs font-serif text-[#243047] dark:text-slate-200 disabled:opacity-35 disabled:cursor-not-allowed transition-all active:scale-[0.98] touch-manipulation min-h-[46px] shadow-2xs cursor-pointer select-none"
              title="Quay lại câu trước"
            >
              <ArrowLeft className="w-4 h-4 shrink-0" />
              <span className="truncate font-medium">Câu trước</span>
            </button>

            {/* Hàng 1 - Cột 2: Làm lại */}
            <button
              type="button"
              onClick={resetExercise}
              className="w-full flex items-center justify-center gap-1.5 px-2.5 py-2.5 bg-[#FFF9F3] dark:bg-[#1F2C47] border border-[#E9DDD1] dark:border-white/10 hover:border-[#DDD0C2] hover:bg-[#F6EDE3] rounded-xl text-xs font-serif text-[#243047] dark:text-slate-200 transition-all active:scale-[0.98] touch-manipulation min-h-[46px] shadow-2xs cursor-pointer select-none"
              title="Làm lại câu hiện tại"
            >
              <RotateCcw className="w-4 h-4 shrink-0" />
              <span className="truncate font-medium">Làm lại</span>
            </button>

            {/* Hàng 2 - Cột 1: Kiểm tra */}
            {practiceStatus !== 'correct' ? (
              <button
                type="button"
                onClick={handleCheckVisualAnswer}
                disabled={committedInput.trim().length === 0}
                className="w-full flex items-center justify-center gap-1.5 px-2.5 py-2.5 bg-[#243047] text-white hover:bg-[#1A2436] disabled:opacity-40 disabled:cursor-not-allowed rounded-xl text-xs font-serif font-semibold transition-all active:scale-[0.98] touch-manipulation min-h-[46px] shadow-2xs cursor-pointer select-none"
                title="Kiểm tra đáp án (hoặc nhấn phím Enter)"
              >
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span className="truncate">Kiểm tra</span>
              </button>
            ) : (
              <div className="w-full flex items-center justify-center gap-1.5 px-2.5 py-2.5 bg-emerald-500/15 border border-emerald-500/30 text-emerald-700 dark:text-emerald-400 rounded-xl text-xs font-serif font-semibold min-h-[46px] select-none">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span className="truncate">Đã chính xác</span>
              </div>
            )}

            {/* Hàng 2 - Cột 2: Bỏ qua câu này / Tiếp theo / Hoàn thành */}
            <button
              type="button"
              onClick={() => handleNextVisualSentence({ isSkipManual: practiceStatus !== 'correct' })}
              disabled={currentIndex >= exercises.length - 1 && practiceStatus === 'correct'}
              className={`w-full flex items-center justify-center gap-1.5 px-2.5 py-2.5 rounded-xl text-xs font-serif font-semibold transition-all shadow-2xs active:scale-[0.98] touch-manipulation min-h-[46px] cursor-pointer select-none ${
                practiceStatus === 'correct'
                  ? 'bg-[#B8322D] hover:bg-[#982923] text-white'
                  : 'bg-[#FFF9F3] dark:bg-[#1F2C47] border border-[#E9DDD1] dark:border-white/10 hover:border-app-accent hover:text-app-accent text-title'
              }`}
              title={practiceStatus === 'correct' ? 'Chuyển sang câu tiếp theo (Enter)' : 'Bỏ qua câu này (không tính đúng)'}
            >
              <span className="truncate">
                {currentIndex >= exercises.length - 1
                  ? practiceStatus === 'correct'
                    ? 'Hoàn thành'
                    : 'Kết thúc bài'
                  : practiceStatus === 'correct'
                  ? mode === 'sentence' ? 'Câu tiếp' : 'Tiếp theo'
                  : 'Bỏ qua câu này'}
              </span>
              <ArrowRight className="w-4 h-4 shrink-0" />
            </button>
          </div>

          {/* Desktop Single-row (sm trở lên: Giữ nguyên 4 nút trên 1 hàng khi đủ không gian) */}
          <div className="hidden sm:flex items-center justify-between gap-2 pt-2 pb-2">
            <button
              type="button"
              onClick={handlePrev}
              disabled={currentIndex === 0}
              className="flex items-center gap-1.5 px-3 py-2 text-sm text-[#243047] dark:text-slate-300 hover:text-[#B8322D] disabled:opacity-35 disabled:cursor-not-allowed font-serif whitespace-nowrap transition-colors active:scale-[0.98] touch-manipulation min-h-[44px] rounded-xl cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4 shrink-0" />
              <span className="whitespace-nowrap">Câu trước</span>
            </button>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={resetExercise}
                className="flex items-center justify-center gap-1.5 px-3.5 py-2 bg-[#FFF9F3] dark:bg-[#1F2C47] border border-[#E9DDD1] dark:border-white/10 hover:border-[#DDD0C2] hover:bg-[#F6EDE3] rounded-xl text-sm font-serif text-[#243047] dark:text-slate-200 transition-all active:scale-[0.98] touch-manipulation min-h-[44px] shadow-2xs cursor-pointer shrink-0"
                title="Làm lại từ đầu"
              >
                <RotateCcw className="w-4 h-4 shrink-0" />
                <span className="whitespace-nowrap">Làm lại</span>
              </button>

              {practiceStatus !== 'correct' && (
                <button
                  type="button"
                  onClick={handleCheckVisualAnswer}
                  disabled={committedInput.trim().length === 0}
                  className="flex items-center gap-1.5 px-4 py-2 bg-[#243047] text-white hover:bg-[#1A2436] disabled:opacity-40 disabled:cursor-not-allowed rounded-xl text-sm font-serif font-semibold whitespace-nowrap transition-all active:scale-[0.98] touch-manipulation min-h-[44px] shadow-2xs cursor-pointer shrink-0"
                  title="Kiểm tra đáp án (hoặc nhấn phím Enter)"
                >
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span className="whitespace-nowrap">Kiểm tra</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => handleNextVisualSentence({ isSkipManual: practiceStatus !== 'correct' })}
                disabled={currentIndex >= exercises.length - 1 && practiceStatus === 'correct'}
                className={`flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm font-serif font-semibold whitespace-nowrap transition-all shadow-2xs active:scale-[0.98] touch-manipulation min-h-[44px] cursor-pointer shrink-0 ${
                  practiceStatus === 'correct'
                    ? 'bg-[#B8322D] hover:bg-[#982923] text-white'
                    : 'bg-[#FFF9F3] dark:bg-[#1F2C47] border border-[#E9DDD1] dark:border-white/10 hover:border-app-accent hover:text-app-accent text-title'
                }`}
                title={practiceStatus === 'correct' ? 'Chuyển sang câu tiếp theo (Enter)' : 'Bỏ qua câu này (không tính đúng)'}
              >
                <span className="whitespace-nowrap">
                  {currentIndex >= exercises.length - 1
                    ? practiceStatus === 'correct'
                      ? 'Hoàn thành'
                      : 'Kết thúc bài'
                    : practiceStatus === 'correct'
                    ? mode === 'sentence' ? 'Câu tiếp' : 'Tiếp theo'
                    : 'Bỏ qua câu này'}
                </span>
                <ArrowRight className="w-4 h-4 shrink-0" />
              </button>
            </div>
          </div>
        </div>
                ) : (
                  <div className="p-10 text-center bg-white dark:bg-[#182238] border border-stone-300 dark:border-white/15 rounded-2xl shadow-sm space-y-3">
                    {loadingExercises ? (
                      <>
                        <Loader2 className="w-8 h-8 text-[#B8322D] animate-spin mx-auto" />
                        <h3 className="text-base font-serif font-semibold text-title">
                          Đang tải bài tập từ cơ sở dữ liệu...
                        </h3>
                        <p className="text-xs text-muted font-serif">Vui lòng chờ giây lát</p>
                      </>
                    ) : (
                      <>
                        <BookOpen className="w-10 h-10 text-muted mx-auto" />
                        <h3 className="text-base font-serif font-semibold text-title">Chưa có bài tập cho mục này</h3>
                        <p className="text-xs text-muted font-serif">
                          {onlyUnlearnedFilter
                            ? 'Tuyệt vời! Bạn không có từ vựng nào chưa thuộc trong danh mục này.'
                            : 'Vui lòng chọn phân loại hoặc bài học khác.'}
                        </p>
                        {onlyUnlearnedFilter && (
                          <button
                            type="button"
                            onClick={() => {
                              setOnlyUnlearnedFilter(false)
                              resetExercise()
                            }}
                            className="px-4 py-2 rounded-xl bg-[#B8322D] text-white text-xs font-serif font-semibold shadow-xs hover:bg-[#982923] transition-colors cursor-pointer"
                          >
                            Xem tất cả từ vựng
                          </button>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>

              {/* CỘT PHẢI (4/12): THỐNG KÊ TIẾN ĐỘ & BỘ LỌC / ÂM THANH ĐỒNG BỘ */}
              <aside className="lg:col-span-4 space-y-4 lg:sticky lg:top-24 min-w-0">
                {/* Card 1: Thanh tiến độ + Lưới thống kê 2x2 */}
                <div className="bg-white dark:bg-[#182238] border border-stone-300 dark:border-white/15 rounded-2xl p-4 shadow-sm space-y-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-serif font-bold uppercase tracking-wider text-stone-700 dark:text-slate-200">
                      Tiến độ &amp; Thống kê
                    </span>
                    <span className="text-xs font-sans font-bold text-[#B8322D] tabular-nums">
                      {exercises.length > 0
                        ? `${Math.min(
                            100,
                            Math.round(
                              ((currentIndex + (practiceStatus === 'correct' ? 1 : 0)) / exercises.length) * 100
                            )
                          )}%`
                        : '0%'}
                    </span>
                  </div>

                  <div className="w-full h-2 bg-stone-100 dark:bg-[#202B45] rounded-full overflow-hidden">
                    <div
                      className="h-full bg-[#B8322D] rounded-full transition-all duration-300"
                      style={{
                        width: `${
                          exercises.length > 0
                            ? Math.min(
                                100,
                                Math.round(
                                  ((currentIndex + (practiceStatus === 'correct' ? 1 : 0)) / exercises.length) * 100
                                )
                              )
                            : 0
                        }%`,
                      }}
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="rounded-xl bg-[#FAF7F2] dark:bg-[#202B45] border border-stone-200 dark:border-white/10 p-2.5">
                      <div className="flex items-center gap-1.5 text-[11px] font-serif text-stone-500 dark:text-slate-400">
                        <Clock className="w-3.5 h-3.5 text-[#0D9488] shrink-0" />
                        <span>Thời gian</span>
                      </div>
                      <p className="text-base font-sans font-bold text-stone-900 dark:text-white mt-0.5 tabular-nums">
                        {formatTime(elapsedSeconds)}
                      </p>
                    </div>

                    <div className="rounded-xl bg-[#FAF7F2] dark:bg-[#202B45] border border-stone-200 dark:border-white/10 p-2.5">
                      <div className="flex items-center gap-1.5 text-[11px] font-serif text-stone-500 dark:text-slate-400">
                        <Zap className="w-3.5 h-3.5 text-[#B8322D] shrink-0" />
                        <span>Tốc độ</span>
                      </div>
                      <p className="text-base font-sans font-bold text-stone-900 dark:text-white mt-0.5 tabular-nums">
                        {evaluation.cpm} <span className="text-[11px] font-normal text-stone-500">CPM</span>
                      </p>
                    </div>

                    <div className="rounded-xl bg-[#FAF7F2] dark:bg-[#202B45] border border-stone-200 dark:border-white/10 p-2.5">
                      <div className="flex items-center gap-1.5 text-[11px] font-serif text-stone-500 dark:text-slate-400">
                        <Target className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                        <span>Độ chính xác</span>
                      </div>
                      <p className="text-base font-sans font-bold text-emerald-600 dark:text-emerald-400 mt-0.5 tabular-nums">
                        {evaluation.accuracy}%
                      </p>
                    </div>

                    <div className="rounded-xl bg-[#FAF7F2] dark:bg-[#202B45] border border-stone-200 dark:border-white/10 p-2.5">
                      <div className="flex items-center gap-1.5 text-[11px] font-serif text-stone-500 dark:text-slate-400">
                        <Layers className="w-3.5 h-3.5 text-stone-600 dark:text-slate-300 shrink-0" />
                        <span>
                          {mode === 'paragraph' ? 'Đoạn hiện tại' : mode === 'vocabulary' ? 'Mục luyện' : 'Câu hiện tại'}
                        </span>
                      </div>
                      <p className="text-base font-sans font-bold text-stone-900 dark:text-white mt-0.5 tabular-nums">
                        {exercises.length > 0 ? `${currentIndex + 1}/${exercises.length}` : '0/0'}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Card 2: Bộ lọc bài học & Điều khiển âm thanh */}
                <div className="bg-white dark:bg-[#182238] border border-stone-300 dark:border-white/15 rounded-2xl p-4 shadow-sm space-y-4">
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-serif font-bold uppercase tracking-wider text-stone-700 dark:text-slate-200 flex items-center gap-1.5">
                        <BookOpen className="w-3.5 h-3.5 text-[#B8322D]" />
                        <span>Bộ lọc &amp; Chọn bài</span>
                      </span>
                      {exercises.length > 0 && (
                        <span className="text-[11px] font-sans text-stone-500 tabular-nums">
                          {exercises.length} bài
                        </span>
                      )}
                    </div>

                    {/* Bộ lọc cho HSK */}
                    {mode === 'hsk' && (
                      <div className="space-y-2.5">
                        <div className="grid grid-cols-6 gap-1">
                          {[1, 2, 3, 4, 5, 6].map((lvl) => (
                            <button
                              key={lvl}
                              type="button"
                              onClick={() => {
                                stopSpeech()
                                setHskLevel(lvl)
                                setSelectedLessonId('')
                                setHskLesson(0)
                                setCurrentIndex(0)
                                resetExercise()
                              }}
                              className={`py-1.5 rounded-lg text-[11px] font-serif font-bold border transition-colors cursor-pointer ${
                                hskLevel === lvl
                                  ? 'bg-[#B8322D] text-white border-[#B8322D]'
                                  : 'bg-[#FAF7F2] dark:bg-[#202B45] border-stone-200 dark:border-white/10 text-stone-700 dark:text-slate-300 hover:border-stone-400'
                              }`}
                            >
                              HSK {lvl}
                            </button>
                          ))}
                        </div>

                        <div>
                          <label htmlFor="typing-hsk-lesson" className="sr-only">
                            Chọn bài học HSK
                          </label>
                          {systemLessons.length > 0 ? (
                            <select
                              id="typing-hsk-lesson"
                              value={selectedLessonId}
                              onChange={(e) => {
                                stopSpeech()
                                setSelectedLessonId(e.target.value)
                                setCurrentIndex(0)
                                resetExercise()
                              }}
                              disabled={loadingLessons}
                              className="w-full h-9 px-2.5 rounded-xl bg-[#FAF7F2] dark:bg-[#202B45] border border-stone-300 dark:border-white/15 text-xs font-serif text-stone-800 dark:text-slate-100 focus:outline-none focus:border-[#B8322D]"
                            >
                              <option value="">Tất cả bài học (HSK {hskLevel})</option>
                              {systemLessons.map((lesson) => (
                                <option key={lesson.id} value={lesson.id}>
                                  Bài {lesson.lessonNumber}: {lesson.title}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <select
                              id="typing-hsk-lesson"
                              value={hskLesson}
                              onChange={(e) => {
                                stopSpeech()
                                setHskLesson(Number(e.target.value))
                                setCurrentIndex(0)
                                resetExercise()
                              }}
                              className="w-full h-9 px-2.5 rounded-xl bg-[#FAF7F2] dark:bg-[#202B45] border border-stone-300 dark:border-white/15 text-xs font-serif text-stone-800 dark:text-slate-100 focus:outline-none focus:border-[#B8322D]"
                            >
                              <option value={0}>Tất cả bài học (HSK {hskLevel})</option>
                              {getHskLessonNumbers(hskLevel).map((num) => (
                                <option key={num} value={num}>
                                  Bài {num}
                                </option>
                              ))}
                            </select>
                          )}
                        </div>

                        <label className="flex items-center gap-2 text-xs font-serif text-stone-700 dark:text-slate-300 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={onlyUnlearnedFilter}
                            onChange={(e) => {
                              stopSpeech()
                              setOnlyUnlearnedFilter(e.target.checked)
                              setCurrentIndex(0)
                              resetExercise()
                            }}
                            className="rounded border-stone-300 text-[#B8322D] focus:ring-[#B8322D]"
                          />
                          <span>Chỉ luyện từ chưa thuộc</span>
                        </label>
                      </div>
                    )}

                    {/* Bộ lọc cho Câu mẫu & Đoạn văn */}
                    {(mode === 'sentence' || mode === 'paragraph') && (
                      <div className="space-y-2.5">
                        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-2 gap-1.5">
                          {[
                            { value: 'all', label: 'Tất cả' },
                            { value: 'Sơ cấp', label: 'Sơ cấp' },
                            { value: 'Trung cấp', label: 'Trung cấp' },
                            { value: 'Nâng cao', label: 'Nâng cao' },
                          ].map((opt) => (
                            <button
                              key={opt.value}
                              type="button"
                              onClick={() => {
                                stopSpeech()
                                setLevelFilter(opt.value)
                                setCurrentIndex(0)
                                resetExercise()
                              }}
                              className={`py-1.5 px-2 rounded-lg text-[11px] font-serif font-semibold border transition-colors cursor-pointer ${
                                levelFilter === opt.value
                                  ? 'bg-[#1C1917] text-white border-[#1C1917] dark:bg-[#0D9488] dark:border-[#0D9488]'
                                  : 'bg-[#FAF7F2] dark:bg-[#202B45] border-stone-200 dark:border-white/10 text-stone-700 dark:text-slate-300 hover:border-stone-400'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>

                        {mode === 'sentence' && (
                          <div>
                            <label htmlFor="typing-sentence-category" className="sr-only">
                              Chủ đề câu mẫu
                            </label>
                            <select
                              id="typing-sentence-category"
                              value={categoryFilter}
                              onChange={(e) => {
                                stopSpeech()
                                setCategoryFilter(e.target.value)
                                setCurrentIndex(0)
                                resetExercise()
                              }}
                              className="w-full h-9 px-2.5 rounded-xl bg-[#FAF7F2] dark:bg-[#202B45] border border-stone-300 dark:border-white/15 text-xs font-serif text-stone-800 dark:text-slate-100 focus:outline-none focus:border-[#B8322D]"
                            >
                              <option value="all">Tất cả chủ đề</option>
                              {VIETNAMESE_PROVERB_CATEGORIES.filter((c) => c !== 'Tất cả').map((cat) => (
                                <option key={cat} value={cat}>
                                  {cat}
                                </option>
                              ))}
                            </select>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Dropdown nhảy nhanh câu/đoạn */}
                    {exercises.length > 0 && (
                      <div>
                        <label htmlFor="typing-quick-select" className="sr-only">
                          Chọn câu hoặc đoạn nhanh
                        </label>
                        <select
                          id="typing-quick-select"
                          value={Math.min(currentIndex, exercises.length - 1)}
                          onChange={(e) => {
                            stopSpeech()
                            setCurrentIndex(Number(e.target.value))
                            resetExercise()
                          }}
                          className="w-full h-9 px-2.5 rounded-xl bg-[#FAF7F2] dark:bg-[#202B45] border border-stone-300 dark:border-white/15 text-xs font-serif text-stone-800 dark:text-slate-100 focus:outline-none focus:border-[#B8322D]"
                        >
                          {exercises.map((ex, idx) => (
                            <option key={ex.id || idx} value={idx}>
                              {mode === 'paragraph' ? 'Đoạn' : 'Câu'} {idx + 1} / {exercises.length}
                              {ex.titleVi ? ` — ${ex.titleVi}` : ''}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>

                  {/* Điều khiển âm thanh tích hợp gọn */}
                  <TypingAudioControls
                    sentences={chineseSentences}
                    currentSentenceIndex={audioSentenceIndex}
                    speakingSentenceIndex={speakingSentenceIndex}
                    speechStatus={speechStatus}
                    readingMode={readingMode}
                    speechRate={speechRate}
                    onRateChange={handleRateChange}
                    onPlayAll={handlePlayAll}
                    onPlayCurrentSentence={handlePlayCurrentSentence}
                    onPause={handlePauseSpeech}
                    onResume={handleResumeSpeech}
                    onStop={stopSpeech}
                    selectedVoiceURI={selectedVoiceURI}
                    onVoiceChange={handleVoiceChange}
                    availableVoices={availableVoices}
                    hasVoiceWarning={hasVoiceWarning}
                    typingSoundEnabled={Boolean(preferences.soundEffects)}
                    onToggleTypingSound={handleToggleTypingSound}
                    speakOnType={preferences.speakOnType !== false}
                    onToggleSpeakOnType={handleToggleSpeakOnType}
                    autoSpeakNext={Boolean(preferences.autoSpeakNext)}
                    onToggleAutoSpeakNext={handleToggleAutoSpeakNext}
                    onPrevSentence={handlePrevSentenceAudio}
                    onNextSentence={handleNextSentenceAudio}
                    isAudioFinished={isAudioFinished}
                    embedded={true}
                  />
                </div>
              </aside>
            </div>
          )}
        </>
      )}

      {/* 7. MODAL HƯỚNG DẪN GÕ CHỮ HÁN PINYIN IME (Mở qua nút ? Hướng dẫn IME trên Workspace Header) */}
      {showImeGuide && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={closeImeGuide}
          role="dialog"
          aria-modal="true"
          aria-label="Hướng dẫn gõ chữ Hán bằng bộ gõ Pinyin IME"
        >
          <div
            className="bg-white dark:bg-[#182238] border-2 border-[#182238] dark:border-[#384869] rounded-3xl w-full max-w-lg p-5 sm:p-6 shadow-[0_6px_0_#182238] space-y-4 animate-in fade-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <span className="p-2.5 rounded-2xl bg-[#FFF9F3] dark:bg-[#202B45] border-2 border-[#182238] text-[#B8322D] shadow-[0_2px_0_#182238] shrink-0">
                  <Keyboard className="w-5 h-5" />
                </span>
                <div>
                  <h3 className="font-serif font-bold text-base sm:text-lg text-[#182238] dark:text-white">
                    Hướng dẫn gõ chữ Hán (Pinyin IME)
                  </h3>
                  <p className="text-xs text-muted font-sans">
                    Dùng bộ gõ tiếng Trung có sẵn trên Windows, macOS hoặc điện thoại
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeImeGuide}
                className="p-1.5 rounded-xl text-muted hover:text-title hover:bg-page transition-colors cursor-pointer"
                aria-label="Đóng hướng dẫn IME"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <ol className="space-y-2.5 text-xs sm:text-sm font-serif text-[#182238] dark:text-slate-200 bg-[#FAF7F2] dark:bg-[#202B45] border border-[#182238]/15 rounded-2xl p-4">
              <li className="flex gap-2">
                <span className="font-sans font-bold text-[#B8322D]">1.</span>
                <span>
                  Chuyển bàn phím sang tiếng Trung Giản thể: nhấn <kbd className="px-1.5 py-0.5 rounded bg-white dark:bg-card border border-border font-mono text-[11px] font-bold">Win + Space</kbd> (Windows) hoặc <kbd className="px-1.5 py-0.5 rounded bg-white dark:bg-card border border-border font-mono text-[11px] font-bold">Ctrl + Space</kbd> (Mac).
                </span>
              </li>
              <li className="flex gap-2">
                <span className="font-sans font-bold text-[#B8322D]">2.</span>
                <span>
                  Gõ Pinyin không dấu thanh điệu (ví dụ: <code className="px-1.5 py-0.5 rounded bg-white dark:bg-card border border-border font-mono font-bold text-[#B8322D]">nihao</code>). Trong lúc cửa sổ gợi ý đang mở, hệ thống sẽ không chấm lỗi sớm.
                </span>
              </li>
              <li className="flex gap-2">
                <span className="font-sans font-bold text-[#B8322D]">3.</span>
                <span>
                  Nhấn <kbd className="px-1.5 py-0.5 rounded bg-white dark:bg-card border border-border font-mono text-[11px] font-bold">Space</kbd> hoặc phím số để chọn chữ Hán <strong className="font-hanzi text-base text-[#182238] dark:text-white">你好</strong>, sau đó nhấn <kbd className="px-1.5 py-0.5 rounded bg-white dark:bg-card border border-border font-mono text-[11px] font-bold">Enter</kbd> để kiểm tra.
                </span>
              </li>
            </ol>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={closeImeGuide}
                className="px-4 py-2 rounded-xl bg-[#B8322D] hover:bg-[#982923] text-white text-xs sm:text-sm font-serif font-bold shadow-[0_2px_0_#7A1D1A] transition-all cursor-pointer"
              >
                Đã hiểu, đóng lại
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 8. MODAL LỊCH SỬ LUYỆN TẬP & THỐNG KÊ */}
      {showHistoryModal && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl w-full max-w-2xl max-h-[85vh] flex flex-col shadow-xl overflow-hidden animate-in fade-in zoom-in-95 duration-200">
            {/* Modal Header */}
            <div className="p-5 border-b border-border flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <span className="p-2 rounded-xl bg-accent-soft text-app-accent">
                  <History className="w-5 h-5" />
                </span>
                <div>
                  <h3 className="font-serif font-bold text-lg text-title">Lịch sử & Thống kê luyện gõ</h3>
                  <p className="text-xs text-muted font-sans">Tiến độ và tốc độ đánh máy lưu cục bộ trên thiết bị</p>
                </div>
              </div>
              <button
                onClick={() => setShowHistoryModal(false)}
                className="p-1.5 rounded-lg text-muted hover:text-title hover:bg-page transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body: Thống kê tổng quan & Danh sách */}
            <div className="p-5 overflow-y-auto space-y-6">
              {/* Thống kê 4 ô */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3 bg-page rounded-xl border border-border text-center">
                  <p className="text-[11px] text-muted font-sans">Tổng bài đã gõ</p>
                  <p className="text-xl font-serif font-bold text-title mt-0.5">{stats?.totalSessions || 0}</p>
                </div>
                <div className="p-3 bg-page rounded-xl border border-border text-center">
                  <p className="text-[11px] text-muted font-sans">Kỷ lục CPM</p>
                  <p className="text-xl font-serif font-bold text-app-accent mt-0.5">{stats?.bestCPM || 0}</p>
                </div>
                <div className="p-3 bg-page rounded-xl border border-border text-center">
                  <p className="text-[11px] text-muted font-sans">Độ chính xác TB</p>
                  <p className="text-xl font-serif font-bold text-jade mt-0.5">{stats?.averageAccuracy || 100}%</p>
                </div>
                <div className="p-3 bg-page rounded-xl border border-border text-center">
                  <p className="text-[11px] text-muted font-sans">Tổng ký tự</p>
                  <p className="text-xl font-serif font-bold text-title mt-0.5">{stats?.totalCharactersTyped || 0}</p>
                </div>
              </div>

              {/* Danh sách các lần luyện tập gần nhất */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="font-serif font-semibold text-sm text-title">Các lần luyện tập gần đây</h4>
                  {historyList.length > 0 && (
                    <button
                      onClick={() => {
                        if (confirm('Bạn có chắc chắn muốn xóa toàn bộ lịch sử luyện gõ?')) {
                          clearTypingHistory()
                          setHistoryList([])
                          setStats(getTypingStats())
                        }
                      }}
                      className="text-xs text-muted hover:text-red-500 font-serif underline transition-colors"
                    >
                      Xóa lịch sử
                    </button>
                  )}
                </div>

                {historyList.length > 0 ? (
                  <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                    {historyList.map((item) => (
                      <div
                        key={item.id}
                        className="p-3 bg-page rounded-xl border border-border flex items-center justify-between text-xs font-serif"
                      >
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-title capitalize">
                              {item.mode === 'sentence'
                                ? 'Câu mẫu'
                                : item.mode === 'vocabulary'
                                ? 'Từ vựng'
                                : item.mode === 'paragraph'
                                ? 'Đoạn văn'
                                : 'HSK'}
                            </span>
                            <span className="text-[10px] px-1.5 py-0.2 rounded bg-card border border-border text-muted">
                              {item.level}
                            </span>
                          </div>
                          <p className="text-[11px] text-muted">
                            {new Date(item.date).toLocaleDateString('vi-VN')} {new Date(item.date).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })} • {item.timeSeconds}s
                          </p>
                        </div>

                        <div className="text-right">
                          <p className="font-bold text-title">{item.cpm} CPM</p>
                          <p className="text-[11px] text-jade font-medium">{item.accuracy}% chính xác</p>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-center py-8 text-xs text-muted font-serif bg-page rounded-xl border border-border">
                    Chưa có lượt luyện tập nào. Hãy bắt đầu gõ câu đầu tiên của bạn!
                  </p>
                )}
              </div>
            </div>

            {/* Modal Footer */}
            <div className="p-4 border-t border-border bg-page/50 flex justify-end">
              <button
                onClick={() => setShowHistoryModal(false)}
                className="px-4 py-2 bg-title text-white rounded-xl text-xs md:text-sm font-serif hover:opacity-90 transition-all"
              >
                Đóng
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
