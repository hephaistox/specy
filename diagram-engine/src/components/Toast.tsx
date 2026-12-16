import { useEffect } from 'react';

type Props = {
  message: string | null;
  onDismiss: () => void;
  durationMs?: number;
};

export default function Toast({ message, onDismiss, durationMs = 3000 }: Props) {
  useEffect(() => {
    if (!message) return;
    const id = setTimeout(onDismiss, durationMs);
    return () => clearTimeout(id);
  }, [message, durationMs, onDismiss]);

  if (!message) return null;
  return (
    <div className="er-toast" role="status" aria-live="polite">
      {message}
    </div>
  );
}
