import { Fragment } from "react";
import { parseRichText, type RichInline } from "~/lib/rich-text";
import { cn } from "~/lib/utils";

function Inline({ parts }: { parts: RichInline[] }) {
  return parts.map((part, index) => {
    // The parts of a line never move, so their place is their identity.
    const key = `${index}:${part.type}`;
    if (part.type === "strong") {
      return (
        <strong key={key} className="font-medium text-foreground">
          {part.text}
        </strong>
      );
    }
    if (part.type === "link") {
      return (
        <a
          key={key}
          href={part.href}
          target="_blank"
          rel="noopener noreferrer nofollow ugc"
          className="text-foreground underline underline-offset-4"
        >
          {part.text}
        </a>
      );
    }
    return <Fragment key={key}>{part.text}</Fragment>;
  });
}

/** The product description (lib/rich-text) as elements: headings, lists, bold and links. */
export function RichText({ source, className }: { source: string; className?: string }) {
  return (
    <div className={cn("grid gap-3 text-sm leading-relaxed wrap-anywhere", className)}>
      {parseRichText(source).map((block, index) => {
        const key = `${index}:${block.type}`;
        if (block.type === "heading") {
          return (
            <h3 key={key} className="mt-2 font-semibold text-foreground first:mt-0">
              <Inline parts={block.content} />
            </h3>
          );
        }
        if (block.type === "list") {
          const List = block.ordered ? "ol" : "ul";
          return (
            <List
              key={key}
              className={cn("grid gap-1.5 pl-5", block.ordered ? "list-decimal" : "list-disc")}
            >
              {block.items.map((item, at) => (
                <li key={`${at}:item`}>
                  <Inline parts={item} />
                </li>
              ))}
            </List>
          );
        }
        return (
          <p key={key}>
            {block.lines.map((line, at) => (
              <Fragment key={`${at}:line`}>
                {at > 0 ? <br /> : null}
                <Inline parts={line} />
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}
