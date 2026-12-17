/**
 * 일상 탭 입력창의 기분 칩: 자주 쓰는 감정을 한 줄로 펼쳐 여러 개 누르고,
 * 메모는 원래 입력창에 쓴 채로 한 번에 보낸다 (예전에는 고르기 창 → 메모 창 두 단계였다).
 */

/** 기록이 적을 때 채워 넣을 감정 (긍정·부정·에너지가 고루 섞이게) */
export const DEFAULT_MOODS = [
    '#감정/평온한', '#감정/피곤한', '#감정/뿌듯한', '#감정/불안한',
    '#감정/기쁜', '#감정/답답한', '#감정/감사한', '#감정/짜증나는',
];

/** 칩 줄에 보일 감정: 고른 것 → 자주·최근 쓴 것 → 기본값 순으로 겹치지 않게 limit개 (고른 것은 넘어도 다 보인다) */
export const moodChoices = (quick: string[], selected: string[], limit = 8): string[] => {
    const rest = [...quick, ...DEFAULT_MOODS].filter(t => !selected.includes(t));
    const unique = [...new Set(rest)];
    return [...selected, ...unique.slice(0, Math.max(0, limit - selected.length))];
};

/** 메모 끝에 고른 감정 태그를 붙인다. 메모에 이미 있는 태그는 다시 붙이지 않는다 */
export const withMoods = (content: string, moods: string[]): string => {
    const text = content.trim();
    const add = moods.filter(t => !new RegExp(`(^|\\s)${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=\\s|$)`).test(text));
    return [text, ...add].filter(Boolean).join(' ');
};
