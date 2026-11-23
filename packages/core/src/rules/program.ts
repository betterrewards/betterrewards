/** The part of a program that decides whether it can still take new customers. */
export type ProgramAvailability = {
  status: "active" | "archived";
  endsAt: Date | null;
};

/**
 * An open program creates new attribution. A closed one (archived, or past its end date) does
 * not, but customers it already attributed keep earning under the commission duration.
 */
export function isProgramOpen(program: ProgramAvailability, at: Date): boolean {
  if (program.status !== "active") return false;
  return program.endsAt === null || program.endsAt.getTime() > at.getTime();
}
