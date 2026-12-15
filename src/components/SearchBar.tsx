import React, { useState, useEffect } from 'react';
import { Search, ArrowRight } from 'lucide-react';
import type { Entry, SearchResult, NavigationTarget } from '../types/types';
import { getEntries, getTodos, getExpenses, deleteEntry, updateEntry, getObsidianArchive, type ObsidianArchive } from '../services/firestore';
import ObsidianArchiveSection from './ObsidianArchiveSection';
import { extractTags } from '../utils/tagUtils';
import { useAuth } from './AuthContext';
import EntryItem from './EntryItem';
import TodoSearchItem from './TodoSearchItem';
import ExpenseSearchItem from './ExpenseSearchItem';
import { subDays, startOfDay, endOfDay } from 'date-fns';

function getCollectionName(category?: string): string {
    if (category === 'chore') return 'chores';
    if (category === 'book') return 'books';
    return 'entries';
}

interface SearchBarProps {
    onClose: () => void;
    onNavigate?: (target: NavigationTarget) => void;
}

const SearchBar: React.FC<SearchBarProps> = ({ onClose, onNavigate }) => {
    const [query, setQuery] = useState('');
    const [results, setResults] = useState<SearchResult[]>([]);
    const [filteredResults, setFilteredResults] = useState<SearchResult[]>([]);
    const { user } = useAuth();
    // 옛 옵시디언 일간노트 (Serein 이전 기록). 검색창을 열 때 받아 둔다
    const [archive, setArchive] = useState<ObsidianArchive | null>(null);
    const [archiveStatus, setArchiveStatus] = useState<'loading' | 'ready' | 'empty' | 'error'>('loading');

    useEffect(() => {
        if (!user) return;
        let cancelled = false;
        getObsidianArchive(user.uid)
            .then(a => {
                if (cancelled) return;
                setArchive(a);
                setArchiveStatus(a && a.notes.length > 0 ? 'ready' : 'empty');
            })
            .catch(e => {
                console.error('옛 일간노트를 불러오지 못했습니다:', e);
                if (!cancelled) setArchiveStatus('error');
            });
        return () => { cancelled = true; };
    }, [user]);

    useEffect(() => {
        const fetchData = async () => {
            if (!user) return;

            // 1. Fetch entries (action/thought)
            const entries = await getEntries(user.uid, 'entries');

            // 2. Fetch chores
            const chores = await getEntries(user.uid, 'chores');

            // 3. Fetch books
            const books = await getEntries(user.uid, 'books');

            // 4. Fetch todos (last 180 days)
            const endDate = endOfDay(new Date());
            const startDate = startOfDay(subDays(new Date(), 180));
            const todos = await getTodos(user.uid, startDate, endDate, 'todos');

            // 5. Fetch expenses (가계부)
            const expenses = await getExpenses(user.uid);

            // Convert to SearchResult and combine
            const allResults: SearchResult[] = [
                ...entries.map(e => ({
                    type: 'entry' as const,
                    ...e,
                    timestamp: e.timestamp
                })),
                ...chores.map(c => ({
                    type: 'entry' as const,
                    ...c,
                    timestamp: c.timestamp
                })),
                ...books.map(b => ({
                    type: 'entry' as const,
                    ...b,
                    timestamp: b.timestamp
                })),
                ...todos.map(t => ({
                    type: 'todo' as const,
                    ...t,
                    timestamp: t.date
                })),
                ...expenses.map(x => ({
                    type: 'expense' as const,
                    id: x.id,
                    content: x.description,
                    timestamp: x.timestamp,
                    amount: x.amount,
                    expenseCategory: x.category,
                }))
            ];

            setResults(allResults);
        };
        fetchData();
    }, [user]);

    const handleDelete = async (id: string) => {
        if (!user) return;
        const target = results.find(r => r.id === id);
        if (!target || target.type !== 'entry') return;
        const col = getCollectionName(target.category);
        await deleteEntry(user.uid, id, col);
        setResults(prev => prev.filter(r => r.id !== id));
    };

    const handleEdit = async (id: string, content: string) => {
        if (!user) return;
        const target = results.find(r => r.id === id);
        if (!target || target.type !== 'entry') return;
        const col = getCollectionName(target.category);
        const tags = extractTags(content);
        await updateEntry(user.uid, id, content, col, { tags });
        setResults(prev => prev.map(r =>
            r.id === id ? { ...r, content, tags } : r
        ));
    };

    const handleResultClick = (result: SearchResult) => {
        if (!onNavigate) return;
        onNavigate({
            id: result.id,
            type: result.type,
            category: result.category,
            timestamp: result.timestamp,
            date: result.date,
        });
    };

    useEffect(() => {
        if (!query.trim()) {
            setFilteredResults([]);
            return;
        }

        const lowerQuery = query.toLowerCase();
        const filtered = results.filter(result => {
            if (result.type === 'entry') {
                // Entry: search in content and tags
                return result.content.toLowerCase().includes(lowerQuery) ||
                       result.tags?.some(tag => tag.toLowerCase().includes(lowerQuery));
            } else if (result.type === 'expense') {
                // 지출: 내역명 + 카테고리명 ('식사', '커피/음료'처럼 분류로도 찾게)
                return result.content.toLowerCase().includes(lowerQuery) ||
                       (result.expenseCategory?.toLowerCase().includes(lowerQuery) ?? false);
            } else {
                // Todo: search in content only
                return result.content.toLowerCase().includes(lowerQuery);
            }
        });

        // Sort by timestamp descending (newest first)
        const sorted = filtered.sort((a, b) =>
            b.timestamp.getTime() - a.timestamp.getTime()
        );

        setFilteredResults(sorted);
    }, [query, results]);

    return (
        <div className="fixed inset-0 bg-bg-primary z-50 flex flex-col">
            <div className="p-4 border-b border-bg-tertiary flex items-center gap-4">
                <div className="flex-1 relative">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-text-secondary" size={20} />
                    <input
                        autoFocus
                        type="text"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder="기록·할일·투두·지출·옛 일간노트 또는 #태그 검색..."
                        className="w-full bg-bg-secondary text-text-primary rounded-lg pl-10 pr-4 py-3 focus:outline-none focus:ring-1 focus:ring-accent"
                    />
                </div>
                <button onClick={onClose} className="text-text-secondary hover:text-text-primary">
                    Cancel
                </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4">
                {filteredResults.length > 0 ? (
                    <div className="space-y-1 app-container">
                        {filteredResults.map(result => (
                            <div
                                key={result.id}
                                onClick={() => handleResultClick(result)}
                                className="cursor-pointer group/nav relative"
                            >
                                {onNavigate && (
                                    <div className="absolute right-2 top-1/2 -translate-y-1/2 opacity-0 group-hover/nav:opacity-100 transition-opacity z-10 bg-bg-secondary/80 rounded-full p-1">
                                        <ArrowRight size={14} className="text-accent" />
                                    </div>
                                )}
                                {result.type === 'entry' ? (
                                    <EntryItem
                                        entry={result as Entry}
                                        onDelete={handleDelete}
                                        onEdit={handleEdit}
                                        highlightQuery={query}
                                        showDate={true}
                                    />
                                ) : result.type === 'expense' ? (
                                    <ExpenseSearchItem
                                        expense={result as SearchResult & { type: 'expense' }}
                                        highlightQuery={query}
                                    />
                                ) : (
                                    <TodoSearchItem
                                        todo={result as SearchResult & { type: 'todo' }}
                                        highlightQuery={query}
                                    />
                                )}
                            </div>
                        ))}
                    </div>
                ) : query ? (
                    <div className="text-center text-text-secondary mt-10">
                        Serein 기록에는 "{query}"가 없습니다
                    </div>
                ) : (
                    <div className="text-center text-text-secondary mt-10">
                        Type to search...
                    </div>
                )}
                <ObsidianArchiveSection archive={archive} status={archiveStatus} query={query} />
            </div>
        </div>
    );
};

export default SearchBar;
