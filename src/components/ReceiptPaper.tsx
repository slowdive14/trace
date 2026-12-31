import React, { useMemo } from 'react';
import galmuri11 from 'galmuri/dist/Galmuri11.woff2?url';
import galmuri11Bold from 'galmuri/dist/Galmuri11-Bold.woff2?url';
import { formatCount, formatMinutes, type ReceiptData } from '../utils/receipt';
import { barcode, moodLabel, PAPERS, streakLabel, THANKS, type PaperKey, type ReceiptOptions } from '../utils/receiptStyle';

const WEEK_LABELS = ['월', '화', '수', '목', '금', '토', '일'];

/** 영수증 한 줄: 왼쪽 이름 ··· 오른쪽 값 (점선으로 잇는다) */
export const Row: React.FC<{ left: React.ReactNode; right: React.ReactNode; soft?: boolean; big?: boolean }> = ({ left, right, soft, big }) => (
    <div className="flex items-baseline gap-1.5" style={{ opacity: soft ? 0.68 : 1, fontSize: big ? 15 : undefined }}>
        <span className="shrink-0">{left}</span>
        <span className="flex-1 border-b border-dotted border-current opacity-35 -translate-y-[3px]" />
        <span className="shrink-0 tabular-nums">{right}</span>
    </div>
);
export const Dash: React.FC = () => <div className="my-2 border-t border-dashed border-current opacity-45" />;

/** 달성률: 합계를 뒤집어 찍는 진짜 영수증처럼 검은 띠에 크게, 아래에 열 칸 눈금 */
const Total: React.FC<{ percent: number; paper: string }> = ({ percent, paper }) => (
    <div className="my-2.5">
        {/* 띠는 글자색(잉크)으로 칠하고 글자는 종이색으로 뺀다 */}
        <div className="relative px-3 py-1.5">
            <div className="absolute inset-0 rounded-[2px] bg-current" />
            <div className="relative flex items-center justify-between" style={{ color: paper, lineHeight: 1.2 }}>
                <span style={{ fontSize: 15 }}>TOTAL</span>
                <span className="flex items-baseline gap-1.5">
                    <span className="tabular-nums" style={{ fontSize: 36, fontWeight: 700, letterSpacing: 0 }}>{percent}%</span>
                    <span style={{ fontSize: 12 }}>DONE</span>
                </span>
            </div>
        </div>
        <div className="flex gap-[3px] mt-1.5" aria-hidden="true">
            {Array.from({ length: 10 }, (_, i) => (
                <span key={i} className="relative flex-1 h-2 border border-current">
                    <span className="absolute inset-y-0 left-0 bg-current" style={{ width: `${Math.min(1, Math.max(0, percent / 10 - i)) * 100}%` }} />
                </span>
            ))}
        </div>
    </div>
);

/** 찢어 낸 영수증 종이 한 장 */
export const Paper: React.FC<{ kind: PaperKey; tilt?: number; children: React.ReactNode }> = ({ kind, tilt = -1.2, children }) => {
    const paper = PAPERS[kind];
    return (
        <>
            <style>{`
                @font-face { font-family: 'Galmuri11'; src: url(${galmuri11}) format('woff2'); font-display: block; }
                @font-face { font-family: 'Galmuri11'; font-weight: 700; src: url(${galmuri11Bold}) format('woff2'); font-display: block; }
            `}</style>
            <div style={{ width: 300, transform: `rotate(${tilt}deg)`, color: paper.ink }}>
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
                    {children}
                </div>
                <svg width="300" height="10" viewBox="0 0 300 10" preserveAspectRatio="none" className="block" aria-hidden="true">
                    <polygon fill={paper.paper} points={`0,0 ${Array.from({ length: 31 }, (_, i) => `${i * 10},${i % 2 ? 10 - ((i * 5) % 3) : 0}`).join(' ')} 300,0`} />
                </svg>
            </div>
        </>
    );
};

interface ReceiptPaperProps {
    receipt: ReceiptData;
    options: ReceiptOptions;
    /** 직접 쓴 한 줄 (비었으면 넣지 않는다) */
    line: string;
    moods: string[];
    tilt?: number;
}

/** 결산 영수증 한 장 */
export const ReceiptPaper: React.FC<ReceiptPaperProps> = ({ receipt, options, line, moods, tilt }) => {
    const routines = receipt.routines.filter(r => r.total > 0);
    const bars = useMemo(() => barcode(receipt.orderNo), [receipt.orderNo]);
    return (
        <Paper kind={options.paper} tilt={tilt}>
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
                {line && (
                    <>
                        <Dash />
                        <div className="text-center break-keep" style={{ fontSize: 13 }}>" {line} "</div>
                    </>
                )}
                <Dash />
                {receipt.completion === null
                    ? <Row big left="TOTAL" right="—" />
                    : <Total percent={receipt.completion} paper={PAPERS[options.paper].paper} />}
                {options.showStreak && <Row soft left="STREAK" right={streakLabel(receipt.streak)} />}
                <div className="text-center mt-2.5">THANK YOU FOR YOUR {THANKS[receipt.period]}</div>
                <div className="flex justify-center h-[38px] mt-2 mb-0.5" aria-hidden="true">
                    {bars.map((w, i) => (
                        <span key={i} style={{ width: w, marginRight: 1 + (i % 2), background: i % 2 ? 'transparent' : 'currentColor', opacity: i % 2 ? 0 : 0.72 + ((w * 7 + i) % 25) / 100 }} />
                    ))}
                </div>
                <div className="text-center" style={{ fontSize: 11, letterSpacing: '0.25em', opacity: 0.68 }}>{receipt.stamp}</div>
            </div>
        </Paper>
    );
};
