import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanNote, collectArchiveNotes, diaryNotes, extractDiaryRecords, groupArchive, noteDateOf, parseDynalistMonth, splitKakaoByDate, type ArchiveNote } from './obsidianArchive';

describe('파일 이름의 날짜', () => {
    it('yyyyMMdd로 시작하면 날짜, 아니면 null', () => {
        expect(noteDateOf('20240416화.md')).toBe('2024-04-16');
        expect(noteDateOf('20230418 농협 서류.md')).toBe('2023-04-18');
        expect(noteDateOf('2017.md')).toBeNull();
        expect(noteDateOf('20241399.md')).toBeNull();
    });
});

describe('글만 남기기', () => {
    it('frontmatter·코드 블록·주석·Serein 섹션을 뺀다', () => {
        const raw = [
            '---', 'date: 2024-04-16', '---', '## Journal', '오늘 걸었다.', '',
            '```dataviewjs', 'dv.table()', '```', '', '', '',
            '<!-- serein:start -->', '앱 기록', '<!-- serein:end -->',
            '<!-- 메모 -->', '## 몸/감정 상태', '편안함',
        ].join('\n');
        expect(cleanNote(raw)).toBe('## Journal\n오늘 걸었다.\n\n## 몸/감정 상태\n편안함');
    });
});

