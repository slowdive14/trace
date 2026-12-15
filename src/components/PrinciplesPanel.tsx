import React, { useEffect, useMemo, useState } from 'react';
import { addDays, format, parseISO, startOfWeek, subDays } from 'date-fns';
import { useAuth } from './AuthContext';
import { getNoteStats, getPrincipleTargets, getTemplate, savePrincipleTargets, type NoteStats } from '../services/firestore';
import { getLogicalDate } from '../utils/dateUtils';
import {
    DEFAULT_PRINCIPLES, principleWeeks, weeklyTargets, TARGETS_SINCE,
    type Principle, type PrincipleSources, type TargetOverrides, type WeekTarget,
} from '../utils/principles';
import { baselineOf, dayFacts, describeFinding, emotionPatterns, formatClock } from '../utils/patterns';
import { buildReceipt, formatMinutes } from '../utils/receipt';
import { extractSleepRecords } from '../utils/sleepUtils';
import { findEmotionByTag, getEmotionName } from '../utils/emotionTags';
import type { Entry, Todo } from '../types/types';

interface PrinciplesPanelProps {
    todos: Todo[];
    /** yyyy-MM-dd → 하루 회고 */
    reflections: Record<string, string>;
    entries: Entry[];
}

/** 화면에 보여 주는 주 */
const WEEKS = 4;
/** 목표를 이어 오며 계산할 주 (오래 전 실적부터 차례로 따진다) */
const HISTORY_WEEKS = 12;
/** 감정과 함께 나타난 것을 볼 기간 */
const PATTERN_DAYS = 56;
const DAY_LABELS = ['월', '화', '수', '목', '금', '토', '일'];

/** 그 주(월~일)가 걸친 달: '12월' 또는 달이 바뀌는 주는 '11–12월' */
const weekMonths = (start: string): string => {
    const first = parseISO(start);
    const last = addDays(first, 6);
    return first.getMonth() === last.getMonth()
        ? `${first.getMonth() + 1}월`
        : `${first.getMonth() + 1}–${last.getMonth() + 1}월`;
};

const howMeasured = (p: Principle, notes: NoteStats | null): string => {
    if (p.kind === 'reflection') return `일상 탭 '하루 회고'를 ${p.minChars ?? 1}자 이상 쓴 날`;
    if (p.kind === 'routine') return `투두의 '${p.routine}' 루틴을 체크한 날 (루틴이 있던 날만 잽니다)`;
    const folders = notes?.groups[p.noteGroup ?? 'cs']?.folders ?? p.folders ?? [];
    const where = folders.length ? folders.map(f => `'${f}'`).join('·') + ' 폴더' : '옵시디언';
    return `${where}에서 메모를 만들거나 고친 날`;
};

/** 이번 주 목표가 왜 이 숫자인지 (판단 없이 사실만) */
const targetReason = (cur: WeekTarget, prev: WeekTarget | undefined): string => {
    const t = cur.target;
    switch (cur.reason) {
        case 'observe':
            return '지난주에 잴 수 있던 날이 없어서 이번 주는 관찰만 해요. 다음 주 목표는 이번 주에 한 만큼으로 정해져요.';
        case 'baseline':
            return `지난주에 ${prev?.kept ?? 0}일 지켜서, 이번 주 목표도 ${t}일이에요.`;
        case 'lowered':
            return `지난주 목표 ${prev?.target}일 중 ${prev?.kept}일을 지켜서, 이번 주는 ${t}일로 맞췄어요.`;
        case 'raised':
            return `직접 ${t}일로 올렸어요. 다 못 채워도 좋은 데이터예요.`;
        case 'keep':
            return prev && prev.counted === 0
                ? `지난주는 잴 수 있던 날이 없어서 목표 ${t}일을 이어 가요.`
                : `지난주 목표를 지켜서 ${t}일을 이어 가요. 저절로 늘리지는 않아요.`;
    }
};

