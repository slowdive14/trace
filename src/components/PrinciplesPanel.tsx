import React, { useEffect, useMemo, useState } from 'react';
import { addDays, format, parseISO } from 'date-fns';
import { useAuth } from './AuthContext';
import { getNoteStats, type NoteStats } from '../services/firestore';
import { getLogicalDate } from '../utils/dateUtils';
import { DEFAULT_PRINCIPLES, principleWeeks, type Principle, type PrincipleSources } from '../utils/principles';
import type { Todo } from '../types/types';

interface PrinciplesPanelProps {
    todos: Todo[];
    /** yyyy-MM-dd → 하루 회고 */
    reflections: Record<string, string>;
}

const WEEKS = 4;
const DAY_LABELS = ['월', '화', '수', '목', '금', '토', '일'];

/** 그 주(월~일)가 걸친 달: '12월' 또는 달이 바뀌는 주는 '11–12월' */
const weekMonths = (start: string): string => {
    const first = parseISO(start);
    const last = addDays(first, 6);
    return first.getMonth() === last.getMonth()
        ? `${first.getMonth() + 1}월`
        : `${first.getMonth() + 1}–${last.getMonth() + 1}월`;
};

const howMeasured =(p: Principle, notes: NoteStats | null): string => {
    if (p.kind === 'reflection') return `일상 탭 '하루 회고'를 ${p.minChars ?? 1}자 이상 쓴 날`;
    if (p.kind === 'routine') return `투두의 '${p.routine}' 루틴을 체크한 날 (루틴이 있던 날만 잽니다)`;
    const folders = notes?.groups[p.noteGroup ?? 'cs']?.folders ?? p.folders ?? [];
    const where = folders.length ? folders.map(f => `'${f}'`).join('·') + ' 폴더' : '옵시디언';
    return `${where}에서 메모를 만들거나 고친 날`;
};

const PrinciplesPanel: React.FC<PrinciplesPanelProps> = ({ todos, reflections }) => {
    const { user } = useAuth();
    const [notes, setNotes] = useState<NoteStats | null>(null);
    const [notesLoaded, setNotesLoaded] = useState(false);

    useEffect(() => {
        if (!user) return;
        getNoteStats(user.uid)
            .then(setNotes)
            .catch(() => setNotes(null))
            .finally(() => setNotesLoaded(true));
    }, [user]);

    const logicalToday = getLogicalDate();
    const todayStr = format(logicalToday, 'yyyy-MM-dd');

    const src: PrincipleSources = useMemo(() => {
        const todoMap: Record<string, string> = {};
        for (const t of todos) {
            if (/^\d{4}-\d{2}-\d{2}$/.test(t.id)) todoMap[t.id] = t.content ?? '';
        }
        const noteDays: PrincipleSources['notes'] = {};
        for (const [id, g] of Object.entries(notes?.groups ?? {})) noteDays[id] = g.days;
        return { todos: todoMap, reflections, notes: noteDays };
    }, [todos, reflections, notes]);

    const rows = useMemo(
        () => DEFAULT_PRINCIPLES.map(p => ({ p, weeks: principleWeeks(p, logicalToday, WEEKS, src, todayStr) })),
        // logicalToday는 todayStr이 바뀔 때만 의미가 바뀐다
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [src, todayStr],
    );

    return (
        <div className="space-y-4">
            <p className="text-xs text-text-secondary leading-relaxed break-keep">
                기록으로 재는 내 원칙입니다. 오늘은 아직 끝나지 않았으니, 지키지 않았어도 빈칸으로 두지 않고 점선으로 표시합니다.
            </p>

            {rows.map(({ p, weeks }) => {
                const thisWeek = weeks[weeks.length - 1];
                return (
                    <section key={p.id} className="bg-bg-tertiary rounded-xl p-4">
                        <div className="flex items-start justify-between gap-3 mb-3">
                            <h3 className="text-sm font-semibold text-text-primary leading-snug break-keep">
                                <span>{p.title}</span>
                            </h3>
                            <WeekScore week={thisWeek} todayStr={todayStr} className="shrink-0 text-sm" />
                        </div>

                        <div className="grid grid-cols-[3rem_repeat(7,minmax(0,1fr))_3.25rem] gap-1 items-center">
                            <span />
                            {DAY_LABELS.map(d => (
                                <span key={d} className="text-[10px] text-center text-text-secondary">{d}</span>
                            ))}
                            <span />
                            {weeks.map((w, wi) => {
                                const current = wi === weeks.length - 1;
                                return (
                                    <React.Fragment key={w.start}>
                                        {/* 줄 이름을 월요일 날짜로 두면 달이 바뀐 주(11/30~12/6)가 지난달처럼 보여서, 상대 주로 적고 날짜는 칸마다 적는다 */}
                                        <span className={`text-[10px] leading-tight whitespace-nowrap ${current ? 'text-text-primary font-medium' : 'text-text-secondary'}`}>
                                            <span className="block">{current ? '이번 주' : `${weeks.length - 1 - wi}주 전`}</span>
                                            <span className="block text-[9px] text-text-secondary font-normal">{weekMonths(w.start)}</span>
                                        </span>
                                        {w.days.map((kept, di) => {
                                            const day = addDays(parseISO(w.start), di);
                                            const date = format(day, 'yyyy-MM-dd');
                                            return <DayCell key={di} kept={kept} isToday={date === todayStr} label={format(day, 'd')} />;
                                        })}
                                        <WeekScore week={w} todayStr={todayStr} className="text-[11px] text-right" />
                                    </React.Fragment>
                                );
                            })}
                        </div>

                        <p className="mt-3 text-[11px] text-text-secondary break-keep">
                            <span>{howMeasured(p, notes)}</span>
                        </p>
                        {p.kind === 'notes' && notesLoaded && (
                            <p className="mt-1 text-[11px] text-text-secondary">
                                {notes?.updatedAt && notes.groups[p.noteGroup ?? 'cs']
                                    ? <span>메모 수는 PC 동기화 때 올라옵니다 · 마지막 {format(notes.updatedAt, 'M/d HH:mm')}</span>
                                    : <span>아직 메모 수가 올라오지 않았습니다. PC에서 옵시디언 동기화가 돌면 채워집니다.</span>}
                            </p>
                        )}
                    </section>
                );
            })}
        </div>
    );
};

