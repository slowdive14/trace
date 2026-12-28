import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { format, parseISO, subDays } from 'date-fns';
import { ko } from 'date-fns/locale';
import { Download, Share2, Undo2, X } from 'lucide-react';
import type { Entry, Todo } from '../types/types';
import { useAuth } from './AuthContext';
import { getTemplate, getTodo } from '../services/firestore';
import { todoKey, todoSync } from '../services/liveTodo';
import { useShareImage } from '../hooks/useShareImage';
import { getLogicalDate } from '../utils/dateUtils';
import { loadHidden, proofLines, saveHidden, withoutHidden } from '../utils/proof';
import { taskKey } from '../utils/taskEstimate';
import { buildReceipt } from '../utils/receipt';
import { loadOptions } from '../utils/receiptStyle';
import { extractSleepRecords } from '../utils/sleepUtils';
import { calculateWeightedSummary, parseTodos } from '../utils/todoUtils';
import { Dash, Paper, ReceiptPaper, Row } from './ReceiptPaper';

/** 이미지 너비: 투두와 영수증을 나란히 놓을 때 / 투두만 있을 때 */
const WIDE = 680;
const SINGLE = 340;
/** 미리보기가 이보다 작아지면 줄을 누르기 어려워서, 항목을 아래 목록에서 고르게 한다 */
const TAP_SCALE = 0.8;

interface ProofModalProps {
    /** 인증할 투두의 날 (yyyy-MM-dd). 영수증은 그 전날 것 */
    dateStr: string;
    content: string;
    /** 지금까지의 투두 (연속 기록을 세는 데 쓴다) */
    todos: Todo[];
    todosLoaded: boolean;
    entries: Entry[];
    collectionName: string;
    onClose: () => void;
}

