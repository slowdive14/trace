import { describe, it, expect } from 'vitest';
import { mergeTodo } from './todoMerge';

const base = '## 습관\n- [ ] 영어 스피킹 (1m)\n- [ ] 운동 (30m)\n## 일\n- [ ] 보고서 (60m)\n\t- [ ] 1장\n\t- [ ] 2장\n- [ ] 정리';

describe('투두 합치기', () => {
    it('한쪽만 고쳤으면 그쪽 그대로', () => {
        const edited = base.replace('- [ ] 운동', '- [x] 운동');
        expect(mergeTodo(base, edited, base)).toBe(edited);
        expect(mergeTodo(base, base, edited)).toBe(edited);
        expect(mergeTodo(base, edited, edited)).toBe(edited);
    });

    it('폰에서 체크하는 사이 웹에서 추가·체크한 것이 모두 남는다', () => {
        const phone = base.replace('- [ ] 운동', '- [x] 운동');
        const web = base.replace('- [ ] 정리', '- [x] 정리 (20m)\n- [ ] 장보기');
        expect(mergeTodo(base, phone, web)).toBe(
            '## 습관\n- [ ] 영어 스피킹 (1m)\n- [x] 운동 (30m)\n## 일\n- [ ] 보고서 (60m)\n\t- [ ] 1장\n\t- [ ] 2장\n- [x] 정리 (20m)\n- [ ] 장보기');
    });

    it('같은 항목을 한쪽은 체크, 다른 쪽은 이름·시간을 고쳐도 둘 다 반영된다', () => {
        const phone = base.replace('- [ ] 보고서 (60m)', '- [x] 보고서 (60m) {eid:abc}');
        const web = base.replace('- [ ] 보고서 (60m)', '- [ ] 분기 보고서 (90m)');
        const out = mergeTodo(base, phone, web);
        expect(out).toContain('- [x] 분기 보고서 (90m) {eid:abc}\n\t- [ ] 1장\n\t- [ ] 2장');
        expect(out.match(/보고서/g)).toHaveLength(1);
    });

    it('둘 다 끝에 추가하면 둘 다 남고, 새 항목의 하위도 제자리에 있다', () => {
        const out = mergeTodo(base, `${base}\n- [ ] 전화\n\t- [ ] 번호 찾기`, `${base}\n- [ ] 장보기\n\t- [ ] 우유`);
        const lines = out.split('\n');
        expect(lines[lines.indexOf('- [ ] 전화') + 1]).toBe('\t- [ ] 번호 찾기');
        expect(lines[lines.indexOf('- [ ] 장보기') + 1]).toBe('\t- [ ] 우유');
    });

    it('한쪽이 지운 항목은 지워지고, 그사이 다른 쪽이 고쳤으면 남긴다', () => {
        const removed = base.replace('- [ ] 정리', '- [ ] 청소').replace('- [ ] 운동 (30m)\n', '');
        expect(mergeTodo(base, removed, `${base}\n- [ ] 새 일`)).not.toContain('운동');
        expect(mergeTodo(base, removed, base.replace('- [ ] 운동', '- [x] 운동'))).toContain('- [x] 운동 (30m)');
    });

    it('부모를 지웠는데 다른 쪽이 그 아래에 추가했으면 부모까지 남긴다', () => {
        const removed = base.replace('- [ ] 보고서 (60m)\n\t- [ ] 1장\n\t- [ ] 2장\n', '');
        const added = base.replace('\t- [ ] 2장', '\t- [ ] 2장\n\t- [ ] 3장');
        expect(mergeTodo(base, removed, added)).toContain('- [ ] 보고서 (60m)\n\t- [ ] 3장');
    });

    it('두 기기가 같은 루틴을 각자 채워도 두 번 들어가지 않는다', () => {
        const routine = '- [ ] 영어 스피킹 (1m)\n- [ ] 운동';
        const out = mergeTodo('', `${routine}\n- [ ] 폰 메모`, routine.replace('- [ ] 운동', '- [x] 운동'));
        expect(out).toBe('- [ ] 영어 스피킹 (1m)\n- [x] 운동\n- [ ] 폰 메모');
    });

    it('이름이 같은 하위 항목은 부모를 보고 구분한다', () => {
        const b = '- [ ] A\n\t- [ ] 1\n- [ ] B\n\t- [ ] 1';
        const out = mergeTodo(b, '- [ ] A\n\t- [ ] 1\n- [ ] B\n\t- [x] 1', '- [ ] A\n\t- [ ] 0\n\t- [ ] 1\n- [ ] B\n\t- [ ] 1');
        expect(out).toBe('- [ ] A\n\t- [ ] 0\n\t- [ ] 1\n- [ ] B\n\t- [x] 1');
    });

    it('매트릭스 칸을 옮긴 항목을 다른 쪽이 체크해도 하나로 합쳐진다', () => {
        expect(mergeTodo('- [ ] 가\n- [ ] 나', '- [ ] 가 #q1\n- [ ] 나', '- [x] 가 (10m)\n- [ ] 나')).toBe('- [x] 가 #q1 (10m)\n- [ ] 나');
    });

    it('한쪽이 순서를 바꾸고 다른 쪽이 체크해도 둘 다 반영된다', () => {
        const b = '- [ ] 가\n- [ ] 나\n- [ ] 다';
        expect(mergeTodo(b, '- [ ] 다\n- [ ] 가\n- [ ] 나', '- [ ] 가\n- [x] 나\n- [ ] 다')).toBe('- [ ] 다\n- [ ] 가\n- [x] 나');
        expect(mergeTodo(b, '- [ ] 가\n- [x] 나\n- [ ] 다', '- [ ] 다\n- [ ] 가\n- [ ] 나')).toBe('- [ ] 다\n- [ ] 가\n- [x] 나');
    });
});

