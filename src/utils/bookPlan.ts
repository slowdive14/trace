/**
 * 북러닝(readingtracker)의 책으로 '오늘 읽을 몫'을 계산해 투두 한 줄로 만든다.
 *
 * 하루 몫을 내는 셈은 북러닝의 src/utils/progressCalculator.js(calculatePace, carriedPages)와
 * src/utils/pageScale.js를 그대로 옮긴 것이다. 두 앱의 숫자가 갈리지 않게 한쪽을 고치면 같이 고친다.
 */
import { formatDuration } from './todoUtils';

export interface ReadingBook {
    id: string;
    title?: string;
    status?: string;
    totalPages?: number;
    initialPage?: number;
    /** 날짜(yyyy-MM-dd) → 그날 읽은 쪽 (종이책 기준) */
    readingHistory?: Record<string, number>;
    targetDate?: string | null;
    startDate?: string | null;
    /** 목표일을 다시 잡은 날과 그때까지 읽은 쪽 */
    targetResetDate?: string | null;
    resetPageCount?: number | null;
    pageMode?: string;
    ebookTotalPages?: number;
    minutesPerPage?: number | null;
}

export interface BookPlan {
    bookId: string;
    title: string;
    /** 오늘 읽을 쪽수 (사용자가 보는 단위) */
    pages: number;
    /** 다 읽으면 닿는 쪽 */
    endPage: number;
    /** 예상 시간(분). 북러닝에 쪽당 시간을 적지 않았으면 없다 → Trace의 지난 기록으로 예상한다 */
    minutes?: number;
    done: boolean;
    /** 완독 처리한 책: 이미 있는 줄만 체크하고 새로 넣지는 않는다 */
    finished: boolean;
}

