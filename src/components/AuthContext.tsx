import React, { createContext, useContext, useEffect, useState } from 'react';
import { type User, onAuthStateChanged, signInWithPopup, signOut as firebaseSignOut } from 'firebase/auth';
import { clearIndexedDbPersistence, terminate } from 'firebase/firestore';
import { auth, db, googleProvider } from '../services/firebase';
import { startTodoSync, todoSync } from '../services/liveTodo';
import { unlinkBookRunning } from '../services/bookRunning';

interface AuthContextType {
    user: User | null;
    loading: boolean;
    signInWithGoogle: () => Promise<void>;
    signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const [user, setUser] = useState<User | null>(null);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        const unsubscribe = onAuthStateChanged(auth, (user) => {
            setUser(user);
            setLoading(false);
        });

        return () => unsubscribe();
    }, []);

    useEffect(() => (user ? startTodoSync(user.uid) : undefined), [user]);

    const signInWithGoogle = async () => {
        try {
            await signInWithPopup(auth, googleProvider);
        } catch (error) {
            console.error("Error signing in with Google", error);
        }
    };

    /**
     * 로그아웃하면 이 기기에 남은 기록도 지운다.
     * Firestore는 일기·회고·옛 일간노트까지 IndexedDB에 캐시해 두어서, 로그아웃만 하면
     * 기기를 함께 쓰는 사람이 브라우저 저장소에서 읽을 수 있다. 쓰던 글 임시 저장과
     * Gemini 키(localStorage)도 같이 지운다.
     */
    const signOut = async () => {
        // 아직 서버에 못 보낸 투두가 있으면 먼저 보낸다 (아래에서 기기 저장소를 비우므로)
        const mine = user ? `${user.uid}|` : '';
        if (user && todoSync.pendingKeys(mine).length > 0) {
            await Promise.race([todoSync.flushAll(mine), new Promise(r => setTimeout(r, 5000))]);
            if (todoSync.pendingKeys(mine).length > 0
                && !window.confirm('아직 서버에 저장하지 못한 투두가 있어요. 지금 로그아웃하면 사라져요. 그래도 로그아웃할까요?')) return;
        }
        try {
            await firebaseSignOut(auth);
        } catch (error) {
            console.error("Error signing out", error);
            return;
        }
        // 북러닝 로그인도 이 기기에 남기지 않는다
        try { await unlinkBookRunning(); } catch (error) { console.error("북러닝 연결을 끊지 못했습니다", error); }
        try {
            await terminate(db);
            await clearIndexedDbPersistence(db);
        } catch (error) {
            console.error("기기에 남은 캐시를 지우지 못했습니다", error);
        }
        try {
            localStorage.clear();
            sessionStorage.clear();
        } catch { /* 저장소를 못 쓰는 환경 */ }
        // 끊은 Firestore로는 다시 쓸 수 없으니 새로 시작한다
        window.location.reload();
    };

    return (
        <AuthContext.Provider value={{ user, loading, signInWithGoogle, signOut }}>
            {children}
        </AuthContext.Provider>
    );
};

export const useAuth = () => {
    const context = useContext(AuthContext);
    if (!context) {
        throw new Error('useAuth must be used within an AuthProvider');
    }
    return context;
};