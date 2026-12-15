/**
 * 옵시디언 일간노트 보관함: Serein을 쓰기 전 기록을 앱에서 검색할 수 있게 올린다.
 *
 * - 대상: 일간노트 폴더의 날짜 노트(yyyyMMdd…) 중 기준일까지, '2022년 이전' 폴더의 연도별 노트
 * - 정리: frontmatter·코드 블록(dataview 등)·HTML 주석·Serein 섹션을 빼고 글만 남긴다
 * - 묶음: 달별 문서(yyyy-MM), 날짜 없는 옛 노트는 'early'. 문서 하나가 너무 크면 나눈다
 * - 지문(hash)으로 바뀐 묶음만 다시 올린다
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export interface ArchiveNote {
    /** yyyy-MM-dd (날짜 없는 옛 노트는 '') */
    d: string;
    /** 파일 이름 (.md 뺌) */
    t: string;
    /** 정리한 본문 */
    x: string;
}

export interface ArchiveGroup {
    key: string;
    notes: ArchiveNote[];
    hash: string;
}

/** 파일 이름 맨 앞의 yyyyMMdd → yyyy-MM-dd */
export const noteDateOf = (name: string): string | null => {
    const m = name.normalize('NFC').match(/^(\d{4})(\d{2})(\d{2})/);
    if (!m) return null;
    const [, y, mo, d] = m;
    if (+mo < 1 || +mo > 12 || +d < 1 || +d > 31) return null;
    return `${y}-${mo}-${d}`;
};

/** 글만 남긴다 */
export const cleanNote = (raw: string): string =>
    raw
        .normalize('NFC')
        .replace(/\r\n/g, '\n')
        .replace(/^---\n[\s\S]*?\n---\n?/, '')
        .replace(/<!-- serein:start -->[\s\S]*?<!-- serein:end -->/g, '')
        .replace(/^```[\s\S]*?^```[^\n]*$/gm, '')
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/[ \t]+$/gm, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();

export interface DiaryRecord {
    /** yyyy-MM-dd */
    d: string;
    text: string;
    createdAt: number;
}

/**
 * 옛 연도 노트(2017.md 등)에 붙어 있는 한 줄 일기 앱 내보내기를 꺼낸다.
 * {"created_at":…,"date_key":"20180621","text":"…","type":200} 가 줄바꿈 없이 이어 붙어 있다.
 * 따옴표 안의 중괄호에 속지 않게 글자 단위로 객체 끝을 찾고, 못 읽는 조각은 글로 남긴다.
 */
export const extractDiaryRecords = (text: string): { records: DiaryRecord[]; rest: string } => {
    const records: DiaryRecord[] = [];
    let rest = '';
    let i = 0;
    while (i < text.length) {
        const start = text.indexOf('{"created_at"', i);
        if (start < 0) { rest += text.slice(i); break; }
        rest += text.slice(i, start);
        // 객체 끝 찾기 (문자열 안의 괄호·이스케이프는 건너뛴다)
        let depth = 0, inStr = false, end = -1;
        for (let j = start; j < text.length; j++) {
            const c = text[j];
            if (inStr) {
                if (c === '\\') j++;
                else if (c === '"') inStr = false;
            } else if (c === '"') inStr = true;
            else if (c === '{') depth++;
            else if (c === '}' && --depth === 0) { end = j; break; }
        }
        if (end < 0) { rest += text.slice(start); break; }
        try {
            const o = JSON.parse(text.slice(start, end + 1)) as { created_at?: number; date_key?: string; text?: string };
            const dk = o.date_key ?? '';
            if (/^\d{8}$/.test(dk) && typeof o.text === 'string') {
                records.push({ d: `${dk.slice(0, 4)}-${dk.slice(4, 6)}-${dk.slice(6, 8)}`, text: o.text.trim(), createdAt: o.created_at ?? 0 });
            } else {
                rest += text.slice(start, end + 1);
            }
        } catch {
            rest += text.slice(start, end + 1);
        }
        i = end + 1;
    }
    return { records, rest: rest.replace(/\n{3,}/g, '\n\n').trim() };
};

