import { describe, it, expect } from 'vitest';
import { applyBookPlans, bookLineText, bookMark, planBook, planBooks, shortBookTitle, type ReadingBook } from './bookPlan';
import { parseTodos } from './todoUtils';
import { pageCount } from './taskEstimate';

const DAY = '2026-12-30';
const essais = (extra: Partial<ReadingBook> = {}): ReadingBook => ({
    id: 'e1', title: '에세 1', status: 'reading', totalPages: 573, targetDate: '2027-01-11',
    readingHistory: { '2026-12-29': 52 }, minutesPerPage: 1.6, ...extra,
});
const plan = (extra?: Partial<ReadingBook>) => planBook(essais(extra), DAY)!;

describe('planBook', () => {
    it('어제 못 읽은 몫은 오늘로 넘어온다 (북러닝과 같은 셈)', () => {
        const book = essais({
            totalPages: 519, targetResetDate: '2026-12-31', resetPageCount: 152,
            readingHistory: { '2026-12-30': 152, '2026-12-31': 21 },
        });
        expect(planBook(book, '2027-01-01')).toMatchObject({ pages: 47, endPage: 220, done: false });
        expect(planBook({ ...book, readingHistory: { ...book.readingHistory, '2027-01-01': 47 } }, '2027-01-01')!.done).toBe(true);
    });

    it('북러닝과 같은 하루 몫과 시간을 낸다', () => {
        expect(plan()).toMatchObject({ pages: 44, endPage: 96, minutes: 70, done: false });
    });

    it('읽는 도중에도 몫은 그대로고, 채우면 끝난 것으로 본다', () => {
        expect(plan({ readingHistory: { '2026-12-29': 52, [DAY]: 20 } })).toMatchObject({ pages: 44, done: false });
        expect(plan({ readingHistory: { '2026-12-29': 52, [DAY]: 44 } })).toMatchObject({ pages: 44, done: true });
        // 새벽(북러닝에서는 다음 날)에 읽은 것도 아직 오늘 몫이다
        expect(plan({ readingHistory: { '2026-12-29': 52, '2026-12-31': 44 } }).done).toBe(true);
    });

    it('전자책 쪽수로 보는 책은 전자책 쪽으로 낸다', () => {
        expect(plan({ pageMode: 'ebook', ebookTotalPages: 1146 })).toMatchObject({ pages: 88, endPage: 192, minutes: 70 });
    });

    it('목표일이 없거나 지났거나, 멈춘 책은 없다', () => {
        expect(planBooks([
            essais({ targetDate: null }), essais({ targetDate: '2026-12-01' }), essais({ status: 'paused' }),
            essais({ status: 'want' }), essais({ readingHistory: { '2026-12-01': 573 } }),
        ], DAY)).toEqual([]);
    });
});

describe('bookLineText', () => {
    it('Trace가 시간과 쪽수를 읽을 수 있는 모양이다', () => {
        const [item] = parseTodos(`- [ ] ${bookLineText(plan())}`);
        expect(item.duration).toBe(70);
        expect(pageCount(item.text)).toBe(44);
        expect(bookLineText(plan({ minutesPerPage: null }))).toBe('📖 에세 1 44쪽 (96쪽까지)');
    });
    it('부제를 뗀다', () => expect(shortBookTitle('권력과 진보 - 기술과 번영')).toBe('권력과 진보'));
});

describe('applyBookPlans', () => {
    const line = `- [ ] ${bookLineText(plan())}`;
    const mark = bookMark('e1');

    it('한 번만 넣고, 지우면 다시 넣지 않는다', () => {
        const first = applyBookPlans('- [ ] 운동', [plan()], []);
        expect(first.content).toBe(`- [ ] 운동\n${line}`);
        expect(first.marks).toEqual([mark]);
        expect(applyBookPlans(first.content, [plan()], [mark])).toMatchObject({ content: first.content, added: [], marks: [] });
        expect(applyBookPlans('- [ ] 운동', [plan()], [mark]).content).toBe('- [ ] 운동');
    });

    it('빈 목록에도 앞에 빈 줄 없이 넣는다', () => {
        expect(applyBookPlans('', [plan()], []).content).toBe(line);
    });

    it('북러닝에서 몫을 채우면 체크하고, 풀지는 않는다', () => {
        const done = plan({ readingHistory: { '2026-12-29': 52, [DAY]: 44 } });
        const checked = line.replace('[ ]', '[x]');
        expect(applyBookPlans(line, [done], [mark]).content).toBe(checked);
        expect(applyBookPlans(checked, [plan()], [mark]).content).toBe(checked);
    });

    it('목표가 바뀌면 분량만 고치고 태그는 남긴다. 직접 고친 줄과 미룬 줄은 두고 본다', () => {
        const later = plan({ targetDate: '2027-01-23' });
        expect(applyBookPlans(`${line} #q2`, [later], [mark]).content).toBe(`- [ ] ${bookLineText(later)} #q2`);
        const mine = '- [ ] 📖 에세 1 조금만';
        expect(applyBookPlans(mine, [later], [mark]).content).toBe(mine);
        const moved = line.replace('[ ]', '[>]');
        expect(applyBookPlans(moved, [later], [mark]).content).toBe(moved);
    });

    it("'에세 1'과 '에세 10'을 헷갈리지 않는다", () => {
        const ten = '- [ ] 📖 에세 10 5쪽 (5쪽까지)';
        expect(applyBookPlans(ten, [plan()], []).content).toBe(`${ten}\n${line}`);
    });

    it('완독한 책은 있던 줄만 체크한다', () => {
        const finished = plan({ status: 'completed', readingHistory: { '2026-12-29': 52, [DAY]: 521 } });
        expect(applyBookPlans(line, [finished], [mark]).content).toContain('[x]');
        expect(applyBookPlans('- [ ] 운동', [finished], []).added).toEqual([]);
    });
});