const PrinciplesPanel: React.FC<PrinciplesPanelProps> = ({ todos, reflections, entries }) => {
    const { user } = useAuth();
    const [notes, setNotes] = useState<NoteStats | null>(null);
    const [notesLoaded, setNotesLoaded] = useState(false);
    const [overrides, setOverrides] = useState<TargetOverrides>({});
    const [template, setTemplate] = useState('');

    useEffect(() => {
        if (!user) return;
        getNoteStats(user.uid)
            .then(setNotes)
            .catch(() => setNotes(null))
            .finally(() => setNotesLoaded(true));
        getPrincipleTargets(user.uid).then(setOverrides).catch(() => setOverrides({}));
        getTemplate(user.uid).then(t => setTemplate(t ?? '')).catch(() => setTemplate(''));
    }, [user]);

    const logicalToday = getLogicalDate();
    const todayStr = format(logicalToday, 'yyyy-MM-dd');

    const todoMap = useMemo(() => {
        const map: Record<string, string> = {};
        for (const t of todos) {
            if (/^\d{4}-\d{2}-\d{2}$/.test(t.id)) map[t.id] = t.content ?? '';
        }
        return map;
    }, [todos]);

    const src: PrincipleSources = useMemo(() => {
        const noteDays: PrincipleSources['notes'] = {};
        for (const [id, g] of Object.entries(notes?.groups ?? {})) noteDays[id] = g.days;
        return { todos: todoMap, reflections, notes: noteDays };
    }, [todoMap, reflections, notes]);

    const rows = useMemo(
        () => DEFAULT_PRINCIPLES.map(p => {
            const all = weeklyTargets(principleWeeks(p, parseISO(todayStr), HISTORY_WEEKS, src, todayStr), overrides[p.id], TARGETS_SINCE);
            return { p, weeks: all.slice(-WEEKS), prev: all[all.length - 2] };
        }),
        [src, todayStr, overrides],
    );

    // 지난주(월~일) 기준선, 최근 8주 감정과 함께 나타난 것
    const sleep = useMemo(() => extractSleepRecords(entries), [entries]);
    const lastMonday = startOfWeek(subDays(parseISO(todayStr), 7), { weekStartsOn: 1 });
    const lastWeekDates = useMemo(
        () => Array.from({ length: 7 }, (_, i) => format(addDays(lastMonday, i), 'yyyy-MM-dd')),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [todayStr],
    );
    const baseline = useMemo(() => {
        const facts = dayFacts(lastWeekDates, todoMap, entries, sleep);
        const wakeByDate: Record<string, string> = {};
        for (const r of sleep) if (r.wakeTime) wakeByDate[r.date] = format(r.wakeTime, 'HH:mm');
        const receipt = buildReceipt('week', parseISO(lastWeekDates[0]), lastWeekDates.map(d => ({ date: d, content: todoMap[d] ?? '' })), template, wakeByDate, todayStr);
        return { ...baselineOf(facts), routines: receipt.routines, focusMinutes: receipt.focusMinutes };
    }, [lastWeekDates, todoMap, entries, sleep, template, todayStr]);
    const patterns = useMemo(() => {
        const dates = Array.from({ length: PATTERN_DAYS }, (_, i) => format(subDays(parseISO(todayStr), PATTERN_DAYS - i), 'yyyy-MM-dd'));
        return emotionPatterns(dayFacts(dates, todoMap, entries, sleep)).slice(0, 6);
    }, [todayStr, todoMap, entries, sleep]);

    const setTarget = async (principleId: string, weekStart: string, value: number | null) => {
        if (!user) return;
        const next: TargetOverrides = { ...overrides, [principleId]: { ...(overrides[principleId] ?? {}) } };
        if (value === null) delete next[principleId][weekStart];
        else next[principleId][weekStart] = value;
        setOverrides(next);
        try {
            await savePrincipleTargets(user.uid, next);
        } catch (e) {
            console.error('목표를 저장하지 못했습니다:', e);
            setOverrides(overrides);
        }
    };

    return (
        <div className="space-y-4">
            <p className="text-xs text-text-secondary leading-relaxed break-keep">
                기록으로 재는 내 원칙입니다. 목표는 지난주에 실제로 한 만큼으로 정하고, 못 지키면 낮춥니다.
                정말 하기 싫은 날은 10초만 하고 멈춰도 돼요. 오늘 칸은 아직 끝나지 않아 점선으로 둡니다.
            </p>

            {rows.map(({ p, weeks, prev }) => {
                const thisWeek = weeks[weeks.length - 1];
                const t = thisWeek.target;
                const canRaise = t !== null && t < 7 && thisWeek.reason !== 'raised';
                return (
                    <section key={p.id} className="bg-bg-tertiary rounded-xl p-4">
                        <div className="flex items-start justify-between gap-3 mb-1">
                            <h3 className="text-sm font-semibold text-text-primary leading-snug break-keep">
                                <span>{p.title}</span>
                            </h3>
                            <span className="shrink-0 text-sm tabular-nums">
                                {t === null || t === 0
                                    ? <span className="text-text-secondary text-xs">이번 주 관찰{t === 0 && thisWeek.kept > 0 ? ` · ${thisWeek.kept}일 함` : ''}</span>
                                    : <><span className="font-semibold text-text-primary">{thisWeek.kept}</span><span className="text-text-secondary">/{t}일 목표</span></>}
                            </span>
                        </div>
                        <p className="text-[11px] text-text-secondary leading-relaxed break-keep mb-3">
                            <span>{targetReason(thisWeek, prev)}</span>
                            {t === 0 && <span> 이번 주는 하지 않아도 돼요. 하고 싶었던 순간이 있으면 적어 두세요.</span>}
                            {t !== null && t > 0 && thisWeek.kept >= t && <span className="text-accent"> 목표를 채웠어요. 스스로에게 보상해 주세요.</span>}
                        </p>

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

                        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
                            <p className="flex-1 min-w-0 text-[11px] text-text-secondary break-keep">
                                <span>{howMeasured(p, notes)}</span>
                            </p>
                            {canRaise && (
                                <button
                                    onClick={() => setTarget(p.id, thisWeek.start, (t ?? 0) + 1)}
                                    className="shrink-0 text-[11px] text-text-secondary hover:text-accent border border-text-secondary/30 rounded-full px-2 py-0.5"
                                    title="늘리고 싶어서 못 견디겠을 때만 올리세요"
                                >
                                    한 번 더 해 보기 (+1일)
                                </button>
                            )}
                            {thisWeek.reason === 'raised' && (
                                <button
                                    onClick={() => setTarget(p.id, thisWeek.start, null)}
                                    className="shrink-0 text-[11px] text-text-secondary hover:text-text-primary underline"
                                >
                                    올린 목표 되돌리기
                                </button>
                            )}
                        </div>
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

            {/* 지난주 기준선 (영상의 '파악' 단계: 해야 한다고 생각한 일을 얼마나 했는지) */}
            <section className="bg-bg-tertiary rounded-xl p-4">
                <h3 className="text-sm font-semibold text-text-primary mb-1">
                    <span>지난주 관찰</span>
                    <span className="ml-1.5 text-[11px] font-normal text-text-secondary">{format(parseISO(lastWeekDates[0]), 'M/d')}–{format(parseISO(lastWeekDates[6]), 'M/d')}</span>
                </h3>
                <p className="text-[11px] text-text-secondary mb-3 break-keep">숫자만 적어요. 좋다·나쁘다는 붙이지 않아요.</p>
                <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
                    <Fact label="투두 달성률" value={baseline.completion === null ? '–' : `평균 ${baseline.completion}%`} />
                    <Fact label="투두 쓴 날" value={`${baseline.todoDays}일`} />
                    <Fact label="미룬 항목" value={`${baseline.deferred}개`} />
                    <Fact label="걸린 시간 합" value={baseline.focusMinutes > 0 ? formatMinutes(baseline.focusMinutes) : '–'} />
                    <Fact label="평균 기상" value={baseline.wake === null ? '–' : formatClock(baseline.wake)} />
                    <Fact label="평균 취침" value={baseline.bed === null ? '–' : formatClock(baseline.bed, true)} />
                </dl>
                {baseline.routines.length > 0 && (
                    <div className="mt-3">
                        <div className="text-[11px] text-text-secondary mb-1">매일 루틴 (한 날 / 루틴이 있던 날)</div>
                        <div className="flex flex-wrap gap-1.5">
                            {baseline.routines.map(r => (
                                <span key={r.name} className="text-[11px] bg-bg-secondary rounded-full px-2 py-0.5 text-text-primary">
                                    {r.name} <span className="tabular-nums text-text-secondary">{Math.round(r.done * 10) / 10}/{r.total}</span>
                                </span>
                            ))}
                        </div>
                    </div>
                )}
                {baseline.emotions.length > 0 && (
                    <div className="mt-3">
                        <div className="text-[11px] text-text-secondary mb-1">자주 기록한 감정 (기록한 날)</div>
                        <div className="flex flex-wrap gap-1.5">
                            {baseline.emotions.map(e => (
                                <span key={e.tag} className="text-[11px] bg-bg-secondary rounded-full px-2 py-0.5 text-text-primary">
                                    {findEmotionByTag(e.tag)?.emoji} {getEmotionName(e.tag)} <span className="tabular-nums text-text-secondary">{e.days}일</span>
                                </span>
                            ))}
                        </div>
                    </div>
                )}
            </section>

            {/* 감정과 행동이 같은 날 함께 나타난 것 */}
            <section className="bg-bg-tertiary rounded-xl p-4">
                <h3 className="text-sm font-semibold text-text-primary mb-1">
                    <span>감정과 함께 나타난 것</span>
                    <span className="ml-1.5 text-[11px] font-normal text-text-secondary">최근 8주</span>
                </h3>
                <p className="text-[11px] text-text-secondary mb-3 break-keep">
                    어떤 감정을 기록한 날과 아닌 날을 나눠 비교했어요. 같은 날 함께 나타났다는 뜻이지, 그 감정 때문이라는 뜻은 아니에요.
                    양쪽 모두 3일 이상이고 차이가 뚜렷할 때만 보여 줘요.
                </p>
                {patterns.length === 0 ? (
                    <p className="text-xs text-text-secondary">아직 뚜렷하게 함께 나타난 것이 없어요. 감정 기록이 쌓이면 보여 드릴게요.</p>
                ) : (
                    <ul className="space-y-2.5">
                        {patterns.map(pt => (
                            <li key={pt.tag} className="text-xs">
                                <div className="text-text-primary font-medium">
                                    {findEmotionByTag(pt.tag)?.emoji} {getEmotionName(pt.tag)}
                                    <span className="ml-1 font-normal text-text-secondary">기록한 날 {pt.days}일</span>
                                </div>
                                <ul className="mt-0.5 space-y-0.5 text-text-secondary">
                                    {pt.findings.map(f => (
                                        <li key={f.metric} className="break-keep">· {describeFinding(f)} <span className="text-text-secondary/60">({f.nWith}일 / {f.nWithout}일)</span></li>
                                    ))}
                                </ul>
                            </li>
                        ))}
                    </ul>
                )}
            </section>
        </div>
    );
};

const Fact: React.FC<{ label: string; value: string }> = ({ label, value }) => (
    <div className="flex items-baseline justify-between gap-2">
        <dt className="text-text-secondary">{label}</dt>
        <dd className="text-text-primary tabular-nums">{value}</dd>
    </div>
);

/** 지킨 날 / 그 주 목표 (목표가 없으면 잴 수 있던 날). 오늘을 아직 안 지켰으면 분모에서 뺀다 */
const WeekScore: React.FC<{ week: WeekTarget; todayStr: string; className?: string }> = ({ week, todayStr, className = '' }) => {
    if (week.target !== null) {
        return (
            <span className={`tabular-nums ${className}`} title={`목표 ${week.target}일`}>
                <span className={`font-semibold ${week.met ? 'text-accent' : 'text-text-primary'}`}>{week.kept}</span>
                <span className="text-text-secondary">/{week.target}</span>
            </span>
        );
    }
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
