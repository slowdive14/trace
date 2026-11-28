import { describe, it, expect } from 'vitest';
import { buildReceipt, routineNames, formatMinutes, formatCount, type ReceiptDay } from './receipt';

const template = [
    '## 매일',
    '- [ ] 운동 (40m)',
    '- [ ] 독서',
    '- [ ] **일기**',
].join('\n');

const day = (date: string, lines: string[]): ReceiptDay => ({ date, content: lines.join('\n') });

describe('매일 루틴 이름', () => {
    it('템플릿의 최상위 항목만, 시간·강조 표시는 떼고', () => {
        expect(routineNames(template)).toEqual(['운동', '독서', '일기']);
    });
});

describe('하루 결산', () => {
    const days = [
        day('2026-11-27', [
            '- [x] 운동 (35m)',
            '- [x] 독서 (20m)',
            '- [ ] 일기',
            '- [x] 고객 상담 보고서 (110m)',
            '- [ ] 장보기',
            '- [ ] +갑자기 생긴 일',
        ]),
    ];
    const r = buildReceipt('day', new Date(2026, 10, 27), days, template, { '2026-11-27': '07:52' }, '2026-11-27');

    it('루틴은 이름과 이행 여부, 걸린 시간', () => {
        expect(r.routines.map(x => [x.name, x.done, x.total, x.minutes])).toEqual([
            ['운동', 1, 1, 35], ['독서', 1, 1, 20], ['일기', 0, 1, 0],
        ]);
        expect([r.routineDone, r.routineTotal]).toEqual([2, 3]);
    });

    it('루틴이 아닌 일은 이름 없이 개수만 (끝내지 않은 추가 항목은 빼고)', () => {
        expect([r.otherDone, r.otherTotal]).toEqual([1, 2]);
        expect(JSON.stringify(r)).not.toContain('고객 상담');
    });

    it('걸린 시간 합, 달성률, 기상', () => {
        expect(r.focusMinutes).toBe(165);
        expect(r.completion).not.toBeNull();
        expect(r.wake).toBe('07:52');
        expect(r.title).toBe('하루결산');
        expect(r.rangeLabel).toBe('2026.11.27 (금)');
        expect(r.orderNo).toBe('#2026-D331');
    });
});

describe('한 주 결산', () => {
    // 11/23(월) ~ 11/29(일), 오늘은 11/27(금)
    const days = [
        day('2026-11-23', ['- [x] 운동', '- [x] 독서', '- [x] 일기']),
        day('2026-11-24', ['- [ ] 운동', '- [x] 독서', '- [x] 일기']),
        day('2026-11-26', ['- [x] 운동', '- [ ] 독서']),
        day('2026-11-27', ['- [x] 운동', '- [x] 독서', '- [x] 일기']),
        day('2026-11-29', ['- [ ] 운동']),   // 아직 오지 않은 날
    ];
    const r = buildReceipt('week', new Date(2026, 10, 27), days, template, { '2026-11-23': '07:40', '2026-11-27': '08:00' }, '2026-11-27');

    it('요일 칸마다 지켰는지 (기록 없는 날·오지 않은 날은 빈칸)', () => {
        expect(r.routines[0].days).toEqual([true, false, null, true, true, null, null]);
        expect(r.routines[2].days).toEqual([true, true, null, null, true, null, null]);
    });

    it('센 날과 기간', () => {
        expect(r.activeDays).toBe(4);
        expect(r.elapsedDays).toBe(5);
        expect(r.rangeLabel).toBe('11/23–11/29');
        expect(r.orderNo).toBe('#2026-W48');
        expect(r.wake).toBe('07:50');
    });
});

describe('한 달 결산', () => {
    it('루틴별로 지킨 날 / 센 날', () => {
        const days = [
            day('2026-11-01', ['- [x] 운동']),
            day('2026-11-02', ['- [ ] 운동']),
            day('2026-11-03', ['- [x] 운동']),
        ];
        const r = buildReceipt('month', new Date(2026, 10, 15), days, template, {}, '2026-11-27');
        expect([r.routines[0].done, r.routines[0].total]).toEqual([2, 3]);
        expect(r.orderNo).toBe('#2026-M11');
        expect(r.wake).toBeNull();
    });
});

