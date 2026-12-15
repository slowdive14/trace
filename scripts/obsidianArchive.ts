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

/** 다른 사람과의 대화 내보내기처럼 올리지 않을 파일 */
const EXCLUDE = /kakaotalk|카카오톡/i;

/** 볼트의 일간노트 폴더에서 기준일(until, 포함)까지의 노트를 모은다 */
export const collectArchiveNotes = (dailyRoot: string, until: string): ArchiveNote[] => {
    const out: ArchiveNote[] = [];
    const walk = (dir: string, early: boolean) => {
        for (const ent of readdirSync(dir, { withFileTypes: true })) {
            const name = ent.name.normalize('NFC');
            if (name.startsWith('.')) continue;
            const full = join(dir, ent.name);
            if (ent.isDirectory()) { walk(full, early); continue; }
            if (!name.endsWith('.md') || EXCLUDE.test(name)) continue;
            const d = noteDateOf(name);
            if (d ? d > until : !early) continue;
            const x = cleanNote(readFileSync(full, 'utf8'));
            if (!x) continue;
            out.push({ d: d ?? '', t: name.replace(/\.md$/, ''), x });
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
