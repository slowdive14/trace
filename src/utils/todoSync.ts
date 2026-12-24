/**
 * 투두를 여러 기기에서 고쳐도 서로 덮어쓰지 않게 저장하고, 다른 기기의 변경을 화면에 바로 반영한다.
 *
 * - 저장(TodoSync): 고친 내용을 먼저 이 기기(localStorage)에 적어 두고, 서버의 최신본을 읽어
 *   합친 뒤 저장한다. 오프라인이거나 앱이 바로 꺼져도 적어 둔 것이 남아 나중에 다시 보낸다.
 * - 화면(LiveTodo): 마지막으로 서로 맞춘 내용(synced)을 기억해 두고, 다른 기기의 변경이 오면
 *   아직 저장하지 않은 내 변경과 합쳐 보여 준다.
 *
 * Firestore와 분리해 두어 느리고 끊기는 네트워크를 흉내 내 시험할 수 있다 (todoSync.test.ts).
 */
import { mergeTodo } from './todoMerge';

export interface TodoDoc {
    content: string;
    templateFilled?: boolean;
    appliedRepeats?: string[];
}

export interface TodoChange {
    /** 이 변경을 시작할 때의 내용 */
    base: string;
    /** 고친 내용 */
    mine: string;
    /** 매일 루틴을 채웠는지. false는 문서를 새로 만들 때만 적는다 */
    templateFilled?: boolean;
    /** 넣은 반복 일정 id (서버에 있던 것과 합친다) */
    appliedRepeats?: string[];
}

export interface SyncBackend {
    /** 서버의 최신본을 읽어 compute한 결과를 한 번에(트랜잭션으로) 저장한다 */
    commit(key: string, rev: string, compute: (server: TodoDoc | null) => TodoDoc): Promise<void>;
    /** 서버의 지금 내용 */
    read(key: string): Promise<TodoDoc | null>;
}

export interface KeyValueStore {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
    keys(): string[];
}

interface Entry extends TodoChange {
    id: string;
    at: number;
    /** 앱을 다시 켜며 이어받은 것 */
    adopted?: boolean;
}

export interface Committed {
    /** 내가 보낸 내용 */
    sent: string;
    /** 서버에서 합쳐져 저장된 내용 */
    merged: string;
}

const PREFIX = 'todoOutbox:';
const COMMIT_TIMEOUT = 15_000;
const RETRY_MS = 30_000;
/** 막 적힌 대기분은 다른 창이 보내는 중일 수 있어 이만큼 기다렸다 이어받는다 */
const ADOPT_AFTER = 5_000;

const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const union = (a?: string[], b?: string[]) => (a || b ? [...new Set([...(a ?? []), ...(b ?? [])])] : undefined);

export const mergeInto = (server: TodoDoc | null, change: TodoChange): TodoDoc => {
    const content = server ? mergeTodo(change.base, change.mine, server.content) : change.mine;
    const templateFilled = change.templateFilled === false && server ? undefined : change.templateFilled;
    const appliedRepeats = change.appliedRepeats && union(server?.appliedRepeats, change.appliedRepeats);
    return {
        content,
        ...(templateFilled !== undefined ? { templateFilled } : {}),
        ...(appliedRepeats ? { appliedRepeats } : {}),
    };
};

export class TodoSync {
    private entries = new Map<string, Entry>();
    private running = new Map<string, Promise<boolean>>();
    private ownRevs = new Map<string, Set<string>>();
    private lastRev = new Map<string, string>();
    private listeners = new Map<string, Set<(c: Committed) => void>>();
    private retryTimer: ReturnType<typeof setTimeout> | null = null;
    private backend: SyncBackend;
    private store: KeyValueStore;

    constructor(backend: SyncBackend, store: KeyValueStore) {
        this.backend = backend;
        this.store = store;
    }

    hasPending(key: string): boolean {
        return this.entries.has(key);
    }

    pendingKeys(prefix = ''): string[] {
        return [...this.entries.keys()].filter(k => k.startsWith(prefix));
    }

    /** 아직 서버에 못 보낸 변경을 얹은 내용 (null = 문서가 없거나 아직 모름) */
    overlay(key: string, content: string | null): string {
        const e = this.entries.get(key);
        if (!e) return content ?? '';
        return content === null ? e.mine : mergeTodo(e.base, e.mine, content);
    }

