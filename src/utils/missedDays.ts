/**
 * 못 지킨 날 돌아보기.
 * 투두 달성률이 기준보다 낮은 날을 고르고, 그날의 조건(계획량·잠·기상·감정·오래 걸린 일)을
 * 기록에서 확인해 나란히 보여 준다. 이유를 단정하지 않고, 못 지킨 날과 지킨 날에서
 * 각 조건이 몇 번 나왔는지만 센다. 앱이 볼 수 없는 이유는 사용자가 직접 고른다.
 */
import { addDays, format, parseISO } from 'date-fns';
import { calculateWeightedSummary, parseTodos } from './todoUtils';
import { computeDayTotals, getTypicalDone, type DayRecord } from './timeBudget';
import { getLogicalDate } from './dateUtils';
import { findEmotionByTag } from './emotionTags';

/** 이 달성률(%) 미만이면 못 지킨 날 (영수증의 연속 기록과 같은 기준) */
export const MISSED_BELOW = 70;

export type ConditionId = 'bigPlan' | 'lateBed' | 'shortSleep' | 'lateWake' | 'negEmotion' | 'overran';

export const CONDITIONS: { id: ConditionId; label: string }[] = [
    { id: 'bigPlan', label: '계획이 평소의 1.5배 넘음' },
    { id: 'lateBed', label: '전날 01시 넘어 잠' },
    { id: 'shortSleep', label: '6시간 못 잠' },
    { id: 'lateWake', label: '08:45 넘어 일어남' },
    { id: 'negEmotion', label: '부정 감정 기록' },
    { id: 'overran', label: '예상보다 오래 걸린 일' },
];

/** 앱이 볼 수 없어서 직접 고르는 그날의 이유 */
export const DAY_REASONS: { id: string; label: string }[] = [
    { id: 'schedule', label: '갑자기 일정이 생김' },
    { id: 'unwell', label: '몸이 안 좋았음' },
    { id: 'unwilling', label: '하기 싫었음' },
    { id: 'bigplan', label: '계획을 많이 잡음' },
    { id: 'unknown', label: '모르겠음' },
];

/**
 * 계획이 많았다고 볼 배수. 오늘 카드는 1.2배부터 '많음'이라 하지만, 평소 끝내는 양은
 * 못 지킨 날 때문에 낮게 잡혀서 1.2배면 보통 날도 거의 걸린다. 돌아보기에서는 뚜렷한 날만 고른다.
 */
export const BIG_PLAN_RATIO = 1.5;

/** 취침 기준: 정오부터 13시간 = 01:00 */
const LATE_BED_FROM_NOON = 13 * 60;
const LATE_WAKE = 8 * 60 + 45;
const SHORT_SLEEP = 6 * 60;

export interface ReviewEntry { timestamp: Date; tags: string[] }
export interface ReviewSleep { date: string; sleepTime?: Date; wakeTime?: Date; duration?: number }
export interface ReviewMiss { date: string; text: string; expected: number; actual: number; direction: 'over' | 'under'; reason: string }

export interface DayReview {
    date: string;
    completion: number;
    missed: boolean;
    /** 시간을 적어 둔 계획 (분) */
    planned: number;
    /** 그 요일(또는 최근 4주) 평소에 끝내던 양 (분) */
    typical: number | null;
    conditions: ConditionId[];
    /** 그날 기록한 부정 감정 */
    negEmotions: string[];
    /** 예상보다 오래 걸린 일 */
    overran: ReviewMiss[];
}

const bedFromNoon = (d: Date) => ((d.getHours() + 12) % 24) * 60 + d.getMinutes();

