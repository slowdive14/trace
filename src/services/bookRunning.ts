/**
 * 북러닝(readingtracker) 연동: 그쪽 Firestore의 책 목록을 실시간으로 읽는다. 읽기만 한다.
 *
 * 두 앱은 Firebase 프로젝트가 달라서 Trace 로그인으로는 북러닝을 읽을 수 없다. 두 번째 Firebase
 * 앱을 띄워 북러닝 계정으로 한 번 더 로그인한다(로그인은 이 기기에 남는다). 연결하지 않았으면
 * 아무것도 띄우지 않는다.
 *
 * 접속 설정(비밀이 아닌 웹용 공개 값)은 북러닝이 api/firebase-config로 내준다.
 */
import { getApps, initializeApp, type FirebaseOptions } from 'firebase/app';
import { getAuth, GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signOut, type Auth } from 'firebase/auth';
import { collection, getFirestore, onSnapshot, query, where } from 'firebase/firestore';
import type { ReadingBook } from '../utils/bookPlan';

const APP_NAME = 'bookRunning';
const CONFIG_URL = 'https://readingtracker.vercel.app/api/firebase-config';
const CONFIG_KEY = 'bookRunningConfig';
/** 연결한 적이 있는지. 없으면 앱을 켤 때 북러닝 쪽을 건드리지 않는다 */
const LINKED_KEY = 'bookRunningLinked';

export const isBookRunningLinked = (): boolean => {
    try { return localStorage.getItem(LINKED_KEY) === '1'; } catch { return false; }
};

const isConfig = (c: unknown): c is FirebaseOptions =>
    !!c && typeof c === 'object' && ['apiKey', 'projectId', 'authDomain'].every(k => typeof (c as Record<string, unknown>)[k] === 'string');

const loadConfig = async (): Promise<FirebaseOptions> => {
    try {
        const saved = JSON.parse(localStorage.getItem(CONFIG_KEY) ?? 'null');
        if (isConfig(saved)) return saved;
    } catch { /* 새로 받는다 */ }
    const res = await fetch(CONFIG_URL);
    if (!res.ok) throw new Error(`북러닝 설정을 받지 못했습니다 (${res.status})`);
    const config = await res.json();
    if (!isConfig(config)) throw new Error('북러닝 설정이 올바르지 않습니다');
    try { localStorage.setItem(CONFIG_KEY, JSON.stringify(config)); } catch { /* 다음에 다시 받는다 */ }
    return config;
};

const connect = async (): Promise<Auth> => {
    const app = getApps().find(a => a.name === APP_NAME) ?? initializeApp(await loadConfig(), APP_NAME);
    return getAuth(app);
};

/** 연결 창을 열 때 미리 불러 둔다. 누른 뒤에 받으면 늦어서 브라우저가 팝업을 막을 수 있다 */
export const prepareBookRunning = (): Promise<Auth> => connect();

export const linkBookRunning = async (): Promise<string> => {
    const auth = await connect();
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    const { user } = await signInWithPopup(auth, provider);
    localStorage.setItem(LINKED_KEY, '1');
    window.dispatchEvent(new Event(LINK_EVENT));
    return user.email ?? '';
};

export const unlinkBookRunning = async (): Promise<void> => {
    if (!isBookRunningLinked()) return;
    try { await signOut(await connect()); }
    finally {
        localStorage.removeItem(LINKED_KEY);
        localStorage.removeItem(CONFIG_KEY);
        window.dispatchEvent(new Event(LINK_EVENT));
    }
};

/** 연결하거나 끊으면 난다 */
export const LINK_EVENT = 'bookrunning-link';

/** 책 목록을 실시간으로 받는다. 로그인이 풀려 있으면 부르지 않는다 */
export const watchBooks = (fn: (books: ReadingBook[]) => void): (() => void) => {
    let closed = false;
    let offAuth = () => { };
    let offBooks = () => { };
    connect().then(auth => {
        if (closed) return;
        offAuth = onAuthStateChanged(auth, user => {
            offBooks();
            offBooks = () => { };
            if (!user) return;
            offBooks = onSnapshot(
                query(collection(getFirestore(auth.app), 'books'), where('userId', '==', user.uid)),
                snap => fn(snap.docs.map(d => ({ ...d.data(), id: d.id }) as ReadingBook)),
                e => console.error('북러닝 책을 받지 못했습니다:', e),
            );
        });
    }).catch(e => console.error('북러닝에 연결하지 못했습니다:', e));
    return () => { closed = true; offAuth(); offBooks(); };
};

/** 로그인 실패를 사람이 읽을 말로 */
export const describeLinkError = (e: unknown): string => {
    const code = (e as { code?: string })?.code ?? '';
    if (code === 'auth/unauthorized-domain') {
        return `북러닝 Firebase의 '승인된 도메인'에 ${window.location.hostname}이 없습니다. 콘솔에서 추가한 뒤 다시 눌러 주세요.`;
    }
    if (code === 'auth/popup-blocked') return '브라우저가 로그인 창을 막았습니다. 팝업을 허용하고 다시 눌러 주세요.';
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return '로그인 창이 닫혔습니다.';
    return (e as Error)?.message || '연결하지 못했습니다.';
};
