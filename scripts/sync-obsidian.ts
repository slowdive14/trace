/**
 * Serein → 옵시디언 일간노트 동기화
 *
 * 매일 수동으로 마크다운을 복사해 붙여넣던 과정을 대신한다.
 * Firestore에서 직접 읽어 앱과 똑같은 형식으로 마크다운을 만들고,
 * 볼트의 해당 날짜 노트 '# Serein' 섹션을 갱신한다.
 *
 * 앱과 형식을 공유하기 위해 src/utils/exportUtils의 exportDailyMarkdown을 그대로 쓴다.
 *
 * 사용법:
 *   npm run sync:obsidian              # 최근 2일 (기본)
 *   npm run sync:obsidian -- --days 7  # 최근 7일 소급
 *   npm run sync:obsidian -- --date 2026-08-10
 *   npm run sync:obsidian -- --dry-run # 파일을 쓰지 않고 결과만 출력
 */
import { readFileSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cert, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp, type DocumentReference } from 'firebase-admin/firestore';
import { format, subDays, addDays, startOfDay } from 'date-fns';

import { exportDailyMarkdown } from '../src/utils/exportUtils';
import type { Entry, Expense, Todo, Worry, WorryEntry } from '../src/types/types';
import {
    replaceSereinSection, noteRelPath, renderTemplate, findUnresolvedTags, ensureDailyFrontmatter,
    DEFAULT_NOTE_PATH, DEFAULT_TEMPLATE_PATH, SECTION_HEADING,
} from './obsidianNote';
import { syncToggl } from './sync-toggl';
import { collectArchiveNotes, groupArchive, isDir, loadArchiveState } from './obsidianArchive';
import { DEFAULT_NOTE_GROUPS, listGroupNotes, loadState, logicalDateOf, saveState, summarizeNoteStats, updateNoteStats, type NoteGroup } from './noteStats';

const HERE = dirname(fileURLToPath(import.meta.url));

interface Config {
    /** 옵시디언 볼트 루트 */
    vaultPath: string;
    /** Firebase 서비스 계정 키(JSON) 경로 */
    serviceAccountPath: string;
    /** Serein 로그인 이메일 — 이걸로 uid를 찾는다 */
    userEmail: string;
    /** uid를 직접 지정 (설정하면 userEmail 조회를 건너뛴다) */
    uid?: string;
    /** 일간노트 경로 템플릿. {yyyy} {M} {yyyyMMdd} {ddd} 치환 */
    notePathTemplate?: string;
    /** 표식이 없는 노트에서 Serein 섹션의 끝으로 볼 헤딩 */
    sectionEndHeading?: string;
    /** 일간노트가 없을 때 쓸 Templater 템플릿 (볼트 기준 상대경로) */
    templatePath?: string;
    /** 노트가 없으면 템플릿으로 만들지 여부 (기본 true) */
    createMissingNotes?: boolean;
    /** (선택) Toggl 2.0 API 키와 조직 ID. 있으면 동기화 끝에 Toggl 요약도 갱신한다 */
    togglApiToken?: string;
    togglOrganizationId?: number | string;
    togglWorkspaceId?: number | string;
    /**
     * 날마다 메모 수를 셀 폴더 묶음 (앱의 원칙과 id로 이어진다).
     * 기본: cs = '1.4. CS', writing = '1. 문헌 메모' + '2. 의견'
     */
    noteGroups?: NoteGroup[];
    /** Serein에서 검색할 옛 일간노트를 이 날짜(포함)까지 올린다. 기본 '2025-11-15' */
    archiveUntil?: string;
    /** 일간노트 폴더 (볼트 기준). 기본 '일간노트' */
    archiveFolder?: string;
}

function loadConfig(): Config {
    const path = join(HERE, 'obsidian-sync.config.json');
    if (!existsSync(path)) {
        console.error(`설정 파일이 없습니다: ${path}`);
        console.error('scripts/obsidian-sync.config.example.json 을 복사해 채워주세요.');
        process.exit(1);
    }
    return JSON.parse(readFileSync(path, 'utf8')) as Config;
}

/**
 * 이메일로 uid를 찾는다. 못 찾으면 이 프로젝트에 실제로 등록된 계정을 보여준다.
 * (Serein 로그인 계정과 다른 이메일을 적기 쉬워서, 원인을 바로 알 수 있게 한다)
 */
