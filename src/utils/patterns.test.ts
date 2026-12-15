import { describe, it, expect } from 'vitest';
import { baselineOf, dayFacts, describeFinding, emotionPatterns, formatClock, type DayFacts } from './patterns';

const at = (s: string) => new Date(s);

describe('하루 관찰 사실', () => {
    it('투두 달성률·미룬 항목·기상·그날 밤 취침·감정 (새벽 기록은 전날)', () => {
        const [d] = dayFacts(
            ['2026-12-01'],
            { '2026-12-01': '- [x] 운동\n- [ ] 공부\n- [>] 정리 {moved:2026-12-02}' },
            [
                { timestamp: at('2026-12-01T21:00:00'), tags: ['#감정/불안한'] },
                { timestamp: at('2026-12-02T02:00:00'), tags: ['#감정/피곤한'] },
                { timestamp: at('2026-12-02T09:00:00'), tags: ['#감정/평온한'] },
            ],
            [
                { date: '2026-12-01', wakeTime: at('2026-12-01T07:40:00') },
                { date: '2026-12-02', sleepTime: at('2026-12-02T00:30:00') },
            ],
        );
        expect(d.deferred).toBe(1);
        expect(d.completion).not.toBeNull();
        expect(d.wake).toBe(7 * 60 + 40);
        expect(formatClock(d.bed!, true)).toBe('00:30');
        expect(d.emotions.sort()).toEqual(['#감정/불안한', '#감정/피곤한']);
    });
});

const day = (date: string, over: Partial<DayFacts>): DayFacts => ({ date, completion: 80, deferred: 0, wake: 450, bed: 720, emotions: [], ...over });

describe('기준선', () => {
    it('투두가 있던 날의 평균, 미룬 합, 자주 기록한 감정', () => {
        const b = baselineOf([
            day('1', { completion: 60, deferred: 2, emotions: ['#감정/불안한'] }),
            day('2', { completion: 100, emotions: ['#감정/불안한', '#감정/평온한'] }),
            day('3', { completion: null, wake: null, bed: null }),
        ]);
        expect(b).toMatchObject({ completion: 80, todoDays: 2, deferred: 2, wake: 450 });
        expect(b.emotions).toEqual([{ tag: '#감정/불안한', days: 2 }, { tag: '#감정/평온한', days: 1 }]);
    });
});

describe('감정과 함께 나타난 것', () => {
    const facts = [
        ...['1', '2', '3'].map(d => day(d, { completion: 40, deferred: 3, wake: 540, emotions: ['#감정/불안한'] })),
        ...['4', '5', '6', '7'].map(d => day(d, { completion: 85, deferred: 0, wake: 530 })),
    ];

    it('양쪽 3일 이상이고 차이가 기준보다 클 때만 낸다', () => {
        const [p] = emotionPatterns(facts);
        expect(p.tag).toBe('#감정/불안한');
        expect(p.days).toBe(3);
        // 기상 차이 10분은 기준(30분)보다 작아서 빠진다
        expect(p.findings.map(f => f.metric)).toEqual(['completion', 'deferred']);
        expect(describeFinding(p.findings[0])).toBe('투두 달성률 40% (다른 날 85%)');
    });

    it('기록한 날이 적으면 내지 않는다', () => {
        expect(emotionPatterns(facts.slice(1))).toEqual([]);
    });
});
