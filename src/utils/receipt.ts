/**
 * 결산 영수증 (하루·한 주·한 달).
 *
 * 사생활을 드러내지 않고 '원칙대로 꾸준히 산다'는 것만 보여 주는 게 목적이다.
 * 그래서 매일 루틴(투두 템플릿)의 이름과 이행 여부만 찍고, 그 밖의 할 일은 이름 없이
 * 개수로만 센다. 기록 내용·지출·감정은 넣지 않는다. 한 줄 문장은 사용자가 직접 쓴다.
 */
import { addDays, endOfMonth, endOfWeek, format, startOfMonth, startOfWeek } from 'date-fns';
import { buildTaskTree, calculateStreak, calculateWeightedSummary, parseTodos, type TodoItem } from './todoUtils';
import { taskKey } from './taskEstimate';

export type ReceiptPeriod = 'day' | 'week' | 'month';

export interface ReceiptDay {
    /** yyyy-MM-dd */
    date: string;
    /** 그날 투두 본문 (없으면 빈 문자열) */
    content: string;
}

export interface RoutineLine {
    name: string;
    /** 지킨 날 수 */
    done: number;
    /** 센 날 수 (투두가 있는 날, 오늘까지) */
    total: number;
    /** 끝낸 날 적어 둔 걸린 시간 합 (분) */
    minutes: number;
    /** 한 주 결산: 월~일 칸마다 지켰는지 (null = 센 날이 아님) */
    days: (boolean | null)[];
}

/** 루틴이 아닌 할 일을 투두의 제목(## 업무 등)별로 센 것. 이름은 담지 않는다 */
export interface OtherGroup {
    /** 제목 (없으면 '그 밖의 일') */
    label: string;
    done: number;
    total: number;
    minutes: number;
}

export interface ReceiptData {
    period: ReceiptPeriod;
    /** 기간 이름 (하루결산·주간결산·월간결산) */
    title: string;
    /** 기간 표시 (2026.11.27 (금) · 11/23–11/29 · 2026년 11월) */
    rangeLabel: string;
    /** 영수증 번호 (#2026-D331 · #2026-W48 · #2026-M11) */
    orderNo: string;
    /** 바코드 아래 숫자 */
    stamp: string;
    routines: RoutineLine[];
    routineDone: number;
    routineTotal: number;
    /** 루틴이 아닌 최상위 할 일 (이름 없이 개수만) */
    otherDone: number;
    otherTotal: number;
    /** 그 할 일을 제목별로 나눈 것 (처음 나온 순서) */
    others: OtherGroup[];
    /** 끝낸 일에 적어 둔 걸린 시간 합 (분) */
    focusMinutes: number;
    /** 달성률 (하루는 그날, 주·월은 센 날의 평균). 센 날이 없으면 null */
    completion: number | null;
    /** 투두를 쓴 날 / 기간에서 오늘까지의 날 */
    activeDays: number;
    elapsedDays: number;
    /** 기상 시각 (하루는 그날, 주·월은 평균). 없으면 null */
    wake: string | null;
    /** 기간 마지막 날(또는 오늘)까지의 70%+ 연속 일수 */
    streak: number;
}

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

/** 기간의 첫날·마지막 날 (주는 월요일 시작) */
export const periodRange = (period: ReceiptPeriod, anchor: Date): { start: Date; end: Date } => {
    if (period === 'day') return { start: anchor, end: anchor };
    if (period === 'week') return { start: startOfWeek(anchor, { weekStartsOn: 1 }), end: endOfWeek(anchor, { weekStartsOn: 1 }) };
    return { start: startOfMonth(anchor), end: endOfMonth(anchor) };
};

