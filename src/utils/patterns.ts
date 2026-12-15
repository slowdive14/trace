/**
 * 관찰 데이터로 '나'를 파악한다 (판단 없이 숫자만).
 * - 지난주 기준선: 투두·미룬 항목·기상·취침·자주 기록한 감정
 * (못 지킨 날의 조건은 missedDays.ts)
 */
import { addDays, format, parseISO } from 'date-fns';
import { calculateWeightedSummary, parseTodos } from './todoUtils';
import { getLogicalDate } from './dateUtils';

export interface FactEntry {
    timestamp: Date;
    tags: string[];
}

export interface FactSleep {
    /** 기상 날짜 yyyy-MM-dd */
    date: string;
    sleepTime?: Date;
    wakeTime?: Date;
}

/** 하루의 관찰 사실 */
export interface DayFacts {
    date: string;
    /** 투두 가중 달성률 (투두가 없으면 null) */
    completion: number | null;
    /** 다른 날로 미룬 항목 수 */
    deferred: number;
    /** 기상 시각 (자정부터 분) */
    wake: number | null;
    /** 그날 밤 취침 시각 (정오부터 분: 23:30 → 690, 01:00 → 780) */
    bed: number | null;
    /** 그날 기록한 감정 태그 */
    emotions: string[];
}

const minutesOf = (d: Date) => d.getHours() * 60 + d.getMinutes();
/** 취침은 자정을 넘기므로 정오 기준으로 잰다 (평균이 낮 시각으로 튀지 않게) */
const bedMinutesOf = (d: Date) => ((d.getHours() + 12) % 24) * 60 + d.getMinutes();

export const formatClock = (minutes: number, fromNoon = false): string => {
    const total = Math.round(fromNoon ? minutes + 12 * 60 : minutes) % (24 * 60);
    return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
};

/** 날짜들의 관찰 사실 (논리적 하루: 새벽 5시 전 기록은 전날) */
export const dayFacts = (
    dates: string[],
    todos: Record<string, string>,
    entries: FactEntry[],
    sleep: FactSleep[],
): DayFacts[] => {
    const emotionsByDate = new Map<string, Set<string>>();
    for (const e of entries) {
        const tags = e.tags.filter(t => t.startsWith('#감정/'));
        if (tags.length === 0) continue;
        const d = format(getLogicalDate(e.timestamp), 'yyyy-MM-dd');
        const set = emotionsByDate.get(d) ?? emotionsByDate.set(d, new Set()).get(d)!;
        tags.forEach(t => set.add(t));
    }
    const sleepByWakeDate = new Map(sleep.map(s => [s.date, s]));
    return dates.map(date => {
        const items = parseTodos(todos[date] ?? '');
        const next = format(addDays(parseISO(date), 1), 'yyyy-MM-dd');
        const wake = sleepByWakeDate.get(date)?.wakeTime;
        const bed = sleepByWakeDate.get(next)?.sleepTime;
        return {
            date,
            completion: items.length > 0 ? calculateWeightedSummary(items).percentage : null,
            deferred: items.filter(i => i.deferred).length,
            wake: wake ? minutesOf(wake) : null,
            bed: bed ? bedMinutesOf(bed) : null,
            emotions: [...(emotionsByDate.get(date) ?? [])],
        };
    });
};

const avg = (xs: number[]): number | null => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export interface WeekBaseline {
    /** 투두가 있던 날의 달성률 평균 */
    completion: number | null;
    todoDays: number;
    deferred: number;
    wake: number | null;
    bed: number | null;
    /** 자주 기록한 감정 (기록한 날 수, 많은 순) */
    emotions: { tag: string; days: number }[];
}

/** 한 주(또는 여러 날)의 기준선 */
export const baselineOf = (facts: DayFacts[], topEmotions = 5): WeekBaseline => {
    const counted = facts.filter(f => f.completion !== null);
    const emotionDays = new Map<string, number>();
    facts.forEach(f => f.emotions.forEach(t => emotionDays.set(t, (emotionDays.get(t) ?? 0) + 1)));
    const c = avg(counted.map(f => f.completion!));
    return {
        completion: c === null ? null : Math.round(c),
        todoDays: counted.length,
        deferred: facts.reduce((a, f) => a + f.deferred, 0),
        wake: avg(facts.flatMap(f => (f.wake === null ? [] : [f.wake]))),
        bed: avg(facts.flatMap(f => (f.bed === null ? [] : [f.bed]))),
        emotions: [...emotionDays.entries()]
            .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
            .slice(0, topEmotions)
            .map(([tag, days]) => ({ tag, days })),
    };
};
