import React, { useState, useEffect, useRef, useCallback, useMemo, Suspense } from 'react';
import { useAuth } from './AuthContext';
import {
    getTodo, getTodoFromCache, getTodos, getTodosFromCache, getAllTodos, saveTemplate, getTemplate, addEntry, deleteEntry,
    getBacklog, getRecurringTodos, getTogglSummary, saveTodoBedtime,
    getMissRecords, saveMissRecord,
} from '../services/firestore';
import { todoBackend, todoKey, todoSync, watchTodo } from '../services/liveTodo';
import { whenConnected } from '../services/resume';
import { LiveTodo } from '../utils/todoSync';
import { isBookRunningLinked, LINK_EVENT, watchBooks } from '../services/bookRunning';
import { applyBookPlans, planBooks, type ReadingBook } from '../utils/bookPlan';
import { mergeTodo } from '../utils/todoMerge';
import {
    buildEstimator, collectAppSamples, describeEstimate, formatEstimate,
    type TaskEstimate, type TogglRow,
} from '../utils/taskEstimate';
import {
    getTypicalDay, computeTodayLoad, minutesSinceLogicalMidnight, projectFinishTimes,
    bedClockToMinutes, clockLabel, computeDayTotals, getTypicalDone, type DayRecord,
} from '../utils/timeBudget';
import {
    missDirection, recordTextFromLine, summarizeReasons,
    type Expectation, type MissRecord,
} from '../utils/missReasons';
import { extractSleepRecords } from '../utils/sleepUtils';
import {
    findTodoLine, setLineMinutes, addLineEid, splitForMove, appendLines,
    deferKey, collectDeferrals, deferralCount, removeDeferredTrace,
} from '../utils/todoLine';
import TimeBudgetCard from './TimeBudgetCard';
import {
    getDueRepeats, appendTodoLine, appendTodoLines,
    parseBacklog, formatBacklog, removeBacklogItem, setBacklogDue,
    sortBacklog, describeDue, daysUntil, countDueSoon, formatDayLabel,
    type BacklogItem,
} from '../utils/todoRepeat';
import { extractTags } from '../utils/tagUtils';
import { CheckSquare, Square, Bold, Highlighter, ArrowRight, ArrowLeft, Edit3, Check, X, ChevronLeft, ChevronRight, ChevronDown, Clock, Trash2, Plus, ArrowUpDown, ArrowUp, ArrowDown, GripVertical, Eraser, Calendar, CalendarClock, Eye, EyeOff, Forward, Camera } from 'lucide-react';
import RecurringTodoModal from './RecurringTodoModal';
import { lazyWithReload } from '../utils/lazyWithReload';
import DateField from './DateField';
import { format, subDays, addDays, startOfDay, endOfDay, startOfWeek, endOfWeek, isSameDay } from 'date-fns';
import { ko } from 'date-fns/locale';
import type { Todo, RecurringTodo, NavigationTarget, Entry } from '../types/types';
import { getLogicalDate } from '../utils/dateUtils';
import {
    type TodoItem,
    parseTodos,
    parseDuration,
    getCollapseKey,
    getVisibleRows,
    calculateTotalWeightedRate,
    calculateWeightedSummary,
    getProgressColor,
    getRealLevel,
    formatDuration,
    calculateStreak,
    countTodoIntroLines,
    stripTodoIntro,
    getWeeklyTarget,
    mergeTemplateInto,
    getTodoBonus,
    EXTRA_PREFIX,
    STREAK_THRESHOLD,
    STREAK_REPAIR_RATE,
    MAX_STREAK_REPAIRS,
    TARGET_LOOKBACK_WEEKS,
    TARGET_STEP,
} from '../utils/todoUtils';
import {
    DndContext,
    closestCenter,
    DragOverlay,
    useDroppable,
    MouseSensor,
    TouchSensor,
    useSensor,
    useSensors,
    type DragEndEvent,
} from '@dnd-kit/core';
import {
    SortableContext,
    verticalListSortingStrategy,
    useSortable,
    arrayMove,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';

// 이미지 만드는 코드와 글꼴이 커서, 인증 버튼을 누를 때 받는다
const ProofModal = lazyWithReload(() => import('./ProofModal'));

interface TodoTabProps {
    collectionName?: string;
    placeholder?: string;
    quadrantConfig?: {
        q1: { title: string; label: string; color: string };
        q2: { title: string; label: string; color: string };
        q3: { title: string; label: string; color: string };
        q4: { title: string; label: string; color: string };
    };
    navigationTarget?: NavigationTarget | null;
    onNavigationComplete?: () => void;
    /** 일상 기록 (수면 #sleep/#wake로 오늘 쓸 수 있는 시간을 낸다) */
    entries?: Entry[];
}

/** entries가 없을 때의 기본값. 렌더마다 새 배열을 만들면 메모가 매번 깨진다 */
const NO_ENTRIES: Entry[] = [];
/** 예상 시간을 감췄을 때 목록에 넘기는 빈 값 (렌더마다 새로 만들지 않게) */
const NO_ESTIMATES = new Map<number, TaskEstimate>();
const NO_FINISH_TIMES = new Map<number, number>();

type ViewMode = 'edit' | 'history' | 'template' | 'matrix';

// **/==...==/ 마크다운을 안전하게 렌더 (모듈 스코프 순수 함수)
const renderText = (text: string): React.ReactNode => {
    const parts: React.ReactNode[] = [];
    // Hide {eid:...} markers from display
    let remaining = text.replace(/\s*\{eid:[^}]+\}/g, '');
    let keyIndex = 0;

    while (remaining.length > 0) {
        const boldMatch = remaining.match(/\*\*(.+?)\*\*/);
        const highlightMatch = remaining.match(/==(.+?)==/);

        const boldIndex = boldMatch ? remaining.indexOf(boldMatch[0]) : Infinity;
        const highlightIndex = highlightMatch ? remaining.indexOf(highlightMatch[0]) : Infinity;

        if (boldIndex === Infinity && highlightIndex === Infinity) {
            parts.push(remaining);
            break;
        }

        if (boldIndex <= highlightIndex && boldMatch) {
            if (boldIndex > 0) parts.push(remaining.substring(0, boldIndex));
            parts.push(<strong key={keyIndex++} className="font-bold">{boldMatch[1]}</strong>);
            remaining = remaining.substring(boldIndex + boldMatch[0].length);
        } else if (highlightMatch) {
            if (highlightIndex > 0) parts.push(remaining.substring(0, highlightIndex));
            parts.push(<mark key={keyIndex++} className="bg-yellow-300 px-1">{highlightMatch[1]}</mark>);
            remaining = remaining.substring(highlightIndex + highlightMatch[0].length);
        }
    }

    return <span>{parts}</span>;
};

// 접었을 때 하위 항목 진행 상황을 부모 줄에 요약해 보여준다.
// 접으면 안쪽이 통째로 사라져 "얼마나 했는지"를 펼쳐봐야만 알 수 있었다.
// inline-flex(atomic inline)라 부모의 취소선이 이 배지까지 그어지지 않는다.
const ChildProgress: React.FC<{ done: number; total: number }> = ({ done, total }) => {
    if (total === 0) return null;

    const pct = Math.round((done / total) * 100);
    const complete = done === total;

    return (
        <span
            className="ml-2 inline-flex items-center gap-1 align-middle select-none"
            title={`하위 항목 ${done}/${total} 완료 (${pct}%)`}
        >
            <span className="w-8 h-1 rounded-full bg-text-tertiary/30 overflow-hidden">
                <span
                    className={`block h-full rounded-full transition-[width] duration-300 ${complete ? 'bg-green-500' : 'bg-accent'}`}
                    style={{ width: `${pct}%` }}
                />
            </span>
            <span
                className={`text-[10px] tabular-nums ${complete ? 'text-green-400' : done > 0 ? 'text-text-secondary' : 'text-text-tertiary'}`}
            >
                {done}/{total}
            </span>
        </span>
    );
};

// 편집 모드: 드래그로 순서를 바꿀 수 있는 최상위 그룹(부모 + 하위항목).
// ⚠️ 모듈 스코프에 정의해야 리렌더마다 언마운트/리마운트되지 않아
//    편집·하위추가 입력창의 포커스(모바일 키보드)가 유지된다.
interface SortableTodoGroupProps {
    group: TodoItem[];
    toggleCheckbox: (lineIndex: number) => void;
    inlineEditIndex: number | null;
    inlineEditRef: React.RefObject<HTMLInputElement | null>;
    inlineEditText: string;
    setInlineEditText: (v: string) => void;
    commitInlineEdit: () => void;
    setInlineEditIndex: (v: number | null) => void;
    startInlineEdit: (lineIndex: number) => void;
    deletingLineIndex: number | null;
    setDeletingLineIndex: (v: number | null) => void;
    deleteLineByIndex: (lineIndex: number) => void;
    subAddingIndex: number | null;
    setSubAddingIndex: (v: number | null) => void;
    subAddText: string;
    setSubAddText: (v: string) => void;
    subAddInputRef: React.RefObject<HTMLInputElement | null>;
    handleSubAdd: (parentLineIndex: number, parentIndent: number) => void;
    collapsedKeys: Set<string>;
    onToggleCollapse: (key: string) => void;
    /** 소요시간을 적지 않은 미완료 항목의 예상 시간 (lineIndex → 예상) */
    estimates: Map<number, TaskEstimate>;
    /** 최상위 항목이 끝나는 시각 (lineIndex → 논리적 0시부터 분) */
    finishAt: Map<number, number>;
    /** 오늘 취침 시각 (논리적 0시부터 분). 끝나는 시각이 넘기면 빨갛게 */
    bedMin: number | null;
    /** 다른 날로 옮길 날을 고르는 중인 항목 */
    moveIndex: number | null;
    setMoveIndex: (v: number | null) => void;
    /** 빠른 선택으로 보여 줄 날 (오늘·내일·다음 주 월요일 중 보고 있는 날을 뺀 것) */
    moveTargets: { label: string; date: Date }[];
    onMove: (lineIndex: number, target: Date | 'backlog') => void;
    /** 다른 날에서 몇 번 미뤄져 온 항목인지 (lineIndex → 횟수) */
    deferCounts: Map<number, number>;
}

/** 미룬 곳 표시: '10/25(일)' 또는 '대기 목록' */
const deferredLabel = (to: string): string =>
    to === 'backlog' ? '대기 목록' : /^\d{4}-\d{2}-\d{2}$/.test(to) ? formatDayLabel(new Date(`${to}T12:00:00`)) : to;

const SortableTodoGroup: React.FC<SortableTodoGroupProps> = ({
    group,
    toggleCheckbox,
    inlineEditIndex,
    inlineEditRef,
    inlineEditText,
    setInlineEditText,
    commitInlineEdit,
    setInlineEditIndex,
    startInlineEdit,
    deletingLineIndex,
    setDeletingLineIndex,
    deleteLineByIndex,
    subAddingIndex,
    setSubAddingIndex,
    subAddText,
    setSubAddText,
    subAddInputRef,
    handleSubAdd,
    collapsedKeys,
    onToggleCollapse,
    estimates,
    finishAt,
    bedMin,
    moveIndex,
    setMoveIndex,
    moveTargets,
    onMove,
    deferCounts,
}) => {
    const parentId = group[0].lineIndex.toString();
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: parentId });
    const style: React.CSSProperties = {
        transform: CSS.Translate.toString(transform),
        transition,
        opacity: isDragging ? 0.4 : 1,
    };

    const rows = useMemo(() => getVisibleRows(group, collapsedKeys), [group, collapsedKeys]);

    return (
        <div ref={setNodeRef} style={style} className={isDragging ? 'relative z-10' : ''}>
            {rows.map(({ item, hasChildren, collapsed, childTotal, childDone }) => (
                <React.Fragment key={item.lineIndex}>
                    <div className="group flex items-start gap-1 py-1">
                        {/* 드래그 핸들 (최상위 항목에만) */}
                        <div className="w-4 shrink-0 flex justify-center pt-1.5">
                            {item.lineIndex === group[0].lineIndex && (
                                <button
                                    {...attributes}
                                    {...listeners}
                                    className="touch-none cursor-grab active:cursor-grabbing text-text-tertiary hover:text-text-secondary opacity-40 group-hover:opacity-100 transition-opacity"
                                    title="드래그하여 순서 변경"
                                    aria-label="순서 변경"
                                >
                                    <GripVertical size={14} />
                                </button>
                            )}
                        </div>
                        <div className="flex-1 flex items-start gap-2" style={{ paddingLeft: `${item.indent * 24}px` }}>
                            {/* 접기/펼치기 (하위 항목이 있을 때만) */}
                            <div className="w-4 shrink-0 flex justify-center pt-1">
                                {hasChildren && (
                                    <button
                                        onClick={() => onToggleCollapse(getCollapseKey(item))}
                                        className="p-1 -m-1 text-text-tertiary hover:text-text-secondary transition-colors"
                                        title={collapsed ? '하위 항목 펼치기' : '하위 항목 접기'}
                                        aria-label={collapsed ? '하위 항목 펼치기' : '하위 항목 접기'}
                                        aria-expanded={!collapsed}
                                    >
                                        {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                                    </button>
                                )}
                            </div>
                            {item.deferred ? (
                                // 다른 날로 미룬 항목: 이 날 계획에는 남지만 체크할 수 없다
                                <span className="mt-1 w-4 h-4 shrink-0 flex items-center justify-center text-text-tertiary" title="다른 날로 미룬 항목">
                                    <Forward size={14} />
                                </span>
                            ) : (
                                <input
                                    type="checkbox"
                                    checked={item.checked}
                                    onChange={() => toggleCheckbox(item.lineIndex)}
                                    className="mt-1 w-4 h-4 rounded border-text-secondary focus:ring-accent focus:ring-2"
                                />
                            )}
                            {item.deferred ? (
                                <span className="flex-1 leading-relaxed text-text-tertiary">
                                    {renderText(item.text)}
                                    {item.deferredTo && (
                                        <span
                                            className="ml-1.5 inline-flex align-middle text-[11px] tabular-nums select-none"
                                            title="미룬 곳. 이 날 계획에는 남아 달성률에 그대로 들어가요"
                                        >
                                            → {deferredLabel(item.deferredTo)}
                                        </span>
                                    )}
                                </span>
                            ) : inlineEditIndex === item.lineIndex ? (
                                <input
                                    ref={inlineEditRef}
                                    type="text"
                                    value={inlineEditText}
                                    onChange={e => setInlineEditText(e.target.value)}
                                    onKeyDown={e => {
                                        if (e.key === 'Enter') commitInlineEdit();
                                        if (e.key === 'Escape') setInlineEditIndex(null);
                                    }}
                                    onBlur={() => commitInlineEdit()}
                                    enterKeyHint="done"
                                    className="flex-1 min-w-0 bg-bg-primary text-text-primary text-base px-2 py-1 rounded border border-accent outline-none"
                                />
                            ) : (
                                <span
                                    className={`flex-1 leading-relaxed cursor-text ${item.checked ? 'line-through text-text-secondary' : 'text-text-primary'}`}
                                    onClick={() => startInlineEdit(item.lineIndex)}
                                >
                                    {/* 계획 외 항목임을 알린다. 취소선이 지나가지 않게 atomic inline으로 둔다 */}
                                    {item.isExtra && (
                                        <span
                                            className="mr-1.5 inline-flex items-center px-1 py-px text-[9px] font-medium rounded bg-amber-400/15 text-amber-400 align-middle"
                                            title="계획에 없던 추가 항목 — 달성률 분모에서 빠지고 초과분으로 센다"
                                        >
                                            추가
                                        </span>
                                    )}
                                    {renderText(item.text)}
                                    {/* 다른 날에서 미뤄 온 횟수. 여러 번이면 계획이 과하거나 피하고 있다는 신호다 */}
                                    {(() => {
                                        const n = deferCounts.get(item.lineIndex);
                                        if (!n) return null;
                                        return (
                                            <span
                                                className={`ml-1.5 inline-flex items-center align-middle px-1 py-px text-[10px] font-medium rounded select-none ${n >= 3 ? 'bg-red-400/15 text-red-400' : 'bg-amber-400/15 text-amber-400'}`}
                                                title={`다른 날에서 ${n}번 미뤄 온 일이에요`}
                                            >
                                                {n}번 미룸
                                            </span>
                                        );
                                    })()}
                                    {/* 직접 적지 않은 소요시간은 지난 기록으로 짐작해 흐리게 붙인다 (기록이 쌓이면 범위로).
                                        그리고 지금부터 순서대로 하면 몇 시에 끝나는지 붙인다 */}
                                    {(() => {
                                        if (item.checked || item.deferred) return null;
                                        const est = estimates.get(item.lineIndex);
                                        const finish = finishAt.get(item.lineIndex);
                                        const afterBed = finish !== undefined && bedMin !== null && finish > bedMin;
                                        return (
                                            <>
                                                {est && (
                                                    <span
                                                        className="ml-1.5 inline-flex align-middle text-[11px] text-text-tertiary tabular-nums select-none"
                                                        title={describeEstimate(est)}
                                                    >
                                                        예상 {formatEstimate(est)}
                                                    </span>
                                                )}
                                                {finish !== undefined && (
                                                    <span
                                                        className={`ml-1.5 inline-flex align-middle text-[11px] tabular-nums select-none ${afterBed ? 'text-red-400' : 'text-text-tertiary'}`}
                                                        title={afterBed ? '이어서 하면 취침 시각을 넘겨요' : '지금부터 순서대로 하면 끝나는 시각'}
                                                    >
                                                        → {clockLabel(finish)}
                                                    </span>
                                                )}
                                            </>
                                        );
                                    })()}
                                    {collapsed && <ChildProgress done={childDone} total={childTotal} />}
                                </span>
                            )}
                            <div className="flex items-center gap-0.5 shrink-0 mt-0.5">
                                {deletingLineIndex === item.lineIndex ? (
                                    <>
                                        <button
                                            onClick={() => setDeletingLineIndex(null)}
                                            className="text-xs text-text-secondary hover:text-text-primary px-2 py-1 rounded"
                                        >
                                            취소
                                        </button>
                                        <button
                                            onClick={() => deleteLineByIndex(item.lineIndex)}
                                            className="text-xs text-red-400 hover:text-red-300 px-2 py-1 rounded"
                                        >
                                            삭제
                                        </button>
                                    </>
                                ) : item.deferred ? (
                                    // 흔적을 지우면 이 날 계획에서도 빠진다 (미룬 게 아니라 계획을 바꾼 것이었을 때)
                                    <button
                                        onClick={() => setDeletingLineIndex(item.lineIndex)}
                                        className="text-text-tertiary hover:text-red-400 p-2 opacity-70 md:opacity-0 md:group-hover:opacity-100 transition-opacity"
                                        title="미룸 흔적 지우기 (이 날 계획에서도 빠져요)"
                                        aria-label="미룸 흔적 지우기"
                                    >
                                        <Trash2 size={18} />
                                    </button>
                                ) : (
                                    <>
                                        {/* 다른 날로 옮기기: 안 끝낸 최상위 항목만 (하위 항목은 부모와 함께 옮겨 간다) */}
                                        {!item.checked && item.indent === 0 && (
                                            <button
                                                onClick={() => setMoveIndex(moveIndex === item.lineIndex ? null : item.lineIndex)}
                                                className={`p-2 transition-opacity ${moveIndex === item.lineIndex
                                                    ? 'text-accent opacity-100'
                                                    : 'text-text-tertiary hover:text-accent opacity-70 md:opacity-0 md:group-hover:opacity-100'
                                                    }`}
                                                title="다른 날로 옮기기"
                                                aria-label="다른 날로 옮기기"
                                                aria-expanded={moveIndex === item.lineIndex}
                                            >
                                                <Forward size={18} />
                                            </button>
                                        )}
                                        <button
                                            onClick={() => {
                                                // 접혀 있으면 펼쳐서 방금 추가한 항목이 보이게 한다
                                                if (collapsed) onToggleCollapse(getCollapseKey(item));
                                                setSubAddingIndex(item.lineIndex);
                                                setSubAddText('');
                                                setTimeout(() => subAddInputRef.current?.focus(), 50);
                                            }}
                                            className="text-text-tertiary hover:text-accent p-2 opacity-70 md:opacity-0 md:group-hover:opacity-100 transition-opacity"
                                            title="하위 항목 추가"
                                            aria-label="하위 항목 추가"
                                        >
                                            <Plus size={18} />
                                        </button>
                                        <button
                                            onClick={() => setDeletingLineIndex(item.lineIndex)}
                                            className="text-text-tertiary hover:text-red-400 p-2 opacity-70 md:opacity-0 md:group-hover:opacity-100 transition-opacity"
                                            title="삭제"
                                            aria-label="삭제"
                                        >
                                            <Trash2 size={18} />
                                        </button>
                                    </>
                                )}
                            </div>
                        </div>
                    </div>
                    {moveIndex === item.lineIndex && (() => {
                        // 이 항목 아래의 안 끝낸 하위 항목이 함께 가고, 끝낸 것은 이 날에 남는다
                        const children = group.filter(c => c.lineIndex > item.lineIndex);
                        const keepsDone = children.some(c => c.checked);
                        const movesChildren = children.some(c => !c.checked);
                        return (
                            <div className="pb-2 pt-0.5" style={{ paddingLeft: '44px' }}>
                                <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="text-[11px] text-text-tertiary mr-0.5">옮길 날</span>
                                    {moveTargets.map(t => (
                                        <button
                                            key={t.label}
                                            onClick={() => onMove(item.lineIndex, t.date)}
                                            className="px-2.5 py-1.5 text-xs rounded-md bg-bg-tertiary text-text-primary hover:bg-accent/20 transition-colors"
                                            title={`${format(t.date, 'M월 d일 (EEE)', { locale: ko })} 목록으로`}
                                        >
                                            {t.label}
                                        </button>
                                    ))}
                                    <DateField
                                        value=""
                                        onChange={value => {
                                            if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
                                            onMove(item.lineIndex, new Date(`${value}T12:00:00`));
                                        }}
                                        className="w-[8.5rem] bg-bg-tertiary text-text-primary text-xs rounded-md px-2 py-1.5 outline-none focus:ring-1 focus:ring-accent cursor-pointer"
                                        title="달력에서 날짜 고르기"
                                    />
                                    {/* 대기 목록은 한 줄짜리라 하위 항목까지 옮길 때는 쓰지 않는다 */}
                                    {!movesChildren && (
                                        <button
                                            onClick={() => onMove(item.lineIndex, 'backlog')}
                                            className="px-2.5 py-1.5 text-xs rounded-md text-text-secondary hover:text-accent hover:bg-bg-tertiary transition-colors"
                                            title="날짜를 정하지 않고 대기 목록에 둔다"
                                        >
                                            대기 목록
                                        </button>
                                    )}
                                    <button
                                        onClick={() => setMoveIndex(null)}
                                        className="px-2 py-1.5 text-xs text-text-tertiary hover:text-text-primary"
                                    >
                                        닫기
                                    </button>
                                </div>
                                {(movesChildren || keepsDone) && (
                                    <p className="mt-1 text-[11px] text-text-tertiary">
                                        {movesChildren && '안 끝낸 하위 항목도 함께 옮겨요.'}
                                        {movesChildren && keepsDone && ' '}
                                        {keepsDone && '끝낸 하위 항목은 이 날에 남아요.'}
                                    </p>
                                )}
                            </div>
                        );
                    })()}
                    {subAddingIndex === item.lineIndex && (
                        <div
                            className="flex items-center gap-1 py-1"
                            /* 44px = 드래그 핸들 열(20) + 접기 화살표 열(24) → 체크박스와 정렬 */
                            style={{ paddingLeft: `${(item.indent + 1) * 24 + 44}px` }}
                        >
                            <Plus size={14} className="text-accent shrink-0" />
                            <input
                                ref={subAddInputRef}
                                type="text"
                                value={subAddText}
                                onChange={e => setSubAddText(e.target.value)}
                                onKeyDown={e => {
                                    if (e.key === 'Enter') handleSubAdd(item.lineIndex, item.indent);
                                    if (e.key === 'Escape') setSubAddingIndex(null);
                                }}
                                onBlur={() => {
                                    if (!subAddText.trim()) setSubAddingIndex(null);
                                }}
                                enterKeyHint="done"
                                placeholder="하위 항목 (연속 입력 가능)"
                                className="flex-1 min-w-0 bg-transparent text-text-primary text-base outline-none placeholder:text-text-tertiary"
                            />
                            <button
                                onMouseDown={e => e.preventDefault()}
                                onClick={() => handleSubAdd(item.lineIndex, item.indent)}
                                className="text-accent hover:text-accent/80 p-2 shrink-0"
                                title="추가"
                                aria-label="추가"
                            >
                                <Plus size={18} />
                            </button>
                            <button
                                onMouseDown={e => e.preventDefault()}
                                onClick={() => setSubAddingIndex(null)}
                                className="text-text-tertiary hover:text-text-primary p-2 shrink-0"
                                title="닫기"
                                aria-label="닫기"
                            >
                                <X size={18} />
                            </button>
                        </div>
                    )}
                </React.Fragment>
            ))}
        </div>
    );
};