    /** 내가 저장한 것 중 이미 지난 판인지 (늦게 도착한 내 예전 저장이 화면을 되돌리지 않게) */
    isOldRev(key: string, rev?: string): boolean {
        return !!rev && rev !== this.lastRev.get(key) && !!this.ownRevs.get(key)?.has(rev);
    }

    onCommitted(key: string, fn: (c: Committed) => void): () => void {
        const set = this.listeners.get(key) ?? new Set();
        this.listeners.set(key, set);
        set.add(fn);
        return () => { set.delete(fn); };
    }

    /** 변경을 적어 두고 보낸다. 서버까지 저장됐으면 true, 나중에 다시 보낼 것으로 남았으면 false */
    queue(key: string, change: TodoChange): Promise<boolean> {
        const old = this.entries.get(key);
        const entry: Entry = old
            ? {
                base: old.base,
                mine: change.base === old.mine ? change.mine : mergeTodo(change.base, change.mine, old.mine),
                templateFilled: old.templateFilled || change.templateFilled || (change.templateFilled ?? old.templateFilled),
                appliedRepeats: union(old.appliedRepeats, change.appliedRepeats),
                id: newId(),
                at: Date.now(),
            }
            : { ...change, id: newId(), at: Date.now() };
        this.put(key, entry);
        return this.flush(key);
    }

    /** 한 문서씩 차례로 보낸다. 보내는 사이 더 고쳤으면 이어서 보낸다 */
    flush(key: string): Promise<boolean> {
        const current = this.running.get(key);
        if (current) return current;
        const run = this.drain(key).finally(() => this.running.delete(key));
        this.running.set(key, run);
        return run;
    }

    async flushAll(prefix = ''): Promise<boolean> {
        const results = await Promise.all(this.pendingKeys(prefix).map(k => this.flush(k)));
        return results.every(Boolean);
    }

    /** 앱이 꺼지며 남은 변경을 이어받는다 */
    adopt(prefix = ''): void {
        for (const k of this.store.keys()) {
            if (!k.startsWith(PREFIX + prefix)) continue;
            const key = k.slice(PREFIX.length);
            if (this.entries.has(key)) continue;
            const entry = this.stored(key);
            if (!entry) continue;
            this.entries.set(key, { ...entry, adopted: true });
            const wait = Math.max(0, entry.at + ADOPT_AFTER - Date.now());
            setTimeout(() => { void this.flush(key); }, Math.min(wait, ADOPT_AFTER));
        }
    }

    private stored(key: string): Entry | null {
        try {
            const raw = this.store.getItem(PREFIX + key);
            return raw ? (JSON.parse(raw) as Entry) : null;
        } catch {
            return null;
        }
    }

    private put(key: string, entry: Entry): void {
        this.entries.set(key, entry);
        try {
            this.store.setItem(PREFIX + key, JSON.stringify(entry));
        } catch { /* 저장소가 꽉 찼거나 막혔으면 이 화면이 떠 있는 동안만 들고 있는다 */ }
    }

    private remove(key: string): void {
        this.entries.delete(key);
        try {
            this.store.removeItem(PREFIX + key);
        } catch { /* 위와 같음 */ }
    }

    private async drain(key: string): Promise<boolean> {
        for (;;) {
            const entry = this.entries.get(key);
            if (!entry) return true;
            // 이어받은 것을 그사이 다른 창이 보냈으면 그만둔다 (이미 되돌린 변경을 되살리지 않게)
            if (entry.adopted && this.stored(key)?.id !== entry.id) {
                this.entries.delete(key);
                return true;
            }
            const rev = newId();
            const revs = this.ownRevs.get(key) ?? new Set<string>();
            this.ownRevs.set(key, revs.add(rev));
            let merged = entry.mine;
            try {
                await withTimeout(this.backend.commit(key, rev, server => {
                    const next = mergeInto(server, entry);
                    merged = next.content;
                    return next;
                }), COMMIT_TIMEOUT);
            } catch (e) {
                console.warn('투두를 아직 서버에 저장하지 못했습니다. 연결되면 다시 보냅니다.', e);
                this.scheduleRetry();
                return false;
            }
            this.lastRev.set(key, rev);
            const now = this.entries.get(key);
            if (now === entry) this.remove(key);
            // 보내는 사이 더 고친 것은 방금 보낸 내용이 새 기준이 된다
            else if (now) this.put(key, { ...now, base: entry.mine });
            this.listeners.get(key)?.forEach(fn => fn({ sent: entry.mine, merged }));
        }
    }

