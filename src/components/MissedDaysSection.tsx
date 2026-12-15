import React, { useEffect, useMemo, useState } from 'react';
import { format, parseISO } from 'date-fns';
import { ko } from 'date-fns/locale';
import { useAuth } from './AuthContext';
import { getMissDays, getMissRecords, saveMissDay, saveMissRecord } from '../services/firestore';
import { countConditions, CONDITIONS, DAY_REASONS, recentDates, reviewDays, todoDisplayLines, type DayReview } from '../utils/missedDays';
import { describeGap, MISS_REASONS, type MissRecord } from '../utils/missReasons';
import { formatMinutes } from '../utils/receipt';
import { getLogicalDate } from '../utils/dateUtils';
import { findEmotionByTag, getEmotionName } from '../utils/emotionTags';
import type { SleepRecord } from '../utils/sleepUtils';
import type { Entry } from '../types/types';

interface Props {
    todayStr: string;
    /** yyyy-MM-dd → 투두 본문 */
    todos: Record<string, string>;
    reflections: Record<string, string>;
    entries: Entry[];
    sleep: SleepRecord[];
}

const DAYS = 28;
const SHOWN = 8;
const conditionLabel = (id: string) => CONDITIONS.find(c => c.id === id)?.label ?? id;

const chip = (on: boolean) =>
    `text-[11px] rounded-full px-2 py-0.5 border transition-colors ${on
        ? 'bg-accent/20 border-accent text-text-primary'
        : 'border-text-secondary/30 text-text-secondary hover:text-text-primary'}`;