/** ISO 주 번호 (영수증 번호용) */
const isoWeek = (d: Date): number => {
    const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    const day = t.getUTCDay() || 7;
    t.setUTCDate(t.getUTCDate() + 4 - day);
    const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
    return Math.ceil(((t.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
};

const dayOfYear = (d: Date): number =>
    Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - new Date(d.getFullYear(), 0, 1).getTime()) / 86400000) + 1;

/** 템플릿(매일 루틴)의 최상위 항목 이름 */
export const routineNames = (template: string): string[] => {
    const seen = new Set<string>();
    const names: string[] = [];
    for (const item of parseTodos(template)) {
        if (item.indent !== 0) continue;
        const key = taskKey(item.text);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        names.push(displayName(item.text));
    }
    return names;
};

/** 영수증에 찍을 이름: 시간·굵게·강조 표시를 뗀다 */
const displayName = (text: string): string =>
    text.replace(/\s*\((\d+h)?\s*(\d+m)?\)\s*$/, '').replace(/\*\*|==/g, '').replace(/\s*#q[1-4]\b/g, '').trim();

const minutesOf = (item: TodoItem): number => (item.checked && item.duration ? item.duration : 0);

type TaskNode = ReturnType<typeof buildTaskTree>[number];

/** 끝낸 비율. 직접 체크했으면 1, 하위 항목이 있으면 하위를 똑같이 나눠 (달성률 계산과 같은 방식) */
const doneShare = (node: TaskNode): number => {
    if (node.item.checked) return 1;
    if (node.children.length === 0) return 0;
    return node.children.reduce((s, c) => s + doneShare(c), 0) / node.children.length;
};

/**
 * 이 항목에 들인 시간 (분).
 * 항목에 시간을 적었으면 그 시간이 기준이다: 끝냈으면 전부, 하위 항목이 있으면 끝낸 비율만큼
 * (90분짜리에서 하위 둘 중 하나 했으면 45분). 적지 않았으면 하위 항목의 시간을 더한다.
 * 부모와 하위에 시간이 모두 적혀 있어도 두 번 세지 않는다.
 */
const nodeMinutes = (node: TaskNode): number => {
    const own = node.item.duration;
    if (own !== undefined) {
        if (node.item.checked) return own;
        return node.children.length > 0 ? own * doneShare(node) : 0;
    }
    return node.children.reduce((s, c) => s + nodeMinutes(c), 0);
};

/** 개수 표시: 정수는 그대로, 아니면 소수 한 자리 (1.5, 0.3) */
export const formatCount = (n: number): string =>
    Number.isInteger(n) ? String(n) : (Math.round(n * 10) / 10).toString();

export const OTHER_LABEL = '그 밖의 일';

/** 줄 번호 → 그 줄이 속한 제목 (## 업무 → '업무'). 제목이 없으면 null */
const headingsByLine = (content: string): (string | null)[] => {
    let current: string | null = null;
    return content.split('\n').map(line => {
        const h = line.match(/^#{1,6}\s+(.+?)\s*$/);
        if (h) current = h[1].replace(/\*\*|==/g, '').trim() || null;
        return current;
    });
};

/**
 * 영수증 데이터를 만든다.
 * @param days       기간 안팎의 날짜별 투두 (연속 기록 계산에 지난 날도 쓴다)
 * @param template   매일 루틴 템플릿
 * @param wakeByDate yyyy-MM-dd → 'HH:mm' 기상 시각
 * @param todayStr   논리적 오늘 (5시 기준). 이후 날짜는 세지 않는다
 */
export const buildReceipt = (
    period: ReceiptPeriod,
    anchor: Date,
    days: ReceiptDay[],
    template: string,
    wakeByDate: Record<string, string>,
    todayStr: string,
    now: Date = new Date(),
): ReceiptData => {
    const { start, end } = periodRange(period, anchor);
    const byDate = new Map(days.map(d => [d.date, d.content]));

    // 기간 안에서 오늘까지의 날짜
    const dates: string[] = [];
    for (let d = start; d <= end; d = addDays(d, 1)) {
        const s = format(d, 'yyyy-MM-dd');
        if (s > todayStr) break;
        dates.push(s);
    }

    const names = routineNames(template);
    const keys = names.map(taskKey);
    const routines: RoutineLine[] = names.map(name => ({ name, done: 0, total: 0, minutes: 0, days: [] }));
    const weekSlots = period === 'week' ? 7 : 0;
    routines.forEach(r => { r.days = Array(weekSlots).fill(null); });

    let otherDone = 0;
    let otherTotal = 0;
    const groups = new Map<string, OtherGroup>();
    let focusMinutes = 0;
    const rates: number[] = [];
    let activeDays = 0;

    dates.forEach(dateStr => {
        const content = byDate.get(dateStr) ?? '';
        const items = parseTodos(content);
        if (items.length === 0) return;
        const headings = headingsByLine(content);
        activeDays++;
        rates.push(calculateWeightedSummary(items).percentage);

        const top = items.filter(i => i.indent === 0);
        const slot = period === 'week' ? Math.round((new Date(`${dateStr}T12:00:00`).getTime() - new Date(format(start, 'yyyy-MM-dd') + 'T12:00:00').getTime()) / 86400000) : -1;
        const matched = new Set<number>();

        const nodes = new Map(buildTaskTree(items).map(n => [n.item.lineIndex, n]));
        keys.forEach((key, i) => {
            const item = top.find(t => !t.deferred && taskKey(t.text) === key);
            if (!item) return;
            matched.add(item.lineIndex);
            const r = routines[i];
            r.total++;
            if (item.checked) r.done++;
            const routineNode = nodes.get(item.lineIndex);
            r.minutes += routineNode ? nodeMinutes(routineNode) : minutesOf(item);
            if (slot >= 0) r.days[slot] = item.checked;
        });

        // 하위 항목이 있으면 끝낸 비율만큼 센다 (둘 중 하나 했으면 0.5건)
        for (const t of top) {
            if (matched.has(t.lineIndex) || (t.isExtra && !t.checked)) continue;   // 끝내지 않은 추가 항목은 계획이 아니다
            const node = nodes.get(t.lineIndex);
            const done = node ? doneShare(node) : (t.checked ? 1 : 0);
            otherTotal++;
            otherDone += done;
            const label = headings[t.lineIndex] ?? OTHER_LABEL;
            const g = groups.get(label) ?? { label, done: 0, total: 0, minutes: 0 };
            g.total++;
            g.done += done;
            g.minutes += node ? nodeMinutes(node) : minutesOf(t);
            groups.set(label, g);
        }
        focusMinutes += [...nodes.values()].reduce((s, n) => s + nodeMinutes(n), 0);
    });

    // 연속 기록: 기간 마지막 날(또는 오늘)까지
    const until = format(end, 'yyyy-MM-dd') < todayStr ? format(end, 'yyyy-MM-dd') : todayStr;
    const allRates: Record<string, number> = {};
    days.forEach(d => {
        if (d.date > until) return;
        const items = parseTodos(d.content);
        if (items.length > 0) allRates[d.date] = calculateWeightedSummary(items).percentage;
    });
    const streak = calculateStreak(allRates, until).current;

    // 기상: 하루는 그날, 주·월은 평균
    const wakes = dates.map(d => wakeByDate[d]).filter((w): w is string => !!w);
    let wake: string | null = null;
    if (wakes.length > 0) {
        const avg = Math.round(wakes.reduce((s, w) => {
            const [h, m] = w.split(':').map(Number);
            return s + h * 60 + m;
        }, 0) / wakes.length);
        wake = `${String(Math.floor(avg / 60)).padStart(2, '0')}:${String(avg % 60).padStart(2, '0')}`;
    }

    const y = format(anchor, 'yyyy');
    const title = period === 'day' ? '하루결산' : period === 'week' ? '주간결산' : '월간결산';
    const rangeLabel = period === 'day'
        ? `${format(anchor, 'yyyy.MM.dd')} (${WEEKDAYS[anchor.getDay()]})`
        : period === 'week'
            ? `${format(start, 'M/d')}–${format(end, 'M/d')}`
            : format(anchor, 'yyyy년 M월');
    const orderNo = period === 'day'
        ? `#${y}-D${String(dayOfYear(anchor)).padStart(3, '0')}`
        : period === 'week'
            ? `#${format(start, 'RRRR')}-W${String(isoWeek(start)).padStart(2, '0')}`
            : `#${y}-M${format(anchor, 'MM')}`;

    return {
        period,
        title,
        rangeLabel,
        orderNo,
        stamp: format(now, 'yyyy MMdd HHmm'),
        routines,
        routineDone: routines.reduce((s, r) => s + r.done, 0),
        routineTotal: routines.reduce((s, r) => s + r.total, 0),
        otherDone,
        otherTotal,
        others: [...groups.values()],
        focusMinutes,
        completion: rates.length > 0 ? Math.round(rates.reduce((a, b) => a + b, 0) / rates.length) : null,
        activeDays,
        elapsedDays: dates.length,
        wake,
        streak,
    };
};

/** 분 → '4h10m' */
export const formatMinutes = (m: number): string => {
    const h = Math.floor(m / 60);
    const r = Math.round(m % 60);
    if (h === 0) return `${r}m`;
    return r === 0 ? `${h}h` : `${h}h${r}m`;
};
