/**
 * 두 기기에서 따로 고친 투두를 합친다 (3방향 병합).
 *
 * 투두는 하루치 마크다운을 통째로 저장한다. 폰에 예전 내용이 떠 있을 때 하나만 체크해도
 * 웹에서 고친 것이 지워질 수 있어서, 마지막으로 서로 같았던 내용(base)과 견주어
 * '내가 바꾼 것'과 '상대가 바꾼 것'을 항목 단위로 모두 살린다.
 *
 * 원칙: 헷갈리면 지우지 않고 남긴다.
 * - 한쪽만 고친 항목은 고친 쪽을 따른다
 * - 둘 다 고쳤으면 칸마다(체크·글·시간·연결 표시) 고친 쪽을 따르고, 같은 칸을 다르게 고쳤으면
 *   체크는 '끝냄'을, 나머지는 내 것을 따른다
 * - 한쪽이 지웠는데 다른 쪽이 고쳤거나 그 아래에 새 항목을 넣었으면 남긴다
 */

const TODO_RE = /^([\t ]*)- \[([ xX>])\] (.*)$/;
const EID_RE = /\s*\{eid:[^}]+\}/g;
const MOVED_RE = /\s*\{moved:[^}]+\}/g;
const DURATION_RE = /\s*\(((?:\d+h)?\s*(?:\d+m)?)\)\s*$/;

interface Fields {
    lead: string;
    state: string;
    text: string;
    duration: string;
    eid: string;
    moved: string;
}

interface Line {
    raw: string;
    /** 투두 항목이면 칸별로 나눈 것, 아니면(제목·빈 줄·메모) null */
    fields: Fields | null;
    level: number;
    /** 바로 위 항목의 줄 번호 (-1 = 최상위) */
    parent: number;
    /** 체크·시간·표시를 뺀 이름 */
    name: string;
    /** 부모까지 이은 이름 */
    path: string;
}

const levelOf = (lead: string): number =>
    (lead.match(/\t/g) ?? []).length + Math.floor((lead.match(/ /g) ?? []).length / 2);

const parseFields = (raw: string): Fields | null => {
    const m = raw.match(TODO_RE);
    if (!m) return null;
    const eid = (m[3].match(EID_RE) ?? []).join('').trim();
    const moved = (m[3].match(MOVED_RE) ?? []).join('').trim();
    let text = m[3].replace(EID_RE, '').replace(MOVED_RE, '');
    const d = text.match(DURATION_RE);
    const duration = d && d[1].trim() ? `(${d[1].trim()})` : '';
    if (duration) text = text.replace(DURATION_RE, '');
    return { lead: m[1], state: m[2] === 'X' ? 'x' : m[2], text: text.trim(), duration, eid, moved };
};

const formatFields = (f: Fields): string =>
    `${f.lead}- [${f.state}] ${[f.text, f.duration, f.moved, f.eid].filter(Boolean).join(' ')}`;

