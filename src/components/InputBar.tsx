import React, { useState, useRef, useEffect } from 'react';
import { Send, Maximize2, Minimize2, Calendar, Smile, Moon, Sun, CloudMoon, ImagePlus, Loader2, X, Microscope } from 'lucide-react';
import { extractTags } from '../utils/tagUtils';
import { addEntry } from '../services/firestore';
import { uploadEntryPhoto, prepareEntryPhoto, uploadPreparedPhoto, type PreparedPhoto } from '../utils/imageUpload';
import { withTimeout } from '../utils/imageResize';
import { useAuth } from './AuthContext';
import { format, isSameDay } from 'date-fns';
import { searchEmotions, type EmotionTag } from '../utils/emotionTags';
import { getQuickEmotions, recordEmotionUse } from '../utils/emotionUsage';
import { findEmotionByTag as findEmotion, getEmotionName as emotionName } from '../utils/emotionTags';
import { moodChoices, withMoods } from '../utils/moodInput';
import EmotionPickerModal from './EmotionPickerModal';
import DateField from './DateField';
import { extractSleepRecords, getIdealSleepSchedule } from '../utils/sleepUtils';
import type { Entry, EntryPhoto } from '../types/types';

interface InputBarProps {
    activeCategory?: 'action' | 'thought' | 'chore' | 'book';
    collectionName?: string;
    entries?: Entry[];
    /** 일상 탭의 '기분' 버튼: 입력창 위에 감정 칩 줄을 펼쳐 여러 개 고르고, 메모와 함께 보낸다 */
    quickMood?: boolean;
}

/** 입력창 위 빠른 버튼 (잠자기·기상·낮잠·기분, 태그). 색은 아이콘에만 둬서 줄이 시끄럽지 않게 한다 */
const chipBase = 'inline-flex items-center gap-1.5 h-8 rounded-full text-xs font-medium border border-white/5 text-text-secondary hover:text-text-primary transition-colors select-none';
/** 본문 위에 떠 있을 때(좁은 화면)는 뒤가 비치지 않게, 입력 카드 안(넓은 화면)에서는 한 톤 낮게 */
// 떠 있는 줄은 빈 곳으로 뒤의 목록을 누를 수 있게 버튼만 눌리게 한다. 360px 폭 휴대폰에서도 한 줄에 들도록 좌우 여백을 줄인다
const chipFloating = `${chipBase} px-2.5 pointer-events-auto bg-bg-secondary/95 backdrop-blur-sm shadow-sm hover:bg-bg-tertiary`;
const chipDocked = `${chipBase} px-3 bg-bg-tertiary/50 hover:bg-bg-tertiary`;

interface InputDraft {
    content: string;
    date: Date | null;
}

const loadDraft = (key: string): InputDraft | null => {
    try {
        const raw = localStorage.getItem(key);
        if (!raw) return null;
        const d = JSON.parse(raw) as { content?: string; date?: string | null };
        if (!d.content) return null;
        const date = d.date ? new Date(d.date) : null;
        return { content: d.content, date: date && !isNaN(date.getTime()) ? date : null };
    } catch {
        return null;
    }
};

const saveDraft = (key: string, content: string, date: Date | null) => {
    try {
        if (!content.trim()) localStorage.removeItem(key);
        else localStorage.setItem(key, JSON.stringify({ content, date: date && !isNaN(date.getTime()) ? date.toISOString() : null }));
    } catch { /* 저장소를 못 쓰면 이번 화면에서만 유지 */ }
};