    private scheduleRetry(): void {
        if (this.retryTimer) return;
        this.retryTimer = setTimeout(() => {
            this.retryTimer = null;
            void this.flushAll();
        }, RETRY_MS);
    }
}

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> => new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    p.then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
});

/** 화면에 떠 있는 투두 한 문서 */
export class LiveTodo {
    /** 마지막으로 서로 맞춘 내용 (여기에 아직 저장 안 한 내 변경을 더한 것이 화면) */
    private synced: string;
    private held: ({ kind: 'server'; content: string } | ({ kind: 'committed' } & Committed))[] = [];
    private missed = false;
    private closed = false;
    private off: () => void;
    private sync: TodoSync;
    private backend: SyncBackend;
    private key: string;
    private view: {
        get: () => string;
        set: (content: string) => void;
        /** 0.5초 저장을 기다리는 중이거나 끌어 옮기는 중이면 true: 끝날 때까지 반영을 미룬다 */
        busy: () => boolean;
    };

    constructor(sync: TodoSync, backend: SyncBackend, key: string, synced: string, view: LiveTodo['view']) {
        this.sync = sync;
        this.backend = backend;
        this.key = key;
        this.synced = synced;
        this.view = view;
        this.off = sync.onCommitted(key, c => {
            if (this.closed) return;
            this.receive({ kind: 'committed', ...c });
            // 보내는 동안 온 다른 기기의 변경이 있었으면 지금 서버 내용을 다시 읽는다
            if (this.missed && !sync.hasPending(key)) {
                this.missed = false;
                void this.refresh();
            }
        });
    }

    close(): void {
        this.closed = true;
        this.off();
    }

    /** 서버에서 온 내용 */
    onServer(content: string, rev?: string): void {
        if (this.closed || this.sync.isOldRev(this.key, rev)) return;
        if (this.sync.hasPending(this.key)) {
            // 보내는 중인 내 변경이 아직 들어 있지 않은 내용일 수 있다. 저장이 끝난 뒤 맞춘다
            this.missed = true;
            return;
        }
        this.receive({ kind: 'server', content });
    }

    /** 새로 불러온 내용으로 화면을 맞춘다 (못 보낸 내 변경은 overlay로 얹은 것) */
    reset(content: string): void {
        this.held = [];
        this.synced = content;
        if (this.view.get() !== content) this.view.set(content);
    }

    async refresh(): Promise<void> {
        try {
            const doc = await this.backend.read(this.key);
            if (doc && !this.closed) this.onServer(doc.content);
        } catch { /* 다음 구독 알림이 맞춰 준다 */ }
    }

    /** 미뤄 둔 반영을 한다 (끌어 옮기기가 끝났을 때) */
    settle(): void {
        if (this.view.busy()) return;
        const events = this.held;
        this.held = [];
        events.forEach(e => this.receive(e));
    }

    /** 화면 내용을 저장한다. content는 저장하려는 내용 (화면이 이미 다른 날로 넘어갔을 수 있다) */
    save(content: string, extra: Pick<TodoChange, 'templateFilled' | 'appliedRepeats'> = {}): Promise<boolean> {
        let mine = content;
        for (const e of this.held) mine = this.fold(e, mine);
        this.held = [];
        if (mine !== content && !this.closed && this.view.get() === content) this.view.set(mine);
        const base = this.synced;
        this.synced = mine;
        return this.sync.queue(this.key, { base, mine, ...extra });
    }

    private fold(e: (typeof this.held)[number], view: string): string {
        const [base, content] = e.kind === 'server' ? [this.synced, e.content] : [e.sent, e.merged];
        const next = mergeTodo(base, view, content);
        this.synced = mergeTodo(base, this.synced, content);
        return next;
    }

    private receive(e: (typeof this.held)[number]): void {
        if (this.view.busy() || this.held.length) { this.held.push(e); return; }
        const before = this.view.get();
        const next = this.fold(e, before);
        if (next !== before) this.view.set(next);
    }
}