const parseLines = (content: string): Line[] => {
    if (content === '') return [];
    const out: Line[] = [];
    const stack: number[] = [];
    content.split('\n').forEach((raw, i) => {
        const fields = parseFields(raw);
        const lead = raw.match(/^[\t ]*/)?.[0] ?? '';
        const level = levelOf(lead);
        const blank = raw.trim() === '';
        // 빈 줄·제목에서 부모 자식 관계가 끊긴다
        if (blank || /^#{1,6}\s/.test(raw)) stack.length = 0;
        while (stack.length && out[stack[stack.length - 1]].level >= level) stack.pop();
        const parent = stack.length ? stack[stack.length - 1] : -1;
        const name = fields ? `t:${fields.text.replace(/\s*#q[1-4]\b/g, '')}` : `p:${raw.trim()}`;
        out.push({ raw, fields, level, parent, name, path: parent >= 0 ? `${out[parent].path}\u0000${name}` : name });
        if (!blank && !/^#{1,6}\s/.test(raw)) stack.push(i);
    });
    return out;
};

/** 이름을 조금 고친 것인지, 지우고 딴 항목을 쓴 것인지: 짧은 쪽 글자의 절반 이상이 겹치면 고친 것으로 본다 */
const similar = (a: string, b: string): boolean => {
    const x = [...a.slice(2).replace(/\s/g, '')];
    const y = [...b.slice(2).replace(/\s/g, '')];
    const [short, long] = x.length <= y.length ? [x, y] : [y, x];
    if (short.length === 0) return false;
    const rest = [...long];
    let common = 0;
    for (const c of short) {
        const i = rest.indexOf(c);
        if (i >= 0) { common++; rest.splice(i, 1); }
    }
    return common / short.length > 0.5;
};

/** base의 줄마다 side의 어느 줄이 되었는지 (없으면 -1) */
const align = (base: Line[], side: Line[]): number[] => {
    const toSide = new Array<number>(base.length).fill(-1);
    const used = new Array<boolean>(side.length).fill(false);
    const link = (b: number, s: number) => { toSide[b] = s; used[s] = true; };

    // 1) 글자까지 같은 줄 → 2) 부모까지 이름이 같은 줄 → 3) 이름만 같은 줄. 같은 이름이 여럿이면 나온 순서대로
    const passes: ((l: Line) => string)[] = [
        l => `${l.path}\u0001${l.raw}`,
        l => l.path,
        l => l.name,
    ];
    for (const keyOf of passes) {
        const pool = new Map<string, number[]>();
        side.forEach((l, i) => {
            if (used[i]) return;
            const k = keyOf(l);
            const list = pool.get(k);
            if (list) list.push(i); else pool.set(k, [i]);
        });
        base.forEach((l, i) => {
            if (toSide[i] >= 0) return;
            const s = pool.get(keyOf(l))?.shift();
            if (s !== undefined) link(i, s);
        });
    }

    // 4) 이름을 고친 줄: 앞뒤로 짝지어진 줄 사이에 같은 수만큼 남아 있으면 차례대로 짝짓는다
    let b = 0;
    while (b < base.length) {
        if (toSide[b] >= 0) { b++; continue; }
        let e = b;
        while (e < base.length && toSide[e] < 0) e++;
        const from = b === 0 ? 0 : toSide[b - 1] + 1;
        const gap: number[] = [];
        for (let s = from; s < side.length && !used[s]; s++) gap.push(s);
        if (gap.length === e - b) {
            for (let k = 0; k < gap.length; k++) {
                const x = base[b + k];
                const y = side[gap[k]];
                if (!!x.fields === !!y.fields && x.level === y.level && similar(x.name, y.name)) link(b + k, gap[k]);
            }
        }
        b = e;
    }
    return toSide;
};

const pick = (b: string, m: string, t: string): string => (m === b ? t : m);

const mergeLine = (b: Line | null, m: Line, t: Line): string => {
    if (m.raw === t.raw) return m.raw;
    if (b && m.raw === b.raw) return t.raw;
    if (b && t.raw === b.raw) return m.raw;
    if (!m.fields || !t.fields) return m.raw;
    const bf = b?.fields ?? null;
    const f = (key: keyof Fields): string => {
        const mv = m.fields![key];
        const tv = t.fields![key];
        if (!bf) return mv || tv;      // 둘 다 새로 넣은 같은 항목: 적힌 쪽을 쓴다
        return pick(bf[key], mv, tv);
    };
    const states = [m.fields.state, t.fields.state];
    // 양쪽이 체크를 다르게 바꿨으면 끝냄 > 미룸 순으로 따른다 (한 일을 안 한 일로 되돌리지 않는다)
    const changed = !bf || (m.fields.state !== bf.state && t.fields.state !== bf.state);
    const state = changed ? (states.includes('x') ? 'x' : states.includes('>') ? '>' : ' ') : f('state');
    return formatFields({
        lead: bf ? f('lead') : m.fields.lead,
        state,
        text: bf ? f('text') : m.fields.text,
        duration: f('duration'),
        eid: f('eid'),
        moved: state === '>' ? f('moved') : '',
    });
};

const isIncreasing = (xs: number[]): boolean => xs.every((x, i) => i === 0 || x > xs[i - 1]);

export const mergeTodo = (base: string, mine: string, theirs: string): string => {
    if (mine === theirs || theirs === base) return mine;
    if (mine === base) return theirs;

    const B = parseLines(base);
    const M = parseLines(mine);
    const T = parseLines(theirs);
    const bm = align(B, M);
    const bt = align(B, T);
    const mb = new Map(bm.flatMap((m, b) => (m >= 0 ? [[m, b] as const] : [])));
    const tb = new Map(bt.flatMap((t, b) => (t >= 0 ? [[t, b] as const] : [])));

    // 줄마다 이름표를 붙인다: base에서 온 줄 b3, 내가 넣은 줄 m5, 상대가 넣은 줄 t2
    // 양쪽이 같은 항목을 새로 넣었으면(둘 다 매일 루틴을 채운 때처럼) 하나로 본다
    const mineNew = new Map<string, number[]>();
    M.forEach((l, i) => {
        if (mb.has(i) || l.raw.trim() === '') return;
        const list = mineNew.get(l.path);
        if (list) list.push(i); else mineNew.set(l.path, [i]);
    });
    const twin = new Map<number, number>();
    T.forEach((l, i) => {
        if (tb.has(i)) return;
        const m = mineNew.get(l.path)?.shift();
        if (m !== undefined) twin.set(i, m);
    });
    const idM = (i: number) => (mb.has(i) ? `b${mb.get(i)}` : `m${i}`);
    const idT = (i: number) => (tb.has(i) ? `b${tb.get(i)}` : twin.has(i) ? `m${twin.get(i)}` : `t${i}`);

    const text = new Map<string, string>();
    /** 한쪽이 지웠지만 다른 쪽에서 살려야 하는 줄 */
    const keep = new Set<string>();
    const dropped = new Set<string>();
    B.forEach((l, b) => {
        const m = bm[b];
        const t = bt[b];
        const id = `b${b}`;
        if (m < 0 && t < 0) return;
        if (m >= 0 && t >= 0) { text.set(id, mergeLine(l, M[m], T[t])); return; }
        const left = m >= 0 ? M[m] : T[t];
        text.set(id, left.raw);
        if (left.raw === l.raw) dropped.add(id); else keep.add(id);
    });
    M.forEach((l, i) => { if (!mb.has(i)) { text.set(`m${i}`, l.raw); keep.add(`m${i}`); } });
    T.forEach((l, i) => {
        if (tb.has(i)) return;
        const m = twin.get(i);
        if (m !== undefined) text.set(`m${m}`, mergeLine(null, M[m], l));
        else { text.set(`t${i}`, l.raw); keep.add(`t${i}`); }
    });
    // 살리는 항목의 부모를 상대가 지웠으면 부모도 살린다 (엉뚱한 항목 밑으로 들어가지 않게)
    const rescue = (lines: Line[], idOf: (i: number) => string) => lines.forEach((l, i) => {
        if (!keep.has(idOf(i))) return;
        for (let p = l.parent; p >= 0; p = lines[p].parent) dropped.delete(idOf(p));
    });
    rescue(M, idM);
    rescue(T, idT);

    // 순서: 내가 순서를 바꿨으면 내 순서, 아니면 상대 순서를 뼈대로 하고 나머지를 끼워 넣는다
    const mineOrder = M.flatMap((_, i) => (mb.has(i) ? [mb.get(i)!] : []));
    const mineIds = M.map((_, i) => idM(i));
    const theirIds = T.map((_, i) => idT(i));
    const [skeleton, other] = isIncreasing(mineOrder) ? [theirIds, mineIds] : [mineIds, theirIds];

    const out = skeleton.filter(id => !dropped.has(id));
    const placed = new Set(out);
    const levelAt = (id: string) => levelOf(text.get(id)!.match(/^[\t ]*/)?.[0] ?? '');
    let prev: string | null = null;
    for (const id of other) {
        if (dropped.has(id)) continue;
        if (!placed.has(id)) {
            let at = prev === null ? 0 : out.indexOf(prev) + 1;
            // 앞 항목의 하위 항목들 사이에 끼어들지 않게, 나보다 깊은 줄은 지나간다
            const level = levelAt(id);
            if (prev !== null && text.get(id)!.trim() !== '') {
                while (at < out.length && text.get(out[at])!.trim() !== '' && levelAt(out[at]) > level) at++;
            }
            out.splice(at, 0, id);
            placed.add(id);
        }
        prev = id;
    }
    return out.map(id => text.get(id)!).join('\n');
};
