import {
    collection,
    doc,
    getDocs,
    getDoc,
    getDocFromCache,
    getDocsFromCache,
    addDoc,
    updateDoc,
    deleteDoc,
    query,
    where,
    orderBy,
    limit,
    Timestamp,
    setDoc,
    writeBatch,
    deleteField,
    type Query,
    type QuerySnapshot,
} from 'firebase/firestore';
import { db } from './firebase';

/**
 * 서버에서 읽되, 기기(IndexedDB) 캐시에 결과가 있으면 그것을 먼저 onCached로 알려 준다.
 * getDocs는 온라인이면 늘 서버 응답을 기다려서, 탭을 열 때마다 왕복 시간만큼 빈 화면이었다.
 * 서버 응답이 먼저 오면 캐시 결과는 버린다 (최신본을 옛것으로 덮지 않게).
 */
const readDocs = async <T>(q: Query, map: (snap: QuerySnapshot) => T, onCached?: (data: T) => void): Promise<T> => {
    const server = getDocs(q);
    if (onCached) {
        let serverDone = false;
        server.then(() => { serverDone = true; }, () => { serverDone = true; });
        try {
            const cached = await getDocsFromCache(q);
            if (!cached.empty && !serverDone) onCached(map(cached));
        } catch { /* 캐시에 없거나 아직 확정되지 않은 값이 있으면 서버 결과만 쓴다 */ }
    }
    return map(await server);
};
import { startOfDay, format as formatDateFns } from 'date-fns';
import { getDueRules, getEffectivePostDate } from '../utils/expenseUtils';
import type { TogglRow } from '../utils/taskEstimate';
import { missRecordId, type MissRecord } from '../utils/missReasons';
import type { Expense, ExpenseCategory, RecurringExpense, SleepCoaching, SleepCoachingRecord, Todo, RecurringTodo, Worry, WorryEntry, BrainDump, BrainDumpStatus, BrainDumpInsight, DailyReflection, MonthlyReview, MonthlyInsight, EntryPhoto } from '../types/types';

const EXPENSES_COLLECTION = 'expenses';

// Expense functions
export const addExpense = async (
    userId: string,
    description: string,
    amount: number,
    category: ExpenseCategory,
    date?: Date
) => {
    try {
        const timestamp = date ? Timestamp.fromDate(date) : Timestamp.now();
        const docRef = await addDoc(collection(db, `users/${userId}/${EXPENSES_COLLECTION}`), {
            description,
            amount,
            category,
            timestamp,
            createdAt: Timestamp.now(),
        });
        return docRef.id;
    } catch (e) {
        console.error("Error adding expense: ", e);
        throw e;
    }
};

export const addBatchExpenses = async (
    userId: string,
    expenses: Array<{
        description: string;
        amount: number;
        category: ExpenseCategory;
    }>,
    date?: Date
) => {
    try {
        const timestamp = date ? Timestamp.fromDate(date) : Timestamp.now();
        const promises = expenses.map(expense =>
            addDoc(collection(db, `users/${userId}/${EXPENSES_COLLECTION}`), {
                description: expense.description,
                amount: expense.amount,
                category: expense.category,
                timestamp,
                createdAt: Timestamp.now(),
            })
        );
        await Promise.all(promises);
    } catch (e) {
        console.error("Error adding batch expenses: ", e);
        throw e;
    }
};

export const getExpenses = async (userId: string, startDate?: Date, endDate?: Date) => {
    try {
        let q = query(
            collection(db, `users/${userId}/${EXPENSES_COLLECTION}`),
            orderBy("timestamp", "desc")
        );

        if (startDate) {
            q = query(q, where("timestamp", ">=", Timestamp.fromDate(startDate)));
        }
        if (endDate) {
            q = query(q, where("timestamp", "<=", Timestamp.fromDate(endDate)));
        }

        const querySnapshot = await getDocs(q);
        return querySnapshot.docs.map(doc => ({
            id: doc.id,
            ...doc.data(),
            timestamp: doc.data().timestamp.toDate(),
        })) as Expense[];
    } catch (e) {
        console.error("Error getting expenses: ", e);
        throw e;
    }
};

export const deleteExpense = async (userId: string, expenseId: string) => {
    try {
        await deleteDoc(doc(db, `users/${userId}/${EXPENSES_COLLECTION}`, expenseId));
    } catch (e) {
        console.error("Error deleting expense: ", e);
        throw e;
    }
};

// ===== 반복 지출(구독료 등) =====
const RECURRING_COLLECTION = 'recurringExpenses';

