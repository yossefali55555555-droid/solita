export function TagChip({ tag, onRemove, disabled }) {
  return (
    <span className="tag" style={{ '--tag': tag.color }} title={tag.archivedAt ? 'علامة في الأرشيف' : undefined}>
      {tag.name}
      {onRemove && (
        <button type="button" className="tag__x" aria-label={`إزالة علامة ${tag.name}`} disabled={disabled} onClick={() => onRemove(tag)}>
          ×
        </button>
      )}
    </span>
  );
}
