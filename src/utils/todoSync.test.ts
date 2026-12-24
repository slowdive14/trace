import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { LiveTodo, TodoSync, type KeyValueStore, type SyncBackend, type TodoDoc } from './todoSync';

const KEY = 'u|todos|2026-12-24';
const rng = (seed: number) => () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
};

const memoryStore = (): KeyValueStore & { map: Map<string, string> } => {
    const map = new Map<string, string>();
    return { map, getItem: k => map.get(k) ?? null, setItem: (k, v) => { map.set(k, v); }, removeItem: k => { map.delete(k); }, keys: () => [...map.keys()] };
};

/** 지연이 있고 끊기기도 하는 가짜 서버 */
class FakeServer {
    doc: (TodoDoc & { rev?: string }) | null;
    subs: { online: () => boolean; delay: () => number; fn: (d: TodoDoc & { rev?: string }) => void; last: number }[] = [];
    constructor(content: string | null) { this.doc = content === null ? null : { content }; }

    backendFor(online: () => boolean, delay: () => number): SyncBackend {
        const wait = () => new Promise(r => setTimeout(r, delay()));
        return {
            commit: async (_k, rev, compute) => {
                await wait();
                if (!online()) throw new Error('offline');
                this.doc = { ...this.doc, ...compute(this.doc), rev };
                this.broadcast();
                await wait();
            },
            read: async () => { await wait(); if (!online()) throw new Error('offline'); return this.doc; },
        };
    }
    broadcast() {
        const doc = { ...this.doc! };
        for (const s of this.subs) {
            // 순서는 지키되 늦게 도착한다
            s.last = Math.max(s.last, Date.now() + s.delay());
            setTimeout(() => { if (s.online()) s.fn(doc); }, s.last - Date.now());
        }
    }
}

const device = (server: FakeServer, delay: () => number, store = memoryStore()) => {
    const d = { online: true, view: server.doc?.content ?? '', timer: null as ReturnType<typeof setTimeout> | null, store };
    const backend = server.backendFor(() => d.online, delay);
    const sync = new TodoSync(backend, store);
    const live = new LiveTodo(sync, backend, KEY, d.view, { get: () => d.view, set: v => { d.view = v; }, busy: () => d.timer !== null });
    server.subs.push({ online: () => d.online, delay, last: 0, fn: doc => live.onServer(doc.content, doc.rev) });
    const edit = (f: (v: string) => string) => {
        d.view = f(d.view);
        if (d.timer) clearTimeout(d.timer);
        d.timer = setTimeout(() => { d.timer = null; void live.save(d.view); }, 500);   // 앱처럼 0.5초 모아 저장
    };
    const reconnect = () => { d.online = true; void sync.flushAll(); void live.refresh(); };
    return Object.assign(d, { sync, live, edit, reconnect });
};