const TodoTab: React.FC<TodoTabProps> = ({
    collectionName = 'todos',
    placeholder = "오늘의 할 일을 기록하세요...",
    quadrantConfig = {
        q1: { title: "Q1: Do First", label: "긴급 & 중요", color: "text-red-400" },
        q2: { title: "Q2: Schedule", label: "중요", color: "text-green-400" },
        q3: { title: "Q3: Delegate", label: "긴급", color: "text-yellow-400" },
        q4: { title: "Q4: Eliminate", label: "보관", color: "text-blue-400" },
    },
    navigationTarget,
    onNavigationComplete,
    entries = NO_ENTRIES,
}) => {
    const [content, setContent] = useState('');
    // 기다렸다 이어지는 작업(일상 기록 만든 뒤 연결 표시 붙이기 등)이 그사이 바뀐 최신 내용을 보게 한다
    const contentRef = useRef(content);
    contentRef.current = content;
    const [isEditing, setIsEditing] = useState(false);
    const [viewMode, setViewMode] = useState<ViewMode>('edit');
    const [historyTodos, setHistoryTodos] = useState<Todo[]>([]);
    const [allTodos, setAllTodos] = useState<Todo[]>([]);
    // 전체 기록이 도착했는지. 빈 배열만으로는 '아직 안 옴'과 '기록 없음'을 가를 수 없다
    const [allTodosLoaded, setAllTodosLoaded] = useState(false);
    const [isSaving, setIsSaving] = useState(false);
    const [lastSaved, setLastSaved] = useState<Date | null>(null);
    /** 기기에는 적어 뒀지만 아직 서버에 못 보낸 변경이 있는지 (오프라인) */
    const [waitingSync, setWaitingSync] = useState(false);
    /** 지금 편집 중인 날의 투두: 저장할 때 다른 기기의 변경과 합치고, 바뀌면 화면에 반영한다 */
    const liveRef = useRef<LiveTodo | null>(null);
    const liveBacklogRef = useRef<LiveTodo | null>(null);
    const draggingRef = useRef(false);
    const [currentLogicalDay, setCurrentLogicalDay] = useState(format(getLogicalDate(), 'yyyy-MM-dd'));
    const [selectedDate, setSelectedDate] = useState<Date>(getLogicalDate());
    const [timePopup, setTimePopup] = useState<{
        lineIndex: number; lineText: string; dateStr?: string; currentTime?: number;
        /** 체크할 때 그 항목에 보이던 예상 (걸린 시간과 견주어 크게 어긋나면 이유를 묻는다) */
        expected?: Expectation;
    } | null>(null);
    // 걸린 시간이 예상과 크게 어긋났을 때 띄우는 '왜 달랐나요?' 창, 그리고 쌓인 답
    const [missRecords, setMissRecords] = useState<MissRecord[]>([]);
    const missRecordsRef = useRef(missRecords);
    missRecordsRef.current = missRecords;
    const [minutesInput, setMinutesInput] = useState<string>('');
    // 걸린 시간을 붙일 항목을 못 찾았을 때 창에 띄우는 안내 (입력한 시간이 조용히 사라지지 않게)
    const [timeError, setTimeError] = useState<string | null>(null);
    // '일상 탭에도 기록 남기기'. 기본은 꺼 두고, 남기고 싶을 때만 켠다
    const [recordToAction, setRecordToAction] = useState<boolean>(false);
    const [deletingLineIndex, setDeletingLineIndex] = useState<number | null>(null);
    const [quickAddText, setQuickAddText] = useState('');
    // 빠른 추가를 '계획 외 추가 항목'으로 넣을지. 켜 두면 연달아 적을 수 있다.
    const [quickAddExtra, setQuickAddExtra] = useState(false);
    const [subAddingIndex, setSubAddingIndex] = useState<number | null>(null);
    const [subAddText, setSubAddText] = useState('');
    /** 다른 날로 옮길 날을 고르는 중인 항목 */
    const [moveIndex, setMoveIndex] = useState<number | null>(null);
    /** 이 화면에서 미룸 흔적을 남긴 날의 최신 내용 (전체 기록은 처음에 한 번만 읽으므로) */
    const [sessionDays, setSessionDays] = useState<Record<string, string>>({});
    const [confirmClearIntro, setConfirmClearIntro] = useState(false);
    const [inlineEditIndex, setInlineEditIndex] = useState<number | null>(null);
    const [inlineEditText, setInlineEditText] = useState('');
    // 선택한 날짜의 기준점. 처음 100%를 채우면 굳어지고, 그 뒤 추가한 항목은 달성률을 깎지 않는다.
    // 날짜 없는 할 일. 언제 할지 정하기 전에 일단 적어 두는 자리다.
    const [backlog, setBacklog] = useState<BacklogItem[]>([]);
    const [backlogInput, setBacklogInput] = useState('');
    const [backlogDueInput, setBacklogDueInput] = useState('');
    const [backlogOpen, setBacklogOpen] = useState(() => localStorage.getItem('todoBacklogOpen') === '1');
    /** 예정일을 고치는 중인 항목 */
    const [backlogDueIndex, setBacklogDueIndex] = useState<number | null>(null);
    // 요일·주기가 정해진 일 (매일 반복은 템플릿이 맡는다)
    const [repeats, setRepeats] = useState<RecurringTodo[]>([]);
    const [showRepeatModal, setShowRepeatModal] = useState(false);
    /** 인증 이미지 창 (이 날 투두 + 전날 영수증) */
    const [showProof, setShowProof] = useState(false);
    // 대기 목록·반복 일정을 다 읽기 전에 내용을 불러오면, 그것들이 도착한 뒤 한 번 더
    // 불러오면서 그 사이 입력한 것을 덮어쓴다. 준비가 끝난 뒤에 불러온다.
    const repeatsRef = useRef<RecurringTodo[]>([]);
    repeatsRef.current = repeats;
    const backlogRef = useRef<BacklogItem[]>([]);
    backlogRef.current = backlog;
    // 위 둘을 서버에서 읽는 중인 약속 (그날 투두와 함께 기다린다)
    const backlogLoadRef = useRef<Promise<BacklogItem[]> | null>(null);
    const repeatsLoadRef = useRef<Promise<RecurringTodo[]> | null>(null);
    // 북러닝 책 (연결했을 때만). null = 아직 못 받음
    const [books, setBooks] = useState<ReadingBook[] | null>(null);
    /** 서버 내용까지 다 불러온 날과, 그날 이미 넣은 자동 항목. 그 전에 책을 넣으면 지운 책이 되살아난다 */
    const [loadedDay, setLoadedDay] = useState<string | null>(null);
    const appliedRef = useRef<string[]>([]);
    /** 자동으로 들어온 항목을 알린다 (목록이 갑자기 늘어난 이유가 보이게) */
    const [autoAdded, setAutoAdded] = useState<string | null>(null);
    const [historyEditKey, setHistoryEditKey] = useState<{ dateStr: string; lineIndex: number } | null>(null);
    const [historyEditText, setHistoryEditText] = useState('');
    const [historyDeletingKey, setHistoryDeletingKey] = useState<{ dateStr: string; lineIndex: number } | null>(null);
    // 히스토리에서 항목을 추가하는 중인 날짜 (하루에 하나만 열린다)
    const [historyAddDate, setHistoryAddDate] = useState<string | null>(null);
    const [historyAddText, setHistoryAddText] = useState('');
    // 접힌 하위 항목. 루틴이 매일 반복되므로 날짜별이 아니라 컬렉션 단위로 기억한다.
    const [collapsedKeys, setCollapsedKeys] = useState<Set<string>>(() => {
        try {
            const raw = localStorage.getItem(`todoCollapsed:${collectionName}`);
            return new Set<string>(raw ? JSON.parse(raw) : []);
        } catch {
            return new Set<string>();
        }
    });
    const [sortByDuration, setSortByDuration] = useState<'none' | 'asc' | 'desc'>(() => {
        const saved = localStorage.getItem('todoSortByDuration');
        return (saved === 'asc' || saved === 'desc') ? saved : 'none';
    });

    const { user } = useAuth();
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    // 0.5초 기다리는 중인 저장. 날짜를 옮기거나 앱을 내리면 버리지 않고 바로 보낸다
    const pendingSaveRef = useRef<(() => void) | null>(null);
    const flushPendingSave = useCallback(() => {
        if (saveTimeoutRef.current) {
            clearTimeout(saveTimeoutRef.current);
            saveTimeoutRef.current = null;
        }
        const pending = pendingSaveRef.current;
        pendingSaveRef.current = null;
        pending?.();
    }, []);
    /** 다른 기기의 변경을 화면에 넣는다. 줄이 밀렸을 수 있어 열어 둔 입력칸·확인 버튼도 같은 항목을 따라가게 한다 */
    const showMerged = useCallback((next: string) => {
        const before = contentRef.current.split('\n');
        const after = next.split('\n');
        const follow = (i: number | null): number | null => {
            if (i === null || before[i] === undefined) return null;
            const found = findTodoLine(after, i, before[i]);
            return found === -1 ? null : found;
        };
        setDeletingLineIndex(follow);
        setSubAddingIndex(follow);
        setMoveIndex(follow);
        setInlineEditIndex(follow);
        // 글로 편집하는 중이면 커서가 끝으로 튀지 않게 쓰던 줄에 둔다
        const area = textareaRef.current;
        if (area && document.activeElement === area) {
            const head = area.value.slice(0, area.selectionStart).split('\n');
            const line = head.length - 1;
            const col = head[line].length;
            const moved = follow(line) ?? Math.min(line, after.length - 1);
            const pos = after.slice(0, moved).reduce((n, l) => n + l.length + 1, 0) + Math.min(col, after[moved].length);
            requestAnimationFrame(() => area.setSelectionRange(pos, pos));
        }
        contentRef.current = next;
        setContent(next);
    }, []);
    const subAddInputRef = useRef<HTMLInputElement>(null);
    const inlineEditRef = useRef<HTMLInputElement>(null);
    const historyEditRef = useRef<HTMLInputElement>(null);
    const historyAddRef = useRef<HTMLInputElement>(null);
    // 같은 날짜를 연달아 고칠 때 직전 변경이 반영된 내용을 보도록 최신본을 따로 들고 있는다.
    // (state만 보면 저장이 끝나기 전에 다시 입력했을 때 옛 내용을 덮어쓴다)
    const historyTodosRef = useRef<Todo[]>([]);

    // Auto-refresh when logical day changes (5AM cutoff)
    useEffect(() => {
        const checkDayChange = () => {
            const newDay = format(getLogicalDate(), 'yyyy-MM-dd');
            if (newDay !== currentLogicalDay) {
                setCurrentLogicalDay(newDay);
            }
        };

        const interval = setInterval(checkDayChange, 30000); // 30s check
        window.addEventListener('focus', checkDayChange);
        return () => {
            clearInterval(interval);
            window.removeEventListener('focus', checkDayChange);
        };
    }, [currentLogicalDay]);

    // Keep selectedDate in sync when logical day changes (if user was on "today")
    useEffect(() => {
        const logicalToday = getLogicalDate();
        if (isSameDay(selectedDate, subDays(logicalToday, 1))) {
            // Day rolled over while user was on "today" — update to new today
            setSelectedDate(logicalToday);
        }
    }, [currentLogicalDay]);

    const isToday = isSameDay(selectedDate, getLogicalDate());

    const handleDateChange = useCallback((direction: 'prev' | 'next' | 'today') => {
        // 기다리던 저장은 원래 날짜로 바로 보낸다 (예전에는 타이머만 지워서 방금 고친 것이 사라졌다)
        flushPendingSave();

        if (direction === 'today') {
            setSelectedDate(getLogicalDate());
        } else if (direction === 'prev') {
            setSelectedDate(prev => subDays(prev, 1));
        } else {
            setSelectedDate(prev => addDays(prev, 1));
        }
        setContent('');
        setLastSaved(null);
        setDeletingLineIndex(null);
        setMoveIndex(null);
    }, [flushPendingSave]);

    // 앱을 내리거나 닫을 때도 기다리던 저장을 바로 보낸다 (휴대폰은 백그라운드에서 타이머가 멈춘다)
    useEffect(() => {
        const onVisibility = () => {
            if (document.visibilityState === 'hidden') flushPendingSave();
        };
        document.addEventListener('visibilitychange', onVisibility);
        window.addEventListener('pagehide', flushPendingSave);
        return () => {
            document.removeEventListener('visibilitychange', onVisibility);
            window.removeEventListener('pagehide', flushPendingSave);
        };
    }, [flushPendingSave]);

    // 대기 목록과 반복 일정 규칙 (투두 탭에서 한 번만 읽는다)
    // 그날 투두를 읽는 쪽이 이 결과를 기다리지 않고 같이 출발할 수 있게 약속(promise)을 들고 있는다.
    useEffect(() => {
        if (!user) return;
        let cancelled = false;
        const key = todoKey(user.uid, collectionName, 'backlog');
        const show = (text: string) => {
            const items = parseBacklog(text);
            backlogRef.current = items;
            setBacklog(items);
            setBacklogDueIndex(null);
        };
        const live = new LiveTodo(todoSync, todoBackend, key, '', {
            get: () => formatBacklog(backlogRef.current),
            set: show,
            busy: () => false,
        });
        liveBacklogRef.current = live;
        let unwatch = () => { };
        backlogLoadRef.current = whenConnected()
            .then(() => getBacklog(user.uid, collectionName))
            .then(text => {
                if (cancelled) return backlogRef.current;
                live.reset(formatBacklog(parseBacklog(todoSync.overlay(key, text))));
                unwatch = watchTodo(key, d => live.onServer(formatBacklog(parseBacklog(d.content)), d.rev));
                return backlogRef.current;
            })
            .catch(e => { console.error('대기 목록을 불러오지 못했습니다:', e); return backlogRef.current; });
        repeatsLoadRef.current = getRecurringTodos(user.uid)
            .then(rules => {
                if (!cancelled) { repeatsRef.current = rules; setRepeats(rules); }
                return rules;
            })
            // 실패해도 내용은 불러와야 한다 (반복 일정만 못 들어갈 뿐)
            .catch(e => { console.error('반복 일정을 불러오지 못했습니다:', e); return repeatsRef.current; });
        return () => { cancelled = true; unwatch(); live.close(); };
    }, [user, collectionName]);

    // Load content based on view mode
    useEffect(() => {
        let cancelled = false;
        let unwatch = () => { };
        let live: LiveTodo | null = null;
        setLoadedDay(null);
        const loadContent = async () => {
            if (!user) return;
            const key = todoKey(user.uid, collectionName, format(selectedDate, 'yyyy-MM-dd'));

            try {
                if (viewMode === 'edit' || viewMode === 'matrix') {
                    // 1) 기기 캐시에 있는 그날 투두를 바로 그린다 (서버를 기다리지 않음).
                    //    여기서는 보여 주기만 하고 루틴 채우기·저장은 서버 응답을 받은 뒤에 한다.
                    const cached = await getTodoFromCache(user.uid, selectedDate, collectionName);
                    if (cancelled) return;
                    // 서버에 아직 못 보낸 변경이 있으면 얹어서 보여 준다
                    const shown = todoSync.overlay(key, cached ? cached.content ?? '' : null);
                    contentRef.current = shown;
                    setContent(shown);
                    if (cached) {
                        setLastSaved(cached.updatedAt || null);
                        setPlannedBedtime(cached.plannedBedtime ?? null);
                    }
                    live = new LiveTodo(todoSync, todoBackend, key, shown, {
                        get: () => contentRef.current,
                        set: showMerged,
                        busy: () => pendingSaveRef.current !== null || draggingRef.current,
                    });
                    liveRef.current = live;
                    setWaitingSync(todoSync.hasPending(key));

                    // 2) 서버 요청은 한꺼번에 보낸다 (예전에는 대기 목록·반복 일정 → 그날 투두 → 템플릿 순서로 기다렸다)
                    const needTemplate = isToday && cached?.templateFilled !== true;
                    await whenConnected();
                    const [todo, , , prefetchedTemplate] = await Promise.all([
                        getTodo(user.uid, selectedDate, collectionName),
                        backlogLoadRef.current,
                        repeatsLoadRef.current,
                        needTemplate ? getTemplate(user.uid, collectionName) : Promise.resolve(null),
                    ]);
                    if (cancelled) return;

                    // 캐시본을 보여 준 사이에 고친 것은 먼저 저장에 넘기고, 서버 내용에 얹는다
                    flushPendingSave();
                    let loaded = todoSync.overlay(key, todo ? todo.content ?? '' : null);
                    live.reset(loaded);
                    if (todo) setLastSaved(todo.updatedAt || new Date());
                    setPlannedBedtime(todo?.plannedBedtime ?? null);

                    const todayStr = format(getLogicalDate(), 'yyyy-MM-dd');
                    const dateStr = format(selectedDate, 'yyyy-MM-dd');
                    const notes: string[] = [];

                    // 매일 루틴은 그날이 됐을 때 한 번 채운다.
                    // 예전에는 '문서가 없을 때'만 넣어서, 미리 계획을 적어 둔 날은
                    // 문서가 먼저 생기는 바람에 그날이 와도 습관이 통째로 빠졌다.
                    let templateFilled = todo?.templateFilled ?? false;
                    if (isToday && !templateFilled) {
                        const template = (needTemplate ? prefetchedTemplate : await getTemplate(user.uid, collectionName)) || '';
                        if (cancelled) return;
                        const templateTexts = new Set(parseTodos(template).map(t => t.text));
                        // 이 표시가 없던 예전 문서는 이미 템플릿이 들어와 있다.
                        // 겹치는 항목이 있으면 채운 것으로 보고 건너뛴다 —
                        // 그러지 않으면 오늘 일부러 지운 습관이 한 번 되살아난다.
                        // 다른 날에서 옮겨 오거나 대기 목록에서 보내며 새로 만든 문서는 '아직 안 채움'(false)이
                        // 적혀 있다. 옮겨 온 루틴 항목 때문에 나머지 루틴이 통째로 빠지지 않게 그대로 채운다
                        // (겹치는 항목은 mergeTemplateInto가 한 번만 둔다).
                        const already = todo?.templateFilled !== false
                            && parseTodos(loaded).some(t => templateTexts.has(t.text));

                        if (!already) {
                            const before = parseTodos(loaded).length;
                            loaded = mergeTemplateInto(loaded, template);
                            const added = parseTodos(loaded).length - before;
                            if (added > 0) notes.push(`매일 루틴 ${added}개`);
                        }
                        templateFilled = true;   // 어느 쪽이든 다음부터는 건드리지 않는다
                    }

                    // 요일·주기가 맞는 반복 일정을 넣는다.
                    // 지난 날짜에는 넣지 않는다 — 이미 끝난 하루의 기록이 바뀌면 달성률이 흔들린다.
                    const applied = todo?.appliedRepeats ?? [];
                    const due = dateStr >= todayStr
                        ? getDueRepeats(repeatsRef.current, dateStr, applied)
                        : [];
                    if (due.length > 0) {
                        loaded = appendTodoLines(loaded, due.map(r => r.text));
                        notes.push(`반복 일정 ${due.length}개`);
                    }

                    // 예정일이 오늘까지 온 대기 항목을 데려온다 (대기에서는 뺀다)
                    const moved = isToday
                        ? backlogRef.current.filter(item => item.due && daysUntil(item.due, todayStr) <= 0)
                        : [];
                    if (moved.length > 0) {
                        loaded = appendTodoLines(loaded, moved.map(item => item.text));
                        notes.push(`대기 목록 ${moved.length}개`);
                    }

                    contentRef.current = loaded;
                    setContent(loaded);

                    // 넣었다는 사실을 날짜 문서에 남긴다. 지워도 다시 들어오지 않게 한다.
                    const markChanged = templateFilled !== (todo?.templateFilled ?? false);
                    if (notes.length > 0 || markChanged) {
                        await live.save(loaded, {
                            templateFilled,
                            ...(due.length > 0 ? { appliedRepeats: due.map(r => r.id) } : {}),
                        });
                    }
                    if (moved.length > 0) {
                        await persistBacklog(backlogRef.current.filter(item => !moved.includes(item)));
                    }
                    if (notes.length > 0) {
                        setAutoAdded(`${notes.join(' · ')}를 가져왔습니다`);
                    }
                    if (cancelled) return;
                    appliedRef.current = applied;
                    setLoadedDay(dateStr);
                } else if (viewMode === 'template') {
                    // Load template
                    const template = await getTemplate(user.uid, collectionName);
                    if (!cancelled) setContent(template || '');
                }
            } catch (error) {
                console.error("Failed to load content:", error);
            }
            // 이 날을 보고 있는 동안 다른 기기에서 고치면 바로 받는다 (처음 읽기에 실패했어도 연결되면 맞춰진다)
            const opened = live;
            if (cancelled || !opened) return;
            unwatch = watchTodo(key, d => {
                opened.onServer(d.content, d.rev);
                setPlannedBedtime(d.plannedBedtime ?? null);
            });
        };
        loadContent();
        return () => {
            // 기다리던 저장은 버리지 않고 이 날로 보낸다
            flushPendingSave();
            // 날짜를 빨리 넘기면 앞서 출발한 불러오기가 늦게 도착해 다른 날 내용을 덮을 수 있어 막는다
            cancelled = true;
            unwatch();
            live?.close();
            if (liveRef.current === live) liveRef.current = null;
        };
    }, [user, collectionName, viewMode, currentLogicalDay, selectedDate, flushPendingSave, showMerged]);

    // 북러닝 책을 실시간으로 받는다
    useEffect(() => {
        if (!user) return;
        let off = () => { };
        const start = () => {
            off();
            off = isBookRunningLinked() ? watchBooks(setBooks) : () => { };
            if (!isBookRunningLinked()) setBooks(null);
        };
        start();
        window.addEventListener(LINK_EVENT, start);
        return () => { window.removeEventListener(LINK_EVENT, start); off(); };
    }, [user]);

    // 오늘 읽을 몫을 넣고, 북러닝에서 다 읽었으면 체크한다
    useEffect(() => {
        const live = liveRef.current;
        const todayStr = format(getLogicalDate(), 'yyyy-MM-dd');
        if (!books || !live || loadedDay !== todayStr || draggingRef.current) return;
        flushPendingSave();
        const before = contentRef.current;
        const result = applyBookPlans(before, planBooks(books, todayStr), appliedRef.current);
        if (result.content === before && result.marks.length === 0) return;
        appliedRef.current = [...appliedRef.current, ...result.marks];
        if (result.content !== before) showMerged(result.content);
        void live.save(result.content, result.marks.length > 0 ? { appliedRepeats: result.marks } : {})
            .then(ok => { if (ok) setLastSaved(new Date()); else setWaitingSync(true); });
        if (result.added.length > 0) setAutoAdded(`읽을 책 ${result.added.length}권을 가져왔습니다`);
    }, [books, loadedDay, flushPendingSave, showMerged]);

    // 못 보냈던 변경이 뒤늦게 저장되면 표시를 지운다
    useEffect(() => {
        if (!user || !waitingSync) return;
        return todoSync.onCommitted(todoKey(user.uid, collectionName, format(selectedDate, 'yyyy-MM-dd')), () => {
            setWaitingSync(false);
            setLastSaved(new Date());
        });
    }, [user, collectionName, selectedDate, waitingSync]);

    // 안내는 잠깐만 띄운다
    useEffect(() => {
        if (!autoAdded) return;
        const timer = setTimeout(() => setAutoAdded(null), 6000);
        return () => clearTimeout(timer);
    }, [autoAdded]);

    // Load history (last 30 days) - also used for stats in edit mode
    useEffect(() => {
        let cancelled = false;
        const loadHistory = async () => {
            if (!user) return;
            // Load history for both 'history' and 'edit' modes (for stats)
            if (viewMode === 'template') return;
            try {
                // Use logical date for history range
                const logicalToday = getLogicalDate();
                const endDate = endOfDay(logicalToday);
                const startDate = startOfDay(subDays(logicalToday, 29));
                // 기기 캐시로 먼저 채우고(통계·히스토리가 바로 보이게), 서버 응답으로 맞춘다
                const withPending = (list: Todo[]) => list.map(t => ({ ...t, content: todoSync.overlay(todoKey(user.uid, collectionName, t.id), t.content ?? '') }));
                const cached = await getTodosFromCache(user.uid, startDate, endDate, collectionName);
                if (cancelled) return;
                if (cached) setHistoryTodos(prev => (prev.length === 0 ? withPending(cached) : prev));
                const todos = await getTodos(user.uid, startDate, endDate, collectionName);
                if (!cancelled) setHistoryTodos(withPending(todos));
            } catch (error) {
                console.error("Failed to load history:", error);
            }
        };
        loadHistory();
        return () => { cancelled = true; };
    }, [user, viewMode, collectionName, currentLogicalDay]);

    // Load all todos for level calculation (all time)
    // 전체 기간 문서를 다 받아오는 무거운 쿼리라, 오늘 할 일·30일 히스토리 등
    // 화면에 바로 보이는 데이터의 로딩과 경쟁하지 않도록 idle 시점으로 미룬다.
    // (누적 레벨 표시에만 쓰이므로 조금 늦게 채워져도 무방)
    useEffect(() => {
        if (!user) return;
        let cancelled = false;

        const loadAllTodos = async () => {
            try {
                const todos = await getAllTodos(user.uid, collectionName);
                if (!cancelled) {
                    setAllTodos(todos);
                    setAllTodosLoaded(true);
                }
            } catch (error) {
                console.error("Failed to load all todos:", error);
            }
        };

        const w = window as typeof window & {
            requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
            cancelIdleCallback?: (id: number) => void;
        };
        if (w.requestIdleCallback) {
            const id = w.requestIdleCallback(() => loadAllTodos(), { timeout: 3000 });
            return () => { cancelled = true; w.cancelIdleCallback?.(id); };
        }
        const t = setTimeout(loadAllTodos, 800);
        return () => { cancelled = true; clearTimeout(t); };
    }, [user, collectionName, currentLogicalDay]);

    // Navigation: scroll to a specific todo date when navigationTarget is set
    useEffect(() => {
        if (!navigationTarget || navigationTarget.type !== 'todo') return;

        // Switch to history view
        if (viewMode !== 'history') {
            setViewMode('history');
            return; // Let re-render happen, then this effect runs again
        }

        if (historyTodos.length === 0) return; // Wait for history to load

        const targetDateStr = navigationTarget.date
            ? format(navigationTarget.date, 'yyyy-MM-dd')
            : format(navigationTarget.timestamp, 'yyyy-MM-dd');

        const scrollToDate = () => {
            const el = document.querySelector(`[data-todo-date="${targetDateStr}"]`);
            if (el) {
                el.scrollIntoView({ behavior: 'smooth', block: 'start' });
                el.classList.add('search-highlight');
                setTimeout(() => {
                    el.classList.remove('search-highlight');
                    onNavigationComplete?.();
                }, 2000);
            } else {
                onNavigationComplete?.();
            }
        };

        const timer = setTimeout(scrollToDate, 300);
        return () => clearTimeout(timer);
    }, [navigationTarget, viewMode, historyTodos.length]);

    // Calculate weekly stats (Korean week: Monday start) - memoized for performance
    const weeklyStats = useMemo(() => {
        const logicalToday = getLogicalDate();
        const todayStr = format(logicalToday, 'yyyy-MM-dd');

        // This week
        const thisWeekStart = startOfWeek(logicalToday, { weekStartsOn: 1 });
        const thisWeekEnd = endOfWeek(logicalToday, { weekStartsOn: 1 });

        // Last week
        const lastWeekStart = startOfWeek(subDays(thisWeekStart, 1), { weekStartsOn: 1 });
        const lastWeekEnd = endOfWeek(subDays(thisWeekStart, 1), { weekStartsOn: 1 });

        const calcStats = (start: Date, end: Date, excludeToday: boolean = false) => {
            const todosInRange = historyTodos.filter(todo => {
                const todoDate = new Date(todo.date);
                if (excludeToday && format(todoDate, 'yyyy-MM-dd') === todayStr) return false;
                return todoDate >= start && todoDate <= end;
            });

            let completed = 0;
            let total = 0;

            let weightedPercentageSum = 0;
            let dayCount = 0;
            let bonusCount = 0;
            let bonusMinutes = 0;

            todosInRange.forEach(todo => {
                const todoDateStr = format(new Date(todo.date), 'yyyy-MM-dd');
                const isEditingDay = todoDateStr === todayStr;
                // 오늘 몫은 아직 저장 전일 수 있어 화면의 내용을 쓴다
                const todoContent = isEditingDay ? content : todo.content;
                const items = parseTodos(todoContent);
                if (items.length > 0) {
                    weightedPercentageSum += calculateTotalWeightedRate(items);
                    dayCount++;
                }
                completed += items.filter(item => item.checked).length;
                total += items.length;

                const bonus = getTodoBonus(items);
                bonusCount += bonus.count;
                bonusMinutes += bonus.minutes;
            });

            return {
                avgPercentage: dayCount > 0 ? Math.round(weightedPercentageSum / dayCount) : 0,
                totalCompleted: completed,
                bonusCount,
                bonusMinutes,
            };
        };

        return {
            thisWeek: calcStats(thisWeekStart, thisWeekEnd, true),
            lastWeek: calcStats(lastWeekStart, lastWeekEnd)
        };
    }, [historyTodos, content, currentLogicalDay]);

    // Calculate total completed (all time) for real level
    // 과거분과 오늘분을 분리해 메모이즈한다. 예전에는 content(입력 중인 오늘 할 일)가
    // 의존성에 있어 글자를 칠 때마다 전체 기간 문서를 다시 파싱했고, 기록이 쌓일수록
    // 입력이 느려졌다. 과거분은 allTodos가 바뀔 때만 계산한다.
    const pastCompleted = useMemo(() => {
        const todayStr = format(getLogicalDate(), 'yyyy-MM-dd');
        let total = 0;
        allTodos.forEach(todo => {
            if (format(new Date(todo.date), 'yyyy-MM-dd') === todayStr) return;
            total += parseTodos(todo.content).filter(item => item.checked).length;
        });
        return total;
    }, [allTodos, currentLogicalDay]);

    // 오늘 문서가 이미 존재할 때만 오늘분을 더한다 (기존 동작 유지)
    const hasTodayTodoDoc = useMemo(() => {
        const todayStr = format(getLogicalDate(), 'yyyy-MM-dd');
        return allTodos.some(todo => format(new Date(todo.date), 'yyyy-MM-dd') === todayStr);
    }, [allTodos, currentLogicalDay]);

    const totalCompleted = useMemo(() => {
        if (!hasTodayTodoDoc) return pastCompleted;
        return pastCompleted + parseTodos(content).filter(item => item.checked).length;
    }, [pastCompleted, hasTodayTodoDoc, content]);

    // 연속 달성(스트릭)용 일자별 완료율.
    // totalCompleted와 같은 이유로 과거분/오늘분을 분리해 두어야
    // 입력 중에 전 기간 문서를 다시 파싱하지 않는다.
    const pastRatesByDate = useMemo(() => {
        const todayStr = format(getLogicalDate(), 'yyyy-MM-dd');
        const map: Record<string, number> = {};
        allTodos.forEach(todo => {
            const key = format(new Date(todo.date), 'yyyy-MM-dd');
            if (key === todayStr) return;
            const items = parseTodos(todo.content);
            if (items.length > 0) map[key] = calculateWeightedSummary(items).percentage;
        });
        return map;
    }, [allTodos, currentLogicalDay]);

    // 이번 주 목표는 최근 8주 기록으로 정한다 (30일치 히스토리로는 모자라 전체 기록을 쓴다).
    // 전체 기록은 늦게 도착하므로 그 전에는 비워 둔다. 임시 값을 보였다가 바꾸면
    // 목표가 왜 바뀌었는지 헷갈린다.
    const weeklyTarget = useMemo(() => {
        if (!allTodosLoaded) return null;
        const today = new Date(`${currentLogicalDay}T12:00:00`);
        const weekStart = format(startOfWeek(today, { weekStartsOn: 1 }), 'yyyy-MM-dd');
        return getWeeklyTarget(pastRatesByDate, weekStart);
    }, [allTodosLoaded, pastRatesByDate, currentLogicalDay]);

    // ===== 예상 소요시간 · 오늘 쓸 수 있는 시간 =====

    // Toggl 요약 (PC의 동기화 스크립트가 하루 한 번 갱신한다). 없으면 앱 기록만으로 예상한다
    const [togglRows, setTogglRows] = useState<TogglRow[]>([]);
    const [togglUpdatedAt, setTogglUpdatedAt] = useState<Date | null>(null);
    useEffect(() => {
        if (!user) return;
        let cancelled = false;
        getTogglSummary(user.uid).then(summary => {
            if (cancelled || !summary) return;
            setTogglRows(summary.rows);
            setTogglUpdatedAt(summary.updatedAt);
        });
        return () => { cancelled = true; };
    }, [user, currentLogicalDay]);

    // 크게 어긋났던 날의 이유들 (시간 카드에 패턴으로 보인다)
    useEffect(() => {
        if (!user) return;
        let cancelled = false;
        getMissRecords(user.uid).then(records => { if (!cancelled) setMissRecords(records); });
        return () => { cancelled = true; };
    }, [user]);
    const overReasons = useMemo(() => summarizeReasons(missRecords, 'over'), [missRecords]);
    const underReasons = useMemo(() => summarizeReasons(missRecords, 'under'), [missRecords]);

    /**
     * 예상과 크게 어긋난 사실을 묻지 않고 남긴다.
     * 예전에는 시간을 적자마자 '왜 달랐나요?' 창을 띄웠는데, 다음 일로 넘어가는 순간이라 거의 넘겼고
     * 답하지 않으면 어긋난 사실도 남지 않았다. 이유는 원칙 탭 '못 지킨 날 돌아보기'에서 고른다.
     * 같은 날 같은 일에 이미 고른 이유가 있으면 그대로 둔다.
     */
    const recordMiss = useCallback((record: Omit<MissRecord, 'reason' | 'at'>) => {
        const previous = missRecordsRef.current.find(r => r.date === record.date && r.text === record.text);
        const full: MissRecord = { ...record, reason: previous?.reason ?? '', at: Date.now() };
        setMissRecords(prev => [full, ...prev.filter(r => !(r.date === full.date && r.text === full.text))]);
        if (user) saveMissRecord(user.uid, full).catch(err => console.error('Failed to save miss record:', err));
    }, [user]);

    // 앱에 남긴 '(30m)' 기록. 오늘 적힌 시간은 아직 계획일 수 있어 뺀다
    const appSamples = useMemo(() => collectAppSamples(
        allTodos.map(t => ({ date: format(new Date(t.date), 'yyyy-MM-dd'), content: t.content })),
        currentLogicalDay,
    ), [allTodos, currentLogicalDay]);

    const estimator = useMemo(() => buildEstimator(appSamples, togglRows), [appSamples, togglRows]);

    // 지난 날들의 계획량·완료량 (평소 하루에 끝내는 양을 내는 데 쓴다).
    // 끝낸 항목의 '(30m)'는 실제 걸린 시간이고, 시간을 안 적은 것은 예상으로 채운다.
    const dayRecords = useMemo<DayRecord[]>(() => allTodos
        .map(t => {
            const date = format(new Date(t.date), 'yyyy-MM-dd');
            const { planned, done } = computeDayTotals(parseTodos(t.content ?? ''), item => estimator(item.text));
            return { date, planned, done };
        }), [allTodos, estimator]);
    const typicalDone = useMemo(() => getTypicalDone(dayRecords, currentLogicalDay), [dayRecords, currentLogicalDay]);

    // 최근 7일 평균 기상·취침
    const typicalDay = useMemo(
        () => getTypicalDay(extractSleepRecords(entries), currentLogicalDay),
        [entries, currentLogicalDay],
    );

    // 그날 직접 정한 취침 시각 ('HH:mm'). 날짜 문서에 두어 휴대폰·PC에서 같이 쓴다
    const [plannedBedtime, setPlannedBedtime] = useState<string | null>(null);
    const handleBedtimeChange = useCallback((bedtime: string | null) => {
        setPlannedBedtime(bedtime);
        if (!user) return;
        saveTodoBedtime(user.uid, selectedDate, bedtime, collectionName)
            .catch(err => console.error('Failed to save bedtime:', err));
    }, [user, selectedDate, collectionName]);

    // 항목 옆의 예상 시간·끝나는 시각을 보일지 (기기마다 기억한다). 감춰도 시간 카드 계산은 그대로다
    const [showEstimates, setShowEstimates] = useState(() => {
        try { return localStorage.getItem('todoShowEstimates') !== '0'; } catch { return true; }
    });
    const toggleEstimates = () => {
        const next = !showEstimates;
        setShowEstimates(next);
        try { localStorage.setItem('todoShowEstimates', next ? '1' : '0'); } catch { /* 이번 세션만 적용된다 */ }
    };

    // 취침까지 남은 시간이 흐르도록 1분마다 다시 그린다
    const [nowMs, setNowMs] = useState(() => Date.now());
    useEffect(() => {
        const id = setInterval(() => setNowMs(Date.now()), 60_000);
        return () => clearInterval(id);
    }, []);

    // 매일 템플릿 위쪽에 딸려 오는 리마인드 블록(가치관·목표·원칙).
    // 읽고 나면 손으로 지우던 것을 버튼 한 번으로 대신한다.
    const introLineCount = useMemo(() => countTodoIntroLines(content), [content]);

    const streak = useMemo(() => {
        const todayStr = format(getLogicalDate(), 'yyyy-MM-dd');
        const todayItems = parseTodos(content);
        const rates = todayItems.length > 0
            ? { ...pastRatesByDate, [todayStr]: calculateWeightedSummary(todayItems).percentage }
            : pastRatesByDate;
        return calculateStreak(rates, todayStr);
    }, [pastRatesByDate, content, currentLogicalDay]);

    const persistContent = useCallback(async (newContent: string, live: LiveTodo | null) => {
        if (!user) return;
        try {
            if (viewMode === 'edit' || viewMode === 'matrix') {
                if (!live) return;
                const synced = await live.save(newContent);
                if (liveRef.current === live) setWaitingSync(!synced);
                if (!synced) return;
            } else if (viewMode === 'template') {
                // Save as template
                await saveTemplate(user.uid, newContent, collectionName);
            }
            setLastSaved(new Date());
        } catch (error) {
            console.error("Failed to save content:", error);
        } finally {
            setIsSaving(false);
        }
    }, [user, collectionName, viewMode]);

    // 타이핑처럼 연달아 바뀌는 것은 0.5초 모아서 저장한다
    const handleSave = useCallback((newContent: string) => {
        if (!user) return;

        setIsSaving(true);
        if (saveTimeoutRef.current) {
            clearTimeout(saveTimeoutRef.current);
        }
        contentRef.current = newContent;
        // 날짜를 옮긴 뒤 저장돼도 고친 날에 들어가게, 지금 편집 중인 문서를 함께 기억한다
        const live = liveRef.current;
        pendingSaveRef.current = () => { void persistContent(newContent, live); };
        saveTimeoutRef.current = setTimeout(flushPendingSave, 500);
    }, [user, persistContent, flushPendingSave]);

    /** 기다리지 않고 지금 저장한다 (입력한 걸린 시간처럼 잃으면 안 되는 것) */
    const saveContentNow = useCallback((newContent: string) => {
        if (!user) return;
        if (saveTimeoutRef.current) {
            clearTimeout(saveTimeoutRef.current);
            saveTimeoutRef.current = null;
        }
        pendingSaveRef.current = null;
        setIsSaving(true);
        contentRef.current = newContent;
        void persistContent(newContent, liveRef.current);
    }, [user, persistContent]);

    const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
        const newContent = e.target.value;
        setContent(newContent);
        handleSave(newContent);
    };

    /**
     * 본문 위쪽 리마인드 블록을 지운다.
     * 템플릿은 그대로 두고(매일 다시 딸려 온다), 읽고 난 뒤의 정리만 대신한다.
     */
    const clearTodoIntro = useCallback(() => {
        setConfirmClearIntro(false);
        const next = stripTodoIntro(content);
        if (next === content) return;
        setContent(next);
        handleSave(next);
    }, [content, handleSave]);

    // Extract clean content from todo line for action entry
    const extractEntryContent = (lineText: string): string => {
        return lineText
            .replace(/^[\t ]*- \[[ x]\] /, '')  // Remove checkbox syntax
            .replace(/^\+\s*/, '')  // 추가 항목 표시는 일상 기록에 남기지 않는다
            .replace(/\s*\(\d+h?\s*\d*m?\)\s*/, ' ')  // Remove duration like (96m), (2h), (1h30m)
            .replace(/\s*\{eid:[^}]+\}\s*/g, '')  // Remove existing eid marker
            .replace(/\s*#q[1-4]\b/g, '')  // Remove quadrant tags
            .replace(/\*\*/g, '')  // Remove bold markers
            .replace(/==/g, '')  // Remove highlight markers
            .trim();
    };

    // 서브아이템의 부모 항목 텍스트를 찾는 함수
    const findParentContent = (lines: string[], lineIndex: number): string | null => {
        const currentLine = lines[lineIndex];
        const currentIndent = (currentLine.match(/^(\s*)/)?.[1].length ?? 0) / 2;
        if (currentIndent === 0) return null;

        for (let i = lineIndex - 1; i >= 0; i--) {
            const line = lines[i];
            if (!/- \[[ x]\]/.test(line)) continue;
            const indent = (line.match(/^(\s*)/)?.[1].length ?? 0) / 2;
            if (indent < currentIndent) {
                return extractEntryContent(line);
            }
        }
        return null;
    };

    // Extract eid from line
    const extractEid = (line: string): string | null => {
        const match = line.match(/\{eid:([^}]+)\}/);
        return match ? match[1] : null;
    };

    // Delete a todo line by index (reading mode)
    const deleteLineByIndex = async (lineIndex: number) => {
        const lines = content.split('\n');
        if (lineIndex < 0 || lineIndex >= lines.length) return;
        const line = lines[lineIndex];

        // Delete linked action entry if eid exists
        const eid = extractEid(line);
        if (eid && user) {
            try {
                await deleteEntry(user.uid, eid, 'entries');
            } catch (error) {
                console.error('Failed to delete linked action entry:', error);
            }
        }

        // 미룸 흔적은 함께 미룬 하위 흔적까지 정리한다
        const trace = removeDeferredTrace(content, lineIndex);
        if (trace === null) lines.splice(lineIndex, 1);
        const newContent = trace ?? lines.join('\n');
        setContent(newContent);
        handleSave(newContent);
        setDeletingLineIndex(null);
    };

    // Inline edit: start editing a todo item's text (duration 포함)
    const startInlineEdit = (lineIndex: number) => {
        const lines = content.split('\n');
        const line = lines[lineIndex];
        if (!line) return;
        // checkbox 이후, {eid:...} 이전까지 전체를 편집 대상으로 (시간 포함)
        const editText = line
            .replace(/^\s*-\s*\[.\]\s*/, '')
            .replace(/\s*\{eid:[^}]+\}\s*$/, '')
            .trim();
        setInlineEditText(editText);
        setInlineEditIndex(lineIndex);
        setTimeout(() => inlineEditRef.current?.focus(), 50);
    };

    const commitInlineEdit = () => {
        if (inlineEditIndex === null) return;
        const newText = inlineEditText.trim();
        if (!newText) {
            setInlineEditIndex(null);
            return;
        }
        const lines = content.split('\n');
        const line = lines[inlineEditIndex];
        if (!line) { setInlineEditIndex(null); return; }
        // prefix(indent + checkbox)와 eid만 보존, 나머지는 사용자 입력 그대로
        const prefixMatch = line.match(/^(\s*-\s*\[.\]\s*)/);
        const eidMatch = line.match(/(\s*\{eid:[^}]+\})/);
        const prefix = prefixMatch ? prefixMatch[1] : '- [ ] ';
        const eid = eidMatch ? eidMatch[1] : '';
        lines[inlineEditIndex] = `${prefix}${newText}${eid}`;
        const newContent = lines.join('\n');
        setContent(newContent);
        handleSave(newContent);
        setInlineEditIndex(null);
    };

    // 외부(구독·재조회)에서 들어온 갱신도 최신본 참조에 반영한다
    useEffect(() => {
        historyTodosRef.current = historyTodos;
    }, [historyTodos]);

    /** 히스토리에 있는 특정 날짜의 최신 내용 (직전 편집까지 반영된 값) */
    const getHistoryContent = useCallback((dateStr: string): string | null => {
        const todo = historyTodosRef.current.find(t => format(t.date, 'yyyy-MM-dd') === dateStr);
        return todo ? todo.content : null;
    }, []);

    /** 과거 날짜 투두를 화면·최신본 참조·Firestore에 한 번에 반영한다 */
    const saveHistoryContent = useCallback(async (dateStr: string, newContent: string) => {
        const before = getHistoryContent(dateStr) ?? '';
        const updated = historyTodosRef.current.map(t =>
            format(t.date, 'yyyy-MM-dd') === dateStr ? { ...t, content: newContent } : t
        );
        historyTodosRef.current = updated;   // 저장을 기다리는 동안에도 최신본을 보게 한다
        setHistoryTodos(updated);

        // 오늘 것을 히스토리에서 고쳤다면 편집 모드 화면도 같이 맞춘다
        if (dateStr === format(getLogicalDate(), 'yyyy-MM-dd')) {
            setContent(newContent);
        }

        if (!user) return;
        const key = todoKey(user.uid, collectionName, dateStr);
        // 다른 기기에서 고친 것이 합쳐졌으면 히스토리 화면에도 넣는다
        const off = todoSync.onCommitted(key, ({ sent, merged }) => {
            if (merged === sent) return;
            const next = historyTodosRef.current.map(t =>
                format(t.date, 'yyyy-MM-dd') === dateStr ? { ...t, content: mergeTodo(sent, t.content ?? '', merged) } : t);
            historyTodosRef.current = next;
            setHistoryTodos(next);
            setHistoryEditKey(null);
            setHistoryDeletingKey(null);
        });
        await todoSync.queue(key, { base: before, mine: newContent });
        off();
    }, [user, collectionName, getHistoryContent]);

    /** 히스토리의 그 날짜를 편집 모드에서 연다 (추가·삭제·순서 변경·접기까지 쓰려면) */
    const openDateInEditor = useCallback((dateStr: string) => {
        const [year, month, day] = dateStr.split('-').map(Number);
        setSelectedDate(new Date(year, month - 1, day));
        setHistoryEditKey(null);
        setHistoryDeletingKey(null);
        setHistoryAddDate(null);
        setViewMode('edit');
    }, []);

    /** 히스토리에서 항목 한 줄 삭제 (연동된 일상 기록도 함께 지운다) */
    const deleteHistoryLine = async (dateStr: string, lineIndex: number) => {
        const current = getHistoryContent(dateStr);
        if (current === null) { setHistoryDeletingKey(null); return; }

        const lines = current.split('\n');
        const line = lines[lineIndex];
        if (line === undefined) { setHistoryDeletingKey(null); return; }

        const eid = extractEid(line);
        if (eid && user) {
            try {
                await deleteEntry(user.uid, eid, 'entries');
            } catch (error) {
                console.error('Failed to delete linked action entry:', error);
            }
        }

        lines.splice(lineIndex, 1);
        setHistoryDeletingKey(null);
        await saveHistoryContent(dateStr, lines.join('\n'));
    };

    /** 히스토리에서 그 날짜 맨 아래에 항목 추가 (입력창은 열어둬 연속 입력 가능) */
    const handleHistoryAdd = async (dateStr: string) => {
        const text = historyAddText.trim();
        if (!text) return;

        const current = getHistoryContent(dateStr);
        if (current === null) return;

        const newLine = `- [ ] ${text}`;
        const newContent = current
            ? (current.endsWith('\n') ? current + newLine : current + '\n' + newLine)
            : newLine;

        setHistoryAddText('');
        await saveHistoryContent(dateStr, newContent);
    };

    // History inline edit
    const startHistoryEdit = (dateStr: string, lineIndex: number) => {
        const todo = historyTodos.find(t => format(t.date, 'yyyy-MM-dd') === dateStr);
        if (!todo) return;
        const lines = todo.content.split('\n');
        const line = lines[lineIndex];
        if (!line) return;
        const editText = line
            .replace(/^\s*-\s*\[.\]\s*/, '')
            .replace(/\s*\{eid:[^}]+\}\s*$/, '')
            .trim();
        setHistoryEditText(editText);
        setHistoryEditKey({ dateStr, lineIndex });
        setTimeout(() => historyEditRef.current?.focus(), 50);
    };

    const commitHistoryEdit = async () => {
        if (!historyEditKey || !user) { setHistoryEditKey(null); return; }
        const { dateStr, lineIndex } = historyEditKey;
        const newText = historyEditText.trim();
        if (!newText) { setHistoryEditKey(null); return; }

        const current = getHistoryContent(dateStr);
        if (current === null) { setHistoryEditKey(null); return; }

        const lines = current.split('\n');
        const line = lines[lineIndex];
        if (!line) { setHistoryEditKey(null); return; }

        const prefixMatch = line.match(/^(\s*-\s*\[.\]\s*)/);
        const eidMatch = line.match(/(\s*\{eid:[^}]+\})/);
        const prefix = prefixMatch ? prefixMatch[1] : '- [ ] ';
        const eid = eidMatch ? eidMatch[1] : '';
        lines[lineIndex] = `${prefix}${newText}${eid}`;

        setHistoryEditKey(null);
        await saveHistoryContent(dateStr, lines.join('\n'));
    };

    // ===== 대기 목록 =====

    const persistBacklog = useCallback(async (items: BacklogItem[]) => {
        backlogRef.current = items;
        setBacklog(items);
        await liveBacklogRef.current?.save(formatBacklog(items));
    }, []);

    const handleBacklogAdd = () => {
        const text = backlogInput.trim();
        if (!text) return;
        const due = /^\d{4}-\d{2}-\d{2}$/.test(backlogDueInput) ? backlogDueInput : undefined;
        setBacklogInput('');
        // 예정일은 남겨 둔다. 같은 시기에 할 일을 여러 개 적는 일이 잦다.
        persistBacklog([...backlog, { text, ...(due ? { due } : {}) }]);
    };

    /** 대기 항목을 특정 날짜 목록으로 옮긴다 (대기에서는 뺀다) */
    const sendBacklogTo = useCallback(async (index: number, target: Date) => {
        const item = backlog[index];
        if (!item || !user) return;
        const text = item.text;

        setBacklogDueIndex(null);
        const targetStr = format(target, 'yyyy-MM-dd');

        try {
            // 보고 있는 날짜면 화면의 내용을 쓴다 (아직 저장 전일 수 있다)
            const isOpenDate = targetStr === format(selectedDate, 'yyyy-MM-dd');
            const existing = isOpenDate ? null : await getTodo(user.uid, target, collectionName);
            const base = isOpenDate ? content : (existing?.content ?? '');
            const next = appendTodoLine(base, text);

            if (isOpenDate) {
                setContent(next);
                handleSave(next);
            } else {
                // 새로 만드는 문서에는 '루틴 아직 안 채움'을 적어 둔다 (그날 루틴이 빠지지 않게)
                await todoSync.queue(todoKey(user.uid, collectionName, targetStr), {
                    base, mine: next, ...(existing ? {} : { templateFilled: false }),
                });
            }
            await persistBacklog(removeBacklogItem(backlog, index));
        } catch (e) {
            console.error('대기 항목을 옮기지 못했습니다:', e);
        }
    }, [backlog, user, collectionName, selectedDate, content, handleSave, persistBacklog]);

    // ===== 다른 날로 옮기기 =====

    // 빠른 선택: 오늘·내일·다음 주 월요일 (보고 있는 날, 서로 겹치는 날은 뺀다)
    const moveTargets = useMemo(() => {
        const today = new Date(`${currentLogicalDay}T12:00:00`);
        const options = [
            { label: '오늘', date: today },
            { label: '내일', date: addDays(today, 1) },
            { label: '다음 주 월요일', date: addDays(startOfWeek(today, { weekStartsOn: 1 }), 7) },
        ];
        const seen = new Set([format(selectedDate, 'yyyy-MM-dd')]);
        return options.filter(o => {
            const key = format(o.date, 'yyyy-MM-dd');
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
    }, [currentLogicalDay, selectedDate]);

    /**
     * 안 끝낸 항목을 다른 날(또는 대기 목록)로 옮긴다. 끝낸 하위 항목은 이 날에 남는다.
     * 받는 날 문서를 먼저 읽고 나서 이 날에서 뺀다. 읽지 못하면 아무것도 바꾸지 않는다
     * (할 일이 어느 날에도 없게 되는 일을 막는다).
     */
    const moveItemTo = useCallback(async (lineIndex: number, target: Date | 'backlog') => {
        if (!user) return;
        const lineText = contentRef.current.split('\n')[lineIndex];
        if (lineText === undefined) return;
        setMoveIndex(null);

        let existing: Todo | null = null;
        if (target !== 'backlog') {
            if (isSameDay(target, selectedDate)) return;
            try {
                existing = await getTodo(user.uid, target, collectionName);
            } catch (e) {
                console.error('옮길 날의 목록을 읽지 못했습니다:', e);
                setAutoAdded('옮길 날의 목록을 읽지 못해 옮기지 않았어요. 잠시 뒤 다시 해 주세요.');
                return;
            }
        }

        // 이미 시작한 날(오늘·지난 날)에서 옮기면 '미룸' 흔적을 남겨 그날 계획에 둔다.
        // 그래야 옮긴다고 그날 달성률이 오르지 않는다. 아직 오지 않은 날의 일을 옮기는 건
        // 계획을 바꾸는 것이라 흔적 없이 옮긴다.
        const fromStr = format(selectedDate, 'yyyy-MM-dd');
        const leaveTrace = fromStr <= currentLogicalDay;
        const traceTo = target === 'backlog' ? 'backlog' : format(target, 'yyyy-MM-dd');

        // 기다리는 사이 내용이 바뀌었을 수 있으니 최신 내용에서 다시 찾아 나눈다
        const latest = contentRef.current;
        const idx = findTodoLine(latest.split('\n'), lineIndex, lineText);
        const split = idx === -1 ? null : splitForMove(latest, idx, leaveTrace ? traceTo : undefined);
        if (!split) return;
        const name = recordTextFromLine(split.moved[0]);
        const verb = leaveTrace ? '미뤘어요' : '옮겼어요';
        const after = leaveTrace
            ? ". 이 날 계획에는 '미룸'으로 남아요"
            : split.keptDone ? ' (끝낸 하위 항목은 이 날에 남겼어요)' : '';

        contentRef.current = split.remaining;
        setContent(split.remaining);
        saveContentNow(split.remaining);
        // 받는 날로 가서 볼 때 미룬 횟수를 셀 수 있게 이 날의 흔적을 바로 반영한다
        if (leaveTrace) setSessionDays(prev => ({ ...prev, [fromStr]: split.remaining }));

        if (target === 'backlog') {
            await persistBacklog([...backlogRef.current, { text: split.moved[0].replace(/^- \[ \] /, '') }]);
            setAutoAdded(`'${name}' 항목을 대기 목록으로 ${verb}${after}`);
            return;
        }

        // 새로 만드는 문서에는 '루틴 아직 안 채움'을 적어 둔다 (그날이 와도 루틴이 빠지지 않게).
        // 오프라인이면 기기에 적어 뒀다가 연결되면 보낸다
        const there = existing?.content ?? '';
        await todoSync.queue(todoKey(user.uid, collectionName, traceTo), {
            base: there, mine: appendLines(there, split.moved), ...(existing ? {} : { templateFilled: false }),
        });
        setAutoAdded(`'${name}' 항목을 ${formatDayLabel(target)}로 ${verb}${after}`);
    }, [user, selectedDate, currentLogicalDay, collectionName, saveContentNow, persistBacklog]);

    // Quick-add a todo item (reading mode)
    const handleQuickAdd = () => {
        const text = quickAddText.trim();
        if (!text) return;
        // 추가 항목은 줄머리 +로 남긴다 (달성률 분모에서 빠지고 초과분으로 센다)
        const newLine = `- [ ] ${quickAddExtra ? EXTRA_PREFIX : ''}${text}`;
        const newContent = content ? (content.endsWith('\n') ? content + newLine : content + '\n' + newLine) : newLine;
        setContent(newContent);
        handleSave(newContent);
        setQuickAddText('');
    };

    // Sub-add: insert a child item below the target line
    const handleSubAdd = (parentLineIndex: number, parentIndent: number) => {
        const text = subAddText.trim();
        if (!text) return;  // 빈 입력은 무시 (닫기는 ✕·Esc·빈 상태 blur로)
        const indent = '  '.repeat(parentIndent + 1);
        const newLine = `${indent}- [ ] ${text}`;
        const lines = content.split('\n');
        // Find insertion point: after parent and all its deeper children
        let insertAt = parentLineIndex + 1;
        while (insertAt < lines.length) {
            const match = lines[insertAt].match(/^(\s*)/);
            const lineIndent = match ? Math.floor(match[1].length / 2) : 0;
            if (lineIndent > parentIndent) {
                insertAt++;
            } else {
                break;
            }
        }
        lines.splice(insertAt, 0, newLine);
        const newContent = lines.join('\n');
        setContent(newContent);
        handleSave(newContent);
        setSubAddText('');
        // 입력창은 열어둔 채 유지 → 하위 항목 연속 추가 (DOM 유지로 포커스·키보드 유지)
    };

    const toggleCheckbox = async (lineIndex: number) => {
        if (timePopup) return; // 팝업 열려있으면 무시
        const lines = content.split('\n');
        const line = lines[lineIndex];

        if (line.includes('- [ ]')) {
            // 체크하면 예상 표시가 사라지므로, 그 전에 이 항목에 보이던 예상을 잡아 둔다.
            // 직접 적은 '(30m)'가 있으면 그게 내 계획이고, 없으면 앱의 예상이다.
            const planned = parseDuration(line.replace(/^[\t ]*- \[ \] /, '').replace(/\s*\{eid:[^}]+\}/g, ''))?.minutes;
            const est = estimates.get(lineIndex);
            const expected: Expectation | undefined = planned !== undefined
                ? { minutes: planned, kind: 'plan' }
                : est ? { minutes: est.minutes, low: est.low, high: est.high, kind: 'estimate' } : undefined;

            // 미완료 → 완료: 체크 먼저 반영하고 시간 팝업 표시
            lines[lineIndex] = line.replace('- [ ]', '- [x]');
            const newContent = lines.join('\n');
            setContent(newContent);
            handleSave(newContent);

            // 적어 둔 시간((30m)·(1h30m))이 있으면 미리 채운다
            const checkedLine = lines[lineIndex];
            setRecordToAction(false);
            setMinutesInput(planned !== undefined ? String(planned) : '');
            setTimeError(null);
            setTimePopup({
                lineIndex,
                lineText: checkedLine,
                currentTime: planned,
                expected,
            });
        } else if (line.includes('- [x]')) {
            // 완료 → 미완료: 즉시 토글 + 연동 엔트리 삭제
            const eid = extractEid(line);
            if (eid && user) {
                try {
                    await deleteEntry(user.uid, eid, 'entries');
                } catch (error) {
                    console.error('Failed to delete action entry:', error);
                }
            }
            lines[lineIndex] = line.replace('- [x]', '- [ ]').replace(/\s*\{eid:[^}]+\}/g, '');
            const newContent = lines.join('\n');
            setContent(newContent);
            handleSave(newContent);
        }
    };

    const toggleHistoryCheckbox = async (dateStr: string, lineIndex: number) => {
        if (timePopup) return; // 팝업 열려있으면 무시
        const current = getHistoryContent(dateStr);
        if (current === null || !user) return;

        const lines = current.split('\n');
        const line = lines[lineIndex];
        if (line === undefined) return;

        const isChecking = line.includes('- [ ]');

        if (isChecking) {
            lines[lineIndex] = line.replace('- [ ]', '- [x]');
        } else if (line.includes('- [x]')) {
            // 체크 해제: 연동 엔트리 삭제
            const eid = extractEid(line);
            if (eid) {
                try {
                    await deleteEntry(user.uid, eid, 'entries');
                } catch (error) {
                    console.error('Failed to delete action entry:', error);
                }
            }
            lines[lineIndex] = line.replace('- [x]', '- [ ]').replace(/\s*\{eid:[^}]+\}/g, '');
        }

        // 화면과 최신본에는 바로 반영된다. 서버 응답은 기다리지 않는다
        // (예전에는 응답을 기다린 뒤 창을 띄워, 그사이 한 번 더 누르면 체크가 도로 풀렸다)
        void saveHistoryContent(dateStr, lines.join('\n'));

        // 미완료 → 완료 시 시간 팝업 표시
        if (isChecking) {
            const checkedLine = lines[lineIndex];

            // 지난 날짜 목록에는 예상 표시가 없지만, 같은 방식으로 예상을 잡아 둔다
            const itemText = line.replace(/^[\t ]*- \[ \] /, '').replace(/\s*\{eid:[^}]+\}/g, '');
            const planned = parseDuration(itemText)?.minutes;
            const est = planned === undefined ? estimator(itemText) : null;
            const expected: Expectation | undefined = planned !== undefined
                ? { minutes: planned, kind: 'plan' }
                : est ? { minutes: est.minutes, low: est.low, high: est.high, kind: 'estimate' } : undefined;

            setRecordToAction(false);
            setMinutesInput(planned !== undefined ? String(planned) : '');
            setTimeError(null);
            setTimePopup({
                lineIndex,
                lineText: checkedLine,
                dateStr,
                currentTime: planned,
                expected,
            });
        }
    };

    const handleTimeConfirm = useCallback(async (minutes: number | null, recordToAction: boolean = true) => {
        if (!timePopup) return;
        const popup = timePopup;
        const { dateStr } = popup;
        const hasTime = minutes !== null && !isNaN(minutes) && minutes > 0;

        if (!hasTime && !recordToAction) {
            setTimePopup(null);
            setTimeError(null);
            return;
        }

        // 지금 내용(오늘은 편집 중인 본문, 지난 날짜는 히스토리 최신본)을 읽고 쓴다
        const readLines = () => (dateStr ? getHistoryContent(dateStr) : contentRef.current)?.split('\n') ?? null;
        const writeLines = (lines: string[]) => {
            const next = lines.join('\n');
            if (dateStr) {
                void saveHistoryContent(dateStr, next);
            } else {
                contentRef.current = next;
                setContent(next);
                saveContentNow(next);   // 걸린 시간은 기다리지 않고 바로 저장한다
            }
        };

        // 체크한 항목을 다시 찾는다. 그사이 시간·연결 표시가 붙었거나 자리가 밀렸어도 찾는다.
        // 못 찾으면 창을 닫지 않고 알린다 (예전에는 창만 닫혀 입력한 시간이 조용히 사라졌다)
        const lines = readLines();
        const idx = lines ? findTodoLine(lines, popup.lineIndex, popup.lineText) : -1;
        if (!lines || idx === -1) {
            setTimeError('이 항목을 목록에서 찾지 못했어요. 닫은 뒤 다시 체크해 주세요.');
            return;
        }

        // 일상 기록 내용 (서브아이템이면 부모 이름 포함, 예: "회기 리뷰 2 - 1")
        let entryContent = recordToAction ? extractEntryContent(lines[idx]) : '';
        if (entryContent) {
            const parentContent = findParentContent(lines, idx);
            if (parentContent) entryContent = `${parentContent} - ${entryContent}`;
        }

        if (hasTime) {
            lines[idx] = setLineMinutes(lines[idx], minutes);
            writeLines(lines);

            // 예상과 크게 어긋났으면 그 사실만 남긴다 (이유는 원칙 탭에서 나중에 고른다)
            const exp = popup.expected;
            const direction = exp ? missDirection(exp, minutes) : null;
            if (exp && direction) {
                recordMiss({
                    text: recordTextFromLine(popup.lineText),
                    expected: exp.minutes,
                    actual: minutes,
                    direction,
                    date: dateStr ?? format(selectedDate, 'yyyy-MM-dd'),
                    kind: exp.kind,
                });
            }
        }

        // 시간은 이미 반영됐으니 창은 바로 닫는다. 일상 기록은 뒤에서 만들고 연결한다
        // (서버 응답을 기다리는 동안 창이 남아 있으면 한 번 더 누르게 된다)
        setTimePopup(null);
        setTimeError(null);

        if (!user || !entryContent) return;
        try {
            let entryDate: Date;
            if (dateStr) {
                const [year, month, day] = dateStr.split('-').map(Number);
                entryDate = new Date(year, month - 1, day);
            } else {
                // 오늘 뷰: 체크 시점의 현재 시간 사용 (selectedDate는 마운트 시점 시간이라 부정확)
                entryDate = new Date();
            }
            const entryId = await addEntry(user.uid, entryContent, extractTags(entryContent), 'action', entryDate);
            if (!entryId) return;

            // 기다리는 사이 바뀐 최신 내용에서 다시 찾아 연결 표시를 붙인다
            const latest = readLines();
            const at = latest ? findTodoLine(latest, idx, lines[idx]) : -1;
            if (latest && at !== -1) {
                latest[at] = addLineEid(latest[at], entryId);
                writeLines(latest);
            } else {
                console.warn('일상 기록은 만들었지만 연결할 투두 항목을 찾지 못했습니다:', entryId);
            }
        } catch (error) {
            console.error('Failed to create action entry:', error);
        }
    }, [timePopup, user, getHistoryContent, saveHistoryContent, saveContentNow, selectedDate, recordMiss]);

    const insertText =(text: string, cursorOffset = 0) => {
        if (!textareaRef.current) return;

        const start = textareaRef.current.selectionStart;
        const end = textareaRef.current.selectionEnd;
        const newContent = content.substring(0, start) + text + content.substring(end);

        setContent(newContent);
        handleSave(newContent);

        setTimeout(() => {
            if (textareaRef.current) {
                textareaRef.current.selectionStart = textareaRef.current.selectionEnd = start + text.length + cursorOffset;
                textareaRef.current.focus();
            }
        }, 0);
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if (e.key === 'Tab') {
            e.preventDefault();
            if (e.shiftKey) {
                handleIndent('out');
            } else {
                handleIndent('in');
            }
        } else if (e.key === 'Enter') {
            e.preventDefault();
            const start = e.currentTarget.selectionStart;
            const lineStart = content.lastIndexOf('\n', start - 1) + 1;
            const lineEnd = content.indexOf('\n', start);
            const currentLine = content.substring(lineStart, lineEnd === -1 ? content.length : lineEnd);

            const indentation = currentLine.match(/^[\t ]*/)?.[0] || '';
            let nextLinePrefix = '\n' + indentation + '- [ ] ';

            insertText(nextLinePrefix);
        }
    };

    const handleIndent = (direction: 'in' | 'out') => {
        if (!textareaRef.current) return;

        const start = textareaRef.current.selectionStart;
        const lineStart = content.lastIndexOf('\n', start - 1) + 1;

        if (direction === 'in') {
            const newContent = content.substring(0, lineStart) + '\t' + content.substring(lineStart);
            setContent(newContent);
            handleSave(newContent);
            setTimeout(() => {
                if (textareaRef.current) {
                    textareaRef.current.selectionStart = textareaRef.current.selectionEnd = start + 1;
                    textareaRef.current.focus();
                }
            }, 0);
        } else {
            const currentLine = content.substring(lineStart);
            if (currentLine.startsWith('\t')) {
                const newContent = content.substring(0, lineStart) + content.substring(lineStart + 1);
                setContent(newContent);
                handleSave(newContent);
                setTimeout(() => {
                    if (textareaRef.current) {
                        textareaRef.current.selectionStart = textareaRef.current.selectionEnd = Math.max(lineStart, start - 1);
                        textareaRef.current.focus();
                    }
                }, 0);
            }
        }
    };

    const getDateLabel = (dateStr: string) => {
        const [year, month, day] = dateStr.split('-').map(Number);
        const date = new Date(year, month - 1, day);
        const logicalToday = getLogicalDate();

        // Compare with logical today
        if (format(date, 'yyyy-MM-dd') === format(logicalToday, 'yyyy-MM-dd')) return '오늘';
        if (format(date, 'yyyy-MM-dd') === format(subDays(logicalToday, 1), 'yyyy-MM-dd')) return '어제';

        return format(date, 'M월 d일 (eee)', { locale: ko });
    };

    const groupedTodos = historyTodos.reduce((groups: Record<string, Todo>, todo) => {
        const dateKey = format(todo.date, 'yyyy-MM-dd');
        if (!groups[dateKey]) {
            groups[dateKey] = todo;
        }
        return groups;
    }, {});

    const [activeId, setActiveId] = useState<string | null>(null);
    const todos = useMemo(() => parseTodos(content), [content]);

    // 소요시간을 적지 않은 미완료 항목의 예상 시간 (lineIndex → 예상)
    const estimates = useMemo(() => {
        const map = new Map<number, TaskEstimate>();
        for (const item of todos) {
            if (item.checked || item.deferred || item.duration !== undefined) continue;
            const est = estimator(item.text);
            if (est) map.set(item.lineIndex, est);
        }
        return map;
    }, [todos, estimator]);

    // 지난 날들의 '미룸' 흔적. 이 화면에서 방금 흔적을 남긴 날은 최신 내용으로 본다
    const deferralIndex = useMemo(() => {
        const byDate = new Map(allTodos.map(t => [format(new Date(t.date), 'yyyy-MM-dd'), t.content ?? '']));
        Object.entries(sessionDays).forEach(([date, text]) => byDate.set(date, text));
        return collectDeferrals([...byDate].map(([date, text]) => ({ date, content: text })));
    }, [allTodos, sessionDays]);

    // 보고 있는 날의 최상위 항목이 몇 번 미뤄져 왔는지 (lineIndex → 횟수)
    const deferCounts = useMemo(() => {
        const map = new Map<number, number>();
        const lines = content.split('\n');
        const dateStr = format(selectedDate, 'yyyy-MM-dd');
        for (const item of todos) {
            if (item.indent !== 0 || item.deferred) continue;
            const n = deferralCount(deferralIndex, dateStr, deferKey(lines[item.lineIndex] ?? ''));
            if (n > 0) map.set(item.lineIndex, n);
        }
        return map;
    }, [todos, content, selectedDate, deferralIndex]);

    // 이 날 다른 날로 미룬 항목 수 (최상위 흔적만 센다)
    const deferredCount = useMemo(() => todos.filter(t => t.deferred && t.indent === 0).length, [todos]);

    const todayLoad = useMemo(
        () => computeTodayLoad(todos, item => estimates.get(item.lineIndex)),
        [todos, estimates],
    );

    // 오늘 계획량 (끝낸 것 + 남은 것) — 평소 하루에 끝내는 양과 견준다
    const dayPlan = useMemo(() => {
        if (!typicalDone) return null;
        const { planned } = computeDayTotals(todos, item => estimator(item.text));
        return { planned, typical: typicalDone };
    }, [todos, estimator, typicalDone]);

    // 오늘 취침 시각: 직접 정한 것, 없으면 최근 7일 평균
    const bedMin = useMemo(
        () => (plannedBedtime ? bedClockToMinutes(plannedBedtime) : null) ?? typicalDay?.bedMin ?? null,
        [plannedBedtime, typicalDay],
    );
    const nowMin = minutesSinceLogicalMidnight(new Date(nowMs), currentLogicalDay);

    // 최상위(indent=0) 기준으로 부모+하위항목을 그룹으로 묶고 정렬 (완료 그룹은 하단, duration 정렬 옵션)
    const sortedGroups = useMemo(() => {
        const groups: TodoItem[][] = [];
        let currentGroup: TodoItem[] = [];

        todos.forEach(item => {
            if (item.indent === 0) {
                if (currentGroup.length > 0) groups.push(currentGroup);
                currentGroup = [item];
            } else {
                currentGroup.push(item);
            }
        });
        if (currentGroup.length > 0) groups.push(currentGroup);

        // 할 일 → 끝낸 일 → 다른 날로 미룬 일 순서
        const rank = (group: TodoItem[]) =>
            group[0].deferred ? 2 : group.every(item => item.checked) ? 1 : 0;

        groups.sort((a, b) => {
            const aRank = rank(a);
            const bRank = rank(b);
            if (aRank !== bRank) return aRank - bRank;

            if (sortByDuration !== 'none') {
                const aDur = a[0].duration ?? (sortByDuration === 'asc' ? Infinity : -Infinity);
                const bDur = b[0].duration ?? (sortByDuration === 'asc' ? Infinity : -Infinity);
                return sortByDuration === 'asc' ? aDur - bDur : bDur - aDur;
            }
            return 0;
        });

        return groups;
    }, [todos, sortByDuration]);

    // 지금부터 화면 순서대로 이어서 하면 각 항목이 끝나는 시각 (오늘만 — 다른 날은 '지금'이 없다)
    const finishAt = useMemo(() => {
        if (!isToday) return new Map<number, number>();
        const order = sortedGroups.filter(g => !g.every(i => i.checked)).map(g => g[0].lineIndex);
        return projectFinishTimes(order, todayLoad.perRoot, nowMin);
    }, [isToday, sortedGroups, todayLoad, nowMin]);

    const toggleCollapse = useCallback((key: string) => {
        setCollapsedKeys(prev => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            try {
                localStorage.setItem(`todoCollapsed:${collectionName}`, JSON.stringify([...next]));
            } catch {
                // 저장 실패해도 이번 세션 동안의 접힘은 동작한다
            }
            return next;
        });
    }, [collectionName]);

    const toggleSort = () => {
        setSortByDuration(prev => {
            const next = prev === 'none' ? 'desc' : prev === 'desc' ? 'asc' : 'none';
            localStorage.setItem('todoSortByDuration', next);
            return next;
        });
    };

    const sensors = useSensors(
        useSensor(MouseSensor, {
            activationConstraint: {
                distance: 5,
            },
        }),
        useSensor(TouchSensor, {
            activationConstraint: {
                delay: 250,
                tolerance: 10,
            },
        })
    );

    const onDragStart = (event: any) => {
        draggingRef.current = true;
        setActiveId(event.active.id.toString());
    };

    /** 끌기가 끝났거나 취소됐다. 끄는 동안 미뤄 둔 다른 기기의 변경은 이번 처리가 끝난 뒤 넣는다 */
    const releaseDrag = () => {
        draggingRef.current = false;
        setTimeout(() => liveRef.current?.settle(), 0);
    };

    const onDragEnd = (event: any) => {
        releaseDrag();
        setActiveId(null);
        const { active, over } = event;
        if (!over) return;

        const activeId = active.id.toString();
        const overId = over.id.toString();

        // activeId is the lineIndex
        const lineIndex = parseInt(activeId);

        // Find target quadrant (could be the quadrant ID or another item's ID)
        let targetQuadrant: 'q1' | 'q2' | 'q3' | 'q4' | 'inbox';

        if (['q1', 'q2', 'q3', 'q4', 'inbox'].includes(overId)) {
            targetQuadrant = overId as any;
        } else {
            // overId is another item's lineIndex
            const overItem = todos.find(t => t.lineIndex.toString() === overId);
            if (!overItem) return;
            targetQuadrant = overItem.quadrant;
        }

        const lines = content.split('\n');
        let line = lines[lineIndex];

        // Remove existing #q tags (safely)
        line = line.replace(/\s*#q[1-4]\b/g, '').trim();

        // Add new tag if not inbox
        if (targetQuadrant !== 'inbox') {
            line = `${line} #${targetQuadrant}`;
        }

        lines[lineIndex] = line;
        const newContent = lines.join('\n');
        setContent(newContent);
        handleSave(newContent);
    };

    // 편집 모드 리스트: 최상위 그룹 드래그로 순서 변경 → content 줄 재배치
    const onReadingDragEnd = (event: DragEndEvent) => {
        releaseDrag();
        const { active, over } = event;
        if (!over || active.id === over.id) return;

        const orderedIds = sortedGroups.map(g => g[0].lineIndex.toString());
        const fromIdx = orderedIds.indexOf(active.id.toString());
        const toIdx = orderedIds.indexOf(over.id.toString());
        if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return;
        const newOrderIds = arrayMove(orderedIds, fromIdx, toIdx);

        // 각 최상위 그룹이 차지하는 content 줄 블록(부모~다음 최상위 직전)을 재배치
        const lines = content.split('\n');
        const topLineIndices = todos.filter(t => t.indent === 0).map(t => t.lineIndex).sort((a, b) => a - b);
        const firstTop = topLineIndices.length ? topLineIndices[0] : 0;
        const preamble = lines.slice(0, firstTop);
        const blockByStart = new Map<string, string[]>();
        topLineIndices.forEach((start, i) => {
            const end = i + 1 < topLineIndices.length ? topLineIndices[i + 1] : lines.length;
            blockByStart.set(start.toString(), lines.slice(start, end));
        });

        const newLines = [...preamble];
        newOrderIds.forEach(id => {
            const block = blockByStart.get(id);
            if (block) newLines.push(...block);
        });

        const newContent = newLines.join('\n');
        setContent(newContent);
        handleSave(newContent);

        // 수동 정렬을 우선하도록 소요시간 자동정렬은 해제
        if (sortByDuration !== 'none') {
            setSortByDuration('none');
            localStorage.setItem('todoSortByDuration', 'none');
        }
    };

    const DroppableInbox = ({ items }: { items: TodoItem[] }) => {
        const { setNodeRef, isOver } = useDroppable({ id: 'inbox' });

        return (
            <div
                ref={setNodeRef}
                className={`h-full bg-bg-secondary/50 rounded-lg p-3 border border-bg-tertiary flex flex-col transition-colors ${isOver ? 'bg-accent/10 border-accent' : ''}`}
            >
                <div className="flex items-center justify-between mb-2">
                    <span className="text-[10px] font-bold text-text-secondary uppercase tracking-widest">Inbox</span>
                    <span className="text-[9px] text-text-tertiary">분류 전 할 일</span>
                </div>
                <div className="flex-1 overflow-x-auto overflow-y-hidden pb-1" style={{ WebkitOverflowScrolling: 'touch' }}>
                    <SortableContext
                        items={items.map(t => t.lineIndex.toString())}
                        strategy={verticalListSortingStrategy}
                    >
                        <div className="flex gap-2 h-full items-start">
                            {items.map(item => (
                                <div key={item.lineIndex} className="w-32 flex-shrink-0">
                                    <MatrixItem item={item} />
                                </div>
                            ))}
                            {items.length === 0 && !isOver && (
                                <div className="flex-1 self-stretch flex items-center justify-center border border-dashed border-bg-tertiary rounded opacity-30 min-w-[200px]">
                                    <span className="text-[10px]">드래그하여 이쪽으로 옮길 수 있습니다</span>
                                </div>
                            )}
                        </div>
                    </SortableContext>
                </div>
            </div>
        );
    };

    const MatrixItemUI = React.forwardRef<HTMLDivElement, { item: TodoItem, isDragging?: boolean, isOverlay?: boolean, style?: React.CSSProperties, [key: string]: any }>(
        ({ item, isDragging, isOverlay, style, ...props }, ref) => {
            return (
                <div
                    ref={ref}
                    style={{
                        ...style,
                        opacity: isDragging ? 0.3 : 1,
                        touchAction: isOverlay ? 'none' : 'auto',
                    }}
                    {...props}
                    className={`p-2 mb-1 bg-bg-primary rounded border border-bg-tertiary shadow-sm text-xs cursor-grab active:cursor-grabbing group flex items-center gap-2 ${isOverlay ? 'shadow-xl ring-2 ring-accent border-accent z-50' : ''}`}
                >
                    <div className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${item.checked ? 'bg-text-tertiary' : 'bg-accent'}`} />
                    <span className={`truncate ${item.checked ? 'line-through text-text-tertiary' : 'text-text-primary'}`}>
                        {item.text}
                    </span>
                </div>
            );
        }
    );

    const MatrixItem = ({ item }: { item: TodoItem }) => {
        const {
            attributes,
            listeners,
            setNodeRef,
            transform,
            transition,
            isDragging
        } = useSortable({ id: item.lineIndex.toString() });

        const style = {
            transform: CSS.Translate.toString(transform),
            transition,
        };

        return <MatrixItemUI
            ref={setNodeRef}
            item={item}
            style={style}
            isDragging={isDragging}
            {...attributes}
            {...listeners}
        />;
    };

    const Quadrant = ({ id, title, label, color, items }: { id: string, title: string, label: string, color: string, items: TodoItem[] }) => {
        const { setNodeRef, isOver } = useDroppable({ id });

        return (
            <div
                ref={setNodeRef}
                className={`flex-1 flex flex-col p-2 rounded-lg border-2 transition-colors overflow-hidden ${isOver ? 'border-accent bg-accent/5' : 'border-bg-tertiary bg-bg-secondary/30'}`}
                style={{ minHeight: '120px' }}
            >
                <div className="flex items-center justify-between mb-2 px-1">
                    <span className={`text-[10px] font-bold uppercase tracking-wider ${color}`}>{title}</span>
                    <span className="text-[9px] text-text-tertiary">{label}</span>
                </div>
                <div className="flex-1 overflow-y-auto space-y-1" style={{ WebkitOverflowScrolling: 'touch', overscrollBehaviorY: 'contain' }}>
                    {items.map(item => (
                        <MatrixItem key={item.lineIndex} item={item} />
                    ))}
                    {items.length === 0 && !isOver && (
                        <div className="flex-1 flex items-center justify-center border border-dashed border-bg-tertiary rounded opacity-30">
                            <span className="text-[10px] text-text-tertiary">없음</span>
                        </div>
                    )}
                </div>
            </div>
        );
    };

    const modeTabs: { mode: ViewMode; label: string }[] = [
        { mode: 'edit', label: '편집 모드' },
        { mode: 'history', label: '히스토리' },
        { mode: 'matrix', label: '매트릭스' },
        { mode: 'template', label: '루틴 설정' },
    ];
    const showDateNav = viewMode === 'edit' || viewMode === 'matrix';

    // 날짜 이동 (좁은 화면은 따로 한 줄, 넓은 화면은 도구 막대 가운데)
    const renderDateNav = () => (
        <>
            <button
                onClick={() => handleDateChange('prev')}
                className="p-1.5 text-text-secondary hover:text-text-primary transition-colors rounded-md hover:bg-bg-secondary"
                aria-label="전날"
            >
                <ChevronLeft size={20} />
            </button>
            <button
                onClick={() => handleDateChange('today')}
                className="flex items-center gap-2 px-3 py-1 rounded-md transition-colors hover:bg-bg-secondary"
            >
                <span className={`text-sm font-medium ${isToday ? 'text-text-primary' : 'text-accent'}`}>
                    {format(selectedDate, 'M월 d일 (EEE)', { locale: ko })}
                </span>
                {isToday ? (
                    <span className="text-[10px] bg-accent/15 text-accent px-1.5 py-0.5 rounded-full font-bold">오늘</span>
                ) : (
                    <span className="text-[10px] text-text-tertiary">← 오늘로</span>
                )}
            </button>
            <button
                onClick={() => handleDateChange('next')}
                className="p-1.5 text-text-secondary hover:text-text-primary transition-colors rounded-md hover:bg-bg-secondary"
                aria-label="다음날"
            >
                <ChevronRight size={20} />
            </button>
        </>
    );

    // 저장 상태 글자
    const renderSaveStatus = () => (
        isSaving
            ? <span className="text-xs font-medium text-accent">저장 중...</span>
            : waitingSync ? <span className="text-xs text-amber-400">연결되면 저장</span>
            : lastSaved ? <span className="text-xs text-text-tertiary">저장됨</span> : null
    );

    // 루틴 설정 화면의 반복 일정 버튼과 표시
    const renderTemplateBadges = () => (
        <>
            <button
                onClick={() => setShowRepeatModal(true)}
                className="flex items-center gap-1 px-3 py-1 bg-bg-secondary text-text-secondary hover:text-accent text-xs font-medium rounded-full border border-bg-tertiary transition-colors"
                title="요일·주기가 정해진 일 (매주 수요일, 격주 월요일 등)"
            >
                <CalendarClock size={12} />
                반복 일정
                {repeats.length > 0 && <span className="tabular-nums">{repeats.filter(r => r.active).length}</span>}
            </button>
            <div className="px-3 py-1 bg-accent/10 text-accent text-xs font-bold rounded-full border border-accent/20">
                매일 반복되는 루틴
            </div>
        </>
    );

    return (
        // 좁은 화면은 위쪽 헤더·아래쪽 탭(각 80px)을, 넓은 화면은 본문 위아래 여백(각 24px)만 뺀다
        <div className="flex flex-col relative h-[calc(100vh-160px)] lg:h-[calc(100vh-48px)]">
            {/* 상단 도구 막대.
                좁은 화면: 예전처럼 모드 탭 한 줄 + 날짜 한 줄, 저장 표시·편집 버튼은 본문 위에 떠 있다.
                넓은 화면: 모드 탭(작게) · 날짜 · 저장 표시·편집 버튼을 한 줄에 모은다 */}
            <div className="flex-shrink-0 bg-bg-primary/95 backdrop-blur border-b border-bg-tertiary z-20 px-4">
                <div className="app-wide flex items-center gap-2 py-2 lg:gap-6">
                    <div className="flex-1 flex gap-2 lg:flex-none lg:gap-0.5 lg:p-1 lg:bg-bg-secondary lg:rounded-lg">
                        {modeTabs.map(({ mode, label }) => (
                            <button
                                key={mode}
                                onClick={() => setViewMode(mode)}
                                // 좁은 화면에서 '편집 모드'·'루틴 설정'이 두 줄로 꺾이지 않게 좌우 여백을 줄인다
                                className={`flex-1 py-2 px-2 text-sm font-medium rounded-md whitespace-nowrap transition-colors lg:flex-none lg:py-1.5 lg:px-3 ${viewMode === mode
                                    ? 'bg-accent text-white'
                                    : 'bg-bg-secondary text-text-secondary hover:bg-bg-tertiary lg:bg-transparent'
                                    }`}
                            >
                                {label}
                            </button>
                        ))}
                    </div>

                    {showDateNav && (
                        <div className="hidden lg:flex flex-1 items-center justify-center gap-1">
                            {renderDateNav()}
                        </div>
                    )}

                    <div className="hidden lg:flex items-center gap-2 ml-auto shrink-0">
                        {(viewMode === 'edit' || viewMode === 'template') && renderSaveStatus()}
                        {viewMode === 'template' && renderTemplateBadges()}
                        {viewMode === 'edit' && todos.length > 0 && (
                            <button
                                onClick={() => setShowProof(true)}
                                className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md text-text-secondary hover:text-accent hover:bg-bg-secondary transition-colors"
                                title="이 투두와 전날 영수증을 한 장으로 복사·공유"
                            >
                                <span className="flex"><Camera size={14} /></span>
                                <span>인증</span>
                            </button>
                        )}
                        {viewMode === 'edit' && (
                            <button
                                onClick={() => setIsEditing(!isEditing)}
                                className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors ${isEditing
                                    ? 'bg-accent text-white hover:bg-accent/90'
                                    : 'text-text-secondary hover:text-accent hover:bg-bg-secondary'
                                    }`}
                                title={isEditing ? '편집 마치기' : '글로 편집'}
                            >
                                {/* 아이콘·글자를 각자 감싼다 ('예상 숨기기' 버튼과 같은 이유) */}
                                <span className="flex">{isEditing ? <Check size={14} /> : <Edit3 size={14} />}</span>
                                <span key={isEditing ? 'done' : 'edit'}>{isEditing ? '완료' : '글로 편집'}</span>
                            </button>
                        )}
                    </div>
                </div>
            </div>

            {/* 날짜 이동 — 좁은 화면 전용 (넓은 화면은 위 도구 막대 가운데) */}
            {showDateNav && (
                <div className="lg:hidden flex-shrink-0 bg-bg-primary border-b border-bg-tertiary px-4 py-2 z-10">
                    <div className="app-wide flex items-center justify-between">
                        {renderDateNav()}
                    </div>
                </div>
            )}

            {viewMode === 'history' ? (
                /* History Mode */
                <div className="flex-1 overflow-y-auto px-4 pb-8">
                    {/* 넓은 화면에서는 날짜 카드를 두 줄로 놓는다 */}
                    <div className="app-wide pt-4 lg:grid lg:grid-cols-2 lg:gap-x-10 lg:items-start">
                        {Object.entries(groupedTodos).map(([date, todo]) => {
                            const historyItems = parseTodos(todo.content);
                            const historySummary = calculateWeightedSummary(historyItems);
                            const historyBonus = getTodoBonus(historyItems);
                            const historyHasDuration = historyItems.some(t => t.duration);
                            const historyTimeLabel = historyHasDuration
                                ? `${formatDuration(Math.round(historySummary.completedWeight))} / ${formatDuration(Math.round(historySummary.totalWeight))}`
                                : `${historyItems.filter(t => t.checked).length}/${historyItems.length}`;
                            return (
                            <div key={date} data-todo-date={date} className="mb-8">
                                <div
                                    className="sticky top-0 bg-bg-primary/95 backdrop-blur py-3 border-b border-bg-tertiary mb-4"
                                    style={{ zIndex: 10 }}
                                >
                                    <div className="flex items-center justify-between gap-2">
                                        <h2 className="text-text-secondary text-sm font-bold">
                                            {getDateLabel(date)}
                                        </h2>
                                        <div className="flex items-center gap-2 shrink-0">
                                            {historyItems.length > 0 && (
                                                <span className="text-xs text-text-tertiary">
                                                    {historySummary.percentage}% ({historyTimeLabel})
                                                    {historyBonus.count > 0 && (
                                                        <span className="text-amber-400/80"> +{historyBonus.count}</span>
                                                    )}
                                                </span>
                                            )}
                                            <button
                                                onClick={() => openDateInEditor(date)}
                                                className="flex items-center gap-1 text-[11px] text-text-tertiary hover:text-accent px-2 py-1 rounded-md hover:bg-bg-secondary transition-colors"
                                                title="이 날짜를 편집 모드에서 열기 (순서 변경·하위 항목까지)"
                                            >
                                                <Edit3 size={12} />
                                                편집
                                            </button>
                                        </div>
                                    </div>
                                    {historyItems.length > 0 && (
                                        <div className="h-1 bg-bg-tertiary rounded-full overflow-hidden mt-2">
                                            <div
                                                className={`h-full ${getProgressColor(historySummary.percentage)} rounded-full`}
                                                style={{ width: `${historySummary.percentage}%` }}
                                            />
                                        </div>
                                    )}
                                </div>
                                <div className="space-y-1">
                                    {historyItems.map(item => item.deferred ? (
                                        // 다른 날로 미룬 항목 (지우려면 '편집'으로 열어서)
                                        <div
                                            key={item.lineIndex}
                                            className="flex items-start gap-2 py-1 text-text-tertiary"
                                            style={{ paddingLeft: `${item.indent * 24}px` }}
                                        >
                                            <span className="mt-1 w-4 h-4 shrink-0 flex items-center justify-center" title="다른 날로 미룬 항목">
                                                <Forward size={14} />
                                            </span>
                                            <span className="flex-1 leading-relaxed">
                                                {renderText(item.text)}
                                                {item.deferredTo && (
                                                    <span className="ml-1.5 inline-flex align-middle text-[11px] tabular-nums">
                                                        → {deferredLabel(item.deferredTo)}
                                                    </span>
                                                )}
                                            </span>
                                        </div>
                                    ) : (
                                        <div
                                            key={item.lineIndex}
                                            className="group flex items-start gap-2 py-1"
                                            style={{ paddingLeft: `${item.indent * 24}px` }}
                                        >
                                            <input
                                                type="checkbox"
                                                checked={item.checked}
                                                onChange={() => toggleHistoryCheckbox(date, item.lineIndex)}
                                                className="mt-1 w-4 h-4 rounded border-text-secondary focus:ring-accent focus:ring-2 cursor-pointer"
                                            />
                                            {historyEditKey?.dateStr === date && historyEditKey?.lineIndex === item.lineIndex ? (
                                                <input
                                                    ref={historyEditRef}
                                                    type="text"
                                                    value={historyEditText}
                                                    onChange={e => setHistoryEditText(e.target.value)}
                                                    onKeyDown={e => {
                                                        if (e.key === 'Enter') commitHistoryEdit();
                                                        if (e.key === 'Escape') setHistoryEditKey(null);
                                                    }}
                                                    onBlur={() => commitHistoryEdit()}
                                                    className="flex-1 bg-bg-primary text-text-primary text-sm px-2 py-0.5 rounded border border-accent outline-none"
                                                />
                                            ) : (
                                                <>
                                                    <span
                                                        className={`flex-1 leading-relaxed cursor-text ${item.checked ? 'line-through text-text-secondary' : 'text-text-primary'}`}
                                                        onClick={() => startHistoryEdit(date, item.lineIndex)}
                                                    >
                                                        {item.isExtra && (
                                                            <span className="mr-1.5 inline-flex items-center px-1 py-px text-[9px] font-medium rounded bg-amber-400/15 text-amber-400 align-middle">
                                                                추가
                                                            </span>
                                                        )}
                                                        {renderText(item.text)}
                                                    </span>
                                                    <div className="flex items-center gap-0.5 shrink-0">
                                                        {historyDeletingKey?.dateStr === date && historyDeletingKey?.lineIndex === item.lineIndex ? (
                                                            <>
                                                                <button
                                                                    onClick={() => setHistoryDeletingKey(null)}
                                                                    className="text-xs text-text-secondary hover:text-text-primary px-2 py-1 rounded"
                                                                >
                                                                    취소
                                                                </button>
                                                                <button
                                                                    onClick={() => deleteHistoryLine(date, item.lineIndex)}
                                                                    className="text-xs text-red-400 hover:text-red-300 px-2 py-1 rounded"
                                                                >
                                                                    삭제
                                                                </button>
                                                            </>
                                                        ) : (
                                                            <button
                                                                onClick={() => setHistoryDeletingKey({ dateStr: date, lineIndex: item.lineIndex })}
                                                                className="text-text-tertiary hover:text-red-400 p-1.5 opacity-70 md:opacity-0 md:group-hover:opacity-100 transition-opacity"
                                                                title="삭제"
                                                                aria-label="삭제"
                                                            >
                                                                <Trash2 size={16} />
                                                            </button>
                                                        )}
                                                    </div>
                                                </>
                                            )}
                                        </div>
                                    ))}
                                </div>

                                {/* 지난 날짜에 빠뜨린 항목 추가 */}
                                {historyAddDate === date ? (
                                    <div className="flex items-center gap-1 py-1 mt-1">
                                        <Plus size={14} className="text-accent shrink-0" />
                                        <input
                                            ref={historyAddRef}
                                            type="text"
                                            value={historyAddText}
                                            onChange={e => setHistoryAddText(e.target.value)}
                                            onKeyDown={e => {
                                                if (e.key === 'Enter') handleHistoryAdd(date);
                                                if (e.key === 'Escape') setHistoryAddDate(null);
                                            }}
                                            onBlur={() => {
                                                if (!historyAddText.trim()) setHistoryAddDate(null);
                                            }}
                                            enterKeyHint="done"
                                            placeholder="이 날짜에 추가 (연속 입력 가능)"
                                            className="flex-1 min-w-0 bg-transparent text-text-primary text-base outline-none placeholder:text-text-tertiary"
                                        />
                                        <button
                                            onMouseDown={e => e.preventDefault()}
                                            onClick={() => handleHistoryAdd(date)}
                                            className="text-accent hover:text-accent/80 p-2 shrink-0"
                                            title="추가"
                                            aria-label="추가"
                                        >
                                            <Plus size={18} />
                                        </button>
                                        <button
                                            onMouseDown={e => e.preventDefault()}
                                            onClick={() => setHistoryAddDate(null)}
                                            className="text-text-tertiary hover:text-text-primary p-2 shrink-0"
                                            title="닫기"
                                            aria-label="닫기"
                                        >
                                            <X size={18} />
                                        </button>
                                    </div>
                                ) : (
                                    <button
                                        onClick={() => {
                                            setHistoryAddDate(date);
                                            setHistoryAddText('');
                                            setTimeout(() => historyAddRef.current?.focus(), 50);
                                        }}
                                        className="flex items-center gap-1 mt-1 text-xs text-text-tertiary hover:text-accent px-1 py-1.5 transition-colors"
                                    >
                                        <Plus size={14} />
                                        항목 추가
                                    </button>
                                )}
                            </div>
                        );})}
                        {historyTodos.length === 0 && (
                            <div className="text-center text-text-secondary mt-20 lg:col-span-2">
                                <p>최근 30일간 작성된 투두가 없습니다.</p>
                            </div>
                        )}
                    </div>
                </div>
            ) : viewMode === 'matrix' ? (
                /* Matrix Mode */
                <div className="flex-1 flex flex-col p-4 overflow-y-auto app-wide" style={{ WebkitOverflowScrolling: 'touch' }}>
                    <DndContext
                        sensors={sensors}
                        collisionDetection={closestCenter}
                        onDragStart={onDragStart}
                        onDragEnd={onDragEnd}
                        onDragCancel={() => { releaseDrag(); setActiveId(null); }}
                    >
                        <div className="flex-1 grid grid-cols-2 grid-rows-2 gap-3 mb-4">
                            <Quadrant
                                id="q1"
                                title={quadrantConfig.q1.title}
                                label={quadrantConfig.q1.label}
                                color={quadrantConfig.q1.color}
                                items={todos.filter(t => !t.deferred && t.quadrant === 'q1')}
                            />
                            <Quadrant
                                id="q2"
                                title={quadrantConfig.q2.title}
                                label={quadrantConfig.q2.label}
                                color={quadrantConfig.q2.color}
                                items={todos.filter(t => !t.deferred && t.quadrant === 'q2')}
                            />
                            <Quadrant
                                id="q3"
                                title={quadrantConfig.q3.title}
                                label={quadrantConfig.q3.label}
                                color={quadrantConfig.q3.color}
                                items={todos.filter(t => !t.deferred && t.quadrant === 'q3')}
                            />
                            <Quadrant
                                id="q4"
                                title={quadrantConfig.q4.title}
                                label={quadrantConfig.q4.label}
                                color={quadrantConfig.q4.color}
                                items={todos.filter(t => !t.deferred && t.quadrant === 'q4')}
                            />
                        </div>

                        {/* Inbox / Unassigned */}
                        <div className="h-1/4">
                            <DroppableInbox items={todos.filter(t => !t.deferred && t.quadrant === 'inbox')} />
                        </div>

                        <DragOverlay adjustScale={true}>
                            {activeId && todos.find(t => t.lineIndex.toString() === activeId) ? (
                                <MatrixItemUI
                                    item={todos.find(t => t.lineIndex.toString() === activeId)!}
                                    isOverlay
                                />
                            ) : null}
                        </DragOverlay>
                    </DndContext>

                    <div className="mt-4 text-[10px] text-text-tertiary text-center">
                        할 일을 드래그하여 우선순위를 분류하세요. 자동으로 저장됩니다.
                    </div>
                </div>
            ) : (
                /* Edit Mode & Template Mode */
                <div className="w-full app-wide relative flex flex-col flex-1 overflow-hidden">
                    {/* 저장 표시·편집 버튼·루틴 표시: 좁은 화면에서만 본문 위에 띄운다 (넓은 화면은 위 도구 막대) */}
                    <div className={`lg:hidden absolute top-4 ${viewMode === 'edit' && todos.length > 0 ? 'right-28' : 'right-16'} z-30 flex items-center gap-2 pointer-events-none`}>
                        {renderSaveStatus()}
                    </div>

                    {viewMode === 'edit' && todos.length > 0 && (
                        <button
                            onClick={() => setShowProof(true)}
                            className="lg:hidden absolute top-4 right-16 z-30 p-2 bg-bg-secondary rounded-full text-text-secondary hover:text-accent transition-colors"
                            title="이 투두와 전날 영수증을 한 장으로 공유"
                            aria-label="인증 이미지"
                        >
                            <Camera size={20} />
                        </button>
                    )}

                    {viewMode === 'edit' && (
                        <button
                            onClick={() => setIsEditing(!isEditing)}
                            className="lg:hidden absolute top-4 right-4 z-30 p-2 bg-bg-secondary rounded-full text-text-secondary hover:text-accent transition-colors"
                            title={isEditing ? "완료" : "편집"}
                        >
                            {isEditing ? <Check size={20} /> : <Edit3 size={20} />}
                        </button>
                    )}

                    {viewMode === 'template' && (
                        <div className="lg:hidden absolute top-4 right-4 z-30 flex items-center gap-2">
                            {renderTemplateBadges()}
                        </div>
                    )}

                    {isEditing || viewMode === 'template' ? (
                        <>
                            {/* Editor */}
                            <textarea
                                ref={textareaRef}
                                value={content}
                                onChange={handleChange}
                                onKeyDown={handleKeyDown}
                                placeholder={viewMode === 'template' ? "매일 반복할 루틴을 입력하세요..." : placeholder}
                                className="flex-1 w-full bg-transparent text-text-primary p-4 pt-16 lg:pt-5 pb-8 resize-none focus:outline-none font-mono text-sm leading-relaxed overflow-y-auto"
                                spellCheck={false}
                            />

                            {/* 리마인드 블록 지우기 확인 — 실수로 한 번에 날리지 않도록 두 단계 */}
                            {confirmClearIntro && introLineCount > 0 && (
                                <div className="fixed bottom-[52px] left-0 lg:left-[var(--rail-w)] right-0 z-20 app-container px-2">
                                    <div className="flex items-center gap-2 bg-bg-tertiary border border-bg-primary rounded-lg px-3 py-2 shadow-lg">
                                        <span className="flex-1 text-xs text-text-secondary">
                                            위쪽 리마인드 {introLineCount}줄을 지울까요?
                                        </span>
                                        <button
                                            onClick={() => setConfirmClearIntro(false)}
                                            className="text-xs text-text-tertiary hover:text-text-primary px-2 py-1"
                                        >
                                            취소
                                        </button>
                                        <button
                                            onClick={clearTodoIntro}
                                            className="text-xs text-white bg-red-500/80 hover:bg-red-500 px-2.5 py-1 rounded"
                                        >
                                            지우기
                                        </button>
                                    </div>
                                </div>
                            )}

                            {/* Mobile Toolbar */}
                            <div className="fixed bottom-0 left-0 lg:left-[var(--rail-w)] right-0 bg-bg-secondary border-t border-bg-tertiary p-2 flex items-center justify-around z-20 app-container">
                                <button onClick={() => insertText('- [ ] ')} className="p-2 text-text-secondary hover:text-accent" title="Checklist">
                                    <Square size={20} />
                                </button>
                                <button onClick={() => insertText('- [x] ')} className="p-2 text-text-secondary hover:text-accent" title="Completed">
                                    <CheckSquare size={20} />
                                </button>
                                <button onClick={() => insertText('==', -2)} className="p-2 text-text-secondary hover:text-accent" title="Highlight">
                                    <Highlighter size={20} />
                                </button>
                                <button onClick={() => insertText('**', -2)} className="p-2 text-text-secondary hover:text-accent" title="Bold">
                                    <Bold size={20} />
                                </button>
                                <button onClick={() => handleIndent('out')} className="p-2 text-text-secondary hover:text-accent" title="Outdent">
                                    <ArrowLeft size={20} />
                                </button>
                                <button onClick={() => handleIndent('in')} className="p-2 text-text-secondary hover:text-accent" title="Indent">
                                    <ArrowRight size={20} />
                                </button>
                                {/* 지울 리마인드 블록이 있을 때만 나타난다 */}
                                {introLineCount > 0 && (
                                    <button
                                        onClick={() => setConfirmClearIntro(v => !v)}
                                        className={`p-2 transition-colors ${confirmClearIntro ? 'text-red-400' : 'text-text-secondary hover:text-red-400'}`}
                                        title={`위쪽 리마인드 ${introLineCount}줄 지우기`}
                                        aria-label="위쪽 리마인드 지우기"
                                    >
                                        <Eraser size={20} />
                                    </button>
                                )}
                            </div>
                        </>
                    ) : (
                        <>
                            {/* Reading Mode (Only for Edit Mode) */}
                            {/* 위쪽 여백(pt-16)은 좁은 화면에서 떠 있는 저장 표시·편집 버튼 자리. 넓은 화면은 도구 막대로 옮겨 줄인다 */}
                            <div className="flex-1 overflow-y-auto p-4 pt-16 lg:pt-5 pb-20 w-full">
                                {/* 자동으로 들어온 항목 안내 — 목록이 갑자기 늘어난 이유가 보이게 */}
                                {autoAdded && (
                                    <div className="mb-3 flex items-center gap-2 px-3 py-2 bg-accent/10 border border-accent/20 rounded-lg">
                                        <CalendarClock size={13} className="text-accent shrink-0" />
                                        <span className="flex-1 text-[11px] text-text-secondary">{autoAdded}</span>
                                        <button
                                            onClick={() => setAutoAdded(null)}
                                            className="text-text-tertiary hover:text-text-primary p-0.5"
                                            aria-label="닫기"
                                        >
                                            <X size={12} />
                                        </button>
                                    </div>
                                )}
                                {/* 넓은 화면: 목록은 왼쪽, 진행률·시간 카드는 오른쪽에 붙여 스크롤해도 보이게 한다.
                                    좁은 화면에서는 예전처럼 카드가 목록 위에 온다 (DOM 순서 그대로) */}
                                <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_22rem] xl:grid-cols-[minmax(0,1fr)_24rem] lg:gap-8 lg:items-start">
                                {/* sticky 기준선이 스크롤 영역의 위쪽 여백 안쪽이라 top-0이어야 목록 첫 줄과 맞는다 */}
                                <aside className="lg:order-2 lg:sticky lg:top-0">
                                {/* Progress Bar (today only) */}
                                {isToday && todos.length > 0 && (() => {
                                    const completed = todos.filter(t => t.checked).length;
                                    const total = todos.length;
                                    const summary = calculateWeightedSummary(todos);
                                    const percentage = summary.percentage;
                                    const bonus = getTodoBonus(todos);

                                    // Stats - using memoized values
                                    const realLevel = getRealLevel(totalCompleted);

                                    // Time-based stats (tree-based, only when duration tasks exist)
                                    const hasDurationTasks = todos.some(t => t.duration);
                                    const doneLabel = hasDurationTasks
                                        ? formatDuration(Math.round(summary.completedWeight))
                                        : `${completed}`;
                                    const planLabel = hasDurationTasks
                                        ? formatDuration(Math.round(summary.totalWeight))
                                        : `${total}`;
                                    // 계획보다 더 한 날은 완료 쪽을 눈에 띄게 둔다
                                    const overPlan = summary.completedWeight > summary.totalWeight;

                                    const thisWeekAvg = weeklyStats.thisWeek.avgPercentage;
                                    const lastWeekAvg = weeklyStats.lastWeek.avgPercentage;
                                    const targetTitle = weeklyTarget && weeklyTarget.days > 0
                                        ? `최근 ${TARGET_LOOKBACK_WEEKS}주 기록 ${weeklyTarget.days}일의 평균 ${weeklyTarget.baseline}% (가까운 주일수록 크게 반영) + ${TARGET_STEP}`
                                        : '아직 기록이 없어 기본 목표를 쓴다';

                                    // 오늘 스트릭 기준 충족 여부 (색·문구 대신 불꽃 밝기로만 표현)
                                    const streakSafe = percentage >= STREAK_THRESHOLD;

                                    // 초과분을 기준 분모에 견준 비율 (막대 위에 덧그릴 길이).
                                    // 기준 항목을 도로 체크 해제해 100% 아래로 내려간 날에는 덧칠하지 않는다.
                                    const bonusRatio = summary.totalWeight > 0 && percentage >= 100
                                        ? Math.min(100, Math.round((bonus.minutes / summary.totalWeight) * 100))
                                        : 0;

                                    return (
                                        <div className="mb-6 px-4 py-3.5 bg-bg-secondary rounded-xl">
                                            {/* 연속 달성 */}
                                            <div className="flex items-baseline justify-between mb-4">
                                                <div className="flex items-baseline gap-1.5">
                                                    <span className={`text-sm leading-none ${streakSafe ? '' : 'opacity-25 grayscale'}`}>🔥</span>
                                                    <span className="text-lg font-semibold text-text-primary tabular-nums leading-none">
                                                        {streak.current}
                                                    </span>
                                                    {/* 기준을 함께 적어 둔다. 안 보이면 왜 끊겼는지 알 수 없다 */}
                                                    <span
                                                        className="text-xs text-text-tertiary"
                                                        title={`하루 ${STREAK_THRESHOLD}% 이상 달성한 날이 이어진 일수. ${STREAK_REPAIR_RATE}%를 채우면 메꾸기를 하나 벌어 미달한 날 하루를 덮는다 (최대 ${MAX_STREAK_REPAIRS}개).`}
                                                    >
                                                        일 연속 <span className="text-[10px]">({STREAK_THRESHOLD}%+)</span>
                                                    </span>
                                                    {/* 메꾸기 보유분 — 오늘 100%를 채울 동기가 된다 */}
                                                    {streak.repairsAvailable > 0 && (
                                                        <span
                                                            className="text-[10px] text-emerald-400 tabular-nums"
                                                            title={`${STREAK_REPAIR_RATE}% 달성으로 번 메꾸기. 미달한 날을 덮는 데 쓰인다.`}
                                                        >
                                                            🛟{streak.repairsAvailable}
                                                        </span>
                                                    )}
                                                </div>
                                                <span className="text-[11px] text-text-tertiary tabular-nums">
                                                    {/* 메꿔서 이어지는 중이면 그 사실을 숨기지 않는다 */}
                                                    {streak.repairedDates.length > 0 && (
                                                        <span className="text-emerald-400/80 mr-2">
                                                            {streak.repairedDates.length}일 메꿈
                                                        </span>
                                                    )}
                                                    {streak.longest > 0 && `최장 ${streak.longest}일`}
                                                </span>
                                            </div>

                                            {/* 오늘 */}
                                            <div className="mb-3.5">
                                                <div className="flex items-baseline justify-between mb-1.5">
                                                    <span className="text-xs text-text-secondary">오늘</span>
                                                    <span className="text-xs text-text-secondary tabular-nums">
                                                        {percentage}%
                                                        {/* 다 끝낸 뒤 더 해낸 몫 (달성률에는 안 들어가고 따로 쌓인다) */}
                                                        {bonus.count > 0 && (
                                                            <span
                                                                className="text-amber-400"
                                                                title={`다 끝낸 뒤 더 해낸 ${bonus.count}개 · ${formatDuration(bonus.minutes)}. 달성률은 100%에서 멈추고 이 몫은 따로 쌓인다.`}
                                                            >
                                                                {' '}+{bonus.count}
                                                            </span>
                                                        )}
                                                        <span className="text-text-tertiary">
                                                            {' · '}
                                                            <span className={overPlan ? 'text-amber-400' : ''}>{doneLabel}</span>
                                                            {' / '}{planLabel}
                                                        </span>
                                                        {bonus.minutes > 0 && (
                                                            <span className="text-amber-400/70"> +{formatDuration(bonus.minutes)}</span>
                                                        )}
                                                        {deferredCount > 0 && (
                                                            <span
                                                                className="text-text-tertiary"
                                                                title="다른 날로 미룬 항목. 이 날 계획에는 남아 달성률에 그대로 들어가요. 흔적을 지우면 계획에서도 빠져요."
                                                            >
                                                                {' · '}미룸 {deferredCount}
                                                            </span>
                                                        )}
                                                    </span>
                                                </div>
                                                <div className="relative h-1 bg-bg-tertiary rounded-full overflow-hidden">
                                                    <div
                                                        className="absolute inset-y-0 left-0 bg-accent rounded-full transition-all duration-500 ease-out"
                                                        style={{ width: `${percentage}%` }}
                                                    />
                                                    {/* 초과분은 꽉 찬 막대의 끝에서부터 금색으로 물든다 */}
                                                    {bonusRatio > 0 && (
                                                        <div
                                                            className="absolute inset-y-0 right-0 bg-amber-400 rounded-full transition-all duration-500 ease-out"
                                                            style={{ width: `${bonusRatio}%` }}
                                                        />
                                                    )}
                                                    {/* 연속 유지선 */}
                                                    <div
                                                        className="absolute inset-y-0 w-px bg-text-tertiary"
                                                        style={{ left: `${STREAK_THRESHOLD}%` }}
                                                        title={`${STREAK_THRESHOLD}% 넘기면 연속 유지`}
                                                    />
                                                </div>
                                            </div>

                                            {/* 이번 주 */}
                                            <div className="mb-3.5">
                                                <div className="flex items-baseline justify-between mb-1.5">
                                                    <span className="text-xs text-text-secondary">이번 주</span>
                                                    <span className="text-xs text-text-secondary tabular-nums">
                                                        {thisWeekAvg}%
                                                        <span className="text-text-tertiary"> · 지난주 {lastWeekAvg}%</span>
                                                        {weeklyTarget && (
                                                            <span className="text-text-tertiary" title={targetTitle}>
                                                                {' · '}목표 {weeklyTarget.target}%
                                                            </span>
                                                        )}
                                                        {weeklyStats.thisWeek.bonusCount > 0 && (
                                                            <span
                                                                className="text-amber-400/80"
                                                                title={`이번 주에 계획을 다 끝낸 뒤 더 해낸 몫 (${formatDuration(weeklyStats.thisWeek.bonusMinutes)})`}
                                                            >
                                                                {' '}· 초과 {weeklyStats.thisWeek.bonusCount}개
                                                            </span>
                                                        )}
                                                    </span>
                                                </div>
                                                <div className="relative h-1 bg-bg-tertiary rounded-full">
                                                    <div
                                                        className="absolute inset-y-0 left-0 bg-accent/50 rounded-full transition-all duration-500 ease-out"
                                                        style={{ width: `${Math.min(100, thisWeekAvg)}%` }}
                                                    />
                                                    {weeklyTarget && (
                                                        <div
                                                            className="absolute inset-y-0 w-px bg-text-tertiary"
                                                            style={{ left: `${Math.min(100, weeklyTarget.target)}%` }}
                                                            title={`이번 주 목표 ${weeklyTarget.target}% · ${targetTitle}`}
                                                        />
                                                    )}
                                                </div>
                                            </div>

                                            {/* 누적 */}
                                            <div className="text-[10px] text-text-tertiary tabular-nums">
                                                누적 {totalCompleted.toLocaleString()} · Lv.{realLevel.level} · 다음 {realLevel.nextLevelAt.toLocaleString()}
                                            </div>
                                        </div>
                                    );
                                })()}

                                {/* 오늘 시간: 취침까지 남은 시간 vs 남은 할 일 */}
                                {isToday && todos.length > 0 && (
                                    <TimeBudgetCard
                                        typical={typicalDay}
                                        load={todayLoad}
                                        nowMin={nowMin}
                                        togglUpdatedAt={togglUpdatedAt}
                                        plannedBedtime={plannedBedtime}
                                        onBedtimeChange={handleBedtimeChange}
                                        overReasons={overReasons}
                                        underReasons={underReasons}
                                        dayPlan={dayPlan}
                                    />
                                )}
                                </aside>

                                <section className="lg:order-1 min-w-0">
                                {/* 목록 도구: 예상 시간 숨기기 · 소요시간 정렬 */}
                                {todos.length > 0 && (todos.some(t => t.duration) || estimates.size > 0 || finishAt.size > 0) && (
                                    <div className="flex justify-end gap-1 mb-2">
                                        {(estimates.size > 0 || finishAt.size > 0) && (
                                            <button
                                                onClick={toggleEstimates}
                                                className="flex items-center gap-1 px-2 py-1 text-xs rounded-md transition-colors text-text-tertiary hover:text-text-secondary hover:bg-bg-secondary"
                                                title={showEstimates ? '항목 옆의 예상 시간·끝나는 시각 숨기기' : '항목 옆에 예상 시간·끝나는 시각 보이기'}
                                                aria-pressed={!showEstimates}
                                            >
                                                {/* 아이콘과 글자를 각자 감싼다. 번역 기능이 글자를 바꿔 끼운 상태에서
                                                    아이콘만 갈아 끼우면 React가 글자 자리를 못 찾아 화면 전체가 멈췄다 */}
                                                <span className="flex">{showEstimates ? <EyeOff size={12} /> : <Eye size={12} />}</span>
                                                <span key={showEstimates ? 'hide' : 'show'}>{showEstimates ? '예상 숨기기' : '예상 보기'}</span>
                                            </button>
                                        )}
                                        {todos.some(t => t.duration) && (
                                        <button
                                            onClick={toggleSort}
                                            className={`flex items-center gap-1 px-2 py-1 text-xs rounded-md transition-colors ${sortByDuration !== 'none' ? 'bg-accent/15 text-accent' : 'text-text-tertiary hover:text-text-secondary hover:bg-bg-secondary'}`}
                                            title="소요시간 정렬"
                                        >
                                            {sortByDuration === 'desc' ? <ArrowDown size={12} /> : sortByDuration === 'asc' ? <ArrowUp size={12} /> : <ArrowUpDown size={12} />}
                                            <Clock size={12} />
                                            {sortByDuration === 'desc' ? '큰 순' : sortByDuration === 'asc' ? '작은 순' : '정렬'}
                                        </button>
                                        )}
                                    </div>
                                )}

                                {todos.length === 0 ? (
                                    <p className="text-text-secondary text-sm">할 일이 없습니다.</p>
                                ) : (
                                    <DndContext
                                        sensors={sensors}
                                        collisionDetection={closestCenter}
                                        onDragStart={() => { draggingRef.current = true; }}
                                        onDragEnd={onReadingDragEnd}
                                        onDragCancel={releaseDrag}
                                    >
                                        <SortableContext
                                            items={sortedGroups.map(g => g[0].lineIndex.toString())}
                                            strategy={verticalListSortingStrategy}
                                        >
                                            <div className="space-y-1">
                                                {sortedGroups.map(group => (
                                                    <SortableTodoGroup
                                                        key={group[0].lineIndex}
                                                        group={group}
                                                        toggleCheckbox={toggleCheckbox}
                                                        inlineEditIndex={inlineEditIndex}
                                                        inlineEditRef={inlineEditRef}
                                                        inlineEditText={inlineEditText}
                                                        setInlineEditText={setInlineEditText}
                                                        commitInlineEdit={commitInlineEdit}
                                                        setInlineEditIndex={setInlineEditIndex}
                                                        startInlineEdit={startInlineEdit}
                                                        deletingLineIndex={deletingLineIndex}
                                                        setDeletingLineIndex={setDeletingLineIndex}
                                                        deleteLineByIndex={deleteLineByIndex}
                                                        subAddingIndex={subAddingIndex}
                                                        setSubAddingIndex={setSubAddingIndex}
                                                        subAddText={subAddText}
                                                        setSubAddText={setSubAddText}
                                                        subAddInputRef={subAddInputRef}
                                                        handleSubAdd={handleSubAdd}
                                                        collapsedKeys={collapsedKeys}
                                                        onToggleCollapse={toggleCollapse}
                                                        estimates={showEstimates ? estimates : NO_ESTIMATES}
                                                        finishAt={showEstimates ? finishAt : NO_FINISH_TIMES}
                                                        bedMin={bedMin}
                                                        moveIndex={moveIndex}
                                                        setMoveIndex={setMoveIndex}
                                                        moveTargets={moveTargets}
                                                        onMove={moveItemTo}
                                                        deferCounts={deferCounts}
                                                    />
                                                ))}
                                            </div>
                                        </SortableContext>
                                    </DndContext>
                                )}

                                {/* Quick Add Input */}
                                <div className="flex items-center gap-2 mt-4 pt-3 border-t border-bg-tertiary">
                                    <Plus size={16} className={`shrink-0 ${quickAddExtra ? 'text-amber-400' : 'text-text-tertiary'}`} />
                                    <input
                                        type="text"
                                        value={quickAddText}
                                        onChange={e => setQuickAddText(e.target.value)}
                                        onKeyDown={e => e.key === 'Enter' && handleQuickAdd()}
                                        placeholder={quickAddExtra ? '계획에 없던 일 추가...' : '할 일 추가...'}
                                        className="flex-1 bg-transparent text-text-primary text-sm outline-none placeholder:text-text-tertiary"
                                    />
                                    {/* 계획 외로 더 한 일은 처음부터 따로 넣는다 */}
                                    <button
                                        onClick={() => setQuickAddExtra(v => !v)}
                                        className={`shrink-0 px-2 py-1 text-[11px] rounded-md transition-colors ${quickAddExtra
                                            ? 'bg-amber-400/15 text-amber-400'
                                            : 'text-text-tertiary hover:text-text-secondary hover:bg-bg-secondary'
                                            }`}
                                        title="계획에 없던 일로 넣기 — 달성률 분모에서 빠지고 초과분으로 쌓인다"
                                        aria-pressed={quickAddExtra}
                                    >
                                        추가 항목
                                    </button>
                                </div>

                                {/* 대기 목록 — 언제 할지 정하기 전에 적어 두는 자리 */}
                                <div className="mt-3 pt-3 border-t border-bg-tertiary">
                                    <button
                                        onClick={() => {
                                            const next = !backlogOpen;
                                            setBacklogOpen(next);
                                            localStorage.setItem('todoBacklogOpen', next ? '1' : '0');
                                        }}
                                        className="flex items-center gap-1.5 text-xs text-text-tertiary hover:text-text-secondary transition-colors"
                                        aria-expanded={backlogOpen}
                                    >
                                        {backlogOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                                        대기 목록
                                        {backlog.length > 0 && (
                                            <span className="tabular-nums text-text-secondary">{backlog.length}</span>
                                        )}
                                        {/* 접어 둔 채로도 오늘까지 온 게 있는지 보이게 한다 */}
                                        {(() => {
                                            const soon = countDueSoon(backlog, format(getLogicalDate(), 'yyyy-MM-dd'));
                                            return soon > 0 ? (
                                                <span className="text-accent tabular-nums">· 오늘까지 {soon}</span>
                                            ) : null;
                                        })()}
                                    </button>

                                    {backlogOpen && (
                                        <div className="mt-2 space-y-1">
                                            {backlog.length === 0 && (
                                                <p className="text-[11px] text-text-tertiary leading-relaxed py-1">
                                                    언제 할지 아직 모르는 일을 여기에 적어 두고, 날짜가 정해지면 옮기세요.
                                                </p>
                                            )}

                                            {(() => {
                                                const todayStr = format(getLogicalDate(), 'yyyy-MM-dd');
                                                // 정렬된 순서로 보여 주되, 고치고 지우는 건 원래 자리를 가리켜야 한다
                                                return sortBacklog(backlog).map(item => {
                                                    const i = backlog.indexOf(item);
                                                    const left = item.due ? daysUntil(item.due, todayStr) : null;
                                                    const dueColor = left === null ? ''
                                                        : left < 0 ? 'text-red-400'
                                                            : left === 0 ? 'text-accent'
                                                                : 'text-text-tertiary';
                                                    // 예정일이 아직 안 지났으면 그날로, 지났거나 없으면 보고 있는 날짜로.
                                                    // 지난 예정일을 그대로 쓰면 이미 끝난 날짜 문서에 들어간다.
                                                    const target = item.due && left !== null && left >= 0
                                                        ? new Date(`${item.due}T12:00:00`)
                                                        : selectedDate;
                                                    const targetLabel = formatDayLabel(target);
                                                    return (
                                                        <div key={`${item.text}-${i}`}>
                                                            <div className="group flex items-center gap-1 py-1">
                                                                <span className="flex-1 text-sm text-text-secondary leading-relaxed break-words">
                                                                    {renderText(item.text)}
                                                                </span>
                                                                {/* 예정일 배지 — 누르면 고친다 */}
                                                                <button
                                                                    onClick={() => {
                                                                        setBacklogDueIndex(backlogDueIndex === i ? null : i);
                                                                    }}
                                                                    className={`shrink-0 flex items-center gap-1 text-[11px] px-1.5 py-1 rounded transition-colors hover:text-accent ${dueColor || 'text-text-tertiary'}`}
                                                                    title={item.due ? `${item.due} 예정 — 눌러서 바꾸기` : '대략 언제 할지 정하기'}
                                                                >
                                                                    <Calendar size={13} />
                                                                    {item.due && (
                                                                        <span className="tabular-nums">{describeDue(item.due, todayStr)}</span>
                                                                    )}
                                                                </button>
                                                                <button
                                                                    onClick={() => sendBacklogTo(i, target)}
                                                                    className="shrink-0 text-[11px] text-text-tertiary hover:text-accent px-2 py-1 rounded transition-colors"
                                                                    title={`${format(target, 'M월 d일')} 목록으로 옮기기`}
                                                                >
                                                                    {isSameDay(target, getLogicalDate()) ? '오늘로' : `${targetLabel}로`}
                                                                </button>
                                                                <button
                                                                    onClick={() => persistBacklog(removeBacklogItem(backlog, i))}
                                                                    className="shrink-0 text-text-tertiary hover:text-red-400 p-1.5 transition-colors"
                                                                    title="지우기"
                                                                    aria-label="지우기"
                                                                >
                                                                    <X size={14} />
                                                                </button>
                                                            </div>
                                                            {backlogDueIndex === i && (
                                                                <div className="flex items-center gap-2 pb-2 pl-1">
                                                                    <DateField
                                                                        value={item.due ?? ''}
                                                                        onChange={value => {
                                                                            if (value && !/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
                                                                            persistBacklog(setBacklogDue(backlog, i, value || undefined));
                                                                            setBacklogDueIndex(null);
                                                                        }}
                                                                        className="bg-bg-tertiary text-text-primary text-sm rounded-md px-3 py-2 outline-none focus:ring-1 focus:ring-accent cursor-pointer"
                                                                        title="달력에서 고르기"
                                                                    />
                                                                    {item.due && (
                                                                        <button
                                                                            onClick={() => {
                                                                                persistBacklog(setBacklogDue(backlog, i, undefined));
                                                                                setBacklogDueIndex(null);
                                                                            }}
                                                                            className="text-[11px] text-text-tertiary hover:text-red-400 px-2 py-1"
                                                                        >
                                                                            날짜 지우기
                                                                        </button>
                                                                    )}
                                                                    <button
                                                                        onClick={() => setBacklogDueIndex(null)}
                                                                        className="text-[11px] text-text-tertiary hover:text-text-primary px-2 py-1"
                                                                    >
                                                                        닫기
                                                                    </button>
                                                                </div>
                                                            )}
                                                        </div>
                                                    );
                                                });
                                            })()}

                                            <div className="flex items-center gap-2 pt-1">
                                                <Plus size={14} className="text-text-tertiary shrink-0" />
                                                <input
                                                    type="text"
                                                    value={backlogInput}
                                                    onChange={e => setBacklogInput(e.target.value)}
                                                    onKeyDown={e => { if (e.key === 'Enter') handleBacklogAdd(); }}
                                                    enterKeyHint="done"
                                                    placeholder="언젠가 할 일 추가..."
                                                    className="flex-1 min-w-0 bg-transparent text-text-primary text-sm outline-none placeholder:text-text-tertiary"
                                                />
                                                {/* 적으면서 대략의 시기도 같이 정할 수 있게 */}
                                                <DateField
                                                    value={backlogDueInput}
                                                    onChange={setBacklogDueInput}
                                                    className={`shrink-0 text-xs rounded-md px-2 py-1 outline-none cursor-pointer transition-colors ${backlogDueInput
                                                        ? 'bg-bg-tertiary text-text-primary'
                                                        : 'bg-bg-tertiary/50 text-text-tertiary hover:text-text-secondary'
                                                        }`}
                                                    title="대략 언제 할지 달력에서 고르기 (선택)"
                                                />
                                            </div>
                                        </div>
                                    )}
                                </div>
                                </section>
                                </div>
                            </div>
                        </>
                    )}
                </div>
            )}

            {/* 걸린 시간이 예상과 크게 어긋났을 때 이유를 한 번 묻는다 */}

            {/* 실행시간 입력 팝업 */}
            {timePopup && (() => {
                const parsedMinutes = (() => {
                    const n = parseInt(minutesInput, 10);
                    return !isNaN(n) && n > 0 && n <= 1440 ? n : null;
                })();
                const hasTime = parsedMinutes !== null;
                const badTime = minutesInput !== '' && !hasTime;
                // 버튼은 하나다. 무엇이 남는지는 버튼 글자(시간)와 체크박스(일상 기록)만 보면 알 수 있게 한다.
                // 예전의 '건너뛰기'는 일상 기록만 건너뛰는 것처럼 읽혀, 적어 둔 시간까지 버려지곤 했다.
                const close = () => handleTimeConfirm(null, false);
                // 바깥을 누르거나 Esc로 닫는 건 아직 아무것도 적지 않았을 때만. 시간을 적었으면 키보드만 내리고 창은 둔다
                // (저장을 누른 손가락이 키보드가 내려가며 밀린 창 바깥에 닿아도 적은 시간이 사라지지 않게)
                const dismiss = () => {
                    if (minutesInput === '') {
                        close();
                        return;
                    }
                    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
                };
                return (
                    // 좁은 화면에서는 위쪽에 띄운다. 가운데 두면 키보드가 저장 버튼을 가리거나 창을 밀어 올린다
                    <div className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] md:items-center md:pt-0 bg-black/40" onClick={dismiss}>
                        <div
                            className="bg-bg-secondary rounded-xl p-5 shadow-lg w-72 border border-bg-tertiary"
                            onClick={(e) => e.stopPropagation()}
                        >
                            <div className="flex items-center gap-2 mb-4">
                                <Clock className="w-4 h-4 text-accent" />
                                <span className="text-sm font-medium text-text-primary">실행 시간 기록</span>
                            </div>
                            <form onSubmit={(e) => {
                                e.preventDefault();
                                if (badTime) return;
                                handleTimeConfirm(parsedMinutes, recordToAction);
                            }}>
                                <div className="flex items-center gap-2 mb-3">
                                    {/* type="number"는 범위를 벗어나면 브라우저가 제출을 말없이 막는다. 숫자 자판만 띄우고 직접 거른다 */}
                                    <input
                                        type="text"
                                        inputMode="numeric"
                                        pattern="[0-9]*"
                                        enterKeyHint="done"
                                        autoComplete="off"
                                        aria-label="걸린 시간(분)"
                                        autoFocus
                                        value={minutesInput}
                                        onChange={(e) => setMinutesInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
                                        placeholder="예: 30"
                                        className="flex-1 px-3 py-2 rounded-lg bg-bg-primary border border-bg-tertiary text-text-primary text-center text-lg focus:outline-none focus:ring-2 focus:ring-accent"
                                        onKeyDown={(e) => {
                                            if (e.key === 'Escape') dismiss();
                                        }}
                                    />
                                    <span className="text-sm text-text-secondary">분</span>
                                </div>
                                <label className="flex items-start gap-2 mb-3 cursor-pointer select-none">
                                    <input
                                        type="checkbox"
                                        checked={recordToAction}
                                        onChange={(e) => setRecordToAction(e.target.checked)}
                                        className="w-4 h-4 mt-0.5 rounded border-bg-tertiary text-accent focus:ring-accent accent-[var(--color-accent)]"
                                    />
                                    <div className="flex flex-col">
                                        <span className="text-xs text-text-secondary">일상 탭에도 기록 남기기</span>
                                        <span className="text-[10px] text-text-tertiary">타임라인에 독립된 기록 생성</span>
                                    </div>
                                </label>
                                <div className="pt-3 border-t border-bg-tertiary">
                                    {timeError ? (
                                        <div className="mb-2 flex items-start justify-between gap-2" role="alert">
                                            <span className="text-[11px] text-red-400 leading-tight">{timeError}</span>
                                            <button
                                                type="button"
                                                onClick={close}
                                                className="shrink-0 text-[11px] text-text-secondary hover:text-text-primary underline"
                                            >
                                                닫기
                                            </button>
                                        </div>
                                    ) : badTime ? (
                                        <div className="mb-2 text-[11px] text-amber-400 leading-tight">1~1440분 사이로 적어 주세요</div>
                                    ) : null}
                                    {/* 시간을 적었으면 그 시간을 저장하고, 비워 두면 시간 없이 완료한다 (일상 기록은 위 체크박스대로) */}
                                    <button
                                        type="submit"
                                        disabled={badTime}
                                        className={`w-full px-3 py-2.5 rounded-lg text-sm font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${hasTime
                                            ? 'bg-accent text-white hover:bg-accent/80'
                                            : 'bg-bg-tertiary text-text-primary hover:bg-bg-tertiary/70'
                                            }`}
                                    >
                                        {hasTime ? `${parsedMinutes}분 저장` : '시간 없이 완료'}
                                    </button>
                                </div>
                            </form>
                        </div>
                    </div>
                );
            })()}

            {showRepeatModal && (
                <RecurringTodoModal
                    onClose={() => setShowRepeatModal(false)}
                    onChanged={setRepeats}
                />
            )}

            {showProof && (
                <Suspense fallback={null}>
                    <ProofModal
                        dateStr={format(selectedDate, 'yyyy-MM-dd')}
                        content={content}
                        todos={allTodos}
                        todosLoaded={allTodosLoaded}
                        entries={entries}
                        collectionName={collectionName}
                        onClose={() => setShowProof(false)}
                    />
                </Suspense>
            )}
        </div>
    );
};

export default TodoTab;
