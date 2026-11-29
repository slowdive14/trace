/**
 * 옵시디언 볼트의 한 폴더(예: '1.4. CS')에서 날마다 메모를 몇 개 만들고 고쳤는지 센다.
 * 원칙 'CS 및 통계 관련 메모를 하루 한 개 한다'를 재는 데 쓴다.
 *
 * 노트 이름·내용은 앱으로 보내지 않고 날짜별 개수만 올린다.
 * 파일의 '마지막으로 고친 시각'은 최신 한 번만 남으므로, 지난번에 본 시각을 이 PC에
 * 적어 두고(scripts/note-stats.local.json, 커밋하지 않음) 바뀐 노트만 그날 고친 것으로 쌓는다.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

/** 하루는 새벽 5시에 바뀐다 (앱과 같은 기준) */
export const logicalDateOf = (d: Date): string => {
    const t = new Date(d.getTime() - 5 * 3600e3);
    const mm = String(t.getMonth() + 1).padStart(2, '0');
    const dd = String(t.getDate()).padStart(2, '0');
    return `${t.getFullYear()}-${mm}-${dd}`;
};

export interface NoteFileInfo {
    /** 폴더 기준 경로 (해시로만 쓴다) */
    path: string;
    created: Date;
    modified: Date;
}

/** 이 PC에 남겨 두는 상태: 노트(해시) → 마지막으로 본 고친 시각, 날짜 → 그날 만든·고친 노트(해시) */
export interface NoteStatsState {
    seen: Record<string, number>;
    days: Record<string, { created: string[]; edited: string[] }>;
    /** 이 상태를 만든 폴더 구성. 구성이 바뀌면 같은 노트도 다른 노트로 세지므로 처음부터 다시 센다 */
    folders?: string[];
}

export const emptyState = (): NoteStatsState => ({ seen: {}, days: {} });

const hashOf = (path: string): string => createHash('sha1').update(path).digest('hex').slice(0, 12);

const addTo = (state: NoteStatsState, date: string, kind: 'created' | 'edited', id: string) => {
    const day = state.days[date] ?? (state.days[date] = { created: [], edited: [] });
    if (!day[kind].includes(id)) day[kind].push(id);
};

/**
 * 이번에 본 파일들로 상태를 갱신한다.
 * - 처음 보는 노트: 만든 날에 '만듦', 고친 날이 다르면 그날 '고침'
 * - 전에 본 노트인데 고친 시각이 바뀌었으면: 그날 '고침'
 */
export const updateNoteStats = (state: NoteStatsState, files: NoteFileInfo[]): NoteStatsState => {
    const next: NoteStatsState = { seen: { ...state.seen }, days: JSON.parse(JSON.stringify(state.days)), folders: state.folders };
    for (const f of files) {
        const id = hashOf(f.path);
        const mtime = f.modified.getTime();
        const prev = next.seen[id];
        if (prev === undefined) {
            const createdDay = logicalDateOf(f.created);
            const editedDay = logicalDateOf(f.modified);
            addTo(next, createdDay, 'created', id);
            if (editedDay !== createdDay) addTo(next, editedDay, 'edited', id);
        } else if (mtime > prev) {
            addTo(next, logicalDateOf(f.modified), 'edited', id);
        }
        next.seen[id] = mtime;
    }
    return next;
};

/** 앱에 올릴 날짜별 개수 (최근 days일) */
export const summarizeNoteStats = (state: NoteStatsState, today: string, keepDays = 120): Record<string, { created: number; edited: number }> => {
    const [y, m, d] = today.split('-').map(Number);
    const from = logicalDateOf(new Date(y, m - 1, d - keepDays, 12));
    const out: Record<string, { created: number; edited: number }> = {};
    for (const [date, v] of Object.entries(state.days)) {
        if (date < from || date > today) continue;
        out[date] = { created: v.created.length, edited: v.edited.filter(id => !v.created.includes(id)).length };
    }
    return out;
};

/** 원칙 하나가 재는 폴더 묶음. 앱의 원칙(noteGroup)과 id로 이어진다 */
export interface NoteGroup {
    id: string;
    /** 볼트 기준 폴더들 */
    folders: string[];
}

export const DEFAULT_NOTE_GROUPS: NoteGroup[] = [
    { id: 'cs', folders: ['1.4. CS/마이크로 학습'] },
    { id: 'writing', folders: ['1. 문헌 메모', '2. 의견'] },
];

/** 묶음의 여러 폴더를 한 목록으로 (경로 앞에 폴더 이름을 붙여 해시가 겹치지 않게) */
export const listGroupNotes = (vaultPath: string, folders: string[]): NoteFileInfo[] =>
    folders.flatMap(folder => {
        const root = join(vaultPath, folder);
        if (!existsSync(root)) return [];
        return listNotes(root).map(f => ({ ...f, path: `${folder}/${f.path}` }));
    });

/** 폴더 아래 모든 .md 파일 */
export const listNotes = (root: string): NoteFileInfo[] => {
    const out: NoteFileInfo[] = [];
    const walk = (dir: string) => {
        for (const name of readdirSync(dir, { withFileTypes: true })) {
            if (name.name.startsWith('.')) continue;
            const full = join(dir, name.name);
            if (name.isDirectory()) walk(full);
            else if (name.name.endsWith('.md')) {
                const st = statSync(full);
                // 클라우드 동기화로 만든 시각이 고친 시각보다 늦게 잡히는 경우가 있다
                const created = st.birthtimeMs > 0 && st.birthtimeMs <= st.mtimeMs ? st.birthtime : st.mtime;
                out.push({ path: relative(root, full), created, modified: st.mtime });
            }
        }
    };
    walk(root);
    return out;
};

/** 저장된 상태를 읽는다. 폴더 구성이 다르면(또는 처음이면) 빈 상태로 시작한다 */
export const loadState = (path: string, folders: string[]): NoteStatsState => {
    const fresh = (): NoteStatsState => ({ ...emptyState(), folders });
    if (!existsSync(path)) return fresh();
    try {
        const saved: NoteStatsState = { ...emptyState(), ...JSON.parse(readFileSync(path, 'utf8')) };
        return sameFolders(saved.folders, folders) ? saved : fresh();
    } catch {
        return fresh();
    }
};

export const sameFolders = (a: string[] | undefined, b: string[]): boolean =>
    !!a && a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');

export const saveState = (path: string, state: NoteStatsState) => writeFileSync(path, JSON.stringify(state));
