/** 영수증 탭의 넓은 화면에 늘어놓을 지난 영수증의 기간들 */
import { addDays, addMonths, addWeeks, differenceInCalendarDays, differenceInCalendarMonths, format } from 'date-fns';
import { periodRange, type ReceiptPeriod } from './receipt';

export const SHELF_SIZE = 12;
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

export interface ShelfPeriod {
    /** 그 기간을 펼칠 때 쓸 날짜 */
    date: Date;
    start: string;
    end: string;
    label: string;
    selected: boolean;
}

/**
 * 오늘이 든 기간부터 거슬러 size개 (최근 것이 먼저). 첫 기록보다 앞선 기간은 넣지 않는다.
 * 더 옛날 영수증을 보고 있으면 그것이 든 묶음을 준다 (누를 때마다 목록이 밀리지 않게 묶음 단위로 넘긴다).
 */
export const recentPeriods = (period: ReceiptPeriod, anchor: Date, today: Date, firstDate: string, size = SHELF_SIZE): ShelfPeriod[] => {
    const now = periodRange(period, today).start;
    const picked = periodRange(period, anchor).start;
    const back = period === 'month'
        ? differenceInCalendarMonths(now, picked)
        : Math.round(differenceInCalendarDays(now, picked) / (period === 'week' ? 7 : 1));
    const from = Math.floor(Math.max(0, back) / size) * size;
    const out: ShelfPeriod[] = [];
    for (let i = from; i < from + size; i++) {
        const date = period === 'day' ? addDays(now, -i) : period === 'week' ? addWeeks(now, -i) : addMonths(now, -i);
        const range = periodRange(period, date);
        const end = format(range.end, 'yyyy-MM-dd');
        if (end < firstDate) break;
        out.push({
            date,
            start: format(range.start, 'yyyy-MM-dd'),
            end,
            label: period === 'day' ? `${format(date, 'M/d')} (${WEEKDAYS[date.getDay()]})`
                : period === 'week' ? `${format(range.start, 'M/d')}–${format(range.end, 'M/d')}`
                    : format(date, 'yyyy.MM'),
            selected: i === back,
        });
    }
    return out;
};