/** 지킨 날 / 잴 수 있던 날. 오늘을 아직 안 지켰으면 분모에서 뺀다 */
const WeekScore: React.FC<{ week: { start: string; days: (boolean | null)[]; kept: number; counted: number }; todayStr: string; className?: string }> = ({ week, todayStr, className = '' }) => {
    const todayIdx = week.days.findIndex((_, i) => format(addDays(parseISO(week.start), i), 'yyyy-MM-dd') === todayStr);
    const pending = todayIdx >= 0 && week.days[todayIdx] === false ? 1 : 0;
    const counted = week.counted - pending;
    if (counted <= 0 && week.kept === 0) {
        return <span className={`text-text-secondary tabular-nums ${className}`}>–</span>;
    }
    return (
        <span className={`tabular-nums ${className}`}>
            <span className="font-semibold text-text-primary">{week.kept}</span>
            <span className="text-text-secondary">/{counted}일</span>
        </span>
    );
};

const DayCell: React.FC<{ kept: boolean | null; isToday: boolean; label: string }> = ({ kept, isToday, label: dateLabel }) => {
    let cls: string;
    let label: string;
    if (kept === true) {
        cls = 'bg-accent';
        label = '지킴';
    } else if (kept === false && isToday) {
        cls = 'border border-dashed border-accent/70';
        label = '오늘, 아직';
    } else if (kept === false) {
        cls = 'bg-bg-secondary border border-text-secondary/25';
        label = '못 지킴';
    } else {
        cls = '';
        label = '잴 수 없음';
    }
    return (
        <span className="flex items-center justify-center h-6" title={`${dateLabel} ${label}`} aria-label={`${dateLabel} ${label}`}>
            <span className={`w-full h-full rounded-md flex items-center justify-center text-[10px] tabular-nums leading-none ${cls} ${
                kept === true ? 'text-white font-medium' : kept === null ? 'text-text-secondary/40' : 'text-text-secondary'
            } ${isToday ? 'font-semibold' : ''}`}>
                {dateLabel}
            </span>
        </span>
    );
};

export default PrinciplesPanel;