/** 새로 쓴 투두와 전날 영수증을 한 장으로 만들어 한 번에 복사·공유한다 */
const ProofModal: React.FC<ProofModalProps> = ({ dateStr, content, todos, todosLoaded, entries, collectionName, onClose }) => {
    const { user } = useAuth();
    const stageRef = useRef<HTMLDivElement>(null);
    const [options] = useState(loadOptions);
    const [hidden, setHidden] = useState<string[]>(loadHidden);
    const [showTime, setShowTime] = useState(true);
    const prevStr = format(subDays(parseISO(dateStr), 1), 'yyyy-MM-dd');
    /** 전날 투두와 루틴 (아직 읽는 중이면 null) */
    const [prev, setPrev] = useState<{ content: string; template: string } | null>(null);

    useEffect(() => {
        if (!user) return;
        let cancelled = false;
        // 전날 마지막에 고친 것까지 들어가게 새로 읽는다
        Promise.all([
            getTodo(user.uid, parseISO(prevStr), collectionName).catch(() => null),
            getTemplate(user.uid, collectionName).catch(() => null),
        ]).then(([todo, template]) => {
            if (cancelled) return;
            const text = todoSync.overlay(todoKey(user.uid, collectionName, prevStr), todo ? todo.content ?? '' : null);
            setPrev({ content: text, template: template ?? '' });
        });
        return () => { cancelled = true; };
    }, [user, prevStr, collectionName]);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);

    const receipt = useMemo(() => {
        if (!prev) return null;
        const wakeByDate: Record<string, string> = {};
        for (const r of extractSleepRecords(entries)) if (r.wakeTime) wakeByDate[r.date] = format(r.wakeTime, 'HH:mm');
        const days = todos.filter(t => t.id !== prevStr && /^\d{4}-\d{2}-\d{2}$/.test(t.id)).map(t => ({ date: t.id, content: t.content ?? '' }));
        const make = (text: string) => buildReceipt(
            'day', parseISO(prevStr), [...days, { date: prevStr, content: text }], prev.template, wakeByDate, format(getLogicalDate(), 'yyyy-MM-dd'));
        // 뺀 항목은 줄과 개수에서 빠진다. 달성률과 연속 기록은 실제 값을 그대로 쓴다 (빼서 숫자가 좋아지지 않게)
        const real = make(prev.content);
        const shown = make(withoutHidden(prev.content, hidden).content);
        return {
            ...shown,
            routines: shown.routines.filter(r => !hidden.includes(taskKey(r.name))),
            completion: real.completion,
            streak: real.streak,
        };
    }, [prev, todos, entries, prevStr, hidden]);
    const hasReceipt = !!prev && parseTodos(prev.content).length > 0;

    // 한 줄과 기분은 결산 영수증에서 쓴 것을 그대로 쓴다. 한 줄은 여기서도 쓸 수 있다
    const orderNo = receipt?.orderNo ?? '';
    const [lineEdit, setLineEdit] = useState<string | null>(null);
    const saved = useMemo(() => {
        try {
            return {
                line: localStorage.getItem(`receiptLine:${orderNo}`) ?? '',
                moods: JSON.parse(localStorage.getItem(`receiptMood:${orderNo}`) ?? '[]') as string[],
            };
        } catch {
            return { line: '', moods: [] };
        }
    }, [orderNo]);
    const line = lineEdit ?? saved.line;
    const updateLine = (v: string) => {
        setLineEdit(v);
        try {
            if (v.trim()) localStorage.setItem(`receiptLine:${orderNo}`, v);
            else localStorage.removeItem(`receiptLine:${orderNo}`);
        } catch { /* 이번 화면에서만 */ }
    };

    const shownTodo = useMemo(() => withoutHidden(content, hidden), [content, hidden]);
    const lines = useMemo(() => proofLines(shownTodo.content), [shownTodo]);
    const top = lines.filter(l => l.kind === 'item' && l.indent === 0).length;
    const percent = calculateWeightedSummary(parseTodos(content)).percentage;
    const toggleHidden = (key: string) => setHidden(prevKeys => {
        const next = prevKeys.includes(key) ? prevKeys.filter(k => k !== key) : [...prevKeys, key];
        saveHidden(next);
        return next;
    });

    // 이미지는 늘 같은 크기로 만들고, 화면이 좁으면 미리보기만 줄여서 보여준다
    const boxRef = useRef<HTMLDivElement>(null);
    const [size, setSize] = useState({ box: 0, height: 0 });
    useEffect(() => {
        const box = boxRef.current, stage = stageRef.current;
        if (!box || !stage) return;
        const measure = () => setSize({ box: box.clientWidth, height: stage.offsetHeight });
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(box);
        ro.observe(stage);
        return () => ro.disconnect();
    }, []);
    const stageWidth = prev && !hasReceipt ? SINGLE : WIDE;
    const scale = size.box ? Math.min(1, size.box / stageWidth) : 1;
    const small = scale < TAP_SCALE;
    const choices = lines.flatMap((l, i) => l.kind === 'item' && lines.findIndex(o => o.kind === 'item' && o.key === l.key) === i ? [l] : []);

    const ready = !!prev && todosLoaded;
    const { isTouch, saving, notice, shareImage, saveImage } = useShareImage(
        stageRef, `serein-${dateStr}.png`, [content, receipt, hidden, showTime, line, ready],
    );

    return createPortal(
        <div className="fixed inset-0 bg-black/60 z-[80] flex items-center justify-center p-3" onClick={onClose}>
            <div
                className="bg-bg-secondary rounded-2xl max-w-md md:max-w-3xl w-full max-h-[92dvh] flex flex-col overflow-hidden"
                role="dialog" aria-label="인증 이미지"
                onClick={e => e.stopPropagation()}
            >
                <div className="shrink-0 flex items-center justify-between px-4 py-3 border-b border-bg-tertiary">
                    <h2 className="text-sm font-bold text-text-primary">인증 이미지</h2>
                    <button onClick={onClose} className="p-1 text-text-secondary hover:text-text-primary" aria-label="닫기"><X size={20} /></button>
                </div>

                <div className="flex-1 min-h-0 overflow-y-auto p-3">
                    <div className="flex items-center gap-2 mb-2">
                        <p className="flex-1 text-[11px] text-text-secondary break-keep">{small ? '빼고 싶은 항목은 이미지 아래 목록에서 누르세요. 다음에도 기억해요.' : '빼고 싶은 항목은 누르면 빠져요. 다음에도 기억해요.'}</p>
                        <button
                            onClick={() => setShowTime(v => !v)}
                            aria-pressed={showTime}
                            className={`shrink-0 px-2.5 py-1 rounded-full text-xs transition-colors ${showTime ? 'bg-accent/20 text-accent' : 'bg-bg-tertiary text-text-secondary'}`}
                        >
                            예상 시간
                        </button>
                    </div>
                    {shownTodo.removed.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 mb-2">
                            <span className="text-[11px] text-text-secondary">뺀 항목</span>
                            {shownTodo.removed.map(r => (
                                <button
                                    key={r.key}
                                    onClick={() => toggleHidden(r.key)}
                                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-bg-tertiary text-text-secondary hover:text-text-primary"
                                    title="이미지에 다시 넣기"
                                >
                                    <span>{r.text}</span><Undo2 size={11} />
                                </button>
                            ))}
                        </div>
                    )}
                    {hasReceipt && (
                        <input
                            value={line}
                            onChange={e => updateLine(e.target.value)}
                            maxLength={60}
                            placeholder="전날 영수증의 한 줄 (비워 둬도 돼요)"
                            className="w-full mb-2 bg-bg-tertiary text-text-primary text-sm rounded-lg px-3 py-2 outline-none focus:ring-1 focus:ring-accent"
                        />
                    )}

                    {/* 안쪽 영역이 그대로 이미지가 된다. 가운데 맞춤 여백이 이미지에 섞이면 옆이 잘려서, 맞춤은 바깥에서 한다 */}
                    <div ref={boxRef} className="flex justify-center overflow-hidden">
                    <div className="shrink-0" style={{ width: stageWidth * scale, height: size.height ? size.height * scale : undefined }}>
                    <div className={small ? 'pointer-events-none' : ''} style={{ width: stageWidth, transform: scale < 1 ? `scale(${scale})` : undefined, transformOrigin: '0 0' }}>
                    <div ref={stageRef} className="py-7 flex items-center justify-center gap-5" style={{ width: stageWidth, background: options.backdrop }}>
                        <Paper kind={options.paper} tilt={0.8}>
                            <div className="relative">
                                <div className="text-center" style={{ fontSize: 20, letterSpacing: '0.3em' }}>TO DO</div>
                                <div className="text-center" style={{ opacity: 0.68 }}>★ {format(parseISO(dateStr), 'yyyy.MM.dd (EEE)', { locale: ko })} ★</div>
                                <Dash />
                                {lines.length === 0 && <div className="text-center" style={{ opacity: 0.68 }}>아직 적은 투두가 없어요</div>}
                                {lines.map((l, i) => l.kind === 'heading' ? (
                                    <div key={i} className="mt-1.5 first:mt-0" style={{ opacity: 0.68 }}>{l.text}</div>
                                ) : (
                                    <button
                                        key={i}
                                        type="button"
                                        onClick={() => toggleHidden(l.key)}
                                        title="이미지에서 빼기"
                                        className="w-full flex items-baseline gap-1.5 text-left"
                                        style={{ paddingLeft: l.indent * 12, opacity: l.done ? 0.6 : 1, letterSpacing: 'inherit' }}
                                    >
                                        <span className="shrink-0">{l.done ? '■' : '□'}</span>
                                        <span className="min-w-0 break-words">
                                            {l.extra && '+ '}
                                            {l.text}
                                        </span>
                                        <span className="flex-1 min-w-[8px] border-b border-dotted border-current opacity-35 -translate-y-[3px]" />
                                        {showTime && l.time && <span className="shrink-0 tabular-nums">{l.time}</span>}
                                    </button>
                                ))}
                                <Dash />
                                <Row big left="TOTAL" right={`${top}건`} />
                                {percent > 0 && <Row soft left="NOW" right={`${percent}% DONE`} />}
                            </div>
                        </Paper>
                        {hasReceipt && receipt && <ReceiptPaper receipt={receipt} options={options} line={line.trim()} moods={saved.moods} tilt={-0.8} />}
                    </div>
                    </div>
                    </div>
                    </div>
                    {small && choices.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 mt-3" role="group" aria-label="이미지에 넣은 항목">
                            {choices.map(c => (
                                <button
                                    key={c.key}
                                    onClick={() => toggleHidden(c.key)}
                                    className="inline-flex items-center gap-1 max-w-full px-2.5 py-1.5 rounded-full text-xs bg-bg-tertiary text-text-primary"
                                    title="이미지에서 빼기"
                                >
                                    <span className="truncate">{c.text}</span><X size={12} className="shrink-0 text-text-secondary" />
                                </button>
                            ))}
                        </div>
                    )}
                    {!ready && <p className="mt-2 text-xs text-text-secondary text-center">전날 영수증을 준비하는 중…</p>}
                    {prev && !hasReceipt && <p className="mt-2 text-xs text-text-secondary text-center">전날 투두가 없어서 영수증은 넣지 않았어요.</p>}
                </div>

                <div className="shrink-0 p-3 border-t border-bg-tertiary">
                    <div className="flex gap-2">
                        <button
                            onClick={saveImage}
                            disabled={!ready || saving}
                            className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg bg-bg-tertiary text-text-primary text-sm disabled:opacity-50"
                        >
                            <Download size={14} />
                            <span>{saving ? '만드는 중…' : '이미지로 저장'}</span>
                        </button>
                        <button
                            onClick={shareImage}
                            disabled={!ready}
                            className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg bg-accent text-white text-sm disabled:opacity-50"
                        >
                            <Share2 size={14} />
                            <span>{isTouch ? '공유하기' : '이미지 복사'}</span>
                        </button>
                    </div>
                    {notice && <p className="mt-2 text-xs text-text-secondary text-center" role="status">{notice}</p>}
                </div>
            </div>
        </div>,
        document.body,
    );
};

export default ProofModal;