export const getRecurringExpenses = async (userId: string, onCached?: (rules: RecurringExpense[]) => void): Promise<RecurringExpense[]> => {
    return readDocs(collection(db, `users/${userId}/${RECURRING_COLLECTION}`), snap => snap.docs
        .map(d => ({
            id: d.id,
            ...d.data(),
            createdAt: d.data().createdAt?.toDate() ?? new Date(),
            updatedAt: d.data().updatedAt?.toDate() ?? new Date(),
        }) as RecurringExpense)
        .sort((a, b) => a.dayOfMonth - b.dayOfMonth), onCached);
};

export const addRecurringExpense = async (
    userId: string,
    data: { description: string; amount: number; category: ExpenseCategory; dayOfMonth: number }
): Promise<string> => {
    const docRef = await addDoc(collection(db, `users/${userId}/${RECURRING_COLLECTION}`), {
        ...data,
        active: true,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
    });
    return docRef.id;
};

export const updateRecurringExpense = async (
    userId: string,
    ruleId: string,
    data: Partial<Pick<RecurringExpense, 'description' | 'amount' | 'category' | 'dayOfMonth' | 'active' | 'lastPostedMonth'>>
): Promise<void> => {
    await updateDoc(doc(db, `users/${userId}/${RECURRING_COLLECTION}`, ruleId), {
        ...data,
        updatedAt: Timestamp.now(),
    });
};

export const deleteRecurringExpense = async (userId: string, ruleId: string): Promise<void> => {
    await deleteDoc(doc(db, `users/${userId}/${RECURRING_COLLECTION}`, ruleId));
};

/**
 * 이번 달 지정일이 지났는데 아직 기록되지 않은 반복 지출을 실제 지출로 만든다.
 * lastPostedMonth를 먼저 갱신해 중복 입력을 막는다.
 * 지난 달치를 소급 입력하지는 않는다 — 해지했을 수도 있는 항목을 임의로 만들지 않기 위함.
 * @returns 이번에 자동 입력된 내역명 목록
 */
export const applyDueRecurringExpenses = async (userId: string, now: Date = new Date()): Promise<string[]> => {
    const rules = await getRecurringExpenses(userId);
    const due = getDueRules(rules, now);
    if (due.length === 0) return [];

    const monthKey = formatDateFns(now, 'yyyy-MM');
    const posted: string[] = [];

    for (const rule of due) {
        try {
            // 먼저 표시해 두면 중간에 실패해도 같은 달에 중복으로 쌓이지 않는다
            await updateRecurringExpense(userId, rule.id, { lastPostedMonth: monthKey });
            await addExpense(
                userId,
                rule.description,
                rule.amount,
                rule.category,
                getEffectivePostDate(rule.dayOfMonth, now)
            );
            posted.push(rule.description);
        } catch (e) {
            console.error('Failed to post recurring expense:', rule.description, e);
        }
    }
    return posted;
};

// Generic Entry functions
export const deleteEntry = async (userId: string, entryId: string, collectionName: string) => {
    try {
        await deleteDoc(doc(db, `users/${userId}/${collectionName}`, entryId));
    } catch (e) {
        console.error("Error deleting entry: ", e);
        throw e;
    }
};

export const toggleEntryPin = async (userId: string, entryId: string, currentStatus: boolean, collectionName: string) => {
    try {
        const docRef = doc(db, `users/${userId}/${collectionName}`, entryId);
        await updateDoc(docRef, {
            isPinned: !currentStatus,
            updatedAt: Timestamp.now()
        });
    } catch (e) {
        console.error("Error toggling pin: ", e);
        throw e;
    }
};

export const addEntry = async (
    userId: string,
    content: string,
    tags: string[],
    category: string,
    date?: Date,
    collectionName: string = 'entries',
    isPinned: boolean = false,
    photos: EntryPhoto[] = []
) => {
    try {
        const timestamp = date ? Timestamp.fromDate(date) : Timestamp.now();
        const docRef = await addDoc(collection(db, `users/${userId}/${collectionName}`), {
            content,
            tags,
            category,
            timestamp,
            isPinned,
            createdAt: Timestamp.now(),
            ...(photos.length ? { photos } : {}),
        });
        return docRef.id;
    } catch (e) {
        console.error("Error adding entry: ", e);
        throw e;
    }
};

export const getEntries = async (userId: string, collectionName: string = 'entries') => {
    try {
        const q = query(
            collection(db, `users/${userId}/${collectionName}`),
            orderBy("timestamp", "desc")
        );
        const querySnapshot = await getDocs(q);
        return querySnapshot.docs.map(doc => ({
            id: doc.id,
            ...doc.data(),
            timestamp: doc.data().timestamp.toDate(),
        })) as any[]; // Using any[] to avoid circular dependency issues if Entry type isn't perfectly aligned
    } catch (e) {
        console.error("Error getting entries: ", e);
        throw e;
    }
};

