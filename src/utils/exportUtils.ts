import { format } from 'date-fns';
import type { Entry, Expense, Todo, Worry, WorryEntry } from '../types/types';
import { EXPENSE_CATEGORY_EMOJI } from '../types/types';
import { getLogicalDate } from './dateUtils';
import { stripExtraCheckboxes } from './todoUtils';

/** 하루 회고를 인용 블록으로. 여러 줄이면 줄마다 '>'를 붙여 블록이 끊기지 않게 한다 */
export const quoteReflection = (reflection: string): string =>
    reflection.trim().split('\n').map((line, i) => `> ${i === 0 ? '💬 ' : ''}${line}`.trimEnd()).join('\n');

export const generateMarkdown = (entries: Entry[], date: Date, reflection?: string): string => {
    const dateStr = format(date, 'yyyy-MM-dd');
    const dayEntries = entries.filter(entry =>
        format(getLogicalDate(entry.timestamp), 'yyyy-MM-dd') === dateStr
    ).sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());

    const actions = dayEntries.filter(e => e.category === 'action');
    const thoughts = dayEntries.filter(e => e.category === 'thought');

    let markdown = ``;

    if (actions.length > 0) {
        markdown += `#### 오늘 무슨 일을 했나?\n`;
        actions.forEach(entry => {
            markdown += `- ${format(entry.timestamp, 'HH:mm')} ${entry.content}\n`;
        });
        markdown += `\n`;
    }

    if (thoughts.length > 0) {
        markdown += `#### 오늘 무슨 생각을 했나?\n`;
        thoughts.forEach(entry => {
            markdown += `- ${format(entry.timestamp, 'HH:mm')} ${entry.content}\n`;
        });
        markdown += `\n`;
    }

    if (reflection && reflection.trim()) {
        markdown += `${quoteReflection(reflection)}\n\n`;
    }

    return markdown;
}

/**
 * Export daily notes in unified markdown format
 */