const InputBar: React.FC<InputBarProps> = ({ activeCategory = 'action', collectionName = 'entries', entries = [], quickMood = false }) => {
    // 쓰던 글은 기기에 바로바로 남겨 둔다. 다른 탭에 다녀오는 사이 페이지가 새로 고쳐지거나
    // (앱 업데이트 반영, 브라우저 탭 절전) 입력창이 다시 만들어져도 글과 고른 날짜가 돌아온다.
    const draftKey = `inputDraft:${collectionName}:${activeCategory}`;
    const [initialDraft] = useState(() => loadDraft(draftKey));
    const [content, setContent] = useState(initialDraft?.content ?? '');
    const [isExpanded, setIsExpanded] = useState(false);
    // 기분 칩 줄 (일상 탭): 펼침 여부, 고른 감정, '더 보기'로 연 고르기 창
    const [moodOpen, setMoodOpen] = useState(false);
    const [moods, setMoods] = useState<string[]>([]);
    const [moodPickerOpen, setMoodPickerOpen] = useState(false);
    const [quickMoodTags, setQuickMoodTags] = useState<string[]>([]);
    const openMoodRow = () => {
        // 펼칠 때마다 자주·최근 쓴 감정을 다시 읽는다 (렌더 중에는 저장소를 읽지 않는다)
        if (!moodOpen) setQuickMoodTags(getQuickEmotions(8).map(e => e.tag));
        setMoodOpen(o => !o);
    };
    const toggleMood = (tag: string) => setMoods(prev => (prev.includes(tag) ? prev.filter(t => t !== tag) : [...prev, tag]));
    // Use null to represent "Now/Today". This prevents stale timestamps when the app is left open.
    const [selectedDate, setSelectedDate] = useState<Date | null>(initialDraft?.date ?? null);
    useEffect(() => {
        saveDraft(draftKey, content, selectedDate);
    }, [draftKey, content, selectedDate]);
    const [showDatePicker, setShowDatePicker] = useState(false);
    const [showEmotionModal, setShowEmotionModal] = useState(false);

    // 수면 시간 선택 모달 관련 상태
    const [showSleepTimeModal, setShowSleepTimeModal] = useState(false);
    const [sleepModalType, setSleepModalType] = useState<'sleep' | 'wake'>('sleep');
    const [sleepTime, setSleepTime] = useState('');
    const [sleepDate, setSleepDate] = useState<Date>(new Date());
    const longPressTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);

    // 낮잠 기록 모달
    const [showNapModal, setShowNapModal] = useState(false);
    const [napStartTime, setNapStartTime] = useState('');
    const [napEndTime, setNapEndTime] = useState('');

    // 자동완성 관련 상태
    const [showAutocomplete, setShowAutocomplete] = useState(false);
    const [autocompleteEmotions, setAutocompleteEmotions] = useState<EmotionTag[]>([]);
    const [selectedAutocompleteIndex, setSelectedAutocompleteIndex] = useState(0);
    const [autocompletePosition, setAutocompletePosition] = useState({ start: 0, end: 0 });

    // 사진 첨부
    // 고르는 즉시 압축해 ready에 담아 둔다. 저장할 때는 올리기만 한다.
    // 저장 시점까지 File 참조만 들고 있으면, 그 사이 폰이 파일 접근 권한을 거둬 가서
    // 크기 같은 정보는 남아 있는데 내용만 읽히지 않는 일이 생긴다. 그때 실패하면
    // 사용자는 써 둔 글까지 잃는다.
    const [pendingPhotos, setPendingPhotos] = useState<{
        file: File;
        preview: string;
        ready?: PreparedPhoto;
        error?: string;
    }[]>([]);
    const [uploading, setUploading] = useState(false);
    const [uploadError, setUploadError] = useState<string | null>(null);
    const [uploadProgress, setUploadProgress] = useState<{ done: number; total: number; fraction: number } | null>(null);
    // 이미 올라간 사진은 기억해 둔다. 일부만 실패했을 때 재시도하면서
    // 성공분까지 다시 올리면(예전 동작) 시간이 배로 들고 또 실패하기 쉬웠다.
    const uploadedRef = useRef<Map<File, EntryPhoto>>(new Map());

    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const autocompleteRef = useRef<HTMLDivElement>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const pendingPhotosRef = useRef(pendingPhotos);
    pendingPhotosRef.current = pendingPhotos;
    // 언마운트 시 미해제 미리보기 URL 정리
    useEffect(() => () => { pendingPhotosRef.current.forEach((p) => URL.revokeObjectURL(p.preview)); }, []);
    const { user } = useAuth();

    // 자동완성 감지 및 업데이트
    const updateAutocomplete = (text: string, cursorPos: number) => {
        // 커서 위치 기준으로 현재 단어 추출
        const beforeCursor = text.substring(0, cursorPos);
        const afterCursor = text.substring(cursorPos);

        // #감정/ 패턴 찾기
        const hashtagMatch = beforeCursor.match(/#감정\/([^#\s]*?)$/);

        if (hashtagMatch) {
            const query = hashtagMatch[1]; // #감정/ 이후의 텍스트
            const startPos = hashtagMatch.index!;
            const endPos = cursorPos;

            const afterMatch = afterCursor.match(/^[^#\s]*/);
            setAutocompletePosition({ start: startPos, end: endPos + (afterMatch?.[0]?.length || 0) });

            // 검색 실행
            const results = searchEmotions(query || '감정');
            setAutocompleteEmotions(results.slice(0, 8)); // 최대 8개만 표시
            setShowAutocomplete(results.length > 0);
            setSelectedAutocompleteIndex(0);
        } else {
            setShowAutocomplete(false);
        }
    };

    const handleContentChange = (newContent: string) => {
        setContent(newContent);
        const cursorPos = textareaRef.current?.selectionStart || 0;
        updateAutocomplete(newContent, cursorPos);
    };

    const selectAutocompleteEmotion = (tag: string) => {
        recordEmotionUse(tag);
        const before = content.substring(0, autocompletePosition.start);
        const after = content.substring(autocompletePosition.end);
        const newContent = before + tag + ' ' + after;
        setContent(newContent);
        setShowAutocomplete(false);

        // 커서를 태그 뒤로 이동
        setTimeout(() => {
            if (textareaRef.current) {
                const newCursorPos = before.length + tag.length + 1;
                textareaRef.current.setSelectionRange(newCursorPos, newCursorPos);
                textareaRef.current.focus();
            }
        }, 0);
    };

    // 수면 기록 핸들러 (즉시 기록)
    const handleSleepRecord = async (type: 'sleep' | 'wake', customTime?: Date) => {
        if (!user) return;

        const content = type === 'sleep' ? '잠자기 🌙' : '기상 ⛅';
        const tags = [type === 'sleep' ? '#sleep' : '#wake'];

        try {
            await addEntry(user.uid, content, tags, 'action', customTime, 'entries', false);
        } catch (error) {
            console.error('Failed to add sleep record:', error);
        }
    };

    // 수면 버튼 길게 누르기 핸들러
    const handleSleepButtonDown = (type: 'sleep' | 'wake') => {
        longPressTimeout.current = setTimeout(() => {
            // 길게 누름 → 모달 열기
            setSleepModalType(type);
            setSleepTime(format(new Date(), 'HH:mm'));
            setSleepDate(new Date());
            setShowSleepTimeModal(true);
            longPressTimeout.current = null;
        }, 500);
    };

    const handleSleepButtonUp = (type: 'sleep' | 'wake') => {
        if (longPressTimeout.current) {
            // 짧게 누름 → 즉시 기록
            clearTimeout(longPressTimeout.current);
            longPressTimeout.current = null;
            handleSleepRecord(type);
        }
    };

    const handleSleepButtonLeave = () => {
        if (longPressTimeout.current) {
            clearTimeout(longPressTimeout.current);
            longPressTimeout.current = null;
        }
    };

    // 시간 지정 수면 기록 제출
    const handleSleepTimeSubmit = async () => {
        if (!user || !sleepTime) return;

        const [hours, minutes] = sleepTime.split(':').map(Number);
        const selectedDateTime = new Date(sleepDate);
        selectedDateTime.setHours(hours, minutes, 0, 0);

        await handleSleepRecord(sleepModalType, selectedDateTime);
        setShowSleepTimeModal(false);
    };

    // 낮잠 기록 핸들러
    const handleNapRecord = async () => {
        if (!user || !napStartTime || !napEndTime) return;

        const [sh, sm] = napStartTime.split(':').map(Number);
        const [eh, em] = napEndTime.split(':').map(Number);
        const startMin = sh * 60 + sm;
        const endMin = eh * 60 + em;
        const duration = endMin - startMin;
        if (duration <= 0) return;

        const content = `낮잠 ${duration}분 (${napStartTime}~${napEndTime}) 💤`;
        const tags = ['#nap'];

        try {
            await addEntry(user.uid, content, tags, 'action', undefined, 'entries', false);
            setShowNapModal(false);
            setNapStartTime('');
            setNapEndTime('');
        } catch (error) {
            console.error('Failed to add nap record:', error);
        }
    };

    /**
     * 현장 관찰 템플릿을 삽입한다.
     * 정신건강 현장에서 발견한 문제를 같은 틀로 모아두기 위한 것.
     * 아직 실험 단계라 전용 컬렉션을 만들지 않고 #현장 태그로만 구분한다 —
     * 기존 검색·태그 필터·옵시디언 동기화가 그대로 적용되고, 쓰면서 항목을
     * 바꾸더라도 스키마 마이그레이션이 필요 없다.
     */
    const insertFieldNoteTemplate = () => {
        const template = [
            '#현장',
            '**오늘 발견한 문제:** ',
            '**누가 불편한가:** ',
            '**얼마나 자주 발생하는가:** ',
            '**현재는 어떻게 해결하고 있는가:** ',
            '**기술로 해결한다면:** ',
            '**사람의 판단이 반드시 필요한 부분:** ',
        ].join('\n');

        const base = content.trim();
        const newContent = base ? `${base}\n\n${template}` : template;
        setContent(newContent);
        setIsExpanded(true);

        // 첫 항목 끝으로 커서를 보내 바로 이어 쓰게 한다
        setTimeout(() => {
            const el = textareaRef.current;
            if (!el) return;
            const caret = newContent.indexOf('\n', newContent.indexOf('**오늘 발견한 문제:**'));
            const pos = caret === -1 ? newContent.length : caret;
            el.setSelectionRange(pos, pos);
            el.focus();
        }, 50);
    };

    const insertBookTag = (tag: string) => {
        const cursorPos = textareaRef.current?.selectionStart || content.length;
        const before = content.substring(0, cursorPos);
        const after = content.substring(cursorPos);

        // 스페이스 패딩 처리
        const needsSpaceBefore = before.length > 0 && !before.endsWith(' ');
        const spaceBefore = needsSpaceBefore ? ' ' : '';

        const newContent = before + spaceBefore + tag + ' ' + after;
        setContent(newContent);

        // 커서를 태그 뒤로 이동
        setTimeout(() => {
            if (textareaRef.current) {
                const newCursorPos = cursorPos + spaceBefore.length + tag.length + 1;
                textareaRef.current.setSelectionRange(newCursorPos, newCursorPos);
                textareaRef.current.focus();
            }
        }, 0);
    };

    // 사진 첨부 핸들러
    const addFiles = (files: FileList | File[] | null) => {
        if (!files) return;
        const imgs = Array.from(files).filter((f) => f.type.startsWith('image/'));
        if (imgs.length === 0) return;
        setUploadError(null);
        setPendingPhotos((prev) => [...prev, ...imgs.map((file) => ({ file, preview: URL.createObjectURL(file) }))]);

        // 고른 그 자리에서 압축해 둔다. 실패해도 지금 알 수 있어 바로 다시 고르면 되고,
        // 저장할 때는 올리기만 하므로 빨라진다.
        for (const file of imgs) {
            prepareEntryPhoto(file).then(
                ready => setPendingPhotos(prev =>
                    prev.map(p => (p.file === file ? { ...p, ready, error: undefined } : p))),
                (e: unknown) => {
                    const message = e instanceof Error ? e.message : String(e);
                    console.warn('사진 준비 실패:', file.name, e);
                    setPendingPhotos(prev =>
                        prev.map(p => (p.file === file ? { ...p, error: message } : p)));
                },
            );
        }
    };

    const removePendingPhoto = (index: number) => {
        setPendingPhotos((prev) => {
            const t = prev[index];
            if (t) {
                URL.revokeObjectURL(t.preview);
                uploadedRef.current.delete(t.file);
            }
            return prev.filter((_, i) => i !== index);
        });
    };

    const handlePaste = (e: React.ClipboardEvent) => {
        const imgs = Array.from(e.clipboardData.items)
            .filter((it) => it.type.startsWith('image/'))
            .map((it) => it.getAsFile())
            .filter((f): f is File => !!f);
        if (imgs.length) { e.preventDefault(); addFiles(imgs); }
    };

    const handleDrop = (e: React.DragEvent) => {
        e.preventDefault();
        addFiles(e.dataTransfer.files);
    };

    const handleSubmit = async () => {
        // 고른 기분은 메모 끝에 태그로 붙인다 (메모 없이 기분만 보내도 된다)
        const finalContent = withMoods(content, moods);
        if ((!finalContent.trim() && pendingPhotos.length === 0) || !user || uploading) return;

        const tags = extractTags(finalContent);
        const category = activeCategory;

        try {
            // If selectedDate is null, it means "Now".
            // If selectedDate is set, check if it's today. If it is today, we still use "Now" (undefined).
            // This preserves the behavior of using current time for today's entries.
            // 잘못된 날짜는 '지금'으로 되돌린다. isSameDay(Invalid, now)가 false를 돌려주는
            // 탓에, 예전에는 Invalid Date가 그대로 통과해 사진을 전부 올린 뒤 마지막
            // 저장에서 Timestamp 변환이 실패했다(사용자에겐 '업로드 실패'로 보임).
            const validDate = selectedDate && !isNaN(selectedDate.getTime()) ? selectedDate : null;
            const isToday = validDate && isSameDay(validDate, new Date());
            const dateToUse = (validDate && !isToday) ? validDate : undefined;

            // Chores are pinned by default
            const isPinned = category === 'chore';

            // 사진 압축 + 업로드 (순차). 이미 올라간 것은 건너뛴다.
            const photos: EntryPhoto[] = [];
            if (pendingPhotos.length > 0) {
                setUploading(true);
                setUploadError(null);

                // 업로드 전에 오프라인·토큰 문제를 먼저 걸러낸다.
                // Storage는 전송을 시작하기 전에 인증 토큰을 받아오는데, 토큰이 만료돼
                // 갱신이 네트워크에서 막히면 진척 이벤트가 하나도 오지 않는다. 그러면
                // '업로드를 시작하지 못했습니다'로만 보여 원인을 알 수 없었다.
                // 토큰은 1시간마다 만료되므로 "잘 되다가 또 안 되는" 패턴이 된다.
                if (typeof navigator !== 'undefined' && navigator.onLine === false) {
                    throw new Error('오프라인 상태입니다. 네트워크 연결을 확인해 주세요.');
                }
                try {
                    // force 없이 호출한다. 유효하면 즉시 반환되고(정상 경로에 부담 없음),
                    // 만료가 임박했을 때만 갱신을 시도하므로 문제 구간만 정확히 잡힌다.
                    await withTimeout(user.getIdToken(), 15000, '로그인 정보 갱신');
                } catch {
                    throw new Error('로그인 정보를 갱신하지 못했습니다. 네트워크를 확인하거나 다시 로그인해 주세요.');
                }

                // 준비 단계에서 걸러진 사진이 있으면 올리기 전에 알린다.
                // 이미 사용자에게 붉게 표시돼 있으므로, 여기서는 지우거나 다시 고르라고만 한다.
                const broken = pendingPhotos.find(p => p.error);
                if (broken) throw new Error(broken.error);

                const total = pendingPhotos.length;
                for (let i = 0; i < total; i++) {
                    const p = pendingPhotos[i];

                    const already = uploadedRef.current.get(p.file);
                    if (already) {
                        photos.push(already);
                        setUploadProgress({ done: i + 1, total, fraction: 1 });
                        continue;
                    }

                    setUploadProgress({ done: i, total, fraction: 0 });
                    // 고를 때 준비해 둔 것이 있으면 그것을 쓴다 (파일을 다시 읽지 않는다)
                    const uploaded = p.ready
                        ? await uploadPreparedPhoto(user.uid, p.ready, (fraction) =>
                            setUploadProgress({ done: i, total, fraction }))
                        : await uploadEntryPhoto(user.uid, p.file, (fraction) =>
                            setUploadProgress({ done: i, total, fraction }));
                    uploadedRef.current.set(p.file, uploaded);   // 재시도 시 다시 안 올리도록 기억
                    photos.push(uploaded);
                }
                setUploadProgress({ done: total, total, fraction: 1 });
            }

            await addEntry(user.uid, finalContent, tags, category, dateToUse, collectionName, isPinned, photos);

            pendingPhotos.forEach((p) => URL.revokeObjectURL(p.preview));
            uploadedRef.current.clear();
            setPendingPhotos([]);
            setContent('');
            setIsExpanded(false);
            setSelectedDate(null); // Reset to "Now"
            setShowAutocomplete(false);
            moods.forEach(recordEmotionUse);
            setMoods([]);
            setMoodOpen(false);
        } catch (error) {
            console.error("Failed to add entry:", error);
            // Firebase 오류 코드까지 보여준다. 코드가 있으면 원인(권한·용량·회선)을
            // 바로 좁힐 수 있는데, 예전에는 메시지만 나와 진단이 어려웠다.
            const code = (error as { code?: string })?.code;
            const detail = (error instanceof Error ? error.message : String(error))
                + (code ? ` [${code}]` : '');
            const doneCount = uploadedRef.current.size;
            // 성공분은 남겨 두므로, 다시 누르면 실패한 사진만 이어서 올라간다
            const resume = doneCount > 0 && doneCount < pendingPhotos.length
                ? ` (${pendingPhotos.length}장 중 ${doneCount}장 완료 — 다시 누르면 나머지만 이어서 올립니다)`
                : '';
            setUploadError(`업로드/저장 실패: ${detail}${resume}`);
        } finally {
            setUploading(false);
            setUploadProgress(null);
        }
    };

    const handleKeyDown = (e: React.KeyboardEvent) => {
        // 자동완성이 활성화된 경우
        if (showAutocomplete) {
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelectedAutocompleteIndex((prev) =>
                    prev < autocompleteEmotions.length - 1 ? prev + 1 : prev
                );
                return;
            }
            if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedAutocompleteIndex((prev) => (prev > 0 ? prev - 1 : 0));
                return;
            }
            if (e.key === 'Enter') {
                e.preventDefault();
                if (autocompleteEmotions[selectedAutocompleteIndex]) {
                    selectAutocompleteEmotion(autocompleteEmotions[selectedAutocompleteIndex].tag);
                }
                return;
            }
            if (e.key === 'Escape') {
                e.preventDefault();
                setShowAutocomplete(false);
                return;
            }
        }

        // Enter 키 처리
        if (e.key === 'Enter') {
            const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);

            if (!isMobile && !e.shiftKey) {
                // 데스크톱에서는 Enter로 전송 (Shift+Enter는 줄바꿈)
                e.preventDefault();
                handleSubmit();
            }
            // 모바일에서는 Enter가 줄바꿈 (기본 동작), 전송은 버튼으로만
        }
    };

    // 자동완성 선택된 항목 스크롤
    useEffect(() => {
        if (autocompleteRef.current && showAutocomplete) {
            const selectedElement = autocompleteRef.current.children[selectedAutocompleteIndex] as HTMLElement;
            if (selectedElement) {
                selectedElement.scrollIntoView({ block: 'nearest' });
            }
        }
    }, [selectedAutocompleteIndex, showAutocomplete]);

    useEffect(() => {
        if (textareaRef.current) {
            if (isExpanded) {
                textareaRef.current.style.height = '100%';
            } else {
                textareaRef.current.style.height = 'auto';
                textareaRef.current.style.height = `${textareaRef.current.scrollHeight}px`;
            }
        }
    }, [content, isExpanded]);

    // For display purposes, default to today if null
    // 렌더에서 format()에 들어가므로 유효한 날짜만 쓴다 (Invalid Date면 던져서 입력창이 깨진다)
    const displayDate = selectedDate && !isNaN(selectedDate.getTime()) ? selectedDate : new Date();
    const isDisplayDateToday = isSameDay(displayDate, new Date());

    // 적정 수면 시간 계산
    const idealSchedule = React.useMemo(() => {
        if (!entries || entries.length === 0) return null;
        const records = extractSleepRecords(entries);
        return getIdealSleepSchedule(records);
    }, [entries]);

    // 입력창 위 빠른 버튼 줄: 일상은 수면·기분 버튼과 적정 시각, 할일·책은 태그.
    // 예전에는 적정 시각 알약, 큰 원색 버튼 상자, 입력 막대가 세 겹으로 따로 떠서 산만했다.
    const showQuickRow = !isExpanded && pendingPhotos.length === 0
        && (activeCategory === 'action' || activeCategory === 'chore' || activeCategory === 'book');

    const renderQuickRow = (docked: boolean) => {
        const chip = docked ? chipDocked : chipFloating;
        if (activeCategory === 'action') {
            return (
                <>
                    <button
                        type="button"
                        onMouseDown={() => handleSleepButtonDown('sleep')}
                        onMouseUp={() => handleSleepButtonUp('sleep')}
                        onMouseLeave={handleSleepButtonLeave}
                        onTouchStart={(e) => { e.preventDefault(); handleSleepButtonDown('sleep'); }}
                        onTouchEnd={(e) => { e.preventDefault(); handleSleepButtonUp('sleep'); }}
                        className={chip}
                        title={`지금 잠자기 (길게 누르면 시각 고르기)${idealSchedule ? ` · 적정 취침 ${idealSchedule.bedtime}` : ''}`}
                    >
                        <Moon size={14} className="text-indigo-400" /> 잠자기
                        {/* 좁은 화면은 한 줄에 담으려고 적정 시각을 버튼 안에 둔다 */}
                        {!docked && idealSchedule && (
                            <span className="text-[10px] text-text-tertiary tabular-nums">{idealSchedule.bedtime}</span>
                        )}
                    </button>
                    <button
                        type="button"
                        onMouseDown={() => handleSleepButtonDown('wake')}
                        onMouseUp={() => handleSleepButtonUp('wake')}
                        onMouseLeave={handleSleepButtonLeave}
                        onTouchStart={(e) => { e.preventDefault(); handleSleepButtonDown('wake'); }}
                        onTouchEnd={(e) => { e.preventDefault(); handleSleepButtonUp('wake'); }}
                        className={chip}
                        title={`지금 기상 (길게 누르면 시각 고르기)${idealSchedule ? ` · 적정 기상 ${idealSchedule.waketime}` : ''}`}
                    >
                        <Sun size={14} className="text-amber-400" /> 기상
                        {!docked && idealSchedule && (
                            <span className="text-[10px] text-text-tertiary tabular-nums">{idealSchedule.waketime}</span>
                        )}
                    </button>
                    <button
                        type="button"
                        onClick={() => {
                            setShowNapModal(true);
                            setNapStartTime('');
                            setNapEndTime(format(new Date(), 'HH:mm'));
                        }}
                        className={chip}
                    >
                        <CloudMoon size={14} className="text-slate-400" /> 낮잠
                    </button>
                    {quickMood && (
                        <button
                            type="button"
                            onClick={openMoodRow}
                            className={`${chip} ${moodOpen || moods.length ? 'ring-1 ring-yellow-400/60' : ''}`}
                            title="기분 칩 펼치기: 여러 개 골라 메모와 함께 보내요"
                            aria-label="기분 고르기"
                            aria-expanded={moodOpen}
                        >
                            {/* 좁은 화면은 예전 떠 있던 버튼과 같은 노란 얼굴만 둔다 */}
                            <Smile size={14} className="text-yellow-400" />{docked && ' 기분'}
                            {moods.length > 0 && <span className="text-[10px] text-yellow-300 tabular-nums">{moods.length}</span>}
                        </button>
                    )}
                    {/* 넓은 화면: 적정 시각은 정보일 뿐이라 버튼과 구분되게 오른쪽 끝에 글자로만 둔다 */}
                    {docked && idealSchedule && (
                        <span
                            className="ml-auto inline-flex items-center gap-2 pr-1 text-[11px] text-text-tertiary tabular-nums whitespace-nowrap"
                            title="최근 수면 기록으로 정한 적정 취침·기상 시각"
                        >
                            <span>적정</span>
                            <span className="inline-flex items-center gap-1">
                                <Moon size={11} className="text-indigo-400" />
                                취침 <span className="text-text-secondary">{idealSchedule.bedtime}</span>
                            </span>
                            <span className="inline-flex items-center gap-1">
                                <Sun size={11} className="text-amber-400" />
                                기상 <span className="text-text-secondary">{idealSchedule.waketime}</span>
                            </span>
                        </span>
                    )}
                </>
            );
        }
        if (activeCategory === 'book') {
            return (
                <button type="button" onClick={() => insertBookTag('#읽을책')} className={chip}>
                    <span className="text-amber-500">#</span>읽을책
                </button>
            );
        }
        if (activeCategory === 'chore') {
            return ['#q1', '#q2', '#q3', '#q4'].map(tag => (
                <button key={tag} type="button" onClick={() => insertBookTag(tag)} className={chip}>
                    <span className="text-orange-400">#</span>{tag.slice(1)}
                </button>
            ));
        }
        return null;
    };

    return (
        <>
            {/* 빠른 버튼 줄 (좁은 화면): 아래쪽 탭 위에 작은 버튼 한 줄로만 띄운다.
                넓은 화면에서는 입력 카드 안으로 들어간다 (아래 renderQuickRow(true)) */}
            {showQuickRow && (
                <div className="lg:hidden fixed bottom-[136px] left-0 right-0 flex justify-center z-[60] pointer-events-none">
                    <div className="app-container px-4 flex items-center gap-1.5 flex-wrap">
                        {renderQuickRow(false)}
                    </div>
                </div>
            )}

            {/* 자동완성 드롭다운 - Fixed positioning above everything */}
            {showAutocomplete && (
                <div className="fixed bottom-[120px] lg:bottom-[140px] left-0 lg:left-[var(--rail-w)] right-0 flex justify-center z-[100] pointer-events-none">
                    <div className="app-container px-4 pointer-events-auto">
                        <div
                            ref={autocompleteRef}
                            className="bg-bg-tertiary border border-bg-primary rounded-lg shadow-2xl max-h-64 overflow-y-auto"
                        >
                            {autocompleteEmotions.map((emotion, index) => (
                                <button
                                    key={emotion.tag}
                                    onClick={() => selectAutocompleteEmotion(emotion.tag)}
                                    className={`w-full text-left p-3 transition-colors border-b border-bg-primary last:border-b-0 ${index === selectedAutocompleteIndex
                                        ? 'bg-accent text-white'
                                        : 'hover:bg-bg-secondary'
                                        }`}
                                >
                                    <div className={`font-medium text-sm ${index === selectedAutocompleteIndex ? 'text-white' : 'text-accent'}`}>
                                        {emotion.tag}
                                    </div>
                                    <div className={`text-xs mt-1 ${index === selectedAutocompleteIndex ? 'text-white/80' : 'text-text-secondary'}`}>
                                        {emotion.meaning}
                                    </div>
                                </button>
                            ))}
                        </div>
                    </div>
                </div>
            )}

            {/* 사진 미리보기/에러가 탭바·플로팅바에 가려지지 않도록 입력창을 그 위로 올린다 */}
            {/* 좁은 화면: 화면 아래에 붙은 막대 / 넓은 화면: 본문 가운데 떠 있는 둥근 카드 하나 */}
            <div className={`fixed bottom-0 left-0 lg:left-[var(--rail-w)] right-0 bg-bg-secondary border-t border-bg-tertiary p-3 lg:bg-transparent lg:border-t-0 lg:px-6 lg:pt-0 lg:pb-5 lg:pointer-events-none transition-all duration-300 ${isExpanded ? 'h-1/2 z-50' : 'h-auto z-[70]'}`}>
                <div className="app-container flex flex-col h-full gap-2 relative lg:pointer-events-auto lg:bg-bg-secondary lg:border lg:border-white/[0.06] lg:rounded-2xl lg:p-2.5 lg:shadow-[0_12px_40px_-8px_rgba(0,0,0,0.6)]">
                    {/* 넓은 화면에서는 빠른 버튼 줄이 카드 안 맨 위에 붙는다 */}
                    {showQuickRow && (
                        <div className="hidden lg:flex items-center gap-1.5 flex-wrap px-0.5">
                            {renderQuickRow(true)}
                        </div>
                    )}
                    {/* 확장 모드에서 현장 관찰 템플릿 (6개 항목이라 확장 입력창이 필요하다) */}
                    {activeCategory === 'action' && isExpanded && (
                        <div className="flex gap-1.5 flex-wrap">
                            <button
                                type="button"
                                onClick={insertFieldNoteTemplate}
                                className={chipDocked}
                                title="정신건강 현장에서 발견한 문제를 같은 틀로 기록"
                            >
                                <Microscope size={14} className="text-teal-400" /> 현장관찰
                            </button>
                        </div>
                    )}

                    {/* 확장 모드에서는 태그 버튼을 입력창 안 맨 위에 둔다 */}
                    {(activeCategory === 'book' || activeCategory === 'chore') && isExpanded && (
                        <div className="flex gap-1.5 flex-wrap">
                            {renderQuickRow(true)}
                        </div>
                    )}

                    {!isDisplayDateToday && (
                        <div className="text-xs text-accent text-center">
                            📅 {format(displayDate, 'yyyy년 M월 d일')} 기록
                        </div>
                    )}

                    {/* 첨부 사진 미리보기 */}
                    {pendingPhotos.length > 0 && (
                        <div className="flex gap-2 flex-wrap">
                            {pendingPhotos.map((p, i) => (
                                <div
                                    key={i}
                                    className={`relative w-16 h-16 rounded-lg overflow-hidden border shrink-0 ${p.error ? 'border-red-500' : 'border-bg-tertiary'}`}
                                    title={p.error}
                                >
                                    <img src={p.preview} alt="" className={`w-full h-full object-cover ${p.ready ? '' : 'opacity-50'}`} />
                                    {/* 준비 중·실패를 그 자리에서 보여 준다. 저장을 누른 뒤에 알면 늦다 */}
                                    {!p.ready && !p.error && (
                                        <div className="absolute inset-0 flex items-center justify-center bg-black/30">
                                            <Loader2 size={16} className="animate-spin text-white" />
                                        </div>
                                    )}
                                    {p.error && (
                                        <div className="absolute inset-0 flex items-center justify-center bg-black/60">
                                            <span className="text-[9px] text-red-300 font-medium">실패</span>
                                        </div>
                                    )}
                                    <button
                                        type="button"
                                        onClick={() => removePendingPhoto(i)}
                                        className="absolute top-0.5 right-0.5 bg-black/60 text-white rounded-full p-0.5 hover:bg-black/80"
                                        aria-label="사진 제거"
                                    >
                                        <X size={12} />
                                    </button>
                                </div>
                            ))}
                        </div>
                    )}
                    {/* 실패한 사진의 이유는 목록 아래에 펼쳐 둔다 (작은 칸에는 안 들어간다) */}
                    {pendingPhotos.some(p => p.error) && (
                        <div className="text-[11px] text-red-400 leading-relaxed">
                            {pendingPhotos.find(p => p.error)?.error}
                        </div>
                    )}
                    {/* 업로드 진행 상황 — 멈춘 것처럼 보이지 않게 장수와 진척을 보여준다 */}
                    {uploadProgress && (
                        <div className="flex items-center gap-2">
                            <div className="flex-1 h-1 bg-bg-tertiary rounded-full overflow-hidden">
                                <div
                                    className="h-full bg-accent rounded-full transition-all duration-200"
                                    style={{
                                        width: `${Math.round(((uploadProgress.done + uploadProgress.fraction) / uploadProgress.total) * 100)}%`,
                                    }}
                                />
                            </div>
                            <span className="text-[10px] text-text-tertiary tabular-nums shrink-0">
                                {Math.min(uploadProgress.done + 1, uploadProgress.total)}/{uploadProgress.total}장
                            </span>
                        </div>
                    )}
                    {uploadError && <div className="text-xs text-red-300 bg-red-500/10 border border-red-500/20 rounded-lg px-2.5 py-1.5 break-words">{uploadError}</div>}

                    {/* 기분 칩 줄: 누른 감정은 보낼 때 메모 끝에 태그로 붙는다 */}
                    {quickMood && moodOpen && (
                        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="기분 고르기">
                            {moodChoices(quickMoodTags, moods).map(tag => {
                                const on = moods.includes(tag);
                                return (
                                    <button
                                        key={tag}
                                        type="button"
                                        onClick={() => toggleMood(tag)}
                                        aria-pressed={on}
                                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs border transition-colors ${on
                                            ? 'bg-yellow-400/20 border-yellow-400/70 text-text-primary'
                                            : 'bg-bg-tertiary/60 border-transparent text-text-secondary hover:text-text-primary'}`}
                                    >
                                        <span aria-hidden="true">{findEmotion(tag)?.emoji ?? '🏷️'}</span>
                                        <span>{emotionName(tag)}</span>
                                    </button>
                                );
                            })}
                            <button
                                type="button"
                                onClick={() => setMoodPickerOpen(true)}
                                className="px-2.5 py-1 rounded-full text-xs text-text-secondary border border-dashed border-text-secondary/40 hover:text-text-primary"
                            >
                                더 보기
                            </button>
                        </div>
                    )}

                    <div
                        className={`flex gap-2 flex-1 ${isExpanded ? 'items-stretch' : 'items-end'}`}
                        onDrop={handleDrop}
                        onDragOver={(e) => e.preventDefault()}
                    >
                        <div className={`flex-1 relative ${isExpanded ? 'flex flex-col' : ''}`}>
                            <textarea
                                ref={textareaRef}
                                value={content}
                                onChange={(e) => handleContentChange(e.target.value)}
                                onKeyDown={handleKeyDown}
                                onPaste={handlePaste}
                                onSelect={() => {
                                    const cursorPos = textareaRef.current?.selectionStart || 0;
                                    updateAutocomplete(content, cursorPos);
                                }}
                                placeholder={activeCategory === 'book' ? '책 내용을 기록하세요... (#읽을책)' : quickMood && moodOpen ? '무슨 일이 있었나요? (비워 둬도 돼요)' : '#감정/ 입력하면 자동완성'}
                                className={`w-full bg-bg-tertiary text-text-primary rounded-lg p-3 resize-none focus:outline-none focus:ring-1 focus:ring-accent min-h-[44px] overflow-y-auto ${isExpanded ? 'h-full max-h-full' : 'max-h-24'}`}
                                rows={1}
                            />
                        </div>
                        {/* 일상 탭은 위 줄의 '기분' 버튼이 같은 일을 하므로 겹치지 않게 뺀다 (#감정/ 자동완성은 그대로) */}
                        {!(activeCategory === 'action' && quickMood) && (
                            <button
                                onClick={() => setShowEmotionModal(true)}
                                className="p-2 text-yellow-500 hover:text-yellow-400 transition-colors"
                                title="감정 태그 선택"
                            >
                                <Smile size={20} />
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={() => fileInputRef.current?.click()}
                            className="p-2 text-text-secondary hover:text-accent transition-colors"
                            title="사진 첨부"
                        >
                            <ImagePlus size={20} />
                        </button>
                        <input
                            ref={fileInputRef}
                            type="file"
                            accept="image/*"
                            multiple
                            className="hidden"
                            onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }}
                        />
                        <button
                            onClick={() => setShowDatePicker(true)}
                            className={`p-2 transition-colors ${isDisplayDateToday ? 'text-text-secondary hover:text-text-primary' : 'text-accent'}`}
                            title="날짜 선택"
                        >
                            <Calendar size={20} />
                        </button>
                        <button
                            onClick={() => setIsExpanded(!isExpanded)}
                            className="p-2 text-text-secondary hover:text-text-primary transition-colors"
                        >
                            {isExpanded ? <Minimize2 size={20} /> : <Maximize2 size={20} />}
                        </button>
                        <button
                            onClick={handleSubmit}
                            /* 준비가 끝나기 전에 보내면 파일을 다시 읽어야 해서,
                               그 사이 접근 권한이 풀린 경우 또 실패한다 */
                            disabled={
                                (!content.trim() && pendingPhotos.length === 0 && moods.length === 0)
                                || uploading
                                || pendingPhotos.some(p => !p.ready && !p.error)
                            }
                            className={`p-2 text-white rounded-full hover:bg-opacity-90 disabled:opacity-50 disabled:cursor-not-allowed transition-all ${activeCategory === 'thought' ? 'bg-purple-500' :
                                activeCategory === 'chore' ? 'bg-orange-500' :
                                    activeCategory === 'book' ? 'bg-amber-700' :
                                        'bg-blue-500'
                                }`}
                        >
                            {uploading ? <Loader2 size={20} className="animate-spin" /> : <Send size={20} />}
                        </button>
                    </div>
                </div>
            </div>

            {showDatePicker && (
                <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" onClick={() => setShowDatePicker(false)}>
                    <div className="bg-bg-secondary rounded-2xl p-6 max-w-xs w-full" onClick={(e) => e.stopPropagation()}>
                        <h3 className="text-lg font-bold mb-4 text-center">날짜 선택</h3>
                        <DateField
                            value={format(displayDate, 'yyyy-MM-dd')}
                            onChange={(value) => {
                                // 정오(12:00)로 설정: getLogicalDate가 5AM 이전을 전날로 처리하는 문제 방지
                                // 값이 비면 Invalid Date가 되고, 그대로 두면 렌더의 format()이 던져
                                // 입력창이 깨지고 저장 시 Timestamp 변환도 실패한다.
                                // 부분 입력('2026-05')은 Invalid이 아니라 5월 1일로 조용히 해석되므로
                                // 형식까지 확인한다.
                                if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
                                const picked = new Date(`${value}T12:00:00`);
                                if (isNaN(picked.getTime())) return;
                                setSelectedDate(picked);
                                setShowDatePicker(false);
                            }}
                            className="w-full bg-bg-tertiary text-text-primary rounded-lg p-3 focus:outline-none focus:ring-1 focus:ring-accent cursor-pointer"
                        />
                        <div className="flex gap-2 mt-4">
                            <button
                                onClick={() => {
                                    setSelectedDate(null); // Set to "Now"
                                    setShowDatePicker(false);
                                }}
                                className="flex-1 py-2 px-4 bg-accent text-white rounded-lg hover:bg-opacity-90"
                            >
                                오늘
                            </button>
                            <button
                                onClick={() => setShowDatePicker(false)}
                                className="flex-1 py-2 px-4 bg-bg-tertiary text-text-primary rounded-lg hover:bg-bg-primary"
                            >
                                취소
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* 기분 칩 '더 보기': 고른 감정은 칩 줄에 더한다 */}
            {quickMood && (
                <EmotionPickerModal
                    isOpen={moodPickerOpen}
                    onClose={() => setMoodPickerOpen(false)}
                    onSelect={(tag) => {
                        setMoods(prev => (prev.includes(tag) ? prev : [...prev, tag]));
                        setMoodPickerOpen(false);
                    }}
                    title="기분 더 고르기"
                />
            )}

            {/* 감정 선택 모달 */}
            <EmotionPickerModal
                isOpen={showEmotionModal}
                onClose={() => setShowEmotionModal(false)}
                onSelect={(tag) => {
                    const cursorPos = textareaRef.current?.selectionStart || content.length;
                    const before = content.substring(0, cursorPos);
                    const after = content.substring(cursorPos);
                    const newContent = before + (before.endsWith(' ') || before.length === 0 ? '' : ' ') + tag + ' ' + after;
                    setContent(newContent);

                    // 커서를 태그 뒤로 이동
                    setTimeout(() => {
                        if (textareaRef.current) {
                            const newCursorPos = cursorPos + (before.endsWith(' ') || before.length === 0 ? 0 : 1) + tag.length + 1;
                            textareaRef.current.setSelectionRange(newCursorPos, newCursorPos);
                            textareaRef.current.focus();
                        }
                    }, 0);
                }}
            />

            {/* 수면 시간 선택 모달 */}
            {showSleepTimeModal && (
                <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" onClick={() => setShowSleepTimeModal(false)}>
                    <div className="bg-bg-secondary rounded-2xl p-6 max-w-xs w-full" onClick={(e) => e.stopPropagation()}>
                        <h3 className="text-lg font-bold mb-4 text-center">
                            {sleepModalType === 'sleep' ? '🌙 취침 시간' : '⛅ 기상 시간'}
                        </h3>
                        <p className="text-xs text-text-secondary text-center mb-4">
                            날짜와 시간을 선택하세요
                        </p>
                        <div className="mb-3">
                            <label className="block text-xs text-text-secondary mb-1">날짜</label>
                            <DateField
                                value={format(sleepDate, 'yyyy-MM-dd')}
                                onChange={(value) => {
                                    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
                                    const picked = new Date(`${value}T00:00:00`);
                                    if (isNaN(picked.getTime())) return;
                                    setSleepDate(picked);
                                }}
                                className="w-full bg-bg-tertiary text-text-primary rounded-lg p-3 text-center focus:outline-none focus:ring-1 focus:ring-accent cursor-pointer"
                            />
                        </div>
                        <div className="mb-4">
                            <label className="block text-xs text-text-secondary mb-1">시간</label>
                            <input
                                type="time"
                                value={sleepTime}
                                onChange={(e) => setSleepTime(e.target.value)}
                                className="w-full bg-bg-tertiary text-text-primary rounded-lg p-3 text-center text-xl focus:outline-none focus:ring-1 focus:ring-accent"
                            />
                        </div>
                        <div className="flex gap-2">
                            <button
                                onClick={handleSleepTimeSubmit}
                                className={`flex-1 py-2 px-4 text-white rounded-lg hover:bg-opacity-90 ${sleepModalType === 'sleep' ? 'bg-indigo-600' : 'bg-amber-500'}`}
                            >
                                확인
                            </button>
                            <button
                                onClick={() => setShowSleepTimeModal(false)}
                                className="flex-1 py-2 px-4 bg-bg-tertiary text-text-primary rounded-lg hover:bg-bg-primary"
                            >
                                취소
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* 낮잠 시간 입력 모달 */}
            {showNapModal && (
                <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" onClick={() => setShowNapModal(false)}>
                    <div className="bg-bg-secondary rounded-2xl p-6 max-w-xs w-full" onClick={(e) => e.stopPropagation()}>
                        <h3 className="text-lg font-bold mb-4 text-center">💤 낮잠 기록</h3>
                        <form onSubmit={(e) => { e.preventDefault(); handleNapRecord(); }}>
                            <div className="mb-3">
                                <label className="block text-xs text-text-secondary mb-1">시작 시간</label>
                                <input
                                    type="time"
                                    value={napStartTime}
                                    onChange={(e) => setNapStartTime(e.target.value)}
                                    className="w-full bg-bg-tertiary text-text-primary rounded-lg p-3 text-center text-xl focus:outline-none focus:ring-1 focus:ring-accent"
                                />
                            </div>
                            <div className="mb-3">
                                <label className="block text-xs text-text-secondary mb-1">종료 시간</label>
                                <input
                                    type="time"
                                    value={napEndTime}
                                    onChange={(e) => setNapEndTime(e.target.value)}
                                    className="w-full bg-bg-tertiary text-text-primary rounded-lg p-3 text-center text-xl focus:outline-none focus:ring-1 focus:ring-accent"
                                />
                            </div>
                            {napStartTime && napEndTime && (() => {
                                const [sh, sm] = napStartTime.split(':').map(Number);
                                const [eh, em] = napEndTime.split(':').map(Number);
                                const d = (eh * 60 + em) - (sh * 60 + sm);
                                return d > 0 ? (
                                    <p className="text-center text-sm text-accent mb-3">{Math.floor(d / 60) > 0 ? `${Math.floor(d / 60)}시간 ` : ''}{d % 60 > 0 ? `${d % 60}분` : ''}</p>
                                ) : null;
                            })()}
                            <div className="flex gap-2">
                                <button
                                    type="submit"
                                    className="flex-1 py-2 px-4 bg-slate-600 text-white rounded-lg hover:bg-slate-500"
                                >
                                    확인
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setShowNapModal(false)}
                                    className="flex-1 py-2 px-4 bg-bg-tertiary text-text-primary rounded-lg hover:bg-bg-primary"
                                >
                                    취소
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}
        </>
    );
};

export default InputBar;
