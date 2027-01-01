import { EXPENSE_CATEGORIES, type ExpenseCategory } from '../types/types';
import { getGeminiApiKey } from '../services/gemini';

// 키워드 기반 카테고리 매칭
const CATEGORY_KEYWORDS: Record<ExpenseCategory, string[]> = {
    '커피/음료': ['커피', '아메리카노', '카페', '라떼', '음료', '이디야', '메가커피', '스타벅스', '스벅', '카페인', '차', '주스'],
    '식사': ['밥', '순대국', '국밥', '점심', '저녁', '아침', '식사', '김밥', '국수', '돈까스', '찌개', '백반', '정식', '도시락', '치킨', '피자'],
    '간식': ['간식', '과자', '빵', '디저트', '아이스크림', '초콜릿', '에너지바', '군것질', '떡볶이', '순대'],
    '교통': ['버스', '지하철', '택시', '교통비', '유류비', '주유', '기름', '카카오택시', '주차', '기차', 'ktx', 'srt'],
    '통신': ['통신비', '요금', '휴대폰', '인터넷', '구독', '넷플릭스', '유튜브', '멜론', '스포티파이'],
    '교육': ['학원', '강의', '수업', '책', '도서', '교재', '인강', '클래스', '교육'],
    '패션/미용': ['옷', '신발', '운동화', '가방', '미용실', '헤어', '화장품', '올리브영', '네일', '피부과', '쇼핑'],
    '업무': ['업무', '비즈니스', '미팅', '출장', '접대', '사무용품', '소모품'],
    '문화/취미': ['영화', '공연', '전시', '취미', '게임', '볼링'],
    '종교/기부': ['봉헌', '헌금', '성당', '교회', '절', '기부', '후원'],
    '건강': ['병원', '치과', '충치', '한의원', '약국', '약값', '영양제', '진료', '검진', '운동', '헬스', 'gym', '수영', '필라테스', '마라톤'],
    '생필품': ['마트', '편의점', '생필품', '세제', '휴지', '샴푸', '비누', '치약', '다이소'],
    '공간 사용료': ['스터디카페', '스카', '독서실', '상담실', '대여', '공간', '회의실', '세미나실', '연습실'],
    '기타': []
};

/**
 * 키워드 매칭을 통한 카테고리 감지.
 * 여러 키워드가 맞으면 가장 긴 것을 따른다 ('스터디카페'가 '카페'로, '주차'가 '차'로 분류되지 않게)
 */
export function detectCategoryByKeyword(description: string): ExpenseCategory | null {
    const lowerDesc = description.toLowerCase();

    let best: ExpenseCategory | null = null;
    let bestLength = 0;
    for (const category of EXPENSE_CATEGORIES) {
        for (const keyword of CATEGORY_KEYWORDS[category]) {
            if (keyword.length > bestLength && lowerDesc.includes(keyword)) {
                best = category;
                bestLength = keyword.length;
            }
        }
    }

    return best;
}

/**
 * Gemini API를 사용한 자동 카테고리 분류
 * localStorage에서 API 키를 읽어서 사용
 */
export async function classifyExpenseWithAI(description: string): Promise<ExpenseCategory> {
    // 먼저 키워드 매칭 시도 (빠르고 무료)
    const keywordMatch = detectCategoryByKeyword(description);
    if (keywordMatch) {
        return keywordMatch;
    }

    // 키워드 매칭 실패 시 Gemini API 사용
    try {
        // localStorage 또는 환경변수에서 API 키 읽기 (우선순위: 환경변수 > localStorage)
        const apiKey = getGeminiApiKey();
        if (!apiKey) {
            console.log('Gemini API key not found in settings');
            return '기타';
        }

        const response = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent?key=${apiKey}`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    contents: [{
                        parts: [{
                            text: `다음 지출 내역을 적절한 카테고리 하나로 분류해주세요.

카테고리 목록:
${EXPENSE_CATEGORIES.map(c => `- ${c}`).join('\n')}

지출 내역: "${description}"

응답은 반드시 위 카테고리 중 하나만 정확히 답해주세요. 다른 설명 없이 카테고리 이름만 출력하세요.`
                        }]
                    }]
                })
            }
        );

        if (!response.ok) {
            throw new Error(`API request failed: ${response.status}`);
        }

        const data = await response.json();
        const category = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() as ExpenseCategory;

        // 유효한 카테고리인지 확인
        if (EXPENSE_CATEGORIES.includes(category)) {
            console.log(`✨ AI classified "${description}" as "${category}"`);
            return category;
        }
    } catch (error) {
        console.error('AI classification failed:', error);
    }

    return '기타';
}

/**
 * 금액 파싱 (음수 포함)
 */
export function parseAmount(input: string): number | null {
    // "-1500", "1500", "1,500" 등을 파싱
    const cleaned = input.replace(/,/g, '').trim();
    const amount = parseFloat(cleaned);
    return isNaN(amount) ? null : amount;
}

/**
 * 설명에서 금액 추출.
 * 따로 떨어져 있는 마지막 숫자를 금액으로 본다 ("상담공간 (1~2월) 300000", "볼펜 2자루 3000").
 * 없으면 괄호 밖의 첫 숫자를 쓴다 ("커피1500")
 */
export function extractAmountFromDescription(description: string): {
    description: string;
    amount: number | null;
} {
    // 괄호 안은 같은 길이의 빈칸으로 가려서, 찾은 자리를 원래 글에서 그대로 쓸 수 있게 한다
    const masked = description.replace(/\([^)]*\)/g, m => ' '.repeat(m.length));
    const match = [...masked.matchAll(/(?<!\S)(-?\d+(?:,\d{3})*)원?(?!\S)/g)].at(-1)
        ?? masked.match(/(-?\d+(?:,\d{3})*)/);
    if (!match) return { description, amount: null };

    const at = match.index ?? 0;
    const rest = `${description.slice(0, at).trimEnd()} ${description.slice(at + match[0].length).trimStart()}`;
    return { description: rest.trim(), amount: parseAmount(match[1]) };
}

/**
 * 여러 줄의 지출 내역을 한 번에 파싱
 */
export function parseBatchExpenses(input: string): Array<{
    description: string;
    amount: number;
    rawLine: string;
}> {
    const lines = input.split('\n').map(line => line.trim()).filter(line => line.length > 0);
    const results: Array<{ description: string; amount: number; rawLine: string }> = [];

    for (const line of lines) {
        const { description, amount } = extractAmountFromDescription(line);
        if (amount !== null && description) {
            results.push({ description, amount, rawLine: line });
        }
    }

    return results;
}
