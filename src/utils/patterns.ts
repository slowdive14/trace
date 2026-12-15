/**
 * 관찰 데이터로 '나'를 파악한다 (판단 없이 숫자만).
 * - 지난주 기준선: 투두·미룬 항목·기상·취침·자주 기록한 감정
 * - 감정과 함께 나타난 것: 어떤 감정을 기록한 날과 아닌 날의 행동 차이
 * 같은 날 함께 나타났다는 사실만 보여 준다. 원인이라고 말하지 않는다.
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

export type PatternMetric = 'completion' | 'deferred' | 'wake' | 'bed';

export interface PatternFinding {
    metric: PatternMetric;
    /** 그 감정을 기록한 날의 평균 */
    withValue: number;
    /** 기록하지 않은 날의 평균 */
    withoutValue: number;
    nWith: number;
    nWithout: number;
}

export interface EmotionPattern {
    tag: string;
    /** 그 감정을 기록한 날 수 */
    days: number;
    findings: PatternFinding[];
}

/** 차이로 볼 최소 크기 (이보다 작으면 우연일 가능성이 커서 보여 주지 않는다) */
const THRESHOLD: Record<PatternMetric, number> = { completion: 15, deferred: 1, wake: 30, bed: 30 };

/**
 * 감정마다, 그 감정을 기록한 날과 아닌 날의 행동 평균을 비교한다.
 * 양쪽 모두 minDays일 이상 있고 차이가 기준보다 클 때만 낸다.
 */
export const emotionPatterns = (facts: DayFacts[], minDays = 3): EmotionPattern[] => {
    const tags = new Set(facts.flatMap(f => f.emotions));
    const out: EmotionPattern[] = [];
    for (const tag of tags) {
        const withTag = facts.filter(f => f.emotions.includes(tag));
        const without = facts.filter(f => !f.emotions.includes(tag));
        if (withTag.length < minDays) continue;
        const findings: PatternFinding[] = [];
        for (const metric of ['completion', 'deferred', 'wake', 'bed'] as PatternMetric[]) {
            // 미룬 항목은 투두가 있던 날끼리만 비교한다
            const pick = (fs: DayFacts[]) => fs
                .filter(f => (metric === 'deferred' ? f.completion !== null : f[metric] !== null))
                .map(f => f[metric] as number);
            const a = pick(withTag);
            const b = pick(without);
            if (a.length < minDays || b.length < minDays) continue;
            const wa = avg(a)!;
            const wb = avg(b)!;
            if (Math.abs(wa - wb) < THRESHOLD[metric]) continue;
            findings.push({ metric, withValue: wa, withoutValue: wb, nWith: a.length, nWithout: b.length });
        }
        if (findings.length) out.push({ tag, days: withTag.length, findings });
    }
    return out.sort((x, y) => y.findings.length - x.findings.length || y.days - x.days);
};

/** 사람이 읽을 한 줄 (사실만) */
export const describeFinding = (f: PatternFinding): string => {
    switch (f.metric) {
        case 'completion':
            return `투두 달성률 ${Math.round(f.withValue)}% (다른 날 ${Math.round(f.withoutValue)}%)`;
        case 'deferred':
            return `미룬 항목 하루 ${f.withValue.toFixed(1)}개 (다른 날 ${f.withoutValue.toFixed(1)}개)`;
        case 'wake':
            return `기상 ${formatClock(f.withValue)} (다른 날 ${formatClock(f.withoutValue)})`;
        case 'bed':
            return `그날 밤 취침 ${formatClock(f.withValue, true)} (다른 날 ${formatClock(f.withoutValue, true)})`;
    }
};
