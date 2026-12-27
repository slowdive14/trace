import { describe, it, expect } from 'vitest';
import { proofLines, withoutHidden } from './proof';

describe('인증 이미지에 찍을 투두', () => {
    it('제목·시간·들여쓰기를 살리고 내부 표식은 뺀다', () => {
        expect(proofLines('## 일\n- [ ] **보고서** #q1 (1h30m) {eid:a}\n\t- [x] 1장\n- [ ] + 산책')).toEqual([
            { kind: 'heading', text: '일' },
            expect.objectContaining({ text: '보고서', time: '1h30m', indent: 0, done: false, extra: false }),
            expect.objectContaining({ text: '1장', time: null, indent: 1, done: true }),
            expect.objectContaining({ text: '산책', extra: true }),
        ]);
    });

    it('미룬 항목과 그 하위, 비어 버린 제목은 뺀다', () => {
        const lines = proofLines('## 빈 제목\n## 일\n- [>] 정리 {moved:2026-12-28}\n\t- [ ] 책상\n- [ ] 운동\n## 끝');
        expect(lines.map(l => l.text)).toEqual(['일', '운동']);
    });

    it('시간이 달라져도 같은 항목은 같은 열쇠라 한 번 빼면 계속 빠진다', () => {
        const [a] = proofLines('- [ ] 상담 (50m)');
        const [b] = proofLines('- [x] 상담 (1h)');
        expect(a.kind === 'item' && b.kind === 'item' && a.key === b.key).toBe(true);
    });

    it('뺀 항목은 하위 항목·비게 된 제목까지 없던 것처럼 사라진다', () => {
        const content = '## 상담\n- [ ] 상담 준비 (40m)\n\t- [ ] 자료 찾기\n## 일\n- [ ] 보고서\n- [ ] 정리';
        const [first] = proofLines('- [ ] 상담 준비');
        const { content: rest, removed } = withoutHidden(content, [first.kind === 'item' ? first.key : '']);
        expect(proofLines(rest).map(l => l.text)).toEqual(['일', '보고서', '정리']);
        expect(removed.map(r => r.text)).toEqual(['상담 준비']);
    });
});
