import { describe, it, expect } from 'vitest';
import { recentPeriods } from './receiptShelf';

const today = new Date(2026, 11, 29);   // 화요일

describe('지난 영수증 목록', () => {
    it('하루: 오늘부터 거슬러, 보고 있는 날을 표시한다', () => {
        const list = recentPeriods('day', new Date(2026, 11, 27), today, '2026-01-01');
        expect(list).toHaveLength(12);
        expect(list[0]).toMatchObject({ start: '2026-12-29', label: '12/29 (화)', selected: false });
        expect(list.filter(p => p.selected).map(p => p.start)).toEqual(['2026-12-27']);
    });

    it('한 주·한 달: 기간의 첫날과 마지막 날', () => {
        expect(recentPeriods('week', today, today, '2026-01-01')[1]).toMatchObject({ start: '2026-12-21', end: '2026-12-27', label: '12/21–12/27' });
        // 31일에서 거슬러도 달을 건너뛰지 않는다
        expect(recentPeriods('month', today, new Date(2026, 11, 31), '2026-10-05').map(p => p.label)).toEqual(['2026.12', '2026.11', '2026.10']);
    });

    it('첫 기록보다 앞선 기간은 넣지 않는다', () => {
        expect(recentPeriods('day', today, today, '2026-12-27').map(p => p.start)).toEqual(['2026-12-29', '2026-12-28', '2026-12-27']);
    });

    it('옛날 영수증을 보면 그것이 든 묶음으로 넘어간다', () => {
        const list = recentPeriods('day', new Date(2026, 11, 15), today, '2026-01-01');   // 14일 전 → 둘째 묶음
        expect(list[0].start).toBe('2026-12-17');
        expect(list.find(p => p.selected)?.start).toBe('2026-12-15');
    });

    it('앞날을 보고 있으면 첫 묶음 그대로, 표시는 없다', () => {
        const list = recentPeriods('day', new Date(2026, 11, 31), today, '2026-01-01');
        expect(list[0].start).toBe('2026-12-29');
        expect(list.some(p => p.selected)).toBe(false);
    });
});