export const updateEntry = async (userId: string, entryId: string, content: string, collectionName: string = 'entries', extraData: any = {}) => {
    try {
        const entryRef = doc(db, `users/${userId}/${collectionName}`, entryId);
        await updateDoc(entryRef, {
            content,
            ...extraData,
            updatedAt: Timestamp.now()
        });
    } catch (e) {
        console.error("Error updating entry: ", e);
        throw e;
    }
};

// Todo functions
export const saveTodo = async (
    userId: string,
    date: Date,
    content: string,
    collectionName: string = 'todos',
    /** 이 날짜에 넣은 반복 일정 id 목록. 넘기지 않으면 기존 값이 유지된다 */
    appliedRepeats?: string[],
    /** 매일 루틴을 채워 넣었는지. 넘기지 않으면 기존 값이 유지된다 */
    templateFilled?: boolean,
) => {
    try {
        // Normalize to start of day to ensure consistent date storage
        const normalizedDate = startOfDay(date);

        // Use local date to avoid timezone issues
        const year = normalizedDate.getFullYear();
        const month = String(normalizedDate.getMonth() + 1).padStart(2, '0');
        const day = String(normalizedDate.getDate()).padStart(2, '0');
        const dateStr = `${year}-${month}-${day}`; // YYYY-MM-DD
        const docRef = doc(db, `users/${userId}/${collectionName}`, dateStr);

        const payload: Record<string, unknown> = {
            content,
            date: Timestamp.fromDate(normalizedDate),
            updatedAt: Timestamp.now()
        };
        if (appliedRepeats) payload.appliedRepeats = appliedRepeats;
        if (templateFilled !== undefined) payload.templateFilled = templateFilled;

        await setDoc(docRef, payload, { merge: true });
    } catch (e) {
        console.error("Error saving todo: ", e);
        throw e;
    }
};

/**
 * 그날 직접 정한 취침 시각('HH:mm')을 날짜 문서에 둔다. null이면 지운다(평균으로 돌아간다).
 * 본문 저장과 같은 문서지만 병합 저장이라 서로 덮어쓰지 않는다.
 * 문서가 아직 없을 때도 날짜 조회에서 빠지지 않도록 date를 함께 적는다.
 */
export const saveTodoBedtime = async (
    userId: string,
    date: Date,
    bedtime: string | null,
    collectionName: string = 'todos',
) => {
    const normalizedDate = startOfDay(date);
    const docRef = doc(db, `users/${userId}/${collectionName}`, formatDateFns(normalizedDate, 'yyyy-MM-dd'));
    await setDoc(docRef, {
        plannedBedtime: bedtime ?? deleteField(),
        date: Timestamp.fromDate(normalizedDate),
    }, { merge: true });
};

export const getTodo = async (userId: string, date: Date, collectionName: string = 'todos') => {
    try {
        // Use local date to avoid timezone issues
        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, '0');
        const day = String(date.getDate()).padStart(2, '0');
        const dateStr = `${year}-${month}-${day}`; // YYYY-MM-DD
        const docRef = doc(db, `users/${userId}/${collectionName}`, dateStr);
        const docSnap = await getDoc(docRef);

        if (docSnap.exists()) {
            return {
                id: docSnap.id,
                ...docSnap.data(),
                date: docSnap.data().date.toDate(),
                updatedAt: docSnap.data().updatedAt?.toDate() || new Date(),
            } as Todo;
        }
        return null;
    } catch (e) {
        console.error("Error getting todo: ", e);
        throw e;
    }
};

const todosRangeQuery = (userId: string, startDate: Date, endDate: Date, collectionName: string) => query(
    collection(db, `users/${userId}/${collectionName}`),
    where("date", ">=", Timestamp.fromDate(startDate)),
    where("date", "<=", Timestamp.fromDate(endDate)),
    orderBy("date", "desc")
);

/**
 * 기기(IndexedDB) 캐시에 있는 그날 투두. 서버를 기다리지 않고 바로 그리기 위해 쓴다.
 * 캐시에 없으면 undefined, 캐시에 '없는 문서'로 남아 있으면 null.
 * (getDoc은 온라인이면 늘 서버 응답을 기다려서, 탭을 열 때마다 왕복 시간만큼 빈 화면이었다)
 */
export const getTodoFromCache = async (userId: string, date: Date, collectionName: string = 'todos'): Promise<Todo | null | undefined> => {
    try {
        const snap = await getDocFromCache(doc(db, `users/${userId}/${collectionName}`, formatDateFns(date, 'yyyy-MM-dd')));
        if (!snap.exists()) return null;
        const data = snap.data();
        return { id: snap.id, ...data, date: data.date?.toDate?.() ?? date, updatedAt: data.updatedAt?.toDate?.() ?? new Date() } as Todo;
    } catch {
        return undefined;
    }
};

