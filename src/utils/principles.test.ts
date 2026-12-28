import { describe, it, expect } from 'vitest';
import { DEFAULT_PRINCIPLES, countChars, keptOn, principleWeeks, REFLECTION_MIN_CHARS, weeklyTargets, type PrincipleSources } from './principles';
import { quoteReflection } from './exportUtils';

describe('회고 글자 수', () => {
    it('앞뒤 공백은 빼고, 띄어쓰기·줄바꿈은 글자로 센다', () => {
        expect(countChars('  오늘은 좋았다\n내일도  ')).toBe(11);
    });

    it('이모지도 한 자', () => {
        expect(countChars('좋음😊')).toBe(3);
    });

    it('원칙 기준은 50자', () => {
        expect(REFLECTION_MIN_CHARS).toBe(50);
    });

    it('여러 줄 회고는 줄마다 인용 표시를 붙여 내보낸다', () => {
        expect(quoteReflection('첫 줄\n\n셋째 줄')).toBe('> 💬 첫 줄\n>\n> 셋째 줄');
    });
});

const [reflection, speaking, notes, writing] = DEFAULT_PRINCIPLES;
const today = '2026-11-28';

const src: PrincipleSources = {
    todos: {
        '2026-11-23': '- [x] 영어 스피킹 (1m)\n- [ ] 운동',
        '2026-11-24': '- [ ] 영어 스피킹 (1m)',
        '2026-11-26': '- [x] 영어 스피킹 (3m)',
    },
    reflections: {
        '2026-11-23': '가'.repeat(49),
        '2026-11-24': '가'.repeat(50),
    },
    notes: {
        cs: {
            '2026-11-23': { created: 1, edited: 0 },
            '2026-11-25': { created: 0, edited: 2 },
        },
        writing: {
            '2026-11-24': { created: 1, edited: 0 },
        },
    },
};

describe('그날 원칙을 지켰는지', () => {
    it('하루 회고: 50자 이상이어야 쓴 날 (49자는 아님)', () => {
        expect(keptOn(reflection, '2026-11-23', src, today)).toBe(false);
        expect(keptOn(reflection, '2026-11-24', src, today)).toBe(true);
    });

    it('루틴: 그날 투두의 그 루틴을 체크했는지, 루틴이 없던 날은 잴 수 없음', () => {
        expect(keptOn(speaking, '2026-11-23', src, today)).toBe(true);
        expect(keptOn(speaking, '2026-11-24', src, today)).toBe(false);
        expect(keptOn(speaking, '2026-11-25', src, today)).toBeNull();
    });

    it('메모: 그날 만들거나 고친 메모가 있으면', () => {
        expect(keptOn(notes, '2026-11-23', src, today)).toBe(true);
        expect(keptOn(notes, '2026-11-25', src, today)).toBe(true);
        expect(keptOn(notes, '2026-11-24', src, today)).toBe(false);
    });

    it('글쓰기는 문헌 메모·의견 묶음만 센다 (CS 메모와 섞이지 않음)', () => {
        expect(keptOn(writing, '2026-11-24', src, today)).toBe(true);
        expect(keptOn(writing, '2026-11-23', src, today)).toBe(false);
        expect(keptOn(notes, '2026-11-24', src, today)).toBe(false);
    });

    it('오늘 이후는 잴 수 없음', () => {
        expect(keptOn(notes, '2026-11-29', src, today)).toBeNull();
    });
});

describe('주별로 모으기', () => {
    it('월~일 칸과 지킨 날·잴 수 있던 날', () => {
        const [week] = principleWeeks(notes, new Date(2026, 10, 28), 1, src, today);
        expect(week.start).toBe('2026-11-23');
        expect(week.days).toEqual([true, false, true, false, false, false, null]);
        expect([week.kept, week.counted]).toEqual([2, 6]);
    });

    it('최근 주가 마지막에 온다', () => {
        const weeks = principleWeeks(speaking, new Date(2026, 10, 28), 3, src, today);
        expect(weeks.map(w => w.start)).toEqual(['2026-11-09', '2026-11-16', '2026-11-23']);
        expect(weeks[2].kept).toBe(2);
    });
});

describe('주간 목표 (지난주 실적에 맞춘다)', () => {
    const wk = (start: string, kept: number, counted = 7) => ({ start, days: [], kept, counted });

    it('처음엔 관찰, 다음 주는 지난주 지킨 날, 못 지키면 낮추고 지켜도 저절로 늘리지 않는다', () => {
        const t = weeklyTargets([wk('11-02', 0, 0), wk('11-09', 3), wk('11-16', 5), wk('11-23', 2), wk('11-30', 2)]);
        expect(t.map(w => [w.target, w.reason])).toEqual([
            [null, 'observe'],
            [null, 'observe'],
            [3, 'baseline'],
            [3, 'keep'],       // 지난주 5일 지켜도 목표는 3일 그대로
            [2, 'lowered'],    // 3일 목표에 2일 → 2일로
        ]);
        expect(t.map(w => w.met)).toEqual([null, null, true, false, true]);
    });

    it('직접 올린 주는 그 값, 다음 주는 그 값을 이어 간다', () => {
        const t = weeklyTargets([wk('a', 3), wk('b', 3), wk('c', 4), wk('d', 0, 0)], { c: 4 });
        expect(t.map(w => [w.target, w.reason])).toEqual([[null, 'observe'], [3, 'baseline'], [4, 'raised'], [4, 'keep']]);
    });

    it('지난주가 0일이면 목표 0일 (관찰만)', () => {
        const t = weeklyTargets([wk('a', 0), wk('b', 1)]);
        expect(t[1]).toMatchObject({ target: 0, reason: 'baseline', met: true });
    });

    it('시작 주 전은 목표 없이, 시작 주는 그 전 주 실적으로 (옛날 0일이 굳지 않게)', () => {
        const t = weeklyTargets([wk('2026-11-30', 0), wk('2026-12-07', 4), wk('2026-12-14', 1)], {}, '2026-12-14');
        expect(t.map(w => [w.target, w.reason])).toEqual([[null, 'observe'], [null, 'observe'], [4, 'baseline']]);
    });
});
