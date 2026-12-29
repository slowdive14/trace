import React from 'react';
import { MessageSquare } from 'lucide-react';

interface ReflectionFieldProps {
    /** 저장된 회고 */
    text: string;
    editing: boolean;
    draft: string;
    onDraftChange: (value: string) => void;
    onStartEdit: () => void;
    onSave: () => void;
    onCancel: () => void;
}

/** 회고 입력칸 높이를 글에 맞춘다 */
const fitTextarea = (el: HTMLTextAreaElement | null) => {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
};

/** 일상 탭의 하루 회고(요약이 아니라 기억에 남는 일): 누르면 여러 줄로 쓴다 */
const ReflectionField: React.FC<ReflectionFieldProps> = ({ text, editing, draft, onDraftChange, onStartEdit, onSave, onCancel }) => {
    if (editing) {
        return (
            <div className="flex items-start gap-2">
                <MessageSquare size={14} className="text-text-tertiary flex-shrink-0 mt-1.5" />
                <div className="flex-1 min-w-0">
                    <textarea
                        ref={fitTextarea}
                        rows={2}
                        value={draft}
                        onChange={e => {
                            onDraftChange(e.target.value);
                            fitTextarea(e.target);
                        }}
                        onFocus={e => {
                            const end = e.currentTarget.value.length;
                            e.currentTarget.setSelectionRange(end, end);
                        }}
                        onKeyDown={e => {
                            // 한글 조합 중 Enter는 글자 확정이라 저장하지 않는다. Shift+Enter는 줄바꿈
                            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                                e.preventDefault();
                                onSave();
                            }
                            if (e.key === 'Escape') onCancel();
                        }}
                        onBlur={onSave}
                        className="w-full resize-none bg-transparent text-sm text-text-primary border-b border-accent/30 focus:border-accent outline-none py-1 leading-relaxed"
                        placeholder="있었던 일 중 기억에 남는 것을 적어보세요"
                        autoFocus
                    />
                </div>
            </div>
        );
    }
    return (
        <div onClick={onStartEdit} className="flex items-start gap-2 cursor-pointer group">
            <MessageSquare size={14} className="text-text-tertiary flex-shrink-0 mt-1" />
            {text ? (
                <div className="min-w-0">
                    <span className="text-sm text-text-secondary italic whitespace-pre-wrap break-words">{text}</span>
                </div>
            ) : (
                <span className="text-sm text-text-tertiary/50 italic group-hover:text-text-tertiary transition-colors">있었던 일 중 기억에 남는 것을 적어보세요</span>
            )}
        </div>
    );
};

export default ReflectionField;
