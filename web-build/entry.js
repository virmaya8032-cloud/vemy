// The Firebase browser SDK pieces Tiotik uses (Auth + Firestore), bundled into public/vendor/firebase.js.
export { initializeApp } from 'firebase/app';
export {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword, signInWithPopup,
  GoogleAuthProvider, FacebookAuthProvider, sendPasswordResetEmail, sendEmailVerification, signOut,
} from 'firebase/auth';
export {
  getFirestore, doc, collection, collectionGroup, query, where, orderBy, limit, limitToLast, startAfter,
  getDoc, getDocs, setDoc, updateDoc, deleteDoc, writeBatch, increment, serverTimestamp, deleteField, arrayUnion,
  Timestamp, getCountFromServer, onSnapshot,
} from 'firebase/firestore';
