import React, { useEffect, useMemo, useRef, useState } from 'react';
import { addDays, addMonths, addWeeks, format } from 'date-fns';
import { ChevronLeft, ChevronRight, Copy, Check, Download, Share2 } from 'lucide-react';
import { toPng } from 'html-to-image';
import galmuri11 from 'galmuri/dist/Galmuri11.woff2?url';
import galmuri11Bold from 'galmuri/dist/Galmuri11-Bold.woff2?url';
import type { Entry, Todo } from '../types/types';
import { useAuth } from './AuthContext';
import { addEntry, deleteEntry, getTemplate } from '../services/firestore';
import { extractTags } from '../utils/tagUtils';
import { getLogicalDate } from '../utils/dateUtils';
import { extractSleepRecords } from '../utils/sleepUtils';
import { buildReceipt, formatCount, formatMinutes, periodRange, type ReceiptData, type ReceiptPeriod } from '../utils/receipt';
import { allEmotionTags, findEmotionByTag, getEmotionName } from '../utils/emotionTags';
import { getQuickEmotions, recordEmotionUse } from '../utils/emotionUsage';
import EmotionPickerModal from './EmotionPickerModal';

/**
 * 결산 영수증. 사생활은 가리고 '원칙대로 꾸준히 산다'는 것만 보여 준다.
 * 매일 루틴과 이행 여부, 그 밖의 일 개수, 달성률, 연속 기록, 기상 시각, 직접 쓴 한 줄.
 */

/** 종이: 새 감열지, 바랜 감열지(회백), 갱지(회청) */
const PAPERS = {
    fresh: { label: '새 종이', paper: '#FBFAF7', ink: '#262624', aged: false },
    faded: { label: '바랜 종이', paper: '#ECEAE4', ink: '#4D4A45', aged: true },
    newsprint: { label: '갱지', paper: '#E1E0DA', ink: '#3D434B', aged: true },
} as const;
type PaperKey = keyof typeof PAPERS;

/** 영수증 뒤 배경 (이미지에도 함께 저장된다) */
const BACKDROPS = ['#F4C0D1', '#B5D4F4', '#9FE1CB', '#F5C4B3', '#CECBF6', '#D3D1C7', '#2C2C2A'];

interface ReceiptOptions {
    showTime: boolean;
    showOthers: boolean;
    showWake: boolean;
    showStreak: boolean;
    showDays: boolean;
    /** 고른 기분을 영수증에 찍을지 (꺼도 일상 탭 감정 기록은 남는다) */
    showMood: boolean;
    paper: PaperKey;
    backdrop: string;
}

const DEFAULT_OPTIONS: ReceiptOptions = {
    showTime: false, showOthers: true, showWake: true, showStreak: true, showDays: true, showMood: true,
    paper: 'faded', backdrop: BACKDROPS[0],
};
const OPTIONS_KEY = 'receiptOptions';

const loadOptions = (): ReceiptOptions => {
    try {
        const raw = localStorage.getItem(OPTIONS_KEY);
        return raw ? { ...DEFAULT_OPTIONS, ...JSON.parse(raw) } : DEFAULT_OPTIONS;
    } catch {
        return DEFAULT_OPTIONS;
    }
};

const PERIODS: { key: ReceiptPeriod; label: string }[] = [
    { key: 'day', label: '하루' },
    { key: 'week', label: '한 주' },
    { key: 'month', label: '한 달' },
];
const WEEK_LABELS = ['월', '화', '수', '목', '금', '토', '일'];
const THANKS: Record<ReceiptPeriod, string> = { day: 'DAY', week: 'WEEK', month: 'MONTH' };
/** 기분은 세 개까지 고른다 */
const MAX_MOODS = 3;
const streakLabel = (n: number) => `${n} ${n === 1 ? 'DAY' : 'DAYS'}`;
const moodLabel = (tags: string[]) => tags.map(getEmotionName).join(' · ');