/** 기간 투두를 기기 캐시에서만 (없거나 못 읽으면 null) */
export const getTodosFromCache = async (userId: string, startDate: Date, endDate: Date, collectionName: string = 'todos'): Promise<Todo[] | null> => {
    try {
        const snap = await getDocsFromCache(todosRangeQuery(userId, startDate, endDate, collectionName));
        if (snap.empty) return null;
        return snap.docs.map(d => ({ id: d.id, ...d.data(), date: d.data().date.toDate() })) as Todo[];
    } catch {
        return null;
    }
};

export const getTodos = async (userId: string, startDate: Date, endDate: Date, collectionName: string = 'todos', onCached?: (todos: Todo[]) => void) => {
    try {
        const q = todosRangeQuery(userId, startDate, endDate, collectionName);
        return await readDocs(q, snap => snap.docs.map(doc => ({
            id: doc.id,
            ...doc.data(),
            date: doc.data().date.toDate(),
        })) as Todo[], onCached);
    } catch (e) {
        console.error("Error getting todos: ", e);
        throw e;
    }
};

export const getAllTodos = async (userId: string, collectionName: string = 'todos') => {
    try {
        const q = query(
            collection(db, `users/${userId}/${collectionName}`),
            orderBy("date", "desc")
        );

        const querySnapshot = await getDocs(q);
        return querySnapshot.docs
            // 날짜 문서가 아닌 것들 (date 필드가 없어 대개 쿼리에서 빠지지만 명시해 둔다)
            .filter(doc => doc.id !== 'template_default' && doc.id !== BACKLOG_DOC)
            .map(doc => ({
                id: doc.id,
                ...doc.data(),
                date: doc.data().date.toDate(),
            })) as Todo[];
    } catch (e) {
        console.error("Error getting all todos: ", e);
        throw e;
    }
};

export const saveTemplate = async (userId: string, content: string, collectionName: string = 'todos') => {
    try {
        const docRef = doc(db, `users/${userId}/${collectionName}`, 'template_default');
        await setDoc(docRef, {
            content,
            updatedAt: Timestamp.now()
        }, { merge: true });
    } catch (e) {
        console.error("Error saving template: ", e);
        throw e;
    }
};

// ============ 대기 목록 (날짜 없는 할 일) ============
// 날짜별 문서와 같은 컬렉션에 두되 date 필드를 넣지 않는다.
// getTodos·getAllTodos는 date로 조회·정렬하므로 이 문서는 자연히 빠진다.
const BACKLOG_DOC = 'backlog';

export const getBacklog = async (userId: string, collectionName: string = 'todos'): Promise<string> => {
    try {
        const docSnap = await getDoc(doc(db, `users/${userId}/${collectionName}`, BACKLOG_DOC));
        return docSnap.exists() ? (docSnap.data().content as string) ?? '' : '';
    } catch (e) {
        console.error("Error getting backlog: ", e);
        return '';
    }
};

export const saveBacklog = async (userId: string, content: string, collectionName: string = 'todos'): Promise<void> => {
    try {
        await setDoc(
            doc(db, `users/${userId}/${collectionName}`, BACKLOG_DOC),
            { content, updatedAt: Timestamp.now() },
            { merge: true },
        );
    } catch (e) {
        console.error("Error saving backlog: ", e);
        throw e;
    }
};

// ============ Toggl 요약 (예상 소요시간용) ============
// PC의 동기화 스크립트(scripts/sync-toggl.ts)가 써 둔다. 앱은 읽기만 한다.

export interface TogglSummary {
    rows: TogglRow[];
    updatedAt: Date | null;
}

export const getTogglSummary = async (userId: string): Promise<TogglSummary | null> => {
    try {
        const snap = await getDoc(doc(db, `users/${userId}/stats`, 'toggl'));
        if (!snap.exists()) return null;
        const data = snap.data();
        return {
            rows: Array.isArray(data.rows) ? (data.rows as TogglRow[]) : [],
            updatedAt: data.updatedAt?.toDate?.() ?? null,
        };
    } catch (e) {
        // 없어도 앱 기록만으로 예상한다
        console.error("Error getting Toggl summary: ", e);
        return null;
    }
};

// ============ 예상과 크게 어긋난 이유 ============
// 걸린 시간을 입력했는데 예상과 크게 어긋나면, 이유를 한 번 눌러 남긴다.
// 같은 날 같은 일을 다시 체크하면 덮어쓴다 (문서 ID가 날짜+이름).

const MISS_LOG_COLLECTION = 'missLog';

export const saveMissRecord = async (userId: string, record: MissRecord): Promise<void> => {
    await setDoc(
        doc(db, `users/${userId}/${MISS_LOG_COLLECTION}`, missRecordId(record.date, record.text)),
        { ...record, createdAt: Timestamp.now() },
    );
};

