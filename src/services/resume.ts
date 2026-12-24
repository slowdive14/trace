/**
 * 앱으로 돌아왔을 때 서버에 바로 다시 연결한다.
 *
 * 폰은 앱이 뒤로 가 있는 동안 연결을 끊는데, Firestore는 끊긴 줄 모르고 한동안 기다려서
 * 돌아온 뒤에도 다른 기기에서 고친 것이 늦게 떴다. 잠깐이라도 자리를 비웠다 오면 연결을 새로 맺는다.
 * 다 되면 창에 'serein:resume'을 알린다 (한 번 읽기로 그리는 화면은 이때 다시 읽는다).
 */
import { disableNetwork, enableNetwork } from 'firebase/firestore';
import { db } from './firebase';

export const RESUME_EVENT = 'serein:resume';
/** 이만큼 넘게 뒤에 있었으면 연결이 죽었을 수 있다고 본다 */
const AWAY_MS = 10_000;

let hiddenAt: number | null = null;
let connecting: Promise<void> | null = null;
let lastEmit = 0;

const emit = () => {
    // visibilitychange와 focus가 거의 같이 온다. 한 번만 알린다
    if (Date.now() - lastEmit < 1000) return;
    lastEmit = Date.now();
    window.dispatchEvent(new Event(RESUME_EVENT));
};

const reconnect = (): Promise<void> => {
    connecting ??= (async () => {
        try {
            await disableNetwork(db);
        } catch (e) {
            console.warn('연결을 새로 맺지 못했습니다:', e);
        } finally {
            // 끊은 채로 남지 않게 다시 잇는 것은 반드시 시도한다
            await enableNetwork(db).catch(e => console.warn('다시 연결하지 못했습니다:', e));
            connecting = null;
        }
        emit();
    })();
    return connecting;
};

/** 연결을 새로 맺는 중이면 끝날 때까지 기다린다 (그사이 읽으면 기기에 남은 예전 내용이 온다) */
export const whenConnected = (): Promise<void> => connecting ?? Promise.resolve();

export const installResume = (): void => {
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
        const away = hiddenAt === null ? 0 : Date.now() - hiddenAt;
        hiddenAt = null;
        if (away >= AWAY_MS) void reconnect(); else emit();
    });
    // 뒤로 가기 등으로 얼려 둔 화면이 그대로 되살아난 경우
    window.addEventListener('pageshow', e => { if (e.persisted) void reconnect(); });
    window.addEventListener('online', emit);
    window.addEventListener('focus', () => { if (!connecting && document.visibilityState === 'visible') emit(); });
};
