import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

if (typeof window !== 'undefined') {
  if ('serviceWorker' in navigator) {
    registerSW({ immediate: true });
  }

  // Strictly block iOS/Safari pinch-zoom gestures and double-tap zoom
  const preventGesture = (e: Event) => {
    e.preventDefault();
  };
  document.addEventListener('gesturestart', preventGesture, { passive: false });
  document.addEventListener('gesturechange', preventGesture, { passive: false });
  document.addEventListener('gestureend', preventGesture, { passive: false });

  document.addEventListener(
    'touchmove',
    (e) => {
      if (e.touches.length > 1) {
        e.preventDefault();
      }
    },
    { passive: false }
  );

  // Request browser persistent storage (prevents eviction on low disk)
  if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.persisted === 'function') {
    navigator.storage.persisted().then((persisted) => {
      if (!persisted && typeof navigator.storage.persist === 'function') {
        void navigator.storage.persist().catch(() => {});
      }
    }).catch(() => {});
  }

  // Request native Android bridge persistent storage
  try {
    window.P2PNative?.requestPersistentStorage?.();
  } catch {
    // Non-native environment
  }
}

createRoot(document.getElementById('root')!).render(<App />);

