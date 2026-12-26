import { initializeApp, getApps, getApp } from "firebase/app";
import { connectAuthEmulator, getAuth } from "firebase/auth";
import { connectFirestoreEmulator, getFirestore } from "firebase/firestore";

const firebaseConfig = {
  apiKey: "AIzaSyChrb3B2LWWqXz6KTdDtTVVURzf0SgcIpY",
  authDomain: "financialbudgetplanner.firebaseapp.com",
  projectId: "financialbudgetplanner",
  storageBucket: "financialbudgetplanner.firebasestorage.app",
  messagingSenderId: "312383225948",
  appId: "1:312383225948:web:3a4687266ffb18f372a699",
};

export const usingFirebaseEmulators = process.env.NODE_ENV === "development" &&
  process.env.NEXT_PUBLIC_FIREBASE_EMULATORS === "true";
const existingApp = getApps().length > 0;
const app = existingApp ? getApp() : initializeApp(
  usingFirebaseEmulators ? { apiKey: "demo", projectId: "demo-budgetplanner", appId: "demo" } : firebaseConfig,
);
if (usingFirebaseEmulators && app.options.projectId !== "demo-budgetplanner") {
  throw new Error("Firebase emulator mode requires the demo-budgetplanner project.");
}

export const auth = getAuth(app);
export const db = getFirestore(app);

if (usingFirebaseEmulators && !existingApp) {
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  connectFirestoreEmulator(db, "127.0.0.1", 8089);
}
