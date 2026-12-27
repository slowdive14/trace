/** 인증 이미지: 새로 쓴 투두를 종이에 찍을 줄로 바꾸고, 남에게 안 보일 항목은 처음부터 없던 것처럼 뺀다 */
import { todoDisplayLines } from './missedDays';
import { taskKey } from './taskEstimate';
import { formatDuration, parseDuration } from './todoUtils';

export type ProofLine =
    | { kind: 'heading'; text: string }
    | { kind: 'item'; text: string; time: string | null; indent: number; done: boolean; extra: boolean; key: string };

/** 투두 본문 → 찍을 줄. 다른 날로 미룬 항목과 비어 있는 제목은 뺀다 */
export const proofLines = (content: string): ProofLine[] => {
    const out: ProofLine[] = [];
    // 미룬 항목 아래의 하위 항목도 함께 뺀다
    let skipDeeperThan: number | null = null;
    for (const l of todoDisplayLines(content)) {
        if (l.kind === 'heading') {
            skipDeeperThan = null;
            if (out.at(-1)?.kind === 'heading') out.pop();
            out.push(l);
            continue;
        }
        if (skipDeeperThan !== null && l.indent > skipDeeperThan) continue;
        skipDeeperThan = l.state === 'deferred' ? l.indent : null;
        if (l.state === 'deferred') continue;
        const minutes = parseDuration(l.text)?.minutes ?? null;
        const text = l.text
            .replace(/\s*\((\d+h)?\s*(\d+m)?\)\s*$/, '')
            .replace(/\s*#q[1-4]\b/g, '')
            .replace(/\*\*(.+?)\*\*/g, '$1')
            .replace(/==(.+?)==/g, '$1')
            .trim();
        out.push({
            kind: 'item', text, indent: l.indent, done: l.state === 'done', extra: l.extra,
            time: minutes ? formatDuration(minutes) : null,
            key: taskKey(l.text),
        });
    }
    if (out.at(-1)?.kind === 'heading') out.pop();
    return out;
};

/** 빼기로 한 항목과 그 하위 항목을 본문에서 지운다 (비게 된 제목은 찍을 때 빠진다) */
export const withoutHidden = (content: string, hidden: string[]): { content: string; removed: { key: string; text: string }[] } => {
    const keys = new Set(hidden);
    const removed: { key: string; text: string }[] = [];
    let skipDeeperThan: number | null = null;
    const kept = content.split('\n').filter(raw => {
        const [l] = todoDisplayLines(raw);
        if (l?.kind !== 'item') { skipDeeperThan = null; return true; }
        if (skipDeeperThan !== null && l.indent > skipDeeperThan) return false;
        skipDeeperThan = null;
        const key = taskKey(l.text);
        if (!keys.has(key)) return true;
        skipDeeperThan = l.indent;
        const [line] = proofLines(raw.trim());
        if (line && !removed.some(r => r.key === key)) removed.push({ key, text: line.text });
        return false;
    });
    return { content: kept.join('\n'), removed };
};

const HIDDEN_KEY = 'proofHidden';
const HIDDEN_MAX = 300;

/** 빼기로 한 항목 이름 (이 기기에만). 매일 반복되는 일은 한 번 빼면 다음에도 빠진다 */
export const loadHidden = (): string[] => {
    try {
        const v = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '[]');
        return Array.isArray(v) ? v : [];
    } catch {
        return [];
    }
};

export const saveHidden = (keys: string[]): void => {
    try {
        localStorage.setItem(HIDDEN_KEY, JSON.stringify(keys.slice(-HIDDEN_MAX)));
    } catch { /* 이번 화면에서만 */ }
};
