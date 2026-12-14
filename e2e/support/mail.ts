import { pollUntil } from "./wait";

/** A message as Mailpit's API returns it. */
export type Mail = { ID: string; Subject: string; Text: string; HTML: string };

type Summary = { ID: string; Subject: string; Created: string };

function isSummaryList(value: unknown): value is { messages?: Summary[] } {
  return typeof value === "object" && value !== null;
}

function isMail(value: unknown): value is Mail {
  return typeof value === "object" && value !== null && "Subject" in value && "Text" in value;
}

/** The Mailpit inbox of the stack under test. */
export function mailbox(baseUrl: string) {
  return {
    /** The first message to `to`, received after `after`, whose subject matches. */
    async waitFor(to: string, after: Date, subject: RegExp, timeout = 60_000): Promise<Mail> {
      return pollUntil(
        `mail to ${to} (${subject})`,
        async () => {
          const search = await fetch(
            `${baseUrl}/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`,
          );
          const list: unknown = await search.json();
          const found = isSummaryList(list)
            ? list.messages?.find((m) => new Date(m.Created) > after && subject.test(m.Subject))
            : undefined;
          if (!found) return null;
          const message: unknown = await (
            await fetch(`${baseUrl}/api/v1/message/${found.ID}`)
          ).json();
          return isMail(message) ? message : null;
        },
        timeout,
        1000,
      );
    },
    async clear(): Promise<void> {
      await fetch(`${baseUrl}/api/v1/messages`, { method: "DELETE" });
    },
  };
}

export type Mailbox = ReturnType<typeof mailbox>;
