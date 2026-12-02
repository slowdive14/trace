/** HTML로 그릴 사용자 글의 특수 문자를 이스케이프한다 (태그·속성이 실행되지 않게) */
export const escapeHtml = (s: string): string =>
    s
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
