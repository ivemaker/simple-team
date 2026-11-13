import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export const GlobalToast: React.FC = () => {
  const [message, setMessage] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const handleToast = (e: Event) => {
      const detail = (e as CustomEvent<string>).detail;
      if (!detail || typeof detail !== 'string') return;
      if (timerRef.current) clearTimeout(timerRef.current);
      setMessage(detail);
      timerRef.current = setTimeout(() => {
        setMessage(null);
      }, 3000);
    };

    window.addEventListener('simpleteam:toast', handleToast);
    return () => {
      window.removeEventListener('simpleteam:toast', handleToast);
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  if (!message || typeof document === 'undefined') return null;

  return createPortal(
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-16 left-1/2 -translate-x-1/2 z-[10050] px-4 py-2 bg-neutral-900/95 text-white text-xs font-medium rounded-full shadow-lg backdrop-blur-sm pointer-events-none"
    >
      {message}
    </div>,
    document.body
  );
};
