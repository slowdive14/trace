import React, { useState, useEffect, Suspense } from 'react';
import { lazyWithReload } from './utils/lazyWithReload';
import ChunkErrorBoundary from './components/ChunkErrorBoundary';
import { AuthProvider, useAuth } from './components/AuthContext';
import Layout from './components/Layout';
import Timeline from './components/Timeline';
import InputBar from './components/InputBar';
// 시작 화면이므로 메인 번들에 둔다 — lazy면 첫 화면 전에 청크를 받아야 한다
import TodoTab from './components/TodoTab';
import EmotionPickerModal from './components/EmotionPickerModal';

// 시작 화면(투두 탭)에 필요 없는 화면은 코드 분할한다.
// 하나의 번들을 전부 파싱해야 첫 화면이 뜨던 비용을 줄이기 위함.
const CalendarView = lazyWithReload(() => import('./components/CalendarView'));
const SearchBar = lazyWithReload(() => import('./components/SearchBar'));
const ExpenseTimeline = lazyWithReload(() => import('./components/ExpenseTimeline'));
const ExpenseInput = lazyWithReload(() => import('./components/ExpenseInput'));
const UnifiedCalendarModal = lazyWithReload(() => import('./components/UnifiedCalendarModal'));
const PhotoGallery = lazyWithReload(() => import('./components/PhotoGallery'));
const WorryTab = lazyWithReload(() => import('./components/WorryTab'));
const BrainDumpTab = lazyWithReload(() => import('./components/BrainDumpTab'));
import Toast from './components/common/Toast';
import { useToast } from './hooks/useToast';
import { addEntry } from './services/firestore';
import { findEmotionByTag, getEmotionName } from './utils/emotionTags';
import { extractTags } from './utils/tagUtils';
import { Smile } from 'lucide-react';
import type { Entry, Expense, Todo, Worry, WorryEntry, NavigationTarget } from './types/types';
import { onSnapshot, collection, query, orderBy } from 'firebase/firestore';
import { db } from './services/firebase';

type TabId = 'action' | 'braindump' | 'chore' | 'book' | 'todo' | 'expense' | 'worry';

/**
 * 화면 탭. 좁은 화면은 아래쪽 탭(label, 이모지 포함)으로, 넓은 화면은 왼쪽 메뉴(name, 글자만)로 그린다.
 * 세로로 늘어선 메뉴에서는 색색의 이모지가 오히려 어수선해 이름만 쓴다.
 */
const TABS: { id: TabId; label: string; name: string; color: string; border: string }[] = [
  { id: 'todo', label: '투두', name: '투두', color: 'text-emerald-400', border: 'border-emerald-400/50' },
  { id: 'action', label: '일상', name: '일상', color: 'text-blue-400', border: 'border-blue-400/50' },
  { id: 'chore', label: '할일', name: '할일', color: 'text-orange-400', border: 'border-orange-400/50' },
  { id: 'braindump', label: '🧠 덤프', name: '덤프', color: 'text-accent', border: 'border-accent/50' },
  { id: 'book', label: '📚 책', name: '책', color: 'text-amber-600', border: 'border-amber-600/50' },
  { id: 'expense', label: '💰 돈', name: '돈', color: 'text-rose-400', border: 'border-rose-400/50' },
  { id: 'worry', label: '🌱 고민', name: '고민', color: 'text-green-400', border: 'border-green-400/50' },
];
const RAIL_TABS = TABS.map(t => ({ id: t.id, label: t.name, color: t.color }));

