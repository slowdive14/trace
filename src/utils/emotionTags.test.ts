import { describe, it, expect } from 'vitest';
import { allEmotionTags, findEmotionByTag, searchEmotions, emotionsByQuadrant, analyzeEmotionsInText } from './emotionTags';

describe('감정 어휘 목록', () => {
    it('태그가 겹치지 않고, 모두 #감정/ 뒤에 공백 없는 한 단어다', () => {
        const tags = allEmotionTags.map(e => e.tag);
        expect(new Set(tags).size).toBe(tags.length);
        for (const t of tags) expect(t).toMatch(/^#감정\/[^\s#]+$/);
    });

    it('모든 감정에 이모지·뜻·사분면이 있다', () => {
        for (const e of allEmotionTags) {
            expect(e.emoji, e.tag).not.toBe('🏷️');
            expect(e.meaning.length, e.tag).toBeGreaterThan(3);
            expect(Object.keys(emotionsByQuadrant)).toContain(e.quadrant);
        }
    });

    it('자주 쓰는 말이 들어 있고 결이 맞게 분류된다', () => {
        expect(findEmotionByTag('#감정/속상한')?.quadrant).toBe('lowNegative');
        expect(findEmotionByTag('#감정/행복한')?.quadrant).toBe('highPositive');
        expect(findEmotionByTag('#감정/위로받은')?.group).toBe('연결·인정');
        expect(findEmotionByTag('#감정/부담스러운')?.group).toBe('압박·부담');
        expect(findEmotionByTag('#감정/먹먹한')?.quadrant).toBe('complex');
    });

    it('동의어로도 찾을 수 있다 (번아웃 → 지친)', () => {
        expect(searchEmotions('번아웃').map(e => e.tag)).toContain('#감정/지친');
        expect(searchEmotions('빡침').map(e => e.tag)).toContain('#감정/열받는');
    });

    it('글 속 새 태그도 긍·부정으로 나뉜다', () => {
        const r = analyzeEmotionsInText('오늘 #감정/기쁜 하루였지만 #감정/지친');
        expect(r.positive.map(e => e.tag)).toEqual(['#감정/기쁜']);
        expect(r.negative.map(e => e.tag)).toEqual(['#감정/지친']);
    });
});
