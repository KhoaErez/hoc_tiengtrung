'use client'

import { useState, useMemo, useCallback } from 'react'
import Link from 'next/link'
import { radicals, strokeGroups, type Radical } from '@/data/radicals'
import { toggleLearned, isLearned } from '@/lib/radicals-storage'
import {
  ArrowLeft,
  ArrowRight,
  RotateCcw,
  Shuffle,
  CheckCircle,
  ChevronLeft,
  Layers,
} from 'lucide-react'
import { AudioButton } from '@/components/ui/audio-button'
import { AudioSpeedSelector } from '@/components/ui/audio-speed-selector'
import { stopAllAudio } from '@/lib/tts/tts-engine'

function shuffleArray<T>(array: T[]): T[] {
  const shuffled = [...array]
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]
  }
  return shuffled
}

type FilterMode = 'all' | number

export default function FlashcardClient() {
  const [strokeFilter, setStrokeFilter] = useState<FilterMode>('all')
  const [isShuffled, setIsShuffled] = useState(false)
  const [currentIndex, setCurrentIndex] = useState(0)
  const [isFlipped, setIsFlipped] = useState(false)
  const [learnedMap, setLearnedMap] = useState<Record<number, boolean>>({})

  const deck = useMemo(() => {
    let filtered: Radical[] = strokeFilter === 'all'
      ? [...radicals]
      : radicals.filter((r) => r.strokes === strokeFilter)
    if (isShuffled) filtered = shuffleArray(filtered)
    return filtered
  }, [strokeFilter, isShuffled])

  const currentRadical = deck[currentIndex]

  const goNext = useCallback(() => {
    stopAllAudio()
    if (currentIndex < deck.length - 1) {
      setCurrentIndex((i) => i + 1)
      setIsFlipped(false)
    }
  }, [currentIndex, deck.length])

  const goPrev = useCallback(() => {
    stopAllAudio()
    if (currentIndex > 0) {
      setCurrentIndex((i) => i - 1)
      setIsFlipped(false)
    }
  }, [currentIndex])

  const handleShuffle = () => {
    stopAllAudio()
    setIsShuffled(!isShuffled)
    setCurrentIndex(0)
    setIsFlipped(false)
  }

  const handleReset = () => {
    stopAllAudio()
    setCurrentIndex(0)
    setIsFlipped(false)
  }

  const handleToggleLearned = () => {
    if (!currentRadical) return
    const newState = toggleLearned(currentRadical.id)
    setLearnedMap((prev) => ({ ...prev, [currentRadical.id]: newState }))
  }

  const getLearnedState = (id: number): boolean => {
    if (id in learnedMap) return learnedMap[id]
    return isLearned(id)
  }

  if (!currentRadical) {
    return (
      <div className="text-center py-16 space-y-3">
        <div className="text-5xl">📭</div>
        <p className="text-muted font-serif">Không có bộ thủ nào phù hợp.</p>
        <Link href="/radicals" className="text-app-accent hover:text-accent-hover font-serif text-sm underline">
          Quay lại danh sách
        </Link>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <Link
          href="/radicals"
          className="flex items-center gap-2 text-muted hover:text-app-accent transition-colors font-serif text-sm"
        >
          <ChevronLeft className="w-4 h-4" />
          Danh sách bộ thủ
        </Link>
        <div className="flex items-center gap-3">
          <AudioSpeedSelector variant="dropdown" size="sm" />
          <h1 className="text-lg md:text-xl font-serif text-title">Flashcard</h1>
        </div>
      </div>

      {/* Filter chips */}
      <div className="space-y-2">
        <p className="text-xs text-muted font-serif uppercase tracking-wider flex items-center gap-1.5 font-bold">
          <Layers className="w-3.5 h-3.5 text-[#B8322D]" />
          Lọc theo số nét
        </p>
        <div className="flex flex-wrap gap-1.5">
          <button
            onClick={() => { setStrokeFilter('all'); setCurrentIndex(0); setIsFlipped(false) }}
            className={`px-3.5 py-1.5 rounded-full text-xs font-serif font-bold transition-all ${
              strokeFilter === 'all'
                ? 'bg-[#B8322D] text-white border-2 border-[#182238] shadow-[0_2px_0_#182238]'
                : 'bg-white border-2 border-[#182238]/20 text-[#182238]/80 hover:border-[#182238] hover:text-[#182238]'
            }`}
          >
            Tất cả ({radicals.length})
          </button>
          {strokeGroups.map((sg) => (
            <button
              key={sg.strokes}
              onClick={() => { setStrokeFilter(sg.strokes); setCurrentIndex(0); setIsFlipped(false) }}
              className={`px-3.5 py-1.5 rounded-full text-xs font-serif font-bold transition-all ${
                strokeFilter === sg.strokes
                  ? 'bg-[#B8322D] text-white border-2 border-[#182238] shadow-[0_2px_0_#182238]'
                  : 'bg-white border-2 border-[#182238]/20 text-[#182238]/80 hover:border-[#182238] hover:text-[#182238]'
              }`}
            >
              {sg.label} ({sg.count})
            </button>
          ))}
        </div>
      </div>

      {/* Progress bar */}
      <div className="space-y-1.5">
        <div className="flex justify-between text-xs text-muted font-sans">
          <span>{currentIndex + 1} / {deck.length}</span>
          <span>{Math.round(((currentIndex + 1) / deck.length) * 100)}%</span>
        </div>
        <div className="w-full bg-track h-2 rounded-full overflow-hidden">
          <div
            className="bg-gradient-to-r from-app-accent to-[#D4553F] h-full rounded-full transition-all duration-300"
            style={{ width: `${((currentIndex + 1) / deck.length) * 100}%` }}
          />
        </div>
      </div>

      {/* Flashcard */}
      <div className="perspective-1000">
        <button
          onClick={() => setIsFlipped(!isFlipped)}
          className="w-full cursor-pointer focus:outline-none"
          aria-label={isFlipped ? 'Lật về mặt trước' : 'Lật xem đáp án'}
        >
          <div
            className={`relative w-full transition-transform duration-500 preserve-3d grid grid-cols-1 grid-rows-1 ${
              isFlipped ? 'rotate-y-180' : ''
            }`}
            style={{
              transformStyle: 'preserve-3d',
              transform: isFlipped ? 'rotateY(180deg)' : 'rotateY(0deg)',
            }}
          >
            {/* Front */}
            <div
              className={`col-start-1 row-start-1 w-full bg-white dark:bg-[#182238] border-2 border-[#182238] dark:border-[#384869] rounded-3xl p-6 sm:p-8 md:p-12 flex flex-col items-center justify-center min-h-[340px] md:min-h-[400px] shadow-[0_6px_0_#182238] dark:shadow-[0_6px_0_#0D1322] [backface-visibility:hidden] relative overflow-hidden ${
                isFlipped ? 'pointer-events-none select-none opacity-0 md:opacity-100' : 'opacity-100'
              }`}
            >
              <div className="absolute top-0 left-0 right-0 h-1.5 bg-gradient-to-r from-[#182238] via-[#B8322D] to-gold" />
              <span className="text-xs font-serif font-bold text-muted mb-4 uppercase tracking-wider">
                Nhấn để lật thẻ
              </span>
              <div className="flex items-center gap-3">
                <span
                  className="text-8xl md:text-[10rem] font-serif text-[#182238] dark:text-white leading-none"
                  style={{ fontFamily: 'var(--font-chinese), sans-serif' }}
                >
                  {currentRadical.radical}
                </span>
                <AudioButton
                  text={currentRadical.radical}
                  id={`rad-fc-front-${currentRadical.id}`}
                  size="md"
                  variant="subtle"
                  tooltip="Nghe phát âm bộ thủ"
                />
              </div>
              <div className="mt-4 flex items-center gap-2">
                <span className="text-xs px-2.5 py-0.5 rounded-full bg-[#FFF9F3] dark:bg-[#202B45] text-[#B8322D] font-bold border border-[#B8322D]/30 shadow-2xs font-sans">
                  #{currentRadical.id}
                </span>
                <span className="text-xs px-2.5 py-0.5 rounded-full bg-[#FAF7F2] dark:bg-[#1F2C47] border border-[#182238]/20 dark:border-white/10 text-[#182238] dark:text-slate-200 font-bold font-sans">
                  {currentRadical.strokes} nét
                </span>
              </div>
            </div>

            {/* Back */}
            <div
              className={`col-start-1 row-start-1 w-full bg-white dark:bg-[#182238] border-2 border-[#182238] dark:border-[#384869] rounded-3xl p-6 sm:p-8 md:p-10 flex flex-col items-center justify-center min-h-[340px] md:min-h-[400px] shadow-[0_6px_0_#182238] dark:shadow-[0_6px_0_#0D1322] [backface-visibility:hidden] [transform:rotateY(180deg)] relative overflow-hidden ${
                !isFlipped ? 'pointer-events-none select-none opacity-0 md:opacity-100' : 'opacity-100'
              }`}
            >
              <div className="absolute top-0 left-0 right-0 h-1.5 bg-gradient-to-r from-[#B8322D] via-gold to-[#10B981]" />
              <div className="flex items-center gap-3 mb-3">
                <span
                  className="text-5xl md:text-6xl font-serif text-title leading-none"
                  style={{ fontFamily: 'var(--font-chinese), sans-serif' }}
                >
                  {currentRadical.radical}
                </span>
                <AudioButton
                  text={currentRadical.radical}
                  id={`rad-fc-back-${currentRadical.id}`}
                  size="sm"
                  variant="ghost"
                  tooltip="Nghe phát âm bộ thủ"
                />
              </div>
              <p className="text-lg text-[#B8322D] dark:text-amber-300 font-sans font-semibold tracking-wide mb-1">
                {currentRadical.pinyin}
              </p>
              <p className="text-lg font-sans text-stone-600 dark:text-slate-300 font-medium mb-4">
                {currentRadical.meaning}
              </p>
              {currentRadical.variants.length > 0 && (
                <p className="text-sm text-muted font-serif mb-2">
                  Biến thể: <span className="text-title" style={{ fontFamily: 'var(--font-chinese), sans-serif' }}>{currentRadical.variants.join(' ')}</span>
                </p>
              )}
              <p className="text-sm font-serif text-body text-center leading-relaxed max-w-md mb-4">
                {currentRadical.explanation}
              </p>
              {currentRadical.examples.length > 0 && (
                <div className="flex flex-wrap gap-2 justify-center">
                  {currentRadical.examples.slice(0, 3).map((ex) => (
                    <div
                      key={ex.hanzi}
                      className="px-3 py-2 bg-page border border-border rounded-lg text-center flex flex-col items-center gap-0.5 min-w-[78px]"
                    >
                      <div className="flex items-center gap-1">
                        <span className="text-lg font-hanzi font-bold text-title" style={{ fontFamily: 'var(--font-chinese), sans-serif' }}>
                          {ex.hanzi}
                        </span>
                        <AudioButton
                          text={ex.hanzi}
                          id={`rad-fc-ex-${currentRadical.id}-${ex.hanzi}`}
                          size="xs"
                          variant="ghost"
                          tooltip={`Nghe ${ex.hanzi}`}
                        />
                      </div>
                      <span className="text-xs text-[#B8322D] dark:text-amber-300 font-sans font-medium">{ex.pinyin}</span>
                      <span className="text-xs text-stone-600 dark:text-slate-300 font-sans">{ex.meaning}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </button>
      </div>

      {/* Controls */}
      <div className="flex items-center justify-between">
        <div className="flex gap-2">
          <button
            onClick={handleShuffle}
            className={`flex items-center gap-1.5 px-3.5 py-2 border-2 rounded-xl text-sm font-serif font-bold transition-all ${
              isShuffled
                ? 'border-[#182238] bg-[#FFF9F3] text-[#B8322D] shadow-[0_2px_0_#182238]'
                : 'border-[#182238]/20 bg-white text-muted hover:border-[#182238] hover:text-[#182238]'
            }`}
            title="Xáo trộn"
          >
            <Shuffle className="w-4 h-4" />
            <span className="hidden sm:inline">Xáo trộn</span>
          </button>
          <button
            onClick={handleReset}
            className="flex items-center gap-1.5 px-3.5 py-2 border-2 border-[#182238]/20 bg-white rounded-xl text-sm font-serif font-bold text-muted hover:text-[#182238] hover:border-[#182238] transition-all"
            title="Về đầu"
          >
            <RotateCcw className="w-4 h-4" />
            <span className="hidden sm:inline">Về đầu</span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={handleToggleLearned}
            className={`flex items-center gap-1.5 px-3.5 py-2 border-2 rounded-xl text-sm font-serif font-bold transition-all ${
              getLearnedState(currentRadical.id)
                ? 'border-[#182238] bg-[#E8F5E9] text-[#2E7D32] shadow-[0_2px_0_#182238]'
                : 'border-[#182238]/20 bg-white text-muted hover:text-[#2E7D32] hover:border-[#2E7D32]'
            }`}
          >
            <CheckCircle className="w-4 h-4" />
            <span className="hidden sm:inline">{getLearnedState(currentRadical.id) ? 'Đã học' : 'Đã học?'}</span>
          </button>
        </div>
      </div>

      {/* Prev / Next */}
      <div className="flex justify-between items-center gap-4">
        <button
          onClick={goPrev}
          disabled={currentIndex === 0}
          className="flex items-center gap-2 px-5 py-2.5 bg-white border-2 border-[#182238] rounded-2xl text-sm font-serif font-bold shadow-[0_3px_0_#182238] active:translate-y-0.5 active:shadow-[0_1px_0_#182238] transition-all disabled:opacity-40 disabled:cursor-not-allowed text-[#182238]"
        >
          <ArrowLeft className="w-4 h-4" />
          Trước
        </button>
        <button
          onClick={goNext}
          disabled={currentIndex === deck.length - 1}
          className="flex items-center gap-2 px-5 py-2.5 bg-[#B8322D] text-white border-2 border-[#182238] rounded-2xl text-sm font-serif font-bold shadow-[0_3px_0_#182238] active:translate-y-0.5 active:shadow-[0_1px_0_#182238] transition-all disabled:opacity-40 disabled:cursor-not-allowed hover:bg-[#A32A26]"
        >
          Tiếp
          <ArrowRight className="w-4 h-4" />
        </button>
      </div>
    </div>
  )
}