export const getMissRecords = async (userId: string, max = 200): Promise<MissRecord[]> => {
    try {
        const snap = await getDocs(query(
            collection(db, `users/${userId}/${MISS_LOG_COLLECTION}`),
            orderBy('at', 'desc'),
            limit(max),
        ));
        return snap.docs.map(d => {
            const v = d.data();
            return {
                date: v.date, text: v.text, expected: v.expected, actual: v.actual,
                kind: v.kind, direction: v.direction, reason: v.reason, at: v.at,
            } as MissRecord;
        });
    } catch (e) {
        console.error("Error getting miss records: ", e);
        return [];
    }
};

// ============ 반복 일정 ============

const RECURRING_TODOS_COLLECTION = 'recurringTodos';

export const getRecurringTodos = async (userId: string): Promise<RecurringTodo[]> => {
    const snap = await getDocs(collection(db, `users/${userId}/${RECURRING_TODOS_COLLECTION}`));
    return snap.docs.map(d => ({
        id: d.id,
        ...d.data(),
        createdAt: d.data().createdAt?.toDate() ?? new Date(),
        updatedAt: d.data().updatedAt?.toDate() ?? new Date(),
    }) as RecurringTodo);
};

export const addRecurringTodo = async (
    userId: string,
    rule: Pick<RecurringTodo, 'text' | 'kind' | 'weekday'> & Partial<Pick<RecurringTodo, 'nth' | 'anchorDate'>>,
): Promise<string> => {
    const ref = await addDoc(collection(db, `users/${userId}/${RECURRING_TODOS_COLLECTION}`), {
        ...rule,
        active: true,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
    });
    return ref.id;
};

export const updateRecurringTodo = async (
    userId: string,
    ruleId: string,
    data: Partial<Pick<RecurringTodo, 'text' | 'kind' | 'weekday' | 'nth' | 'anchorDate' | 'active'>>,
): Promise<void> => {
    await setDoc(
        doc(db, `users/${userId}/${RECURRING_TODOS_COLLECTION}`, ruleId),
        { ...data, updatedAt: Timestamp.now() },
        { merge: true },
    );
};

export const deleteRecurringTodo = async (userId: string, ruleId: string): Promise<void> => {
    await deleteDoc(doc(db, `users/${userId}/${RECURRING_TODOS_COLLECTION}`, ruleId));
};

export const getTemplate = async (userId: string, collectionName: string = 'todos') => {
    try {
        const docRef = doc(db, `users/${userId}/${collectionName}`, 'template_default');
        const docSnap = await getDoc(docRef);

        if (docSnap.exists()) {
            return docSnap.data().content as string;
        }
        return null;
    } catch (e) {
        console.error("Error getting template: ", e);
        throw e;
    }
};

// ============ Worry Functions ============

// Create new worry
export const createWorry = async (
    userId: string,
    title: string
): Promise<string> => {
    // Get current max order for new worry placement
    const existingWorries = await getActiveWorries(userId);
    const maxOrder = existingWorries.reduce((max, w) => Math.max(max, w.order ?? 0), 0);

    const worryRef = collection(db, 'users', userId, 'worries');
    const docRef = await addDoc(worryRef, {
        title,
        status: 'active',
        startDate: Timestamp.now(),
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
        order: maxOrder + 1,
    });
    return docRef.id;
};

// Get active worry (only one allowed) - DEPRECATED but kept for compatibility
export const getActiveWorry = async (userId: string): Promise<Worry | null> => {
    const worryRef = collection(db, 'users', userId, 'worries');
    const q = query(worryRef, where('status', '==', 'active'), limit(1));
    const snapshot = await getDocs(q);

    if (snapshot.empty) return null;

    const doc = snapshot.docs[0];
    return {
        id: doc.id,
        ...doc.data(),
        startDate: doc.data().startDate.toDate(),
        createdAt: doc.data().createdAt.toDate(),
        updatedAt: doc.data().updatedAt.toDate()
    } as Worry;
};

// Get all active worries
export const getActiveWorries = async (userId: string, onCached?: (worries: Worry[]) => void): Promise<Worry[]> => {
    const worryRef = collection(db, 'users', userId, 'worries');
    // Removed orderBy to avoid needing a composite index
    const q = query(worryRef, where('status', '==', 'active'));
    return readDocs(q, snapshot => sortActiveWorries(snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data(),
        startDate: doc.data().startDate.toDate(),
        createdAt: doc.data().createdAt.toDate(),
        updatedAt: doc.data().updatedAt.toDate(),
        order: doc.data().order
    } as Worry))), onCached);
};

// Client-side sort: order first (ascending), then createdAt (newest first) as fallback
const sortActiveWorries = (worries: Worry[]): Worry[] => {
    return worries.sort((a, b) => {
        if (a.order !== undefined && b.order !== undefined) {
            return a.order - b.order;
        }
        if (a.order !== undefined) return -1;
        if (b.order !== undefined) return 1;
        return b.createdAt.getTime() - a.createdAt.getTime();
    });
};