async function resolveUid(email: string): Promise<string> {
    try {
        return (await getAuth().getUserByEmail(email)).uid;
    } catch (e) {
        if ((e as { code?: string }).code !== 'auth/user-not-found') throw e;

        const { users } = await getAuth().listUsers(20);
        console.error(`\n'${email}' 계정을 이 Firebase 프로젝트에서 찾을 수 없습니다.`);
        if (users.length === 0) {
            console.error('등록된 계정이 하나도 없습니다. 서비스 계정 키가 다른 프로젝트의 것인지 확인해 주세요.');
        } else {
            console.error('이 프로젝트에 등록된 계정:');
            for (const u of users) {
                console.error(`  - ${u.email ?? '(이메일 없음)'}  (최근 로그인: ${u.metadata.lastSignInTime ?? '기록 없음'})`);
            }
            console.error(`\nscripts/obsidian-sync.config.json 의 "userEmail" 을 위 계정 중 하나로 고쳐주세요.`);
        }
        process.exit(1);
    }
}

const toDate = (v: unknown): Date =>
    v instanceof Timestamp ? v.toDate() : new Date(v as string | number | Date);

async function main() {
    const argv = process.argv.slice(2);
    const arg = (name: string): string | undefined => {
        const i = argv.indexOf(`--${name}`);
        return i !== -1 ? argv[i + 1] : undefined;
    };
    const dryRun = argv.includes('--dry-run');
    const cfg = loadConfig();
    const template = cfg.notePathTemplate ?? DEFAULT_NOTE_PATH;

    // 동기화 대상 날짜 목록
    const explicit = arg('date');
    const days = Number(arg('days') ?? 2);
    const targets: Date[] = explicit
        ? [startOfDay(new Date(`${explicit}T12:00:00`))]
        : Array.from({ length: days }, (_, i) => startOfDay(subDays(new Date(), i + 1)));

    // ---- Firebase ----
    const keyPath = resolve(HERE, cfg.serviceAccountPath);
    if (!existsSync(keyPath)) {
        console.error(`서비스 계정 키를 찾을 수 없습니다: ${keyPath}`);
        process.exit(1);
    }
    initializeApp({ credential: cert(JSON.parse(readFileSync(keyPath, 'utf8'))) });

    const uid = cfg.uid ?? await resolveUid(cfg.userEmail);
    const db = getFirestore();
    const userRef = db.collection('users').doc(uid);

    // 논리적 하루는 새벽 5시 경계라, 대상 범위보다 앞뒤로 하루씩 넉넉히 읽고
    // exportDailyMarkdown이 자체 기준으로 걸러내게 둔다.
    const from = subDays(targets[targets.length - 1], 1);
    const to = addDays(targets[0], 2);

    const readRange = async (name: string, field: string) => {
        const snap = await userRef.collection(name)
            .where(field, '>=', Timestamp.fromDate(from))
            .where(field, '<=', Timestamp.fromDate(to))
            .get();
        return snap.docs.map(d => ({ id: d.id, ...d.data() }));
    };

    const [rawEntries, rawBooks, rawExpenses, rawWorryEntries, worriesSnap] = await Promise.all([
        readRange('entries', 'timestamp'),
        readRange('books', 'timestamp'),
        readRange('expenses', 'timestamp'),
        readRange('worryEntries', 'timestamp'),
        userRef.collection('worries').get(),
    ]);

    const entries = rawEntries.map(e => ({ ...e, timestamp: toDate((e as any).timestamp) })) as Entry[];
    const books = rawBooks.map(e => ({ ...e, timestamp: toDate((e as any).timestamp) })) as Entry[];
    const expenses = rawExpenses.map(e => ({ ...e, timestamp: toDate((e as any).timestamp) })) as Expense[];
    const worryEntries = rawWorryEntries.map(e => ({ ...e, timestamp: toDate((e as any).timestamp) })) as WorryEntry[];
    const worries = worriesSnap.docs.map(d => {
        const v = d.data();
        return {
            id: d.id, ...v,
            startDate: toDate(v.startDate),
            closedAt: v.closedAt ? toDate(v.closedAt) : undefined,
        };
    }) as Worry[];

    let updated = 0;
    const skipped: string[] = [];

    for (const date of targets) {
        const dateStr = format(date, 'yyyy-MM-dd');

        const todoSnap = await userRef.collection('todos').doc(dateStr).get();
        const todo = todoSnap.exists
            ? ({ id: todoSnap.id, ...todoSnap.data(), date: toDate(todoSnap.data()!.date) } as Todo)
            : undefined;

        const reflSnap = await userRef.collection('dailyReflections').doc(dateStr).get();
        const reflection = reflSnap.exists ? (reflSnap.data()!.content as string) : undefined;

        const markdown = exportDailyMarkdown(
            date, entries, books, expenses, todo, worryEntries, worries, reflection,
        );

        if (!markdown.trim()) {
            skipped.push(`${dateStr} (기록 없음)`);
            continue;
        }

        const relPath = noteRelPath(date, template);
        const notePath = join(cfg.vaultPath, relPath);
        let created = false;

        if (!existsSync(notePath)) {
            if (cfg.createMissingNotes === false) {
                skipped.push(`${dateStr} (노트 없음: ${relPath})`);
                continue;
            }
            // 옵시디언을 켜지 않은 날은 노트가 아예 없다. 템플릿으로 만들어 준다.
            const tplPath = join(cfg.vaultPath, cfg.templatePath ?? DEFAULT_TEMPLATE_PATH);
            if (!existsSync(tplPath)) {
                skipped.push(`${dateStr} (템플릿 없음: ${cfg.templatePath ?? DEFAULT_TEMPLATE_PATH})`);
                continue;
            }

            const rendered = ensureDailyFrontmatter(renderTemplate(readFileSync(tplPath, 'utf8'), date), date);
            const unresolved = findUnresolvedTags(rendered);
            if (unresolved.length) {
                console.warn(`  ⚠ ${dateStr} 템플릿에 처리 못한 태그가 남았습니다: ${unresolved.join(', ')}`);
            }

            if (!dryRun) {
                mkdirSync(dirname(notePath), { recursive: true });
                writeFileSync(notePath, rendered, 'utf8');
            }
            created = true;
        }

        const original = created && dryRun
            ? renderTemplate(readFileSync(join(cfg.vaultPath, cfg.templatePath ?? DEFAULT_TEMPLATE_PATH), 'utf8'), date)
            : readFileSync(notePath, 'utf8');
        const replaced = replaceSereinSection(original, markdown, cfg.sectionEndHeading);
        // 템플릿에서 date·week·month가 빠져 만들어진 노트도 동기화할 때 채운다 (옵시디언 집계가 이 값을 쓴다)
        const next = replaced === null ? null : ensureDailyFrontmatter(replaced, date);
        if (next === null) {
            skipped.push(`${dateStr} ('${SECTION_HEADING}' 섹션 없음)`);
            continue;
        }
        if (next === original) {
            console.log(`= ${dateStr} 변경 없음`);
            continue;
        }

        if (dryRun) {
            console.log(`\n--- ${dateStr} (dry-run) ---\n${markdown}\n`);
        } else {
            writeFileSync(notePath, next, 'utf8');
        }
        updated++;
        console.log(`✔ ${dateStr} → ${relPath}${created ? ' (노트 새로 만듦)' : ''}`);
    }

    console.log(`\n완료: ${updated}건 갱신${dryRun ? ' (dry-run, 파일 미변경)' : ''}`);
    if (skipped.length) console.log(`건너뜀:\n  - ${skipped.join('\n  - ')}`);

    // 할 일 예상 소요시간에 쓸 Toggl 요약. 매일 도는 이 작업에 얹어 따로 등록할 필요가 없게 한다.
    // 실패해도 옵시디언 동기화 결과에는 영향을 주지 않는다.
    if (cfg.togglApiToken) {
        console.log(await syncToggl(userRef, cfg, { dryRun }));
    }

    // Serein에서 검색할 옛 일간노트 (바뀐 달만 올린다)
    try {
        console.log(await syncObsidianArchive(userRef, cfg, dryRun));
    } catch (e) {
        console.error('옛 일간노트를 올리지 못했습니다:', e);
    }

    // 원칙용 메모 수. 노트 이름·내용은 올리지 않고 날짜별 개수만 올린다
    try {
        console.log(await syncNoteStats(userRef, cfg, dryRun));
    } catch (e) {
        console.error('메모 수를 올리지 못했습니다:', e);
    }
}