describe('모으기', () => {
    it('기준일까지의 날짜 노트와 옛 연도 노트, 카카오톡 대화는 날짜별로', () => {
        const root = mkdtempSync(join(tmpdir(), 'archive-'));
        try {
            mkdirSync(join(root, '2025년', '11월'), { recursive: true });
            mkdirSync(join(root, '2022년 이전'));
            mkdirSync(join(root, '2026년'));
            writeFileSync(join(root, '2025년', '11월', '20251115토.md'), '기준일 당일');
            writeFileSync(join(root, '2025년', '11월', '20251116일.md'), '기준일 다음 날');
            writeFileSync(join(root, '2022년 이전', '2017.md'), '2017년 기록');
            writeFileSync(join(root, '2022년 이전', '나 with KakaoTalk Chats 2022.md'), '나 with KakaoTalk Chats\nDate Saved : x\n\n--------------- 2022년 8월 30일 화요일 ---------------\n[나] [오전 8:11] 할 일 메모\n');
            writeFileSync(join(root, '2026년', '20260101목.md'), '올해');
            writeFileSync(join(root, '2025년', '11월', '20251101토.md'), '---\na: 1\n---\n');
            const notes = collectArchiveNotes(root, '2025-11-15');
            expect(notes.map(n => n.t).sort()).toEqual(['2017', '20251115토', '나 · 카카오톡']);
            expect(notes.find(n => n.t === '나 · 카카오톡')).toEqual({ d: '2022-08-30', t: '나 · 카카오톡', x: '[나] [오전 8:11] 할 일 메모' });
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });
});

describe('달별 묶기', () => {
    const note = (d: string, x: string): ArchiveNote => ({ d, t: d.replace(/-/g, ''), x });

    it('달별·날짜순, 날짜 없는 노트는 early', () => {
        const groups = groupArchive([note('2024-05-02', 'b'), note('2024-05-01', 'a'), { d: '', t: '2017', x: 'c' }, note('2023-12-31', 'z')]);
        expect(groups.map(g => g.key)).toEqual(['2023-12', '2024-05', 'early']);
        expect(groups[1].notes.map(n => n.d)).toEqual(['2024-05-01', '2024-05-02']);
    });

    it('크면 나누고, 내용이 같으면 지문도 같다', () => {
        const big = Array.from({ length: 5 }, (_, i) => note(`2024-06-0${i + 1}`, '가'.repeat(100)));
        const groups = groupArchive(big, 800);
        expect(groups.length).toBeGreaterThan(1);
        expect(groups.map(g => g.key)[1]).toBe('2024-06-2');
        expect(groups.flatMap(g => g.notes)).toHaveLength(5);
        expect(groupArchive(big, 800)[0].hash).toBe(groups[0].hash);
    });
});

describe('한 줄 일기 내보내기 풀기', () => {
    // 실제 2018.md처럼 줄바꿈 없이 이어 붙고, 같은 기록이 두 번 들어간 것도 있다
    const raw = '제목 줄\n'
        + '{"created_at":1529944705705,"date_key":"20180621","text":"내향성에 관한 글 올림.","type":200}'
        + '{"created_at":1530598576164,"date_key":"20180702","text":"월례조회 \\"제비\\" 뽑기 {당첨}됨.","type":200}'
        + '{"created_at":1530598576164,"date_key":"20180702","text":"월례조회 \\"제비\\" 뽑기 {당첨}됨.","type":200}\n'
        + '{"created_at":1530598620528,"date_key":"20180702","text":"저녁엔 산책.","type":200}'
        + '{"created_at":1,"date_key":"20180703",broken';

    it('객체를 꺼내고, 못 읽는 조각과 다른 글은 남긴다', () => {
        const { records, rest } = extractDiaryRecords(raw);
        expect(records.map(r => r.d)).toEqual(['2018-06-21', '2018-07-02', '2018-07-02', '2018-07-02']);
        expect(records[1].text).toBe('월례조회 "제비" 뽑기 {당첨}됨.');
        expect(rest).toBe('제목 줄\n\n{"created_at":1,"date_key":"20180703",broken');
    });

    it('날짜별 노트로 묶고 같은 글은 한 번만', () => {
        const notes = diaryNotes(extractDiaryRecords(raw).records, '2018');
        expect(notes).toEqual([
            { d: '2018-06-21', t: '2018 · 한 줄 일기', x: '내향성에 관한 글 올림.' },
            { d: '2018-07-02', t: '2018 · 한 줄 일기', x: '월례조회 "제비" 뽑기 {당첨}됨.\n\n저녁엔 산책.' },
        ]);
    });
});

describe('카카오톡 대화 나누기', () => {
    it('날짜 구분선마다 노트 하나, 구분선 앞 머리말은 버린다', () => {
        const raw = ['방 이름', 'Date Saved : 2023', '',
            '--------------- 2022년 8월 30일 화요일 ---------------', '[나] [오전 8:11] 첫 메시지', '[나] [오후 6:06] 둘째',
            '--------------- 2022년 9월 1일 목요일 -------------', '[나] [오전 9:00] 셋째', ''].join('\n');
        expect(splitKakaoByDate(raw, '나 · 카카오톡')).toEqual([
            { d: '2022-08-30', t: '나 · 카카오톡', x: '[나] [오전 8:11] 첫 메시지\n[나] [오후 6:06] 둘째' },
            { d: '2022-09-01', t: '나 · 카카오톡', x: '[나] [오전 9:00] 셋째' },
        ]);
    });
});

describe('Dynalist 백업', () => {
    it('사람 → 주차 → 날짜 → 할 일을 날짜별로, 사람별로 모은다', () => {
        const raw = ['가람', '\t1주', '\t\t3/1', '\t\t\t영어 필사', '\t\t\t\t10쪽', '\t\t3/2', '\t\t\t보고서',
            '나래', '\t1주', '\t\t3/1', '\t\t\t성경 읽기', ''].join('\n');
        expect(parseDynalistMonth(raw, 2022, 3, '오전중')).toEqual([
            { d: '2022-03-01', t: '오전중', x: '## 가람\n- 영어 필사\n  - 10쪽\n\n## 나래\n- 성경 읽기' },
            { d: '2022-03-02', t: '오전중', x: '## 가람\n- 보고서' },
        ]);
    });

    it('12월 파일의 1월 날짜는 다음 해', () => {
        const notes = parseDynalistMonth('가람\n\t5주\n\t\t1/2\n\t\t\t새해 계획', 2021, 12, '오전중');
        expect(notes[0].d).toBe('2022-01-02');
    });
});