// Update worry orders (batch update for drag-and-drop reordering)
export const updateWorryOrders = async (
    userId: string,
    orderUpdates: Array<{ id: string; order: number }>
): Promise<void> => {
    const batch = writeBatch(db);
    for (const { id, order } of orderUpdates) {
        const worryRef = doc(db, 'users', userId, 'worries', id);
        batch.update(worryRef, { order, updatedAt: Timestamp.now() });
    }
    await batch.commit();
};

// Close worry with reflection
export const closeWorry = async (
    userId: string,
    worryId: string,
    reflection: Worry['reflection']
): Promise<void> => {
    const worryRef = doc(db, 'users', userId, 'worries', worryId);
    await updateDoc(worryRef, {
        status: 'closed',
        closedAt: Timestamp.now(),
        reflection,
        updatedAt: Timestamp.now(),
    });
};

// Delete worry and all its entries
export const deleteWorry = async (userId: string, worryId: string): Promise<void> => {
    // 1. Delete all entries in subcollection
    const entriesRef = collection(db, 'users', userId, 'worryEntries');
    const q = query(entriesRef, where('worryId', '==', worryId));
    const snapshot = await getDocs(q);

    const deletePromises = snapshot.docs.map(doc => deleteDoc(doc.ref));
    await Promise.all(deletePromises);

    // 2. Delete the worry document
    const worryRef = doc(db, 'users', userId, 'worries', worryId);
    await deleteDoc(worryRef);
};

// Get all closed worries (for history/insights)
export const getClosedWorries = async (userId: string, onCached?: (worries: Worry[]) => void): Promise<Worry[]> => {
    const worryRef = collection(db, 'users', userId, 'worries');
    const q = query(
        worryRef,
        where('status', '==', 'closed')
        // orderBy 제거 - 복합 인덱스 불필요하게 클라이언트 측 정렬
    );
    return readDocs(q, snapshot => snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data(),
        startDate: doc.data().startDate.toDate(),
        closedAt: doc.data().closedAt?.toDate(),
        createdAt: doc.data().createdAt.toDate(),
        updatedAt: doc.data().updatedAt.toDate()
    } as Worry))
        // 클라이언트 측 정렬 (closedAt 내림차순)
        .sort((a, b) => (b.closedAt?.getTime() || 0) - (a.closedAt?.getTime() || 0)), onCached);
};

// ============ WorryEntry Functions ============

// Add worry entry
export const addWorryEntry = async (
    userId: string,
    worryId: string,
    type: WorryEntry['type'],
    content: string,
    week: number,
    parentId?: string
): Promise<string> => {
    const entryRef = collection(db, 'users', userId, 'worryEntries');
    const docRef = await addDoc(entryRef, {
        worryId,
        type,
        content,
        week,
        parentId: parentId || null,
        timestamp: Timestamp.now(),
        createdAt: Timestamp.now(),
    });
    return docRef.id;
};

// Get entries for a specific worry
export const getWorryEntries = async (
    userId: string,
    worryId: string,
    onCached?: (entries: WorryEntry[]) => void
): Promise<WorryEntry[]> => {
    const entryRef = collection(db, 'users', userId, 'worryEntries');
    const q = query(
        entryRef,
        where('worryId', '==', worryId)
    );
    return readDocs(q, snapshot => snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data(),
        timestamp: doc.data().timestamp.toDate(),
        createdAt: doc.data().createdAt.toDate()
    } as WorryEntry)).sort((a, b) => {
        if (b.week !== a.week) return b.week - a.week;
        return b.timestamp.getTime() - a.timestamp.getTime();
    }), onCached);
};

// Update worry entry
export const updateWorryEntry = async (
    userId: string,
    entryId: string,
    content: string
): Promise<void> => {
    const entryRef = doc(db, 'users', userId, 'worryEntries', entryId);
    await updateDoc(entryRef, {
        content,
        updatedAt: Timestamp.now()
    });
};

// Delete worry entry
export const deleteWorryEntry = async (
    userId: string,
    entryId: string
): Promise<void> => {
    const entryRef = doc(db, 'users', userId, 'worryEntries', entryId);
    await deleteDoc(entryRef);
};

// ============ BrainDump Functions ============

const BRAIN_DUMPS_COLLECTION = 'brainDumps';

export const saveBrainDump = async (
    userId: string,
    content: string,
    durationMinutes: number,
    actualDurationSeconds: number,
    wordCount: number,
    status: BrainDumpStatus = 'writing'
): Promise<string> => {
    const docRef = await addDoc(
        collection(db, `users/${userId}/${BRAIN_DUMPS_COLLECTION}`),
        {
            content,
            durationMinutes,
            actualDurationSeconds,
            wordCount,
            status,
            insight: null,
            timestamp: Timestamp.now(),
            createdAt: Timestamp.now(),
            updatedAt: Timestamp.now(),
        }
    );
    return docRef.id;
};