beforeEach(() => { vi.useFakeTimers(); vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('두 기기에서 같은 날 투두 고치기', () => {
    it('웹에서 고치면 폰 화면에 바로 반영된다', async () => {
        const server = new FakeServer('- [ ] 가\n- [ ] 나');
        const web = device(server, () => 50);
        const phone = device(server, () => 50);
        web.edit(v => `${v}\n- [ ] 다`);
        await vi.advanceTimersByTimeAsync(1000);
        expect(phone.view).toBe('- [ ] 가\n- [ ] 나\n- [ ] 다');
    });

    it('폰이 예전 내용을 보며 체크해도 웹에서 고친 것이 지워지지 않는다', async () => {
        const server = new FakeServer('- [ ] 가\n- [ ] 나');
        const web = device(server, () => 50);
        const phone = device(server, () => 50);
        phone.online = false;                       // 백그라운드에서 연결이 끊긴 폰
        web.edit(() => '- [x] 가\n- [ ] 나\n- [ ] 다');
        await vi.advanceTimersByTimeAsync(2000);
        expect(phone.view).toBe('- [ ] 가\n- [ ] 나');
        phone.edit(v => v.replace('- [ ] 나', '- [x] 나'));
        await vi.advanceTimersByTimeAsync(2000);
        phone.reconnect();
        await vi.advanceTimersByTimeAsync(3000);
        const all = '- [x] 가\n- [x] 나\n- [ ] 다';
        expect(server.doc!.content).toBe(all);
        expect(phone.view).toBe(all);
        expect(web.view).toBe(all);
    });

    it('저장이 끝나기 전에 앱이 꺼져도 다시 켜면 이어서 보낸다', async () => {
        const server = new FakeServer('- [ ] 가');
        const phone = device(server, () => 50);
        phone.online = false;
        void phone.live.save('- [x] 가');
        await vi.advanceTimersByTimeAsync(100);
        phone.sync.pendingKeys().forEach(k => expect(k).toBe(KEY));

        const restarted = device(server, () => 50, phone.store);
        restarted.sync.adopt('u|');
        expect(restarted.sync.overlay(KEY, '- [ ] 가')).toBe('- [x] 가');
        await vi.advanceTimersByTimeAsync(6000);
        expect(server.doc!.content).toBe('- [x] 가');
        expect(phone.store.map.size).toBe(0);
    });

    it('새 문서에는 루틴 안 채움을 적고, 이미 있는 문서의 값은 건드리지 않는다', async () => {
        const fresh = new FakeServer(null);
        await Promise.all([device(fresh, () => 0).sync.queue(KEY, { base: '', mine: '- [ ] 가', templateFilled: false }), vi.advanceTimersByTimeAsync(10)]);
        expect(fresh.doc).toMatchObject({ content: '- [ ] 가', templateFilled: false });
        const filled = new FakeServer('- [ ] 나');
        filled.doc!.templateFilled = true;
        filled.doc!.appliedRepeats = ['r1'];
        await Promise.all([device(filled, () => 0).sync.queue(KEY, { base: '', mine: '- [ ] 가', templateFilled: false, appliedRepeats: ['r2'] }), vi.advanceTimersByTimeAsync(10)]);
        expect(filled.doc).toMatchObject({ templateFilled: true, appliedRepeats: ['r1', 'r2'] });
        expect(filled.doc!.content).toContain('가');
        expect(filled.doc!.content).toContain('나');
    });

    it('무작위 300번: 느리고 끊기는 네트워크에서도 결국 같아지고, 추가·체크가 남는다', async () => {
        for (let seed = 1; seed <= 300; seed++) {
            const r = rng(seed);
            const server = new FakeServer(Array.from({ length: 5 }, (_, i) => `- [ ] 일${i}`).join('\n'));
            const devices = [0, 1].map(() => device(server, () => 20 + Math.floor(r() * 900)));
            const added: string[] = [];
            const checked = new Set<string>();
            for (let step = 0; step < 25; step++) {
                const which = r() < 0.5 ? 0 : 1;
                const d = devices[which];
                const k = r();
                if (k < 0.12) d.online = false;
                else if (k < 0.3) { if (!d.online) d.reconnect(); }
                else if (k < 0.6) {
                    const name = `새${which}-${step}`;
                    added.push(name);
                    d.edit(v => { const l = v.split('\n'); l.splice(Math.floor(r() * (l.length + 1)), 0, `- [ ] ${name}`); return l.join('\n'); });
                } else {
                    const name = `일${Math.floor(r() * 5)}`;
                    checked.add(name);
                    d.edit(v => v.replace(`- [ ] ${name}`, `- [x] ${name}`));
                }
                await vi.advanceTimersByTimeAsync(Math.floor(r() * 1200));
            }
            devices.forEach(d => { if (!d.online) d.reconnect(); });
            await vi.advanceTimersByTimeAsync(120_000);
            const final = server.doc!.content;
            const label = `seed ${seed}\nserver\n${final}\n0\n${devices[0].view}\n1\n${devices[1].view}`;
            devices.forEach(d => {
                expect(d.view, label).toBe(final);
                expect(d.store.map.size, label).toBe(0);
            });
            for (const a of added) expect(final.split('\n').filter(l => l === `- [ ] ${a}`), `${a}\n${label}`).toHaveLength(1);
            for (const c of checked) expect(final, label).toContain(`- [x] ${c}`);
            expect(final.split('\n'), label).toHaveLength(5 + added.length);
        }
    }, 60_000);
});