/** 한 줄 일기를 날짜별 노트로. 같은 글이 두 번 들어간 것은 하나만 남긴다 */
export const diaryNotes = (records: DiaryRecord[], source: string): ArchiveNote[] => {
    const byDate = new Map<string, DiaryRecord[]>();
    for (const r of records) {
        if (!r.text) continue;
        (byDate.get(r.d) ?? byDate.set(r.d, []).get(r.d)!).push(r);
    }
    return [...byDate.entries()].map(([d, list]) => {
        const texts = [...new Set(list.sort((a, b) => a.createdAt - b.createdAt).map(r => r.text))];
        return { d, t: `${source} · 한 줄 일기`, x: texts.join('\n\n') };
    });
};

/**
 * Dynalist 개요 내보내기(.txt, 탭 들여쓰기) '사람 → 주차 → 날짜(3/1) → 할 일'을 날짜별 노트로 묶는다.
 * 한 노트에 그날 사람별 할 일을 모은다. 연도는 파일 이름(2022.03.txt)에서, 12월 파일의 1/x는 다음 해로 본다.
 */
export const parseDynalistMonth = (text: string, year: number, month: number, title: string): ArchiveNote[] => {
    const byDate = new Map<string, Map<string, string[]>>();
    let person = '';
    let date = '';
    let dateIndent = -1;
    for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
        if (!raw.trim()) continue;
        const indent = raw.match(/^\t*/)![0].length;
        const line = raw.trim();
        if (indent === 0) { person = line; date = ''; continue; }
        const dm = line.match(/^(\d{1,2})\/(\d{1,2})\.?$/);
        if (dm) {
            const mo = +dm[1];
            const y = month === 12 && mo === 1 ? year + 1 : month === 1 && mo === 12 ? year - 1 : year;
            date = `${y}-${String(mo).padStart(2, '0')}-${dm[2].padStart(2, '0')}`;
            dateIndent = indent;
            continue;
        }
        if (!date || indent <= dateIndent) { date = indent <= dateIndent ? '' : date; continue; }
        const people = byDate.get(date) ?? byDate.set(date, new Map()).get(date)!;
        const items = people.get(person) ?? people.set(person, []).get(person)!;
        items.push(`${'  '.repeat(indent - dateIndent - 1)}- ${line}`);
    }
    return [...byDate.entries()].map(([d, people]) => ({
        d,
        t: title,
        x: [...people.entries()].map(([who, items]) => `## ${who || '기록'}\n${items.join('\n')}`).join('\n\n'),
    }));
};

/** 카카오톡 대화 내보내기 파일 */
const KAKAO = /kakaotalk|카카오톡/i;
const KAKAO_DAY = /^-+\s*(\d{4})년 (\d{1,2})월 (\d{1,2})일 \S*요일\s*-+\s*$/;

/**
 * 카카오톡 대화 내보내기를 '--- 2022년 8월 30일 화요일 ---' 구분선 기준으로 날짜별 노트로 나눈다.
 * 첫 구분선 앞(대화방 이름·저장 시각)은 버린다.
 */
export const splitKakaoByDate = (text: string, title: string): ArchiveNote[] => {
    const notes: ArchiveNote[] = [];
    let current: { d: string; lines: string[] } | null = null;
    const flush = () => {
        const x = current?.lines.join('\n').trim();
        if (current && x) notes.push({ d: current.d, t: title, x });
    };
    for (const line of text.split('\n')) {
        const m = line.match(KAKAO_DAY);
        if (m) {
            flush();
            current = { d: `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`, lines: [] };
        } else if (current) {
            current.lines.push(line);
        }
    }
    flush();
    return notes;
};

