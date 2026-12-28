import React from 'react';
import { format, parseISO } from 'date-fns';
import { ko } from 'date-fns/locale';

interface MemoriesPanelProps {
    /** 보고 있는 달 */
    month: Date;
    /** yyyy-MM-dd → 그날 남긴 글 */
    reflections: Record<string, string>;
    loaded: boolean;
    onOpenDay: (date: Date) => void;
}

/** 일상 탭에 남긴 '기억에 남는 일'을 한 달씩 모아 1일부터 차례로 보여 준다 */
const MemoriesPanel: React.FC<MemoriesPanelProps> = ({ month, reflections, loaded, onOpenDay }) => {
    const prefix = format(month, 'yyyy-MM-');
    const dates = Object.keys(reflections).filter(d => d.startsWith(prefix) && reflections[d]?.trim()).sort();

    if (dates.length === 0) {
        return (
            <p className="py-8 text-sm text-text-secondary text-center break-keep">
                {loaded ? '이 달에 남긴 글이 없어요.' : '불러오는 중…'}
            </p>
        );
    }
    return (
        <>
            <p className="mb-1 text-xs text-text-secondary">{dates.length}일 남겼어요</p>
            <ol className="divide-y divide-bg-tertiary">
                {dates.map(d => {
                    const date = parseISO(d);
                    return (
                        <li key={d} className="flex items-start gap-3 py-3">
                            <button
                                onClick={() => onOpenDay(date)}
                                className="shrink-0 w-10 py-0.5 rounded-lg text-center text-text-primary hover:text-accent transition-colors"
                                title="그날 기록 보기"
                                aria-label={`${format(date, 'M월 d일', { locale: ko })} 기록 보기`}
                            >
                                <span className="block text-lg font-bold leading-tight tabular-nums">{format(date, 'd')}</span>
                                <span className="block text-[11px] text-text-secondary">{format(date, 'EEE', { locale: ko })}</span>
                            </button>
                            <p className="flex-1 min-w-0 pt-1 text-sm text-text-primary leading-relaxed whitespace-pre-wrap break-words">{reflections[d].trim()}</p>
                        </li>
                    );
                })}
            </ol>
        </>
    );
};

export default MemoriesPanel;