export const updateBrainDump = async (
    userId: string,
    dumpId: string,
    data: Partial<{
        content: string;
        actualDurationSeconds: number;
        wordCount: number;
        status: BrainDumpStatus;
        insight: BrainDumpInsight | null;
    }>
): Promise<void> => {
    const docRef = doc(db, `users/${userId}/${BRAIN_DUMPS_COLLECTION}`, dumpId);
    await updateDoc(docRef, {
        ...data,
        updatedAt: Timestamp.now(),
    });
};

export const getBrainDumps = async (userId: string, onCached?: (dumps: BrainDump[]) => void): Promise<BrainDump[]> => {
    const q = query(
        collection(db, `users/${userId}/${BRAIN_DUMPS_COLLECTION}`),
        orderBy("timestamp", "desc")
    );
    return readDocs(q, snapshot => snapshot.docs.map(d => ({
        id: d.id,
        ...d.data(),
        timestamp: d.data().timestamp.toDate(),
        createdAt: d.data().createdAt.toDate(),
        updatedAt: d.data().updatedAt.toDate(),
    })) as BrainDump[], onCached);
};

export const deleteBrainDump = async (userId: string, dumpId: string): Promise<void> => {
    await deleteDoc(doc(db, `users/${userId}/${BRAIN_DUMPS_COLLECTION}`, dumpId));
};

// Daily Reflection functions
const REFLECTIONS_COLLECTION = 'dailyReflections';

export const saveReflection = async (userId: string, dateStr: string, content: string) => {
    const docRef = doc(db, `users/${userId}/${REFLECTIONS_COLLECTION}`, dateStr);
    if (!content.trim()) {
        await deleteDoc(docRef);
        return;
    }
    const [year, month, day] = dateStr.split('-').map(Number);
    await setDoc(docRef, {
        content: content.trim(),
        date: Timestamp.fromDate(new Date(year, month - 1, day)),
        updatedAt: Timestamp.now()
    }, { merge: true });
};

export const getReflections = async (userId: string, onCached?: (items: DailyReflection[]) => void): Promise<DailyReflection[]> => {
    const q = query(
        collection(db, `users/${userId}/${REFLECTIONS_COLLECTION}`),
        orderBy("date", "desc")
    );
    return readDocs(q, snap => snap.docs.map(d => ({
        id: d.id,
        ...d.data(),
        date: d.data().date.toDate(),
        updatedAt: d.data().updatedAt?.toDate() || new Date(),
    })) as DailyReflection[], onCached);
};

// 옵시디언 메모 수 (PC의 동기화 스크립트가 날짜별 개수만 올린다)
export interface NoteStatsGroup {
    /** 볼트 기준 폴더들 */
    folders: string[];
    days: Record<string, { created: number; edited: number }>;
}

export interface NoteStats {
    /** 원칙의 noteGroup id → 그 묶음의 날짜별 개수 */
    groups: Record<string, NoteStatsGroup>;
    updatedAt: Date | null;
}

export const getNoteStats = async (userId: string): Promise<NoteStats | null> => {
    const snap = await getDoc(doc(db, `users/${userId}/stats`, 'notes'));
    if (!snap.exists()) return null;
    const data = snap.data();
    const groups: Record<string, NoteStatsGroup> = { ...(data.groups ?? {}) };
    // 묶음이 생기기 전 형식: CS 폴더 하나만 folder·days로 올렸다
    if (!groups.cs && data.days) {
        groups.cs = { folders: data.folder ? [data.folder] : [], days: data.days };
    }
    return { groups, updatedAt: data.updatedAt?.toDate?.() ?? null };
};

// 못 지킨 날 직접 고른 이유: missDays/{yyyy-MM-dd} { reasons: string[] }
export const getMissDays = async (userId: string): Promise<Record<string, string[]>> => {
    const q = collection(db, `users/${userId}/missDays`);
    const snap = await getDocs(q).catch(() => getDocsFromCache(q));
    const out: Record<string, string[]> = {};
    snap.docs.forEach(d => { out[d.id] = (d.data().reasons ?? []) as string[]; });
    return out;
};

export const saveMissDay = async (userId: string, date: string, reasons: string[]): Promise<void> => {
    const ref = doc(db, `users/${userId}/missDays`, date);
    if (reasons.length === 0) await deleteDoc(ref);
    else await setDoc(ref, { reasons, updatedAt: Timestamp.now() });
};