const AppContent: React.FC = () => {
  const { user, loading } = useAuth();
  const [showCalendar, setShowCalendar] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [showUnifiedCalendar, setShowUnifiedCalendar] = useState(false);
  const [showGallery, setShowGallery] = useState(false);
  const [showEmotionFab, setShowEmotionFab] = useState(false);
  const [pendingEmotion, setPendingEmotion] = useState<string | null>(null);
  const [emotionNote, setEmotionNote] = useState('');
  const emotionToast = useToast();
  const [activeTab, setActiveTab] = useState<TabId>('todo');
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [selectedExpenseDate, setSelectedExpenseDate] = useState<Date | undefined>(undefined);
  const [bookSubFilter, setBookSubFilter] = useState<string | null>(null);
  const [navigationTarget, setNavigationTarget] = useState<NavigationTarget | null>(null);

  // Data for unified calendar
  const [entries, setEntries] = useState<Entry[]>([]);
  const [books, setBooks] = useState<Entry[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [todos, setTodos] = useState<Todo[]>([]);
  const [worryEntries, setWorryEntries] = useState<WorryEntry[]>([]);
  const [activeWorries, setActiveWorries] = useState<Worry[]>([]);

  // 통합 캘린더 전용 데이터(books/expenses/todos/worryEntries/worries)는
  // 모달을 처음 열 때부터 구독한다. 시작 시 전 컬렉션을 내려받느라
  // 첫 화면이 늦어지던 문제를 없애기 위함. 한 번 켜지면 계속 유지되어
  // 두 번째부터는 즉시 열린다.
  const [calendarDataEnabled, setCalendarDataEnabled] = useState(false);

  // 모달을 열 때만 구독한다.
  // 예전에는 첫 화면이 뜬 뒤 idle 시점에 미리 구독해 뒀는데, 시작 직후
  // 전 컬렉션 5개(books·expenses·todos·worryEntries·worries) 리스너가 한꺼번에
  // 붙으면서 IndexedDB 캐시 초기화와 겹쳐 앱이 멈춘 것처럼 보였다.
  // 캘린더는 자주 여는 화면이 아니므로 열 때 받는 편이 낫다.
  useEffect(() => {
    if (showUnifiedCalendar) setCalendarDataEnabled(true);
  }, [showUnifiedCalendar]);

  // 가계부·고민·브레인덤프 탭의 코드를 첫 화면이 뜨고 한가할 때 하나씩 미리 받아 둔다.
  // 처음 그 탭에 들어갈 때 코드를 받느라 '불러오는 중…'이 뜨던 시간을 없앤다.
  // (데이터 구독은 미리 붙이지 않는다: 시작 직후 한꺼번에 붙이면 앱이 멈춘 듯했던 문제가 있었다)
  useEffect(() => {
    if (!user) return;
    const loaders = [
      () => import('./components/ExpenseTimeline'),
      () => import('./components/ExpenseInput'),
      () => import('./components/WorryTab'),
      () => import('./components/BrainDumpTab'),
    ];
    const w = window as typeof window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let idleId: number | undefined;
    const next = (i: number) => {
      if (stopped || i >= loaders.length) return;
      const run = () => { loaders[i]().catch(() => { /* 실제로 들어갈 때 다시 받는다 */ }).finally(() => next(i + 1)); };
      if (w.requestIdleCallback) idleId = w.requestIdleCallback(run, { timeout: 5000 });
      else timer = setTimeout(run, 500);
    };
    timer = setTimeout(() => next(0), 3000);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      if (idleId !== undefined) w.cancelIdleCallback?.(idleId);
    };
  }, [user]);


  // Subscribe to entries
  useEffect(() => {
    if (!user) return;

    const q = query(
      collection(db, `users/${user.uid}/entries`),
      orderBy("timestamp", "desc")
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const newEntries = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data(),
        timestamp: doc.data().timestamp.toDate(),
      })) as Entry[];
      setEntries(newEntries);
    });

    return () => unsubscribe();
  }, [user]);

  // Subscribe to books (통합 캘린더 전용 → 지연 구독)
  useEffect(() => {
    if (!user || !calendarDataEnabled) return;

    const q = query(
      collection(db, `users/${user.uid}/books`),
      orderBy("timestamp", "desc")
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const newBooks = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data(),
        timestamp: doc.data().timestamp.toDate(),
      })) as Entry[];
      setBooks(newBooks);
    });

    return () => unsubscribe();
  }, [user, calendarDataEnabled]);

  // Subscribe to expenses (통합 캘린더 전용 → 지연 구독)
  useEffect(() => {
    if (!user || !calendarDataEnabled) return;

    const q = query(
      collection(db, `users/${user.uid}/expenses`),
      orderBy("timestamp", "desc")
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const newExpenses = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data(),
        timestamp: doc.data().timestamp.toDate(),
      })) as Expense[];
      setExpenses(newExpenses);
    });

    return () => unsubscribe();
  }, [user, calendarDataEnabled]);

  // Subscribe to todos (통합 캘린더 전용 → 지연 구독)
  useEffect(() => {
    if (!user || !calendarDataEnabled) return;

    const q = query(
      collection(db, `users/${user.uid}/todos`),
      orderBy("date", "desc")
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const newTodos = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data(),
        date: doc.data().date.toDate(),
      })) as Todo[];
      setTodos(newTodos);
    });

    return () => unsubscribe();
  }, [user, calendarDataEnabled]);

  // Subscribe to worry entries (통합 캘린더 전용 → 지연 구독)
  useEffect(() => {
    if (!user || !calendarDataEnabled) return;

    const q = query(
      collection(db, `users/${user.uid}/worryEntries`),
      orderBy("timestamp", "desc")
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const newWorryEntries = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data(),
        timestamp: doc.data().timestamp.toDate(),
        createdAt: doc.data().createdAt.toDate(),
      })) as WorryEntry[];
      setWorryEntries(newWorryEntries);
    });

    return () => unsubscribe();
  }, [user, calendarDataEnabled]);

  // Subscribe to active worries (통합 캘린더 전용 → 지연 구독)
  useEffect(() => {
    if (!user || !calendarDataEnabled) return;

    const q = query(
      collection(db, `users/${user.uid}/worries`),
      orderBy("startDate", "desc")
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const newWorries = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data(),
        startDate: doc.data().startDate.toDate(),
        closedAt: doc.data().closedAt ? doc.data().closedAt.toDate() : undefined,
      })) as Worry[];
      setActiveWorries(newWorries);
    });

    return () => unsubscribe();
  }, [user, calendarDataEnabled]);

  const handleSearchNavigate = (target: NavigationTarget) => {
    setShowSearch(false);

    if (target.type === 'entry' && target.category) {
      // Old 'thought' entries still exist in search - navigate to action as fallback
      const tab = target.category === 'thought' ? 'action' : target.category;
      setActiveTab(tab as any);
      setSelectedTag(null);
    } else if (target.type === 'todo') {
      setActiveTab('todo');
    } else if (target.type === 'expense') {
      setActiveTab('expense');
    }

    setNavigationTarget(target);
  };

  const handleNavigationComplete = () => {
    setNavigationTarget(null);
  };

  // 탭 바꾸기 (좁은 화면의 아래쪽 탭, 넓은 화면의 왼쪽 메뉴가 함께 쓴다)
  const selectTab = (id: string) => {
    setActiveTab(id as TabId);
    setSelectedTag(null);
    if (id === 'book') setBookSubFilter(null);
  };

  // 갤러리에서 사진 → 해당 기록(엔트리)으로 점프
  const handleGalleryJump = (entryId: string) => {
    const entry = entries.find(e => e.id === entryId);
    setShowGallery(false);
    setSelectedTag(null);
    // 'thought'는 별도 탭이 없어 일상(action) 탭으로 폴백
    const tab = entry && entry.category !== 'thought' ? entry.category : 'action';
    setActiveTab(tab);
    setNavigationTarget({ id: entryId, type: 'entry', category: entry?.category ?? 'action', timestamp: entry?.timestamp ?? new Date() });
  };

  // FAB: 감정 선택 → 메모 작성 단계로 전환
  const handlePickEmotion = (tag: string) => {
    setPendingEmotion(tag);
  };

  // 감정 + 메모를 'entries'에 action 카테고리로 저장
  const handleSaveEmotionEntry = async () => {
    if (!user || !pendingEmotion) return;
    const note = emotionNote.trim();
    const content = note ? `${note} ${pendingEmotion}` : pendingEmotion;
    try {
      await addEntry(user.uid, content, extractTags(content), 'action', undefined, 'entries', false);
      setPendingEmotion(null);
      setEmotionNote('');
      emotionToast.show();
    } catch (e) {
      console.error('Failed to log emotion:', e);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-bg-primary flex items-center justify-center text-text-secondary">
        Loading...
      </div>
    );
  }

  return (
    <Layout
      onSearch={() => setShowSearch(true)}
      onCalendar={() => setShowUnifiedCalendar(true)}
      onGallery={() => setShowGallery(true)}
      nav={{ tabs: RAIL_TABS, active: activeTab, onSelect: selectTab }}
    >
      {user ? (
        <>
          {selectedTag && activeTab !== 'expense' && activeTab !== 'todo' && activeTab !== 'book' && (
            <div className="sticky top-0 bg-bg-secondary/95 backdrop-blur border-b border-bg-tertiary py-2 px-4 z-20">
              <div className="app-container flex items-center justify-between">
                <span className="text-sm text-text-secondary">
                  필터: <span className="text-accent font-medium">{selectedTag}</span>
                </span>
                <button
                  onClick={() => setSelectedTag(null)}
                  className="text-text-secondary hover:text-text-primary text-sm"
                >
                  ✕ 해제
                </button>
              </div>
            </div>
          )}

          <ChunkErrorBoundary>
          <Suspense fallback={<div className="flex items-center justify-center py-20 text-text-secondary text-sm">불러오는 중…</div>}>
          {activeTab === 'worry' ? (
            <WorryTab />
          ) : activeTab === 'braindump' ? (
            // 넓은 화면에서 한 줄이 끝없이 길어지지 않게 기둥 너비를 둔다 (쓰는 화면은 전체 화면이라 영향 없음)
            <div className="app-container">
              <BrainDumpTab />
            </div>
          ) : activeTab === 'expense' ? (
            <>
              <ExpenseTimeline
                onDateSelect={setSelectedExpenseDate}
                navigationTarget={navigationTarget}
                onNavigationComplete={handleNavigationComplete}
              />
              <ExpenseInput externalDate={selectedExpenseDate} />
            </>
          ) : activeTab === 'todo' ? (
            <TodoTab key="todo-tab" navigationTarget={navigationTarget} onNavigationComplete={handleNavigationComplete} entries={entries} />
          ) : activeTab === 'chore' ? (
            <>
              <Timeline
                key="chores"
                category="chore"
                selectedTag={selectedTag}
                onTagClick={(tag: string) => setSelectedTag(tag)}
                collectionName="chores"
                navigationTarget={navigationTarget}
                onNavigationComplete={handleNavigationComplete}
              />
              <InputBar activeCategory="chore" collectionName="chores" entries={entries} />
            </>
          ) : activeTab === 'book' ? (
            <>
              <Timeline
                key="books"
                category="book"
                selectedTag={selectedTag}
                onTagClick={(tag: string) => setSelectedTag(tag)}
                collectionName="books"
                subFilter={bookSubFilter}
                onSubFilterChange={setBookSubFilter}
                navigationTarget={navigationTarget}
                onNavigationComplete={handleNavigationComplete}
              />
              <InputBar activeCategory="book" collectionName="books" entries={entries} />
            </>
          ) : (
            <>
              <Timeline
                key={activeTab}
                category={activeTab}
                selectedTag={selectedTag}
                onTagClick={(tag: string) => setSelectedTag(tag)}
                navigationTarget={navigationTarget}
                onNavigationComplete={handleNavigationComplete}
              />
              <InputBar
                activeCategory={activeTab}
                entries={entries}
                // 감정 빠른 기록은 일상 탭의 입력창 위 '기분' 버튼으로만 연다
                onQuickEmotion={activeTab === 'action' ? () => setShowEmotionFab(true) : undefined}
              />
            </>
          )}
          </Suspense>
          </ChunkErrorBoundary>

          {/* Category Tabs — 좁은 화면 전용. 넓은 화면에서는 Layout의 왼쪽 메뉴가 맡는다 */}
          <div className={`lg:hidden fixed left-0 right-0 bg-bg-primary/80 backdrop-blur-xl border-t border-white/5 z-[45] safe-area-bottom transition-all duration-300 ${['worry', 'braindump'].includes(activeTab) ? 'bottom-0' : 'bottom-20'
            }`}>
            <div className="app-container flex px-2">
              {TABS.map((tab) => (
                <button
                  key={tab.id}
                  onClick={() => selectTab(tab.id)}
                  className={`flex-1 py-5 text-xs font-bold transition-all duration-300 flex flex-col items-center gap-1 ${activeTab === tab.id
                    ? `${tab.color} scale-110`
                    : 'text-text-secondary hover:text-text-primary'
                    }`}
                >
                  <span className="truncate w-full text-center">{tab.label}</span>
                  {activeTab === tab.id && (
                    <div className={`w-1 h-1 rounded-full bg-current shadow-[0_0_8px_currentColor]`} />
                  )}
                </button>
              ))}
            </div>
          </div>

          {/* 감정 빠른 기록: 예전에는 모든 탭에 떠 있는 버튼이었는데, 일상 탭 입력창 위 '기분' 버튼으로 옮겼다 */}
          <EmotionPickerModal
            isOpen={showEmotionFab}
            onClose={() => setShowEmotionFab(false)}
            onSelect={handlePickEmotion}
            title="지금 기분은? 😊"
          />

          {/* 감정 선택 후 메모 작성 단계 */}
          {pendingEmotion && (
            <div
              className="fixed inset-0 bg-black/50 z-[205] flex items-center justify-center p-4"
              onClick={() => { setPendingEmotion(null); setEmotionNote(''); }}
            >
              <div className="bg-bg-secondary rounded-2xl max-w-md w-full p-5" onClick={(e) => e.stopPropagation()}>
                <h2 className="text-lg font-bold mb-3">지금 기분 기록</h2>
                <button
                  onClick={() => setShowEmotionFab(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-full bg-accent/15 hover:bg-accent/25 text-text-primary mb-3 transition-colors"
                  title="감정 다시 고르기"
                >
                  <span className="text-base leading-none">{findEmotionByTag(pendingEmotion)?.emoji}</span>
                  <span>{getEmotionName(pendingEmotion)}</span>
                  <span className="text-xs text-text-secondary ml-1">바꾸기</span>
                </button>
                <textarea
                  value={emotionNote}
                  onChange={(e) => setEmotionNote(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      handleSaveEmotionEntry();
                    }
                  }}
                  placeholder="무슨 일이 있었나요?"
                  autoFocus
                  rows={3}
                  className="w-full bg-bg-tertiary text-text-primary rounded-lg p-3 resize-none focus:outline-none focus:ring-1 focus:ring-accent"
                />
                <div className="flex gap-2 mt-3">
                  <button
                    onClick={() => { setPendingEmotion(null); setEmotionNote(''); }}
                    className="flex-1 py-2 px-4 bg-bg-tertiary text-text-primary rounded-lg hover:bg-bg-primary transition-colors"
                  >
                    취소
                  </button>
                  <button
                    onClick={handleSaveEmotionEntry}
                    className="flex-1 py-2 px-4 bg-yellow-500 text-white rounded-lg hover:bg-yellow-400 transition-colors"
                  >
                    기록
                  </button>
                </div>
              </div>
            </div>
          )}

          <Toast message="감정이 기록되었어요" isVisible={emotionToast.isVisible} icon={<Smile size={16} />} />

          <ChunkErrorBoundary>
          <Suspense fallback={null}>
            {showCalendar && (
              <CalendarView
                onClose={() => setShowCalendar(false)}
                onSelectDate={(date) => {
                  console.log("Selected date:", date);
                  setShowCalendar(false);
                  // TODO: Scroll to date or filter timeline
                }}
              />
            )}
            {showSearch && (
              <SearchBar onClose={() => setShowSearch(false)} onNavigate={handleSearchNavigate} />
            )}

            {showUnifiedCalendar && (
              <UnifiedCalendarModal
                onClose={() => setShowUnifiedCalendar(false)}
                entries={entries}
                books={books}
                expenses={expenses}
                todos={todos}
                worryEntries={worryEntries}
                worries={activeWorries}
              />
            )}

            {showGallery && (
              <PhotoGallery
                entries={entries}
                onClose={() => setShowGallery(false)}
                onJumpToEntry={handleGalleryJump}
              />
            )}
          </Suspense>
          </ChunkErrorBoundary>
        </>
      ) : (
        <div className="flex flex-col items-center justify-center min-h-[80vh] px-4 text-center">
          <h2 className="text-2xl font-bold mb-4">Welcome to Serein</h2>
          <p className="text-text-secondary mb-8">
            A minimal, elegant daily logging app.
            <br />
            Sign in to start capturing your day.
          </p>
        </div>
      )}
    </Layout>
  );
};

const App: React.FC = () => {
  return (
    <AuthProvider>
      <AppContent />
    </AuthProvider>
  );
};

export default App;
