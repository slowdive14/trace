import { describe, expect, it } from 'vitest';
import { detectCategoryByKeyword, extractAmountFromDescription, parseBatchExpenses } from './expenseClassifier';

describe('금액 읽기', () => {
    it.each([
        ['커피 1500', '커피', 1500],
        ['1500 커피', '커피', 1500],
        ['커피1500', '커피', 1500],
        ['책 12,000원', '책', 12000],
        ['책 -20000', '책', -20000],
        ['상담공간 서울청년 300000', '상담공간 서울청년', 300000],
        ['상담공간 (1~2월) 300000', '상담공간 (1~2월)', 300000],
        ['헬스장 4개월(12월 말까지) 104000', '헬스장 4개월(12월 말까지)', 104000],
        ['볼펜 2자루 3000', '볼펜 2자루', 3000],
        ['커피 4500 2잔', '커피 2잔', 4500],
    ])('%s', (input, description, amount) => {
        expect(extractAmountFromDescription(input)).toEqual({ description, amount });
    });

    it('금액이 없으면 null', () => {
        expect(extractAmountFromDescription('커피').amount).toBeNull();
        expect(extractAmountFromDescription('헬스장 (1~4월)').amount).toBeNull();
    });

    it('여러 줄도 같은 방식으로 읽는다', () => {
        expect(parseBatchExpenses('밥 9000\n상담공간 (1~2월) 300000').map(e => e.amount)).toEqual([9000, 300000]);
    });
});

describe('분류', () => {
    it.each([
        ['치과', '건강'], ['약국 병원', '건강'], ['헬스장', '건강'], ['gym 운동', '건강'], ['마라톤', '건강'],
        ['운동화', '패션/미용'],
        ['주차', '교통'], ['기차 서울', '교통'], ['KTX', '교통'],
        ['스터디카페', '공간 사용료'], ['상담공간 서울청년', '공간 사용료'],
        ['차', '커피/음료'], ['녹차', '커피/음료'], ['카페', '커피/음료'], ['밥 9000', '식사'], ['순대국 밥', '식사'], ['순대', '간식'],
    ])('%s → %s', (input, category) => {
        expect(detectCategoryByKeyword(input)).toBe(category);
    });

    it('모르는 말은 null', () => {
        expect(detectCategoryByKeyword('우산')).toBeNull();
    });
});