export function exportDailyMarkdown(
    date: Date,
    entries: Entry[],
    books: Entry[],
    expenses: Expense[],
    todo?: Todo,
    worryEntries?: WorryEntry[],
    worries?: Worry[],
    reflection?: string
): string {
    const dateStr = format(date, 'yyyy-MM-dd');

    // Filter entries, books, and expenses for the selected date
    const dayEntries = entries.filter(e =>
        format(getLogicalDate(e.timestamp), 'yyyy-MM-dd') === dateStr
    );
    const dayBooks = books.filter(b =>
        format(getLogicalDate(b.timestamp), 'yyyy-MM-dd') === dateStr
    );
    const dayExpenses = expenses.filter(e =>
        format(getLogicalDate(e.timestamp), 'yyyy-MM-dd') === dateStr
    );

    let markdown = '';

    // Todo Section (Top)
    if (todo && todo.content.trim()) {
        // markdown += '## 🎯 오늘의 목표\n'; // Header removed as per request
        // 추가 항목은 체크박스를 떼서 내보낸다. 옵시디언의 달성률 계산은 노트 안의
        // 체크박스를 전부 분모에 넣기 때문에, 그대로 두면 앱과 숫자가 갈린다.
        // 미룬 흔적은 받은 날을 '→ 10/25'처럼 읽을 수 있게 바꾼다
        const cleanTodo = stripExtraCheckboxes(todo.content
            .replace(/\s*\{eid:[^}]+\}/g, '')
            .replace(/\s*\{moved:(\d{4})-(\d{2})-(\d{2})\}/g, (_m, _y, mo, d) => ` → ${Number(mo)}/${Number(d)}`)
            .replace(/\s*\{moved:backlog\}/g, ' → 대기 목록'));
        markdown += cleanTodo.trim() + '\n\n';
    }

    markdown += '## 🤔 What happened today?\n';

    // 일상 섹션
    const actionEntries = dayEntries.filter(e => e.category === 'action');
    if (actionEntries.length > 0) {
        markdown += '#### 일상\n';
        actionEntries.forEach(entry => {
            const time = format(entry.timestamp, 'HH:mm');
            markdown += `- ${time} ${entry.content}\n`;
        });
        markdown += '\n';
    }

    // 생각 섹션
    const thoughtEntries = dayEntries.filter(e => e.category === 'thought');
    if (thoughtEntries.length > 0) {
        markdown += '#### 생각\n';
        thoughtEntries.forEach(entry => {
            markdown += `- ${entry.content}\n`;
        });
        markdown += '\n';
    }

    // 책 섹션
    if (dayBooks.length > 0) {
        markdown += '#### 📚 책\n';
        dayBooks.forEach(book => {
            markdown += `- ${book.content}\n`;
        });
        markdown += '\n';
    }

    // 지출 섹션
    if (dayExpenses.length > 0) {
        markdown += '#### 지출\n';
        dayExpenses.forEach(expense => {
            const emoji = EXPENSE_CATEGORY_EMOJI[expense.category];
            if (expense.amount < 0) {
                markdown += `- ${expense.description} ${expense.amount.toLocaleString()}원 ${emoji} (절약)\n`;
            } else {
                markdown += `- ${expense.description} ${expense.amount.toLocaleString()}원 ${emoji}\n`;
            }
        });

        // 합계 계산 (지출만 합산, 절약 제외)
        const total = dayExpenses
            .filter(e => e.amount > 0)
            .reduce((sum, e) => sum + e.amount, 0);
        markdown += `**합계**: ${total.toLocaleString()}원\n`;
    }

    // 고민 섹션 (Worry)
    if (worryEntries && worryEntries.length > 0) {
        // Filter for the specific day
        const dayWorryEntries = worryEntries.filter(e =>
            format(getLogicalDate(e.timestamp), 'yyyy-MM-dd') === dateStr
        );

        if (dayWorryEntries.length > 0) {
            markdown += '\n#### 고민\n';

            // Group by worryId
            const groupedByWorry: Record<string, WorryEntry[]> = {};
            dayWorryEntries.forEach(entry => {
                const worryId = entry.worryId;
                if (!groupedByWorry[worryId]) {
                    groupedByWorry[worryId] = [];
                }
                groupedByWorry[worryId].push(entry);
            });

            // Render each worry group
            Object.entries(groupedByWorry).forEach(([worryId, entries]) => {
                // Find worry title
                const worry = worries?.find(w => w.id === worryId);
                const title = worry ? worry.title : '알 수 없는 고민';

                markdown += `##### ${title}\n`;

                // Build hierarchy for display
                const entryMap = new Map(entries.map(e => [e.id, e]));
                const childrenMap: Record<string, WorryEntry[]> = {};
                const roots: WorryEntry[] = [];

                entries.forEach(entry => {
                    if (entry.parentId && entryMap.has(entry.parentId)) {
                        if (!childrenMap[entry.parentId]) {
                            childrenMap[entry.parentId] = [];
                        }
                        childrenMap[entry.parentId].push(entry);
                    } else {
                        roots.push(entry);
                    }
                });

                // Sort roots: Worry -> Action -> Result, then time
                const typeOrder = { worry: 0, action: 1, result: 2 };
                const sortEntries = (list: WorryEntry[]) => {
                    return list.sort((a, b) => {
                        const typeDiff = typeOrder[a.type] - typeOrder[b.type];
                        if (typeDiff !== 0) return typeDiff;
                        return a.timestamp.getTime() - b.timestamp.getTime();
                    });
                };

                sortEntries(roots);
                Object.values(childrenMap).forEach(list => sortEntries(list));

                // Recursive render
                const renderEntry = (entry: WorryEntry, depth: number = 0) => {
                    const indent = '  '.repeat(depth);
                    const icon = entry.type === 'worry' ? '💭'
                        : entry.type === 'action' ? '⚡'
                            : '✅';
                    markdown += `${indent}- ${icon} ${entry.content}\n`;

                    if (childrenMap[entry.id]) {
                        childrenMap[entry.id].forEach(child => renderEntry(child, depth + 1));
                    }
                };

                roots.forEach(root => renderEntry(root));
                markdown += '\n';
            });
        }
    }

    // 마무리된 고민 회고 섹션
    if (worries && worries.length > 0) {
        const closedToday = worries.filter(w =>
            w.status === 'closed' &&
            w.closedAt &&
            format(getLogicalDate(w.closedAt), 'yyyy-MM-dd') === dateStr &&
            w.reflection
        );

        if (closedToday.length > 0) {
            markdown += '\n#### 🎉 마무리된 고민\n';

            closedToday.forEach(worry => {
                markdown += `##### ${worry.title}\n`;
                markdown += `- **처음 의도를 이루었는가**: ${worry.reflection!.intentAchieved}\n`;
                markdown += `- **의도가 변화했는가**: ${worry.reflection!.intentChanged}\n`;
                markdown += `- **결과가 마음에 드는가**: ${worry.reflection!.satisfiedWithResult}\n`;
                markdown += `- **어떤 변화가 일어났는가**: ${worry.reflection!.whatChanged}\n`;
                markdown += '\n';
            });
        }
    }

    if (reflection && reflection.trim()) {
        markdown += `\n${quoteReflection(reflection)}\n`;
    }

    return markdown.trim();
};