// ---- 무작위 검사: 어떤 순서로 고쳐도 잃는 것이 없어야 한다 ----

const rng = (seed: number) => () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
};

describe('투두 합치기 (무작위)', () => {
    it('4000번: 추가한 항목과 체크가 사라지지 않고, 항목이 두 번 생기지 않는다', () => {
        for (let seed = 1; seed <= 4000; seed++) {
            const r = rng(seed);
            const n = 3 + Math.floor(r() * 6);
            const baseLines = Array.from({ length: n }, (_, i) => `${i > 0 && r() < 0.3 ? '\t' : ''}- [ ] 일${i}`);
            const edit = (tag: string) => {
                const lines = [...baseLines];
                const added: string[] = [];
                const checked: string[] = [];
                const ops = 1 + Math.floor(r() * 4);
                for (let k = 0; k < ops; k++) {
                    const at = Math.floor(r() * lines.length);
                    const kind = r();
                    if (kind < 0.4) {
                        const name = `${tag}새${k}`;
                        lines.splice(at + 1, 0, `${r() < 0.4 ? '\t' : ''}- [ ] ${name}`);
                        added.push(name);
                    } else if (kind < 0.8) {
                        const m = lines[at].match(/(일\d+)/);
                        lines[at] = lines[at].replace('[ ]', '[x]');
                        if (m && !checked.includes(m[1])) checked.push(m[1]);
                    } else if (lines.length > 2 && !/새/.test(lines[at])) {
                        const m = lines[at].match(/(일\d+)/)![1];
                        lines.splice(at, 1);
                        if (checked.includes(m)) checked.splice(checked.indexOf(m), 1);
                    }
                }
                return { text: lines.join('\n'), added, checked };
            };
            const b = baseLines.join('\n');
            const mine = edit('폰');
            const theirs = edit('웹');
            const out = mergeTodo(b, mine.text, theirs.text);
            const names = out.split('\n').map(l => l.replace(/^\t*- \[.\] /, ''));
            const label = `seed ${seed}\nbase\n${b}\nmine\n${mine.text}\ntheirs\n${theirs.text}\nout\n${out}`;
            for (const a of [...mine.added, ...theirs.added]) expect(names.filter(x => x === a), label).toHaveLength(1);
            for (const c of [...mine.checked, ...theirs.checked]) expect(out, label).toMatch(new RegExp(`- \\[x\\] ${c}(\\n|$)`));
            expect(new Set(names).size, label).toBe(names.length);
        }
    });
});
