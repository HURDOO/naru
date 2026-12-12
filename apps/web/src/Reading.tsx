import { useId, useState, type ReactNode } from "react";
import { ChatMarkdown } from "./agent-ui";
import { readingPreview } from "./reading-model";

/** A real button keeps focus in place when the panel opens. Mount long Markdown only on demand. */
export function ReadMore({
  label,
  children,
  before,
}: {
  readonly label: string;
  readonly children: ReactNode;
  readonly before?: ReactNode;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="d-reading">
      <div className="d-reading-head">
        {before}
        <button
          type="button"
          className="d-link"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          onClick={() => setOpen(!open)}
        >
          {open ? "접기" : label}
        </button>
      </div>
      {open && (
        <div id={id} className="d-reading-body">
          {children}
        </div>
      )}
    </div>
  );
}

/** Long non-chat descriptions can be read without navigating to a different screen. */
export function ShortText({
  text,
  limit,
  label = "전체 보기",
  markdown = false,
  linkClass = "d-link",
}: {
  readonly text: string;
  readonly limit?: number;
  readonly label?: string;
  readonly markdown?: boolean;
  readonly linkClass?: string;
}): React.JSX.Element {
  const preview = readingPreview(text, limit);
  const [open, setOpen] = useState(false);
  const id = useId();
  const full = open || !preview.more;
  return (
    <div className="d-excerpt">
      <div id={id}>
        {full && markdown ? <ChatMarkdown text={text} /> : full ? text : preview.lead}
      </div>
      {preview.more && (
        <button
          type="button"
          className={linkClass}
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
        >
          {open ? "접기" : label}
        </button>
      )}
    </div>
  );
}