export async function syncNoteStats(userRef: DocumentReference, cfg: Pick<Config, 'vaultPath' | 'noteGroups'>, dryRun: boolean): Promise<string> {
    const today = logicalDateOf(new Date());
    const groups: Record<string, { folders: string[]; days: ReturnType<typeof summarizeNoteStats> }> = {};
    const lines: string[] = [];
    for (const g of cfg.noteGroups ?? DEFAULT_NOTE_GROUPS) {
        const folders = g.folders.filter(f => existsSync(join(cfg.vaultPath, f)));
        const missing = g.folders.filter(f => !folders.includes(f));
        if (missing.length) lines.push(`메모 수[${g.id}]: 폴더가 없어 뺌 ${missing.map(f => `'${f}'`).join(', ')}`);
        if (!folders.length) continue;
        const statePath = join(HERE, `note-stats-${g.id}.local.json`);
        const state = updateNoteStats(loadState(statePath, folders), listGroupNotes(cfg.vaultPath, folders));
        const days = summarizeNoteStats(state, today);
        groups[g.id] = { folders, days };
        if (!dryRun) saveState(statePath, state);
        const t = days[today];
        lines.push(`메모 수[${g.id}]: 최근 ${Object.keys(days).length}일 (오늘 만듦 ${t?.created ?? 0} · 고침 ${t?.edited ?? 0})`);
    }
    if (dryRun) return lines.map(l => `${l} (dry-run)`).join('\n');
    // folder·days는 예전 앱(캐시된 PWA)이 읽던 자리라 cs 값으로 남겨 둔다
    const cs = groups.cs;
    await userRef.collection('stats').doc('notes').set({
        groups,
        ...(cs ? { folder: cs.folders.join(', '), days: cs.days } : {}),
        updatedAt: new Date(),
    });
    return lines.join('\n');
}

