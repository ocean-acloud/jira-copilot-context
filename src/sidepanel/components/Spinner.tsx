interface SpinnerProps {
  className?: string;
}

export function Spinner({ className = 'h-4 w-4' }: SpinnerProps) {
  return (
    <span
      aria-hidden="true"
      className={`inline-block shrink-0 rounded-full border-2 border-current/25 border-t-current animate-spin ${className}`}
    />
  );
}
