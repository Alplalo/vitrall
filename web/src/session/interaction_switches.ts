// The three switches of the interactions (interaction_commands.ts), each on by default, kept across results and written in a
// session: `interactions partners on|off`, whether the partners are drawn as sticks; `distances on|off`, whether the
// distances are written on the lines; `possible on|off`, whether those that are only possible are shown with the others
// (their lines, numbers, partners and rows: interaction_texts.ts's eventsShown). None asks the engine again. No DOM here.
import type { SwitchArgs } from "./interaction_args.ts";
import type { Session } from "./session.ts";

declare module "./session.ts" {
  interface Session {
    /** Whether the interactions' partners are drawn as sticks (`interactions partners on|off`); absent: on. */
    interactionPartners?: boolean;
    /** Whether the interactions' distances are written on their lines (`interactions distances on|off`); absent: on. */
    interactionDistances?: boolean;
    /** Whether the interactions that are only possible are shown (`interactions possible on|off`); absent: on. */
    interactionPossible?: boolean;
  }
}

/** Each switch's word and where the session keeps it, in the order a session's lines have them. */
const SWITCHES = [["partners", "interactionPartners"], ["distances", "interactionDistances"],
  ["possible", "interactionPossible"]] as const;

/** A switch, by its word. */
export type SwitchName = (typeof SWITCHES)[number][0];

/** The switches of a session. */
export interface InteractionSwitches {
  /** Turn one on or off, as its line asks, and show it: the command's answer. */
  turn(args: SwitchArgs): string;
  /** A line for each that is off. */
  lines(): string[];
  /** Put them back on, those off, each shown. */
  reset(): void;
  /** As they are now: what is returned puts them back, and shows nothing. */
  keep(): () => void;
}

/** The interactions' switches on a session; `shown` shows what each changes, after it is set. */
export function interactionSwitches(session: Session, shown: Readonly<Record<SwitchName, () => void>>): InteractionSwitches {
  return {
    turn: (args) => {
      const [name, field] = SWITCHES.find(([name]) => name in args)!;
      const on = (args as Partial<Record<SwitchName, boolean>>)[name] === true;
      session[field] = on;
      shown[name]();
      return `interactions · ${name} ${on ? "on" : "off"}`;
    },
    lines: () => SWITCHES.filter(([, field]) => session[field] === false).map(([name]) => `interactions ${name} off`),
    reset: () => {
      for (const [name, field] of SWITCHES) {
        if (session[field] !== false) continue;
        session[field] = true;
        shown[name]();
      }
    },
    keep: () => {
      const { interactionPartners, interactionDistances, interactionPossible } = session;
      return () => { Object.assign(session, { interactionPartners, interactionDistances, interactionPossible }); };
    },
  };
}