/**
 * 옛 일간노트 보관함: users/{uid}/obsidianArchive/{yyyy-MM}에 달별로, _index에 목차(달별 지문)를 둔다.
 * 앱은 목차를 보고 지문이 바뀐 달만 받는다. 이 PC에도 지난번 지문을 적어 두어 바뀐 달만 올린다.
 */
export async function syncObsidianArchive(
    userRef: DocumentReference,
    cfg: Pick<Config, 'vaultPath' | 'archiveUntil' | 'archiveFolder'>,
    dryRun: boolean,
): Promise<string> {
    const until = cfg.archiveUntil ?? '2025-11-15';
    const root = join(cfg.vaultPath, cfg.archiveFolder ?? '일간노트');
    if (!isDir(root)) return `옛 일간노트: 폴더가 없어 건너뜀 (${root})`;
    const groups = groupArchive(collectArchiveNotes(root, until));
    const statePath = join(HERE, 'obsidian-archive.local.json');
    const prev = loadArchiveState(statePath);
    const changed = groups.filter(g => prev[g.key] !== g.hash);
    const removed = Object.keys(prev).filter(k => !groups.some(g => g.key === k));
    const noteCount = groups.reduce((a, g) => a + g.notes.length, 0);
    if (dryRun) return `옛 일간노트 (dry-run): ${noteCount}개 · ${groups.length}묶음 중 ${changed.length}묶음 올릴 예정, ${removed.length}묶음 지울 예정`;
    if (changed.length === 0 && removed.length === 0) return `옛 일간노트: 바뀐 것 없음 (${noteCount}개)`;

    const col = userRef.collection('obsidianArchive');
    for (const g of changed) {
        await col.doc(g.key).set({ notes: g.notes, hash: g.hash, updatedAt: new Date() });
    }
    for (const k of removed) await col.doc(k).delete();
    const index: Record<string, { hash: string; count: number }> = {};
    for (const g of groups) index[g.key] = { hash: g.hash, count: g.notes.length };
    await col.doc('_index').set({ groups: index, until, updatedAt: new Date() });
    writeFileSync(statePath, JSON.stringify(Object.fromEntries(groups.map(g => [g.key, g.hash]))));
    return `옛 일간노트: ${changed.length}묶음 올림, ${removed.length}묶음 지움 (전체 ${noteCount}개)`;
}

// 직접 실행할 때만 동작 (테스트에서 import할 수 있도록)
if (process.argv[1] && process.argv[1].includes('sync-obsidian')) {
    // Toggl을 fetch로 부른 직후 process.exit()를 바로 부르면 Windows에서 소켓이 닫히는
    // 중에 Node가 'UV_HANDLE_CLOSING' 단언으로 죽는다. 종료 코드만 정하고 잠깐 뒤에 끝낸다.
    main()
        .then(() => { process.exitCode = 0; })
        .catch(e => { console.error(e); process.exitCode = 1; })
        .finally(() => setTimeout(() => process.exit(), 100));
}
