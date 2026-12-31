import React, { useEffect, useMemo, useRef, useState } from 'react';
import { addDays, addMonths, addWeeks, format, parseISO } from 'date-fns';
import { ChevronLeft, ChevronRight, Copy, Check, Download, Share2 } from 'lucide-react';
import type { Entry, Todo } from '../types/types';
import { useAuth } from './AuthContext';
import { addEntry, deleteEntry, getTemplate } from '../services/firestore';
import { extractTags } from '../utils/tagUtils';
import { getLogicalDate } from '../utils/dateUtils';
import { extractSleepRecords } from '../utils/sleepUtils';
import { buildReceipt, formatCount, formatMinutes, periodRange, type ReceiptData, type ReceiptPeriod } from '../utils/receipt';
import { allEmotionTags, findEmotionByTag, getEmotionName } from '../utils/emotionTags';
import { getQuickEmotions, recordEmotionUse } from '../utils/emotionUsage';
import { accentOf, BACKDROPS, loadOptions, moodLabel, OPTIONS_KEY, PAPERS, streakLabel, THANKS, type PaperKey, type ReceiptOptions } from '../utils/receiptStyle';
import { useShareImage } from '../hooks/useShareImage';
import { ReceiptPaper } from './ReceiptPaper';
import ReceiptShelf from './ReceiptShelf';
import EmotionPickerModal from './EmotionPickerModal';

/**
 * 결산 영수증. 사생활은 가리고 '원칙대로 꾸준히 산다'는 것만 보여 준다.
 * 매일 루틴과 이행 여부, 그 밖의 일 개수, 달성률, 연속 기록, 기상 시각, 직접 쓴 한 줄.
 */

const PERIODS: { key: ReceiptPeriod; label: string }[] = [
    { key: 'day', label: '하루' },
    { key: 'week', label: '한 주' },
    { key: 'month', label: '한 달' },
];
/** 기분은 세 개까지 고른다 */
const MAX_MOODS = 3;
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
    const today = useMemo(() => parseISO(todayStr), [todayStr]);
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

    const trimmedLine = line.trim();
    const routines = receipt.routines.filter(r => r.total > 0);

    const copyText = async () => {
        await navigator.clipboard.writeText(receiptText(receipt, options, trimmedLine, moods));
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
    };

    const { isTouch, saving, notice, shareImage, saveImage } = useShareImage(stageRef, `serein-${receipt.orderNo.slice(1)}.png`, [receipt, options, moods, trimmedLine]);

    const chip = (on: boolean) => `px-2.5 py-1 rounded-full text-xs transition-colors ${on ? 'bg-accent/20 text-accent' : 'bg-bg-tertiary text-text-secondary hover:text-text-primary'}`;

    return (
        // 넓은 화면: 왼쪽은 영수증을 늘어놓은 책상, 오른쪽은 꾸미기와 공유. 좁은 화면은 위에서 아래로
        <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_21rem] lg:grid-rows-[auto_1fr] lg:gap-x-6">
            <div className="lg:col-start-2 lg:row-start-1">
            {/* 기간 */}
            <div className="flex items-center gap-2 mb-3">
                <div className="flex shrink-0 gap-1 p-1 bg-bg-tertiary rounded-lg">
                    {PERIODS.map(p => (
                        <button
                            key={p.key}
                            onClick={() => setPeriod(p.key)}
                            className={`px-2.5 sm:px-3 py-1 rounded-md text-sm whitespace-nowrap transition-colors ${period === p.key ? 'bg-accent text-white' : 'text-text-secondary hover:text-text-primary'}`}
                        >
                            {p.label}
                        </button>
                    ))}
                </div>
                <div className="flex items-center ml-auto min-w-0">
                    <button onClick={() => move(-1)} className="p-1 sm:p-1.5 text-text-secondary hover:text-text-primary" aria-label="이전"><ChevronLeft size={18} /></button>
                    <button onClick={() => setAnchor(getLogicalDate())} className="px-1 text-sm whitespace-nowrap text-text-primary hover:text-accent" title="오늘로">
                        {receipt.rangeLabel}
                    </button>
                    <button onClick={() => move(1)} className="p-1 sm:p-1.5 text-text-secondary hover:text-text-primary" aria-label="다음"><ChevronRight size={18} /></button>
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

            </div>

            {/* 안쪽 stageRef 영역만 이미지가 된다. 같은 배경색이 이어져 책상처럼 보인다 */}
            <div
                className="rounded-xl overflow-hidden flex flex-wrap items-center justify-center lg:col-start-1 lg:row-start-1 lg:row-span-2 lg:min-h-[calc(100dvh-3rem)] lg:content-center lg:gap-x-6 lg:gap-y-2 xl:flex-nowrap"
                style={{ background: options.backdrop }}
            >
                <div ref={stageRef} className="w-full max-w-[400px] lg:w-[340px] shrink-0 py-8 flex justify-center" style={{ background: options.backdrop }}>
                    <ReceiptPaper receipt={receipt} options={options} line={trimmedLine} moods={moods} />
                </div>
                <div className="hidden lg:block shrink-0 pb-8 xl:py-8">
                    <ReceiptShelf period={period} anchor={anchor} days={days} template={template} today={today} paper={options.paper} accent={accentOf(options)} onPick={setAnchor} />
                </div>
            </div>

            <div className="lg:col-start-2 lg:row-start-2">
            <div className="flex gap-2 mt-3 lg:mt-1">
                <button
                    onClick={copyText}
                    className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg whitespace-nowrap bg-bg-tertiary text-text-primary text-sm hover:bg-bg-tertiary/70 transition-colors"
                >
                    {copied ? <Check size={14} /> : <Copy size={14} />}
                    <span>{copied ? '복사했어요' : '텍스트 복사'}</span>
                </button>
                <button
                    onClick={saveImage}
                    disabled={saving}
                    className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg whitespace-nowrap bg-bg-tertiary text-text-primary text-sm hover:bg-bg-tertiary/70 transition-colors disabled:opacity-50"
                >
                    <Download size={14} />
                    <span>{saving ? '만드는 중…' : '이미지 저장'}</span>
                </button>
                <button
                    onClick={shareImage}
                    className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg whitespace-nowrap bg-accent text-white text-sm hover:bg-accent/80 transition-colors"
                    title={isTouch ? '카카오톡 등으로 보내기' : '이미지를 복사해 카카오톡 대화방에 붙여 넣기'}
                >
                    <Share2 size={14} />
                    <span>{isTouch ? '공유하기' : '이미지 복사'}</span>
                </button>
            </div>
            {notice && <p className="mt-2 text-xs text-text-secondary text-center" role="status">{notice}</p>}
            </div>
        </div>
    );
};

export default ReceiptPanel;
