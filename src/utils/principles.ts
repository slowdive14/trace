/**
 * 내 원칙: 원하는 방향을 기록으로 잴 수 있는 문장으로 적어 두고, 날마다 지켰는지 센다.
 * 코치는 이 숫자를 근거로 말한다 (숫자는 코드가, 말은 AI가).
 */
import { addDays, format, startOfWeek } from 'date-fns';
import { parseTodos } from './todoUtils';
import { taskKey } from './taskEstimate';

export type PrincipleKind = 'routine' | 'reflection' | 'notes';

export interface Principle {
    id: string;
    /** 원칙 문장 */
    title: string;
    /** 무엇으로 재는지: 매일 루틴 / 하루 회고 / 옵시디언 메모 */
    kind: PrincipleKind;
    /** routine: 루틴 이름 (투두의 그 항목을 체크했는지) */
    routine?: string;
    /** reflection: 이 글자 수 이상이면 쓴 날로 본다 */
    minChars?: number;
    /** notes: 어떤 폴더 묶음의 메모를 세는지 (동기화 스크립트의 noteGroups id) */
    noteGroup?: string;
    /** notes: 동기화 값이 아직 없을 때 보여 줄 폴더 이름 */
    folders?: string[];
    /** 일주일에 며칠 지키는 게 목표인지 (7 = 매일) */
    targetPerWeek: number;
}

export const DEFAULT_PRINCIPLES: Principle[] = [
    { id: 'reflection', title: '기억에 남는 일을 글로 남긴다', kind: 'reflection', minChars: 50, targetPerWeek: 7 },
    { id: 'speaking', title: '영어 스피킹을 하루 1분 이상 한다', kind: 'routine', routine: '영어 스피킹', targetPerWeek: 7 },
    { id: 'notes', title: 'CS 및 통계 관련 메모를 하루 한 개 한다', kind: 'notes', noteGroup: 'cs', folders: ['1.4. CS/마이크로 학습'], targetPerWeek: 7 },
    { id: 'writing', title: '문헌 메모나 의견을 하루 한 편 쓴다', kind: 'notes', noteGroup: 'writing', folders: ['1. 문헌 메모', '2. 의견'], targetPerWeek: 7 },
];

/** 회고 글자 수: 앞뒤 공백을 빼고, 이모지 같은 글자도 한 자로 센다 */
export const countChars = (text: string): number => Array.from(text.trim()).length;

/** 하루 회고를 '쓴 날'로 보는 글자 수 */
export const REFLECTION_MIN_CHARS = DEFAULT_PRINCIPLES.find(p => p.kind === 'reflection')?.minChars ?? 50;

export interface PrincipleSources {
    /** yyyy-MM-dd → 그날 투두 본문 */
    todos: Record<string, string>;
    /** yyyy-MM-dd → 그날 하루 회고 */
    reflections: Record<string, string>;
    /** 폴더 묶음 id → yyyy-MM-dd → 그날 옵시디언 메모 수 */
    notes: Record<string, Record<string, { created: number; edited: number }>>;
}

/**
 * 그날 원칙을 지켰는지. 잴 수 없으면 null
 * (루틴: 그날 투두에 그 루틴이 없음 / 오늘 이후).
 */
export const keptOn = (p: Principle, date: string, src: PrincipleSources, todayStr: string): boolean | null => {
    if (date > todayStr) return null;
    if (p.kind === 'reflection') {
        return countChars(src.reflections[date] ?? '') >= (p.minChars ?? 1);
    }
    if (p.kind === 'notes') {
        const n = src.notes[p.noteGroup ?? 'cs']?.[date];
        return !!n && n.created + n.edited > 0;
    }
    const key = taskKey(p.routine ?? '');
    const item = parseTodos(src.todos[date] ?? '').find(t => t.indent === 0 && !t.deferred && taskKey(t.text) === key);
    if (!item) return null;
    // 시간을 적었으면 그 시간도 채워야 한다 ('1분 이상'은 (1m)으로 적는다)
    return item.checked;
};

