import React, { useMemo, useSyncExternalStore } from 'react';
import { format, parseISO } from 'date-fns';
import { buildReceipt, type ReceiptData, type ReceiptDay, type ReceiptPeriod } from '../utils/receipt';
import { recentPeriods } from '../utils/receiptShelf';
import { PAPERS, type PaperKey } from '../utils/receiptStyle';

interface ReceiptShelfProps {
    period: ReceiptPeriod;
    anchor: Date;
    days: ReceiptDay[];
    template: string;
    today: Date;
    paper: PaperKey;
    /** 달성률 글자색 */
    accent: string;
    onPick: (date: Date) => void;
}

const WIDTH = 128;
const TILTS = [-1.4, 0.9, -0.6, 1.3, 0.5, -1];

/** 지난 영수증을 놓을 만큼 넓은지 (Tailwind lg). 좁으면 계산도 하지 않는다 */
const WIDE_QUERY = '(min-width: 1024px)';
const useWide = () => useSyncExternalStore(
    notify => {
        const m = window.matchMedia(WIDE_QUERY);
        m.addEventListener('change', notify);
        return () => m.removeEventListener('change', notify);
    },
    () => window.matchMedia(WIDE_QUERY).matches,
);

const shelfReceipts = (period: ReceiptPeriod, blockStart: string, today: Date, first: string, days: ReceiptDay[], template: string): Map<string, ReceiptData> => {
    const todayStr = format(today, 'yyyy-MM-dd');
    return new Map(recentPeriods(period, parseISO(blockStart), today, first).map(p => {
        // 그 기간의 투두만 넘긴다 (연속 기록은 여기서 쓰지 않아 지난 날을 다 읽을 필요가 없다)
        const own = days.filter(d => d.date >= p.start && d.date <= p.end);
        return [p.start, buildReceipt(period, p.date, own, template, {}, todayStr)];
    }));
};

/** 넓은 화면: 큰 영수증 옆에 지난 영수증을 작게 늘어놓는다. 누르면 그 영수증을 펼친다 */
const ReceiptShelf: React.FC<ReceiptShelfProps> = ({ period, anchor, days, template, today, paper, accent, onPick }) => {
    const { paper: bg, ink } = PAPERS[paper];
    const wide = useWide();
    const first = useMemo(() => days.reduce((m, d) => (d.date < m ? d.date : m), format(today, 'yyyy-MM-dd')), [days, today]);
    const items = useMemo(() => recentPeriods(period, anchor, today, first), [period, anchor, today, first]);
    // 묶음이 그대로면 영수증을 고를 때마다 다시 계산하지 않는다
    const blockStart = items.length > 0 ? items[0].start : '';
    const receipts = useMemo(
        () => (wide && blockStart ? shelfReceipts(period, blockStart, today, first, days, template) : new Map<string, ReceiptData>()),
        [wide, period, blockStart, today, first, days, template],
    );

    if (!wide || items.length < 2) return null;
    return (
        <div className="grid grid-cols-2 min-[1536px]:grid-cols-3 gap-x-3 gap-y-4" role="group" aria-label="지난 영수증">
            {items.map(({ date, start, selected, label }, i) => {
                const r = receipts.get(start);
                if (!r) return null;
                return (
                <button
                    key={start}
                    onClick={() => onPick(date)}
                    aria-pressed={selected}
                    title={`${r.rangeLabel} 영수증 보기`}
                    className={`text-center transition-transform hover:-translate-y-1 ${selected ? '' : 'opacity-75 hover:opacity-100'}`}
                    style={{ width: WIDTH, rotate: `${TILTS[i % TILTS.length]}deg`, color: ink, fontFamily: "'Galmuri11', monospace", fontSize: 11, lineHeight: 1.5 }}
                >
                    <Edge fill={bg} />
                    <span className="block px-2.5 py-1.5" style={{ background: bg }}>
                        <span className="block">{selected ? '★ ' : ''}{label}{selected ? ' ★' : ''}</span>
                        <span className="block my-1 border-t border-dashed border-current opacity-45" />
                        <span className="block tabular-nums" style={{ fontSize: 24, fontWeight: 700, lineHeight: 1.3, color: r.completion === null ? undefined : accent }}>{r.completion === null ? '—' : `${r.completion}%`}</span>
                        <span className="block opacity-70 tabular-nums">
                            {r.completion === null ? '기록 없음' : r.routineTotal > 0 ? `루틴 ${r.routineDone}/${r.routineTotal}` : 'DONE'}
                        </span>
                    </span>
                    <Edge fill={bg} flip />
                </button>
                );
            })}
        </div>
    );
};

/** 작은 영수증의 찢긴 가장자리 */
const Edge: React.FC<{ fill: string; flip?: boolean }> = ({ fill, flip }) => (
    <svg width={WIDTH} height="5" viewBox="0 0 128 5" className="block" style={flip ? { transform: 'scaleY(-1)' } : undefined} aria-hidden="true">
        <polygon fill={fill} points={`0,5 ${Array.from({ length: 17 }, (_, i) => `${i * 8},${i % 2 ? 0 : 5}`).join(' ')} 128,5`} />
    </svg>
);

export default ReceiptShelf;
