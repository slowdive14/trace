import { describe, it, expect } from 'vitest';
import { DEFAULT_MOODS, moodChoices, withMoods } from './moodInput';

describe('기분 칩 목록', () => {
    it('고른 것 먼저, 그다음 자주 쓴 것, 모자라면 기본값으로 채운다', () => {
        const list = moodChoices(['#감정/피곤한', '#감정/설레는'], ['#감정/설레는'], 4);
        expect(list).toEqual(['#감정/설레는', '#감정/피곤한', '#감정/평온한', '#감정/뿌듯한']);
    });

    it('기록이 없으면 기본값', () => {
        expect(moodChoices([], [])).toEqual(DEFAULT_MOODS);
    });

    it('고른 것이 많으면 limit를 넘어도 다 보인다', () => {
        const sel = ['#감정/a', '#감정/b', '#감정/c'];
        expect(moodChoices([], sel, 2)).toEqual(sel);
    });
});

describe('메모에 감정 붙이기', () => {
    it('메모 끝에 붙이고, 메모 없이 감정만도 된다', () => {
        expect(withMoods('점심 먹고 산책', ['#감정/평온한', '#감정/뿌듯한'])).toBe('점심 먹고 산책 #감정/평온한 #감정/뿌듯한');
        expect(withMoods('  ', ['#감정/피곤한'])).toBe('#감정/피곤한');
        expect(withMoods('그냥 메모', [])).toBe('그냥 메모');
    });

    it('이미 쓴 태그는 다시 붙이지 않는다 (앞부분만 같은 다른 태그와는 구분)', () => {
        expect(withMoods('#감정/불안한 회의 전', ['#감정/불안한'])).toBe('#감정/불안한 회의 전');
        expect(withMoods('#감정/불안한함 메모', ['#감정/불안한'])).toBe('#감정/불안한함 메모 #감정/불안한');
    });
});
