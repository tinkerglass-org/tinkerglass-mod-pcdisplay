// What to do about an error the engine reported, where the message alone does not say it:
// a sentence and a list. null when there is nothing to add.

export interface ErrorHelp {
  lead: string;
  steps: string[];
}

const IN_USE = /both link interfaces of the goggles are in use/;

export function errorHelp(message: string): ErrorHelp | null {
  if (IN_USE.test(message))
    return {
      lead: "Close it, then start again:",
      steps: [
        "a second eyepiece-pc",
        "a second tab or window with the tinkerglass web app",
        "a tinkerglass command in a terminal (tg screencast, tg shell)",
        "none of these: replug the goggles",
      ],
    };
  return null;
}
