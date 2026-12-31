/** 영수증의 모양과 옵션 (결산 영수증·인증 이미지가 함께 쓴다) */
import { getEmotionName } from './emotionTags';
import type { ReceiptPeriod } from './receipt';

/** 종이: 새 감열지, 바랜 감열지(회백), 갱지(회청) */
export const PAPERS = {
    fresh: { label: '새 종이', paper: '#FBFAF7', ink: '#262624', aged: false },
    faded: { label: '바랜 종이', paper: '#ECEAE4', ink: '#4D4A45', aged: true },
    newsprint: { label: '갱지', paper: '#E1E0DA', ink: '#3D434B', aged: true },
} as const;
export type PaperKey = keyof typeof PAPERS;

/** 영수증 뒤 배경 (이미지에도 함께 저장된다) */
export const BACKDROPS = ['#F4C0D1', '#B5D4F4', '#9FE1CB', '#F5C4B3', '#CECBF6', '#D3D1C7', '#2C2C2A'];

/** 배경마다 어울리는 강조색 (같은 계열의 짙은 색). 달성률을 찍는다 */
const ACCENTS: Record<string, string> = {
    '#F4C0D1': '#9B3F5E',
    '#B5D4F4': '#2F5F94',
    '#9FE1CB': '#1F6E5A',
    '#F5C4B3': '#A34E33',
    '#CECBF6': '#544C9E',
    '#D3D1C7': '#5B564A',
    '#2C2C2A': '#2C2C2A',
};

export interface ReceiptOptions {
    showTime: boolean;
    showOthers: boolean;
    showWake: boolean;
    showStreak: boolean;
    showDays: boolean;
    /** 고른 기분을 영수증에 찍을지 (꺼도 일상 탭 감정 기록은 남는다) */
    showMood: boolean;
    paper: PaperKey;
    backdrop: string;
}

const DEFAULT_OPTIONS: ReceiptOptions = {
    showTime: false, showOthers: true, showWake: true, showStreak: true, showDays: true, showMood: true,
    paper: 'faded', backdrop: BACKDROPS[0],
};
export const OPTIONS_KEY = 'receiptOptions';

export const loadOptions = (): ReceiptOptions => {
    try {
        const raw = localStorage.getItem(OPTIONS_KEY);
        return raw ? { ...DEFAULT_OPTIONS, ...JSON.parse(raw) } : DEFAULT_OPTIONS;
    } catch {
        return DEFAULT_OPTIONS;
    }
};

export const accentOf = (o: ReceiptOptions): string => ACCENTS[o.backdrop] ?? PAPERS[o.paper].ink;

export const THANKS: Record<ReceiptPeriod, string> = { day: 'DAY', week: 'WEEK', month: 'MONTH' };
export const streakLabel = (n: number) => `${n} ${n === 1 ? 'DAY' : 'DAYS'}`;
export const moodLabel = (tags: string[]) => tags.map(getEmotionName).join(' · ');

/** 영수증 번호로 늘 같은 바코드를 만든다 */
export const barcode = (seed: string): number[] => {
    let s = [...seed].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 2147483647, 7);
    return Array.from({ length: 44 }, () => {
        s = (s * 1103515245 + 12345) % 2147483648;
        return 1 + (s % 3);
    });
};
