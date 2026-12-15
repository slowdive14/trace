import React, { useEffect, useMemo, useRef, useState } from 'react';
import { format, parseISO } from 'date-fns';
import { ko } from 'date-fns/locale';
import { BookOpen, ChevronLeft, ChevronRight, X } from 'lucide-react';
import type { ArchiveNote, ObsidianArchive } from '../services/firestore';
import { searchArchive, splitByQuery } from '../utils/archiveSearch';

const PAGE = 30;

const dateLabel = (n: ArchiveNote) => (n.d ? format(parseISO(n.d), 'yyyy.M.d (EEE)', { locale: ko }) : n.t);

const Highlight: React.FC<{ text: string; query: string }> = ({ text, query }) => (
    <>
        {splitByQuery(text, query).map((p, i) =>
            p.hit
                ? <mark key={i} className="bg-yellow-300 text-black rounded px-0.5">{p.text}</mark>
                : <React.Fragment key={i}>{p.text}</React.Fragment>)}
    </>
);

interface SectionProps {
    archive: ObsidianArchive | null;
    status: 'loading' | 'ready' | 'empty' | 'error';
    query: string;
}

/** 검색 결과 아래 '옵시디언 일간노트' 묶음 */
const ObsidianArchiveSection: React.FC<SectionProps> = ({ archive, status, query }) => {
    // 1,000개 넘는 노트를 글자마다 다시 찾지 않게 잠깐 기다렸다 찾는다
    const [debounced, setDebounced] = useState(query);
    useEffect(() => {
        const t = setTimeout(() => setDebounced(query), 250);
        return () => clearTimeout(t);
    }, [query]);

    const hits = useMemo(() => (archive ? searchArchive(archive.notes, debounced) : []), [archive, debounced]);
    // '더 보기'로 늘린 개수는 그 검색어에만 쓴다 (검색어가 바뀌면 처음 개수로)
    const [more, setMore] = useState({ q: debounced, n: PAGE });
    const shown = more.q === debounced ? more.n : PAGE;
    const setShown = (f: (n: number) => number) => setMore({ q: debounced, n: f(shown) });
    const [openIndex, setOpenIndex] = useState<number | null>(null);

    if (!query.trim()) return null;
    if (status === 'empty') return null;

    const untilLabel = archive?.until ? format(parseISO(archive.until), 'yyyy.M.d') : '';

    return (
        <section className="mt-6 app-container">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold text-text-secondary mb-2 px-1">
                <BookOpen size={14} className="shrink-0" />
                <span>옵시디언 일간노트{untilLabel ? ` · ${untilLabel}까지` : ''}</span>
                {status === 'ready' && <span className="font-normal">· {hits.length}개</span>}
            </h3>

            {status === 'loading' && (
                <p className="text-xs text-text-secondary px-1">옛 일간노트를 불러오는 중… (처음 한 번만 오래 걸려요)</p>
            )}
            {status === 'error' && (
                <p className="text-xs text-text-secondary px-1">옛 일간노트를 불러오지 못했습니다. 네트워크를 확인해 주세요.</p>
            )}
            {status === 'ready' && hits.length === 0 && debounced === query && (
                <p className="text-xs text-text-secondary px-1">옛 일간노트에는 없습니다.</p>
            )}

            <div className="space-y-1">
                {hits.slice(0, shown).map((h, i) => (
                    <button
                        key={`${h.note.d}-${h.note.t}`}
                        onClick={() => setOpenIndex(i)}
                        className="w-full text-left rounded-lg px-3 py-2 hover:bg-bg-secondary transition-colors"
                    >
                        <div className="flex items-baseline gap-2 text-xs text-text-secondary">
                            <span className="font-medium text-text-primary">{dateLabel(h.note)}</span>
                            {h.count > 1 && <span>{h.count}곳</span>}
                        </div>
                        <p className="text-sm text-text-secondary mt-0.5 break-words">
                            <Highlight text={h.snippet} query={debounced} />
                        </p>
                    </button>
                ))}
            </div>
            {hits.length > shown && (
                <button onClick={() => setShown(s => s + PAGE)} className="mt-2 w-full text-xs text-accent py-2">
                    {hits.length - shown}개 더 보기
                </button>
            )}

            {openIndex !== null && hits[openIndex] && (
                <ArchiveNoteView
                    note={hits[openIndex].note}
                    query={debounced}
                    onClose={() => setOpenIndex(null)}
                    onPrev={openIndex + 1 < hits.length ? () => setOpenIndex(openIndex + 1) : undefined}
                    onNext={openIndex > 0 ? () => setOpenIndex(openIndex - 1) : undefined}
                />
            )}
        </section>
    );
};

interface ViewProps {
    note: ArchiveNote;
    query: string;
    onClose: () => void;
    /** 검색 결과에서 더 옛날 노트 */
    onPrev?: () => void;
    /** 검색 결과에서 더 최근 노트 */
    onNext?: () => void;
}

/** 옛 일간노트 한 편 (읽기 전용). 처음 찾은 곳으로 스크롤한다 */
const ArchiveNoteView: React.FC<ViewProps> = ({ note, query, onClose, onPrev, onNext }) => {
    const bodyRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const el = bodyRef.current;
        if (!el) return;
        el.scrollTop = 0;
        el.querySelector('mark')?.scrollIntoView({ block: 'center' });
    }, [note]);
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);

    return (
        <div className="fixed inset-0 z-[60] bg-bg-primary flex flex-col" role="dialog" aria-label={`${dateLabel(note)} 일간노트`}>
            <div className="shrink-0 flex items-center gap-2 p-4 border-b border-bg-tertiary">
                <button onClick={onPrev} disabled={!onPrev} className="p-1.5 text-text-secondary disabled:opacity-30" aria-label="더 옛날 결과">
                    <ChevronLeft size={20} />
                </button>
                <div className="flex-1 min-w-0 text-center">
                    <div className="text-sm font-semibold text-text-primary truncate">{dateLabel(note)}</div>
                    {note.d && <div className="text-[11px] text-text-secondary truncate">{note.t}</div>}
                </div>
                <button onClick={onNext} disabled={!onNext} className="p-1.5 text-text-secondary disabled:opacity-30" aria-label="더 최근 결과">
                    <ChevronRight size={20} />
                </button>
                <button onClick={onClose} className="p-1.5 text-text-secondary hover:text-text-primary" aria-label="닫기">
                    <X size={20} />
                </button>
            </div>
            <div ref={bodyRef} className="flex-1 overflow-y-auto p-4">
                <div className="app-container text-sm text-text-primary leading-relaxed whitespace-pre-wrap break-words">
                    {note.x.split('\n').map((line, i) => {
                        // 마크다운 제목은 기호 없이 굵게
                        const heading = line.match(/^#{1,6}\s+(.*)$/);
                        return heading
                            ? <div key={i} className="font-semibold text-text-primary mt-4 first:mt-0"><Highlight text={heading[1]} query={query} /></div>
                            : <div key={i} className="min-h-[1.25em]"><Highlight text={line} query={query} /></div>;
                    })}
                </div>
            </div>
        </div>
    );
};

export default ObsidianArchiveSection;