describe('시간 표시', () => {
    it('분을 시간·분으로', () => {
        expect(formatMinutes(250)).toBe('4h10m');
        expect(formatMinutes(120)).toBe('2h');
        expect(formatMinutes(45)).toBe('45m');
    });
});

describe('그 밖의 일은 투두 제목별로 (이름은 담지 않는다)', () => {
    const days = [
        day('2026-11-27', [
            '## 💻 업무',
            '- [x] 고객 상담 보고서 (110m)',
            '- [ ] 메일 답장',
            '## 🎯 개인',
            '- [x] 운동 (35m)',
            '- [x] 장보기',
        ]),
        day('2026-11-26', [
            '- [x] 제목 없는 일',
            '## 💻 업무',
            '- [x] 회의 준비 (30m)',
        ]),
    ];

    it('하루: 제목별 개수와 걸린 시간, 루틴은 빼고', () => {
        const r = buildReceipt('day', new Date(2026, 10, 27), days, template, {}, '2026-11-27');
        expect(r.others).toEqual([
            { label: '💻 업무', done: 1, total: 2, minutes: 110 },
            { label: '🎯 개인', done: 1, total: 1, minutes: 0 },
        ]);
        expect(JSON.stringify(r.others)).not.toContain('보고서');
    });

    it('한 주: 같은 제목끼리 합치고, 제목 없는 일은 "그 밖의 일"', () => {
        const r = buildReceipt('week', new Date(2026, 10, 27), days, template, {}, '2026-11-27');
        expect(r.others.map(g => [g.label, g.done, g.total])).toEqual([
            ['그 밖의 일', 1, 1], ['💻 업무', 2, 3], ['🎯 개인', 1, 1],
        ]);
    });
});

describe('하위 항목은 끝낸 비율만큼 센다', () => {
    const days = [
        day('2026-11-27', [
            '## 공부',
            '- [ ] 자료구조 기출 2개년도 (60m)',
            '  - [x] 1 (30m)',
            '  - [ ] 2',
            '- [ ] ifs 한 챕터 (60m)',
            '- [x] 회기 리뷰 (80m)',
        ]),
    ];
    const r = buildReceipt('day', new Date(2026, 10, 27), days, template, {}, '2026-11-27');

    it('둘 중 하나 했으면 0.5건', () => {
        // 자료구조 60분 × 0.5 = 30분 (하위의 30분은 부모 시간 안에 있으니 따로 더하지 않는다) + 회기 리뷰 80분
        expect(r.others).toEqual([{ label: '공부', done: 1.5, total: 3, minutes: 110 }]);
        expect(r.focusMinutes).toBe(110);
        expect(r.otherDone).toBe(1.5);
    });

    it('정수는 그대로, 아니면 소수 한 자리', () => {
        expect(formatCount(2)).toBe('2');
        expect(formatCount(1.5)).toBe('1.5');
        expect(formatCount(1 / 3)).toBe('0.3');
    });
});

describe('시간을 적은 부모는 하위를 끝낸 비율만큼 시간이 든다', () => {
    it('90분짜리에서 하위 둘 중 하나 했으면 45분', () => {
        const days = [day('2026-11-27', ['- [ ] 보고서 1 (90m)', '  - [x] 1', '  - [ ] 2', '- [x] 회기리뷰 (75m)'])];
        const r = buildReceipt('day', new Date(2026, 10, 27), days, template, {}, '2026-11-27');
        expect(r.others[0].minutes).toBe(120);
        expect(r.focusMinutes).toBe(120);
    });

    it('부모에 시간이 없으면 하위에 적은 시간을 더한다', () => {
        const days = [day('2026-11-27', ['- [ ] 보고서', '  - [x] 1 (20m)', '  - [ ] 2 (30m)'])];
        const r = buildReceipt('day', new Date(2026, 10, 27), days, template, {}, '2026-11-27');
        expect(r.others[0].minutes).toBe(20);
        expect(r.focusMinutes).toBe(20);
    });
});