/** 투두가 있던 날마다 조건을 확인한다 */
export const reviewDays = (
    dates: string[],
    todos: Record<string, string>,
    sleep: ReviewSleep[],
    entries: ReviewEntry[],
    misses: ReviewMiss[],
): DayReview[] => {
    // 평소 끝내는 양은 모든 날의 기록으로 (그날 이전만 쓴다: getTypicalDone이 날짜로 거른다)
    const records: DayRecord[] = Object.entries(todos).map(([date, content]) => {
        const { planned, done } = computeDayTotals(parseTodos(content), () => null);
        return { date, planned, done };
    });
    const sleepByWake = new Map(sleep.map(s => [s.date, s]));
    const negByDate = new Map<string, Set<string>>();
    for (const e of entries) {
        const neg = e.tags.filter(t => {
            const q = findEmotionByTag(t)?.quadrant;
            return q === 'highNegative' || q === 'lowNegative';
        });
        if (!neg.length) continue;
        const d = format(getLogicalDate(e.timestamp), 'yyyy-MM-dd');
        const set = negByDate.get(d) ?? negByDate.set(d, new Set()).get(d)!;
        neg.forEach(t => set.add(t));
    }

    const out: DayReview[] = [];
    for (const date of dates) {
        const items = parseTodos(todos[date] ?? '');
        if (items.length === 0) continue;
        const completion = calculateWeightedSummary(items).percentage;
        const { planned } = computeDayTotals(items, () => null);
        const typical = getTypicalDone(records, date)?.minutes ?? null;
        const night = sleepByWake.get(date);
        const negEmotions = [...(negByDate.get(date) ?? [])];
        const overran = misses.filter(m => m.date === date && m.direction === 'over');

        const conditions: ConditionId[] = [];
        if (typical && planned > typical * BIG_PLAN_RATIO) conditions.push('bigPlan');
        if (night?.sleepTime && bedFromNoon(night.sleepTime) > LATE_BED_FROM_NOON) conditions.push('lateBed');
        if (night?.duration !== undefined && night.duration < SHORT_SLEEP) conditions.push('shortSleep');
        if (night?.wakeTime && night.wakeTime.getHours() * 60 + night.wakeTime.getMinutes() > LATE_WAKE) conditions.push('lateWake');
        if (negEmotions.length) conditions.push('negEmotion');
        if (overran.length) conditions.push('overran');

        out.push({ date, completion, missed: completion < MISSED_BELOW, planned, typical, conditions, negEmotions, overran });
    }
    return out;
};

export interface ConditionCount {
    id: string;
    label: string;
    /** 못 지킨 날 중 이 조건이 있던 날 */
    missed: number;
    /** 지킨 날 중 이 조건이 있던 날 */
    kept: number;
}

/** 조건(앱이 확인한 것)과 직접 고른 이유를 못 지킨 날·지킨 날로 나눠 센다. 많은 순 */
export const countConditions = (reviews: DayReview[], dayReasons: Record<string, string[]>): ConditionCount[] => {
    const rows: ConditionCount[] = [
        ...CONDITIONS.map(c => ({ id: c.id, label: c.label, missed: 0, kept: 0 })),
        ...DAY_REASONS.map(r => ({ id: `reason:${r.id}`, label: `직접: ${r.label}`, missed: 0, kept: 0 })),
    ];
    const byId = new Map(rows.map(r => [r.id, r]));
    for (const r of reviews) {
        const ids = [...r.conditions, ...(dayReasons[r.date] ?? []).map(id => `reason:${id}`)];
        for (const id of ids) {
            const row = byId.get(id);
            if (!row) continue;
            if (r.missed) row.missed++; else row.kept++;
        }
    }
    return rows.filter(r => r.missed + r.kept > 0).sort((a, b) => b.missed - a.missed || a.kept - b.kept);
};

/** 오늘 전까지 days일 (오래된 날부터) */
export const recentDates = (todayStr: string, days: number): string[] =>
    Array.from({ length: days }, (_, i) => format(addDays(parseISO(todayStr), i - days), 'yyyy-MM-dd'));

export type TodoLine =
    | { kind: 'heading'; text: string }
    | { kind: 'item'; text: string; indent: number; state: 'done' | 'open' | 'deferred'; movedTo?: string; extra: boolean };

/** 그날 투두를 읽기 전용으로 보여 줄 줄들 (내부 표식 {eid:…} {moved:…}는 걷어 낸다) */
export const todoDisplayLines = (content: string): TodoLine[] => {
    const out: TodoLine[] = [];
    for (const raw of content.split('\n')) {
        const h = raw.match(/^#{1,6}\s+(.+)$/);
        if (h) { out.push({ kind: 'heading', text: h[1].trim() }); continue; }
        const m = raw.match(/^([\t ]*)- \[([ x>])\] (.+)$/);
        if (!m) continue;
        const ws = m[1];
        const indent = (ws.match(/\t/g) ?? []).length + Math.floor((ws.match(/ /g) ?? []).length / 2);
        const movedTo = m[3].match(/\{moved:([^}]+)\}/)?.[1];
        let text = m[3].replace(/\s*\{eid:[^}]+\}/g, '').replace(/\s*\{moved:[^}]+\}/g, '').trim();
        const extra = text.startsWith('+');
        if (extra) text = text.replace(/^\+\s*/, '');
        out.push({ kind: 'item', text, indent, state: m[2] === 'x' ? 'done' : m[2] === '>' ? 'deferred' : 'open', movedTo, extra });
    }
    return out;
};