export const generateMatrixMarkdown = (entries: Entry[], quadrantConfig: any): string => {
    const quadrants = ['q1', 'q2', 'q3', 'q4', 'inbox'];
    let markdown = `# Eisenhower Matrix (${format(getLogicalDate(), 'yyyy-MM-dd')})\n\n`;

    const getQuadrant = (entry: Entry) => {
        const qTag = entry.tags.find(tag => /^#q[1-4]$/.test(tag));
        if (qTag) return qTag.substring(1);
        return 'inbox';
    };

    quadrants.forEach(id => {
        const items = entries.filter(e => getQuadrant(e) === id);
        if (items.length > 0) {
            const config = id === 'inbox' ? { title: 'Inbox', label: '미분류' } : quadrantConfig[id];
            const icon = id === 'q1' ? '🔴' : id === 'q2' ? '🟢' : id === 'q3' ? '🟡' : id === 'q4' ? '🔵' : '⚪';
            markdown += `## ${icon} ${config.title} (${config.label})\n`;
            items.forEach(item => {
                const cleanContent = item.content.replace(/\s*#q[1-4]\b/g, '').trim();
                markdown += `- [ ] ${cleanContent}${item.isPinned ? ' (📌 PINNED)' : ''}\n`;
            });
            markdown += '\n';
        }
    });

    return markdown.trim();
};



export const generateWorryMarkdown = (
    worry: Worry,
    entries: WorryEntry[]
): string => {
    const lines: string[] = [];

    // Header
    lines.push(`## 고민: ${worry.title}`);

    const startStr = format(worry.startDate, 'yyyy-MM-dd');
    const endStr = worry.closedAt
        ? format(worry.closedAt, 'yyyy-MM-dd')
        : '진행 중';
    lines.push(`**기간**: ${startStr} ~ ${endStr}`);
    lines.push('');

    // Group entries by week
    const byWeek = entries.reduce((acc, entry) => {
        if (!acc[entry.week]) acc[entry.week] = [];
        acc[entry.week].push(entry);
        return acc;
    }, {} as Record<number, WorryEntry[]>);

    // Sort weeks ascending for export
    const weeks = Object.keys(byWeek).map(Number).sort((a, b) => a - b);

    for (const week of weeks) {
        const weekEntries = byWeek[week];
        const firstEntry = weekEntries[0];
        const dateStr = format(firstEntry.timestamp, 'M/d');

        lines.push(`### Week ${week} (${dateStr})`);

        // Build hierarchy
        const entryMap = new Map(weekEntries.map(e => [e.id, e]));
        const childrenMap: Record<string, WorryEntry[]> = {};
        const roots: WorryEntry[] = [];

        weekEntries.forEach(entry => {
            if (entry.parentId && entryMap.has(entry.parentId)) {
                if (!childrenMap[entry.parentId]) {
                    childrenMap[entry.parentId] = [];
                }
                childrenMap[entry.parentId].push(entry);
            } else {
                roots.push(entry);
            }
        });

        // Sort
        const typeOrder = { worry: 0, action: 1, result: 2 };
        const sortEntries = (list: WorryEntry[]) => {
            return list.sort((a, b) => {
                const typeDiff = typeOrder[a.type] - typeOrder[b.type];
                if (typeDiff !== 0) return typeDiff;
                return a.timestamp.getTime() - b.timestamp.getTime();
            });
        };

        sortEntries(roots);
        Object.values(childrenMap).forEach(list => sortEntries(list));

        // Recursive render
        const renderEntry = (entry: WorryEntry, depth: number = 0) => {
            const indent = '  '.repeat(depth);
            const icon = entry.type === 'worry' ? '💭'
                : entry.type === 'action' ? '⚡'
                    : '✅';
            lines.push(`${indent}- ${icon} ${entry.content}`);

            if (childrenMap[entry.id]) {
                childrenMap[entry.id].forEach(child => renderEntry(child, depth + 1));
            }
        };

        roots.forEach(root => renderEntry(root));
        lines.push('');
    }

    // Reflection (if closed)
    if (worry.reflection) {
        lines.push('---');
        lines.push('');
        lines.push('### 마무리 회고');
        lines.push(`- **처음 의도를 이루었는가**: ${worry.reflection.intentAchieved}`);
        lines.push(`- **의도가 변화했는가**: ${worry.reflection.intentChanged}`);
        lines.push(`- **결과가 마음에 드는가**: ${worry.reflection.satisfiedWithResult}`);
        lines.push(`- **어떤 변화가 일어났는가**: ${worry.reflection.whatChanged}`);
    }

    return lines.join('\n');
};

export const copyToClipboard = async (text: string) => {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch (err) {
        console.error('Failed to copy text: ', err);
        return false;
    }
};
