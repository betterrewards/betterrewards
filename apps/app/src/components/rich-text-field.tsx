import { Bold, Heading2, Link2, List } from "lucide-react";
import { type ReactNode, useRef } from "react";
import { flushSync } from "react-dom";
import { useTranslations } from "use-intl";
import { Button } from "~/components/ui/button";
import { Textarea } from "~/components/ui/textarea";

type Edit = { from: number; to: number; text: string; select: [number, number] };

/** Puts `before` in front of every selected line, or takes it off when all of them have it. */
function prefixLines(value: string, start: number, end: number, before: string): Edit {
  const from = value.lastIndexOf("\n", start - 1) + 1;
  const newline = value.indexOf("\n", end);
  const to = newline === -1 ? value.length : newline;
  const lines = value.slice(from, to).split("\n");
  const has = lines.every((line) => line.startsWith(before));
  const text = lines.map((line) => (has ? line.slice(before.length) : before + line)).join("\n");
  return { from, to, text, select: [from + text.length, from + text.length] };
}

/** Wraps the selection, or a stand-in word that ends up selected, ready to be typed over. */
function wrap(
  value: string,
  start: number,
  end: number,
  [open, close]: [string, string],
  standIn: string,
): Edit {
  const inner = value.slice(start, end) || standIn;
  const at = start + open.length;
  return { from: start, to: end, text: open + inner + close, select: [at, at + inner.length] };
}

/** A text box for lib/rich-text's markup, with buttons for those who do not know it. */
export function RichTextField(props: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  maxLength: number;
  rows?: number;
  placeholder?: string;
  disabled?: boolean;
}) {
  const t = useTranslations("productPage.markup");
  const box = useRef<HTMLTextAreaElement>(null);

  const apply = (edit: (value: string, start: number, end: number) => Edit) => {
    const area = box.current;
    if (!area) return;
    const { from, to, text, select } = edit(area.value, area.selectionStart, area.selectionEnd);
    const next = area.value.slice(0, from) + text + area.value.slice(to);
    if (next.length > props.maxLength) return;
    // Writing the new value moves the caret to the end, so it is written before the caret is set.
    flushSync(() => props.onChange(next));
    area.focus();
    area.setSelectionRange(...select);
  };

  const tools: { label: string; icon: ReactNode; edit: Parameters<typeof apply>[0] }[] = [
    {
      label: t("heading"),
      icon: <Heading2 className="size-4" aria-hidden />,
      edit: (value, start, end) => prefixLines(value, start, end, "## "),
    },
    {
      label: t("bold"),
      icon: <Bold className="size-4" aria-hidden />,
      edit: (value, start, end) => wrap(value, start, end, ["**", "**"], t("boldText")),
    },
    {
      label: t("list"),
      icon: <List className="size-4" aria-hidden />,
      edit: (value, start, end) => prefixLines(value, start, end, "- "),
    },
    {
      label: t("link"),
      icon: <Link2 className="size-4" aria-hidden />,
      edit: (value, start, end) => wrap(value, start, end, ["[", "](https://)"], t("linkText")),
    },
  ];

  return (
    <div className="grid gap-1.5">
      <div role="toolbar" aria-label={t("toolbar")} aria-controls={props.id} className="flex gap-1">
        {tools.map((tool) => (
          <Button
            key={tool.label}
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={tool.label}
            title={tool.label}
            disabled={props.disabled}
            onClick={() => apply(tool.edit)}
          >
            {tool.icon}
          </Button>
        ))}
      </div>
      <Textarea
        ref={box}
        id={props.id}
        rows={props.rows ?? 12}
        maxLength={props.maxLength}
        placeholder={props.placeholder}
        disabled={props.disabled}
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
      />
    </div>
  );
}