// 원칙의 주간 목표를 직접 올린 기록: { [원칙 id]: { [주 월요일]: 목표 } }
export const getPrincipleTargets = async (userId: string): Promise<Record<string, Record<string, number>>> => {
    const ref = doc(db, `users/${userId}/settings`, 'principleTargets');
    const snap = await getDoc(ref).catch(() => getDocFromCache(ref));
    return snap.exists() ? (snap.data().overrides ?? {}) : {};
};

export const savePrincipleTargets = async (userId: string, overrides: Record<string, Record<string, number>>): Promise<void> => {
    await setDoc(doc(db, `users/${userId}/settings`, 'principleTargets'), { overrides, updatedAt: Timestamp.now() });
};

// 옛 옵시디언 일간노트 보관함 (PC 동기화가 달별로 올린다: obsidianArchive/{yyyy-MM}, 목차는 _index)
export interface ArchiveNote {
    /** yyyy-MM-dd (날짜 없는 옛 노트는 '') */
    d: string;
    /** 파일 이름 */
    t: string;
    /** 본문 */
    x: string;
}

export interface ObsidianArchive {
    notes: ArchiveNote[];
    /** 이 날짜(포함)까지 올라와 있다 */
    until: string;
}

/**
 * 보관함 전체를 읽는다. 목차(작음)만 서버에서 받고, 달별 문서는 지문(hash)이 같으면
 * 기기 캐시를 그대로 쓰고 바뀐 달만 서버에서 받는다. 처음 한 번만 전부(약 2.6MB) 받는다.
 * 보관함이 아직 없으면 null.
 */
export const getObsidianArchive = async (userId: string): Promise<ObsidianArchive | null> => {
    const col = `users/${userId}/obsidianArchive`;
    const indexRef = doc(db, col, '_index');
    let indexSnap;
    try {
        indexSnap = await getDoc(indexRef);
    } catch {
        indexSnap = await getDocFromCache(indexRef).catch(() => null);
    }
    if (!indexSnap || !indexSnap.exists()) return null;
    const index = indexSnap.data() as { groups?: Record<string, { hash: string }>; until?: string };
    const entries = Object.entries(index.groups ?? {});
    const groups = await Promise.all(entries.map(async ([key, { hash }]) => {
        const ref = doc(db, col, key);
        const cached = await getDocFromCache(ref).catch(() => null);
        if (cached?.exists() && cached.data().hash === hash) return (cached.data().notes ?? []) as ArchiveNote[];
        const fresh = await getDoc(ref).catch(() => cached);
        return (fresh?.exists() ? fresh.data().notes ?? [] : []) as ArchiveNote[];
    }));
    const notes = groups.flat().sort((a, b) => (b.d || '0').localeCompare(a.d || '0'));
    return { notes, until: index.until ?? '' };
};

// AI 월간 회고 functions (문서 ID = YYYY-MM)
const MONTHLY_INSIGHTS_COLLECTION = 'monthlyInsights';

export const saveMonthlyInsight = async (
    userId: string,
    monthKey: string,
    review: MonthlyReview,
    entryCount: number
): Promise<void> => {
    const docRef = doc(db, `users/${userId}/${MONTHLY_INSIGHTS_COLLECTION}`, monthKey);
    await setDoc(docRef, {
        review,
        entryCount,
        generatedAt: Timestamp.now(),
    });
};

export const getMonthlyInsight = async (userId: string, monthKey: string): Promise<MonthlyInsight | null> => {
    const docRef = doc(db, `users/${userId}/${MONTHLY_INSIGHTS_COLLECTION}`, monthKey);
    const snap = await getDoc(docRef);
    if (!snap.exists()) return null;
    const data = snap.data();
    return {
        id: snap.id,
        review: data.review as MonthlyReview,
        entryCount: data.entryCount ?? 0,
        generatedAt: data.generatedAt?.toDate() || new Date(),
    };
};

// 수면 코칭 (문서 ID = 주 시작일 yyyy-MM-dd)
const SLEEP_COACHING_COLLECTION = 'sleepCoaching';

export const saveSleepCoaching = async (
    userId: string,
    weekKey: string,
    coaching: SleepCoaching,
    scoreSnapshot: number
): Promise<void> => {
    const docRef = doc(db, `users/${userId}/${SLEEP_COACHING_COLLECTION}`, weekKey);
    await setDoc(docRef, { coaching, scoreSnapshot, generatedAt: Timestamp.now() });
};

export const getSleepCoaching = async (
    userId: string,
    weekKey: string
): Promise<SleepCoachingRecord | null> => {
    const snap = await getDoc(doc(db, `users/${userId}/${SLEEP_COACHING_COLLECTION}`, weekKey));
    if (!snap.exists()) return null;
    const data = snap.data();
    return {
        id: snap.id,
        coaching: data.coaching as SleepCoaching,
        scoreSnapshot: data.scoreSnapshot ?? 0,
        generatedAt: data.generatedAt?.toDate() || new Date(),
    };
};
