/** A suggested value under a field: said, and used only when the person says so. */
export function StatementSuggestion({ text, onUse }: { text: string; onUse: () => void }) {
  return (
    <p className="mt-1.5 flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
      <span>{text}</span>
      <button type="button" onClick={onUse} className="font-medium text-primary underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none">
        Use it
      </button>
    </p>
  );
}