/** 부제와 덧말을 뗀 제목 (북러닝 TitleEditor의 shortenTitle) */
export const shortBookTitle = (title = ''): string => {
    const head = title.split(/\s[-–—:]\s/)[0].split(/\s*[(（[]/)[0].split(',')[0].trim();
    return head || title.trim();
};

const dayMs = (date: string): number => Date.parse(`${date}T00:00:00Z`);

const DAY_MS = 86_400_000;

/** 어제까지 못 읽어 오늘로 넘어온 쪽수. 하루치까지만 넘기고 그보다 많으면 남은 날에 나눈다 */
const carriedPages = (book: ReadingBook, total: number, targetMs: number, todayMs: number): number => {
    if (targetMs < todayMs) return 0;
    const base = book.targetResetDate && book.resetPageCount != null ? book.targetResetDate : book.startDate;
    const baseMs = base ? dayMs(String(base).slice(0, 10)) : NaN;
    const history = Object.entries(book.readingHistory ?? {}).map(([date, pages]) => [dayMs(date), pages] as const);
    const readBefore = (ms: number) => history.reduce((sum, [date, pages]) => (date < ms ? sum + pages : sum), book.initialPage ?? 0);

    let goal = 0; // 전날 닿기로 한 쪽
    let carried = 0;
    for (let ms = Number.isNaN(baseMs) ? todayMs - DAY_MS : baseMs; ms <= todayMs; ms += DAY_MS) {
        const start = readBefore(ms);
        const days = Math.max(1, Math.round((targetMs - ms) / DAY_MS));
        const left = Math.max(0, total - start);
        carried = Math.min(Math.max(0, goal - start), Math.ceil(left / days));
        goal = start + carried + Math.ceil((left - carried) / days);
    }
    return carried;
};

/** @param day 논리적 오늘 (yyyy-MM-dd, 5시 경계) */
export const planBook = (book: ReadingBook, day: string): BookPlan | null => {
    const total = book.totalPages ?? 0;
    const status = book.status || 'reading';
    const finished = status === 'completed';
    if (!book.title || total <= 0 || !book.targetDate || (status !== 'reading' && !finished)) return null;

    let read = book.initialPage ?? 0;
    let today = 0;
    for (const [date, pages] of Object.entries(book.readingHistory ?? {})) {
        read += pages;
        // 북러닝은 자정에 날이 바뀐다. 새벽에 읽은 것은 다음 날짜로 적히지만 여기서는 아직 오늘이다
        if (date >= day) today += pages;
    }
    const before = read - today;
    const daysLeft = Math.round((dayMs(book.targetDate) - dayMs(day)) / 86_400_000);
    // 목표일이 지났으면 '남은 전부'가 오늘 몫이 되어 쓸모가 없다
    if (Number.isNaN(daysLeft) || before >= total || (daysLeft < 0 && !finished)) return null;

    const carried = carriedPages(book, total, dayMs(book.targetDate), dayMs(day));
    const goal = Math.min(total, before + carried + Math.ceil((total - before - carried) / Math.max(1, daysLeft)));
    const ebook = book.pageMode === 'ebook' && (book.ebookTotalPages ?? 0) > 0 ? book.ebookTotalPages! / total : 1;
    const show = (n: number) => (n <= 0 ? 0 : Math.max(1, Math.round(n * ebook)));
    const minutes = book.minutesPerPage && book.minutesPerPage > 0
        ? Math.max(5, Math.round((goal - before) * book.minutesPerPage / 5) * 5)
        : undefined;

    return {
        bookId: book.id,
        title: shortBookTitle(book.title),
        pages: Math.max(1, show(goal) - show(before)),
        endPage: show(goal),
        ...(minutes ? { minutes } : {}),
        done: read >= goal,
        finished,
    };
};

export const planBooks = (books: ReadingBook[], day: string): BookPlan[] =>
    books.map(b => planBook(b, day)).filter((p): p is BookPlan => p !== null);

const amountText = (p: BookPlan) => `${p.pages}쪽 (${p.endPage}쪽까지)`;
/** '📖 에세 1 44쪽 (96쪽까지) (1h10m)' — 쪽수가 맨 앞이라 Trace의 쪽당 예상도 그대로 쓴다 */
export const bookLineText = (p: BookPlan): string =>
    `📖 ${p.title} ${amountText(p)}${p.minutes ? ` (${formatDuration(p.minutes)})` : ''}`;

const AMOUNT_RE = /(\d+)쪽 \((\d+)쪽까지\)(?: \((?:\d+h)?\s*(?:\d+m)?\))?/;

/** 이 날짜에 이미 넣은 책의 표시 (반복 일정 id와 함께 appliedRepeats에 둔다) */
export const bookMark = (bookId: string): string => `book:${bookId}`;

/**
 * 오늘 목록을 책 계획에 맞춘다.
 * - 없으면 한 번만 넣는다. 지웠으면(applied에 표시만 남음) 다시 넣지 않는다.
 * - 북러닝에서 오늘 몫을 다 읽었으면 체크한다. 체크를 풀지는 않는다.
 * - 목표가 바뀌었으면 분량만 고친다. 직접 고쳐 쓴 줄은 건드리지 않는다.
 */
export const applyBookPlans = (
    content: string,
    plans: BookPlan[],
    applied: string[],
): { content: string; added: BookPlan[]; marks: string[] } => {
    const lines = content.split('\n');
    const added: BookPlan[] = [];
    const marks: string[] = [];

    for (const plan of plans) {
        const name = `📖 ${plan.title}`;
        const at = lines.findIndex(line => {
            const m = line.match(/^[\t ]*- \[[ x>]\] (.*)$/);
            const i = m ? m[1].indexOf(name) : -1;
            // '에세 1'이 '에세 10'에 걸리지 않게 제목 뒤가 끊기는지 본다
            return i !== -1 && /^(?:\s|$)/.test(m![1].slice(i + name.length));
        });

        if (at === -1) {
            if (applied.includes(bookMark(plan.bookId)) || plan.finished) continue;
            const line = `- [${plan.done ? 'x' : ' '}] ${bookLineText(plan)}`;
            // 빈 본문이나 끝 개행 뒤에 빈 줄을 남기지 않는다
            if (lines[lines.length - 1] === '') lines[lines.length - 1] = line; else lines.push(line);
            added.push(plan);
            marks.push(bookMark(plan.bookId));
            continue;
        }

        if (!/^[\t ]*- \[ \] /.test(lines[at])) continue;
        const amount = lines[at].match(AMOUNT_RE);
        if (amount && !plan.finished && (Number(amount[1]) !== plan.pages || Number(amount[2]) !== plan.endPage)) {
            lines[at] = lines[at].replace(AMOUNT_RE, bookLineText(plan).slice(name.length + 1));
        }
        if (plan.done) lines[at] = lines[at].replace('- [ ] ', '- [x] ');
        // 다른 날에서 옮겨 온 줄이면 표시를 남겨, 지운 뒤에 새로 들어오지 않게 한다
        if (!applied.includes(bookMark(plan.bookId))) marks.push(bookMark(plan.bookId));
    }
    return { content: lines.join('\n'), added, marks };
};
