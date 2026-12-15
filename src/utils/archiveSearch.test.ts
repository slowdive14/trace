import { describe, it, expect } from 'vitest';
import { makeSnippet, searchArchive, splitByQuery } from './archiveSearch';

const notes = [
    { d: '2024-04-16', t: '20240416화', x: '## Journal\n오늘은 한강을 걸었다. 바람이 좋았다.\n한강 다리 아래에서 쉬었다.' },
    { d: '2023-05-01', t: '20230501월', x: '도서관에서 책을 읽었다.' },
    { d: '', t: '2017', x: '2017년에 한강 근처로 이사했다.' },
    { d: '2025-01-02', t: '20250102목', x: 'Hangang run, 5km' },
];

describe('옛 일간노트 검색', () => {
    it('본문에 있는 노트를 최근 날짜부터, 날짜 없는 옛 노트는 맨 뒤', () => {
        const hits = searchArchive(notes, '한강');
        expect(hits.map(h => h.note.t)).toEqual(['20240416화', '2017']);
        expect(hits[0].count).toBe(2);
    });

    it('대소문자는 가리지 않고, 파일 이름으로도 찾는다', () => {
        expect(searchArchive(notes, 'hangang').map(h => h.note.t)).toEqual(['20250102목']);
        expect(searchArchive(notes, '20230501').map(h => h.note.t)).toEqual(['20230501월']);
        expect(searchArchive(notes, '   ')).toEqual([]);
    });

    it('찾은 곳 앞뒤를 한 줄로 자른다', () => {
        const long = '가'.repeat(100) + ' 바다를 봤다 ' + '나'.repeat(100);
        const s = makeSnippet(long, '바다', 5);
        // 앞뒤 5자(공백 포함)만 남기고 한 줄로
        expect(s).toBe('…가가가가 바다를 봤다…');
    });

    it('강조할 부분을 나눈다 (특수 문자도 그대로 찾는다)', () => {
        expect(splitByQuery('C++ 공부, c++ 복습', 'c++')).toEqual([
            { text: 'C++', hit: true }, { text: ' 공부, ', hit: false }, { text: 'c++', hit: true }, { text: ' 복습', hit: false },
        ]);
    });
});
