/** 옛 옵시디언 일간노트 검색 (앱에서 메모리로 찾는다) */
import type { ArchiveNote } from '../services/firestore';

export interface ArchiveHit {
    note: ArchiveNote;
    /** 본문에서 찾은 횟수 */
    count: number;
    /** 첫 번째로 찾은 곳 앞뒤 */
    snippet: string;
}

/** 찾는 말 위치 (대소문자 무시) */
const indexOfCI = (text: string, q: string, from = 0) => text.toLowerCase().indexOf(q, from);

/** 첫 번째로 찾은 곳 앞뒤 radius자를 한 줄로 */
export const makeSnippet = (rawText: string, query: string, radius = 40): string => {
    // 미리보기에는 제목·목록 기호를 뺀다 (## Journal → Journal)
    const text = rawText.replace(/^[ \t]*(#{1,6}|[-*]|\d+\.)\s+/gm, '');
    const q = query.trim().toLowerCase();
    const at = q ? indexOfCI(text, q) : -1;
    if (at < 0) return text.slice(0, radius * 2).replace(/\s+/g, ' ').trim();
    const start = Math.max(0, at - radius);
    const end = Math.min(text.length, at + q.length + radius);
    return `${start > 0 ? '…' : ''}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${end < text.length ? '…' : ''}`;
};

/** 제목(파일 이름)이나 본문에 찾는 말이 있는 노트. 최근 날짜가 먼저 */
export const searchArchive = (notes: ArchiveNote[], query: string): ArchiveHit[] => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const hits: ArchiveHit[] = [];
    for (const note of notes) {
        let count = 0;
        for (let i = indexOfCI(note.x, q); i >= 0; i = indexOfCI(note.x, q, i + q.length)) count++;
        if (count === 0 && !note.t.toLowerCase().includes(q)) continue;
        hits.push({ note, count, snippet: makeSnippet(note.x, q) });
    }
    return hits.sort((a, b) => (b.note.d || '0').localeCompare(a.note.d || '0'));
};

/** 글을 찾는 말 기준으로 나눈다 (강조 표시용) */
export const splitByQuery = (text: string, query: string): { text: string; hit: boolean }[] => {
    const q = query.trim();
    if (!q) return [{ text, hit: false }];
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return text.split(new RegExp(`(${escaped})`, 'gi'))
        .filter(part => part !== '')
        .map(part => ({ text: part, hit: part.toLowerCase() === q.toLowerCase() }));
};