/** 원칙 탭: 투두 달성률이 낮았던 날을 그날의 조건과 함께 돌아본다 */
const MissedDaysSection: React.FC<Props> = ({ todayStr, todos, reflections, entries, sleep }) => {
    const { user } = useAuth();
    const [misses, setMisses] = useState<MissRecord[]>([]);
    const [dayReasons, setDayReasons] = useState<Record<string, string[]>>({});
    const [shown, setShown] = useState(SHOWN);

    useEffect(() => {
        if (!user) return;
        getMissRecords(user.uid).then(setMisses).catch(() => setMisses([]));
        getMissDays(user.uid).then(setDayReasons).catch(() => setDayReasons({}));
    }, [user]);

    const reviews = useMemo(
        () => reviewDays(recentDates(todayStr, DAYS), todos, sleep, entries, misses),
        [todayStr, todos, sleep, entries, misses],
    );
    const missed = useMemo(() => reviews.filter(r => r.missed).reverse(), [reviews]);
    const keptCount = reviews.length - missed.length;
    const rows = useMemo(() => countConditions(reviews, dayReasons), [reviews, dayReasons]);

    const toggleDayReason = (date: string, id: string) => {
        if (!user) return;
        const cur = dayReasons[date] ?? [];
        const next = cur.includes(id) ? cur.filter(r => r !== id) : [...cur, id];
        setDayReasons(prev => ({ ...prev, [date]: next }));
        saveMissDay(user.uid, date, next).catch(e => {
            console.error('이유를 저장하지 못했습니다:', e);
            setDayReasons(prev => ({ ...prev, [date]: cur }));
        });
    };

    const pickTaskReason = (m: MissRecord, reason: string) => {
        if (!user) return;
        const next: MissRecord = { ...m, reason: m.reason === reason ? '' : reason };
        setMisses(prev => prev.map(r => (r.date === m.date && r.text === m.text ? next : r)));
        saveMissRecord(user.uid, next).catch(e => console.error('이유를 저장하지 못했습니다:', e));
    };

    return (
        <section className="bg-bg-tertiary rounded-xl p-4">
            <h3 className="text-sm font-semibold text-text-primary mb-1">
                <span>못 지킨 날 돌아보기</span>
                <span className="ml-1.5 text-[11px] font-normal text-text-secondary">최근 4주</span>
            </h3>
            <p className="text-[11px] text-text-secondary mb-3 break-keep leading-relaxed">
                투두 달성률이 70%가 안 된 날을 그날의 조건과 함께 모았어요. 조건은 기록에서 확인한 사실이고, 이유라고 단정하지 않아요.
                기록에 안 드러나는 이유는 직접 골라 주세요. 모르겠으면 '모르겠음'도 좋은 데이터예요.
            </p>

            {reviews.length === 0 ? (
                <p className="text-xs text-text-secondary">최근 4주에 투두를 쓴 날이 없어요.</p>
            ) : missed.length === 0 ? (
                <p className="text-xs text-text-secondary">최근 4주({reviews.length}일)에 달성률 70% 미만인 날이 없어요.</p>
            ) : (
                <>
                    {/* 조건별로: 못 지킨 날에 몇 번, 지킨 날에 몇 번 */}
                    <table className="w-full text-xs mb-4">
                        <thead>
                            <tr className="text-[11px] text-text-secondary">
                                <th className="text-left font-normal pb-1">그날의 조건</th>
                                <th className="text-right font-normal pb-1 whitespace-nowrap">못 지킨 날 {missed.length}일</th>
                                <th className="text-right font-normal pb-1 whitespace-nowrap pl-2">지킨 날 {keptCount}일</th>
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map(r => (
                                <tr key={r.id} className="border-t border-text-secondary/10">
                                    <td className="py-1 text-text-primary break-keep">{r.label}</td>
                                    <td className="py-1 text-right tabular-nums text-text-primary">{r.missed}일</td>
                                    <td className="py-1 text-right tabular-nums text-text-secondary pl-2">{r.kept}일</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>

                    <ul className="space-y-2">
                        {missed.slice(0, shown).map(r => (
                            <MissedDay
                                key={r.date}
                                review={r}
                                reasons={dayReasons[r.date] ?? []}
                                reflection={reflections[r.date]}
                                todo={todos[r.date] ?? ''}
                                entries={entries}
                                onToggleReason={id => toggleDayReason(r.date, id)}
                                onPickTaskReason={pickTaskReason}
                                misses={misses}
                            />
                        ))}
                    </ul>
                    {missed.length > shown && (
                        <button onClick={() => setShown(s => s + SHOWN)} className="mt-2 w-full text-xs text-accent py-1.5">
                            {missed.length - shown}일 더 보기
                        </button>
                    )}
                </>
            )}
        </section>
    );
};

interface DayProps {
    review: DayReview;
    reasons: string[];
    reflection?: string;
    /** 그날 투두 본문 */
    todo: string;
    entries: Entry[];
    misses: MissRecord[];
    onToggleReason: (id: string) => void;
    onPickTaskReason: (m: MissRecord, reason: string) => void;
}

const MissedDay: React.FC<DayProps> = ({ review: r, reasons, reflection, todo, entries, misses, onToggleReason, onPickTaskReason }) => {
    const lines = useMemo(() => todoDisplayLines(todo), [todo]);
    const [open, setOpen] = useState(false);
    const dayEntries = useMemo(
        () => (open
            ? entries
                .filter(e => format(getLogicalDate(e.timestamp), 'yyyy-MM-dd') === r.date)
                .sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime())
            : []),
        [open, entries, r.date],
    );
    // 오래 걸린 일은 이유를 고르면 바로 보이도록 최신 기록에서 찾는다
    const overran = r.overran.map(o => misses.find(m => m.date === o.date && m.text === o.text) ?? (o as MissRecord));

    return (
        <li className="bg-bg-secondary rounded-lg p-3">
            <div className="flex flex-wrap items-baseline gap-x-2 text-xs">
                <span className="font-semibold text-text-primary">{format(parseISO(r.date), 'M/d (EEE)', { locale: ko })}</span>
                <span className="text-text-secondary tabular-nums">달성률 {r.completion}%</span>
                {r.planned > 0 && (
                    <span className="text-text-secondary tabular-nums">
                        계획 {formatMinutes(r.planned)}{r.typical ? ` (평소 ${formatMinutes(r.typical)})` : ''}
                    </span>
                )}
            </div>

            {r.conditions.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1">
                    {r.conditions.map(c => (
                        <span key={c} className="text-[11px] rounded bg-bg-tertiary px-1.5 py-0.5 text-text-secondary">
                            {c === 'negEmotion'
                                ? `${conditionLabel(c)}: ${r.negEmotions.map(t => `${findEmotionByTag(t)?.emoji ?? ''}${getEmotionName(t)}`).join(' ')}`
                                : conditionLabel(c)}
                        </span>
                    ))}
                </div>
            )}

            {/* 그날 투두: 무엇을 못 했는지 보여야 이유를 고르기 쉽다 */}
            {lines.length > 0 && (
                <ul className="mt-2 rounded-md bg-bg-tertiary/60 px-2.5 py-2 space-y-0.5 text-[12px] leading-snug">
                    {lines.map((l, i) => l.kind === 'heading'
                        ? <li key={i} className="pt-1 first:pt-0 text-[10px] font-semibold text-text-secondary">{l.text}</li>
                        : (
                            <li key={i} className="flex gap-1.5 break-words" style={{ paddingLeft: `${l.indent * 14}px` }}>
                                <span className="shrink-0 w-3 text-center" aria-hidden="true">
                                    {l.state === 'done' ? '✓' : l.state === 'deferred' ? '→' : '○'}
                                </span>
                                <span className={l.state === 'done'
                                    ? 'text-text-secondary/60 line-through'
                                    : l.state === 'deferred' ? 'text-text-secondary' : 'text-text-primary'}>
                                    {l.extra && <span className="mr-1 text-[10px] text-accent">추가</span>}
                                    {l.text}
                                    {l.state === 'deferred' && (
                                        <span className="ml-1 text-[10px]">
                                            ({l.movedTo === 'backlog' ? '대기 목록으로' : l.movedTo ? `${Number(l.movedTo.slice(5, 7))}/${Number(l.movedTo.slice(8))}로` : ''} 미룸)
                                        </span>
                                    )}
                                </span>
                            </li>
                        ))}
                </ul>
            )}

            {overran.length > 0 && (
                <div className="mt-2 space-y-1.5">
                    {overran.map(m => (
                        <div key={m.text} className="text-[11px]">
                            <span className="text-text-primary">{m.text}</span>
                            <span className="ml-1 text-text-secondary tabular-nums">{describeGap(m.expected, m.actual)}</span>
                            <div className="mt-1 flex flex-wrap gap-1">
                                {MISS_REASONS.over.map(o => (
                                    <button key={o.id} onClick={() => onPickTaskReason(m, o.id)} className={chip(m.reason === o.id)} aria-pressed={m.reason === o.id}>
                                        {o.label}
                                    </button>
                                ))}
                            </div>
                        </div>
                    ))}
                </div>
            )}

            <div className="mt-2 text-[11px] text-text-secondary">그날 이유 (여러 개 골라도 돼요)</div>
            <div className="mt-1 flex flex-wrap gap-1">
                {DAY_REASONS.map(d => (
                    <button key={d.id} onClick={() => onToggleReason(d.id)} className={chip(reasons.includes(d.id))} aria-pressed={reasons.includes(d.id)}>
                        {d.label}
                    </button>
                ))}
            </div>

            <button onClick={() => setOpen(o => !o)} className="mt-2 text-[11px] text-accent">
                {open ? '그날 기록 접기' : '그날 기록 보기'}
            </button>
            {open && (
                <div className="mt-1.5 space-y-1 text-[11px] text-text-secondary break-words">
                    {reflection && <p className="text-text-primary italic whitespace-pre-wrap">💬 {reflection}</p>}
                    {dayEntries.length === 0 && !reflection && <p>그날 남긴 일상 기록이 없어요.</p>}
                    {dayEntries.slice(0, 12).map(e => (
                        <p key={e.id}>
                            <span className="tabular-nums mr-1.5">{format(e.timestamp, 'HH:mm')}</span>
                            <span className="text-text-primary">{e.content.length > 90 ? `${e.content.slice(0, 90)}…` : e.content}</span>
                        </p>
                    ))}
                    {dayEntries.length > 12 && <p>그 외 {dayEntries.length - 12}개</p>}
                </div>
            )}
        </li>
    );
};

export default MissedDaysSection;