export interface PrincipleWeek {
    /** 그 주 월요일 */
    start: string;
    /** 월~일 지켰는지 (null = 잴 수 없음) */
    days: (boolean | null)[];
    kept: number;
    /** 잴 수 있었던 날 */
    counted: number;
}

/** anchor가 든 주부터 거슬러 weeks주 (최근 주가 마지막) */
export const principleWeeks = (p: Principle, anchor: Date, weeks: number, src: PrincipleSources, todayStr: string): PrincipleWeek[] => {
    const thisMonday = startOfWeek(anchor, { weekStartsOn: 1 });
    return Array.from({ length: weeks }, (_, i) => {
        const monday = addDays(thisMonday, -7 * (weeks - 1 - i));
        const days = Array.from({ length: 7 }, (_, d) => keptOn(p, format(addDays(monday, d), 'yyyy-MM-dd'), src, todayStr));
        return {
            start: format(monday, 'yyyy-MM-dd'),
            days,
            kept: days.filter(d => d === true).length,
            counted: days.filter(d => d !== null).length,
        };
    });
};

/** 주간 목표를 세우기 시작한 주 (이 주의 목표는 그 전 주 실적으로 정한다) */
export const TARGETS_SINCE = '2026-12-14';

/** 원칙 id → 주(월요일 yyyy-MM-dd) → 직접 정한 목표 (늘리고 싶을 때만 올린다) */
export type TargetOverrides = Record<string, Record<string, number>>;

export type TargetReason =
    /** 아직 잴 수 있던 지난주가 없다 (관찰 주간) */
    | 'observe'
    /** 지난주에 지킨 날로 처음 정함 */
    | 'baseline'
    /** 지난주 목표를 지켜서 그대로 */
    | 'keep'
    /** 지난주 목표를 못 지켜서 지킨 만큼으로 낮춤 */
    | 'lowered'
    /** 직접 올림 */
    | 'raised';

export interface WeekTarget extends PrincipleWeek {
    target: number | null;
    reason: TargetReason;
    /** 목표를 채웠는지 (목표가 없으면 null) */
    met: boolean | null;
}

/**
 * 주마다 목표를 정한다 (영상의 '계획' 단계).
 * - 처음: 지난주에 실제로 지킨 날 수
 * - 그다음: 지난주 목표를 지켰으면 그대로, 못 지켰으면 지킨 만큼으로 낮춘다 (저절로 늘리지 않는다)
 * - 늘리기는 직접 올린 주만
 * weeks는 오래된 주부터.
 */
export const weeklyTargets = (weeks: PrincipleWeek[], overrides: Record<string, number> = {}, since = ''): WeekTarget[] => {
    const out: WeekTarget[] = [];
    let prevTarget: number | null = null;
    weeks.forEach((w, i) => {
        const prev = i > 0 ? weeks[i - 1] : null;
        let target: number | null;
        let reason: TargetReason;
        if (w.start < since) {
            // 목표를 세우기 전 주: 지킨 날만 보여 준다 (그때의 0일이 기준으로 굳지 않게)
            target = null;
            reason = 'observe';
        } else if (overrides[w.start] !== undefined) {
            target = overrides[w.start];
            reason = 'raised';
        } else if (!prev || prev.counted === 0) {
            target = prevTarget;
            reason = prevTarget === null ? 'observe' : 'keep';
        } else if (prevTarget === null) {
            target = prev.kept;
            reason = 'baseline';
        } else if (prev.kept < prevTarget) {
            target = prev.kept;
            reason = 'lowered';
        } else {
            target = prevTarget;
            reason = 'keep';
        }
        out.push({ ...w, target, reason, met: target === null ? null : w.kept >= target });
        prevTarget = target;
    });
    return out;
};
