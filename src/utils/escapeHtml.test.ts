import { describe, it, expect } from 'vitest';
import { escapeHtml } from './escapeHtml';

describe('escapeHtml', () => {
    it('태그와 속성 따옴표를 글자로 바꾼다', () => {
        expect(escapeHtml('<img src=x onerror="alert(1)">')).toBe('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
    });

    it('&를 먼저 바꿔 이중 이스케이프가 되지 않는다', () => {
        expect(escapeHtml("A & B's <b>")).toBe('A &amp; B&#39;s &lt;b&gt;');
    });

    it('평범한 글은 그대로', () => {
        expect(escapeHtml('**보고서** 쓰기 ==중요==')).toBe('**보고서** 쓰기 ==중요==');
    });
});
