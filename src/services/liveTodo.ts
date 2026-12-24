/** 투두 합쳐 저장하기·실시간 받기(todoSync)를 Firestore에 잇는다 */
import { doc, getDocFromServer, onSnapshot, runTransaction, Timestamp } from 'firebase/firestore';
import { db } from './firebase';
import { RESUME_EVENT } from './resume';
import { TodoSync, type KeyValueStore, type SyncBackend, type TodoDoc } from '../utils/todoSync';

/** 문서 열쇠: uid|컬렉션|문서 id (yyyy-MM-dd 또는 backlog) */
export const todoKey = (userId: string, collectionName: string, docId: string): string => `${userId}|${collectionName}|${docId}`;

const refOf = (key: string) => {
    const [uid, coll, id] = key.split('|');
    return { ref: doc(db, `users/${uid}/${coll}`, id), id };
};

export const todoBackend: SyncBackend = {
    commit: async (key, rev, compute) => {
        const { ref, id } = refOf(key);
        await runTransaction(db, async tx => {
            const snap = await tx.get(ref);
            const next = compute(snap.exists() ? { ...snap.data(), content: snap.data().content ?? '' } as TodoDoc : null);
            const payload: Record<string, unknown> = { ...next, rev, updatedAt: Timestamp.now() };
            if (/^\d{4}-\d{2}-\d{2}$/.test(id)) {
                const [y, m, d] = id.split('-').map(Number);
                payload.date = Timestamp.fromDate(new Date(y, m - 1, d));
            }
            tx.set(ref, payload, { merge: true });
        });
    },
    read: async key => {
        const snap = await getDocFromServer(refOf(key).ref);
        return snap.exists() ? { ...snap.data(), content: snap.data().content ?? '' } as TodoDoc : null;
    },
};

const store: KeyValueStore = {
    getItem: k => localStorage.getItem(k),
    setItem: (k, v) => localStorage.setItem(k, v),
    removeItem: k => localStorage.removeItem(k),
    keys: () => { try { return Object.keys(localStorage); } catch { return []; } },
};

export const todoSync = new TodoSync(todoBackend, store);

/** 로그인하면: 지난번에 못 보낸 변경을 이어 보내고, 앱으로 돌아올 때마다 남은 것을 다시 보낸다 */
export const startTodoSync = (userId: string): (() => void) => {
    todoSync.adopt(`${userId}|`);
    const resend = () => { void todoSync.flushAll(`${userId}|`); };
    window.addEventListener(RESUME_EVENT, resend);
    return () => window.removeEventListener(RESUME_EVENT, resend);
};

export interface WatchedTodo {
    content: string;
    rev?: string;
    plannedBedtime?: string;
}

/**
 * 문서를 실시간으로 받는다. 서버가 확인해 준 내용만 넘긴다
 * (기기 캐시는 방금 저장한 것이 아직 없을 수 있어 화면을 되돌릴 수 있다).
 */
export const watchTodo = (key: string, fn: (doc: WatchedTodo) => void): (() => void) =>
    onSnapshot(refOf(key).ref, { includeMetadataChanges: true }, snap => {
        if (snap.metadata.fromCache || snap.metadata.hasPendingWrites || !snap.exists()) return;
        const data = snap.data();
        fn({ content: data.content ?? '', rev: data.rev, plannedBedtime: data.plannedBedtime });
    }, e => console.error('투두 실시간 받기가 끊겼습니다:', e));
