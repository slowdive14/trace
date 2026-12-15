import React, { createContext, useContext, useEffect, useState } from 'react';
import { type User, onAuthStateChanged, signInWithPopup, signOut as firebaseSignOut } from 'firebase/auth';
import { clearIndexedDbPersistence, terminate } from 'firebase/firestore';
import { auth, db, googleProvider } from '../services/firebase';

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
        try {
            await firebaseSignOut(auth);
        } catch (error) {
            console.error("Error signing out", error);
            return;
        }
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