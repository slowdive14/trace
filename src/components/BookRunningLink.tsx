import React, { useEffect, useState } from 'react';
import { BookOpen } from 'lucide-react';
import {
    describeLinkError, isBookRunningLinked, linkBookRunning, prepareBookRunning, unlinkBookRunning,
} from '../services/bookRunning';

/** 반복 일정 창 아래의 북러닝 연결 */
const BookRunningLink: React.FC = () => {
    const [linked, setLinked] = useState(isBookRunningLinked);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (!linked) prepareBookRunning().catch(() => { /* 누를 때 다시 시도하고 그때 알린다 */ });
    }, [linked]);

    const handleClick = async () => {
        setBusy(true);
        setError(null);
        try {
            if (linked) await unlinkBookRunning(); else await linkBookRunning();
        } catch (e) {
            setError(describeLinkError(e));
        } finally {
            setLinked(isBookRunningLinked());
            setBusy(false);
        }
    };

    return (
        <div className="mt-5 border-t border-bg-tertiary pt-4">
            <div className="flex items-center gap-2">
                <BookOpen size={15} className="text-accent shrink-0" />
                <span className="flex-1 text-sm text-text-primary">북러닝 {linked && <span className="text-text-tertiary">· 연결됨</span>}</span>
                <button
                    onClick={handleClick}
                    disabled={busy}
                    className="text-xs text-text-secondary hover:text-accent px-2 py-1 rounded disabled:opacity-40"
                >
                    {busy ? '잠시만요…' : linked ? '연결 끊기' : '연결하기'}
                </button>
            </div>
            <p className="mt-1 text-[11px] text-text-tertiary leading-relaxed">
                목표일이 있는 책의 오늘 분량과 시간을 매일 투두에 넣습니다. 북러닝에 읽은 쪽수를 적어 오늘 몫을 채우면 저절로 체크됩니다.
                여기서 체크해도 북러닝에 쪽수가 적히지는 않습니다.
            </p>
            {error && <p className="mt-2 text-xs text-red-400 leading-relaxed">{error}</p>}
        </div>
    );
};

export default BookRunningLink;