/** 영수증 번호로 늘 같은 바코드를 만든다 */
const barcode = (seed: string): number[] => {
    let s = [...seed].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 2147483647, 7);
    return Array.from({ length: 44 }, () => {
        s = (s * 1103515245 + 12345) % 2147483648;
        return 1 + (s % 3);
    });
};

/** 텍스트로 복사할 때의 모양 */
const receiptText = (r: ReceiptData, o: ReceiptOptions, line: string, moods: string[]): string => {
    const W = 30;
    const pad = (l: string, rgt: string) => `${l}${' '.repeat(Math.max(1, W - l.length - rgt.length))}${rgt}`;
    const dash = '-'.repeat(W);
    const out = ['SEREIN', `★ ${r.rangeLabel} ${r.title} ★`, dash, pad('ORDER NO.', r.orderNo), dash];
    for (const x of r.routines) {
        if (x.total === 0) continue;
        if (r.period === 'day') out.push(pad(x.name, x.done ? (o.showTime && x.minutes ? formatMinutes(x.minutes) : 'OK') : '·'));
        else out.push(pad(x.name, `${x.done}/${x.total}`));
    }
    if (o.showOthers) for (const g of r.others) out.push(pad(g.label, `${formatCount(g.done)}/${g.total}건`));
    out.push(dash);
    if (o.showTime && r.focusMinutes > 0) out.push(pad('집중 시간', formatMinutes(r.focusMinutes)));
    if (o.showWake && r.wake) out.push(pad(r.period === 'day' ? '기상' : '평균 기상', r.wake));
    if (o.showDays && r.period !== 'day') out.push(pad('기록한 날', `${r.activeDays}/${r.elapsedDays}`));
    if (o.showMood && moods.length > 0) out.push(pad('MOOD', moodLabel(moods)));
    if (line) out.push(dash, `"${line}"`);
    out.push(dash, pad('TOTAL', r.completion === null ? '—' : `${r.completion}% DONE`));
    if (o.showStreak) out.push(pad('STREAK', streakLabel(r.streak)));
    out.push('', `THANK YOU FOR YOUR ${THANKS[r.period]}`);
    return out.join('\n');
};

/** 영수증 한 줄: 왼쪽 이름 ··· 오른쪽 값 (점선으로 잇는다) */
const Row: React.FC<{ left: React.ReactNode; right: React.ReactNode; soft?: boolean; big?: boolean }> = ({ left, right, soft, big }) => (
    <div className="flex items-baseline gap-1.5" style={{ opacity: soft ? 0.68 : 1, fontSize: big ? 15 : undefined }}>
        <span className="shrink-0">{left}</span>
        <span className="flex-1 border-b border-dotted border-current opacity-35 -translate-y-[3px]" />
        <span className="shrink-0 tabular-nums">{right}</span>
    </div>
);
const Dash: React.FC = () => <div className="my-2 border-t border-dashed border-current opacity-45" />;

interface ReceiptPanelProps {
    entries: Entry[];
    todos: Todo[];
}

