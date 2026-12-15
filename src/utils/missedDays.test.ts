import { describe, it, expect } from 'vitest';
import { countConditions, recentDates, reviewDays, todoDisplayLines, type ReviewMiss } from './missedDays';

const at = (s: string) => new Date(s);

// 평소(같은 요일 4주 이상이 없으므로 최근 4주) 하루에 끝내는 양이 60분이 되게 지난 기록을 깐다
const history: Record<string, string> = {};
for (let i = 1; i <= 10; i++) {
    const d = `2026-11-${String(i).padStart(2, '0')}`;
    history[d] = '- [x] 공부 (60m)';
}

describe('못 지킨 날의 조건', () => {
    const todos = {
        ...history,
        '2026-11-20': '- [x] 운동 (60m)\n- [ ] 보고서 (120m)\n- [ ] 정리 (60m)',   // 계획 240분, 33%
        '2026-11-21': '- [x] 공부 (60m)',                                         // 100%
    };
    const sleep = [
        { date: '2026-11-20', sleepTime: at('2026-11-20T01:40:00'), wakeTime: at('2026-11-20T09:30:00'), duration: 350 },
        { date: '2026-11-21', sleepTime: at('2026-11-20T23:50:00'), wakeTime: at('2026-11-21T07:30:00'), duration: 460 },
    ];
    const entries = [
        { timestamp: at('2026-11-20T15:00:00'), tags: ['#감정/불안한'] },
        { timestamp: at('2026-11-21T15:00:00'), tags: ['#감정/평온한'] },
    ];
    const misses: ReviewMiss[] = [
        { date: '2026-11-20', text: '운동', expected: 30, actual: 60, direction: 'over', reason: '' },
        { date: '2026-11-21', text: '공부', expected: 90, actual: 60, direction: 'under', reason: '' },
    ];
    const reviews = reviewDays(['2026-11-19', '2026-11-20', '2026-11-21'], todos, sleep, entries, misses);

    it('투두가 있던 날만, 70% 미만이면 못 지킨 날', () => {
        expect(reviews.map(r => [r.date, r.missed])).toEqual([['2026-11-20', true], ['2026-11-21', false]]);
    });

    it('계획량·늦은 취침·짧은 잠·늦은 기상·부정 감정·오래 걸린 일을 확인한다', () => {
        const [bad, good] = reviews;
        expect(bad.planned).toBe(240);
        expect(bad.typical).toBe(60);
        expect(bad.conditions).toEqual(['bigPlan', 'lateBed', 'shortSleep', 'lateWake', 'negEmotion', 'overran']);
        expect(bad.negEmotions).toEqual(['#감정/불안한']);
        expect(good.conditions).toEqual([]);
    });

    it('못 지킨 날·지킨 날로 나눠 세고, 직접 고른 이유도 함께', () => {
        const rows = countConditions(reviews, { '2026-11-20': ['schedule'] });
        expect(rows.find(r => r.id === 'bigPlan')).toMatchObject({ missed: 1, kept: 0 });
        expect(rows.find(r => r.id === 'reason:schedule')).toMatchObject({ label: '직접: 갑자기 일정이 생김', missed: 1, kept: 0 });
        expect(rows.every(r => r.missed + r.kept > 0)).toBe(true);
    });
});

describe('최근 날짜', () => {
    it('오늘 전까지 오래된 날부터', () => {
        expect(recentDates('2026-12-15', 3)).toEqual(['2026-12-12', '2026-12-13', '2026-12-14']);
    });
});

describe('그날 투두 보여 주기', () => {
    it('제목·끝낸 일·못 한 일·미룬 일, 내부 표식은 뺀다', () => {
        const content = '## 공부\n- [x] 자료구조 (60m) {eid:abc}\n\t- [ ] 연습문제\n- [>] 정리 {moved:2026-12-16}\n- [ ] + 산책\n그냥 메모';
        expect(todoDisplayLines(content)).toEqual([
            { kind: 'heading', text: '공부' },
            { kind: 'item', text: '자료구조 (60m)', indent: 0, state: 'done', movedTo: undefined, extra: false },
            { kind: 'item', text: '연습문제', indent: 1, state: 'open', movedTo: undefined, extra: false },
            { kind: 'item', text: '정리', indent: 0, state: 'deferred', movedTo: '2026-12-16', extra: false },
            { kind: 'item', text: '산책', indent: 0, state: 'open', movedTo: undefined, extra: true },
        ]);
    });
});