/** 볼트의 일간노트 폴더에서 기준일(until, 포함)까지의 노트를 모은다 */
export const collectArchiveNotes = (dailyRoot: string, until: string): ArchiveNote[] => {
    const out: ArchiveNote[] = [];
    const walk = (dir: string, early: boolean) => {
        for (const ent of readdirSync(dir, { withFileTypes: true })) {
            const name = ent.name.normalize('NFC');
            if (name.startsWith('.')) continue;
            const full = join(dir, ent.name);
            if (ent.isDirectory()) { walk(full, early); continue; }
            // Dynalist 백업(옵시디언에서 안 보이는 .txt): 2022.03.txt 처럼 달별 파일
            const dyn = name.match(/^(\d{4})\.(\d{2})\.txt$/);
            if (dyn && dir.normalize('NFC').toLowerCase().includes('dynalist')) {
                const notes = parseDynalistMonth(readFileSync(full, 'utf8').normalize('NFC'), +dyn[1], +dyn[2], '오전중 모임 (Dynalist)');
                out.push(...notes.filter(n => n.d <= until));
                continue;
            }
            if (!name.endsWith('.md')) continue;
            if (KAKAO.test(name)) {
                // '누구 with KakaoTalk Chats 2022.08.30-…' → '누구 · 카카오톡'
                const who = name.split(/ with /i)[0];
                out.push(...splitKakaoByDate(cleanNote(readFileSync(full, 'utf8')), `${who} · 카카오톡`).filter(n => n.d <= until));
                continue;
            }
            const d = noteDateOf(name);
            if (d ? d > until : !early) continue;
            const title = name.replace(/\.md$/, '');
            // 한 줄 일기 내보내기는 날짜별 노트로 풀고, 나머지 글만 원래 노트로 둔다
            const { records, rest } = extractDiaryRecords(cleanNote(readFileSync(full, 'utf8')));
            out.push(...diaryNotes(records, title).filter(n => n.d <= until));
            if (!rest) continue;
            out.push({ d: d ?? '', t: title, x: rest });
        }
    };
    for (const ent of readdirSync(dailyRoot, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const name = ent.name.normalize('NFC');
        const m = name.match(/^(\d{4})년/);
        const early = name.includes('이전');
        // 연도 폴더 중 기준 연도까지, 그리고 '2022년 이전' 폴더
        if (!early && !(m && m[1] <= until.slice(0, 4))) continue;
        walk(join(dailyRoot, ent.name), early);
    }
    return out;
};

/** Firestore 문서 하나에 넣을 최대 크기 (한도 1MiB보다 넉넉히 작게) */
export const MAX_GROUP_BYTES = 700_000;

const bytesOf = (notes: ArchiveNote[]) => Buffer.byteLength(JSON.stringify(notes), 'utf8');
const hashOf = (notes: ArchiveNote[]) => createHash('sha1').update(JSON.stringify(notes)).digest('hex').slice(0, 16);

/** 달별로 묶고(날짜순), 너무 크면 key-2, key-3…으로 나눈다 */
export const groupArchive = (notes: ArchiveNote[], maxBytes = MAX_GROUP_BYTES): ArchiveGroup[] => {
    const byKey = new Map<string, ArchiveNote[]>();
    for (const n of notes) {
        const key = n.d ? n.d.slice(0, 7) : 'early';
        (byKey.get(key) ?? byKey.set(key, []).get(key)!).push(n);
    }
    const groups: ArchiveGroup[] = [];
    for (const key of [...byKey.keys()].sort()) {
        const list = byKey.get(key)!.sort((a, b) => (a.d + a.t).localeCompare(b.d + b.t));
        let part: ArchiveNote[] = [];
        let idx = 1;
        const flush = () => {
            if (!part.length) return;
            groups.push({ key: idx === 1 ? key : `${key}-${idx}`, notes: part, hash: hashOf(part) });
            part = [];
            idx++;
        };
        for (const n of list) {
            if (part.length && bytesOf([...part, n]) > maxBytes) flush();
            // 노트 하나가 한도를 넘으면 본문을 잘라서라도 넣는다 (검색 대상이 사라지지 않게)
            const fitted = bytesOf([n]) > maxBytes ? { ...n, x: n.x.slice(0, Math.floor(maxBytes / 3)) } : n;
            part.push(fitted);
        }
        flush();
    }
    return groups;
};

/** 동기화 상태 파일에서 지난번 올린 지문 */
export const loadArchiveState = (path: string): Record<string, string> => {
    if (!existsSync(path)) return {};
    try {
        return JSON.parse(readFileSync(path, 'utf8'));
    } catch {
        return {};
    }
};

export const isDir = (p: string) => existsSync(p) && statSync(p).isDirectory();