const ReceiptPanel: React.FC<ReceiptPanelProps> = ({ entries, todos }) => {
    const { user } = useAuth();
    const [period, setPeriod] = useState<ReceiptPeriod>('day');
    const [anchor, setAnchor] = useState<Date>(() => getLogicalDate());
    const [template, setTemplate] = useState('');
    const [options, setOptions] = useState<ReceiptOptions>(loadOptions);
    const [line, setLine] = useState('');
    const [moods, setMoods] = useState<string[]>([]);
    const [pickerOpen, setPickerOpen] = useState(false);
    const [copied, setCopied] = useState(false);
    const [saving, setSaving] = useState(false);
    const stageRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!user) return;
        getTemplate(user.uid).then(t => setTemplate(t ?? '')).catch(() => setTemplate(''));
    }, [user]);

    const updateOptions = (patch: Partial<ReceiptOptions>) => {
        setOptions(prev => {
            const next = { ...prev, ...patch };
            try { localStorage.setItem(OPTIONS_KEY, JSON.stringify(next)); } catch { /* 이번 세션만 */ }
            return next;
        });
    };

    const todayStr = format(getLogicalDate(), 'yyyy-MM-dd');
    const wakeByDate = useMemo(() => {
        const map: Record<string, string> = {};
        for (const r of extractSleepRecords(entries)) {
            if (r.wakeTime) map[r.date] = format(r.wakeTime, 'HH:mm');
        }
        return map;
    }, [entries]);
    const days = useMemo(
        () => todos.map(t => ({ date: t.id, content: t.content ?? '' })).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d.date)),
        [todos],
    );
    const receipt = useMemo(
        () => buildReceipt(period, anchor, days, template, wakeByDate, todayStr),
        [period, anchor, days, template, wakeByDate, todayStr],
    );

    // 한 줄은 직접 쓴다. 기간마다 따로 기억한다 (이 기기에만)
    const lineKey = `receiptLine:${receipt.orderNo}`;
    useEffect(() => {
        try { setLine(localStorage.getItem(lineKey) ?? ''); } catch { setLine(''); }
    }, [lineKey]);
    // 기분도 직접 고른다. 기간마다 따로 기억한다 (이 기기에만)
    const moodKey = `receiptMood:${receipt.orderNo}`;
    useEffect(() => {
        try {
            const raw = localStorage.getItem(moodKey);
            setMoods(raw ? (JSON.parse(raw) as string[]) : []);
        } catch { setMoods([]); }
    }, [moodKey]);
    const saveMoods = (next: string[]) => {
        setMoods(next);
        try {
            if (next.length > 0) localStorage.setItem(moodKey, JSON.stringify(next));
            else localStorage.removeItem(moodKey);
        } catch { /* 이번 세션만 */ }
    };
    // 고른 기분은 일상 탭에도 그날의 감정 기록(태그)으로 남긴다. 고르기를 풀면 그 기록도 지운다.
    // 하루는 그날, 한 주·한 달은 오늘(기간 안이면) 아니면 기간의 마지막 날에 남긴다.
    const moodDateStr = useMemo(() => {
        const { end } = periodRange(period, anchor);
        const endStr = format(end, 'yyyy-MM-dd');
        if (period === 'day') return format(anchor, 'yyyy-MM-dd');
        return endStr < todayStr ? endStr : todayStr;
    }, [period, anchor, todayStr]);
    const moodEntriesKey = `receiptMoodEntries:${receipt.orderNo}`;
    /** 영수증에서 만든 감정 기록 (태그 → 기록 id). 이미 있던 기록은 담지 않아 지우지도 않는다 */
    const readMoodEntries = (): Record<string, string> => {
        try { return JSON.parse(localStorage.getItem(moodEntriesKey) ?? '{}') as Record<string, string>; } catch { return {}; }
    };
    const writeMoodEntries = (map: Record<string, string>) => {
        try { localStorage.setItem(moodEntriesKey, JSON.stringify(map)); } catch { /* 이번 세션만 */ }
    };

    const toggleMood = async (tag: string) => {
        if (moods.includes(tag)) {
            saveMoods(moods.filter(m => m !== tag));
            const map = readMoodEntries();
            const id = map[tag];
            if (id && user) {
                delete map[tag];
                writeMoodEntries(map);
                deleteEntry(user.uid, id, 'entries').catch(e => console.error('감정 기록을 지우지 못했습니다:', e));
            }
            return;
        }
        if (moods.length >= MAX_MOODS) return;
        saveMoods([...moods, tag]);
        recordEmotionUse(tag);
        if (!user) return;

        // 그날 같은 감정을 이미 기록해 두었으면 새로 만들지 않는다
        const already = entries.some(e => e.tags?.includes(tag) && format(getLogicalDate(e.timestamp), 'yyyy-MM-dd') === moodDateStr);
        if (already) return;
        try {
            const when = moodDateStr === todayStr ? new Date() : new Date(`${moodDateStr}T21:00:00`);
            const id = await addEntry(user.uid, tag, extractTags(tag), 'action', when, 'entries', false);
            if (id) writeMoodEntries({ ...readMoodEntries(), [tag]: id });
        } catch (e) {
            console.error('감정 기록을 남기지 못했습니다:', e);
        }
    };

    // 고르기 쉽게: 이 기간에 남긴 감정 먼저, 그다음 자주 쓰는 감정
    const moodChoices = useMemo(() => {
        const { start, end } = periodRange(period, anchor);
        const from = format(start, 'yyyy-MM-dd');
        const to = format(end, 'yyyy-MM-dd');
        const counts = new Map<string, number>();
        for (const e of entries) {
            const d = format(getLogicalDate(e.timestamp), 'yyyy-MM-dd');
            if (d < from || d > to) continue;
            for (const t of e.tags ?? []) if (t.startsWith('#감정/')) counts.set(t, (counts.get(t) ?? 0) + 1);
        }
        const recorded = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t).slice(0, 5);
        const quick = getQuickEmotions(8).map(e => e.tag);
        const fallback = quick.length > 0 ? [] : allEmotionTags.filter((_, i) => i % 40 === 0).map(e => e.tag);
        const list = [...new Set([...moods, ...recorded, ...quick, ...fallback])].slice(0, 10);
        return { list, recorded: new Set(recorded) };
    }, [period, anchor, entries, moods]);

    const updateLine = (v: string) => {
        setLine(v);
        try {
            if (v.trim()) localStorage.setItem(lineKey, v);
            else localStorage.removeItem(lineKey);
        } catch { /* 이번 세션만 */ }
    };

    const move = (dir: -1 | 1) => setAnchor(a => period === 'day' ? addDays(a, dir) : period === 'week' ? addWeeks(a, dir) : addMonths(a, dir));

    const paper = PAPERS[options.paper];
    const trimmedLine = line.trim();
    const routines = receipt.routines.filter(r => r.total > 0);
    const bars = useMemo(() => barcode(receipt.orderNo), [receipt.orderNo]);

    const copyText = async () => {
        await navigator.clipboard.writeText(receiptText(receipt, options, trimmedLine, moods));
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
    };

    // 휴대폰(터치)은 공유 시트로 카카오톡 등에 바로 보내고, PC는 이미지를 클립보드에 복사해 대화방에 붙여 넣는다
    const isTouch = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
    const fileName = `serein-${receipt.orderNo.slice(1)}.png`;
    const [notice, setNotice] = useState<string | null>(null);
    const flash = (msg: string) => {
        setNotice(msg);
        setTimeout(() => setNotice(null), 4000);
    };

    // 이미지를 미리 만들어 둔다. 공유는 누른 직후에 불러야 해서(특히 아이폰), 누른 뒤에 1초씩 만들면 막힌다
    const pngRef = useRef<{ url: string; blob: Blob } | null>(null);
    const renderPng = async (): Promise<{ url: string; blob: Blob } | null> => {
        if (!stageRef.current) return null;
        await document.fonts.ready;
        const url = await toPng(stageRef.current, { pixelRatio: 3, cacheBust: true });
        const blob = await (await fetch(url)).blob();
        pngRef.current = { url, blob };
        return pngRef.current;
    };
    useEffect(() => {
        pngRef.current = null;
        const t = setTimeout(() => { renderPng().catch(() => { /* 누를 때 다시 만든다 */ }); }, 900);
        return () => clearTimeout(t);
    }, [receipt, options, moods, trimmedLine]);

    const download = (url: string) => {
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        a.click();
    };

    const shareImage = async () => {
        try {
            if (isTouch && navigator.canShare) {
                const png = pngRef.current ?? await renderPng();
                if (!png) return;
                const file = new File([png.blob], fileName, { type: 'image/png' });
                if (navigator.canShare({ files: [file] })) {
                    await navigator.share({ files: [file] }).catch(() => { /* 취소 */ });
                    return;
                }
            }
            // PC: 클립보드에 이미지로 복사 (만드는 동안에도 누른 동작으로 인정되게 약속을 그대로 넘긴다)
            if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
                const blob = pngRef.current?.blob ?? renderPng().then(p => {
                    if (!p) throw new Error('no image');
                    return p.blob;
                });
                try {
                    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
                    flash('이미지를 복사했어요. 카카오톡 대화방에서 붙여 넣기(Ctrl+V) 하세요.');
                    return;
                } catch (e) {
                    // 브라우저가 복사를 막으면 내려받기로 넘어간다
                    console.warn('이미지 복사가 막혔습니다:', e);
                }
            }
            const png = pngRef.current ?? await renderPng();
            if (png) {
                download(png.url);
                flash('이 브라우저는 바로 공유할 수 없어 이미지로 내려받았어요. 카카오톡에서 파일로 보내 주세요.');
            }
        } catch (e) {
            console.error('영수증을 공유하지 못했습니다:', e);
            flash('공유하지 못했어요. 이미지로 저장한 뒤 보내 주세요.');
        }
    };

    const saveImage = async () => {
        setSaving(true);
        try {
            const png = pngRef.current ?? await renderPng();
            if (!png) return;
            const file = new File([png.blob], fileName, { type: 'image/png' });
            // 휴대폰은 공유 시트에서 '이미지 저장'으로 사진첩에 넣는다
            if (isTouch && navigator.canShare?.({ files: [file] })) {
                await navigator.share({ files: [file] }).catch(() => { /* 취소 */ });
            } else {
                download(png.url);
            }
        } catch (e) {
            console.error('영수증 이미지를 만들지 못했습니다:', e);
        } finally {
            setSaving(false);
        }
    };

    const chip = (on: boolean) => `px-2.5 py-1 rounded-full text-xs transition-colors ${on ? 'bg-accent/20 text-accent' : 'bg-bg-tertiary text-text-secondary hover:text-text-primary'}`;

    return (
        <div>
            <style>{`
                @font-face { font-family: 'Galmuri11'; src: url(${galmuri11}) format('woff2'); font-display: block; }
                @font-face { font-family: 'Galmuri11'; font-weight: 700; src: url(${galmuri11Bold}) format('woff2'); font-display: block; }
            `}</style>

            {/* 기간 */}
            <div className="flex items-center gap-2 mb-3">
                <div className="flex shrink-0 gap-1 p-1 bg-bg-tertiary rounded-lg">
                    {PERIODS.map(p => (
                        <button
                            key={p.key}
                            onClick={() => setPeriod(p.key)}
                            className={`px-3 py-1 rounded-md text-sm whitespace-nowrap transition-colors ${period === p.key ? 'bg-accent text-white' : 'text-text-secondary hover:text-text-primary'}`}
                        >
                            {p.label}
                        </button>
                    ))}
                </div>
                <div className="flex items-center ml-auto min-w-0">
                    <button onClick={() => move(-1)} className="p-1.5 text-text-secondary hover:text-text-primary" aria-label="이전"><ChevronLeft size={18} /></button>
                    <button onClick={() => setAnchor(getLogicalDate())} className="px-1 text-sm whitespace-nowrap text-text-primary hover:text-accent" title="오늘로">
                        {receipt.rangeLabel}
                    </button>
                    <button onClick={() => move(1)} className="p-1.5 text-text-secondary hover:text-text-primary" aria-label="다음"><ChevronRight size={18} /></button>
                </div>
            </div>

            {/* 꾸미기 */}
            <div className="flex flex-wrap gap-1.5 mb-2">
                <button className={chip(options.showTime)} onClick={() => updateOptions({ showTime: !options.showTime })} aria-pressed={options.showTime}>걸린 시간</button>
                <button className={chip(options.showOthers)} onClick={() => updateOptions({ showOthers: !options.showOthers })} aria-pressed={options.showOthers}>그 밖의 일(제목별)</button>
                <button className={chip(options.showWake)} onClick={() => updateOptions({ showWake: !options.showWake })} aria-pressed={options.showWake}>기상</button>
                <button className={chip(options.showStreak)} onClick={() => updateOptions({ showStreak: !options.showStreak })} aria-pressed={options.showStreak}>연속 기록</button>
                <button className={chip(options.showMood)} onClick={() => updateOptions({ showMood: !options.showMood })} aria-pressed={options.showMood}>기분</button>
                {period !== 'day' && (
                    <button className={chip(options.showDays)} onClick={() => updateOptions({ showDays: !options.showDays })} aria-pressed={options.showDays}>기록한 날</button>
                )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5 mb-3">
                {(Object.keys(PAPERS) as PaperKey[]).map(k => (
                    <button key={k} className={chip(options.paper === k)} onClick={() => updateOptions({ paper: k })} aria-pressed={options.paper === k}>
                        <span className="inline-block w-2.5 h-2.5 rounded-full mr-1 align-middle border border-black/10" style={{ background: PAPERS[k].paper }} />
                        {PAPERS[k].label}
                    </button>
                ))}
                <span className="mx-1 h-4 border-l border-bg-tertiary" />
                {BACKDROPS.map(c => (
                    <button
                        key={c}
                        onClick={() => updateOptions({ backdrop: c })}
                        className={`w-6 h-6 rounded-full border transition-transform ${options.backdrop === c ? 'ring-2 ring-accent scale-110 border-transparent' : 'border-black/10'}`}
                        style={{ background: c }}
                        aria-label={`배경 ${c}`}
                    />
                ))}
            </div>
            <input
                type="text"
                value={line}
                onChange={e => updateLine(e.target.value)}
                maxLength={60}
                placeholder="오늘의 한 줄 (비워 두면 영수증에 넣지 않아요)"
                className="w-full mb-3 bg-bg-tertiary text-text-primary text-sm rounded-lg px-3 py-2 outline-none focus:ring-1 focus:ring-accent"
            />
            <div className="flex flex-wrap items-center gap-1.5 mb-3">
                <span className="text-xs text-text-secondary mr-0.5">기분</span>
                {moodChoices.list.map(tag => {
                    const on = moods.includes(tag);
                    return (
                        <button
                            key={tag}
                            onClick={() => toggleMood(tag)}
                            aria-pressed={on}
                            className={chip(on)}
                            title={moodChoices.recorded.has(tag) ? '이 기간에 기록한 감정' : undefined}
                        >
                            <span className="mr-0.5">{findEmotionByTag(tag)?.emoji}</span>
                            {getEmotionName(tag)}
                            {moodChoices.recorded.has(tag) && !on && <span className="ml-0.5 opacity-60">·</span>}
                        </button>
                    );
                })}
                <button className={chip(false)} onClick={() => setPickerOpen(true)}>더 고르기</button>
                <span className="w-full text-[11px] text-text-tertiary">
                    고른 기분은 일상 탭 {Number(moodDateStr.slice(5, 7))}/{Number(moodDateStr.slice(8))}에 감정 기록으로도 남아요. 고르기를 풀면 함께 지워요.
                    {!options.showMood && ' 지금은 영수증에는 찍지 않아요 (위 \'기분\' 칩).'}
                </span>
            </div>
            <EmotionPickerModal
                isOpen={pickerOpen}
                onClose={() => setPickerOpen(false)}
                onSelect={tag => { setPickerOpen(false); if (!moods.includes(tag)) toggleMood(tag); }}
                title="영수증에 남길 기분"
            />
            {routines.length === 0 && (
                <p className="mb-3 text-xs text-text-tertiary">
                    {template.trim() ? '이 기간에는 매일 루틴을 적은 날이 없어요.' : '투두의 \'루틴 설정\'에 매일 루틴을 적어 두면 영수증에 찍혀요.'}
                </p>
            )}

            {/* 영수증 (이 영역이 그대로 이미지가 된다) */}
            <div ref={stageRef} className="rounded-xl py-8 flex justify-center" style={{ background: options.backdrop }}>
                <div style={{ width: 300, transform: 'rotate(-1.2deg)', color: paper.ink }}>
                    <svg width="300" height="10" viewBox="0 0 300 10" preserveAspectRatio="none" className="block" aria-hidden="true">
                        <polygon fill={paper.paper} points={`0,10 ${Array.from({ length: 31 }, (_, i) => `${i * 10},${i % 2 ? (i * 7) % 3 : 10}`).join(' ')} 300,10`} />
                    </svg>
                    <div className="relative overflow-hidden px-[22px] pt-3.5 pb-2.5" style={{ background: paper.paper, fontFamily: "'Galmuri11', monospace", fontSize: 12, lineHeight: 1.8, letterSpacing: '0.02em' }}>
                        {paper.aged && (
                            // 바랜 종이: 고운 결, 옅은 얼룩, 접힌 자국 (회갈색이라 누렇지 않다)
                            <svg className="absolute inset-0 w-full h-full pointer-events-none" style={{ mixBlendMode: 'multiply' }} aria-hidden="true">
                                <filter id="rcNoise">
                                    <feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves={2} seed={11} />
                                    <feColorMatrix values="0 0 0 0 .3  0 0 0 0 .29  0 0 0 0 .27  0 0 0 .2 0" />
                                </filter>
                                <rect width="100%" height="100%" filter="url(#rcNoise)" />
                                <ellipse cx="230" cy="140" rx="70" ry="50" fill="#5F5E5A" opacity="0.035" />
                                <ellipse cx="60" cy="78%" rx="90" ry="30" fill="#5F5E5A" opacity="0.03" />
                                <line x1="0" y1="55%" x2="300" y2="54%" stroke="#444441" strokeWidth="1" opacity="0.1" />
                            </svg>
                        )}
                        <div className="relative">
                            <div className="text-center" style={{ fontSize: 20, letterSpacing: '0.3em' }}>SEREIN</div>
                            <div className="text-center" style={{ opacity: 0.68 }}>★ {receipt.rangeLabel} {receipt.title} ★</div>
                            <Dash />
                            <Row left="ORDER NO." right={receipt.orderNo} />
                            <Dash />

                            {routines.length > 0 && (
                                <>
                                    <Row
                                        soft
                                        left="DAILY ROUTINE"
                                        right={receipt.period === 'day' ? (options.showTime ? 'TIME' : 'DONE') : receipt.period === 'week' ? (
                                            <span className="inline-flex gap-[3px]">{WEEK_LABELS.map(w => <span key={w} className="w-[11px] text-center">{w}</span>)}</span>
                                        ) : 'DAYS'}
                                    />
                                    {routines.map(r => (
                                        <div key={r.name} style={{ opacity: receipt.period === 'day' && !r.done ? 0.5 : 1 }}>
                                            <Row
                                                left={r.name}
                                                right={receipt.period === 'day'
                                                    ? (r.done
                                                        ? (options.showTime && r.minutes > 0
                                                            ? formatMinutes(r.minutes)
                                                            : <span className="inline-block px-1 leading-[1.3] border-[1.5px] border-current rounded-[3px] -rotate-6">OK</span>)
                                                        : '·')
                                                    : receipt.period === 'week'
                                                        ? <span className="inline-flex gap-[3px]">{r.days.map((d, i) => <span key={i} className="w-[11px] text-center">{d === null ? '·' : d ? '■' : '□'}</span>)}</span>
                                                        : `${r.done}/${r.total}${options.showTime && r.minutes > 0 ? ` · ${formatMinutes(r.minutes)}` : ''}`}
                                            />
                                        </div>
                                    ))}
                                </>
                            )}
                            {/* 루틴이 아닌 일은 투두의 제목별 개수로만 (이름은 찍지 않는다) */}
                            {options.showOthers && receipt.others.map(g => (
                                <Row
                                    key={g.label}
                                    soft
                                    left={g.label}
                                    right={`${formatCount(g.done)}/${g.total}건${options.showTime && g.minutes > 0 ? ` · ${formatMinutes(g.minutes)}` : ''}`}
                                />
                            ))}
                            {/* 가운데 묶음이 하나라도 있을 때만 구분선을 긋는다 (다 끄면 선이 두 줄 겹친다) */}
                            {((options.showTime && receipt.focusMinutes > 0) || (options.showWake && receipt.wake)
                                || (options.showDays && receipt.period !== 'day') || (options.showMood && moods.length > 0)) && <Dash />}
                            {options.showTime && receipt.focusMinutes > 0 && <Row left="집중 시간" right={formatMinutes(receipt.focusMinutes)} />}
                            {options.showWake && receipt.wake && <Row left={receipt.period === 'day' ? '기상' : '평균 기상'} right={receipt.wake} />}
                            {options.showDays && receipt.period !== 'day' && <Row left="기록한 날" right={`${receipt.activeDays} / ${receipt.elapsedDays}`} />}
                            {options.showMood && moods.length > 0 && <Row left="MOOD" right={moodLabel(moods)} />}
                            {trimmedLine && (
                                <>
                                    <Dash />
                                    <div className="text-center break-keep" style={{ fontSize: 13 }}>" {trimmedLine} "</div>
                                </>
                            )}
                            <Dash />
                            <Row big left="TOTAL" right={receipt.completion === null ? '—' : `${receipt.completion}% DONE`} />
                            {options.showStreak && <Row soft left="STREAK" right={streakLabel(receipt.streak)} />}
                            <div className="text-center mt-2.5">THANK YOU FOR YOUR {THANKS[receipt.period]}</div>
                            <div className="flex justify-center h-[38px] mt-2 mb-0.5" aria-hidden="true">
                                {bars.map((w, i) => (
                                    <span key={i} style={{ width: w, marginRight: 1 + (i % 2), background: i % 2 ? 'transparent' : 'currentColor', opacity: i % 2 ? 0 : 0.72 + ((w * 7 + i) % 25) / 100 }} />
                                ))}
                            </div>
                            <div className="text-center" style={{ fontSize: 11, letterSpacing: '0.25em', opacity: 0.68 }}>{receipt.stamp}</div>
                        </div>
                    </div>
                    <svg width="300" height="10" viewBox="0 0 300 10" preserveAspectRatio="none" className="block" aria-hidden="true">
                        <polygon fill={paper.paper} points={`0,0 ${Array.from({ length: 31 }, (_, i) => `${i * 10},${i % 2 ? 10 - ((i * 5) % 3) : 0}`).join(' ')} 300,0`} />
                    </svg>
                </div>
            </div>

            <div className="flex gap-2 mt-3">
                <button
                    onClick={copyText}
                    className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg bg-bg-tertiary text-text-primary text-sm hover:bg-bg-tertiary/70 transition-colors"
                >
                    {copied ? <Check size={14} /> : <Copy size={14} />}
                    <span>{copied ? '복사했어요' : '텍스트로 복사'}</span>
                </button>
                <button
                    onClick={saveImage}
                    disabled={saving}
                    className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg bg-bg-tertiary text-text-primary text-sm hover:bg-bg-tertiary/70 transition-colors disabled:opacity-50"
                >
                    <Download size={14} />
                    <span>{saving ? '만드는 중…' : '이미지로 저장'}</span>
                </button>
                <button
                    onClick={shareImage}
                    className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg bg-accent text-white text-sm hover:bg-accent/80 transition-colors"
                    title={isTouch ? '카카오톡 등으로 보내기' : '이미지를 복사해 카카오톡 대화방에 붙여 넣기'}
                >
                    <Share2 size={14} />
                    <span>{isTouch ? '공유하기' : '이미지 복사'}</span>
                </button>
            </div>
            {notice && <p className="mt-2 text-xs text-text-secondary text-center" role="status">{notice}</p>}
        </div>
    );
};

export default ReceiptPanel;
