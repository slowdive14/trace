import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyState, loadState, logicalDateOf, saveState, summarizeNoteStats, updateNoteStats, type NoteFileInfo } from './noteStats';

const at = (s: string) => new Date(s);
const file = (path: string, created: string, modified: string): NoteFileInfo => ({ path, created: at(created), modified: at(modified) });

describe('하루는 새벽 5시에 바뀐다', () => {
    it('새벽 2시에 쓴 메모는 전날 것이다', () => {
        expect(logicalDateOf(at('2026-11-28T02:00:00'))).toBe('2026-11-27');
        expect(logicalDateOf(at('2026-11-28T09:00:00'))).toBe('2026-11-28');
    });
});

describe('날짜별 메모 수', () => {
    it('처음 볼 때: 만든 날에 만듦, 고친 날이 다르면 그날 고침', () => {
        const s = updateNoteStats(emptyState(), [
            file('통계/표본.md', '2026-11-25T10:00:00', '2026-11-27T21:00:00'),
            file('OS/스케줄링.md', '2026-11-27T09:00:00', '2026-11-27T10:00:00'),
        ]);
        expect(summarizeNoteStats(s, '2026-11-28')).toEqual({
            '2026-11-25': { created: 1, edited: 0 },
            '2026-11-27': { created: 1, edited: 1 },
        });
    });

    it('다음번에 고친 시각이 바뀐 노트만 그날 고친 것으로 쌓는다', () => {
        const first = updateNoteStats(emptyState(), [file('a.md', '2026-11-20T10:00:00', '2026-11-20T10:00:00')]);
        const same = updateNoteStats(first, [file('a.md', '2026-11-20T10:00:00', '2026-11-20T10:00:00')]);
        expect(summarizeNoteStats(same, '2026-11-28')).toEqual({ '2026-11-20': { created: 1, edited: 0 } });

        const edited = updateNoteStats(same, [file('a.md', '2026-11-20T10:00:00', '2026-11-28T11:00:00')]);
        expect(summarizeNoteStats(edited, '2026-11-28')['2026-11-28']).toEqual({ created: 0, edited: 1 });
    });

    it('앱에 올리는 값에는 노트 이름이 없다', () => {
        const s = updateNoteStats(emptyState(), [file('비밀 메모.md', '2026-11-27T10:00:00', '2026-11-27T10:00:00')]);
        expect(JSON.stringify(summarizeNoteStats(s, '2026-11-28'))).not.toContain('비밀');
    });
});

describe('세는 폴더가 바뀌면', () => {
    it('같은 노트를 두 번 세지 않도록 처음부터 다시 센다', () => {
        const dir = mkdtempSync(join(tmpdir(), 'note-stats-'));
        try {
            const path = join(dir, 'state.json');
            const before = updateNoteStats(loadState(path, ['1.4. CS']), [file('1.4. CS/a.md', '2026-11-25T10:00:00', '2026-11-25T10:00:00')]);
            saveState(path, before);

            expect(Object.keys(loadState(path, ['1.4. CS']).seen)).toHaveLength(1);
            const after = loadState(path, ['1.4. CS/마이크로 학습']);
            expect(after.seen).toEqual({});
            expect(after.days).toEqual({});
            expect(after.folders).toEqual(['1.4. CS/마이크로 학습']);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});
