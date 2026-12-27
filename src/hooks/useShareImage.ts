import { useEffect, useRef, useState, type DependencyList, type RefObject } from 'react';
import { toPng } from 'html-to-image';

/**
 * 화면의 한 영역을 이미지로 만들어 공유(휴대폰)하거나 복사(PC)한다.
 * deps가 바뀌면 이미지를 미리 다시 만들어 둔다.
 */
export const useShareImage = (stageRef: RefObject<HTMLDivElement | null>, fileName: string, deps: DependencyList) => {
    const [saving, setSaving] = useState(false);
    // 휴대폰(터치)은 공유 시트로 카카오톡 등에 바로 보내고, PC는 이미지를 클립보드에 복사해 대화방에 붙여 넣는다
    const isTouch = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
    const [notice, setNotice] = useState<string | null>(null);
    const flash = (msg: string) => {
        setNotice(msg);
        setTimeout(() => setNotice(null), 4000);
    };

    // 이미지를 미리 만들어 둔다. 공유는 누른 직후에 불러야 해서(특히 아이폰), 누른 뒤에 1초씩 만들면 막힌다
    const pngRef = useRef<{ url: string; blob: Blob } | null>(null);
    const renderPng = async (): Promise<{ url: string; blob: Blob } | null> => {
        if (!stageRef.current) return null;
        await document.fonts.ready;
        const url = await toPng(stageRef.current, { pixelRatio: 3, cacheBust: true });
        const blob = await (await fetch(url)).blob();
        pngRef.current = { url, blob };
        return pngRef.current;
    };
    useEffect(() => {
        pngRef.current = null;
        const t = setTimeout(() => { renderPng().catch(() => { /* 누를 때 다시 만든다 */ }); }, 900);
        return () => clearTimeout(t);
        // 무엇이 바뀌면 다시 만들지는 부르는 쪽이 정한다
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, deps);

    const download = (url: string) => {
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        a.click();
    };

    const shareImage = async () => {
        try {
            if (isTouch && navigator.canShare) {
                const png = pngRef.current ?? await renderPng();
                if (!png) return;
                const file = new File([png.blob], fileName, { type: 'image/png' });
                if (navigator.canShare({ files: [file] })) {
                    await navigator.share({ files: [file] }).catch(() => { /* 취소 */ });
                    return;
                }
            }
            // PC: 클립보드에 이미지로 복사 (만드는 동안에도 누른 동작으로 인정되게 약속을 그대로 넘긴다)
            if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
                const blob = pngRef.current?.blob ?? renderPng().then(p => {
                    if (!p) throw new Error('no image');
                    return p.blob;
                });
                try {
                    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
                    flash('이미지를 복사했어요. 카카오톡 대화방에서 붙여 넣기(Ctrl+V) 하세요.');
                    return;
                } catch (e) {
                    // 브라우저가 복사를 막으면 내려받기로 넘어간다
                    console.warn('이미지 복사가 막혔습니다:', e);
                }
            }
            const png = pngRef.current ?? await renderPng();
            if (png) {
                download(png.url);
                flash('이 브라우저는 바로 공유할 수 없어 이미지로 내려받았어요. 카카오톡에서 파일로 보내 주세요.');
            }
        } catch (e) {
            console.error('이미지를 공유하지 못했습니다:', e);
            flash('공유하지 못했어요. 이미지로 저장한 뒤 보내 주세요.');
        }
    };

    const saveImage = async () => {
        setSaving(true);
        try {
            const png = pngRef.current ?? await renderPng();
            if (!png) return;
            const file = new File([png.blob], fileName, { type: 'image/png' });
            // 휴대폰은 공유 시트에서 '이미지 저장'으로 사진첩에 넣는다
            if (isTouch && navigator.canShare?.({ files: [file] })) {
                await navigator.share({ files: [file] }).catch(() => { /* 취소 */ });
            } else {
                download(png.url);
            }
        } catch (e) {
            console.error('이미지를 만들지 못했습니다:', e);
        } finally {
            setSaving(false);
        }
    };

    return { isTouch, saving, notice, shareImage, saveImage };
};
